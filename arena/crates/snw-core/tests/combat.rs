mod common;

use common::*;
use snw_core::{Order, ScenarioUnit, World};
use snw_protocol::rules::CoreLossRules;
use snw_protocol::{Command, Stance, StructureKind, UnitKind};

fn passive(id: u32, owner: u32, kind: UnitKind, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

fn hit(world: &World, id: u32, full: u32) -> bool {
    world.unit(id).is_none_or(|unit| unit.hp < full)
}

#[test]
fn range_is_measured_edge_to_edge_and_min_range_is_exclusive() {
    let rules = rules();
    let infantry = &rules.units[UnitKind::Infantry];
    let siege = &rules.units[UnitKind::Siege];
    let rifle = infantry.weapon().map_or(0, |weapon| weapon.range) as i32;
    let cannon = siege.weapon().map_or(0, |weapon| weapon.min_range) as i32;
    let (r_inf, r_siege) = (infantry.radius as i32, siege.radius as i32);
    let mut scenario = duel();
    scenario.units.extend([
        place_unit(10, 1, UnitKind::Infantry, 16_000, 20_000),
        passive(11, 2, UnitKind::Heavy, 16_000 + rifle + r_inf + rules.units[UnitKind::Heavy].radius as i32, 20_000),
        place_unit(12, 1, UnitKind::Infantry, 16_000, 40_000),
        passive(
            13,
            2,
            UnitKind::Heavy,
            16_000 + rifle + r_inf + rules.units[UnitKind::Heavy].radius as i32 + 1,
            40_000,
        ),
        place_unit(14, 1, UnitKind::Siege, 40_000, 20_000),
        passive(15, 2, UnitKind::Infantry, 40_000 + cannon + r_siege + r_inf, 20_000),
        place_unit(16, 1, UnitKind::Siege, 40_000, 40_000),
        passive(17, 2, UnitKind::Infantry, 40_000 + cannon + r_siege + r_inf + 1, 40_000),
    ]);
    let mut world = start(&scenario);
    tick(&mut world);
    assert!(hit(&world, 11, rules.units[UnitKind::Heavy].hp), "边缘距离等于射程时打得到");
    assert!(!hit(&world, 13, rules.units[UnitKind::Heavy].hp), "超出射程 1 就打不到");
    assert!(!hit(&world, 15, infantry.hp), "边缘距离等于最小射程时不能开火");
    assert!(hit(&world, 17, infantry.hp), "大于最小射程时可以开火");
}

#[test]
fn simultaneous_shots_can_kill_both_sides() {
    let mut scenario = duel();
    scenario.units.push(ScenarioUnit { hp: Some(1), ..place_unit(10, 1, UnitKind::Infantry, 20_000, 30_000) });
    scenario.units.push(ScenarioUnit { hp: Some(1), ..place_unit(11, 2, UnitKind::Infantry, 26_000, 30_000) });
    let mut world = start(&scenario);
    tick(&mut world);
    assert!(world.unit(10).is_none() && world.unit(11).is_none());
}

#[test]
fn a_shot_at_a_target_scrapped_this_tick_is_void_and_costs_no_cooldown() {
    let mut scenario = duel();
    scenario.structures.push(place_structure(20, 2, StructureKind::Relay, 46_000, 50_000));
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 36_000, 50_000));
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![
            (1, vec![Command::Attack { ids: ids(&[10]), target: 20, queue: false }]),
            (2, vec![Command::Scrap { id: 20 }]),
        ],
    );
    assert!(world.structure(20).is_none());
    assert_eq!(unit(&world, 10).attack_cd, 0);
}

#[test]
fn damage_subtracts_armor_with_a_floor_and_scales_against_structures() {
    let rules = rules();
    let weapon = |kind: UnitKind| rules.units[kind].weapon().expect("有武器");
    let heavy = &rules.units[UnitKind::Heavy];
    let mut scenario = duel();
    scenario.structures.push(place_structure(20, 2, StructureKind::Relay, 30_000, 46_000));
    scenario.structures.push(place_site(21, 2, StructureKind::Relay, 46_000, 30_000));
    scenario.units.extend([
        place_unit(10, 1, UnitKind::Heavy, 20_000, 20_000),
        passive(11, 2, UnitKind::Heavy, 26_000, 20_000),
        place_unit(12, 1, UnitKind::Raider, 20_000, 30_000),
        passive(13, 2, UnitKind::Heavy, 24_000, 30_000),
        place_unit(14, 1, UnitKind::Raider, 30_000, 41_000),
        place_unit(15, 1, UnitKind::Raider, 41_000, 30_000),
    ]);
    let mut world = start(&scenario);
    let site_hp = structure(&world, 21).hp;
    decide(
        &mut world,
        vec![(
            1,
            vec![
                Command::Attack { ids: ids(&[14]), target: 20, queue: false },
                Command::Attack { ids: ids(&[15]), target: 21, queue: false },
            ],
        )],
    );
    assert_eq!(unit(&world, 11).hp, heavy.hp - (weapon(UnitKind::Heavy).attack - heavy.armor));
    let raid = weapon(UnitKind::Raider);
    assert_eq!(unit(&world, 13).hp, heavy.hp - raid.attack.saturating_sub(heavy.armor).max(rules.combat.min_damage));
    let against_structures = raid.attack * raid.structure_damage_pct / 100;
    assert_eq!(structure(&world, 20).hp, rules.structures[StructureKind::Relay].hp - against_structures);
    assert_eq!(structure(&world, 21).hp, site_hp - against_structures);
}

#[test]
fn a_core_loses_at_most_so_much_per_window_and_other_structures_are_not_capped() {
    let mut rules = rules();
    rules.units[UnitKind::Raider].hp = 10_000;
    let raid = rules.units[UnitKind::Raider].weapon().unwrap();
    let hit = raid.attack * raid.structure_damage_pct / 100;
    rules.combat.core_loss = Some(CoreLossRules { hp: hit + 1, window_ms: 4 * raid.cooldown_ms });
    let mut scenario = duel();
    scenario.structures.push(place_structure(20, 2, StructureKind::Factory, 30_000, 46_000));
    scenario.units.extend((0..3).map(|k| place_unit(10 + k, 1, UnitKind::Raider, 56_000, 45_000 + 2000 * k as i32)));
    scenario
        .units
        .extend((0..3).map(|k| place_unit(20 + 1 + k, 1, UnitKind::Raider, 28_000 + 2000 * k as i32, 40_000)));
    let mut world = start_with(rules.clone(), &scenario);
    let attack = |list: &[u32], target| Command::Attack { ids: ids(list), target, queue: false };
    decide(&mut world, vec![(1, vec![attack(&[10, 11, 12], 2), attack(&[21, 22, 23], 20)])]);
    let lost = |world: &World, id: u32, kind: StructureKind| rules.structures[kind].hp - structure(world, id).hp;
    assert_eq!(lost(&world, 2, StructureKind::Core), hit + 1, "三发里第一发全额，第二发只剩一点，第三发作废");
    assert_eq!(lost(&world, 20, StructureKind::Factory), 3 * hit);
    let mut before = hit + 1;
    for _ in 0..3 {
        ticks(&mut world, ms_to_ticks(&rules, 4 * raid.cooldown_ms));
        let now = lost(&world, 2, StructureKind::Core);
        assert_eq!(now - before, hit + 1, "每个时段都只掉这么多");
        before = now;
    }
}

#[test]
fn sustained_fire_uses_each_units_cooldown_and_applies_armor_per_hit() {
    let mut scenario = duel();
    scenario.units.extend([
        place_unit(10, 1, UnitKind::Infantry, 24_000, 20_000),
        passive(11, 2, UnitKind::Heavy, 30_000, 20_000),
        place_unit(12, 1, UnitKind::Heavy, 24_000, 40_000),
        passive(13, 2, UnitKind::Heavy, 30_000, 40_000),
    ]);
    let mut world = start(&scenario);
    let infantry = world.rules.units[UnitKind::Infantry].weapon().unwrap();
    let heavy = world.rules.units[UnitKind::Heavy].weapon().unwrap();
    assert!(infantry.cooldown_ms < heavy.cooldown_ms && infantry.attack < heavy.attack);
    let tick_ms = world.rules.game.tick_ms;
    for elapsed in (0..=heavy.cooldown_ms).step_by(tick_ms as usize) {
        tick(&mut world);
        let target = &world.rules.units[UnitKind::Heavy];
        for (id, weapon) in [(10, infantry), (12, heavy)] {
            let fired = elapsed.is_multiple_of(weapon.cooldown_ms);
            assert_eq!(unit(&world, id).fired_at, fired.then_some(id + 1), "单位 {id}，{elapsed} ms");
            let damage = weapon.attack.saturating_sub(target.armor).max(world.rules.combat.min_damage);
            let hits = 1 + elapsed / weapon.cooldown_ms;
            assert_eq!(unit(&world, id + 1).hp, target.hp - hits * damage, "单位 {id}，{elapsed} ms");
        }
    }
}

#[test]
fn targets_prefer_units_then_distance_then_id_and_are_kept() {
    let rules = rules();
    let full = rules.units[UnitKind::Infantry].hp;
    let mut scenario = duel();
    scenario.structures.push(place_structure(20, 2, StructureKind::Relay, 26_000, 20_000));
    scenario.units.extend([
        place_unit(10, 1, UnitKind::Infantry, 20_000, 20_000),
        passive(31, 2, UnitKind::Infantry, 20_000, 28_000),
        passive(30, 2, UnitKind::Infantry, 20_000, 12_000),
    ]);
    let mut world = start(&scenario);
    tick(&mut world);
    assert_eq!(structure(&world, 20).hp, rules.structures[StructureKind::Relay].hp, "单位优先于建筑");
    assert!(hit(&world, 30, full) && !hit(&world, 31, full), "距离相同时编号小的优先");
    to_decision(&mut world);
    decide(&mut world, vec![(2, vec![Command::Move { ids: ids(&[31]), x: 20_000, y: 22_500, queue: false }])]);
    let cooldown = ms_to_ticks(&rules, rules.units[UnitKind::Infantry].weapon().map_or(0, |weapon| weapon.cooldown_ms));
    ticks(&mut world, cooldown + 1);
    assert!(!hit(&world, 31, full), "选中的目标还在范围内就不换");
}

#[test]
fn attack_move_acquires_farther_than_idle_and_passive_waits_for_orders() {
    let rules = rules();
    let infantry = &rules.units[UnitKind::Infantry];
    let rifle = infantry.weapon().map_or(0, |weapon| weapon.range) as i32;
    let reach = rifle + rules.combat.acquire_extra as i32 + 2 * infantry.radius as i32;
    let mut scenario = duel();
    scenario.units.extend([
        place_unit(10, 1, UnitKind::Infantry, 16_000, 20_000),
        passive(11, 2, UnitKind::Infantry, 16_000 + reach, 20_000),
        place_unit(12, 1, UnitKind::Infantry, 16_000, 40_000),
        passive(13, 2, UnitKind::Infantry, 16_000 + reach, 40_000),
        passive(14, 1, UnitKind::Infantry, 30_000, 30_000),
        passive(15, 2, UnitKind::Infantry, 36_000, 30_000),
    ]);
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::AttackMove { ids: ids(&[10]), x: 16_000, y: 26_000, queue: false }])]);
    assert_eq!(unit(&world, 10).engaged, Some(11), "攻击移动在射程加 acquire_extra 内选目标");
    assert_eq!(unit(&world, 12).engaged, None, "待命的单位只看射程内");
    run_until(&mut world, 100, |world| hit(world, 11, infantry.hp));
    assert!(!hit(&world, 15, infantry.hp) && !hit(&world, 14, infantry.hp), "被动姿态不自己开火");
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![Command::Attack { ids: ids(&[14]), target: 15, queue: false }])]);
    assert!(hit(&world, 15, infantry.hp), "攻击指令让被动的单位开火");
}

#[test]
fn starved_units_hold_fire_and_see_less() {
    let rules = rules();
    let mut scenario = duel();
    scenario.units.push(ScenarioUnit { rations: Some(0), ..place_unit(10, 1, UnitKind::Infantry, 30_000, 30_000) });
    scenario.units.push(passive(11, 2, UnitKind::Infantry, 37_000, 30_000));
    let mut world = start(&scenario);
    ticks(&mut world, 10);
    assert_eq!(unit(&world, 11).hp, rules.units[UnitKind::Infantry].hp);
    assert!(!world.sees_unit(1, unit(&world, 11)), "断粮的单位视野缩到 vision.starved_unit");
}

#[test]
fn trucks_feed_out_of_supply_units_in_id_order() {
    let rules = rules();
    let max = rules.units[UnitKind::Infantry].rations.unwrap_or(0);
    let mut scenario = duel();
    scenario.units.extend([
        ScenarioUnit { cargo: 7, ..place_unit(50, 1, UnitKind::Truck, 30_000, 28_000) },
        ScenarioUnit { cargo: 100, ..place_unit(51, 1, UnitKind::Truck, 30_000, 32_000) },
        ScenarioUnit { rations: Some(max - 2), ..place_unit(40, 1, UnitKind::Infantry, 28_000, 30_000) },
        ScenarioUnit { rations: Some(0), ..place_unit(41, 1, UnitKind::Infantry, 32_000, 30_000) },
    ]);
    let mut world = start(&scenario);
    while world.tick <= rules.ticks_per_second() {
        tick(&mut world);
    }
    let decay = rules.supply.decay;
    let first = (rules.supply.truck_give).min(max - (max - 2 - decay)).min(7);
    let second = rules.supply.truck_give.min(7 - first);
    let third = rules.supply.truck_give - second;
    assert_eq!(unit(&world, 40).rations, max - 2 - decay + first);
    assert_eq!(unit(&world, 41).rations, second + third);
    assert_eq!(unit(&world, 50).cargo, 7 - first - second);
    assert_eq!(unit(&world, 51).cargo, 100 - third);
}

#[test]
fn a_new_enemy_site_can_be_shot_from_the_next_tick() {
    let mut scenario = duel();
    scenario.units.push(place_unit(30, 2, UnitKind::Infantry, 24_000, 16_000));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::Build { kind: StructureKind::Relay, x: 20_000, y: 8_000 }])]);
    let site = world
        .structures
        .iter()
        .find(|structure| structure.kind == StructureKind::Relay)
        .map(|structure| (structure.id, structure.hp));
    let (id, hp) = site.expect("工地");
    assert_eq!(structure(&world, id).hp, hp);
    tick(&mut world);
    assert!(structure(&world, id).hp < hp, "下一个 tick 敌方就看得见工地并开火");
}

fn walled_in(scenario: &mut snw_core::Scenario) {
    let ring: Vec<(usize, usize)> =
        block(20, 20, 45, 45).into_iter().filter(|(i, j)| !((30..35).contains(i) && (30..35).contains(j))).collect();
    paint(&mut scenario.rows, ring, '#');
}

#[test]
fn an_unreachable_target_is_abandoned_and_the_attack_move_goes_on() {
    let full = rules().units[UnitKind::Infantry].hp;
    let mut scenario = duel();
    walled_in(&mut scenario);
    scenario.units.extend([
        place_unit(10, 1, UnitKind::Infantry, 16_500, 18_500),
        passive(31, 2, UnitKind::Infantry, 32_500, 32_000),
    ]);
    let mut rules = rules();
    rules.vision.rock_blocks = false;
    let mut world = start_with(rules, &scenario);
    decide(&mut world, vec![(1, vec![Command::AttackMove { ids: ids(&[10]), x: 48_500, y: 18_500, queue: false }])]);
    run_until(&mut world, 100, |world| unit(world, 10).engaged == Some(31));
    run_until(&mut world, 200, |world| unit(world, 10).engaged.is_none());
    assert_eq!(unit(&world, 10).abandoned, vec![31], "走到离目标最近的地方仍打不到，放弃它");
    assert!(matches!(unit(&world, 10).order, Some(Order::AttackMove { .. })), "原来的攻击移动照常执行");
    let arrived = run_until(&mut world, 200, |world| {
        assert_eq!(unit(world, 10).engaged, None, "放弃过的目标不在射程内就不再选中");
        unit(world, 10).order.is_none()
    });
    assert!(unit(&world, 10).pos.x > 47_000, "攻击移动走到了目的地，停在 tick {arrived}");
    assert!(unit(&world, 10).abandoned.is_empty(), "指令完成后放弃列表清空");
    assert_eq!(unit(&world, 31).hp, full);
}

#[test]
fn shooters_turn_from_a_structure_to_an_enemy_unit_in_range() {
    let rules = rules();
    let mut scenario = duel();
    scenario.structures.extend([
        place_structure(20, 2, StructureKind::Relay, 34_000, 32_000),
        place_structure(21, 1, StructureKind::Turret, 24_000, 8_000),
        place_structure(22, 2, StructureKind::Relay, 30_000, 22_000),
    ]);
    scenario.units.extend([
        place_unit(10, 1, UnitKind::Infantry, 28_000, 32_000),
        passive(31, 2, UnitKind::Infantry, 28_000, 50_000),
        passive(32, 2, UnitKind::Infantry, 40_000, 16_000),
    ]);
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![(
            2,
            vec![
                Command::Move { ids: ids(&[31]), x: 28_000, y: 38_000, queue: false },
                Command::Move { ids: ids(&[32]), x: 32_000, y: 12_000, queue: false },
            ],
        )],
    );
    assert_eq!(unit(&world, 10).engaged, Some(20), "射程内没有敌方单位时打建筑");
    assert_eq!(structure(&world, 21).engaged, Some(22), "炮塔同样先打建筑");
    run_until(&mut world, 60, |world| structure(world, 21).engaged == Some(32));
    run_until(&mut world, 60, |world| unit(world, 10).engaged == Some(31));
    assert!(
        world.structure(20).is_some() && world.structure(22).is_some(),
        "换目标时建筑还在，是因为敌方单位进了射程才换"
    );
    let cooldown = ms_to_ticks(&rules, rules.units[UnitKind::Infantry].weapon().map_or(0, |weapon| weapon.cooldown_ms));
    ticks(&mut world, cooldown + 1);
    assert!(unit(&world, 31).hp < rules.units[UnitKind::Infantry].hp);
}
