mod common;

use common::*;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};

use snw_core::{MatchSetup, World};
use snw_protocol::{Power, StructureKind};
use snw_viewer::frame::{flag, what};
use snw_viewer::highlights::HOTSPOT_TICKS;
use snw_viewer::{ScoutState, Session};

fn scout_all(session: &mut Session) {
    while *session.scout(500) == ScoutState::Running {}
}

fn play_through(session: &mut Session, perspective: u32) -> Vec<u8> {
    assert!(session.seek(0, perspective));
    let mut bytes = Vec::new();
    while session.produce(&mut bytes, 64) > 0 {}
    bytes
}

fn same_frame(sought: &Decoded, played: &Decoded, first: bool) {
    assert_eq!(sought.tick, played.tick);
    for ((name, rows, data), (_, other_rows, other_data)) in sought.sections.iter().zip(&played.sections) {
        if first && (*name == "explored" || *name == "notes") {
            continue;
        }
        assert_eq!((rows, data), (other_rows, other_data), "tick {} 的 {name} 段", sought.tick);
    }
}

#[test]
fn scouting_checks_every_checksum_and_the_result() {
    let text = record(&["t11_rusher", "t01_random"], 11, 150_000);
    let mut session = Session::open(&text).expect("载入回放");
    scout_all(&mut session);
    assert_eq!(*session.scout_state(), ScoutState::Done);
    assert_eq!(session.scouted(), session.last_tick());
    let timeline: serde_json::Value = serde_json::from_str(&session.timeline(0, 0, 0)).expect("JSON");
    let recorded = text.lines().filter(|line| line.contains("\"checksum\"")).count() as u64;
    assert_eq!(timeline["verified"], recorded);
    assert_eq!(timeline["samples"].as_array().map(Vec::len), Some((session.last_tick() / 20) as usize));
    let broken = text
        .lines()
        .map(|line| {
            if line.contains("\"tick\":397,") {
                line.replace("\"checksum\":\"", "\"checksum\":\"f")
            } else {
                line.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let mut session = Session::open(&broken).expect("载入回放");
    scout_all(&mut session);
    assert!(
        matches!(session.scout_state(), ScoutState::Failed(message) if message.contains("tick 397")),
        "{:?}",
        session.scout_state()
    );
}

#[test]
fn the_scene_carries_heights_ramps_and_fords_from_the_engine_map() {
    let text = record(&["t11_rusher", "t01_random"], 7, 20_000);
    let session = Session::open(&text).expect("载入回放");
    let scene: serde_json::Value = serde_json::from_str(&session.scene()).expect("场景 JSON");
    let setup = MatchSetup { seed: 7, teams: vec![vec![0], vec![1]], spawn_rotation: 0 };
    let world = World::new(rules(), &setup).expect("开局");
    let side = world.grid.side as usize;
    let expected: String = (0..side * side).map(|cell| if world.high.get(cell) { '1' } else { '0' }).collect();
    let high = scene["map"]["high"].as_str().expect("每格的高度");
    assert_eq!(high.len(), side * side);
    assert_eq!(high, expected);
    assert!(high.contains('1') && high.contains('0'), "随机地图有台地");
    for (name, cells) in [("ramp_cells", &world.map.ramp_cells), ("ford_cells", &world.map.ford_cells)] {
        let listed: Vec<usize> = serde_json::from_value(scene["map"][name].clone()).expect(name);
        assert_eq!(&listed, cells, "{name}");
        assert!(!listed.is_empty(), "种子 7 的地图有台地和河谷，{name} 不为空");
    }
}

#[test]
fn a_seek_gives_the_same_frames_as_playing_through() {
    let text = record(&["t11_rusher", "t10_farmer", "t01_random"], 5, 120_000);
    let mut session = Session::open(&text).expect("载入回放");
    scout_all(&mut session);
    let last = session.last_tick();
    for perspective in [0, 2] {
        let played_bytes = play_through(&mut session, perspective);
        let played = split(&played_bytes);
        assert_eq!(played.len() as u32, last + 1, "第 0 到第 {last} 份");
        assert!(played.iter().enumerate().all(|(index, frame)| frame.tick == index as u32));
        assert_eq!(played[0].flags & flag::START, flag::START);
        assert_eq!(played[last as usize].flags & flag::OVER, flag::OVER);
        for target in [0, 1, 199, 200, 201, 777, 1_234, last - 1, last] {
            assert!(session.seek(target, perspective));
            let mut bytes = Vec::new();
            session.produce(&mut bytes, 40);
            let sought = split(&bytes);
            assert_eq!(sought.len() as u32, (last - target + 1).min(40));
            for (offset, frame) in sought.iter().enumerate() {
                same_frame(frame, &played[target as usize + offset], offset == 0);
            }
        }
    }
}

#[test]
fn thinned_keyframes_still_seek_exactly() {
    let text = record(&["t11_rusher", "t01_random"], 17, 90_000);
    let mut session = Session::open(&text).expect("载入回放");
    scout_all(&mut session);
    let (before, _) = session.keyframes();
    let played = play_through(&mut session, 1);
    session.set_budget(1);
    let (after, _) = session.keyframes();
    assert!(after < before && after == 2, "{before} → {after}");
    let played = split(&played);
    assert!(session.seek(1_500, 1));
    let mut bytes = Vec::new();
    session.produce(&mut bytes, 10);
    for (offset, frame) in split(&bytes).iter().enumerate() {
        same_frame(frame, &played[1_500 + offset], offset == 0);
    }
}

#[test]
fn frames_carry_facing_shots_and_events() {
    let text = record(&["t11_rusher", "t01_random"], 11, 300_000);
    let mut session = Session::open(&text).expect("载入回放");
    scout_all(&mut session);
    let bytes = play_through(&mut session, 0);
    let frames = split(&bytes);
    let rows = |name: &str, frame: &Decoded| {
        frame.sections.iter().find(|(section, ..)| *section == name).map_or(0, |(_, rows, _)| *rows)
    };
    assert!(frames.iter().any(|frame| rows("shots", frame) > 0), "有开火");
    assert!(frames.iter().any(|frame| rows("links", frame) > 0), "有连线");
    let events = |frame: &Decoded| {
        let (_, count, data) =
            frame.sections.iter().find(|(section, ..)| *section == "events").copied().expect("事件段");
        data[..count as usize].to_vec()
    };
    let kinds: Vec<u8> = frames.iter().flat_map(events).collect();
    for code in [what::APPEARED, what::VANISHED, what::COMPLETED, what::POWER] {
        assert!(kinds.contains(&code), "事件 {code} 出现过");
    }
    let notes = frames.iter().filter(|frame| rows("notes", frame) > 0).count();
    assert!(notes > 1, "memo 按决策 tick 出现");
}

struct Commentary {
    frames: Vec<u8>,
    team_frames: Vec<u8>,
    timeline: serde_json::Value,
    extent: i64,
}

fn commentary(names: &[&str], seed: u64, max_time_ms: u32) -> Commentary {
    let text = record(names, seed, max_time_ms);
    let mut session = Session::open(&text).expect("载入回放");
    scout_all(&mut session);
    let scene: serde_json::Value = serde_json::from_str(&session.scene()).expect("场景 JSON");
    let extent = scene["map"]["side"].as_i64().expect("边长") * scene["map"]["cell"].as_i64().expect("格长");
    let timeline = serde_json::from_str(&session.timeline(0, 0, 0)).expect("时间轴 JSON");
    Commentary { frames: play_through(&mut session, 0), team_frames: play_through(&mut session, 1), timeline, extent }
}

struct Structures {
    id: Vec<i64>,
    kind: Vec<i64>,
    team: Vec<i64>,
    x: Vec<i64>,
    y: Vec<i64>,
    toward: Vec<i64>,
    cut: Vec<i64>,
}

fn structures(frame: &Decoded) -> Structures {
    let players: BTreeMap<i64, i64> =
        column(frame, "players", "id").into_iter().zip(column(frame, "players", "team")).collect();
    Structures {
        id: column(frame, "structures", "id"),
        kind: column(frame, "structures", "kind"),
        team: column(frame, "structures", "owner")
            .iter()
            .map(|owner| if *owner == 0 { 0 } else { players[owner] })
            .collect(),
        x: column(frame, "structures", "x"),
        y: column(frame, "structures", "y"),
        toward: column(frame, "structures", "toward"),
        cut: column(frame, "structures", "cut"),
    }
}

fn span(rows: &Structures, a: usize, b: usize) -> u64 {
    let (dx, dy) = (rows.x[a] - rows.x[b], rows.y[a] - rows.y[b]);
    ((dx * dx + dy * dy) as u64).isqrt()
}

fn is_core(rows: &Structures, index: usize) -> bool {
    rows.kind[index] == StructureKind::Core.index() as i64
}

fn reached_from_cores(rows: &Structures, links: &[(usize, usize)], removed: Option<usize>) -> BTreeSet<usize> {
    let mut reached: BTreeSet<usize> =
        (0..rows.id.len()).filter(|index| is_core(rows, *index) && Some(*index) != removed).collect();
    let mut frontier: Vec<usize> = reached.iter().copied().collect();
    while let Some(node) = frontier.pop() {
        for &(a, b) in links {
            for (from, to) in [(a, b), (b, a)] {
                if from == node && Some(to) != removed && reached.insert(to) {
                    frontier.push(to);
                }
            }
        }
    }
    reached
}

fn distances_to_cores(rows: &Structures, links: &[(usize, usize)]) -> Vec<u64> {
    let mut distance = vec![u64::MAX; rows.id.len()];
    let mut heap = BinaryHeap::new();
    for index in (0..rows.id.len()).filter(|index| is_core(rows, *index)) {
        distance[index] = 0;
        heap.push(std::cmp::Reverse((0, index)));
    }
    while let Some(std::cmp::Reverse((at, node))) = heap.pop() {
        if at > distance[node] {
            continue;
        }
        for &(a, b) in links {
            for (from, to) in [(a, b), (b, a)] {
                let next = at + span(rows, from, to);
                if from == node && next < distance[to] {
                    distance[to] = next;
                    heap.push(std::cmp::Reverse((next, to)));
                }
            }
        }
    }
    distance
}

#[test]
fn routes_to_the_core_and_cut_points_match_a_recount_from_the_links() {
    let data = commentary(&["t11_rusher", "t01_random"], 3, 600_000);
    let frames = split(&data.frames);
    let (mut routes, mut cuts) = (0, 0);
    for frame in frames.iter().step_by(40) {
        let rows = structures(frame);
        let index_of: BTreeMap<i64, usize> = rows.id.iter().enumerate().map(|(index, id)| (*id, index)).collect();
        let links: Vec<(usize, usize)> = column(frame, "links", "a")
            .iter()
            .zip(column(frame, "links", "b"))
            .map(|(a, b)| (index_of[a], index_of[&b]))
            .collect();
        let distance = distances_to_cores(&rows, &links);
        let everyone = reached_from_cores(&rows, &links, None);
        for index in 0..rows.id.len() {
            let tick = frame.tick;
            if is_core(&rows, index) || distance[index] == u64::MAX {
                assert_eq!(rows.toward[index], 0, "tick {tick} 的建筑 {} 没有下一跳", rows.id[index]);
                assert_eq!(rows.cut[index], 0, "tick {tick} 的建筑 {} 不计割点", rows.id[index]);
                continue;
            }
            let linked = |a: usize, b: usize| links.contains(&(a, b)) || links.contains(&(b, a));
            let best = (0..rows.id.len())
                .filter(|other| {
                    linked(index, *other)
                        && distance[*other].saturating_add(span(&rows, index, *other)) == distance[index]
                })
                .min()
                .expect("最短路线上有下一跳");
            assert_eq!(rows.toward[index], rows.id[best], "tick {tick} 的建筑 {} 的下一跳", rows.id[index]);
            let (mut at, mut walked) = (index, 0);
            while !is_core(&rows, at) {
                let next = index_of[&rows.toward[at]];
                assert!(linked(at, next), "tick {tick} 的下一跳沿连线走");
                walked += span(&rows, at, next);
                at = next;
            }
            assert_eq!(walked, distance[index], "tick {tick} 的建筑 {} 走到核心的长度", rows.id[index]);
            routes += 1;
            let without = reached_from_cores(&rows, &links, Some(index));
            let lost = everyone.iter().filter(|other| **other != index && !without.contains(other)).count() as i64;
            assert_eq!(rows.cut[index], lost, "tick {tick} 的建筑 {} 的割点数", rows.id[index]);
            cuts += usize::from(lost > 0);
        }
    }
    assert!(routes > 100 && cuts > 10, "检查了 {routes} 条路线、{cuts} 个割点");
    for (whole, team_view) in frames.iter().zip(split(&data.team_frames)).step_by(40) {
        let (all, ours) = (structures(whole), structures(&team_view));
        for index in 0..all.id.len() {
            let expected = if all.team[index] == 1 { (all.toward[index], all.cut[index]) } else { (0, 0) };
            assert_eq!((ours.toward[index], ours.cut[index]), expected, "队伍 1 的视角只算本队的网络数据");
        }
    }
}

#[test]
fn the_feed_counts_the_outage_of_each_lost_structure_and_names_the_attacker() {
    let data = commentary(&["t11_rusher", "t21_expander"], 4, 600_000);
    let frames = split(&data.frames);
    let feed = data.timeline["feed"].as_array().expect("事件流");
    let unpowered = i64::from(Power::Unpowered.index() as u8);
    let mut named = 0;
    for item in feed.iter().filter(|item| item["kind"] == "destroyed") {
        let tick = item["tick"].as_u64().expect("时刻") as usize;
        let frame = &frames[tick];
        let players: BTreeMap<i64, i64> =
            column(frame, "players", "id").into_iter().zip(column(frame, "players", "team")).collect();
        let (whats, classes, owners, values) = (
            column(frame, "events", "what"),
            column(frame, "events", "class"),
            column(frame, "events", "owner"),
            column(frame, "events", "value"),
        );
        let dark = (0..whats.len())
            .filter(|row| {
                whats[*row] == i64::from(what::POWER)
                    && classes[*row] == 1
                    && values[*row] == unpowered
                    && Some(players[&owners[*row]]) == item["team"].as_i64()
            })
            .count();
        assert_eq!(item["count"].as_u64(), Some(dark as u64), "tick {tick} 的断电数");
        if item["by"].as_u64() != Some(0) {
            let (shooters, kinds) = (column(frame, "shots", "owner"), column(frame, "shots", "kind"));
            let fired = shooters
                .iter()
                .zip(&kinds)
                .any(|(owner, kind)| Some(*owner) == item["by"].as_i64() && Some(*kind) == item["by_kind"].as_i64());
            assert!(fired, "tick {tick} 有攻击方开火的记录");
            named += 1;
        }
    }
    assert!(named > 0, "至少一条被毁写明了攻击方");
    for kind in ["built", "destroyed", "first_unit", "battle"] {
        assert!(feed.iter().any(|item| item["kind"] == kind), "事件流里有 {kind}");
    }
    let markers = data.timeline["markers"].as_array().expect("标记");
    let battles: Vec<_> = markers.iter().filter(|marker| marker["kind"] == "battle").collect();
    let fights: Vec<_> = feed.iter().filter(|item| item["kind"] == "battle").collect();
    assert_eq!(battles.len(), fights.len(), "每个交战标记一条事件");
    for (marker, item) in battles.iter().zip(&fights) {
        assert_eq!(
            (marker["tick"].as_u64(), marker["count"].as_u64()),
            (item["tick"].as_u64(), item["count"].as_u64())
        );
        let losses: u64 = item["losses"].as_array().expect("各队阵亡").iter().filter_map(|count| count.as_u64()).sum();
        assert_eq!(Some(losses), item["count"].as_u64(), "各队阵亡之和");
    }
}

#[test]
fn hotspots_belong_to_highlights_and_the_core_kill_is_a_fight_at_the_main_base() {
    let data = commentary(&["t11_rusher", "t00_dummy"], 1, 600_000);
    let hotspots = data.timeline["hotspots"].as_array().expect("热点");
    let highlights = data.timeline["highlights"].as_array().expect("看点");
    let owner_of = |hotspot: &serde_json::Value| &highlights[hotspot["highlight"].as_u64().expect("所属看点") as usize];
    assert!(!hotspots.is_empty());
    let mut previous = 0;
    for hotspot in hotspots {
        let tick = hotspot["tick"].as_u64().expect("时刻");
        assert_eq!(tick % u64::from(HOTSPOT_TICKS), 0);
        assert!(previous <= tick, "窗口先后排列");
        previous = tick;
        let highlight = owner_of(hotspot);
        assert!(highlight["from"].as_u64() <= Some(tick) && Some(tick) < highlight["to"].as_u64(), "落在看点的时段里");
        assert!(hotspot["score"].as_u64() > Some(0));
        for axis in ["x", "y"] {
            let value = hotspot[axis].as_i64().expect("坐标");
            assert!((0..=data.extent).contains(&value), "热点在地图内");
        }
    }
    let markers = data.timeline["markers"].as_array().expect("标记");
    let core = markers.iter().find(|marker| marker["kind"] == "core").expect("核心被毁");
    let tick = core["tick"].as_u64().expect("时刻");
    let window = tick - tick % u64::from(HOTSPOT_TICKS);
    let hotspot = hotspots
        .iter()
        .find(|hotspot| hotspot["tick"].as_u64() == Some(window) && owner_of(hotspot)["kind"] == "fight")
        .expect("那个窗口有交战");
    let dx = hotspot["x"].as_i64().expect("x") - core["x"].as_i64().expect("x");
    let dy = hotspot["y"].as_i64().expect("y") - core["y"].as_i64().expect("y");
    assert!(dx * dx + dy * dy <= 16_000 * 16_000, "热点离核心 {dx}, {dy}");
    let last = owner_of(hotspot);
    assert_eq!((&last["place"], last["subject"].as_u64()), (&"core".into(), Some(StructureKind::Core.index() as u64)));
    let (winner, loser) = (&last["player"], &last["owner"]);
    assert_eq!(&last["host"], loser);
    let lost = data.timeline["feed"].as_array().expect("事件流").iter().find(|item| item["kind"] == "destroyed");
    assert_eq!((&lost.expect("被毁")["player"], &lost.expect("被毁")["by"]), (loser, winner), "交战双方和事件流一致");
    assert!(
        highlights.iter().any(|item| item["kind"] == "march" && &item["player"] == winner && &item["owner"] == loser),
        "打到主基地之前有一段行军"
    );
}

// Why: 导播按看点选镜头，挨在一起的两处交战若一直各算各的，镜头就会在它们之间来回跳。
#[test]
fn fights_next_to_each_other_become_one_highlight() {
    let data = commentary(&["t11_rusher", "t01_random"], 17, 300_000);
    let kind = |index: u64| &data.timeline["highlights"][index as usize]["kind"];
    let mut windows: BTreeMap<u64, Vec<(u64, i64, i64)>> = BTreeMap::new();
    for hotspot in data.timeline["hotspots"].as_array().expect("热点") {
        let index = hotspot["highlight"].as_u64().expect("所属看点");
        if kind(index) == "fight" {
            let at = (index, hotspot["x"].as_i64().expect("x"), hotspot["y"].as_i64().expect("y"));
            windows.entry(hotspot["tick"].as_u64().expect("时刻")).or_default().push(at);
        }
    }
    let mut met = BTreeSet::new();
    for (tick, spots) in &windows {
        for (at, a) in spots.iter().enumerate() {
            for b in &spots[at + 1..] {
                let (dx, dy) = (a.1 - b.1, a.2 - b.2);
                if dx * dx + dy * dy <= 12_000 * 12_000 {
                    assert!(met.insert((a.0, b.0)), "tick {tick}：看点 {} 和 {} 相遇后没有合并", a.0, b.0);
                }
            }
        }
    }
    let fights: BTreeSet<u64> = windows.values().flatten().map(|spot| spot.0).collect();
    assert!(windows.len() > 3 * fights.len(), "{} 秒交战分成了 {} 个看点", windows.len(), fights.len());
}
