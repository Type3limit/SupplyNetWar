mod common;

use common::*;
use snw_bots::catalog::find;
use snw_core::{MatchSetup, Reply, ReplyLimits, Snapshot, Submission, World};
use snw_protocol::TimeInfo;

struct Played {
    setup: MatchSetup,
    decisions: Vec<(u32, Vec<Submission>)>,
    checksums: Vec<u64>,
    snapshots: Vec<Snapshot>,
    end: World,
}

fn play(names: &[&str], seed: u64, last_tick: u32, every: u32) -> Played {
    let rules = rules();
    let setup = MatchSetup { seed, teams: (0..names.len()).map(|entrant| vec![entrant]).collect(), spawn_rotation: 0 };
    let mut world = World::new(rules.clone(), &setup).expect("开局");
    let mut bots: Vec<_> = names.iter().map(|name| find(name).expect("陪练").create(&[]).expect("默认参数")).collect();
    for (entrant, bot) in bots.iter_mut().enumerate() {
        bot.on_init(&world.init_view(world.player_of_entrant(entrant), "snapshot"));
    }
    let bounds = ReplyLimits { limits: &rules.limits, extent: world.grid.extent() };
    let time = TimeInfo { reserve_ms: 0, last_ms: 0, timeouts: 0 };
    let (mut decisions, mut checksums, mut snapshots) = (Vec::new(), Vec::new(), Vec::new());
    while !world.is_over() && world.tick <= last_tick {
        let tick = world.tick;
        if (tick - 1).is_multiple_of(every) {
            snapshots.push(world.snapshot());
        }
        let mut submissions = vec![Submission::Silent; world.players.len()];
        for (entrant, bot) in bots.iter_mut().enumerate() {
            let player = world.player_of_entrant(entrant);
            if world.player(player).eliminated {
                continue;
            }
            let delivery = world.take_delivery(player);
            let state = world.state_view(player, delivery, time);
            submissions[player as usize - 1] = Reply::from_message(bot.on_state(&state), tick, bounds).submission;
        }
        world.run_decision(&submissions);
        decisions.push((tick, submissions));
        checksums.push(world.checksum());
    }
    Played { setup, decisions, checksums, snapshots, end: world }
}

#[test]
fn a_restored_snapshot_continues_exactly_like_the_original() {
    let played = play(&["t11_rusher", "t10_farmer", "t01_random", "t11_rusher"], 7, 16_000, 2_000);
    assert!(
        played.end.structures.iter().any(|structure| structure.kind != snw_protocol::StructureKind::Core),
        "对局里有建造"
    );
    assert!(played.snapshots.len() >= 8);
    let mut world = World::new(rules(), &played.setup).expect("开局");
    for snapshot in played.snapshots.iter().rev() {
        world.restore(snapshot);
        assert_eq!(world.tick, snapshot.tick());
        let first = played.decisions.iter().position(|(tick, _)| *tick == snapshot.tick()).expect("快照在决策 tick");
        for ((tick, submissions), checksum) in played.decisions[first..].iter().zip(&played.checksums[first..]) {
            world.run_decision(submissions);
            assert_eq!(
                world.checksum(),
                *checksum,
                "从 tick {} 的快照恢复，决策 tick {tick} 的校验值",
                snapshot.tick()
            );
        }
        assert_eq!(world.units, played.end.units, "从 tick {} 恢复后，结尾的单位", snapshot.tick());
        assert_eq!(world.structures, played.end.structures, "从 tick {} 恢复后，结尾的建筑", snapshot.tick());
        assert_eq!(world.ores, played.end.ores);
        assert_eq!(world.outcome, played.end.outcome);
        for team in 1..=world.teams.len() as u32 {
            assert_eq!(world.team_visible(team), played.end.team_visible(team));
            assert_eq!(world.team_explored(team), played.end.team_explored(team));
            assert!(world.remembered(team).eq(played.end.remembered(team)));
        }
    }
}

#[test]
fn snapshots_stay_small() {
    let played = play(&["t11_rusher", "t10_farmer"], 3, 4_000, 2_000);
    let last = played.snapshots.last().expect("快照");
    let cells = played.end.grid.cells();
    assert!(last.bytes() < cells, "快照 {} 字节，地图 {cells} 格", last.bytes());
}
