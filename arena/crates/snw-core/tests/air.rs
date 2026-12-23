// 武装直升机：飞过一切地形，只有带对空标记的武器打得到它，占不了地。防空车：只打天上的。
mod common;

use common::*;
use snw_core::ScenarioUnit;
use snw_protocol::{Command, Reason, Stance, StructureKind as S, UnitKind as U};

fn passive(id: u32, owner: u32, kind: U, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

#[test]
fn a_gunship_flies_straight_over_rock_water_and_buildings() {
    let mut scenario = duel();
    paint(&mut scenario.rows, block(24, 0, 30, SIDE), '#');
    paint(&mut scenario.rows, block(34, 0, 40, SIDE), '~');
    scenario.structures.push(place_structure(3, 1, S::Wall, 32_000, 32_000));
    scenario.units.extend([passive(10, 1, U::Gunship, 18_500, 32_500), passive(20, 2, U::Infantry, 31_500, 30_500)]);
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::Move { ids: ids(&[10]), x: 46_500, y: 32_500, queue: false }])]);
    let speed = world.rules.units[U::Gunship].speed as i32;
    let ground = unit(&world, 20).pos;
    let mut last = unit(&world, 10).pos;
    while unit(&world, 10).order.is_some() {
        tick(&mut world);
        let now = unit(&world, 10).pos;
        assert_eq!(now.y, 32_500, "一直走直线");
        assert!(now.x - last.x == speed / 20 || unit(&world, 10).order.is_none(), "过山过河都不减速");
        last = now;
    }
    assert!(last.x > 46_000);
    assert_eq!(unit(&world, 20).pos, ground, "从头顶飞过不会挤开地面单位");
}

#[test]
fn only_anti_air_weapons_reach_it() {
    let rules = rules();
    let shooters: Vec<U> = rules.units.kinds().filter(|kind| rules.units[*kind].weapon().is_some()).collect();
    for kind in shooters {
        let mut scenario = duel();
        scenario.units.extend([place_unit(10, 1, kind, 28_500, 32_500), passive(20, 2, U::Gunship, 34_500, 32_500)]);
        if kind == U::Siege {
            scenario.units[1].x = 40_500;
        }
        let mut world = start(&scenario);
        let anti_air = rules.units[kind].anti_air;
        ticks(&mut world, 4);
        assert_eq!(unit(&world, 20).hp < rules.units[U::Gunship].hp, anti_air, "{kind:?}");
        decide(&mut world, vec![(1, vec![Command::Attack { ids: ids(&[10]), target: 20, queue: false }])]);
        let refused = if anti_air { vec![] } else { vec![(0, Reason::NotAllowed)] };
        assert_eq!(reasons(&world, 1), refused, "{kind:?}");
    }
    assert!(rules.units[U::Infantry].anti_air && !rules.units[U::Heavy].anti_air);
    assert!(rules.structures[S::Turret].anti_air && !rules.structures[S::Lance].anti_air);
}

#[test]
fn a_flak_ignores_everything_on_the_ground() {
    let mut scenario = duel();
    scenario.structures.push(place_structure(3, 2, S::Relay, 32_000, 40_000));
    scenario.units.extend([place_unit(10, 1, U::Flak, 28_500, 32_500), passive(20, 2, U::Infantry, 34_500, 32_500)]);
    let mut world = start(&scenario);
    ticks(&mut world, 40);
    assert_eq!(unit(&world, 20).hp, world.rules.units[U::Infantry].hp, "步兵站在跟前也不打");
    assert_eq!(structure(&world, 3).hp, world.rules.structures[S::Relay].hp);
    let order = |target| Command::Attack { ids: ids(&[10]), target, queue: false };
    for target in [20, 3] {
        to_decision(&mut world);
        decide(&mut world, vec![(1, vec![order(target)])]);
        assert_eq!(reasons(&world, 1), vec![(0, Reason::NotAllowed)]);
    }
}

#[test]
fn it_sees_over_rock_and_onto_high_ground_and_is_seen_by_everyone_in_range() {
    let mut scenario = duel();
    paint(&mut scenario.rows, block(30, 24, 34, 40), '#');
    paint(&mut scenario.rows, block(20, 44, 34, 60), '#');
    paint(&mut scenario.rows, block(22, 46, 32, 58), '^');
    scenario.units.extend([
        passive(10, 1, U::Gunship, 28_500, 36_500),
        passive(20, 2, U::Infantry, 37_500, 34_500),
        passive(21, 2, U::Infantry, 27_500, 50_500),
    ]);
    let world = start(&scenario);
    assert!(world.sees_unit(1, unit(&world, 20)) && world.sees_unit(1, unit(&world, 21)));
    assert!(world.sees_unit(2, unit(&world, 10)), "它自己也藏不住");
}

#[test]
fn it_neither_takes_nor_contests_ground() {
    let mut scenario = duel();
    scenario.hubs.push(hub(32_000, 32_000));
    scenario.units.extend([passive(10, 1, U::Infantry, 32_500, 28_500), passive(20, 2, U::Gunship, 32_500, 33_500)]);
    let mut world = start(&scenario);
    ticks(&mut world, 40);
    let held = world.occupations(None);
    assert_eq!((held.len(), held[0].team), (1, 1), "敌机在头顶上不影响步兵占枢纽");
}

#[test]
fn an_airfield_trains_it() {
    let mut scenario = duel();
    scenario.structures.push(place_structure(3, 1, S::Airfield, 18_000, 14_000));
    let mut world = start(&scenario);
    let train = |at: i64| Command::Train { at, kind: U::Gunship };
    decide(&mut world, vec![(1, vec![train(1), train(3)])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotAllowed)]);
    let wait = world.rules.units[U::Gunship].train_ms / 50 + 5;
    run_until(&mut world, wait, |world| world.units.iter().any(|u| u.kind == U::Gunship && u.owner == 1));
}
