mod common;
use common::*;
use snw_protocol::{Command, Power, Reason, Stance, StructureKind as S, UnitKind as U, Upgrade as B};

fn upgrade(at: i64, branch: B) -> Command {
    Command::Upgrade { at, branch }
}
fn attack(id: i64, target: i64) -> Command {
    Command::Attack { ids: vec![id], target, queue: false }
}
fn move_to(id: i64, x: i64, y: i64) -> Command {
    Command::Move { ids: vec![id], x, y, queue: false }
}

#[test]
fn one_occupation_per_hub_resets_on_departure_contest_or_build() {
    let mut s = duel();
    s.hubs.push(hub(22000, 8000));
    s.units.push(place_unit(3, 1, U::Infantry, 22000, 8000));
    s.units.push(place_unit(4, 1, U::Infantry, 23500, 8000));
    let mut w = start_with(even_hubs(rules()), &s);
    ticks(&mut w, 159);
    assert_eq!(w.occupations(None)[0].held_ms, 7950);
    assert_eq!(w.team(1).vp, 0);
    let snap = w.snapshot();
    ticks(&mut w, 181);
    assert_eq!(w.team(1).vp, 3);
    let hash = w.checksum();
    w.restore(&snap);
    ticks(&mut w, 181);
    assert_eq!(w.checksum(), hash);
    decide(&mut w, vec![(1, vec![Command::Build { kind: S::Hubstation, x: 22000, y: 8000 }])]);
    assert!(reasons(&w, 1).is_empty());
    assert!(w.occupations(None).is_empty());
    s.units.pop();
    let mut w = start_with(even_hubs(rules()), &s);
    ticks(&mut w, 144);
    decide(&mut w, vec![(1, vec![move_to(3, 33000, 8000)])]);
    ticks(&mut w, 60);
    assert!(w.occupations(None).is_empty());
    assert_eq!(w.team(1).vp, 0);
    s.units.push(place_unit(5, 2, U::Scout, 25300, 8000));
    let mut w = start_with(even_hubs(rules()), &s);
    ticks(&mut w, 2);
    assert!(w.occupations(None).is_empty());
}

#[test]
fn charged_island_pays_only_until_its_reserve_or_charge_runs_out() {
    let mut s = duel();
    s.hubs.push(hub(36000, 8000));
    s.structures.extend([
        place_structure(3, 1, S::Relay, 22000, 8000),
        place_structure(4, 1, S::Hubstation, 36000, 8000),
        place_structure(5, 1, S::Depot, 36000, 16000),
    ]);
    for (branch, seconds, points) in [(None, 30, 15), (Some(B::Reserve), 45, 33), (Some(B::Yield), 30, 15)] {
        s.structures[4].charge = 200;
        let mut w = start_with(even_hubs(rules()), &s);
        decide(&mut w, vec![(1, branch.into_iter().map(|b| upgrade(4, b)).collect())]);
        ticks(&mut w, 199);
        assert_eq!(structure(&w, 4).emergency_seconds, seconds);
        let base = w.team(1).vp;
        assert_eq!(base, if branch == Some(B::Yield) { 11 } else { 10 });
        decide(&mut w, vec![(1, vec![Command::Scrap { id: 3 }])]);
        ticks(&mut w, 999);
        assert_eq!(structure(&w, 4).power, Power::Island);
        assert_eq!(structure(&w, 4).emergency_seconds, 0);
        assert_eq!(w.team(1).vp, base + points);
        assert_eq!(structure(&w, 5).charge, 120);
        decide(&mut w, vec![(1, vec![Command::Build { kind: S::Relay, x: 22000, y: 8000 }])]);
        ticks(&mut w, 199);
        assert_eq!(structure(&w, 4).power, Power::Grid);
        assert_eq!(structure(&w, 4).emergency_seconds, seconds);
    }
    s.structures[4].charge = 1;
    let mut w = start_with(even_hubs(rules()), &s);
    ticks(&mut w, 20);
    decide(&mut w, vec![(1, vec![Command::Scrap { id: 3 }])]);
    ticks(&mut w, 99);
    assert_eq!(w.team(1).vp, 1);
    assert_eq!(structure(&w, 5).charge, 0);
}

#[test]
fn relay_upgrades_are_exclusive_paid_and_adjust_links_and_hp() {
    let mut s = duel();
    s.structures.extend([
        place_structure(3, 1, S::Relay, 22000, 8000),
        place_structure(4, 1, S::Relay, 42000, 8000),
        place_structure(5, 1, S::Relay, 8000, 22000),
    ]);
    s.units.push(place_unit(6, 1, U::Scout, 30000, 32000));
    let mut w = start(&s);
    assert_eq!(structure(&w, 4).power, Power::Unpowered);
    decide(
        &mut w,
        vec![(
            1,
            vec![
                upgrade(3, B::Speed),
                upgrade(3, B::Reach),
                upgrade(3, B::Reinforced),
                upgrade(5, B::Reinforced),
                Command::Scrap { id: 5 },
            ],
        )],
    );
    assert_eq!(reasons(&w, 1), [(0, Reason::NotAllowed), (2, Reason::Duplicate), (4, Reason::Duplicate)]);
    assert_eq!(w.player(1).energy, 220);
    assert_eq!(structure(&w, 4).power, Power::Grid);
    assert_eq!(structure(&w, 5).hp, 130);
    assert_eq!(w.max_hp(structure(&w, 5)), 130);
    to_decision(&mut w);
    decide(&mut w, vec![(1, vec![upgrade(3, B::Reach), Command::Build { kind: S::Wall, x: 30000, y: 26000 }])]);
    assert_eq!(reasons(&w, 1), [(0, Reason::Duplicate)]);
    s.players[0].energy = Some(39);
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![upgrade(3, B::Reach)])]);
    assert_eq!(reasons(&w, 1), [(0, Reason::NoEnergy)]);
}

#[test]
fn factory_discount_and_progress_use_the_correct_branch() {
    let mut s = duel();
    s.structures
        .extend([place_structure(3, 1, S::Factory, 22000, 8000), place_structure(4, 1, S::Factory, 8000, 22000)]);
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![upgrade(3, B::Speed), upgrade(4, B::Economy)])]);
    to_decision(&mut w);
    decide(&mut w, vec![(1, vec![Command::Train { at: 3, kind: U::Heavy }, Command::Train { at: 4, kind: U::Heavy }])]);
    assert_eq!(w.player(1).energy, 49);
    assert_eq!(structure(&w, 3).training.unwrap().done_ms, 60);
    assert_eq!(structure(&w, 4).training.unwrap().done_ms, 50);
    ticks(&mut w, 370);
    assert!(structure(&w, 3).training.is_none());
    assert!(structure(&w, 4).training.is_some());
}

#[test]
fn turret_branches_change_different_combat_stats() {
    let mut s = duel();
    s.structures.push(place_structure(3, 1, S::Turret, 22000, 8000));
    s.units.push(place_unit(4, 2, U::Scout, 31000, 8000));
    for (branch, cd, amount) in [(B::Rapid, 350, 12), (B::Impact, 450, 15)] {
        let mut w = start(&s);
        decide(&mut w, vec![(1, vec![upgrade(3, branch)])]);
        assert_eq!(structure(&w, 3).attack_cd, cd);
        assert_eq!(unit(&w, 4).hp, 40 - amount);
    }
}

#[test]
fn field_upgrades_change_supply_capacity_radius_and_shelter() {
    let mut s = duel();
    s.structures.extend([
        place_structure(3, 1, S::SupplyStation, 23000, 29000),
        place_structure(4, 1, S::SupplyStation, 50000, 16000),
        place_structure(5, 1, S::Fort, 32000, 42000),
    ]);
    for (id, x, y) in [(6, 20000, 29000), (7, 53000, 16000), (8, 50000, 13000)] {
        let mut u = place_unit(id, 1, U::Truck, x, y);
        u.cargo = 600;
        s.units.push(u);
    }
    let mut u = place_unit(9, 1, U::Infantry, 40000, 29000);
    u.rations = Some(10);
    s.units.push(u);
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![upgrade(3, B::Radius), upgrade(4, B::Storage), upgrade(5, B::Capacity)])]);
    ticks(&mut w, 199);
    assert_eq!(unit(&w, 9).rations, 50);
    assert_eq!(structure(&w, 4).stock, 1000);
    assert_eq!(snw_core::mechanisms::garrison::capacity(&w, structure(&w, 5)), 5);
    let mut s = duel();
    s.structures.push(place_structure(3, 1, S::Fort, 32000, 32000));
    s.units.extend([place_unit(4, 1, U::Infantry, 29000, 32000), place_unit(5, 2, U::Heavy, 39000, 32000)]);
    s.units[1].stance = Some(Stance::Passive);
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![upgrade(3, B::Cover), Command::Garrison { ids: vec![4], target: 3, queue: false }])]);
    to_decision(&mut w);
    decide(&mut w, vec![(2, vec![attack(5, 3)])]);
    assert_eq!(unit(&w, 4).hp, 50);
}

#[test]
fn wrecks_are_local_contested_finite_and_restore_with_progress() {
    let mut s = duel();
    s.ores.push(ore(32000, 32000, 1000));
    let mut mine = place_structure(3, 2, S::Extractor, 32000, 32000);
    mine.hp = Some(1);
    s.structures.push(mine);
    s.units.extend([
        place_unit(4, 1, U::Heavy, 25000, 32000),
        place_unit(5, 1, U::Sapper, 29500, 32000),
        place_unit(6, 2, U::Scout, 34800, 32000),
    ]);
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![attack(4, 3)])]);
    assert_eq!(w.visible_wrecks(None)[0].energy, 7);
    ticks(&mut w, 19);
    assert_eq!(w.visible_wrecks(None)[0].recovered_ms, 0);
    decide(&mut w, vec![(2, vec![move_to(6, 53000, 32000)])]);
    ticks(&mut w, 27);
    assert!(w.visible_wrecks(None)[0].recovered_ms > 0);
    let snap = w.snapshot();
    ticks(&mut w, 52);
    assert!(w.visible_wrecks(None).is_empty());
    assert_eq!(w.player(1).energy, 327);
    let hash = w.checksum();
    w.restore(&snap);
    ticks(&mut w, 52);
    assert_eq!(w.checksum(), hash);
    ticks(&mut w, 60);
    assert_eq!(w.player(1).energy, 339);
    s.structures[2].owner = 1;
    let mut w = start(&s);
    decide(&mut w, vec![(1, vec![Command::Scrap { id: 3 }])]);
    assert!(w.visible_wrecks(None).is_empty());
}

#[test]
fn truck_drops_only_remaining_food_and_wrecks_expire_out_of_sight() {
    let mut r = rules();
    r.tactics.as_mut().unwrap().wreck_ms = 5000;
    let mut s = duel();
    let mut truck = place_unit(3, 2, U::Truck, 32000, 32000);
    truck.cargo = 100;
    truck.hp = Some(1);
    s.units.extend([truck, place_unit(4, 1, U::Heavy, 25000, 32000)]);
    let mut w = start_with(r.clone(), &s);
    ticks(&mut w, 4);
    assert_eq!(state(&mut w, 1).wrecks[0].rations, 15);
    assert!(state(&mut w, 2).wrecks.is_empty());
    ticks(&mut w, 96);
    assert!(w.visible_wrecks(None).is_empty());
    let mut u = place_unit(5, 1, U::Infantry, 34000, 32000);
    u.rations = Some(20);
    u.stance = Some(Stance::Passive);
    s.units.push(u);
    let mut w = start_with(r, &s);
    ticks(&mut w, 60);
    assert_eq!(unit(&w, 5).rations, 32);
    assert!(w.visible_wrecks(None).is_empty());
}

#[test]
fn woodland_hides_stationary_infantry_until_fire_or_close_contact() {
    let mut s = duel();
    s.structures.push(place_structure(3, 0, S::Tree, 32000, 32000));
    s.units.extend([place_unit(4, 1, U::Infantry, 30000, 32000), place_unit(5, 2, U::Scout, 38000, 32000)]);
    let mut w = start(&s);
    assert!(unit(&w, 4).concealed);
    assert!(!w.sees_unit(2, unit(&w, 4)));
    decide(&mut w, vec![(1, vec![attack(4, 5)])]);
    assert!(w.sees_unit(2, unit(&w, 4)));
    to_decision(&mut w);
    decide(
        &mut w,
        vec![(1, vec![Command::Stance { ids: vec![4], mode: Stance::Passive }, Command::Stop { ids: vec![4] }])],
    );
    ticks(&mut w, 42);
    assert!(!w.sees_unit(2, unit(&w, 4)));
    s.units[1].x = 35000;
    let w = start(&s);
    assert!(w.sees_unit(2, unit(&w, 4)));
}

#[test]
fn watchtower_needs_sapper_and_loses_sight_when_removed() {
    let mut s = duel();
    s.units.extend([place_unit(3, 1, U::Sapper, 26000, 29000), place_unit(4, 2, U::Scout, 54000, 29000)]);
    let mut w = start(&s);
    assert!(!w.sees_unit(1, unit(&w, 4)));
    decide(&mut w, vec![(1, vec![Command::Build { kind: S::Watchtower, x: 30000, y: 29000 }])]);
    assert!(reasons(&w, 1).is_empty());
    ticks(&mut w, 139);
    let tower = w.structures.iter().find(|s| s.kind == S::Watchtower).unwrap();
    assert!(tower.built && tower.component.is_none());
    let id = i64::from(tower.id);
    assert!(w.sees_unit(1, unit(&w, 4)));
    decide(&mut w, vec![(1, vec![Command::Scrap { id }])]);
    assert!(!w.sees_unit(1, unit(&w, 4)));
}

#[test]
fn late_objective_uses_travel_cost_previews_and_stays_fixed() {
    let mut r = rules();
    r.features.strategy = true;
    let field = r.strategy.as_mut().unwrap();
    field.period_ms = 8000;
    field.window_ms = 2000;
    field.notice_ms = 1000;
    let t = r.tactics.as_mut().unwrap();
    t.bonus_ms = 12000;
    t.accelerate_ms = 16000;
    t.final_ms = 24000;
    let mut s = duel();
    s.hubs.extend([hub(32000, 32000), hub(15000, 49000)]);
    paint(&mut s.rows, block(24, 0, 25, 38), '#');
    s.max_time_ms = Some(44000);
    let mut w = start_with(r, &s);
    let zone = |w: &snw_core::World| snw_core::mechanisms::strategy::objective(w).unwrap();
    ticks(&mut w, 320);
    assert_eq!(zone(&w).reward_pct, 125);
    ticks(&mut w, 80);
    assert_eq!(zone(&w).remaining_ms, 2000);
    ticks(&mut w, 60);
    let z = zone(&w);
    assert!(z.decisive);
    assert_eq!(z.starts_in_ms, 1000);
    assert_eq!(z.at.x, 15000);
    ticks(&mut w, 20);
    assert_eq!(zone(&w).at, z.at);
    assert_eq!(zone(&w).remaining_ms, 20000);
    ticks(&mut w, 160);
    assert_eq!(zone(&w).at, z.at);
    assert_eq!(zone(&w).remaining_ms, 12000);
}

#[test]
fn script_upgrade_validation_and_legacy_rules() {
    use snw_core::{Reply, ReplyLimits, Submission};
    let mut s = duel();
    s.structures.push(place_structure(3, 1, S::Relay, 19000, 8000));
    let mut w = start(&s);
    let input = r#"{"type":"commands","tick":1,"commands":[{"op":"upgrade","at":3,"branch":"reach"},{"op":"upgrade","at":3,"branch":"speed","extra":true},{"op":"upgrade","at":3,"branch":"bad"}]}"#;
    let reply = Reply::parse(input, 1, ReplyLimits { limits: &w.rules.limits, extent: w.grid.extent() });
    w.step(&[reply.submission, Submission::Silent]);
    assert_eq!(reasons(&w, 1), [(1, Reason::BadFormat), (2, Reason::BadFormat)]);
    assert_eq!(structure(&w, 3).upgrade, Some(B::Reach));
    let mut old = serde_json::to_value(rules()).unwrap();
    old.as_object_mut().unwrap().remove("tactics");
    old["economy"].as_object_mut().unwrap().remove("hub_worth");
    old["structures"].as_object_mut().unwrap().remove("watchtower");
    let legacy = snw_protocol::Rules::from_json(&old.to_string()).unwrap();
    let mut w = start_with(legacy, &s);
    decide(&mut w, vec![(1, vec![upgrade(3, B::Reach)])]);
    assert_eq!(reasons(&w, 1), [(0, Reason::FeatureOff)]);
    assert_eq!(w.player(1).energy, 300);
    assert!(w.occupations(None).is_empty());
}

#[test]
fn observation_is_shared_until_tower_is_destroyed() {
    let mut s = duel();
    s.players.push(snw_core::ScenarioPlayer { team: 1, energy: None });
    s.structures.push(core(7, 3, 8000, 55000));
    let mut post = place_structure(3, 1, S::Watchtower, 32000, 32000);
    post.hp = Some(1);
    s.structures.push(post);
    s.units.extend([place_unit(4, 2, U::Heavy, 38000, 32000), place_unit(5, 2, U::Scout, 55000, 32000)]);
    let mut w = start(&s);
    assert!(state(&mut w, 3).units.iter().any(|u| u.id == 5));
    decide(&mut w, vec![(2, vec![attack(4, 3)])]);
    assert!(w.structure(3).is_none());
    assert!(!w.sees_unit(1, unit(&w, 5)));
    to_decision(&mut w);
    assert!(!state(&mut w, 3).units.iter().any(|u| u.id == 5));
}

#[test]
fn neutral_control_does_not_leak_and_late_fractional_rewards_accumulate() {
    let mut r = even_hubs(rules());
    r.features.strategy = true;
    let cfg = r.strategy.as_mut().unwrap();
    cfg.period_ms = 12000;
    cfg.notice_ms = 1000;
    cfg.window_ms = 4000;
    let t = r.tactics.as_mut().unwrap();
    t.bonus_ms = 10000;
    t.accelerate_ms = 24000;
    t.final_ms = 36000;
    let mut s = duel();
    s.hubs.push(hub(32000, 32000));
    s.units.push(place_unit(3, 1, U::Infantry, 32000, 32000));
    let mut w = start_with(r, &s);
    ticks(&mut w, 80);
    assert_eq!(state(&mut w, 1).occupations[0].held_ms, 4000);
    assert!(state(&mut w, 2).occupations.is_empty());
    ticks(&mut w, 240);
    assert_eq!(w.team(1).vp, 27);
    ticks(&mut w, 400);
    let snap = w.snapshot();
    let before = w.team(1).vp;
    ticks(&mut w, 80);
    assert!(w.team(1).vp >= before + 26);
    let hash = w.checksum();
    w.restore(&snap);
    ticks(&mut w, 80);
    assert_eq!(w.checksum(), hash);
}
