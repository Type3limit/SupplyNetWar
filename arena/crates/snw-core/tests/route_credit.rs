mod common;

use common::*;
use snw_core::{Scenario, World};
use snw_protocol::{Command, Rules, UnitKind};

const FAR: u32 = 10;
const NEAR: u32 = 11;
const LATE: u32 = 12;
const RIVAL: u32 = 20;

fn move_to(unit: u32, x: i64, y: i64) -> Command {
    Command::Move { ids: ids(&[unit]), x, y, queue: false }
}

fn detour() -> Scenario {
    let mut scenario = duel();
    let mut rows = plain(SIDE);
    paint(&mut rows, block(32, 0, 33, 58), '#');
    scenario.rows = rows;
    scenario.units = vec![
        place_unit(FAR, 1, UnitKind::Infantry, 12_500, 16_500),
        place_unit(NEAR, 1, UnitKind::Infantry, 12_500, 24_500),
        place_unit(LATE, 1, UnitKind::Infantry, 12_500, 30_500),
        place_unit(RIVAL, 2, UnitKind::Infantry, 50_500, 40_500),
    ];
    scenario
}

fn credit_rules(per_tick: u32, cap: u32) -> Rules {
    let mut rules = rules();
    rules.movement.route_credit_per_tick = per_tick;
    rules.movement.route_credit_cap = cap;
    rules
}

fn routed(world: &World, id: u32) -> bool {
    let nav = &unit(world, id).nav;
    !nav.pending && !nav.cells.is_empty()
}

fn first_orders(world: &mut World) {
    decide(
        world,
        vec![
            (1, vec![move_to(FAR, 54_500, 8_500), move_to(NEAR, 20_500, 20_500)]),
            (2, vec![move_to(RIVAL, 40_500, 40_500)]),
        ],
    );
}

fn late_order(world: &mut World) {
    to_decision(world);
    decide(world, vec![(1, vec![move_to(LATE, 20_500, 2_500)])]);
}

#[test]
fn routes_wait_for_credit_in_the_order_they_started_waiting() {
    let (per_tick, cap) = (1, 1);
    let mut world = start_with(credit_rules(per_tick, cap), &detour());
    assert_eq!(world.player(1).route_credit, cap as i32, "开局时额度是满的");
    first_orders(&mut world);
    assert!(routed(&world, FAR), "额度是正数时算第一组");
    let work = 1 - world.player(1).route_credit;
    assert!(work > 100, "绕过岩壁的 A* 出队格子多，实际 {work}");
    assert!(unit(&world, NEAR).nav.pending, "额度扣成负数后同一选手后面的组等待");
    assert!(routed(&world, RIVAL), "另一名选手不受影响");
    let near_start = unit(&world, NEAR).pos;
    late_order(&mut world);
    assert!(unit(&world, LATE).nav.pending);
    let mut credit = world.player(1).route_credit;
    let mut near_at = None;
    while !routed(&world, LATE) {
        let granted = (credit + per_tick as i32).min(cap as i32);
        let near_waiting = !routed(&world, NEAR);
        tick(&mut world);
        if near_waiting && granted > 0 {
            assert!(routed(&world, NEAR), "tick {} 额度回正，先算先开始等待的单位", world.tick - 1);
            assert!(unit(&world, LATE).nav.pending, "后开始等待的目标格编号更小，也排在后面");
            near_at = Some(world.tick - 1);
        } else if near_waiting {
            assert!(unit(&world, NEAR).nav.pending, "tick {} 额度不是正数，继续等待", world.tick - 1);
            assert_eq!(unit(&world, NEAR).pos, near_start, "等待时原地不动");
            assert!(unit(&world, NEAR).order.is_some(), "等待期间不算卡住");
        } else if granted <= 0 {
            assert!(unit(&world, LATE).nav.pending);
        }
        credit = world.player(1).route_credit;
        assert!(world.tick < 3_000);
    }
    let near_at = near_at.expect("先等待的单位先算到路线");
    let stuck = ms_to_ticks(&world.rules, world.rules.movement.stuck_ms);
    assert!(near_at - 1 > stuck, "等待超过卡住的时长，实际等了 {} 个 tick", near_at - 1);
}

#[test]
fn credit_accrues_per_tick_up_to_the_cap() {
    let (per_tick, cap) = (7, 30);
    let mut world = start_with(credit_rules(per_tick, cap), &detour());
    first_orders(&mut world);
    let mut credit = world.player(1).route_credit;
    assert!(credit < 0);
    while unit(&world, NEAR).nav.pending {
        tick(&mut world);
        let granted = (credit + per_tick as i32).min(cap as i32);
        if unit(&world, NEAR).nav.pending {
            assert_eq!(world.player(1).route_credit, granted);
        }
        credit = world.player(1).route_credit;
    }
    ticks(&mut world, 20);
    assert_eq!(world.player(1).route_credit, cap as i32, "攒到上限为止");
}

#[test]
fn zero_credit_per_tick_means_unlimited() {
    let mut world = start_with(credit_rules(0, 0), &detour());
    first_orders(&mut world);
    assert!(routed(&world, FAR) && routed(&world, NEAR) && routed(&world, RIVAL));
    late_order(&mut world);
    assert!(routed(&world, LATE));
    assert_eq!(world.player(1).route_credit, 0);
}
