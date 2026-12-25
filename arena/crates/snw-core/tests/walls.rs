mod common;

use common::*;
use snw_protocol::{Command, Power, Reason, Stance, StructureKind, UnitKind};

fn wall(x: i64, y: i64) -> Command {
    Command::Build { kind: StructureKind::Wall, x, y }
}

#[test]
fn adjoining_walls_cost_energy_but_do_not_connect_or_extend_the_grid() {
    let rules = first_batch();
    let spec = &rules.structures[StructureKind::Wall];
    assert_eq!(spec.upkeep, 0);
    let mut scenario = duel();
    scenario.structures.push(place_structure(3, 1, StructureKind::Relay, 32_000, 8_000));
    let mut world = start_with(rules.clone(), &scenario);
    let before = world.player(1).energy;
    let width = i64::from(spec.size) * i64::from(CELL);
    decide(&mut world, vec![(1, vec![wall(20_000, 8_000), wall(20_000, 8_000 + width), wall(20_000, 8_000)])]);
    assert_eq!(reasons(&world, 1), vec![(2, Reason::Duplicate)]);
    assert_eq!(world.player(1).energy, before - 2 * spec.cost.unwrap());
    let segments: Vec<_> = world.structures.iter().filter(|s| s.kind == StructureKind::Wall).map(|s| s.id).collect();
    assert_eq!(segments.len(), 2);
    assert_eq!(structure(&world, segments[0]).hp, spec.hp * rules.network.site_hp_pct / 100);
    ticks(&mut world, rules.ticks_for(spec.build_ms.unwrap()) - 2);
    assert!(!structure(&world, segments[0]).built);
    tick(&mut world);
    for id in &segments {
        let s = structure(&world, *id);
        assert!(s.built && s.hp == spec.hp);
        assert_eq!((s.power, s.component), (Power::Unpowered, None));
    }
    assert_eq!(structure(&world, 3).power, Power::Unpowered);
    assert!(state(&mut world, 1).structures.iter().filter(|s| segments.contains(&s.id)).all(|s| s.comp.is_none()));
    while !world.decision_due() {
        tick(&mut world);
    }
    let id = i64::from(segments[0]);
    decide(&mut world, vec![(1, vec![wall(26_000, 8_000), Command::Overdrive { id }, Command::Scrap { id }])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NoAnchor), (1, Reason::NotAllowed)]);
    assert!(world.structure(segments[0]).is_none());
    assert!(world.structure(segments[1]).is_some());
}

fn passage(width: usize) -> snw_core::Scenario {
    let mut scenario = duel();
    paint(&mut scenario.rows, block(31, 0, 33, 31), '#');
    paint(&mut scenario.rows, block(31, 31 + width, 33, SIDE), '#');
    scenario
}

#[test]
fn blocked_units_can_break_through_the_wall_and_continue_their_order() {
    let mut scenario = passage(2);
    scenario.structures.push(place_structure(3, 2, StructureKind::Wall, 32_000, 32_000));
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 18_000, 32_000));
    let mut world = start_with(first_batch(), &scenario);
    let capture = Command::Capture { ids: vec![10], target: 3, queue: false };
    decide(&mut world, vec![(1, vec![capture])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotAllowed)]);
    to_decision(&mut world);
    let march = Command::Move { ids: vec![10], x: 47_000, y: 32_000, queue: false };
    decide(&mut world, vec![(1, vec![march])]);
    run_until(&mut world, 300, |world| unit(world, 10).order.is_none());
    assert!(unit(&world, 10).pos.x + unit(&world, 10).radius <= 31_000);
    assert_eq!(structure(&world, 3).hp, world.rules.structures[StructureKind::Wall].hp);
    scenario.units[0].x = 23_000;
    let mut world = start(&scenario);
    let attack = Command::AttackMove { ids: vec![10], x: 47_000, y: 32_000, queue: false };
    decide(&mut world, vec![(1, vec![attack])]);
    let weapon = world.rules.units[UnitKind::Infantry].weapon().unwrap();
    let damage = weapon.attack * weapon.structure_damage_pct / 100;
    let hp = world.rules.structures[StructureKind::Wall].hp;
    assert_eq!(structure(&world, 3).hp, hp - damage);
    let remaining = (hp.div_ceil(damage) - 1) * world.rules.ticks_for(weapon.cooldown_ms);
    ticks(&mut world, remaining - 1);
    assert!(world.structure(3).is_some());
    tick(&mut world);
    assert!(world.structure(3).is_none());
    run_until(&mut world, 200, |w| unit(w, 10).pos.x > 46_000);
}

#[test]
fn breaching_a_finished_wall_depends_on_damage_and_cooldown() {
    for kind in [UnitKind::Infantry, UnitKind::Raider, UnitKind::Heavy, UnitKind::Siege] {
        let distance = if kind == UnitKind::Siege { 12_000 } else { 6_000 };
        let mut scenario = duel();
        scenario.structures.push(place_structure(3, 2, StructureKind::Wall, 32_000, 32_000));
        scenario.units.push(place_unit(10, 1, kind, 32_000 - distance, 32_000));
        let mut world = start(&scenario);
        let hp = world.rules.structures[StructureKind::Wall].hp;
        let weapon = world.rules.units[kind].weapon().unwrap();
        let damage = (weapon.attack * weapon.structure_damage_pct / 100).max(world.rules.combat.min_damage);
        let hits = hp.div_ceil(damage);
        let elapsed_ms = (hits - 1) * weapon.cooldown_ms;
        let attack = Command::Attack { ids: vec![10], target: 3, queue: false };
        decide(&mut world, vec![(1, vec![attack])]);
        assert_eq!(structure(&world, 3).hp, hp - damage, "{kind:?}");
        for tick_index in 1..=world.rules.ticks_for(elapsed_ms) {
            assert!(world.structure(3).is_some(), "{kind:?}");
            tick(&mut world);
            let elapsed = tick_index * world.rules.game.tick_ms;
            let fired = elapsed.is_multiple_of(weapon.cooldown_ms);
            assert_eq!(unit(&world, 10).fired_at, fired.then_some(3), "{kind:?}，{elapsed} ms");
        }
        assert!(world.structure(3).is_none(), "{kind:?}");
    }
}

#[test]
fn units_route_around_a_standing_wall() {
    let mut scenario = duel();
    for (id, y) in [(3, 30_000), (4, 32_000), (5, 34_000)] {
        scenario.structures.push(place_structure(id, 2, StructureKind::Wall, 32_000, y));
    }
    scenario.units.push(place_unit(10, 1, UnitKind::Truck, 23_000, 32_000));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::Move { ids: vec![10], x: 41_000, y: 32_000, queue: false }])]);
    let mut crossed = false;
    for _ in 0..180 {
        let u = unit(&world, 10);
        if (31_000..33_000).contains(&u.pos.x) {
            assert!((u.pos.y - 32_000).abs() >= 3_000 + u.radius);
            crossed = true;
        }
        tick(&mut world);
    }
    assert!(crossed && unit(&world, 10).pos.x > 40_000);
}

#[test]
fn only_foot_units_and_gunships_can_pass_a_one_cell_gap() {
    let rules = rules();
    let radii = rules.unit_radii();
    for &kind in UnitKind::ALL {
        let mut scenario = passage(1);
        let mut entrant = place_unit(10, 1, kind, 24_500, 31_500);
        entrant.stance = Some(Stance::Passive);
        scenario.units.push(entrant);
        let mut world = start(&scenario);
        assert!(radii.contains(&rules.units[kind].radius));
        assert_eq!(unit(&world, 10).radius, rules.units[kind].radius as i32);
        decide(&mut world, vec![(1, vec![Command::Move { ids: vec![10], x: 40_500, y: 31_500, queue: false }])]);
        ticks(&mut world, 200);
        let passes = matches!(kind, UnitKind::Infantry | UnitKind::Assault | UnitKind::Sapper | UnitKind::Gunship);
        assert_eq!(unit(&world, 10).pos.x > 40_000, passes, "{kind:?}");
    }
}
