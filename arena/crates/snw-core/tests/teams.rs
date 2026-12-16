mod common;

use common::*;
use snw_core::{Scenario, ScenarioPlayer, ScenarioStructure, ScenarioUnit, Submission, World};
use snw_protocol::{Command, InboxMsg, Reason, Say, Signal, Stance, StructureKind, UnitKind};

fn wide() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario
}

fn passive(id: u32, owner: u32, kind: UnitKind, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

fn with_teammate() -> Scenario {
    let mut scenario = wide();
    scenario.players.push(ScenarioPlayer { team: 1, energy: None });
    scenario.structures.push(core(3, 3, 32_000, 48_000));
    scenario
}

fn inbox(world: &mut World, player: u32) -> Vec<InboxMsg> {
    state(world, player).inbox
}

#[test]
fn team_messages_reach_only_teammates_at_the_next_decision() {
    let mut world = start(&with_teammate());
    for player in 1..=3 {
        assert!(inbox(&mut world, player).is_empty());
    }
    let say = Say { signal: Signal::Help, x: Some(40_000), y: Some(50_000), id: None, amount: None, text: None };
    let sent = world.tick;
    let mut submissions = silent(&world);
    submissions[0] = Submission::from_commands(&[], Some(say.clone()));
    world.step(&submissions);
    to_decision(&mut world);
    assert_eq!(inbox(&mut world, 3), vec![InboxMsg::new(1, sent, say)], "下一个决策 tick 送到队友");
    assert!(inbox(&mut world, 1).is_empty(), "不发给自己");
    assert!(inbox(&mut world, 2).is_empty(), "敌方收不到");
    to_decision(&mut world);
    assert!(inbox(&mut world, 3).is_empty(), "只送一次");
}

#[test]
fn units_eat_beside_teammate_structures_and_teammate_trucks() {
    let rules = rules();
    let max = rules.units[UnitKind::Infantry].rations.unwrap_or(0);
    let mut scenario = with_teammate();
    scenario.units.extend([
        ScenarioUnit { rations: Some(max - 10), ..passive(10, 1, UnitKind::Infantry, 40_000, 48_000) },
        ScenarioUnit { rations: Some(0), ..passive(11, 1, UnitKind::Infantry, 70_000, 20_000) },
        ScenarioUnit { cargo: 50, ..passive(30, 3, UnitKind::Truck, 72_000, 20_000) },
        ScenarioUnit { rations: Some(0), ..passive(12, 1, UnitKind::Infantry, 70_000, 32_000) },
        ScenarioUnit { cargo: 50, ..passive(40, 2, UnitKind::Truck, 72_000, 32_000) },
    ]);
    let mut world = start(&scenario);
    while world.tick <= rules.ticks_per_second() {
        tick(&mut world);
    }
    assert_eq!(unit(&world, 10).rations, max - 10 + rules.supply.regen, "在队友核心的补给范围内回口粮");
    assert_eq!(unit(&world, 11).rations, rules.supply.truck_give, "队友的补给车送货");
    assert_eq!(unit(&world, 30).cargo, 50 - rules.supply.truck_give);
    assert_eq!(unit(&world, 12).rations, 0, "敌方的补给车不送");
    assert_eq!(unit(&world, 40).cargo, 50);
}

#[test]
fn any_team_can_capture_what_an_eliminated_team_left_behind() {
    let rules = first_batch();
    let mut scenario = wide();
    scenario.players.push(ScenarioPlayer { team: 3, energy: None });
    scenario.structures = vec![
        core(1, 1, 16_000, 48_000),
        ScenarioStructure { hp: Some(1), ..core(2, 2, 80_000, 48_000) },
        core(3, 3, 48_000, 88_000),
        place_structure(20, 2, StructureKind::Relay, 80_000, 32_000),
    ];
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 68_000, 48_000));
    scenario.units.push(passive(31, 3, UnitKind::Infantry, 80_000, 29_000));
    let mut world = start_with(rules.clone(), &scenario);
    tick(&mut world);
    assert!(world.player(2).eliminated);
    to_decision(&mut world);
    decide(&mut world, vec![(3, vec![Command::Capture { ids: ids(&[31]), target: 20, queue: false }])]);
    assert_eq!(reasons(&world, 3), Vec::<(i64, Reason)>::new());
    ticks(&mut world, ms_to_ticks(&rules, rules.capture.channel_ms));
    assert_eq!(structure(&world, 20).owner, 3, "被淘汰队伍留下的建筑谁都可以夺取");
}
