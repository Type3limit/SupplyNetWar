mod common;

use common::*;
use snw_core::{Scenario, ScenarioPlayer, ScenarioUnit, World};
use snw_protocol::{Command, Power, Reason, Stance, StructureKind, UnitKind};

fn wide() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario
}

fn passive(id: u32, owner: u32, kind: UnitKind, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

fn seen_units(world: &mut World, player: u32) -> Vec<u32> {
    let mut seen: Vec<u32> =
        state(world, player).units.iter().filter(|unit| unit.owner != player).map(|unit| unit.id).collect();
    seen.sort_unstable();
    seen
}

#[test]
fn team_vision_is_the_union_measured_from_observer_to_body() {
    let rules = rules();
    let sight = rules.units[UnitKind::Infantry].vision as i32;
    let radius = rules.units[UnitKind::Infantry].radius as i32;
    let mut scenario = wide();
    scenario.players.push(ScenarioPlayer { team: 1, energy: None });
    scenario.structures.push(core(3, 3, 80_000, 16_000));
    scenario.structures.push(place_structure(20, 2, StructureKind::Relay, 40_000 - sight - 1_000, 20_000));
    scenario.units.extend([
        passive(10, 1, UnitKind::Infantry, 40_000, 20_000),
        passive(30, 2, UnitKind::Infantry, 40_000 + sight + radius, 20_000),
        passive(31, 2, UnitKind::Infantry, 40_000, 20_000 + sight + radius + 1),
        passive(11, 3, UnitKind::Infantry, 70_000, 60_000),
        passive(32, 2, UnitKind::Infantry, 70_000, 70_000),
    ]);
    let mut world = start(&scenario);
    let view = state(&mut world, 1);
    let mut seen: Vec<u32> = view.units.iter().filter(|unit| unit.team != 1).map(|unit| unit.id).collect();
    seen.sort_unstable();
    assert_eq!(seen, vec![30, 32], "边缘恰好在视野半径上的看得见，多 1 看不见；队友看见的我也看得见");
    assert!(view.structures.iter().any(|structure| structure.id == 20 && structure.visible), "建筑按到占地的距离判断");
}

#[test]
fn dark_structures_and_sites_see_only_a_little() {
    let rules = rules();
    let near = rules.vision.dark_structure as i32;
    let radius = rules.units[UnitKind::Infantry].radius as i32;
    let mut scenario = wide();
    scenario.structures.push(place_structure(20, 1, StructureKind::Relay, 48_000, 80_000));
    scenario.structures.push(place_site(21, 1, StructureKind::Relay, 32_000, 48_000));
    scenario.units.extend([
        passive(30, 2, UnitKind::Infantry, 48_000 + near + radius, 80_000),
        passive(31, 2, UnitKind::Infantry, 48_000, 80_000 + near + radius + 1),
    ]);
    let mut world = start(&scenario);
    assert_eq!(structure(&world, 20).power, Power::Unpowered);
    assert_eq!(seen_units(&mut world, 1), vec![30]);
    assert_eq!(rules.vision.site, rules.vision.dark_structure);
}

fn explored_cells(world: &World, team: u32) -> usize {
    (0..world.grid.cells()).filter(|cell| world.explored(team, *cell)).count()
}

#[test]
fn exploring_happens_only_before_decision_ticks_and_hubs_start_explored() {
    let mut scenario = wide();
    scenario.hubs.push(hub(64_000, 64_000));
    scenario.units.push(place_unit(10, 1, UnitKind::Raider, 40_000, 70_000));
    let mut world = start(&scenario);
    let hub_cell = world.grid.index(64, 64);
    assert!(world.explored(1, hub_cell) && world.explored(2, hub_cell), "枢纽的格子开局就已探明");
    decide(&mut world, vec![(1, vec![Command::Move { ids: ids(&[10]), x: 90_000, y: 70_000, queue: false }])]);
    let mut changes = 0;
    for _ in 0..40 {
        let before = explored_cells(&world, 1);
        tick(&mut world);
        let after = explored_cells(&world, 1);
        if !world.decision_due() {
            assert_eq!(before, after, "tick {} 不在决策 tick 之前，不该探明新格子", world.tick - 1);
        } else if after > before {
            changes += 1;
        }
    }
    assert!(changes >= 5);
}

#[test]
fn enemy_structures_are_remembered_until_their_footprint_is_seen_again() {
    let mut scenario = wide();
    scenario.structures.push(place_structure(20, 2, StructureKind::Relay, 52_000, 20_000));
    scenario.units.push(passive(10, 1, UnitKind::Infantry, 40_000, 20_000));
    scenario.units.push(passive(30, 2, UnitKind::Infantry, 44_000, 26_000));
    let mut world = start(&scenario);
    let first = state(&mut world, 1);
    assert!(first.structures.iter().any(|structure| structure.id == 20 && structure.visible));
    assert!(first.units.iter().any(|unit| unit.id == 30));
    decide(&mut world, vec![(1, vec![Command::Move { ids: ids(&[10]), x: 12_000, y: 20_000, queue: false }])]);
    run_until(&mut world, 400, |world| unit(world, 10).order.is_none() && world.decision_due());
    decide(&mut world, vec![(2, vec![Command::Scrap { id: 20 }])]);
    to_decision(&mut world);
    let away = state(&mut world, 1);
    let memory = away.structures.iter().find(|structure| structure.id == 20).expect("记得见过的敌方建筑");
    assert!(!memory.visible);
    assert!(memory.seen_ms < away.time_ms);
    assert!(!away.units.iter().any(|unit| unit.id == 30), "看不见的敌方单位不出现");
    decide(&mut world, vec![(1, vec![Command::Move { ids: ids(&[10]), x: 40_000, y: 20_000, queue: false }])]);
    run_until(&mut world, 400, |world| unit(world, 10).order.is_none() && world.decision_due());
    assert!(
        !state(&mut world, 1).structures.iter().any(|structure| structure.id == 20),
        "再次看到占地后忘掉已经没了的建筑"
    );
}

#[test]
fn enemy_private_details_are_hidden() {
    let mut scenario = wide();
    scenario.structures.push(snw_core::ScenarioStructure {
        charge: 50,
        ..place_structure(20, 2, StructureKind::Depot, 52_000, 20_000)
    });
    scenario.structures.push(place_site(21, 2, StructureKind::Turret, 52_000, 30_000));
    scenario.units.push(passive(10, 1, UnitKind::Infantry, 40_000, 20_000));
    scenario.units.push(ScenarioUnit { cargo: 50, ..place_unit(30, 2, UnitKind::Truck, 44_000, 26_000) });
    let mut world = start(&scenario);
    let view = state(&mut world, 1);
    for structure in view.structures.iter().filter(|structure| structure.owner == 2) {
        assert!(
            structure.progress.is_none() && structure.charge.is_none() && structure.attack_cd.is_none(),
            "{structure:?}"
        );
        assert!(structure.timers.is_none() && structure.target.is_none(), "{structure:?}");
    }
    let truck = view.units.iter().find(|unit| unit.id == 30).expect("看得见敌方补给车");
    assert!(truck.order.is_none() && truck.queue.is_none() && truck.cargo.is_none() && truck.rations.is_none());
    assert!(truck.attack_cd.is_none() && truck.stance.is_none());
    assert!(view.units.iter().find(|unit| unit.id == 10).is_some_and(|unit| unit.order.is_some()));
}

#[test]
fn a_coreless_player_keeps_working_on_a_teammate_grid() {
    let rules = rules();
    let mut scenario = wide();
    scenario.players.push(ScenarioPlayer { team: 1, energy: None });
    scenario.structures = vec![core(3, 3, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario.structures.push(place_structure(20, 1, StructureKind::Turret, 32_000, 48_000));
    scenario.units.push(passive(30, 2, UnitKind::Infantry, 32_000, 60_000));
    let mut world = start(&scenario);
    let energy = world.player(1).energy;
    assert_eq!(structure(&world, 20).power, Power::Grid);
    while world.tick <= rules.ticks_per_second() {
        tick(&mut world);
    }
    assert!(unit(&world, 30).hp < rules.units[UnitKind::Infantry].hp, "连着队友核心的炮塔照常开火");
    assert_eq!(world.player(1).energy, energy, "没有核心就没有核心收入");
}

#[test]
fn an_eliminated_team_loses_units_and_sites_but_leaves_dark_structures() {
    let mut scenario = wide();
    scenario.players.push(ScenarioPlayer { team: 3, energy: None });
    scenario.structures = vec![
        core(1, 1, 16_000, 48_000),
        snw_core::ScenarioStructure { hp: Some(1), ..core(2, 2, 80_000, 48_000) },
        core(3, 3, 48_000, 88_000),
        place_structure(20, 2, StructureKind::Relay, 80_000, 32_000),
        place_site(21, 2, StructureKind::Relay, 80_000, 64_000),
    ];
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 68_000, 48_000));
    scenario.units.push(passive(30, 2, UnitKind::Infantry, 70_000, 16_000));
    let mut world = start(&scenario);
    tick(&mut world);
    assert!(world.player(2).eliminated);
    assert!(world.unit(30).is_none() && world.structure(21).is_none());
    assert_eq!(structure(&world, 20).power, Power::Unpowered);
    assert!(!world.is_over());
}

#[test]
fn energy_moves_between_teammates_on_one_grid_at_the_give_rate() {
    let rules = rules();
    let mut scenario = wide();
    scenario.players.push(ScenarioPlayer { team: 1, energy: None });
    scenario.players.push(ScenarioPlayer { team: 1, energy: None });
    scenario.structures.push(core(3, 3, 32_000, 48_000));
    scenario.structures.push(core(4, 4, 80_000, 16_000));
    let mut world = start(&scenario);
    let (giver, taker) = (world.player(1).energy, world.player(3).energy);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                Command::Give { to: 3, amount: 100 },
                Command::Give { to: 2, amount: 10 },
                Command::Give { to: 4, amount: 10 },
            ],
        )],
    );
    assert_eq!(reasons(&world, 1), vec![(1, Reason::NotAllowed), (2, Reason::NoAnchor)]);
    assert_eq!(world.player(1).energy, giver - 100);
    assert_eq!(world.player(3).energy, taker + 100 * rules.economy.give_efficiency_pct / 100);
}
