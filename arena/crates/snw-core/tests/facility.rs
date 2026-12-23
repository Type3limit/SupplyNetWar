// 中立设施：步兵占住才归人，电厂给电，雷达站给视野，谁都打不坏；还有枢纽的分值。
mod common;

use common::*;
use snw_core::{Scenario, World};
use snw_protocol::{Command, Event, Reason, StormSpan, StructureKind as S, UnitKind as U};

const PLANT: u32 = 3;
const RADAR: u32 = 4;

fn landmarks() -> Scenario {
    let mut scenario = duel();
    scenario.structures.extend([
        place_structure(PLANT, 0, S::PowerPlant, 30_000, 12_000),
        place_structure(RADAR, 0, S::RadarStation, 32_000, 32_000),
    ]);
    scenario
}

fn claim_ticks(world: &World) -> u32 {
    ms_to_ticks(&world.rules, world.rules.facilities.unwrap().claim_ms)
}

#[test]
fn infantry_claims_a_plant_and_it_keeps_paying_after_they_leave() {
    let mut scenario = landmarks();
    scenario.units.push(place_unit(10, 1, U::Infantry, 23_500, 12_500));
    let mut world = start(&scenario);
    let need = claim_ticks(&world);
    ticks(&mut world, need - 1);
    assert_eq!((structure(&world, PLANT).holder, structure(&world, PLANT).claimant), (0, 1));
    ticks(&mut world, 1);
    assert_eq!(structure(&world, PLANT).holder, 1);
    to_decision(&mut world);
    for player in [1, 2] {
        let view = state(&mut world, player);
        assert!(view.events.iter().any(|e| matches!(e, Event::Claimed { id: PLANT, by: 1, .. })), "双方都收到");
        let plant = view.structures.iter().find(|s| s.id == PLANT).expect("谁都看得见");
        assert_eq!(plant.claim.map(|claim| claim.holder), Some(1));
    }
    decide(&mut world, vec![(1, vec![Command::Move { ids: ids(&[10]), x: 12_500, y: 20_500, queue: false }])]);
    ticks(&mut world, 100);
    let rules = &world.rules;
    let expected = rules.economy.core_income + rules.facilities.unwrap().plant_income;
    assert_eq!((world.player(1).income, world.player(2).income), (expected, rules.economy.core_income));
    let snapshot = world.snapshot();
    ticks(&mut world, 60);
    let sum = world.checksum();
    world.restore(&snapshot);
    ticks(&mut world, 60);
    assert_eq!(world.checksum(), sum);
}

#[test]
fn only_infantry_claims_and_an_enemy_on_the_ground_stops_it() {
    let mut scenario = landmarks();
    scenario.units.push(place_unit(10, 1, U::Heavy, 23_500, 12_500));
    let mut world = start(&scenario);
    let need = claim_ticks(&world);
    ticks(&mut world, need + 20);
    assert_eq!(structure(&world, PLANT).holder, 0, "车辆占不了");
    scenario.units[0] = place_unit(10, 1, U::Infantry, 23_500, 12_500);
    scenario.units.push(place_unit(20, 2, U::Truck, 37_500, 12_500));
    let mut world = start(&scenario);
    ticks(&mut world, 40);
    let plant = structure(&world, PLANT);
    assert_eq!((plant.holder, plant.claimant, plant.claim_ms), (0, 0, 0), "对面有人站着就占不了");
}

#[test]
fn a_held_radar_sees_far_over_rock_for_the_whole_team() {
    let mut scenario = landmarks();
    paint(&mut scenario.rows, block(40, 26, 44, 40), '#');
    scenario.units.push(place_unit(20, 2, U::Heavy, 50_500, 32_500));
    let mut world = start(&scenario);
    assert!(!world.sees_unit(1, unit(&world, 20)));
    world.structures.iter_mut().find(|s| s.id == RADAR).unwrap().holder = 1;
    ticks(&mut world, 4);
    assert!(world.sees_unit(1, unit(&world, 20)), "隔着山也看得见");
    let cell = world.grid.index(50, 32);
    assert!(world.team_visible(1).get(cell));
}

#[test]
fn a_storm_shortens_the_radar_too() {
    let mut scenario = landmarks();
    scenario.storms = Some(vec![StormSpan { start_ms: 1_000, end_ms: 2_000 }]);
    // 离雷达站 34 格，夹在平时和磁暴时的两种视野之间。
    scenario.units.push(place_unit(20, 2, U::Heavy, 8_000, 56_000));
    let mut world = start_with(first_batch(), &scenario);
    world.structures.iter_mut().find(|s| s.id == RADAR).unwrap().holder = 1;
    ticks(&mut world, 10);
    assert!(world.sees_unit(1, unit(&world, 20)));
    ticks(&mut world, 20);
    assert!(!world.sees_unit(1, unit(&world, 20)), "磁暴里看不了那么远");
    ticks(&mut world, 20);
    assert!(world.sees_unit(1, unit(&world, 20)));
}

#[test]
fn facilities_cannot_be_hurt_or_cleared() {
    let mut scenario = landmarks();
    scenario.units.extend([place_unit(10, 1, U::Heavy, 23_500, 12_500), place_unit(11, 1, U::Sapper, 23_500, 14_500)]);
    let mut world = start(&scenario);
    let target = i64::from(PLANT);
    let orders = vec![
        Command::Attack { ids: ids(&[10]), target, queue: false },
        Command::Clear { ids: ids(&[11]), target, queue: false },
    ];
    decide(&mut world, vec![(1, orders)]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotAllowed), (1, Reason::NotAllowed)]);
}

#[test]
fn central_hubs_pay_double_and_everything_pays_more_late() {
    let mut scenario = duel();
    scenario.hubs.extend([hub(32_000, 32_000), hub(22_000, 8_000)]);
    paint(&mut scenario.rows, block(18, 4, 26, 12), '^');
    scenario.structures.extend([
        place_structure(3, 1, S::Relay, 18_000, 18_000),
        place_structure(6, 1, S::Relay, 26_000, 26_000),
        place_structure(4, 1, S::Hubstation, 32_000, 32_000),
        place_structure(5, 1, S::Hubstation, 22_000, 8_000),
    ]);
    let mut world = start(&scenario);
    let worth = world.rules.economy.hub_worth.unwrap();
    assert_eq!(world.hub_worth, vec![worth.center_pct, worth.high_pct]);
    assert_eq!(world.init_view(1, "m").map.hub_worth, world.hub_worth);
    let factor = world.rules.game.vp_goal_factor_by_teams[&2];
    assert_eq!(world.vp_goal, factor * (worth.center_pct + worth.high_pct) / 100 / 2);
    ticks(&mut world, 20);
    let before = world.team(1).vp;
    ticks(&mut world, 400);
    assert_eq!(world.team(1).vp - before, 20 * (worth.center_pct + worth.high_pct) / 100);
    world.tick = ms_to_ticks(&world.rules, worth.late_ms) + 1;
    let before = world.team(1).vp;
    ticks(&mut world, 2_000);
    let late = |pct: u32| pct * worth.late_pct / 100;
    assert_eq!(world.team(1).vp - before, late(worth.center_pct) + late(worth.high_pct));
}
