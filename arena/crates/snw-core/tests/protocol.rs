mod common;

use common::*;
use serde_json::json;
use snw_core::{Reply, ReplyLimits, Slot, Submission, World};
use snw_protocol::{Command, Doctrine, Reason, StructureKind, UnitKind};

fn parse(world: &World, value: &serde_json::Value) -> Reply {
    let bounds = ReplyLimits { limits: &world.rules.limits, extent: world.grid.extent() };
    Reply::parse(&value.to_string(), world.tick, bounds)
}

fn submit(world: &mut World, player: u32, reply: Reply) {
    assert!(world.decision_due());
    let mut submissions = silent(world);
    submissions[player as usize - 1] = reply.submission;
    world.step(&submissions);
}

#[test]
fn broken_messages_are_void_as_a_whole() {
    let mut world = start(&duel());
    let tick = world.tick;
    let bounds = ReplyLimits { limits: &world.rules.limits, extent: world.grid.extent() };
    let oversize = format!(
        "{{\"type\":\"commands\",\"tick\":{tick},\"commands\":[],\"memo\":\"{}\"}}",
        "x".repeat(world.rules.limits.max_line_bytes as usize)
    );
    for line in [
        "not json".to_owned(),
        "[1, 2]".to_owned(),
        json!({"type": "commands", "tick": tick}).to_string(),
        json!({"type": "commands", "tick": tick + 1, "commands": []}).to_string(),
        json!({"type": "commands", "tick": tick, "commands": [], "extra": 1}).to_string(),
        oversize,
    ] {
        assert_eq!(Reply::parse(&line, tick, bounds).submission, Submission::Void, "{}", &line[..line.len().min(60)]);
    }
    let reply = Reply::parse("not json", tick, bounds);
    submit(&mut world, 1, reply);
    let rejected = state(&mut world, 1).rejected;
    assert_eq!(rejected.len(), 1);
    assert_eq!((rejected[0].index, rejected[0].op.as_deref(), rejected[0].reason), (-1, None, Reason::BadFormat));
    to_decision(&mut world);
    assert_eq!(state(&mut world, 1).rejected.len(), 1, "下一个决策 tick 之前保持上一条回复的结果");
    common::tick(&mut world);
    assert!(state(&mut world, 1).rejected.is_empty(), "没有回复的决策 tick 清空 rejected");
}

#[test]
fn a_bad_command_is_rejected_alone_and_bad_extras_are_dropped() {
    let mut world = start(&duel());
    let limits = world.rules.limits.clone();
    let long_memo = "汉".repeat(limits.memo_bytes as usize / 3 + 1);
    let fine_memo = "汉".repeat(limits.memo_bytes as usize / 3);
    let marks: Vec<serde_json::Value> = (0..=limits.max_marks).map(|index| json!({"x": index, "y": 0})).collect();
    let value = json!({
        "type": "commands", "tick": world.tick,
        "commands": [
            {"op": "fly", "ids": [1]},
            {"op": "train", "at": 1},
            {"op": "train", "at": 1, "type": "infantry", "extra": true},
            {"op": "train", "at": 1, "type": "infantry"},
        ],
        "say": {"signal": "help", "text": "x".repeat(limits.say_bytes as usize + 1)},
        "memo": long_memo,
        "marks": marks,
    });
    let reply = parse(&world, &value);
    assert!(reply.memo.is_none() && reply.marks.is_none());
    let Submission::Commands { slots, say } = &reply.submission else {
        panic!("整条消息不该作废");
    };
    assert!(say.is_none());
    assert!(matches!(slots[0], Slot::Malformed { reason: Reason::UnknownOp, .. }));
    assert!(matches!(slots[1], Slot::Malformed { reason: Reason::BadFormat, .. }));
    assert!(matches!(slots[2], Slot::Malformed { reason: Reason::BadFormat, .. }));
    submit(&mut world, 1, reply);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::UnknownOp), (1, Reason::BadFormat), (2, Reason::BadFormat)]);
    assert!(structure(&world, 1).training.is_some(), "合法的那条照常生效");
    let fine = parse(&world, &json!({"type": "commands", "tick": world.tick, "commands": [], "memo": fine_memo}));
    assert!(fine.memo.is_some(), "长度按 UTF-8 字节数算，正好到上限的保留");
}

#[test]
fn every_rejection_reason_has_a_trigger() {
    let mut scenario = duel();
    scenario.players[1].energy = Some(0);
    scenario.structures.push(place_structure(20, 2, StructureKind::Turret, 44_000, 56_000));
    scenario.units.push(place_unit(10, 1, UnitKind::Truck, 20_000, 20_000));
    scenario.units.push(place_unit(11, 1, UnitKind::Infantry, 22_000, 20_000));
    scenario.units.push(place_unit(12, 1, UnitKind::Infantry, 44_000, 30_000));
    scenario.units.push(place_unit(13, 1, UnitKind::Infantry, 48_000, 48_000));
    scenario.units.push(place_unit(30, 2, UnitKind::Infantry, 48_000, 40_000));
    let mut world = start(&scenario);
    let max = world.rules.limits.max_commands as usize;
    let mut commands = vec![
        Command::Attack { ids: ids(&[10]), target: 1, queue: false },
        Command::Scrap { id: 1 },
        Command::Build { kind: StructureKind::Core, x: 20_000, y: 8_000 },
        Command::Train { at: 1, kind: UnitKind::Heavy },
        Command::Follow { ids: ids(&[11]), target: 1, queue: false },
        Command::Train { at: 1, kind: UnitKind::Infantry },
        Command::Train { at: 1, kind: UnitKind::Truck },
        Command::Move { ids: ids(&[11]), x: 70_000, y: 20_000, queue: false },
        Command::Move { ids: ids(&[10]), x: 20_000, y: 30_000, queue: false },
        Command::Capture { ids: ids(&[11]), target: 2, queue: false },
        Command::Research { doctrine: Doctrine::Mobile },
    ];
    while commands.len() <= max {
        commands.push(Command::Stance { ids: ids(&[11]), mode: snw_protocol::Stance::Auto });
    }
    decide(
        &mut world,
        vec![
            (1, commands),
            (
                2,
                vec![
                    Command::Attack { ids: ids(&[20]), target: 12, queue: false },
                    Command::Build { kind: StructureKind::Relay, x: 48_000, y: 48_000 },
                ],
            ),
        ],
    );
    let expected = vec![
        (0, Reason::NotAllowed),
        (1, Reason::NotAllowed),
        (2, Reason::NotAllowed),
        (3, Reason::NotAllowed),
        (4, Reason::NotAllowed),
        (6, Reason::Busy),
        (7, Reason::OutOfRange),
        (9, Reason::FeatureOff),
        (10, Reason::FeatureOff),
        (max as i64, Reason::Limit),
    ];
    assert_eq!(reasons(&world, 1), expected);
    assert_eq!(
        reasons(&world, 2),
        vec![(0, Reason::OutOfRange), (1, Reason::NoEnergy)],
        "能量不够又被占着时报 no_energy"
    );
}

#[test]
fn mechanism_commands_are_feature_off_in_the_basic_rules() {
    let mut scenario = duel();
    scenario.structures.push(place_structure(20, 1, StructureKind::Relay, 20_000, 8_000));
    scenario.units.push(place_unit(10, 1, UnitKind::Raider, 20_000, 20_000));
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                Command::Hack { ids: ids(&[10]), target: 2, queue: false },
                Command::Deploy { id: 10 },
                Command::Overdrive { id: 20 },
                Command::Cable { a: 1, b: 20 },
                Command::Research { doctrine: Doctrine::Fortress },
            ],
        )],
    );
    let all: Vec<(i64, Reason)> = (0..5).map(|index| (index, Reason::FeatureOff)).collect();
    assert_eq!(reasons(&world, 1), all);
}

#[test]
fn trained_units_spawn_at_the_first_ring_point_nearest_the_map_center() {
    let rules = rules();
    let mut world = start(&duel());
    decide(&mut world, vec![(1, vec![Command::Train { at: 1, kind: UnitKind::Infantry }])]);
    run_until(&mut world, 1_000, |world| !world.units.is_empty());
    let half =
        rules.structures[StructureKind::Core].half_extent() + rules.units[UnitKind::Infantry].radius as i32 + 250;
    let spawned = &world.units[0];
    assert_eq!((spawned.pos.x, spawned.pos.y), (8_000 + half, 8_000 + half));
}

#[test]
fn trainers_wait_when_the_ring_is_full() {
    let rules = rules();
    let mut scenario = duel();
    let mut rows = plain(SIDE);
    paint(&mut rows, block(2, 2, 14, 4), '#');
    paint(&mut rows, block(2, 12, 14, 14), '#');
    paint(&mut rows, block(2, 4, 4, 12), '#');
    paint(&mut rows, block(12, 4, 14, 12), '#');
    scenario.rows = rows;
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::Train { at: 1, kind: UnitKind::Infantry }])]);
    ticks(&mut world, ms_to_ticks(&rules, rules.units[UnitKind::Infantry].train_ms) + 20);
    assert!(world.units.is_empty());
    assert!(structure(&world, 1).training.is_some_and(|training| training.waiting));
}

#[test]
fn simultaneous_spawns_are_placed_in_trainer_id_order() {
    let mut scenario = duel();
    scenario.structures = vec![
        core(1, 1, 32_000, 16_000),
        core(2, 2, 56_000, 56_000),
        place_structure(20, 1, StructureKind::Factory, 30_000, 30_000),
        place_structure(21, 1, StructureKind::Factory, 38_000, 30_000),
    ];
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                Command::Train { at: 21, kind: UnitKind::Infantry },
                Command::Train { at: 20, kind: UnitKind::Infantry },
            ],
        )],
    );
    run_until(&mut world, 1_000, |world| world.units.len() == 2);
    let mut spots: Vec<(i32, i32)> = world.units.iter().map(|unit| (unit.pos.x, unit.pos.y)).collect();
    spots.sort_unstable();
    let radius = world.rules.units[UnitKind::Infantry].radius as i32;
    let offset = world.rules.structures[StructureKind::Factory].half_extent() + radius + snw_core::placement::CLEARANCE;
    let step = 2 * radius + snw_core::placement::CLEARANCE;
    let mut expected = [(30_000 + offset, 32_000), (38_000 - offset, 32_000 - step)];
    expected.sort_unstable();
    assert_eq!(spots, expected);
}
