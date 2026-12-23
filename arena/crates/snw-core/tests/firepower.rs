// 夹击、压制、穿甲，和装填时也选目标。
mod common;

use common::*;
use snw_core::{Scenario, ScenarioUnit, World};
use snw_protocol::{Command, Event, Rules, Ruleset, Stance, StructureKind, UnitKind};

fn full() -> Rules {
    pack_rules().with_ruleset(Ruleset::Full)
}

fn passive(id: u32, owner: u32, kind: UnitKind, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

// 两个步兵站在重甲的两个方向上开第一枪，返回开打后的世界。
fn volley(first: (i32, i32), second: (i32, i32)) -> World {
    let mut scenario = duel();
    scenario.units.extend([
        passive(20, 2, UnitKind::Heavy, 30_000, 30_000),
        place_unit(10, 1, UnitKind::Infantry, 30_000 + first.0, 30_000 + first.1),
        place_unit(11, 1, UnitKind::Infantry, 30_000 + second.0, 30_000 + second.1),
    ]);
    let mut world = start_with(full(), &scenario);
    tick(&mut world);
    world
}

#[test]
fn fire_from_opposite_sides_breaks_armor_and_adds_damage() {
    let rules = full();
    let heavy = &rules.units[UnitKind::Heavy];
    let rifle = rules.units[UnitKind::Infantry].weapon().unwrap();
    assert!(rifle.attack < heavy.armor, "步兵正面打重甲只有保底伤害，这个测试才有意义");
    let pincer = volley((-6_000, 0), (6_000, 0));
    let each = rifle.attack * rules.flank.damage_pct / 100;
    assert!(unit(&pincer, 20).flanked);
    assert_eq!(unit(&pincer, 20).hp, heavy.hp - 2 * each);
    let front = volley((-6_000, -1_000), (-6_000, 1_000));
    assert!(!unit(&front, 20).flanked);
    assert_eq!(unit(&front, 20).hp, heavy.hp - 2 * rules.combat.min_damage);
}

#[test]
fn a_wide_front_is_not_a_pincer() {
    assert!(!unit(&volley((-6_000, -5_000), (-6_000, 5_000)), 20).flanked, "夹角 80 度");
    assert!(!unit(&volley((-3_000, -5_000), (-3_000, 5_000)), 20).flanked, "夹角 118 度");
    assert!(unit(&volley((-2_500, -5_000), (-2_500, 5_000)), 20).flanked, "夹角 127 度");
}

#[test]
fn a_pincer_lasts_as_long_as_its_window_and_is_announced_once() {
    let rules = full();
    let mut world = volley((-6_000, 0), (6_000, 0));
    let mut starts = 0;
    let mut seen = 0;
    for player in [1, 2] {
        let view = state(&mut world, player);
        starts += view.events.iter().filter(|event| matches!(event, Event::Flanked { id: 20, .. })).count();
        seen += view.units.iter().filter(|unit| unit.id == 20 && unit.flanked).count();
    }
    assert_eq!((starts, seen), (2, 2), "挨打的和看得见的都收到，画面里也标着");
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![Command::Stance { ids: ids(&[10, 11]), mode: Stance::Passive }])]);
    let last = world.tick;
    let window = rules.ticks_for(rules.flank.window_ms);
    let freed = run_until(&mut world, window + 2, |world| !unit(world, 20).flanked);
    assert!(freed <= last + window, "停火后最多再算 {window} 个 tick");
}

#[test]
fn a_turret_does_not_make_a_pincer() {
    let mut scenario = duel();
    scenario.units.extend([
        passive(20, 2, UnitKind::Heavy, 14_000, 20_000),
        place_unit(10, 1, UnitKind::Infantry, 14_000, 26_000),
    ]);
    let mut world = start_with(full(), &scenario);
    tick(&mut world);
    assert!(structure(&world, 1).fired_at == Some(20) && unit(&world, 10).fired_at == Some(20));
    assert!(!unit(&world, 20).flanked);
}

fn under_fire(kind: StructureKind, units: Vec<ScenarioUnit>) -> World {
    let mut scenario: Scenario = duel();
    scenario.structures.push(place_structure(3, 1, kind, 20_000, 8_000));
    scenario.units = units;
    let mut world = start_with(full(), &scenario);
    tick(&mut world);
    world
}

#[test]
fn a_bunker_pins_the_whole_squad_but_not_vehicles() {
    let rules = full();
    let suppress = rules.combat.suppress.unwrap();
    let near = 30_000 + suppress.radius as i32;
    let mut world = under_fire(
        StructureKind::Bunker,
        vec![
            passive(10, 2, UnitKind::Infantry, 30_000, 8_000),
            passive(11, 2, UnitKind::Infantry, near, 8_000),
            passive(12, 2, UnitKind::Infantry, near + 1_100, 8_000),
            passive(13, 2, UnitKind::Heavy, 30_000, 10_500),
        ],
    );
    assert_eq!(structure(&world, 3).fired_at, Some(10));
    let left = suppress.ms - rules.game.tick_ms;
    assert_eq!(unit(&world, 10).suppressed_ms, left);
    assert_eq!(unit(&world, 11).suppressed_ms, left, "旁边的步兵一起被压制");
    assert_eq!(unit(&world, 12).suppressed_ms, 0, "半径外的不受影响");
    assert_eq!(unit(&world, 13).suppressed_ms, 0, "车辆不怕压制");
    let free = rules.units[UnitKind::Infantry].speed * rules.game.tick_ms / 1000;
    assert_eq!(world.step_length(unit(&world, 12)), free as i32);
    assert_eq!(world.step_length(unit(&world, 11)), (free * suppress.pct / 100) as i32);
    let view = state(&mut world, 2);
    let marked: Vec<u32> = view.units.iter().filter(|unit| unit.suppressed).map(|unit| unit.id).collect();
    assert_eq!(marked, vec![10, 11]);
}

#[test]
fn a_garrison_is_not_pinned_by_fire_on_its_neighbours() {
    let rules = full();
    let suppress = rules.combat.suppress.unwrap();
    let mut scenario = duel();
    scenario.structures.extend([
        place_structure(3, 1, StructureKind::Bunker, 20_000, 8_000),
        place_structure(4, 0, StructureKind::House, 30_000, 12_000),
    ]);
    scenario.units.extend([
        passive(10, 2, UnitKind::Infantry, 32_700, 12_000),
        passive(11, 2, UnitKind::Infantry, 38_000, 9_300),
    ]);
    let mut world = start_with(rules, &scenario);
    let orders = vec![
        Command::Garrison { ids: ids(&[10]), target: 4, queue: false },
        Command::Move { ids: ids(&[11]), x: 30_500, y: 9_300, queue: false },
    ];
    decide(&mut world, vec![(2, orders)]);
    assert!(unit(&world, 10).is_sheltered());
    run_until(&mut world, 100, |world| unit(world, 11).pos.x <= 31_000);
    let (inside, outside) = (unit(&world, 10), unit(&world, 11));
    assert!(inside.pos.d2(outside.pos) <= i64::from(suppress.radius).pow(2), "就在旁边");
    assert!(outside.suppressed_ms > 0);
    assert_eq!(inside.suppressed_ms, 0, "屋里的人照常装填");
}

#[test]
fn a_lance_ignores_armor_and_a_turret_does_not() {
    let rules = full();
    let heavy = &rules.units[UnitKind::Heavy];
    for (kind, armor) in [(StructureKind::Lance, 0), (StructureKind::Turret, heavy.armor)] {
        let world = under_fire(kind, vec![passive(10, 2, UnitKind::Heavy, 31_000, 8_000)]);
        let attack = rules.structures[kind].weapon().unwrap().attack;
        assert_eq!(unit(&world, 10).hp, heavy.hp - (attack - armor), "{kind:?}");
    }
}

#[test]
fn siege_guns_stay_out_of_reach_while_they_reload() {
    let rules = full();
    let gun = rules.units[UnitKind::Siege].weapon().unwrap();
    let tower = rules.structures[StructureKind::Turret].weapon().unwrap();
    let reach = (tower.range + rules.structures[StructureKind::Turret].half_extent() as u32) as i32;
    let radius = rules.units[UnitKind::Siege].radius as i32;
    let mut scenario = duel();
    scenario.structures.push(place_structure(3, 1, StructureKind::Turret, 20_000, 8_000));
    scenario
        .units
        .extend([place_unit(20, 2, UnitKind::Siege, 50_000, 8_000), passive(21, 2, UnitKind::Scout, 36_500, 8_000)]);
    let mut world = start_with(rules.clone(), &scenario);
    decide(&mut world, vec![(2, vec![Command::AttackMove { ids: ids(&[20]), x: 20_000, y: 8_000, queue: false }])]);
    run_until(&mut world, 1_000, |world| unit(world, 20).fired_at == Some(3));
    ticks(&mut world, 2 * rules.ticks_for(gun.cooldown_ms));
    let gap = unit(&world, 20).pos.x - 20_000;
    assert!(gap > reach + radius, "装填时没有往前走，离炮塔中心 {gap}");
    assert_eq!(unit(&world, 20).hp, rules.units[UnitKind::Siege].hp);
}

#[test]
fn the_rules_file_decides_which_mechanisms_are_on() {
    let rules = full();
    let on = rules.features;
    assert!(on.capture && on.storm && on.overdrive && on.flank && on.strategy);
    assert!(!on.cable && !on.doctrine, "没做的机制在规则文件里就是关着的");
    assert_eq!(pack_rules().with_ruleset(Ruleset::Basic).features, Default::default());
}
