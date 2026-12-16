mod common;

use common::*;
use snw_core::Submission;
use snw_protocol::{Command, StructureKind, UnitKind};

#[test]
fn decision_ticks_are_one_past_a_multiple_of_decision_ticks() {
    let world = start(&duel());
    let every = world.rules.game.decision_ticks;
    for number in 1..=4 * every {
        assert_eq!(world.is_decision_tick(number), (number - 1) % every == 0, "tick {number}");
    }
}

#[test]
fn units_keep_their_orders_between_decisions_and_late_commands_are_ignored() {
    let mut scenario = duel();
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 20_000, 20_000));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::Move { ids: ids(&[10]), x: 40_000, y: 20_000, queue: false }])]);
    let mut last = unit(&world, 10).pos.x;
    while !world.decision_due() {
        let late = vec![Submission::from_commands(&[Command::Stop { ids: ids(&[10]) }], None), Submission::Silent];
        world.step(&late);
        let now = unit(&world, 10).pos.x;
        assert!(now > last, "tick {} 单位应当继续执行移动指令", world.tick - 1);
        last = now;
    }
}

#[test]
fn income_is_settled_once_per_second() {
    let mut world = start(&duel());
    let per_second = world.rules.ticks_per_second();
    let income = world.rules.economy.core_income;
    let energy = world.player(1).energy;
    while world.tick < per_second {
        tick(&mut world);
        assert_eq!(world.player(1).energy, energy, "tick {} 不该结算", world.tick - 1);
    }
    tick(&mut world);
    assert_eq!(world.player(1).energy, energy + income);
}

#[test]
fn upkeep_is_collected_only_at_the_upkeep_period() {
    let mut scenario = duel();
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 20_000, 12_000));
    let mut world = start(&scenario);
    let rules = world.rules.clone();
    let seconds = rules.game.upkeep_period_ms / 1000;
    let upkeep_tick = ms_to_ticks(&rules, rules.game.upkeep_period_ms);
    let energy = world.player(1).energy;
    let income = rules.economy.core_income;
    while world.tick < upkeep_tick {
        tick(&mut world);
    }
    assert_eq!(world.player(1).energy, energy + income * (seconds - 1));
    tick(&mut world);
    assert_eq!(world.player(1).energy, energy + income * seconds - rules.units[UnitKind::Infantry].upkeep);
}

#[test]
fn construction_completes_in_step_five_of_its_last_tick() {
    let mut world = start(&duel());
    let rules = world.rules.clone();
    decide(&mut world, vec![(1, vec![Command::Build { kind: StructureKind::Relay, x: 20_000, y: 8_000 }])]);
    let site = world.structures.iter().find(|structure| structure.kind == StructureKind::Relay).expect("工地").id;
    let done = 1 + ms_to_ticks(&rules, rules.structures[StructureKind::Relay].build_ms.unwrap_or(0)) - 1;
    while world.tick < done {
        assert!(!structure(&world, site).built, "tick {} 还不该完工", world.tick - 1);
        tick(&mut world);
    }
    assert!(!structure(&world, site).built);
    tick(&mut world);
    assert!(structure(&world, site).built);
}

#[test]
fn training_spawns_the_unit_on_its_last_tick() {
    let mut world = start(&duel());
    let rules = world.rules.clone();
    decide(&mut world, vec![(1, vec![Command::Train { at: 1, kind: UnitKind::Infantry }])]);
    let done = 1 + ms_to_ticks(&rules, rules.units[UnitKind::Infantry].train_ms) - 1;
    while world.tick < done {
        tick(&mut world);
        assert!(world.units.is_empty());
    }
    tick(&mut world);
    assert_eq!(world.units.len(), 1);
}
