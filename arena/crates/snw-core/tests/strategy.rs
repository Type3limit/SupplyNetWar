mod common;
use common::*;
use snw_protocol::{Command, Reason, Rules, StructureKind, UnitKind};

fn enabled() -> Rules {
    let mut r = rules();
    r.features.strategy = true;
    r
}

fn radar(x: i64, y: i64, decoy: bool) -> Command {
    Command::Radar { x, y, decoy }
}

#[test]
fn disabled_commands_and_duplicate_pulses_cannot_spend_twice() {
    let mut world = start(&duel());
    let pulse = radar(30000, 30000, false);
    let before = world.player(1).energy;
    decide(&mut world, vec![(1, vec![pulse.clone(), Command::Repair { at: 3, target: 1 }])]);
    assert_eq!(reasons(&world, 1), [(0, Reason::FeatureOff), (1, Reason::FeatureOff)]);
    assert_eq!(world.player(1).energy, before);
    assert!(state(&mut world, 1).field.is_none());
    let r = enabled();
    let cost = r.strategy.unwrap().signal_cost;
    let mut world = start_with(r, &duel());
    decide(&mut world, vec![(1, vec![radar(-1, 30000, false), pulse.clone(), pulse.clone()])]);
    assert_eq!(reasons(&world, 1), [(0, Reason::OutOfRange), (2, Reason::Duplicate)]);
    assert_eq!(world.player(1).energy, before - cost);
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![pulse])]);
    assert_eq!(reasons(&world, 1), [(0, Reason::NotReady)]);
}

#[test]
fn scans_only_give_coarse_contacts_and_nearby_scouts_disprove_decoys() {
    let r = enabled();
    let duration = r.strategy.unwrap().signal_ms;
    let mut s = duel();
    s.units.push(place_unit(8, 2, UnitKind::Heavy, 50000, 43000));
    let mut world = start_with(r.clone(), &s);
    let fire = vec![(1, vec![radar(44000, 34000, false)]), (2, vec![radar(26000, 30000, true)])];
    decide(&mut world, fire.clone());
    to_decision(&mut world);
    let st = state(&mut world, 1);
    assert!(st.units.is_empty());
    let field = st.field.unwrap();
    assert_eq!(field.contacts.len(), 2);
    assert!(field.contacts.iter().all(|p| p.x != 50000));
    assert!(field.decoy.is_none());
    assert!(state(&mut world, 2).field.unwrap().contacts.is_empty());
    let snap = world.snapshot();
    let hash = world.checksum();
    ticks(&mut world, ms_to_ticks(&r, duration));
    assert!(state(&mut world, 1).field.unwrap().contacts.is_empty());
    world.restore(&snap);
    assert_eq!(world.checksum(), hash);
    assert_eq!(state(&mut world, 1).field.unwrap(), field);
    s.units.push(place_unit(9, 1, UnitKind::Infantry, 24000, 29000));
    let mut world = start_with(r, &s);
    decide(&mut world, fire);
    to_decision(&mut world);
    assert_eq!(state(&mut world, 1).field.unwrap().contacts.len(), 1);
}

#[test]
fn forward_stock_is_finite_and_shared_across_supply_sources() {
    let r = enabled();
    let mut s = duel();
    let mut depot = place_structure(8, 1, StructureKind::Depot, 22000, 8000);
    depot.charge = 10;
    s.structures.push(depot);
    let mut soldier = place_unit(9, 1, UnitKind::Infantry, 41000, 8000);
    soldier.rations = Some(10);
    s.units.push(soldier);
    let mut control = start(&s);
    let mut world = start_with(r.clone(), &s);
    ticks(&mut control, r.ticks_per_second());
    ticks(&mut world, r.ticks_per_second());
    assert_eq!(unit(&world, 9).rations - unit(&control, 9).rations, r.supply.truck_give);
    assert_eq!(structure(&control, 8).charge - structure(&world, 8).charge, r.supply.truck_give);
    ticks(&mut world, r.ticks_per_second() * 4);
    assert_eq!(structure(&world, 8).charge, 0);
}

#[test]
fn repair_pays_both_costs_caps_health_and_cannot_target_enemies() {
    let r = enabled();
    let params = r.strategy.unwrap();
    let mut s = duel();
    let mut truck = place_unit(8, 1, UnitKind::Truck, 17000, 8000);
    truck.cargo = 80;
    let mut heavy = place_unit(9, 1, UnitKind::Heavy, 20000, 8000);
    heavy.hp = Some(r.units[UnitKind::Heavy].hp - 1);
    s.units.extend([truck, heavy]);
    s.structures[0].hp = Some(1000);
    let mut world = start_with(r.clone(), &s);
    let before = world.player(1).energy;
    let fix = |target| Command::Repair { at: 8, target };
    decide(&mut world, vec![(1, vec![fix(2), fix(9), fix(1)])]);
    assert_eq!(reasons(&world, 1).len(), 2);
    assert_eq!(world.player(1).energy, before - params.repair_cost);
    assert_eq!(unit(&world, 8).cargo, 80 - params.repair_stock);
    assert_eq!(unit(&world, 9).hp, r.units[UnitKind::Heavy].hp);
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![fix(1)])]);
    assert_eq!(reasons(&world, 1), [(0, Reason::NotReady)]);
    let wait = ms_to_ticks(&r, params.repair_cooldown_ms) + r.game.decision_ticks;
    run_until(&mut world, wait, |w| w.decision_due() && w.time_ms() >= params.repair_cooldown_ms);
    decide(&mut world, vec![(1, vec![fix(1)])]);
    assert!(reasons(&world, 1).is_empty());
    assert_eq!(structure(&world, 1).hp, 1000 + params.repair_hp);
}

#[test]
fn rotating_neutral_zone_observes_notice_contestation_and_expiry() {
    let mut r = enabled();
    let cfg = r.strategy.as_mut().unwrap();
    cfg.period_ms = 6000;
    cfg.notice_ms = 2000;
    cfg.window_ms = 2000;
    let rate = cfg.vp_per_second;
    let mut s = duel();
    s.hubs.extend([hub(32000, 32000), hub(10000, 42000)]);
    s.units.push(place_unit(8, 1, UnitKind::Infantry, 24000, 32000));
    let mut world = start_with(r.clone(), &s);
    let second = r.ticks_per_second();
    assert!(state(&mut world, 1).field.unwrap().zone.is_none());
    ticks(&mut world, 4 * second);
    assert_eq!(state(&mut world, 1).field.unwrap().starts_in_ms, 2000);
    ticks(&mut world, 2 * second);
    assert_eq!(world.team(1).vp, 0);
    assert_eq!(state(&mut world, 1).field.unwrap().controller, Some(1));
    ticks(&mut world, 4 * second);
    assert_eq!(world.team(1).vp, rate * 2);
    assert_eq!(state(&mut world, 1).field.unwrap().zone.unwrap().x, 10000);
    s.units.push(place_unit(9, 2, UnitKind::Infantry, 40000, 32000));
    let mut world = start_with(r, &s);
    ticks(&mut world, 8 * second);
    assert_eq!((world.team(1).vp, world.team(2).vp), (0, 0));
}
