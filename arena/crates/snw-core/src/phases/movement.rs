use snw_geometry::body::edge_within;
use snw_geometry::grid::Point;
use snw_geometry::line::segment_walkable;

use crate::mechanisms::capture;
use crate::navigation::{Planning, advance, plan_routes, route_blocked, separate};
use crate::phases::combat::{Target, sight_needed, target_of};
use crate::world::{Order, Unit, World};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Intent {
    Stay,
    Route(Point),
    Chase { point: Point, direct: bool, engaged: bool },
}

pub fn run(world: &mut World) {
    let invalidated = world.pass.any_newly_blocked();
    let mut intents = Vec::with_capacity(world.units.len());
    let mut wanted = Vec::new();
    for index in 0..world.units.len() {
        settle(world, index);
        let intent = intent_of(world, index);
        if prepare(world, index, intent, invalidated) {
            wanted.push(index);
        }
        intents.push(intent);
    }
    let planning = plan_routes(world, &wanted);
    for (index, intent) in intents.iter().enumerate() {
        match *intent {
            Intent::Stay => world.units[index].step = (0, 0),
            Intent::Route(_) => advance(world, index, None),
            Intent::Chase { point, direct, .. } => advance(world, index, direct.then_some(point)),
        }
    }
    let queued = separate(world);
    finish(world, &intents, &planning, &queued);
    crate::mechanisms::garrison::enter(world);
    world.pass.clear_newly_blocked();
}

fn settle(world: &mut World, index: usize) {
    loop {
        let unit = &world.units[index];
        let done = match unit.order {
            Some(Order::Attack { target }) => {
                !target_of(world, target).is_some_and(|target| target.hostile_to(unit.team))
            }
            Some(Order::Follow { target }) => {
                !world.unit(target).is_some_and(|target| target.team == unit.team || world.sees_unit(unit.team, target))
            }
            Some(Order::Clear { target }) => {
                world.is_starved(unit)
                    || !world.structure(target).is_some_and(|s| {
                        crate::mechanisms::engineering::clearable(world, unit.team, s)
                            && world.sees_structure(unit.team, s)
                    })
            }
            Some(Order::Garrison { target }) => !crate::mechanisms::garrison::can_enter(world, unit, target),
            Some(Order::Capture { target }) => {
                unit.channel.is_none()
                    && !world.structure(target).is_some_and(|target| capture::capturable(target, unit.team))
            }
            _ => false,
        };
        if !done {
            return;
        }
        world.units[index].finish_order();
    }
}

fn chase(world: &World, unit: &Unit, target: Target, engaged: bool) -> Intent {
    let point = target.body.center;
    let direct = !target.structure && segment_walkable(&world.pass, unit.class, unit.pos, point);
    Intent::Chase { point, direct, engaged }
}

fn intent_of(world: &mut World, index: usize) -> Intent {
    let unit = &world.units[index];
    if unit.fired_at.is_some() || unit.channel.is_some() {
        return Intent::Stay;
    }
    let weapon = world.rules.units[unit.kind].weapon();
    let range = weapon.map_or(0, |weapon| weapon.range);
    let high = world.is_unit_high(unit);
    let lines = weapon.and_then(|weapon| sight_needed(world, weapon, world.flies(unit.kind)));
    // 站在这里就打得到：射程够，中间也没有岩壁。
    let placed = |target: &Target| {
        let line = target.air || lines.is_none_or(|lines| lines.clear(unit.pos.cell(), target.body.center.cell()));
        line && edge_within(unit.body(), target.body, range + world.range_bonus(high, target.high))
    };
    match unit.order {
        None | Some(Order::Hold | Order::Sheltered { .. }) => Intent::Stay,
        Some(Order::Clear { target }) => match target_of(world, target) {
            Some(target)
                if !edge_within(unit.body(), target.body, world.rules.engineering.map_or(0, |e| e.clear_range)) =>
            {
                chase(world, unit, target, false)
            }
            _ => Intent::Stay,
        },
        Some(Order::Garrison { target }) => match target_of(world, target) {
            Some(target) if !edge_within(unit.body(), target.body, world.rules.movement.arrive_radius) => {
                chase(world, unit, target, false)
            }
            _ => Intent::Stay,
        },
        Some(Order::Move { to }) => Intent::Route(to),
        Some(Order::AttackMove { to } | Order::Patrol { to, .. }) => {
            let Some(id) = unit.engaged else {
                return Intent::Route(to);
            };
            let Some(target) = target_of(world, id) else {
                world.units[index].engaged = None;
                return Intent::Route(to);
            };
            if placed(&target) { Intent::Stay } else { chase(world, unit, target, true) }
        }
        Some(Order::Attack { target }) => match target_of(world, target) {
            Some(target) if !placed(&target) => chase(world, unit, target, false),
            _ => Intent::Stay,
        },
        Some(Order::Follow { target }) => match target_of(world, target) {
            Some(target) if !edge_within(unit.body(), target.body, world.rules.movement.follow_range) => {
                chase(world, unit, target, false)
            }
            _ => Intent::Stay,
        },
        Some(Order::Capture { target }) => match target_of(world, target) {
            Some(target) if !edge_within(unit.body(), target.body, world.rules.capture.range) => {
                chase(world, unit, target, false)
            }
            _ => Intent::Stay,
        },
    }
}

fn prepare(world: &mut World, index: usize, intent: Intent, invalidated: bool) -> bool {
    let pass = &world.pass;
    let unit = &mut world.units[index];
    let blocked = invalidated && unit.nav.has_route() && route_blocked(pass, unit);
    match intent {
        Intent::Stay => false,
        Intent::Route(to) => {
            if blocked || unit.nav.target != to || (!unit.nav.pending && !unit.nav.has_route()) {
                unit.nav.request(to);
            }
            unit.nav.pending
        }
        Intent::Chase { direct: true, .. } => false,
        Intent::Chase { point, .. } => {
            let moved = unit.nav.target.cell() != point.cell();
            let stale = unit.nav.pending || !unit.nav.has_route() || moved || blocked;
            if stale {
                unit.nav.request(point);
            }
            stale
        }
    }
}

fn conclude(unit: &mut Unit) {
    if let Some(Order::Patrol { to, from }) = unit.order {
        let back = from.unwrap_or(unit.pos);
        unit.order = Some(Order::Patrol { to: back, from: Some(to) });
        unit.begin_order();
        return;
    }
    unit.finish_order();
}

fn abandon(unit: &mut Unit) {
    unit.abandoned.extend(unit.engaged.take());
    unit.rest = unit.pos;
    unit.stall_ms = 0;
}

// Why: 追击自己选中的目标时也按卡住计时，否则单位走到离走不到的目标最近的格子后会一直停在那里（规则 7.6 的放弃）。
fn finish(world: &mut World, intents: &[Intent], planning: &Planning, queued: &[bool]) {
    let tick_ms = world.rules.game.tick_ms;
    let stuck_ms = world.rules.movement.stuck_ms;
    let arrive = i64::from(world.rules.movement.arrive_radius);
    for (index, unit) in world.units.iter_mut().enumerate() {
        let chasing = matches!(intents[index], Intent::Chase { engaged: true, .. });
        if planning.stranded.binary_search(&index).is_ok() {
            if chasing {
                abandon(unit)
            } else {
                conclude(unit)
            }
            continue;
        }
        let Some(to) = unit.order.and_then(Order::destination) else {
            continue;
        };
        if unit.pos.d2(to) <= arrive * arrive {
            conclude(unit);
            continue;
        }
        let fighting = unit.engaged.is_some() && !chasing;
        let waiting = planning.waiting.binary_search(&index).is_ok();
        if fighting || waiting || unit.pos.d2(unit.rest) > arrive * arrive {
            unit.rest = unit.pos;
            unit.stall_ms = 0;
            continue;
        }
        unit.stall_ms = unit.stall_ms.saturating_add(tick_ms);
        if unit.stall_ms < stuck_ms {
            continue;
        }
        if !chasing
            && queued[index]
            && !unit.nav.final_leg
            && unit.stall_ms < stuck_ms.saturating_add(world.rules.movement.queue_wait_ms)
        {
            continue;
        }
        if chasing { abandon(unit) } else { conclude(unit) }
    }
}
