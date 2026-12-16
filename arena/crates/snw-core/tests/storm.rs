mod common;

use common::*;
use snw_core::mechanisms::storm::schedule;
use snw_core::{Scenario, ScenarioUnit, World};
use snw_geometry::grid::CELL;
use snw_protocol::{Command, Event, Power, Rules, Stance, StormSpan, StructureKind, UnitKind};

const START_MS: u32 = 1_000;
const END_MS: u32 = 2_000;

fn stormy() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario.storms = Some(vec![StormSpan { start_ms: START_MS, end_ms: END_MS }]);
    scenario
}

fn tick_at(rules: &Rules, ms: u32) -> u32 {
    ms / rules.game.tick_ms + 1
}

fn run_to(world: &mut World, tick_number: u32) {
    while world.tick < tick_number {
        tick(world);
    }
}

fn passive(id: u32, owner: u32, kind: UnitKind, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

#[test]
fn the_schedule_follows_the_rule_intervals_and_durations() {
    let rules = first_batch();
    let storm = &rules.storm;
    for seed in [1, 7, 0xabcdef] {
        let spans = schedule(&rules, seed);
        assert_eq!(spans.len(), storm.count as usize);
        let mut previous = 0;
        for (index, span) in spans.iter().enumerate() {
            let gap = span.start_ms - previous;
            assert!((storm.interval_min_ms..=storm.interval_max_ms).contains(&gap), "第 {} 次的间隔 {gap}", index + 1);
            assert!(span.start_ms.is_multiple_of(rules.game.tick_ms));
            assert_eq!(span.end_ms - span.start_ms, storm.durations_ms[index]);
            previous = span.start_ms;
        }
    }
    assert_eq!(schedule(&rules, 1), schedule(&rules, 1), "同一种子的时间表相同");
    assert!(schedule(&common::rules(), 1).is_empty(), "关掉磁暴时没有时间表");
}

#[test]
fn a_scenario_schedule_needs_the_storm_switch() {
    assert!(World::from_scenario(rules(), &stormy()).is_err());
}

// Why: 规则 10.2 和 10.4：连线在磁暴第一个 tick 的第 6 步断开，最后一个磁暴 tick 仍按磁暴结算，结束后第一个 tick 恢复并重启。
#[test]
fn links_shorten_for_exactly_the_storm_ticks() {
    let rules = first_batch();
    let reach = rules.network.link_range as i32;
    assert!(rules.storm.link_range < rules.network.link_range);
    let mut scenario = stormy();
    scenario.structures.push(place_structure(10, 1, StructureKind::Relay, 16_000 + reach, 48_000));
    let mut world = start_with(rules.clone(), &scenario);
    let (first, after) = (tick_at(&rules, START_MS), tick_at(&rules, END_MS));
    run_to(&mut world, first);
    assert_eq!(structure(&world, 10).power, Power::Grid);
    tick(&mut world);
    assert_eq!(structure(&world, 10).power, Power::Unpowered, "磁暴第一个 tick 连线断开");
    run_to(&mut world, after);
    assert_eq!(structure(&world, 10).power, Power::Unpowered, "最后一个磁暴 tick 仍然断开");
    tick(&mut world);
    assert_eq!(structure(&world, 10).power, Power::Grid, "磁暴结束后第一个 tick 恢复");
    assert!(structure(&world, 10).reboot_ms > 0, "重新有电的建筑重启");
}

#[test]
fn the_state_reports_the_storm_and_the_events_arrive() {
    let rules = first_batch();
    let mut world = start_with(rules.clone(), &stormy());
    let (first, after) = (tick_at(&rules, START_MS), tick_at(&rules, END_MS));
    let initial = state(&mut world, 1);
    assert_eq!((initial.storm.active, initial.storm.next_change_ms), (false, Some(START_MS)));
    run_to(&mut world, first);
    let opening = state(&mut world, 1);
    assert_eq!((opening.storm.active, opening.storm.next_change_ms), (true, Some(END_MS)));
    tick(&mut world);
    assert!(state(&mut world, 1).events.contains(&Event::StormStart { tick: first }));
    run_to(&mut world, after);
    let closing = state(&mut world, 1);
    assert_eq!((closing.storm.active, closing.storm.next_change_ms), (false, None));
    tick(&mut world);
    assert!(state(&mut world, 1).events.contains(&Event::StormEnd { tick: after }));
    assert_eq!(world.init_view(1, "test").storms, vec![StormSpan { start_ms: START_MS, end_ms: END_MS }]);
}

// Why: 规则 10.2 和 10.3：第 10 步按下一个 tick 是否磁暴算视野，磁暴第一个 tick 的局面已经缩小，结束后第一个 tick 的局面恢复。
#[test]
fn vision_shrinks_in_the_states_of_storm_ticks() {
    let rules = first_batch();
    let vision = rules.units[UnitKind::Infantry].vision as i32;
    let gap = vision - 2 * CELL;
    assert!(gap > vision - rules.storm.vision_penalty as i32);
    let mut scenario = stormy();
    scenario.units.push(passive(30, 1, UnitKind::Infantry, 40_000, 48_000));
    scenario.units.push(passive(31, 2, UnitKind::Infantry, 40_000 + gap, 48_000));
    let mut world = start_with(rules.clone(), &scenario);
    let (first, after) = (tick_at(&rules, START_MS), tick_at(&rules, END_MS));
    let seen = |world: &World| world.sees_unit(1, unit(world, 31));
    run_to(&mut world, first - 1);
    assert!(seen(&world));
    tick(&mut world);
    assert_eq!(world.tick, first);
    assert!(!seen(&world), "磁暴第一个 tick 的局面里视野已经缩小");
    run_to(&mut world, after - 1);
    assert!(!seen(&world));
    tick(&mut world);
    assert!(seen(&world), "磁暴结束后第一个 tick 的局面恢复视野");
}

// Why: 规则 10.3 和 11.4：超载中的中继塔连线上限不受磁暴影响，另一端取较大的上限。
#[test]
fn overdriven_relays_keep_their_reach_through_the_storm() {
    let rules = first_batch();
    let reach = rules.network.link_range as i32;
    let mut scenario = stormy();
    scenario.structures.push(place_structure(10, 1, StructureKind::Relay, 16_000 + reach, 48_000));
    scenario.structures.push(place_structure(11, 1, StructureKind::Turret, 16_000 + 2 * reach, 48_000));
    let mut world = start_with(rules.clone(), &scenario);
    decide(&mut world, vec![(1, vec![Command::Overdrive { id: 10 }])]);
    assert!(reasons(&world, 1).is_empty(), "{:?}", reasons(&world, 1));
    run_to(&mut world, tick_at(&rules, START_MS) + 1);
    assert!(world.is_storm_tick(world.tick - 1));
    assert_eq!(structure(&world, 10).power, Power::Grid);
    assert_eq!(structure(&world, 11).power, Power::Grid);
}

// Why: 《引擎实现说明》第 10 节第 80 条：高地上的中继塔平时用高地的上限，磁暴时也降到磁暴的上限。
#[test]
fn high_relays_also_shorten_in_storms() {
    let rules = first_batch();
    let distance = rules.network.link_range as i32 + 2 * CELL;
    assert!(distance <= rules.network.high_relay_link_range as i32);
    let mut scenario = stormy();
    let x = 16_000 + distance;
    let (i, j) = ((x / CELL) as usize, (48_000 / CELL) as usize);
    paint(&mut scenario.rows, block(i - 3, j - 3, i + 3, j + 3), '^');
    scenario.structures.push(place_structure(10, 1, StructureKind::Relay, x, 48_000));
    let mut world = start_with(rules.clone(), &scenario);
    assert!(structure(&world, 10).high);
    assert_eq!(structure(&world, 10).power, Power::Grid);
    run_to(&mut world, tick_at(&rules, START_MS) + 1);
    assert_eq!(structure(&world, 10).power, Power::Unpowered);
}
