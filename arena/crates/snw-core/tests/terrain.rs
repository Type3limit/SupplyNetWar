mod common;

use common::*;
use snw_core::{Scenario, ScenarioUnit, SetupError, World};
use snw_protocol::{Command, Power, Reason, Stance, StructureKind, UnitKind};

fn wide() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario
}

fn passive(id: u32, owner: u32, kind: UnitKind, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

fn raise(scenario: &mut Scenario, i0: usize, j0: usize, i1: usize, j1: usize) {
    paint(&mut scenario.rows, block(i0, j0, i1, j1), '^');
}

fn raise_around(scenario: &mut Scenario, x: i32, y: i32) {
    let (i, j) = ((x / CELL) as usize, (y / CELL) as usize);
    raise(scenario, i - 1, j - 1, i + 2, j + 2);
}

fn power(world: &World, id: u32) -> Power {
    structure(world, id).power
}

fn enemy_units(world: &mut World, player: u32) -> Vec<u32> {
    let mut seen: Vec<u32> =
        state(world, player).units.iter().filter(|unit| unit.owner != player).map(|unit| unit.id).collect();
    seen.sort_unstable();
    seen
}

fn enemy_structures(world: &mut World, player: u32) -> Vec<(u32, bool)> {
    let view = state(world, player);
    view.structures.iter().filter(|structure| structure.owner != player).map(|item| (item.id, item.visible)).collect()
}

fn move_to(units: &[u32], x: i64, y: i64) -> Command {
    Command::Move { ids: ids(units), x, y, queue: false }
}

fn arrive(world: &mut World, id: u32) {
    run_until(world, 600, |world| unit(world, id).order.is_none() && world.decision_due());
}

fn relay_beyond(walls: &[(usize, usize)], far: (i32, i32)) -> Power {
    let mut scenario = wide();
    paint(&mut scenario.rows, walls.iter().copied(), '#');
    scenario.structures.push(place_structure(10, 1, StructureKind::Relay, 28_000, 48_000));
    scenario.structures.push(place_structure(11, 1, StructureKind::Relay, far.0, far.1));
    let world = start(&scenario);
    assert_eq!(power(&world, 10), Power::Grid);
    power(&world, 11)
}

#[test]
fn links_are_cut_only_by_the_inside_of_walls() {
    let along = (40_000, 48_000);
    assert_eq!(relay_beyond(&[], along), Power::Grid);
    assert_eq!(relay_beyond(&[(34, 47), (34, 48)], along), Power::Unpowered, "沿两个岩壁格子共有的边");
    assert_eq!(relay_beyond(&[(34, 47)], along), Power::Grid, "只沿一个岩壁格子的边");
    let diagonal = (36_000, 56_000);
    assert_eq!(relay_beyond(&[(31, 52)], diagonal), Power::Grid, "擦过岩壁格子的角");
    assert_eq!(relay_beyond(&[(32, 52)], diagonal), Power::Unpowered, "穿过岩壁格子");
}

fn high_link(kind: StructureKind, distance: i32, high: bool) -> Power {
    let mut scenario = wide();
    if high {
        raise(&mut scenario, 42, 44, 52, 52);
    }
    scenario.structures.push(place_structure(10, 1, StructureKind::Relay, 28_000, 48_000));
    scenario.structures.push(place_structure(11, 1, kind, 28_000 + distance, 48_000));
    let world = start(&scenario);
    assert_eq!(structure(&world, 11).high, high);
    power(&world, 11)
}

#[test]
fn relays_on_high_ground_link_further() {
    let rules = rules();
    let (low, high) = (rules.network.link_range as i32, rules.network.high_relay_link_range as i32);
    assert!(low < 19_000 && 19_000 < high && high + 1_000 <= 24_000);
    assert_eq!(high_link(StructureKind::Relay, 19_000, true), Power::Grid, "和低地建筑之间取较大的上限");
    assert_eq!(high_link(StructureKind::Relay, high, true), Power::Grid);
    assert_eq!(high_link(StructureKind::Relay, high + 1_000, true), Power::Unpowered);
    assert_eq!(high_link(StructureKind::Relay, 19_000, false), Power::Unpowered);
    assert_eq!(high_link(StructureKind::Turret, 19_000, true), Power::Unpowered, "只有中继塔在高地上连得更远");
}

#[test]
fn a_footprint_mixing_heights_is_bad_terrain() {
    let mut scenario = wide();
    raise(&mut scenario, 28, 40, 34, 56);
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                Command::Build { kind: StructureKind::Relay, x: 28_000, y: 48_000 },
                Command::Build { kind: StructureKind::Relay, x: 31_000, y: 44_000 },
            ],
        )],
    );
    assert_eq!(reasons(&world, 1), vec![(0, Reason::BadTerrain)]);
    let site = world.structures.iter().find(|structure| !structure.built).expect("全在高地上的工地");
    assert!(site.high);
}

fn plateau() -> Scenario {
    let mut scenario = wide();
    raise(&mut scenario, 40, 20, 56, 36);
    scenario.ores.push(ore(44_000, 32_000, 1500));
    scenario.structures.push(place_structure(20, 2, StructureKind::Relay, 52_000, 28_000));
    scenario.units.push(passive(30, 2, UnitKind::Infantry, 48_000, 26_000));
    scenario
}

#[test]
fn low_observers_cannot_see_or_explore_high_ground() {
    let mut scenario = plateau();
    scenario.units.push(passive(10, 1, UnitKind::Infantry, 48_000, 40_000));
    let mut world = start(&scenario);
    assert!(!world.is_unit_high(unit(&world, 10)) && world.is_unit_high(unit(&world, 30)));
    to_decision(&mut world);
    let view = state(&mut world, 1);
    assert!(!view.units.iter().any(|unit| unit.id == 30), "看不见高地上的单位");
    assert!(!view.structures.iter().any(|structure| structure.id == 20), "看不见高地上的建筑");
    assert!(view.ores.is_empty(), "看不见高地上的矿脉");
    let grid = world.grid;
    assert!(!world.explored(1, grid.index(48, 34)), "不探明高地的格子");
    assert!(world.explored(1, grid.index(48, 37)), "低地的格子照常探明");

    let mut scenario = plateau();
    scenario.units.push(passive(10, 1, UnitKind::Infantry, 48_000, 40_000));
    scenario.units.push(passive(11, 1, UnitKind::Infantry, 44_000, 24_000));
    let mut world = start(&scenario);
    to_decision(&mut world);
    let view = state(&mut world, 1);
    assert!(view.units.iter().any(|unit| unit.id == 30), "高地上的观察者看得见");
    assert!(view.structures.iter().any(|structure| structure.id == 20 && structure.visible));
    assert_eq!(view.ores.len(), 1);
    assert!(world.explored(1, grid.index(48, 34)) && world.explored(1, grid.index(44, 39)));
}

#[test]
fn firing_from_high_ground_exposes_the_shooter_for_the_reveal_time() {
    let rules = rules();
    let mut scenario = wide();
    raise(&mut scenario, 40, 20, 56, 36);
    let spec = &rules.units[UnitKind::Infantry];
    let edge = 28_000 + (spec.range.unwrap() + 2 * spec.radius + rules.combat.high_ground_range_bonus) as i32;
    scenario.units.extend([
        place_unit(30, 2, UnitKind::Infantry, 48_000, 28_000),
        ScenarioUnit { hp: Some(1), ..passive(10, 1, UnitKind::Infantry, 48_000, edge) },
        passive(11, 1, UnitKind::Infantry, 48_000, 44_000),
    ]);
    let mut world = start(&scenario);
    assert_eq!(enemy_units(&mut world, 1), Vec::<u32>::new());
    tick(&mut world);
    assert!(world.unit(10).is_none(), "高地上的步兵打到射程加成之内的低地目标");
    let reveal_ticks = ms_to_ticks(&rules, rules.vision.high_ground_reveal_ms);
    let mut visible = 0;
    for _ in 0..reveal_ticks {
        if enemy_units(&mut world, 1) == vec![30] {
            visible += 1;
        }
        tick(&mut world);
    }
    assert_eq!(visible, reveal_ticks - 1, "开火的 tick 算第 1 个，倒计时在第 {reveal_ticks} 个 tick 的第 10 步减到 0");
    assert_eq!(unit(&world, 30).expose_ms, 0);
    assert_eq!(enemy_units(&mut world, 1), Vec::<u32>::new());
}

#[test]
fn remembered_high_structures_stay_until_a_high_observer_sees_the_footprint() {
    let mut scenario = plateau();
    scenario.units.push(passive(10, 1, UnitKind::Infantry, 46_000, 30_000));
    let mut world = start(&scenario);
    to_decision(&mut world);
    assert!(enemy_structures(&mut world, 1).contains(&(20, true)));
    decide(&mut world, vec![(1, vec![move_to(&[10], 46_000, 40_000)])]);
    arrive(&mut world, 10);
    decide(&mut world, vec![(2, vec![Command::Scrap { id: 20 }])]);
    to_decision(&mut world);
    assert!(world.structure(20).is_none());
    assert_eq!(enemy_structures(&mut world, 1), vec![(20, false)], "低地看不到高地上的占地，记忆不去掉");
    decide(&mut world, vec![(1, vec![move_to(&[10], 46_000, 30_000)])]);
    arrive(&mut world, 10);
    assert_eq!(enemy_structures(&mut world, 1), Vec::new(), "回到高地看到占地后忘掉");
}

fn fires(kind: UnitKind, attacker_high: bool, target_high: bool, edge: i32) -> bool {
    let rules = rules();
    let gap = rules.units[kind].radius as i32 + rules.units[UnitKind::Heavy].radius as i32 + edge;
    let (ax, tx, y) = (30_000, 30_000 + gap, 48_000);
    let mut scenario = wide();
    if attacker_high {
        raise_around(&mut scenario, ax, y);
    }
    if target_high {
        raise_around(&mut scenario, tx, y);
    }
    raise_around(&mut scenario, tx, y + 6_000);
    scenario.units.extend([
        place_unit(10, 1, kind, ax, y),
        passive(11, 1, UnitKind::Infantry, tx, y + 6_000),
        passive(30, 2, UnitKind::Heavy, tx, y),
    ]);
    let mut world = start(&scenario);
    tick(&mut world);
    unit(&world, 30).hp < rules.units[UnitKind::Heavy].hp
}

#[test]
fn high_attackers_reach_further_against_low_targets_only() {
    let rules = rules();
    let rifle = rules.units[UnitKind::Infantry].weapon().map_or(0, |weapon| weapon.range) as i32;
    let bonus = rules.combat.high_ground_range_bonus as i32;
    assert!(fires(UnitKind::Infantry, true, false, rifle + bonus), "边缘距离恰好等于射程加成");
    assert!(!fires(UnitKind::Infantry, true, false, rifle + bonus + 1));
    assert!(fires(UnitKind::Infantry, false, false, rifle));
    assert!(!fires(UnitKind::Infantry, false, false, rifle + 1));
    assert!(fires(UnitKind::Infantry, false, true, rifle));
    assert!(!fires(UnitKind::Infantry, false, true, rifle + 1), "低地打高地没有加成");
    assert!(!fires(UnitKind::Infantry, true, true, rifle + 1), "高地打高地没有加成");
    let siege = rules.units[UnitKind::Siege].weapon().map_or(0, |weapon| weapon.min_range) as i32;
    assert!(!fires(UnitKind::Siege, true, false, siege), "最小射程不变");
    assert!(fires(UnitKind::Siege, true, false, siege + 1));
}

fn attack_move_engages(edge: i32) -> Option<u32> {
    let rules = rules();
    let gap = 2 * rules.units[UnitKind::Infantry].radius as i32 + edge;
    let (ax, y) = (40_000, 48_000);
    let mut scenario = wide();
    raise_around(&mut scenario, ax, y);
    scenario
        .units
        .extend([place_unit(10, 1, UnitKind::Infantry, ax, y), passive(30, 2, UnitKind::Infantry, ax, y + gap)]);
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::AttackMove { ids: ids(&[10]), x: 40_000, y: 20_000, queue: false }])]);
    unit(&world, 10).engaged
}

#[test]
fn attack_move_selects_targets_with_the_bonus_included() {
    let rules = rules();
    let rifle = rules.units[UnitKind::Infantry].weapon().map_or(0, |weapon| weapon.range) as i32;
    let reach = rifle + rules.combat.high_ground_range_bonus as i32 + rules.combat.acquire_extra as i32;
    assert_eq!(attack_move_engages(reach), Some(30));
    assert_eq!(attack_move_engages(reach + 1), None);
}

#[test]
fn river_cells_slow_the_next_step_after_starvation() {
    let rules = rules();
    let speed = (rules.units[UnitKind::Infantry].speed * rules.game.tick_ms / 1000) as i32;
    let wet = speed * rules.movement.river_speed_pct as i32 / 100;
    let starved_wet = speed * rules.supply.starved_speed_pct as i32 / 100 * rules.movement.river_speed_pct as i32 / 100;
    let mut scenario = wide();
    paint(&mut scenario.rows, block(24, 60, 80, 72), '~');
    scenario.units.extend([
        place_unit(10, 1, UnitKind::Infantry, 30_000, 64_500),
        ScenarioUnit { rations: Some(0), ..place_unit(11, 1, UnitKind::Infantry, 30_000, 67_500) },
        place_unit(12, 1, UnitKind::Infantry, 40_000, 59_000),
    ]);
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![(1, vec![move_to(&[10], 70_000, 64_500), move_to(&[11], 70_000, 67_500), move_to(&[12], 40_000, 70_000)])],
    );
    let mut steps = vec![(unit(&world, 10).pos.x - 30_000, unit(&world, 11).pos.x - 30_000)];
    let mut dive = vec![unit(&world, 12).pos.y - 59_000];
    for _ in 0..6 {
        let before = (unit(&world, 10).pos, unit(&world, 11).pos, unit(&world, 12).pos);
        tick(&mut world);
        steps.push((unit(&world, 10).pos.x - before.0.x, unit(&world, 11).pos.x - before.1.x));
        dive.push(unit(&world, 12).pos.y - before.2.y);
    }
    assert!(steps.iter().all(|step| *step == (wet, starved_wet)), "{steps:?}");
    assert_eq!(dive, vec![speed, speed, speed, speed, wet, wet, wet], "按移动之前所在的格子减速");
}

#[test]
fn units_cross_at_a_nearby_ford_instead_of_wading() {
    let mut scenario = wide();
    let river: Vec<(usize, usize)> =
        (0..96).filter(|i| !(38..43).contains(i)).flat_map(|i| (60..64).map(move |j| (i, j))).collect();
    paint(&mut scenario.rows, river, '~');
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 36_500, 52_500));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![move_to(&[10], 36_500, 72_500)])]);
    let grid = world.grid;
    let wet = |world: &World| {
        let (i, j) = unit(world, 10).pos.cell();
        world.terrain[grid.index(i, j)] == snw_protocol::Terrain::River
    };
    let mut waded = wet(&world);
    for _ in 0..400 {
        if unit(&world, 10).order.is_none() {
            break;
        }
        tick(&mut world);
        waded |= wet(&world);
    }
    assert!(unit(&world, 10).order.is_none(), "走到了对岸");
    assert!(!waded, "绕到浅滩过河，没有踏进河谷");
}

#[test]
fn scenario_rows_mark_high_plain_and_footprints_need_one_height() {
    let mut scenario = wide();
    raise(&mut scenario, 40, 20, 56, 36);
    let world = start(&scenario);
    let grid = world.grid;
    assert!(world.high.get(grid.index(40, 20)) && world.high.get(grid.index(55, 35)));
    assert!(!world.high.get(grid.index(39, 20)) && !world.high.get(grid.index(56, 35)));
    assert_eq!(world.terrain[grid.index(40, 20)], snw_protocol::Terrain::Plain);
    let mut mixed_ore = scenario.clone();
    mixed_ore.ores.push(ore(40_000, 30_000, 1500));
    let mut mixed_hub = scenario.clone();
    mixed_hub.hubs.push(hub(56_000, 30_000));
    let mut mixed_structure = scenario.clone();
    mixed_structure.structures.push(place_structure(10, 1, StructureKind::Relay, 48_000, 36_000));
    for (name, broken, point) in [
        ("矿脉", mixed_ore, "(40000, 30000)"),
        ("枢纽", mixed_hub, "(56000, 30000)"),
        ("建筑", mixed_structure, "(48000, 36000)"),
    ] {
        match World::from_scenario(rules(), &broken) {
            Err(SetupError::Scenario(problem)) => assert!(problem.contains(point), "{name}：{problem}"),
            other => panic!("{name} 的占地高度不一致应当报错：{:?}", other.err()),
        }
    }
}
