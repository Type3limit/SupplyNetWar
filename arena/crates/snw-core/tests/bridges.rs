// 河、桥和车辆：车辆只能走桥，徒步单位能涉水；桥能架，也能炸。
mod common;

use common::*;
use snw_core::{Scenario, World};
use snw_protocol::{Command, Power, Reason, Status, StructureKind as S, UnitKind as U};

const BRIDGE: u32 = 50;

// 一条 4 格宽的河从上到下穿过地图，桥正好跨在中间。
fn river(bridge: bool) -> Scenario {
    let mut scenario = duel();
    paint(&mut scenario.rows, block(30, 0, 34, SIDE), '~');
    if bridge {
        scenario.structures.push(place_structure(BRIDGE, 0, S::Bridge, 32_000, 32_000));
    }
    scenario
}

fn go(id: u32, x: i64, y: i64) -> Command {
    Command::Move { ids: ids(&[id]), x, y, queue: false }
}

fn over(world: &World, id: u32) -> bool {
    unit(world, id).pos.x > 36_000
}

#[test]
fn vehicles_need_the_bridge_and_infantry_can_wade() {
    for bridge in [false, true] {
        let mut scenario = river(bridge);
        scenario
            .units
            .extend([place_unit(10, 1, U::Heavy, 24_500, 32_500), place_unit(11, 1, U::Infantry, 24_500, 44_500)]);
        let mut world = start(&scenario);
        decide(&mut world, vec![(1, vec![go(10, 42_500, 32_500), go(11, 42_500, 44_500)])]);
        ticks(&mut world, 200);
        assert_eq!(over(&world, 10), bridge, "有桥：{bridge}");
        assert!(over(&world, 11), "步兵直接蹚过去");
        if !bridge {
            assert!(unit(&world, 10).pos.x <= 29_000 && unit(&world, 10).order.is_none(), "重甲停在岸边，指令结束");
        }
    }
}

#[test]
fn a_deck_is_dry_ground_for_everyone() {
    let mut scenario = river(true);
    scenario
        .units
        .extend([place_unit(10, 1, U::Infantry, 31_500, 32_500), place_unit(11, 1, U::Infantry, 31_500, 44_500)]);
    let world = start(&scenario);
    let full = world.step_length(unit(&world, 10));
    assert_eq!(world.step_length(unit(&world, 11)) * 2, full, "河里减速一半，桥面上不减速");
}

#[test]
fn sappers_build_a_bridge_that_belongs_to_nobody() {
    let mut scenario = river(false);
    scenario.units.extend([
        place_unit(10, 1, U::Sapper, 27_500, 32_500),
        place_unit(11, 1, U::Heavy, 24_500, 36_500),
        place_unit(20, 2, U::Raider, 44_500, 20_500),
    ]);
    let mut world = start(&scenario);
    let build = |x, y| Command::Build { kind: S::Bridge, x, y };
    decide(&mut world, vec![(1, vec![build(24_000, 32_000), build(32_000, 40_000), build(32_000, 32_000)])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::BadTerrain), (1, Reason::NoAnchor)], "没跨过河；工兵不在旁边");
    let site = world.structures.iter().find(|s| s.kind == S::Bridge).unwrap().clone();
    assert_eq!((site.owner, site.team, site.built), (1, 1, false), "工地归架桥的一方，对手会来打");
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![go(11, 42_500, 36_500)])]);
    let built_ms = world.rules.structures[S::Bridge].build_ms.unwrap();
    run_until(&mut world, built_ms / 50 + 5, |world| structure(world, site.id).built);
    let bridge = structure(&world, site.id);
    assert_eq!((bridge.owner, bridge.team, bridge.hp), (0, 0, world.rules.structures[S::Bridge].hp));
    to_decision(&mut world);
    for player in [1, 2] {
        let view = state(&mut world, player);
        let bridge = view.structures.iter().find(|s| s.id == site.id).unwrap();
        let deck = bridge.deck.unwrap();
        assert_eq!((deck.i, deck.j, deck.w, deck.h), (28, 30, 8, 4));
        assert_eq!((bridge.status, bridge.power), (Status::Online, Power::Unpowered));
    }
    decide(&mut world, vec![(1, vec![go(11, 42_500, 32_500)]), (2, vec![go(20, 22_500, 32_500)])]);
    ticks(&mut world, 60);
    assert_eq!(structure(&world, site.id).hp, world.rules.structures[S::Bridge].hp, "谁也不会自动打桥");
    run_until(&mut world, 200, |world| over(world, 11));
}

#[test]
fn a_falling_bridge_drowns_vehicles_and_wets_infantry() {
    let mut scenario = river(true);
    scenario.structures.last_mut().unwrap().hp = Some(40);
    scenario.units.extend([
        place_unit(10, 1, U::Heavy, 32_500, 32_500),
        place_unit(11, 1, U::Infantry, 31_500, 31_000),
        place_unit(12, 1, U::Heavy, 28_500, 32_500),
        place_unit(13, 1, U::Heavy, 20_500, 32_500),
        place_unit(20, 2, U::Sapper, 38_500, 29_500),
    ]);
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![
            (1, vec![go(13, 42_500, 32_500)]),
            (2, vec![Command::Clear { ids: ids(&[20]), target: i64::from(BRIDGE), queue: false }]),
        ],
    );
    run_until(&mut world, 100, |world| world.structure(BRIDGE).is_none());
    assert!(world.unit(10).is_none(), "车在河面上，掉下去报废");
    assert!(world.visible_wrecks(None).is_empty(), "沉在河里，没有残骸可收");
    assert_eq!(unit(&world, 11).hp, world.rules.units[U::Infantry].hp, "步兵落水后照常涉水");
    assert!(world.unit(12).is_some(), "车在桥头的岸上，没事");
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![go(11, 42_500, 31_500), go(13, 42_500, 32_500)])]);
    ticks(&mut world, 200);
    assert!(over(&world, 11) && !over(&world, 13));
}

#[test]
fn units_can_be_told_to_shoot_a_bridge() {
    let mut scenario = river(true);
    scenario.units.push(place_unit(10, 1, U::Siege, 15_500, 32_500));
    let mut world = start(&scenario);
    ticks(&mut world, 8);
    assert_eq!(unit(&world, 10).fired_at, None);
    decide(&mut world, vec![(1, vec![Command::Attack { ids: ids(&[10]), target: i64::from(BRIDGE), queue: false }])]);
    assert!(structure(&world, BRIDGE).hp < world.rules.structures[S::Bridge].hp);
}

#[test]
fn a_snapshot_keeps_the_decks() {
    let mut scenario = river(true);
    scenario.structures.push(place_site(51, 1, S::Bridge, 32_000, 48_000));
    let mut world = start(&scenario);
    let snapshot = world.snapshot();
    world.structures.clear();
    world.restore(&snapshot);
    let pass = world.passability();
    let heavy = pass.class_of(snw_geometry::passability::Mover {
        radius: world.rules.units[U::Heavy].radius,
        tread: snw_geometry::passability::Tread::Dry,
    });
    assert!(pass.passable(heavy, 32, 32) && !pass.passable(heavy, 32, 48), "建成的桥能走，工地还不能");
}
