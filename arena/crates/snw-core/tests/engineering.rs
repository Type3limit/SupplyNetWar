mod common;
use common::*;
use snw_core::ScenarioUnit;
use snw_protocol::{Command, Reason, Stance, StructureKind as S, UnitKind as U};

fn build(kind: S, x: i64, y: i64) -> Command {
    Command::Build { kind, x, y }
}
fn clear(id: i64, target: i64) -> Command {
    Command::Clear { ids: vec![id], target, queue: false }
}
fn enter(ids: &[i64]) -> Command {
    Command::Garrison { ids: ids.to_vec(), target: 3, queue: false }
}

#[test]
fn sapper_demolishes_enemy_walls_but_not_own_walls_or_other_buildings() {
    let mut s = duel();
    s.structures.extend([
        place_structure(3, 2, S::Wall, 32_000, 32_000),
        place_structure(4, 1, S::Wall, 28_000, 28_000),
        place_structure(5, 2, S::Relay, 34_000, 28_000),
    ]);
    s.units.push(place_unit(10, 1, U::Sapper, 29_000, 32_000));
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![clear(10, 4), clear(10, 5), clear(10, 3)])]);
    assert_eq!(reasons(&w, 1), vec![(0, Reason::NotAllowed), (1, Reason::NotAllowed)]);
    let e = w.rules.engineering.unwrap();
    let hp = w.rules.structures[S::Wall].hp;
    assert_eq!(structure(&w, 3).hp, hp - e.clear_damage);
    let last = (hp.div_ceil(e.clear_damage) - 1) * w.rules.ticks_for(e.clear_cooldown_ms);
    ticks(&mut w, last - 1);
    assert!(w.structure(3).is_some());
    tick(&mut w);
    assert!(w.structure(3).is_none() && w.structure(4).is_some() && w.structure(5).is_some());
}

#[test]
fn field_wall_supports_only_defenses_and_stops_helping_when_removed() {
    let mut s = duel();
    s.units.push(place_unit(10, 1, U::Sapper, 30_000, 32_000));
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![build(S::Turret, 32_000, 32_000), build(S::Wall, 32_000, 28_000)])]);
    assert_eq!(reasons(&w, 1), vec![(0, Reason::NoAnchor)]);
    let wall = w.structures.iter().find(|s| s.kind == S::Wall).unwrap().id;
    run_until(&mut w, 150, |w| w.decision_due() && structure(w, wall).built);
    decide(
        &mut w,
        vec![(
            1,
            vec![build(S::Relay, 32_000, 32_000), build(S::Turret, 32_000, 32_000), build(S::Fort, 26_000, 32_000)],
        )],
    );
    assert_eq!(reasons(&w, 1), vec![(0, Reason::NoAnchor), (2, Reason::NoAnchor)]);
    let turret = w.structures.iter().find(|s| s.kind == S::Turret).unwrap().id;
    to_decision(&mut w);
    let worked = structure(&w, turret).progress_ms;
    assert!(worked > 0);
    decide(&mut w, vec![(1, vec![Command::Scrap { id: wall.into() }])]);
    ticks(&mut w, 10);
    assert_eq!(structure(&w, turret).progress_ms, worked);
}

#[test]
fn only_owned_finished_walls_speed_up_fortifications() {
    for (owner, built, factor) in [(1, true, 2), (2, true, 1), (1, false, 1)] {
        let mut s = duel();
        let mut wall = place_structure(3, owner, S::Wall, 32_000, 28_000);
        wall.built = built;
        s.structures.push(wall);
        s.units.push(place_unit(10, 1, U::Sapper, 28_000, 32_000));
        let mut w = start(&s);
        decide(&mut w, vec![(1, vec![build(S::Fort, 32_000, 32_000)])]);
        assert!(reasons(&w, 1).is_empty());
        let fort = w.structures.iter().find(|s| s.kind == S::Fort).unwrap();
        assert_eq!(fort.progress_ms, factor * w.rules.game.tick_ms);
    }
}

#[test]
fn clearing_is_explicit_and_stops_as_soon_as_a_house_is_occupied() {
    let mut s = duel();
    s.structures.push(place_structure(3, 0, S::House, 32000, 32000));
    s.units.push(place_unit(10, 1, U::Sapper, 28000, 32000));
    s.units.push(place_unit(11, 2, U::Infantry, 35000, 32000));
    s.units[1].stance = Some(Stance::Passive);
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![clear(10, 3)]), (2, vec![clear(11, 3)])]);
    assert_eq!(reasons(&w, 2), vec![(0, Reason::NotAllowed)]);
    let remaining = structure(&w, 3).hp;
    assert_eq!(remaining, 272);
    to_decision(&mut w);
    decide(&mut w, vec![(2, vec![enter(&[11])])]);
    ticks(&mut w, 45);
    assert_eq!(structure(&w, 3).hp, remaining);
    assert!(unit(&w, 10).order.is_none());
    to_decision(&mut w);
    decide(&mut w, vec![(1, vec![clear(10, 3), Command::Attack { ids: vec![10], target: 3, queue: false }])]);
    assert_eq!(reasons(&w, 1), vec![(0, Reason::NotAllowed), (1, Reason::NotAllowed)]);
}

#[test]
fn fieldworks_need_a_local_worker_and_resume_after_return() {
    let mut s = duel();
    s.units.push(place_unit(10, 1, U::Sapper, 28000, 32000));
    s.units.push(place_unit(11, 1, U::Infantry, 8000, 15000));
    let mut w = start(&s);
    decide(
        &mut w,
        vec![(
            1,
            vec![
                build(S::SupplyStation, 8000, 16000),
                build(S::Fort, 32000, 32000),
                build(S::SupplyStation, 24000, 32000),
            ],
        )],
    );
    assert_eq!(reasons(&w, 1), vec![(0, Reason::NoAnchor), (2, Reason::NoAnchor)]);
    let id = w.structures.iter().find(|s| s.kind == S::Fort).unwrap().id;
    to_decision(&mut w);
    decide(&mut w, vec![(1, vec![Command::Move { ids: vec![10], x: 17000, y: 32000, queue: false }])]);
    ticks(&mut w, 180);
    assert!(!structure(&w, id).built);
    let done = structure(&w, id).progress_ms;
    assert!(done > 0);
    ticks(&mut w, 20);
    assert_eq!(structure(&w, id).progress_ms, done);
    to_decision(&mut w);
    decide(&mut w, vec![(1, vec![Command::Move { ids: vec![10], x: 28000, y: 32000, queue: false }])]);
    run_until(&mut w, 300, |w| structure(w, id).built);
    assert!(structure(&w, id).component.is_none());
}

#[test]
fn fort_retains_ownership_reduces_damage_and_evacuates() {
    let mut s = duel();
    s.structures.push(place_structure(3, 1, S::Fort, 32000, 32000));
    s.structures[2].hp = Some(120);
    s.units.push(place_unit(10, 1, U::Infantry, 29000, 32000));
    s.units.push(place_unit(11, 2, U::Heavy, 39000, 32000));
    s.units[1].stance = Some(Stance::Passive);
    s.units.push(place_unit(12, 2, U::Infantry, 35000, 32000));
    s.units[2].stance = Some(Stance::Passive);
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![enter(&[10])]), (2, vec![enter(&[12])])]);
    assert!(unit(&w, 10).is_sheltered());
    assert_eq!(reasons(&w, 2), vec![(0, Reason::NotAllowed)]);
    to_decision(&mut w);
    decide(
        &mut w,
        vec![
            (1, vec![Command::Scrap { id: 3 }]),
            (2, vec![Command::Attack { ids: vec![11], target: 3, queue: false }]),
        ],
    );
    assert_eq!(reasons(&w, 1), vec![(0, Reason::Busy)]);
    assert_eq!(structure(&w, 3).hp, 83);
    assert_eq!(unit(&w, 10).hp, 45);
    assert_eq!(structure(&w, 3).owner, 1);
    assert!(!unit(&w, 10).is_sheltered());
    assert!(!snw_geometry::slide::touches_blocked(w.passability(), unit(&w, 10).class, unit(&w, 10).pos));
}

#[test]
fn truck_only_stock_feeds_friends_at_range_and_runs_out() {
    let mut s = duel();
    s.structures.push(place_structure(3, 1, S::SupplyStation, 32000, 32000));
    s.units.push(place_unit(10, 1, U::Truck, 28000, 32000));
    s.units[0].cargo = 62;
    for (id, owner, x, y) in [(11, 1, 46000, 32000), (12, 2, 32000, 45000), (13, 1, 32000, 15000)] {
        let mut u = place_unit(id, owner, U::Infantry, x, y);
        u.stance = Some(Stance::Passive);
        u.rations = Some(10);
        s.units.push(u);
    }
    let mut w = start(&s);
    assert_eq!(structure(&w, 3).stock, 0);
    ticks(&mut w, 20);
    assert_eq!((unit(&w, 10).cargo, structure(&w, 3).stock), (2, 55));
    assert_eq!(unit(&w, 11).rations, 14);
    assert_eq!(unit(&w, 12).rations, 9);
    assert_eq!(unit(&w, 13).rations, 9);
    assert_eq!(state(&mut w, 1).structures.iter().find(|s| s.id == 3).unwrap().stock, Some(55));
    assert_eq!(state(&mut w, 2).structures.iter().find(|s| s.id == 3).unwrap().stock, None);
    ticks(&mut w, 240);
    assert_eq!(unit(&w, 10).cargo, 0);
    assert_eq!(structure(&w, 3).stock, 0);
    let last = unit(&w, 11).rations;
    ticks(&mut w, 20);
    assert_eq!(unit(&w, 11).rations, last - 1);
}

#[test]
fn station_construction_never_mints_stock_and_cannot_extend_the_grid() {
    let mut s = duel();
    s.units.push(place_unit(10, 1, U::Sapper, 28000, 32000));
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![build(S::SupplyStation, 32000, 32000)])]);
    assert!(reasons(&w, 1).is_empty());
    ticks(&mut w, 260);
    let station = w.structures.iter().find(|s| s.kind == S::SupplyStation).unwrap();
    assert!(station.built && station.component.is_none());
    assert_eq!(station.stock, 0);
    assert!(unit(&w, 10).rations < 80);
    to_decision(&mut w);
    decide(&mut w, vec![(1, vec![build(S::Relay, 36000, 32000)])]);
    assert_eq!(reasons(&w, 1), vec![(0, Reason::NoAnchor)]);
}

#[test]
fn overlapping_stations_do_not_multiply_refills_or_redirect_enemy_cargo() {
    let mut s = duel();
    for (id, x) in [(3, 26000), (4, 38000)] {
        s.structures.push(place_structure(id, 1, S::SupplyStation, x, 32000));
    }
    for (id, owner, x) in [(10, 1, 23000), (11, 1, 41000), (12, 2, 26000)] {
        let mut truck = place_unit(id, owner, U::Truck, x, 29000);
        truck.cargo = 600;
        s.units.push(truck);
    }
    let mut infantry = place_unit(13, 1, U::Infantry, 32000, 41000);
    infantry.rations = Some(10);
    infantry.stance = Some(Stance::Passive);
    s.units.push(infantry);
    let mut w = start(&s);
    ticks(&mut w, 20);
    assert_eq!(unit(&w, 13).rations, 14);
    assert_eq!(structure(&w, 3).stock + structure(&w, 4).stock, 115);
    assert_eq!(unit(&w, 12).cargo, 600);
    ticks(&mut w, 200);
    assert_eq!(structure(&w, 4).stock, 600);
    assert_eq!(structure(&w, 3).stock + structure(&w, 4).stock + unit(&w, 13).rations, 1200 + 10 - 11);
}

#[test]
fn supply_reaches_fort_occupants_and_does_not_refill_a_truck() {
    let mut s = duel();
    s.structures.push(place_structure(3, 1, S::Fort, 32000, 32000));
    s.structures.push(place_structure(4, 1, S::SupplyStation, 44000, 32000));
    let mut truck = place_unit(10, 1, U::Truck, 47000, 32000);
    truck.cargo = 25;
    let mut soldier = place_unit(11, 1, U::Infantry, 29000, 32000);
    soldier.rations = Some(10);
    s.units.extend([truck, soldier]);
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![enter(&[11])])]);
    ticks(&mut w, 39);
    assert!(unit(&w, 11).is_sheltered());
    assert_eq!(unit(&w, 11).rations, 18);
    assert_eq!(structure(&w, 4).stock, 15);
    assert_eq!(unit(&w, 10).cargo, 0);
}

#[test]
fn wall_permits_each_defense_at_six_cells_without_powering_it() {
    for kind in [S::Turret, S::Bunker, S::Lance] {
        let mut s = duel();
        s.structures.push(place_structure(3, 1, S::Wall, 32_000, 26_000));
        s.units.push(place_unit(10, 1, U::Sapper, 28_000, 32_000));
        s.units.push(ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(20, 2, U::Heavy, 41_000, 32_000) });
        let mut w = start(&s);
        let hp = unit(&w, 20).hp;
        decide(&mut w, vec![(1, vec![build(kind, 32_000, 34_000), build(kind, 32_000, 32_000)])]);
        assert_eq!(reasons(&w, 1), vec![(0, Reason::NoAnchor)]);
        let duration = w.rules.ticks_for(w.rules.structures[kind].build_ms.unwrap());
        ticks(&mut w, duration + 20);
        let tower = w.structures.iter().find(|t| t.kind == kind).unwrap();
        assert!(tower.built && !snw_core::World::is_powered(tower));
        assert_eq!(unit(&w, 20).hp, hp);
    }
}

#[test]
fn enemy_wall_site_can_be_cleared_and_sends_an_impact_to_its_owner() {
    let mut s = duel();
    let mut site = place_site(3, 2, S::Wall, 32_000, 32_000);
    site.hp = Some(30);
    s.structures.push(site);
    s.units.push(place_unit(10, 1, U::Sapper, 29_000, 32_000));
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![clear(10, 3)])]);
    assert!(reasons(&w, 1).is_empty());
    assert!(w.structure(3).is_none());
    let events = state(&mut w, 2).events;
    assert!(events.iter().any(|e| matches!(e, snw_protocol::Event::Damaged { id: 3, hit: Some(hit), .. } if hit.kind == snw_protocol::EntityKind::Site && hit.hp == 0)));
    let mut old = rules();
    old.engineering.as_mut().unwrap().wall_support_range = None;
    let mut w = start_with(old, &s);
    decide(&mut w, vec![(1, vec![clear(10, 3), build(S::Wall, 28_000, 28_000)])]);
    assert_eq!(reasons(&w, 1), vec![(0, Reason::NotAllowed), (1, Reason::NoAnchor)]);
}
