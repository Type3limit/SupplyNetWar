mod common;

use common::*;
use snw_core::ScenarioUnit;
use snw_protocol::{
    Bearing, Command, EntityKind, EntityType, Event, HitSource, Reason, Stance, StructureKind as S, UnitKind as U,
};

fn passive(id: u32, owner: u32, kind: U, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

#[test]
fn damage_is_aggregated_once_for_the_owner_with_the_last_impact() {
    let mut s = duel();
    s.units.extend([
        passive(10, 1, U::Heavy, 30_000, 30_000),
        place_unit(20, 2, U::Infantry, 24_000, 30_000),
        place_unit(21, 2, U::Infantry, 30_000, 24_000),
    ]);
    let mut w = start(&s);
    let full = unit(&w, 10).hp;
    to_decision(&mut w);
    let hp = unit(&w, 10).hp;
    let view = state(&mut w, 1);
    let damage: Vec<_> = view.events.iter().filter(|e| matches!(e, Event::Damaged { .. })).collect();
    let [Event::Damaged { tick, id, amount, hit: Some(h) }] = damage.as_slice() else { panic!("{damage:?}") };
    assert_eq!((*tick, *id, *amount), (1, 10, full - hp));
    assert_eq!((h.x, h.y, h.hp), (30_000, 30_000, hp));
    assert_eq!((h.kind, h.entity_type, h.source), (EntityKind::Unit, EntityType::Unit(U::Heavy), HitSource::Weapon));
    assert_eq!((h.attacker, h.direction), (Some(21), Some(Bearing::N)));
    let wire = serde_json::to_value(damage[0]).unwrap();
    assert_eq!(wire["hit"]["direction"], "n");
    assert_eq!(serde_json::from_value::<Event>(wire).unwrap(), *damage[0]);
    for owner in [1, 2] {
        assert!(!state(&mut w, owner).events.iter().any(|e| matches!(e, Event::Damaged { id: 10, .. })));
    }
}

#[test]
fn destroyed_sites_and_buildings_keep_the_impact_position() {
    for built in [true, false] {
        let mut s = duel();
        let mut target = place_structure(10, 1, S::Relay, 30_000, 30_000);
        target.built = built;
        target.hp = Some(1);
        s.structures.push(target);
        s.units.push(place_unit(20, 2, U::Assault, 34_000, 30_000));
        let mut w = start(&s);
        to_decision(&mut w);
        assert!(w.structure(10).is_none());
        let h = state(&mut w, 1)
            .events
            .into_iter()
            .find_map(|event| match event {
                Event::Damaged { id: 10, hit, .. } => hit,
                _ => None,
            })
            .unwrap();
        assert_eq!((h.x, h.y, h.hp, h.direction), (30_000, 30_000, 0, Some(Bearing::E)));
        assert_eq!(h.kind, if built { EntityKind::Structure } else { EntityKind::Site });
        assert_eq!(h.entity_type, EntityType::Structure(S::Relay));
    }
}

#[test]
fn destroyer_needs_sight_and_distance_and_never_fires_on_nonvehicles() {
    let mut s = duel();
    s.units.extend([
        place_unit(10, 1, U::Destroyer, 20_000, 30_000),
        passive(20, 2, U::Siege, 41_000, 30_000),
        passive(21, 2, U::Assault, 30_000, 30_000),
        passive(22, 2, U::Heavy, 24_000, 30_000),
        passive(23, 2, U::Gunship, 30_000, 34_000),
    ]);
    s.structures.push(place_structure(30, 2, S::Relay, 30_000, 26_000));
    let mut w = start(&s);
    let forbid = |target| Command::Attack { ids: ids(&[10]), target, queue: false };
    decide(&mut w, vec![(1, vec![forbid(21), forbid(23), forbid(30)])]);
    assert_eq!(reasons(&w, 1), vec![(0, Reason::NotAllowed), (1, Reason::NotAllowed), (2, Reason::NotAllowed)]);
    assert_eq!(unit(&w, 10).fired_at, None);
    s.units.push(passive(11, 1, U::Scout, 25_000, 36_000));
    let mut w = start(&s);
    tick(&mut w);
    assert_eq!(unit(&w, 10).fired_at, Some(20));
    paint(&mut s.rows, block(32, 28, 34, 32), '#');
    let mut w = start(&s);
    assert!(w.sees_unit(1, unit(&w, 20)));
    tick(&mut w);
    assert_eq!(unit(&w, 10).fired_at, None);
}

#[test]
fn factory_completes_both_new_units() {
    let mut s = duel();
    s.structures
        .extend([place_structure(3, 1, S::Factory, 16_000, 8_000), place_structure(4, 1, S::Factory, 8_000, 16_000)]);
    let mut w = start(&s);
    decide(
        &mut w,
        vec![(1, vec![Command::Train { at: 3, kind: U::Assault }, Command::Train { at: 4, kind: U::Destroyer }])],
    );
    assert!(reasons(&w, 1).is_empty());
    let duration = w.rules.units[U::Destroyer].train_ms;
    let count = ms_to_ticks(&w.rules, duration);
    ticks(&mut w, count);
    for kind in [U::Assault, U::Destroyer] {
        assert!(w.units.iter().any(|u| u.kind == kind && u.owner == 1));
    }
}

#[test]
fn spotting_lets_destroyers_outrange_siege_but_does_not_remove_the_blind_zone() {
    for (distance, spotted, killed) in [(23_000, false, false), (23_000, true, true), (6_000, true, false)] {
        let mut s = duel();
        s.units.push(place_unit(10, 1, U::Destroyer, 20_000, 32_000));
        s.units.push(place_unit(20, 2, U::Siege, 20_000 + distance, 32_000));
        if spotted {
            s.units.push(passive(11, 1, U::Scout, 19_000, 37_000));
        }
        let mut w = start(&s);
        let full = unit(&w, 10).hp;
        let reload = w.rules.ticks_for(w.rules.units[U::Destroyer].cooldown_ms.unwrap());
        ticks(&mut w, reload + 1);
        assert_eq!(w.unit(20).is_none(), killed);
        assert_eq!(unit(&w, 10).hp, full);
    }
}
