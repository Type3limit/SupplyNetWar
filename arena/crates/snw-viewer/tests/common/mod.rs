#![allow(dead_code)]

use std::path::PathBuf;

use snw_bots::catalog::find;
use snw_core::replay::{ReplayHeader, ReplayLine, ReplayResult, ReplayTick, format_checksum, should_checksum};
use snw_core::{MatchSetup, Reply, ReplyLimits, Submission, World};
use snw_protocol::{PROTOCOL_VERSION, Rules, Ruleset, TimeInfo};
use snw_viewer::layout::{HEADER, sections};

pub fn rules() -> Rules {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supply-net-war/rules.json");
    let text = std::fs::read_to_string(path).expect("读取资料包的 rules.json");
    Rules::from_json(&text).expect("rules.json 合法").with_ruleset(Ruleset::Basic)
}

pub fn record(names: &[&str], seed: u64, max_time_ms: u32) -> String {
    let mut rules = rules();
    rules.game.max_time_ms_by_players.insert(names.len() as u32, max_time_ms);
    let setup = MatchSetup { seed, teams: (0..names.len()).map(|entrant| vec![entrant]).collect(), spawn_rotation: 0 };
    let mut world = World::new(rules.clone(), &setup).expect("开局");
    let header = ReplayHeader {
        rules_version: rules.rules_version.clone(),
        protocol_version: PROTOCOL_VERSION.into(),
        generator_version: world.map.generator_version.into(),
        setup,
        entrants: names.iter().map(|name| (*name).to_owned()).collect(),
        rules: rules.clone(),
    };
    let mut lines = vec![ReplayLine::Header(Box::new(header))];
    let mut bots: Vec<_> = names.iter().map(|name| find(name).expect("陪练").create(&[]).expect("默认参数")).collect();
    for (entrant, bot) in bots.iter_mut().enumerate() {
        bot.on_init(&world.init_view(world.player_of_entrant(entrant), "viewer"));
    }
    let bounds = ReplyLimits { limits: &rules.limits, extent: world.grid.extent() };
    let time = TimeInfo { reserve_ms: 0, last_ms: 0, timeouts: 0 };
    while !world.is_over() {
        let tick = world.tick;
        let decision = world.decision_number();
        let mut submissions = vec![Submission::Silent; world.players.len()];
        let mut memos = Vec::new();
        for (entrant, bot) in bots.iter_mut().enumerate() {
            let player = world.player_of_entrant(entrant);
            if world.player(player).eliminated {
                continue;
            }
            let delivery = world.take_delivery(player);
            let state = world.state_view(player, delivery, time);
            submissions[player as usize - 1] = Reply::from_message(bot.on_state(&state), tick, bounds).submission;
            if decision % 25 == 1 {
                memos.push((player, format!("第 {decision} 次决策")));
            }
        }
        world.run_decision(&submissions);
        let checksum = should_checksum(decision, world.is_over()).then(|| format_checksum(world.checksum()));
        lines.push(ReplayLine::Tick(ReplayTick {
            tick,
            submissions,
            timeouts: Vec::new(),
            memos,
            marks: Vec::new(),
            checksum,
        }));
    }
    lines.push(ReplayLine::Result(ReplayResult::from(world.outcome.as_ref().expect("结束"))));
    lines.iter().map(|line| serde_json::to_string(line).expect("序列化") + "\n").collect()
}

pub struct Decoded<'a> {
    pub tick: u32,
    pub stream: u32,
    pub flags: u32,
    pub sections: Vec<(&'static str, u32, &'a [u8])>,
}

pub fn split(mut bytes: &[u8]) -> Vec<Decoded<'_>> {
    let layout = sections();
    let word =
        |bytes: &[u8], index: usize| u32::from_le_bytes(bytes[index * 4..index * 4 + 4].try_into().expect("4 字节"));
    let mut frames = Vec::new();
    while !bytes.is_empty() {
        let length = word(bytes, 0) as usize;
        let (frame, rest) = bytes.split_at(length);
        let mut offset = (HEADER.len() + layout.len()) * 4;
        let mut parts = Vec::new();
        for (index, section) in layout.iter().enumerate() {
            let rows = word(frame, HEADER.len() + index);
            let start = offset;
            for column in &section.columns {
                let size = match column.kind {
                    "u8" => 1,
                    "u16" => 2,
                    _ => 4,
                };
                offset += (size * rows as usize).div_ceil(4) * 4;
            }
            parts.push((section.name, rows, &frame[start..offset]));
        }
        assert_eq!(offset, length, "帧长和各段之和一致");
        frames.push(Decoded { tick: word(frame, 1), stream: word(frame, 2), flags: word(frame, 3), sections: parts });
        bytes = rest;
    }
    frames
}

pub fn column(frame: &Decoded, section: &str, name: &str) -> Vec<i64> {
    let layout = sections();
    let info = layout.iter().find(|info| info.name == section).expect("布局里有这一段");
    let (_, rows, data) = frame.sections.iter().find(|(other, ..)| *other == section).copied().expect("画面里有这一段");
    let rows = rows as usize;
    let mut offset = 0;
    for column in &info.columns {
        let size = match column.kind {
            "u8" => 1,
            "u16" => 2,
            _ => 4,
        };
        if column.name == name {
            return (0..rows)
                .map(|row| {
                    let bytes = &data[offset + row * size..offset + (row + 1) * size];
                    match column.kind {
                        "u8" => i64::from(bytes[0]),
                        "u16" => i64::from(u16::from_le_bytes(bytes.try_into().expect("2 字节"))),
                        "u32" => i64::from(u32::from_le_bytes(bytes.try_into().expect("4 字节"))),
                        _ => i64::from(i32::from_le_bytes(bytes.try_into().expect("4 字节"))),
                    }
                })
                .collect();
        }
        offset += (size * rows).div_ceil(4) * 4;
    }
    panic!("{section} 段没有 {name} 列");
}
