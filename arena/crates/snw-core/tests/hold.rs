mod common;

use common::*;
use snw_core::{Scenario, World};
use snw_protocol::{Command, StructureKind as S, UnitKind as U};

fn outpost() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 80_000, 48_000)];
    scenario.players[0].energy = Some(1500);
    scenario.hubs.push(hub(30_000, 48_000));
    scenario.structures.push(place_structure(3, 1, S::Hubstation, 30_000, 48_000));
    scenario
}

fn play(world: &mut World, params: &[(String, i64)], seconds: u32) {
    let mut bot = snw_bots::find("b3_hold").unwrap().create(params).unwrap();
    bot.on_init(&world.init_view(1, "hold"));
    let ticks = ms_to_ticks(&world.rules, seconds * 1000);
    for _ in 0..ticks {
        if !world.decision_due() {
            tick(world);
            continue;
        }
        let orders = bot.on_state(&state(world, 1));
        decide(world, vec![(1, orders.commands)]);
        assert!(reasons(world, 1).is_empty(), "tick {}: {:?}", world.tick, reasons(world, 1));
    }
}

#[test]
fn a_newly_available_nearer_hub_does_not_exceed_the_limit() {
    let mut scenario = outpost();
    scenario.hubs.push(hub(16_000, 58_000));
    let mut world = start(&scenario);
    play(&mut world, &[("hubs".into(), 1)], 35);
    assert_eq!(world.structures.iter().filter(|s| s.kind == S::Hubstation).count(), 1);
}

#[test]
fn guards_and_reserve_distinguish_a_scout_a_raid_and_a_wave() {
    for (count, intercept, recall) in [(1, false, false), (3, true, false), (8, false, true)] {
        let mut scenario = outpost();
        scenario.units.push(place_unit(10, 1, U::Infantry, 34_000, 48_000));
        scenario.units.push(place_unit(11, 1, U::Heavy, 22_000, 48_000));
        for i in 0..count {
            scenario.units.push(place_unit(20 + i, 2, U::Raider, 46_000, 41_000 + i as i32 * 2_000));
        }
        let mut world = start(&scenario);
        let mut bot = snw_bots::find("b3_hold").unwrap().create(&[("reserve".into(), 1)]).unwrap();
        bot.on_init(&world.init_view(1, "hold"));
        let orders = bot.on_state(&state(&mut world, 1));
        let recalled = orders
            .commands
            .iter()
            .any(|command| matches!(command, Command::Move { ids, x, .. } if ids.contains(&10) && *x < 30_000));
        let reinforced = orders
            .commands
            .iter()
            .any(|command| matches!(command, Command::AttackMove { ids, x, .. } if ids.contains(&11) && *x > 30_000));
        assert_eq!((reinforced, recalled), (intercept, recall), "{count} 个游骑");
        decide(&mut world, vec![(1, orders.commands)]);
        assert!(reasons(&world, 1).is_empty());
    }
}

#[test]
fn factory_respects_the_configured_start_time_and_can_train_a_reserve() {
    let mut world = start(&outpost());
    let params = [("factory_s".into(), 60), ("reserve".into(), 1)];
    let mut bot = snw_bots::find("b3_hold").unwrap().create(&params).unwrap();
    bot.on_init(&world.init_view(1, "hold"));
    let mut factory = None;
    for _ in 0..ms_to_ticks(&world.rules, 150_000) {
        if !world.decision_due() {
            tick(&mut world);
            continue;
        }
        let view = state(&mut world, 1);
        let commands = bot.on_state(&view).commands;
        if commands.iter().any(|c| matches!(c, Command::Build { kind: S::Factory, .. })) {
            factory.get_or_insert(view.time_ms);
        }
        decide(&mut world, vec![(1, commands)]);
        assert!(reasons(&world, 1).is_empty());
    }
    assert_eq!(factory, Some(60_000));
    assert!(world.units.iter().any(|u| u.kind == U::Heavy && u.owner == 1));
}

#[test]
fn sapper_clears_the_approach_and_builds_within_supply_station_range() {
    let mut scenario = outpost();
    scenario.structures.push(place_structure(4, 0, S::Tree, 44_000, 48_000));
    scenario.units.push(place_unit(10, 1, U::Sapper, 38_000, 48_000));
    let mut world = start(&scenario);
    play(&mut world, &[], 75);
    let built = |kind| world.structures.iter().find(|s| s.built && s.kind == kind).unwrap();
    let fort = built(S::Fort);
    let station = built(S::SupplyStation);
    assert!(world.structures.iter().all(|s| s.id != 4));
    assert!(fort.pos.x > structure(&world, 3).pos.x);
    let range = world.rules.engineering.unwrap().station_range;
    assert!(fort.pos.d2(station.pos) <= i64::from(range).pow(2));
    assert!(station.stock > 0);
    assert!(world.units.iter().any(|u| u.is_sheltered() && u.pos == fort.pos));
}
