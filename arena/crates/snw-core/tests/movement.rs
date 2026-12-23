mod common;

use common::*;
use snw_core::{Order, Scenario, ScenarioUnit, World};
use snw_protocol::{Command, Reason, Stance, StructureKind, UnitKind};

fn move_to(units: &[u32], x: i64, y: i64, queue: bool) -> Command {
    Command::Move { ids: ids(units), x, y, queue }
}

fn length2(a: (i32, i32), b: (i32, i32)) -> i64 {
    let (dx, dy) = (i64::from(a.0 - b.0), i64::from(a.1 - b.1));
    dx * dx + dy * dy
}

fn position(world: &World, id: u32) -> (i32, i32) {
    let pos = unit(world, id).pos;
    (pos.x, pos.y)
}

fn clear_of_walls(world: &World, id: u32) -> bool {
    let unit = unit(world, id);
    let side = world.grid.side;
    let radius = i64::from(unit.radius);
    (0..side).all(|j| {
        (0..side).all(|i| {
            if world.terrain[(j * side + i) as usize] != snw_protocol::Terrain::Wall {
                return true;
            }
            let nx = unit.pos.x.clamp(i * CELL, (i + 1) * CELL);
            let ny = unit.pos.y.clamp(j * CELL, (j + 1) * CELL);
            length2((unit.pos.x, unit.pos.y), (nx, ny)) >= radius * radius
        })
    })
}

#[test]
fn a_step_never_exceeds_the_speed_and_starvation_slows_it() {
    let rules = rules();
    let mut scenario = duel();
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 20_000, 30_000));
    scenario.units.push(ScenarioUnit { rations: Some(0), ..place_unit(11, 1, UnitKind::Infantry, 20_000, 36_000) });
    let mut world = start(&scenario);
    let speed = i64::from(rules.units[UnitKind::Infantry].speed * rules.game.tick_ms / 1000);
    let slow = speed * i64::from(rules.supply.starved_speed_pct) / 100;
    decide(&mut world, vec![(1, vec![move_to(&[10], 40_000, 50_000, false), move_to(&[11], 44_000, 36_000, false)])]);
    let mut last = (position(&world, 10), position(&world, 11));
    assert_eq!(last.1, (20_000 + slow as i32, 36_000));
    for _ in 0..30 {
        tick(&mut world);
        let now = (position(&world, 10), position(&world, 11));
        assert!(length2(now.0, last.0) <= speed * speed);
        assert_eq!(length2(now.1, last.1), slow * slow);
        last = now;
    }
}

// 单位停在三面有建筑的小空地里，出口是一条两格宽、要拐弯的缝：车辆走不进这种缝，停在里面的要能挤出来。
fn wedged(kind: UnitKind, squeeze_range: u32) -> World {
    let mut scenario = duel();
    let mut rows = plain(SIDE);
    paint(&mut rows, block(20, 30, 30, 40), '#');
    paint(&mut rows, block(21, 33, 24, 36), '.');
    paint(&mut rows, block(23, 33, 29, 35), '.');
    paint(&mut rows, block(27, 33, 29, 40), '.');
    scenario.rows = rows;
    scenario.units.push(place_unit(10, 1, kind, 22_500, 34_500));
    let mut rules = rules();
    rules.movement.squeeze_range = squeeze_range;
    let mut world = start_with(rules, &scenario);
    decide(&mut world, vec![(1, vec![move_to(&[10], 40_000, 50_000, false)])]);
    run_until(&mut world, 400, |world| unit(world, 10).order.is_none());
    world
}

#[test]
fn a_wedged_unit_squeezes_out_through_a_bent_two_cell_gap() {
    for kind in [UnitKind::Raider, UnitKind::Truck, UnitKind::Siege, UnitKind::Heavy] {
        let near = |world: &World| length2(position(world, 10), (40_000, 50_000)) < 4_000 * 4_000;
        assert!(near(&wedged(kind, 8_000)), "{kind:?} 没有挤出来");
        assert!(!near(&wedged(kind, 0)), "旧规则里 {kind:?} 停在原地");
    }
}

fn walled() -> Scenario {
    let mut scenario = duel();
    let mut rows = plain(SIDE);
    paint(&mut rows, block(32, 0, 33, SIDE), '#');
    paint(&mut rows, block(32, 20, 33, 22), '.');
    paint(&mut rows, block(32, 44, 33, 47), '.');
    scenario.rows = rows;
    scenario
}

#[test]
fn routes_avoid_walls_and_gaps_too_narrow_for_the_radius() {
    let mut scenario = walled();
    scenario.units.push(place_unit(10, 1, UnitKind::Heavy, 26_000, 21_000));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![move_to(&[10], 38_000, 21_000, false)])]);
    let mut lowest = 0;
    while unit(&world, 10).order.is_some() {
        assert!(clear_of_walls(&world, 10), "tick {} 单位压到了岩壁", world.tick - 1);
        lowest = lowest.max(unit(&world, 10).pos.y);
        tick(&mut world);
        assert!(world.tick < 2_000, "移动应当结束");
    }
    assert!(lowest >= 44_000, "两格宽的缺口过不去，单位应当绕到三格宽的缺口，最低只到 y={lowest}");
    assert!(length2(position(&world, 10), (38_000, 21_000)) <= 500 * 500);
}

#[test]
fn units_stay_inside_the_map_and_outside_footprints() {
    let mut scenario = duel();
    scenario.structures.push(place_structure(5, 1, StructureKind::Factory, 30_000, 30_000));
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 22_000, 30_000));
    scenario.units.push(place_unit(11, 1, UnitKind::Infantry, 3_000, 30_000));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![move_to(&[10], 38_000, 30_000, false), move_to(&[11], 0, 30_000, false)])]);
    for _ in 0..200 {
        let walker = unit(&world, 10);
        let gap = (walker.pos.x - 30_000).abs().max((walker.pos.y - 30_000).abs());
        let corner = (walker.pos.x - 30_000).abs().min((walker.pos.y - 30_000).abs()) > 3_000;
        assert!(corner || gap >= 3_000 + walker.radius, "tick {} 单位压到了兵工厂的占地 {:?}", world.tick, walker.pos);
        assert!(unit(&world, 11).pos.x >= unit(&world, 11).radius);
        tick(&mut world);
    }
    assert!(length2(position(&world, 10), (38_000, 30_000)) <= 500 * 500);
}

#[test]
fn overlapping_units_split_the_overlap_and_holders_stand_firm() {
    let rules = rules();
    let radius = rules.units[UnitKind::Infantry].radius as i32;
    let mut scenario = duel();
    scenario.units.extend([
        place_unit(10, 1, UnitKind::Infantry, 20_000, 20_000),
        place_unit(11, 2, UnitKind::Infantry, 20_600, 20_000),
        place_unit(12, 1, UnitKind::Infantry, 20_000, 40_000),
        place_unit(13, 1, UnitKind::Infantry, 20_600, 40_000),
        place_unit(14, 1, UnitKind::Infantry, 30_000, 30_000),
        place_unit(15, 1, UnitKind::Infantry, 30_000, 30_000),
    ]);
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::Hold { ids: ids(&[12]), queue: false }])]);
    let overlap = 2 * radius - 600;
    assert_eq!(position(&world, 10), (20_000 - overlap / 2, 20_000));
    assert_eq!(position(&world, 11), (20_600 + overlap / 2 + overlap % 2, 20_000));
    assert_eq!(position(&world, 12), (20_000, 40_000));
    assert_eq!(position(&world, 13), (20_600 + overlap, 40_000));
    assert_eq!(position(&world, 14), (30_000, 30_000));
    assert_eq!(position(&world, 15), (30_000 + 2 * radius, 30_000));
}

#[test]
fn moves_finish_within_the_arrive_radius() {
    let rules = rules();
    let mut scenario = duel();
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 20_000, 20_000));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![move_to(&[10], 30_000, 27_000, false)])]);
    let reach = i64::from(rules.movement.arrive_radius);
    while unit(&world, 10).order.is_some() {
        assert!(length2(position(&world, 10), (30_000, 27_000)) > reach * reach);
        tick(&mut world);
    }
    assert!(length2(position(&world, 10), (30_000, 27_000)) <= reach * reach);
}

#[test]
fn moves_finish_after_staying_put_for_stuck_ms() {
    let rules = rules();
    let mut scenario = duel();
    let mut rows = plain(SIDE);
    paint(&mut rows, block(36, 16, 44, 24), '#');
    scenario.rows = rows;
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 24_000, 20_000));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![move_to(&[10], 40_000, 20_000, false)])]);
    let mut rest = unit(&world, 10).rest;
    let mut moved = world.tick - 1;
    while unit(&world, 10).order.is_some() {
        tick(&mut world);
        if unit(&world, 10).order.is_some() && unit(&world, 10).rest != rest {
            rest = unit(&world, 10).rest;
            moved = world.tick - 1;
        }
        assert!(world.tick < 1_000);
    }
    let clearance = (unit(&world, 10).radius + CELL / 2 - 1) / CELL;
    let nearest_y = 16 * CELL - clearance * CELL - CELL / 2;
    assert_eq!(position(&world, 10), (39_500, nearest_y), "走到离目标点最近的可通行格子，距离相同时取行号小的");
    assert_eq!(world.tick - 1, moved + ms_to_ticks(&rules, rules.movement.stuck_ms));
}

#[test]
fn queueing_appends_replacing_clears_and_conflicts_are_rejected() {
    let rules = rules();
    let mut scenario = duel();
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 20_000, 20_000));
    scenario.units.push(place_unit(11, 1, UnitKind::Infantry, 24_000, 20_000));
    let mut world = start(&scenario);
    let mut commands = vec![move_to(&[10], 30_000, 20_000, false)];
    for step in 0..rules.movement.max_queue {
        commands.push(move_to(&[10], 30_000, 21_000 + 1_000 * step as i64, true));
    }
    commands.push(move_to(&[10], 40_000, 40_000, true));
    commands.push(move_to(&[11], 30_000, 30_000, true));
    commands.push(move_to(&[11], 30_000, 31_000, false));
    commands.push(move_to(&[10, 11], 30_000, 30_000, false));
    let count = commands.len() as i64;
    decide(&mut world, vec![(1, commands)]);
    assert_eq!(
        reasons(&world, 1),
        vec![(count - 4, Reason::Limit), (count - 2, Reason::Duplicate), (count - 1, Reason::Duplicate)]
    );
    assert_eq!(unit(&world, 10).queue.len() as u32, rules.movement.max_queue);
    assert!(matches!(unit(&world, 11).order, Some(Order::Move { .. })), "空闲单位的排队指令立刻执行");
    to_decision(&mut world);
    decide(&mut world, vec![(1, vec![move_to(&[10], 20_000, 20_000, false)])]);
    assert!(unit(&world, 10).queue.is_empty(), "不排队的指令清空列表");
}

#[test]
fn a_group_command_with_one_bad_unit_is_rejected_whole() {
    let mut scenario = duel();
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 20_000, 20_000));
    scenario.units.push(place_unit(11, 2, UnitKind::Infantry, 24_000, 20_000));
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![(1, vec![move_to(&[10, 11], 30_000, 20_000, false), move_to(&[10, 999], 30_000, 20_000, false)])],
    );
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotOwner), (1, Reason::NoSuchEntity)]);
    assert!(unit(&world, 10).order.is_none());
}

#[test]
fn followers_settle_within_follow_range_and_quit_when_the_target_is_lost() {
    let rules = rules();
    let mut scenario = duel();
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 20_000, 20_000));
    scenario.units.push(place_unit(11, 1, UnitKind::Infantry, 22_000, 20_000));
    scenario.units.push(place_unit(12, 1, UnitKind::Infantry, 20_000, 30_000));
    scenario
        .units
        .push(ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(13, 2, UnitKind::Raider, 30_000, 30_000) });
    let mut world = start(&scenario);
    decide(
        &mut world,
        vec![
            (
                1,
                vec![
                    Command::Follow { ids: ids(&[10]), target: 11, queue: false },
                    move_to(&[11], 40_000, 24_000, false),
                    Command::Follow { ids: ids(&[12]), target: 13, queue: false },
                ],
            ),
            (2, vec![move_to(&[13], 60_000, 34_000, false)]),
        ],
    );
    run_until(&mut world, 600, |world| unit(world, 11).order.is_none() && unit(world, 10).step == (0, 0));
    let radius = i64::from(rules.units[UnitKind::Infantry].radius);
    let gap = isqrt(length2(position(&world, 10), position(&world, 11))) - 2 * radius;
    assert!(gap <= i64::from(rules.movement.follow_range), "跟随者停在边缘距离 {gap}");
    assert!(unit(&world, 10).order.is_some(), "跟随不会自己完成");
    run_until(&mut world, 600, |world| unit(world, 12).order.is_none());
    assert!(!world.sees_unit(1, unit(&world, 13)), "目标看不见以后跟随才完成");
}

#[test]
fn patrols_shuttle_between_their_start_and_target() {
    let mut scenario = duel();
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 20_000, 20_000));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::Patrol { ids: ids(&[10]), x: 30_000, y: 20_000, queue: false }])]);
    let mut visits = Vec::new();
    for _ in 0..800 {
        tick(&mut world);
        let x = unit(&world, 10).pos.x;
        let end = if x >= 29_500 {
            1
        } else if x <= 20_500 {
            0
        } else {
            continue;
        };
        if visits.last() != Some(&end) {
            visits.push(end);
        }
    }
    assert!(visits.len() >= 4, "巡逻在两端之间往返：{visits:?}");
    assert!(matches!(unit(&world, 10).order, Some(Order::Patrol { .. })));
}

#[test]
fn a_unit_either_fires_or_moves_in_a_tick() {
    let mut scenario = duel();
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 20_000, 30_000));
    scenario
        .units
        .push(ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(11, 2, UnitKind::Heavy, 36_000, 30_000) });
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::AttackMove { ids: ids(&[10]), x: 44_000, y: 30_000, queue: false }])]);
    let mut shots = 0;
    for _ in 0..300 {
        let (before, hp) = (position(&world, 10), unit(&world, 11).hp);
        tick(&mut world);
        if unit(&world, 11).hp < hp {
            shots += 1;
            assert_eq!(position(&world, 10), before, "tick {} 开火的单位不该移动", world.tick - 1);
        }
    }
    assert!(shots > 3);
}
