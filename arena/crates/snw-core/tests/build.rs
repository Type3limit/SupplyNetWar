mod common;

use common::*;
use snw_core::{Scenario, ScenarioPlayer, ScenarioStructure};
use snw_protocol::{Command, Reason, StructureKind, UnitKind};

fn wide() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario
}

fn build(kind: StructureKind, x: i64, y: i64) -> Command {
    Command::Build { kind, x, y }
}

fn sites(world: &snw_core::World, owner: u32) -> usize {
    world.structures.iter().filter(|structure| structure.owner == owner && !structure.built).count()
}

#[test]
fn anchors_are_own_working_grid_structures_within_build_range() {
    let reach = i64::from(rules().network.build_range);
    let mut scenario = wide();
    scenario.players.push(ScenarioPlayer { team: 1, energy: None });
    scenario.structures.push(core(3, 3, 80_000, 16_000));
    scenario.structures.push(place_structure(10, 3, StructureKind::Relay, 32_000, 48_000));
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                build(StructureKind::Relay, 16_000, 48_000 + reach),
                build(StructureKind::Relay, 17_000, 48_000 - reach),
                build(StructureKind::Relay, 44_000, 48_000),
            ],
        )],
    );
    assert_eq!(reasons(&world, 1), vec![(1, Reason::NoAnchor), (2, Reason::NoAnchor)]);
    assert_eq!(sites(&world, 1), 1);
}

#[test]
fn coordinates_and_terrain_are_checked() {
    let mut scenario = wide();
    scenario.ores.push(ore(28_000, 40_000, 1000));
    scenario.rows[56].replace_range(20..24, "####");
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                build(StructureKind::Relay, 24_500, 48_000),
                build(StructureKind::Relay, 1_000, 48_000),
                build(StructureKind::Relay, 80_000, 60_000),
                build(StructureKind::Relay, 28_000, 40_000),
                build(StructureKind::Extractor, 24_000, 56_000),
                build(StructureKind::Extractor, 29_000, 40_000),
                build(StructureKind::Relay, 22_000, 56_000),
                build(StructureKind::Extractor, 28_000, 40_000),
            ],
        )],
    );
    let expected = vec![
        (0, Reason::BadFormat),
        (1, Reason::BadTerrain),
        (2, Reason::BadTerrain),
        (3, Reason::BadTerrain),
        (4, Reason::BadTerrain),
        (5, Reason::BadTerrain),
        (6, Reason::BadTerrain),
    ];
    assert_eq!(reasons(&world, 1), expected);
    assert_eq!(sites(&world, 1), 1);
}

#[test]
fn footprints_are_blocked_by_structures_and_enemies_but_push_friends_away() {
    let mut scenario = wide();
    scenario.units.push(place_unit(30, 2, UnitKind::Infantry, 16_000, 62_000));
    scenario.units.push(place_unit(31, 1, UnitKind::Infantry, 32_000, 48_000));
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                build(StructureKind::Relay, 20_000, 48_000),
                build(StructureKind::Relay, 16_000, 62_000),
                build(StructureKind::Relay, 32_000, 48_000),
            ],
        )],
    );
    assert_eq!(reasons(&world, 1), vec![(0, Reason::Blocked), (1, Reason::Blocked)]);
    let site = world.structures.iter().find(|structure| !structure.built).expect("工地");
    let rect = site.footprint();
    let pushed = unit(&world, 31);
    let half = site.half + pushed.radius;
    let outside = (pushed.pos.x - site.pos.x).abs() >= half || (pushed.pos.y - site.pos.y).abs() >= half;
    assert!(outside, "友方单位 {:?} 应当被推出占地 {:?}", pushed.pos, rect);
}

#[test]
fn rival_overlapping_builds_both_fail_and_own_overlaps_are_duplicates() {
    let mut scenario = wide();
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 48_000, 48_000)];
    let mut world = start(&scenario);
    let energy = world.player(1).energy;
    decide(
        &mut world,
        vec![
            (1, vec![build(StructureKind::Relay, 32_000, 48_000), build(StructureKind::Relay, 32_000, 50_000)]),
            (2, vec![build(StructureKind::Relay, 33_000, 48_000)]),
        ],
    );
    assert_eq!(reasons(&world, 1), vec![(1, Reason::Duplicate), (0, Reason::Blocked)]);
    assert_eq!(reasons(&world, 2), vec![(0, Reason::Blocked)]);
    assert_eq!(world.player(1).energy, energy, "失败的建造全额退款");
    assert_eq!(sites(&world, 1) + sites(&world, 2), 0);
}

#[test]
fn site_hp_starts_at_a_quarter_and_keeps_damage_on_completion() {
    let rules = rules();
    let spec = &rules.structures[StructureKind::Relay];
    let build_ms = spec.build_ms.unwrap_or(0);
    let mut scenario = wide();
    scenario.structures.push(ScenarioStructure {
        progress_ms: build_ms - 2 * rules.game.tick_ms,
        ..place_site(10, 1, StructureKind::Relay, 32_000, 48_000)
    });
    scenario.units.push(place_unit(30, 2, UnitKind::Infantry, 32_000, 58_000));
    let mut world = start(&scenario);
    assert_eq!(structure(&world, 10).hp, spec.hp * rules.network.site_hp_pct / 100);
    decide(&mut world, vec![(2, vec![Command::Attack { ids: ids(&[30]), target: 10, queue: false }])]);
    let rifle = rules.units[UnitKind::Infantry].weapon().unwrap();
    assert!(!structure(&world, 10).built);
    tick(&mut world);
    assert!(structure(&world, 10).built);
    assert_eq!(structure(&world, 10).hp, spec.hp - rifle.attack * rifle.structure_damage_pct / 100);
}

#[test]
fn scrapping_voids_other_orders_on_the_structure_but_not_builds_it_anchored() {
    let mut scenario = wide();
    scenario.structures.push(place_structure(10, 1, StructureKind::Factory, 32_000, 48_000));
    let mut world = start(&scenario);
    let energy = world.player(1).energy;
    let cost = world.rules.structures[StructureKind::Relay].cost.unwrap_or(0);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                Command::Scrap { id: 10 },
                Command::Train { at: 10, kind: UnitKind::Infantry },
                build(StructureKind::Relay, 44_000, 48_000),
            ],
        )],
    );
    assert!(world.structure(10).is_none());
    assert_eq!(reasons(&world, 1), vec![(1, Reason::NoSuchEntity)]);
    assert_eq!(sites(&world, 1), 1);
    assert_eq!(world.player(1).energy, energy - cost);
}
