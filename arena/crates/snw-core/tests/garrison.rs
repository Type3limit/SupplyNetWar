mod common;

use common::*;
use snw_core::{MatchSetup, World};
use snw_geometry::grid::Point;
use snw_protocol::{Command, Reason, Stance, StructureKind as S, UnitKind as U};

fn enter(ids: &[u32]) -> Command {
    Command::Garrison { ids: common::ids(ids), target: 3, queue: false }
}

fn village() -> snw_core::Scenario {
    let mut scene = duel();
    scene.structures.push(place_structure(3, 0, S::House, 32000, 32000));
    scene.units.push(place_unit(10, 1, U::Infantry, 29000, 32000));
    scene
}

#[test]
fn rivals_entering_together_do_not_share_a_house_and_the_last_exit_releases_it() {
    let mut s = village();
    s.units.push(place_unit(11, 2, U::Infantry, 35000, 32000));
    let mut world = start(&s);
    decide(&mut world, vec![(1, vec![enter(&[10])]), (2, vec![enter(&[11])])]);
    assert_eq!(structure(&world, 3).team, 1);
    assert!(unit(&world, 10).is_sheltered());
    assert!(!unit(&world, 11).is_sheltered());
    assert!(!world.sees_unit(2, unit(&world, 10)));
    assert_eq!(world.pop(1), 1);
    to_decision(&mut world);
    decide(
        &mut world,
        vec![(1, vec![Command::Scrap { id: 3 }, Command::Stop { ids: vec![10] }]), (2, vec![enter(&[11])])],
    );
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotAllowed)]);
    assert_eq!(reasons(&world, 2), vec![(0, Reason::NotAllowed)]);
    assert_eq!(structure(&world, 3).owner, 0);
    assert!(!unit(&world, 10).is_sheltered());
    to_decision(&mut world);
    decide(&mut world, vec![(2, vec![enter(&[11])])]);
    assert!(unit(&world, 11).is_sheltered());
    assert_eq!(structure(&world, 3).team, 2);
}

#[test]
fn reaching_the_threshold_ejects_everyone_and_prevents_reentry() {
    let mut s = village();
    s.structures[2].hp = Some(149);
    s.units.push(place_unit(11, 1, U::Infantry, 29000, 33500));
    s.units.push(place_unit(12, 2, U::Heavy, 36000, 32000));
    s.units[2].stance = Some(Stance::Passive);
    let mut world = start(&s);
    decide(&mut world, vec![(1, vec![enter(&[10, 11])])]);
    to_decision(&mut world);
    assert!(unit(&world, 10).is_sheltered() && unit(&world, 11).is_sheltered());
    decide(&mut world, vec![(2, vec![Command::Attack { ids: vec![12], target: 3, queue: false }])]);
    assert_eq!(structure(&world, 3).hp, 112);
    assert_eq!(structure(&world, 3).owner, 0);
    for id in [10, 11] {
        let u = unit(&world, id);
        assert!(!u.is_sheltered());
        assert!(!snw_geometry::slide::touches_blocked(world.passability(), u.class, u.pos));
    }
    assert_ne!(unit(&world, 10).pos, unit(&world, 11).pos);
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![enter(&[10])])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotReady)]);
    run_until(&mut world, 180, |w| w.structure(3).is_none());
    assert!(!world.passability().is_blocked(32, 32));
}

#[test]
fn tree_blocks_a_choke_until_explicitly_cleared() {
    let mut s = duel();
    paint(&mut s.rows, block(31, 0, 33, 31), '#');
    paint(&mut s.rows, block(31, 33, 33, SIDE), '#');
    s.structures.push(place_structure(3, 0, S::Tree, 32000, 32000));
    s.units.push(place_unit(10, 1, U::Sapper, 28000, 32000));
    let mut world = start(&s);
    let go = Command::Move { ids: vec![10], x: 40000, y: 32000, queue: false };
    decide(&mut world, vec![(1, vec![go.clone()])]);
    ticks(&mut world, 79);
    assert!(unit(&world, 10).pos.x < 31000);
    assert_eq!(structure(&world, 3).hp, 48);
    decide(&mut world, vec![(1, vec![Command::Clear { ids: vec![10], target: 3, queue: false }])]);
    assert!(world.structure(3).is_none());
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![go])]);
    run_until(&mut world, 100, |w| unit(w, 10).pos.x > 38000);
}

#[test]
fn infantry_routes_to_house_and_fires_from_cover() {
    let mut s = village();
    s.units[0].x = 20000;
    s.units.push(place_unit(11, 2, U::Infantry, 44000, 32000));
    s.units.push(place_unit(12, 1, U::Scout, 26000, 34000));
    let mut world = start(&s);
    decide(&mut world, vec![(1, vec![enter(&[12]), enter(&[10])])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotAllowed)]);
    run_until(&mut world, 100, |w| unit(w, 10).is_sheltered());
    tick(&mut world);
    assert_eq!(unit(&world, 11).hp, 57);
    assert!(world.structure(3).unwrap().component.is_none());
}

#[test]
fn generated_landmarks_repeat_without_blocking_fords_or_ramps() {
    let setup = MatchSetup { seed: 381001, teams: vec![vec![0], vec![1]], spawn_rotation: 0 };
    let world = World::new(rules(), &setup).unwrap();
    let rotated = World::new(rules(), &MatchSetup { spawn_rotation: 1, ..setup }).unwrap();
    assert!(world.structures.iter().any(|s| s.kind == S::House
        && world.hubs.iter().any(|hub| s.pos.d2(*hub) <= i64::from(world.rules.supply.range).pow(2))));
    for kind in [S::Tree, S::House] {
        let layout =
            |w: &World| w.structures.iter().filter(|s| s.kind == kind).map(|s| (s.id, s.pos)).collect::<Vec<_>>();
        let objects = layout(&world);
        assert!(!objects.is_empty());
        assert_eq!(objects, layout(&rotated));
        for (id, _) in objects {
            for (x, y) in structure(&world, id).footprint().cells() {
                let cell = world.grid.index(x, y);
                assert!(!world.map.ford_cells.contains(&cell) && !world.map.ramp_cells.contains(&cell));
            }
        }
    }
}

// 自然地形的地图上，民居沿着短街成排，树几棵一丛。
#[test]
fn natural_maps_line_houses_along_streets_and_grow_trees_in_copses() {
    let rules = rules();
    let expected = [rules.map.houses_per_player * 2, rules.map.trees_per_player * 2];
    let mut grouped = [0; 2];
    let seeds = 381001..381013_u64;
    for seed in seeds.clone() {
        let setup = MatchSetup { seed, teams: vec![vec![0], vec![1]], spawn_rotation: 0 };
        let world = World::new(rules.clone(), &setup).unwrap();
        for (index, (kind, reach)) in [(S::House, 12_000_i64), (S::Tree, 3_000)].into_iter().enumerate() {
            let all: Vec<_> = world.structures.iter().filter(|s| s.kind == kind).map(|s| s.pos).collect();
            assert_eq!(all.len() as u32, expected[index], "种子 {seed} 的 {kind:?} 数量");
            let beside = |a: &Point| all.iter().any(|b| b != a && a.d2(*b) <= reach * reach);
            grouped[index] += all.iter().filter(|at| beside(at)).count() as u32;
        }
    }
    for (count, each) in grouped.into_iter().zip(expected) {
        assert!(count * 5 >= each * seeds.clone().count() as u32 * 4, "只有 {count} 个挨着同类");
    }
}

#[test]
fn new_defenses_require_grid_and_lance_has_a_blind_zone() {
    for kind in [S::Lance, S::Bunker] {
        let mut s = duel();
        s.structures.push(place_structure(3, 1, kind, 32000, 32000));
        s.units.push(place_unit(10, 2, U::Infantry, 40500, 32000));
        let mut world = start(&s);
        tick(&mut world);
        assert_eq!(unit(&world, 10).hp, 60);
    }
    for (kind, x, expected) in [(S::Bunker, 27000, 54), (S::Lance, 27000, 60), (S::Lance, 30000, 0)] {
        let mut s = duel();
        s.structures.push(place_structure(3, 1, kind, 22000, 8000));
        s.units.push(place_unit(10, 2, U::Infantry, x, 8000));
        let mut world = start(&s);
        tick(&mut world);
        assert_eq!(world.unit(10).map_or(0, |u| u.hp), expected, "{kind:?}");
    }
}

#[test]
fn capacity_is_enforced_when_separate_groups_arrive_and_a_direct_hit_can_destroy_a_house() {
    let mut s = village();
    for (id, x, y) in [(11, 35000, 32000), (12, 32000, 29000), (13, 32000, 35000), (14, 35000, 33500)] {
        s.units.push(place_unit(id, 1, U::Infantry, x, y));
    }
    s.structures[2].hp = Some(120);
    for i in 0..4 {
        let mut heavy = place_unit(20 + i, 2, U::Heavy, 37000, 29000 + 2000 * i as i32);
        heavy.stance = Some(Stance::Passive);
        s.units.push(heavy);
    }
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![enter(&[10, 11, 12]), enter(&[13, 14])])]);
    assert_eq!(w.units.iter().filter(|u| u.is_sheltered()).count(), 4);
    to_decision(&mut w);
    decide(
        &mut w,
        vec![
            (1, vec![enter(&[14])]),
            (2, vec![Command::Attack { ids: vec![20, 21, 22, 23], target: 3, queue: false }]),
        ],
    );
    assert_eq!(reasons(&w, 1), vec![(0, Reason::Limit)]);
    assert!(w.structure(3).is_none());
    assert!(
        w.units
            .iter()
            .all(|u| !u.is_sheltered() && !snw_geometry::slide::touches_blocked(w.passability(), u.class, u.pos))
    );
    assert_eq!(w.pop(1), 5);
}
