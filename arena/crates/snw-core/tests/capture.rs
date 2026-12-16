mod common;

use common::*;
use snw_core::{Scenario, ScenarioPlayer, ScenarioUnit, World};
use snw_protocol::{ChannelOp, Command, Event, Power, Reason, Rules, StormSpan, StructureKind, UnitKind};

fn field() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![
        core(1, 1, 16_000, 48_000),
        core(2, 2, 88_000, 88_000),
        place_structure(12, 1, StructureKind::Relay, 28_000, 48_000),
        place_structure(20, 2, StructureKind::Relay, 42_000, 48_000),
    ];
    scenario
}

fn capture(world: &mut World, player: u32, units: &[u32], target: u32, queue: bool) {
    decide(world, vec![(player, vec![Command::Capture { ids: ids(units), target: i64::from(target), queue }])]);
}

fn to_decision_tick(world: &mut World) {
    while !world.decision_due() {
        tick(world);
    }
}

fn broken(events: &[Event], id: u32) -> bool {
    events
        .iter()
        .any(|event| matches!(event, Event::ChannelBroken { id: unit, op: ChannelOp::Capture, .. } if *unit == id))
}

fn channel_ticks(rules: &Rules) -> u32 {
    ms_to_ticks(rules, rules.capture.channel_ms)
}

#[test]
fn only_infantry_captures_dark_enemy_structures() {
    let mut scenario = field();
    scenario.structures.push(place_site(21, 2, StructureKind::Relay, 50_000, 56_000));
    scenario.structures.push(place_structure(22, 2, StructureKind::Relay, 76_000, 88_000));
    scenario.units.push(place_unit(30, 1, UnitKind::Infantry, 42_000, 56_000));
    scenario.units.push(place_unit(31, 1, UnitKind::Raider, 44_000, 58_000));
    scenario.units.push(ScenarioUnit { rations: Some(0), ..place_unit(32, 1, UnitKind::Infantry, 40_000, 58_000) });
    scenario.units.push(place_unit(33, 1, UnitKind::Infantry, 76_000, 70_000));
    let mut world = start_with(first_batch(), &scenario);
    let order = |units: &[u32], target: i64| Command::Capture { ids: ids(units), target, queue: false };
    decide(
        &mut world,
        vec![(
            1,
            vec![
                order(&[31], 20),
                order(&[32], 20),
                order(&[30], 12),
                order(&[30], 21),
                order(&[33], 22),
                order(&[30], 20),
            ],
        )],
    );
    assert_eq!(
        reasons(&world, 1),
        vec![
            (0, Reason::NotAllowed),
            (1, Reason::NotReady),
            (2, Reason::NotAllowed),
            (3, Reason::NotAllowed),
            (4, Reason::NotReady)
        ]
    );
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![order(&[30], 20)])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::FeatureOff)]);
}

// Why: 规则 9.2、9.4 和 16.2：走到距离内的那个 tick 开始引导并算第 1 个 tick，第 channel_ms / tick_ms 个 tick 的第 5 步易主；同一 tick 的第 6 步按新主人的电网重算，接得上就重启。
#[test]
fn a_channel_takes_the_rule_time_and_moves_the_structure_into_the_new_grid() {
    let rules = first_batch();
    let mut scenario = field();
    scenario.units.push(place_unit(30, 1, UnitKind::Infantry, 42_000, 56_000));
    let mut world = start_with(rules.clone(), &scenario);
    capture(&mut world, 1, &[30], 20, false);
    assert!(reasons(&world, 1).is_empty(), "{:?}", reasons(&world, 1));
    run_until(&mut world, 200, |world| unit(world, 30).channel.is_some());
    let channel = unit(&world, 30).channel.expect("开始引导");
    assert_eq!((channel.target, channel.done_ms), (20, rules.game.tick_ms), "开始引导的 tick 算第 1 个");
    let view = state(&mut world, 1);
    let mine = view.units.iter().find(|view| view.id == 30).and_then(|view| view.channel).expect("局面里有引导");
    assert_eq!((mine.op, mine.target, mine.total), (ChannelOp::Capture, 20, Some(rules.capture.channel_ms)));
    ticks(&mut world, channel_ticks(&rules) - 2);
    assert_eq!(structure(&world, 20).owner, 2);
    tick(&mut world);
    let taken = structure(&world, 20);
    assert_eq!((taken.owner, taken.team), (1, 1), "第 channel_ms / tick_ms 个 tick 易主");
    assert_eq!(taken.power, Power::Grid, "接上新主人的电网");
    assert_eq!(taken.reboot_ms, rules.network.reboot_ms - rules.game.tick_ms, "接上后重启");
    assert!(unit(&world, 30).channel.is_none() && unit(&world, 30).order.is_none(), "引导完成，指令完成");
    for player in [1, 2] {
        let events = state(&mut world, player).events;
        assert!(
            events.iter().any(|event| matches!(event, Event::Captured { id: 20, from: 2, to: 1, .. })),
            "选手 {player} 收到易主事件：{events:?}"
        );
    }
}

#[test]
fn new_orders_break_the_channel_but_queued_ones_do_not() {
    let rules = first_batch();
    let mut scenario = field();
    scenario.units.push(place_unit(30, 1, UnitKind::Infantry, 42_000, 56_000));
    let mut world = start_with(rules, &scenario);
    capture(&mut world, 1, &[30], 20, false);
    run_until(&mut world, 200, |world| unit(world, 30).channel.is_some());
    to_decision_tick(&mut world);
    decide(&mut world, vec![(1, vec![Command::Move { ids: ids(&[30]), x: 42_000, y: 70_000, queue: true }])]);
    assert!(unit(&world, 30).channel.is_some(), "排队的指令不打断引导");
    to_decision_tick(&mut world);
    decide(&mut world, vec![(1, vec![Command::Move { ids: ids(&[30]), x: 42_000, y: 70_000, queue: false }])]);
    assert!(unit(&world, 30).channel.is_none(), "新的不排队指令打断引导");
    assert!(broken(&state(&mut world, 1).events, 30));
    assert_eq!(structure(&world, 20).owner, 2);
}

#[test]
fn starving_breaks_the_channel_and_finishes_the_order() {
    let rules = first_batch();
    let mut scenario = field();
    scenario.units.push(ScenarioUnit { rations: Some(3), ..place_unit(30, 1, UnitKind::Infantry, 42_000, 56_000) });
    let mut world = start_with(rules.clone(), &scenario);
    capture(&mut world, 1, &[30], 20, false);
    run_until(&mut world, 200, |world| unit(world, 30).channel.is_some());
    run_until(&mut world, channel_ticks(&rules), |world| unit(world, 30).channel.is_none());
    assert!(world.is_starved(unit(&world, 30)));
    assert!(unit(&world, 30).order.is_none(), "引导作废，指令完成");
    assert_eq!(structure(&world, 20).owner, 2);
    assert!(broken(&state(&mut world, 1).events, 30));
}

// Why: 磁暴时远处的中继塔断开、可以夺取；磁暴结束后恢复供电，正在引导的作废，还没走到的指令直接完成（规则 9.3）。
fn cut_by_storm() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![
        core(1, 1, 16_000, 48_000),
        core(2, 2, 88_000, 88_000),
        place_structure(23, 2, StructureKind::Relay, 76_000, 88_000),
        place_structure(24, 2, StructureKind::Relay, 62_000, 88_000),
    ];
    scenario.units.push(place_unit(34, 1, UnitKind::Infantry, 62_000, 82_000));
    scenario.units.push(place_unit(36, 1, UnitKind::Infantry, 62_000, 70_500));
    scenario.storms = Some(vec![StormSpan { start_ms: 1_000, end_ms: 3_000 }]);
    scenario
}

#[test]
fn regained_power_breaks_the_channel_or_finishes_the_walk() {
    let rules = first_batch();
    let mut world = start_with(rules.clone(), &cut_by_storm());
    assert_eq!(structure(&world, 24).power, Power::Grid);
    run_until(&mut world, 40, |world| world.tick > 21 && world.decision_due());
    assert_eq!(structure(&world, 24).power, Power::Unpowered, "磁暴时断开");
    capture(&mut world, 1, &[34], 24, false);
    to_decision_tick(&mut world);
    capture(&mut world, 1, &[36], 24, false);
    assert!(reasons(&world, 1).is_empty(), "{:?}", reasons(&world, 1));
    run_until(&mut world, 40, |world| unit(world, 34).channel.is_some());
    let after = 3_000 / rules.game.tick_ms + 1;
    run_until(&mut world, 200, |world| world.tick > after + 1);
    assert_eq!(structure(&world, 24).power, Power::Grid, "磁暴结束后恢复供电");
    assert!(unit(&world, 34).channel.is_none() && unit(&world, 34).order.is_none(), "恢复供电，引导作废");
    assert!(unit(&world, 36).channel.is_none() && unit(&world, 36).order.is_none(), "还没走到，指令直接完成");
    let events = state(&mut world, 1).events;
    assert!(broken(&events, 34));
    assert!(!broken(&events, 36), "没开始引导就没有中断");
    assert_eq!(structure(&world, 24).owner, 2);
}

fn three_way(teams: [u32; 3]) -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.players = teams.iter().map(|team| ScenarioPlayer { team: *team, energy: None }).collect();
    scenario.structures = vec![
        core(1, 1, 8_000, 8_000),
        core(2, 2, 88_000, 8_000),
        core(3, 3, 88_000, 88_000),
        place_structure(25, 3, StructureKind::Relay, 48_000, 48_000),
    ];
    scenario.units.push(place_unit(40, 2, UnitKind::Infantry, 43_500, 48_000));
    scenario.units.push(place_unit(41, 1, UnitKind::Infantry, 52_500, 48_000));
    scenario
}

fn finish_both(world: &mut World, rules: &Rules) {
    decide(
        world,
        vec![
            (1, vec![Command::Capture { ids: ids(&[41]), target: 25, queue: false }]),
            (2, vec![Command::Capture { ids: ids(&[40]), target: 25, queue: false }]),
        ],
    );
    assert!(unit(world, 40).channel.is_some() && unit(world, 41).channel.is_some(), "两个步兵同一 tick 开始引导");
    ticks(world, channel_ticks(rules) - 1);
    assert!(unit(world, 40).channel.is_none() && unit(world, 41).channel.is_none());
}

// Why: 规则 9.5：不同队伍同一 tick 完成全部失败；同一队的归其中编号最小的步兵的主人。
#[test]
fn simultaneous_captures_fail_across_teams_and_go_to_the_lowest_id_within_a_team() {
    let rules = first_batch();
    let mut world = start_with(rules.clone(), &three_way([1, 2, 3]));
    finish_both(&mut world, &rules);
    assert_eq!(structure(&world, 25).owner, 3, "不同队伍同时完成，全部失败");
    assert!(broken(&state(&mut world, 1).events, 41) && broken(&state(&mut world, 2).events, 40));
    let mut world = start_with(rules.clone(), &three_way([1, 1, 2]));
    finish_both(&mut world, &rules);
    assert_eq!(structure(&world, 25).owner, 2, "同队同时完成，归编号最小的步兵 40 的主人");
}
