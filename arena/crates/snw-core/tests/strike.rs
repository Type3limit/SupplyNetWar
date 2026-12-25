// 发射井和导弹：充能、发射、落地，谁都看得见；防空车打得下来。
mod common;

use common::*;
use snw_core::mechanisms::strike::Strike;
use snw_core::{Scenario, ScenarioUnit, World};
use snw_protocol::{Command, Event, Reason, Stance, StructureKind as S, UnitKind as U};

const SILO: u32 = 3;

fn armed() -> Scenario {
    let mut scenario = duel();
    scenario.structures.push(place_structure(SILO, 1, S::Silo, 18_000, 14_000));
    scenario
}

fn launch(x: i64, y: i64) -> Command {
    Command::Launch { at: i64::from(SILO), x, y }
}

fn silo_at(x: i64, y: i64) -> Command {
    Command::Build { kind: S::Silo, x, y }
}

// 直接把充能补满，省得每条测试都等两分半。
fn charged(scenario: &Scenario) -> World {
    let mut world = start(scenario);
    let full = world.rules.strike.unwrap().charge_ms;
    world.structures.iter_mut().find(|s| s.id == SILO).unwrap().arm_ms = full;
    world.players[0].energy = 1_000;
    world
}

#[test]
fn a_silo_charges_on_the_grid_only_and_everyone_can_watch() {
    let mut scenario = armed();
    scenario.structures.push(place_structure(4, 1, S::Relay, 20_000, 40_000));
    scenario.structures.push(place_structure(5, 1, S::Silo, 26_000, 46_000));
    let mut world = start(&scenario);
    ticks(&mut world, 20);
    assert_eq!(structure(&world, SILO).arm_ms, 1_000);
    assert_eq!(structure(&world, 5).arm_ms, 0, "不在主电网里不充能");
    world.players[0].brownout = true;
    ticks(&mut world, 10);
    assert_eq!(structure(&world, SILO).arm_ms, 1_000, "限电时停下，已经充的不掉");
    world.players[0].brownout = false;
    to_decision(&mut world);
    let done = structure(&world, SILO).arm_ms;
    let view = state(&mut world, 2);
    let silo = view.structures.iter().find(|s| s.id == SILO).expect("对手也看得见");
    assert_eq!(silo.arming.map(|p| (p.done, p.total)), Some((done, world.rules.strike.unwrap().charge_ms)));
}

#[test]
fn only_a_newly_completed_silo_gets_the_initial_charge() {
    for initial in [None, Some(40_000)] {
        let mut config = rules();
        config.strike.as_mut().unwrap().initial_charge_ms = initial;
        let full = config.strike.unwrap().charge_ms;
        let step = config.game.tick_ms;
        let build = config.structures[S::Silo].build_ms.unwrap();
        let mut w = start_with(config, &duel());
        decide(&mut w, vec![(1, vec![silo_at(18_000, 14_000)])]);
        assert!(reasons(&w, 1).is_empty());
        let id = w.structures.iter().find(|s| s.kind == S::Silo).unwrap().id;
        ticks(&mut w, build / step - 2);
        assert!(!structure(&w, id).built);
        assert_eq!(structure(&w, id).arm_ms, 0);
        tick(&mut w);
        assert!(structure(&w, id).built);
        assert_eq!(structure(&w, id).arm_ms, initial.unwrap_or(0) + step);
        ticks(&mut w, (full - initial.unwrap_or(0)) / step);
        assert_eq!(structure(&w, id).arm_ms, full);
        decide(&mut w, vec![(1, vec![Command::Launch { at: id.into(), x: 3_000, y: 23_000 }])]);
        assert!(reasons(&w, 1).is_empty());
        assert_eq!(structure(&w, id).arm_ms, step);
        ticks(&mut w, full / step - 2);
        assert_eq!(structure(&w, id).arm_ms, full - step);
        tick(&mut w);
        assert_eq!(structure(&w, id).arm_ms, full);
    }
    let mut invalid = rules();
    invalid.strike.as_mut().unwrap().initial_charge_ms = Some(invalid.strike.unwrap().charge_ms);
    assert!(invalid.validate().is_err());
}

#[test]
fn launching_is_checked_and_starts_over() {
    let mut scenario = armed();
    scenario.units.push(place_unit(10, 1, U::Infantry, 20_500, 24_500));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![launch(20_000, 20_000)]), (2, vec![launch(20_000, 20_000)])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotReady)]);
    assert_eq!(reasons(&world, 2), vec![(0, Reason::NotOwner)]);
    let mut world = charged(&scenario);
    let orders = vec![
        launch(50_000, 50_000),
        launch(-1, 0),
        Command::Launch { at: 1, x: 20_000, y: 20_000 },
        launch(20_000, 24_000),
        launch(20_000, 20_000),
    ];
    decide(&mut world, vec![(1, orders)]);
    assert_eq!(
        reasons(&world, 1),
        vec![(0, Reason::BadTerrain), (1, Reason::OutOfRange), (2, Reason::NotAllowed), (4, Reason::Duplicate)],
        "没探明的地方、地图外、不是发射井、同一决策里第二次"
    );
    let rules = world.rules.strike.unwrap();
    assert!(structure(&world, SILO).arm_ms <= 50, "发射后从头充能");
    to_decision(&mut world);
    for player in [1, 2] {
        let view = state(&mut world, player);
        let strike = view.strikes[0];
        assert_eq!((strike.by, strike.x, strike.y), (1, 20_000, 24_000));
        assert_eq!(strike.lands_in_ms, rules.flight_ms - 4 * 50);
        assert!(view.events.iter().any(|e| matches!(e, Event::Launched { id: SILO, by: 1, .. })));
    }
}

#[test]
fn the_blast_hits_everything_in_its_circle() {
    let mut scenario = armed();
    paint(&mut scenario.rows, block(44, 0, 48, SIDE), '~');
    scenario.structures.extend([
        place_structure(4, 0, S::Bridge, 46_000, 50_000),
        place_structure(5, 2, S::Turret, 54_000, 46_000),
        place_structure(6, 0, S::RadarStation, 54_000, 40_000),
    ]);
    scenario.units.extend([
        place_unit(10, 1, U::Heavy, 49_500, 50_500),
        place_unit(11, 1, U::Scout, 40_500, 40_500),
        place_unit(20, 2, U::Heavy, 50_500, 54_500),
        place_unit(21, 2, U::Heavy, 50_500, 60_500),
        place_unit(22, 2, U::Gunship, 53_500, 52_500),
    ]);
    let mut world = charged(&scenario);
    let rules = world.rules.strike.unwrap();
    decide(&mut world, vec![(1, vec![launch(50_000, 51_000)])]);
    assert!(reasons(&world, 1).is_empty());
    ticks(&mut world, rules.flight_ms / 50 - 2);
    let far = unit(&world, 21).hp;
    assert!(world.structure(4).is_some() && world.unit(20).is_some(), "落地前什么都没发生");
    let (core, radar) = (structure(&world, 2).hp, structure(&world, 6).hp);
    ticks(&mut world, 1);
    assert!([10, 20, 22].iter().all(|id| world.unit(*id).is_none()), "敌我都炸，空中的也炸");
    assert!(world.structure(4).is_none() && world.structure(5).is_none(), "桥和炮塔都塌了");
    assert_eq!(unit(&world, 21).hp, far, "圈外没事");
    assert_eq!(structure(&world, 6).hp, radar, "中立设施炸不坏");
    let most = world.rules.combat.core_loss.unwrap().hp;
    let hurt = (rules.damage * rules.core_damage_pct / 100).min(most);
    assert_eq!(structure(&world, 2).hp, core - hurt, "核心减半，再受一段时间里的上限约束");
    let struck = |world: &mut World, player| {
        to_decision(world);
        let view = state(world, player);
        assert!(view.events.iter().any(|e| matches!(e,
            Event::Damaged { id: 2, hit: Some(h), .. }
            if h.source == snw_protocol::HitSource::Missile && h.attacker.is_none() && h.direction.is_none()
        )));
        view.events.iter().filter(|e| matches!(e, Event::Struck { by: 1, .. })).count()
    };
    assert_eq!(struck(&mut world, 2), 1);
}

#[test]
fn a_player_builds_only_so_many_silos() {
    let limited = |most: Option<u32>| {
        let mut rules = rules();
        rules.strike.as_mut().unwrap().max_per_player = most;
        start_with(rules, &duel())
    };
    let mut world = limited(Some(1));
    world.players[0].energy = 2_000;
    decide(&mut world, vec![(1, vec![silo_at(18_000, 14_000), silo_at(18_000, 6_000)])]);
    assert_eq!(reasons(&world, 1), vec![(1, Reason::Limit)], "同一决策里的第二座");
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![silo_at(18_000, 6_000)])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::Limit)], "在建的也算");
    let site = i64::from(world.structures.iter().find(|s| s.kind == S::Silo).unwrap().id);
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![Command::Scrap { id: site }])]);
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![silo_at(18_000, 6_000)])]);
    assert_eq!(reasons(&world, 1), vec![], "没了就能再造");

    let mut world = limited(None);
    world.players[0].energy = 2_000;
    decide(&mut world, vec![(1, vec![silo_at(18_000, 14_000), silo_at(18_000, 6_000)])]);
    assert!(reasons(&world, 1).is_empty(), "旧规则不限座数");
}

// 几枚同时落在 (32, 32) 格的导弹，附近停着 units；返回这批导弹落地后的局面和打下来的枚数。
fn salvo(by: u32, missiles: u32, units: Vec<ScenarioUnit>) -> (World, usize) {
    let mut scenario = duel();
    scenario.structures.push(place_structure(4, 1, S::Relay, 32_000, 32_000));
    scenario.units.extend(units);
    let mut world = start(&scenario);
    let rules = world.rules.strike.unwrap();
    let (at, hp) = (structure(&world, 4).pos, rules.intercept.unwrap().hp);
    world.strikes =
        (0..missiles).map(|index| Strike { id: 900 + index, hp, by, from: at, at, left_ms: rules.flight_ms }).collect();
    ticks(&mut world, rules.flight_ms / 50);
    to_decision(&mut world);
    let events = state(&mut world, 1).events;
    let downed = events.iter().filter(|e| matches!(e, Event::Intercepted { by: 1, .. })).count();
    (world, downed)
}

#[test]
fn a_flak_shoots_down_one_missile_at_a_time() {
    let flak = |id: u32, x: i32| place_unit(id, 1, U::Flak, x, 32_500);
    let (world, downed) = salvo(2, 1, vec![flak(10, 44_500)]);
    assert_eq!((downed, world.structure(4).is_some()), (1, true), "一辆拦得住一枚");
    let (world, downed) = salvo(2, 2, vec![flak(10, 44_500)]);
    assert_eq!((downed, world.structure(4).is_some()), (1, false), "两枚一起来就漏一枚");
    let (world, downed) = salvo(2, 2, vec![flak(10, 44_500), flak(11, 46_500)]);
    assert_eq!((downed, world.structure(4).is_some()), (2, true));
}

#[test]
fn only_a_flak_in_reach_that_may_fire_stops_a_missile() {
    let far = 32_000 + rules().units[U::Flak].range.unwrap() as i32 + 2_000;
    let quiet = |stance| ScenarioUnit { stance: Some(stance), ..place_unit(10, 1, U::Flak, 44_500, 32_500) };
    let (_, downed) = salvo(2, 1, vec![place_unit(10, 1, U::Flak, far, 32_500)]);
    assert_eq!(downed, 0, "落点在射程外");
    let (_, downed) = salvo(2, 1, vec![quiet(Stance::Passive)]);
    assert_eq!(downed, 0, "不许自己开火");
    let (_, downed) = salvo(1, 1, vec![quiet(Stance::Auto)]);
    assert_eq!(downed, 0, "自己人的导弹不拦");
    let (_, downed) = salvo(2, 1, vec![place_unit(10, 1, U::Infantry, 41_500, 32_500)]);
    assert_eq!(downed, 0, "步兵打得到直升机，打不到导弹");
}

#[test]
fn a_snapshot_keeps_the_charge_and_the_missiles() {
    let mut world = charged(&armed());
    let snapshot = world.snapshot();
    let sum = world.checksum();
    decide(&mut world, vec![(1, vec![launch(20_000, 20_000)])]);
    assert_eq!(state(&mut world, 1).strikes.len(), 1);
    world.restore(&snapshot);
    assert_eq!(world.checksum(), sum);
    assert_eq!(structure(&world, SILO).arm_ms, world.rules.strike.unwrap().charge_ms, "快照记着充能");
    assert!(state(&mut world, 1).strikes.is_empty(), "也记着飞行中的导弹");
}
