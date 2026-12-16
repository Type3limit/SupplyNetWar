mod common;

use common::*;
use snw_core::Scenario;
use snw_protocol::{Command, Power, Reason, Stance, StructureKind, UnitKind};

fn wide() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario
}

fn power(world: &snw_core::World, id: u32) -> Power {
    structure(world, id).power
}

#[test]
fn links_reach_exactly_the_link_range() {
    let reach = rules().network.link_range as i32;
    let mut scenario = wide();
    scenario.structures.push(place_structure(10, 1, StructureKind::Relay, 16_000 + reach, 48_000));
    scenario.structures.push(place_structure(11, 1, StructureKind::Relay, 17_000, 48_000 - reach));
    let world = start(&scenario);
    assert_eq!(power(&world, 10), Power::Grid);
    assert_eq!(power(&world, 11), Power::Unpowered);
}

#[test]
fn sites_do_not_conduct_and_join_the_grid_on_completion() {
    let rules = rules();
    let build_ms = rules.structures[StructureKind::Relay].build_ms.unwrap_or(0);
    let mut scenario = wide();
    scenario.structures.push(snw_core::ScenarioStructure {
        progress_ms: build_ms - rules.game.tick_ms,
        ..place_site(10, 1, StructureKind::Relay, 32_000, 48_000)
    });
    scenario.structures.push(place_structure(11, 1, StructureKind::Relay, 48_000, 48_000));
    scenario.structures.push(place_structure(12, 1, StructureKind::Turret, 64_000, 48_000));
    scenario.units.push(snw_core::ScenarioUnit {
        stance: Some(Stance::Passive),
        ..place_unit(30, 2, UnitKind::Infantry, 64_000, 58_000)
    });
    let mut world = start(&scenario);
    assert_eq!(power(&world, 11), Power::Unpowered);
    assert_eq!(power(&world, 12), Power::Unpowered);
    tick(&mut world);
    assert!(structure(&world, 10).built);
    assert_eq!(power(&world, 10), Power::Grid);
    assert_eq!(structure(&world, 10).reboot_ms, 0, "完工时有电不需要重启");
    assert_eq!(power(&world, 11), Power::Grid);
    assert_eq!(power(&world, 12), Power::Grid, "重启中的建筑照常导通");
    let reboot_ticks = ms_to_ticks(&rules, rules.network.reboot_ms);
    let full = unit(&world, 30).hp;
    while world.tick <= reboot_ticks {
        tick(&mut world);
        assert_eq!(unit(&world, 30).hp, full, "tick {} 重启中的炮塔不该开火", world.tick - 1);
    }
    tick(&mut world);
    let shot = rules.structures[StructureKind::Turret].weapon().map_or(0, |weapon| weapon.attack);
    assert_eq!(unit(&world, 30).hp, full - shot, "重启结束的那个 tick 开火");
}

#[test]
fn destroying_a_cut_vertex_darkens_the_downstream_in_the_same_tick() {
    let mut scenario = wide();
    scenario.structures.push(snw_core::ScenarioStructure {
        hp: Some(1),
        ..place_structure(10, 1, StructureKind::Relay, 32_000, 48_000)
    });
    scenario.structures.push(place_structure(11, 1, StructureKind::Relay, 48_000, 48_000));
    scenario.units.push(place_unit(30, 2, UnitKind::Infantry, 32_000, 56_000));
    let mut world = start(&scenario);
    assert_eq!(power(&world, 11), Power::Grid);
    decide(&mut world, vec![(2, vec![Command::Attack { ids: ids(&[30]), target: 10, queue: false }])]);
    assert!(world.structure(10).is_none());
    assert_eq!(power(&world, 11), Power::Unpowered);
}

fn island() -> Scenario {
    let mut scenario = wide();
    scenario.ores.push(ore(64_000, 48_000, 1000));
    scenario.structures.extend([
        snw_core::ScenarioStructure { charge: 100, ..place_structure(20, 1, StructureKind::Depot, 48_000, 48_000) },
        place_structure(21, 1, StructureKind::Turret, 48_000, 64_000),
        place_structure(22, 1, StructureKind::Extractor, 64_000, 48_000),
        place_structure(23, 1, StructureKind::Factory, 48_000, 32_000),
    ]);
    scenario
}

#[test]
fn island_structures_fire_and_feed_but_do_not_produce_train_or_anchor() {
    let rules = rules();
    let mut scenario = island();
    scenario.units.push(snw_core::ScenarioUnit {
        stance: Some(Stance::Passive),
        ..place_unit(30, 2, UnitKind::Infantry, 48_000, 74_000)
    });
    scenario
        .units
        .push(snw_core::ScenarioUnit { rations: Some(10), ..place_unit(31, 1, UnitKind::Infantry, 54_000, 54_000) });
    let mut world = start(&scenario);
    for id in [20, 21, 22, 23] {
        assert_eq!(power(&world, id), Power::Island, "建筑 {id}");
    }
    let energy = world.player(1).energy;
    decide(
        &mut world,
        vec![(
            1,
            vec![
                Command::Train { at: 23, kind: UnitKind::Infantry },
                Command::Build { kind: StructureKind::Relay, x: 58_000, y: 60_000 },
            ],
        )],
    );
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotReady), (1, Reason::NoAnchor)]);
    assert!(unit(&world, 30).hp < rules.units[UnitKind::Infantry].hp, "孤岛的炮塔照常开火");
    while world.tick <= rules.ticks_per_second() {
        tick(&mut world);
    }
    assert_eq!(world.player(1).energy, energy + rules.economy.core_income, "孤岛的采集站不产能量");
    assert_eq!(unit(&world, 31).rations, 10 + rules.supply.regen, "孤岛的建筑照常补口粮");
}

#[test]
fn island_drain_counts_every_built_structure_and_takes_from_the_smallest_id_first() {
    let rules = rules();
    let mut scenario = wide();
    scenario.structures.extend([
        snw_core::ScenarioStructure { charge: 2, ..place_structure(20, 1, StructureKind::Depot, 48_000, 48_000) },
        snw_core::ScenarioStructure { charge: 100, ..place_structure(21, 1, StructureKind::Depot, 48_000, 64_000) },
        place_structure(22, 1, StructureKind::Relay, 64_000, 48_000),
    ]);
    let mut world = start(&scenario);
    let drain = 3 * rules.network.island_drain;
    while world.tick <= rules.ticks_per_second() {
        tick(&mut world);
    }
    assert_eq!(structure(&world, 20).charge, 0);
    assert_eq!(structure(&world, 21).charge, 100 - (drain - 2));
    while world.tick <= 2 * rules.ticks_per_second() {
        tick(&mut world);
    }
    assert_eq!(structure(&world, 21).charge, 100 - (drain - 2) - drain);
}

#[test]
fn an_exhausted_island_goes_dark_on_the_next_tick() {
    let rules = rules();
    let mut scenario = wide();
    scenario.structures.extend([
        snw_core::ScenarioStructure { charge: 2, ..place_structure(20, 1, StructureKind::Depot, 48_000, 48_000) },
        place_structure(21, 1, StructureKind::Relay, 64_000, 48_000),
    ]);
    let mut world = start(&scenario);
    while world.tick <= rules.ticks_per_second() {
        tick(&mut world);
    }
    assert_eq!(structure(&world, 20).charge, 0);
    assert_eq!(power(&world, 21), Power::Island);
    tick(&mut world);
    assert_eq!(power(&world, 20), Power::Unpowered);
    assert_eq!(power(&world, 21), Power::Unpowered);
}

#[test]
fn teammates_share_links_and_cores() {
    let mut scenario = wide();
    scenario.players.push(snw_core::ScenarioPlayer { team: 1, energy: None });
    scenario.structures.push(core(3, 3, 80_000, 16_000));
    scenario.structures.push(place_structure(10, 3, StructureKind::Relay, 32_000, 48_000));
    scenario.structures.push(place_structure(11, 1, StructureKind::Relay, 48_000, 48_000));
    let world = start(&scenario);
    assert_eq!(power(&world, 10), Power::Grid, "队友的核心给我的中继塔供电");
    assert_eq!(power(&world, 11), Power::Grid, "经过队友的中继塔连回我的核心");
}
