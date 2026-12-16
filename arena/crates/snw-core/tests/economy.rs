mod common;

use common::*;
use snw_core::{Scenario, ScenarioPlayer, ScenarioStructure, ScenarioUnit, World};
use snw_protocol::{Command, Stance, StructureKind, UnitKind};

fn wide() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario
}

fn run_to(world: &mut World, last: u32) {
    while world.tick <= last {
        tick(world);
    }
}

#[test]
fn extractors_mine_what_is_left_and_stop_at_zero() {
    let rules = rules();
    let mut scenario = wide();
    scenario.ores.push(ore(28_000, 40_000, 1));
    scenario.structures.push(place_structure(10, 1, StructureKind::Extractor, 28_000, 40_000));
    let mut world = start(&scenario);
    let energy = world.player(1).energy;
    let second = rules.ticks_per_second();
    run_to(&mut world, second);
    assert_eq!(world.player(1).energy, energy + rules.economy.core_income + 1);
    assert_eq!(world.ores[0].reserve, 0);
    run_to(&mut world, 2 * second);
    assert_eq!(world.player(1).energy, energy + 2 * rules.economy.core_income + 1);
}

#[test]
fn upkeep_charges_grid_structures_and_units_only() {
    let rules = rules();
    let mut scenario = wide();
    scenario.structures.extend([
        place_structure(10, 1, StructureKind::Relay, 32_000, 48_000),
        ScenarioStructure { charge: 100, ..place_structure(11, 1, StructureKind::Depot, 64_000, 48_000) },
        place_structure(12, 1, StructureKind::Relay, 64_000, 16_000),
    ]);
    scenario.units.push(place_unit(30, 1, UnitKind::Heavy, 16_000, 60_000));
    let mut world = start(&scenario);
    let energy = world.player(1).energy;
    let period = rules.game.upkeep_period_ms;
    run_to(&mut world, ms_to_ticks(&rules, period));
    let due = rules.structures[StructureKind::Relay].upkeep + rules.units[UnitKind::Heavy].upkeep;
    assert_eq!(world.player(1).energy, energy + rules.economy.core_income * period / 1000 - due);
}

fn brownout_scenario() -> Scenario {
    let rules = rules();
    let mut scenario = wide();
    scenario.players = vec![
        ScenarioPlayer { team: 1, energy: Some(0) },
        ScenarioPlayer { team: 2, energy: None },
        ScenarioPlayer { team: 1, energy: None },
    ];
    scenario.structures.extend([
        core(3, 3, 32_000, 48_000),
        place_structure(10, 1, StructureKind::Turret, 32_000, 32_000),
        place_site(11, 1, StructureKind::Turret, 16_000, 62_000),
    ]);
    let income = rules.economy.core_income * rules.game.upkeep_period_ms / 1000;
    let heavy = rules.units[UnitKind::Heavy].upkeep;
    let count = income / heavy + 1;
    for index in 0..count {
        scenario.units.push(place_unit(100 + index, 1, UnitKind::Heavy, 4_000 + 3_000 * index as i32, 88_000));
    }
    scenario.units.push(place_unit(40, 1, UnitKind::Heavy, 6_000, 58_000));
    scenario.units.push(place_unit(41, 1, UnitKind::Truck, 26_000, 58_000));
    let passive =
        |id, x, y| ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, 2, UnitKind::Infantry, x, y) };
    scenario.units.push(passive(50, 32_000, 6_000));
    scenario.units.push(passive(51, 4_000, 24_000));
    scenario
}

#[test]
fn brownout_pauses_progress_starves_supply_and_halves_turrets_until_the_next_upkeep() {
    let rules = rules();
    let mut world = start(&brownout_scenario());
    let upkeep = ms_to_ticks(&rules, rules.game.upkeep_period_ms);
    run_to(&mut world, upkeep);
    assert!(world.player(1).brownout);
    assert_eq!(world.player(1).energy, 0);
    let site_progress = structure(&world, 11).progress_ms;
    let cargo = unit(&world, 41).cargo;
    let rations = unit(&world, 40).rations;
    decide(
        &mut world,
        vec![
            (3, vec![Command::Give { to: 1, amount: 100 }]),
            (
                2,
                vec![
                    Command::Move { ids: ids(&[50]), x: 32_000, y: 22_000, queue: false },
                    Command::Move { ids: ids(&[51]), x: 4_000, y: 44_000, queue: false },
                ],
            ),
        ],
    );
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![Command::Train { at: 1, kind: UnitKind::Infantry }])]);
    let paid = world.player(1).energy;
    assert_eq!(
        paid,
        100 * rules.economy.give_efficiency_pct / 100 - rules.units[UnitKind::Infantry].cost,
        "限电时照常下单扣款"
    );
    let full = rules.units[UnitKind::Infantry].hp;
    let turret = rules.structures[StructureKind::Turret].weapon().map_or(0, |weapon| weapon.attack);
    let core_gun = rules.structures[StructureKind::Core].weapon().map_or(0, |weapon| weapon.attack);
    run_until(&mut world, 200, |world| unit(world, 50).hp < full);
    assert_eq!(unit(&world, 50).hp, full - turret * rules.economy.brownout_attack_pct / 100, "炮塔的攻击力减半");
    run_until(&mut world, 200, |world| unit(world, 51).hp < full);
    assert_eq!(unit(&world, 51).hp, full - core_gun, "核心不受限电影响");
    run_to(&mut world, 2 * upkeep - 1);
    assert_eq!(structure(&world, 11).progress_ms, site_progress, "限电时施工暂停");
    assert_eq!(structure(&world, 1).training.map(|training| training.done_ms), Some(0), "限电时训练暂停");
    assert_eq!(unit(&world, 41).cargo, cargo, "限电时补给车不装货");
    let seconds = (2 * upkeep - 1 - upkeep) / rules.ticks_per_second();
    assert_eq!(unit(&world, 40).rations, rations - rules.supply.decay * seconds, "限电时按不在补给范围内扣口粮");
    tick(&mut world);
    assert!(!world.player(1).brownout, "下一次收维护费时解除");
}
