use snw_geometry::fixed::{isqrt, scale_toward_zero};
use snw_geometry::grid::Point;
use snw_geometry::line::{segment_enters, segment_walkable};
use snw_geometry::passability::{Passability, Tread};
use snw_geometry::route::{goal_cell, start_cell};
use snw_geometry::slide::slide;
use snw_geometry::steer::next_waypoint;

use crate::world::{Unit, World};

const PUSH_ROUNDS: usize = 2;

struct Request {
    owner: u32,
    since: u32,
    class: usize,
    goal: usize,
    target: Point,
    start: u32,
    lead: Vec<Point>,
    unit: usize,
}

impl Request {
    fn group(&self) -> (u32, u32, usize, usize, Point) {
        (self.owner, self.since, self.class, self.goal, self.target)
    }
}

pub(crate) struct Planning {
    pub stranded: Vec<usize>,
    pub waiting: Vec<usize>,
}

fn clamp_to_map(world: &World, point: Point) -> Point {
    let last = world.grid.extent() - 1;
    Point::new(point.x.clamp(0, last), point.y.clamp(0, last))
}

pub(crate) fn pick(pass: &Passability, unit: &mut Unit) {
    if let Some(corner) = unit.nav.lead.first() {
        unit.nav.waypoint = *corner;
        unit.nav.final_leg = false;
        return;
    }
    let target = unit.nav.target;
    if segment_walkable(pass, unit.class, unit.pos, target) {
        unit.nav.waypoint = target;
        unit.nav.final_leg = true;
        return;
    }
    unit.nav.final_leg = false;
    if unit.nav.cells.is_empty() {
        unit.nav.waypoint = unit.pos;
        return;
    }
    let index = next_waypoint(pass, unit.class, unit.pos, &unit.nav.cells, unit.nav.from);
    unit.nav.cursor = index;
    unit.nav.waypoint = pass.grid().center(unit.nav.cells[index] as usize);
}

pub(crate) fn route_blocked(pass: &Passability, unit: &Unit) -> bool {
    unit.nav.cells[unit.nav.from.min(unit.nav.cells.len())..]
        .iter()
        .any(|cell| pass.was_newly_blocked(unit.class, *cell as usize))
}

fn grant_route_credit(world: &mut World) {
    let movement = &world.rules.movement;
    let (per_tick, cap) = (movement.route_credit_per_tick as i32, movement.route_credit_cap as i32);
    for player in &mut world.players {
        player.route_credit = player.route_credit.saturating_add(per_tick).min(cap);
    }
}

// Why: 每名选手每个 tick 新算路线的工作量受额度限制，按排队的先后算；额度不是正数时其余单位原地等到下一个 tick。
pub(crate) fn plan_routes(world: &mut World, wanted: &[usize]) -> Planning {
    let limited = world.rules.movement.route_credit_per_tick > 0;
    if limited {
        grant_route_credit(world);
    }
    let tick = world.tick;
    let mut requests = Vec::with_capacity(wanted.len());
    for index in wanted {
        let since = *world.units[*index].nav.since.get_or_insert(tick);
        let unit = &world.units[*index];
        let target = unit.nav.target;
        let Some(goal) = goal_cell(&world.pass, unit.class, clamp_to_map(world, target)) else {
            continue;
        };
        // Why: 空中单位总能直飞，不用搜路，也不占寻路额度。
        if world.pass.tread(unit.class) == Tread::Fly {
            let start = start_cell(&world.pass, unit.class, unit.pos);
            let unit = &mut world.units[*index];
            unit.nav.pending = false;
            unit.nav.cells = start.into_iter().chain([goal]).map(|cell| cell as u32).collect();
            pick(&world.pass, unit);
            continue;
        }
        let range = world.rules.movement.squeeze_range as i32;
        let Some((lead, start)) = world.router.approach(&world.pass, unit.class, unit.pos, goal, range) else {
            continue;
        };
        requests.push(Request {
            owner: unit.owner,
            since,
            class: unit.class,
            goal,
            target,
            start: start as u32,
            lead,
            unit: *index,
        });
    }
    requests.sort_by_key(|request| (request.group(), request.unit));
    let mut stranded = Vec::new();
    let mut waiting = Vec::new();
    for group in requests.chunk_by(|a, b| a.group() == b.group()) {
        let lead = &group[0];
        if limited && world.player(lead.owner).route_credit <= 0 {
            waiting.extend(group.iter().map(|request| request.unit));
            continue;
        }
        let starts: Vec<u32> = group.iter().map(|request| request.start).collect();
        let planned = world.router.route_group(&world.pass, lead.class, &starts, lead.goal, lead.target);
        if limited {
            let player = world.player_mut(lead.owner);
            player.route_credit = player.route_credit.saturating_sub(i32::try_from(planned.work).unwrap_or(i32::MAX));
        }
        for (request, route) in group.iter().zip(planned.routes) {
            if !route.reached_goal && route.cells.len() == 1 {
                stranded.push(request.unit);
            }
            let unit = &mut world.units[request.unit];
            unit.nav.pending = false;
            unit.nav.lead.clone_from(&request.lead);
            unit.nav.cells = route.cells;
            unit.nav.from = 0;
            unit.nav.cursor = 0;
            pick(&world.pass, unit);
        }
    }
    stranded.sort_unstable();
    waiting.sort_unstable();
    Planning { stranded, waiting }
}

// 同行单位可能把圆心挤过转向点，重新选点时先同步已走过的路段。
fn update_waypoint(pass: &Passability, unit: &mut Unit, radius: u32) {
    if !unit.nav.lead.is_empty() {
        if unit.pos == unit.nav.waypoint {
            unit.nav.lead.remove(0);
            pick(pass, unit);
        }
        return;
    }
    let nav = &unit.nav;
    if unit.pos == nav.waypoint {
        if !nav.final_leg {
            unit.nav.from = nav.cursor;
            pick(pass, unit);
        }
        return;
    }
    let blocked = !segment_walkable(pass, unit.class, unit.pos, nav.waypoint);
    let near = !nav.final_leg && unit.pos.d2(nav.waypoint) <= i64::from(radius).saturating_pow(2);
    let (i, j) = unit.pos.cell();
    let wading = radius > 0 && !nav.final_leg && pass.is_river(i, j);
    if !blocked && !near && !wading {
        return;
    }
    if radius > 0 {
        let end = (nav.from + snw_geometry::steer::LOOKAHEAD).min(nav.cells.len() - 1);
        let nearest = (nav.from..=end)
            .min_by_key(|i| unit.pos.d2(pass.grid().center(nav.cells[*i] as usize)))
            .unwrap_or(nav.from);
        let point = pass.grid().center(nav.cells[nearest] as usize);
        if nearest > nav.from && !segment_enters(unit.pos, point, |i, j| pass.blocks(unit.class, i, j)) {
            unit.nav.from = nearest;
        }
    }
    pick(pass, unit);
}

pub(crate) fn advance(world: &mut World, index: usize, direct: Option<Point>) {
    let step = i64::from(world.step_length(&world.units[index]));
    let pass = &world.pass;
    let unit = &mut world.units[index];
    let start = unit.pos;
    let waypoint = match direct {
        Some(point) => point,
        None => {
            if !unit.nav.has_route() {
                unit.step = (0, 0);
                return;
            }
            update_waypoint(pass, unit, world.rules.movement.waypoint_radius);
            unit.nav.waypoint
        }
    };
    let (dx, dy) = (i64::from(waypoint.x - start.x), i64::from(waypoint.y - start.y));
    let moved = if dx * dx + dy * dy <= step * step {
        waypoint
    } else {
        let (mx, my) = scale_toward_zero(dx, dy, step);
        start.offset(mx, my)
    };
    let settled = slide(pass, unit.class, moved, world.rules.movement.walls_before_corners).unwrap_or(start);
    unit.pos = settled;
    unit.step = (settled.x - start.x, settled.y - start.y);
}

fn overlapping_pairs(world: &mut World) -> Vec<(usize, usize)> {
    world.refresh_unit_index();
    let mut pairs = Vec::new();
    let mut close = Vec::new();
    let aloft: Vec<bool> = world.units.iter().map(|unit| world.flies(unit.kind)).collect();
    for (index, unit) in world.units.iter().enumerate() {
        close.clear();
        world.each_unit_near(unit.pos, unit.radius + world.largest_radius, |other| {
            let reach = i64::from(unit.radius + other.extent);
            let level = aloft[index] == aloft[other.index as usize];
            if other.index as usize > index && level && unit.pos.d2(other.pos) < reach * reach {
                close.push(other.index as usize);
            }
        });
        close.sort_unstable();
        pairs.extend(close.iter().map(|other| (index, *other)));
    }
    pairs
}

fn shift(world: &mut World, index: usize, (mx, my): (i32, i32)) {
    if (mx, my) == (0, 0) {
        return;
    }
    let walls_first = world.rules.movement.walls_before_corners;
    let unit = &mut world.units[index];
    let before = unit.pos;
    unit.pos = slide(&world.pass, unit.class, before.offset(mx, my), walls_first).unwrap_or(before);
}

fn push_pair(world: &mut World, a: usize, b: usize) {
    let (first, second) = (&world.units[a], &world.units[b]);
    let (dx, dy) = (i64::from(second.pos.x - first.pos.x), i64::from(second.pos.y - first.pos.y));
    let length = isqrt(dx * dx + dy * dy);
    let overlap = i64::from(first.radius + second.radius) - length;
    if overlap <= 0 {
        return;
    }
    let merge = world.rules.movement.queue_wait_ms > 0
        && first.team == second.team
        && first.nav.has_route()
        && second.nav.has_route()
        && !first.nav.final_leg
        && !second.nav.final_leg
        && first.nav.waypoint == second.nav.waypoint
        && first.stall_ms.min(second.stall_ms) >= world.rules.movement.stuck_ms / 2;
    let (anchor_a, anchor_b) = (first.is_anchor() || merge, second.is_anchor());
    let still = (0, 0);
    let (move_a, move_b) = if length == 0 {
        let distance = overlap as i32;
        match (anchor_a, anchor_b) {
            (_, false) => (still, (distance, 0)),
            (false, true) => ((-distance, 0), still),
            (true, true) => return,
        }
    } else {
        match (anchor_a, anchor_b) {
            (true, true) => return,
            (true, false) => (still, scale_toward_zero(dx, dy, overlap)),
            (false, true) => (scale_toward_zero(-dx, -dy, overlap), still),
            (false, false) => {
                (scale_toward_zero(-dx, -dy, overlap / 2), scale_toward_zero(dx, dy, overlap / 2 + overlap % 2))
            }
        }
    };
    shift(world, a, move_a);
    shift(world, b, move_b);
}

pub(crate) fn separate(world: &mut World) -> Vec<bool> {
    let mut queued = vec![false; world.units.len()];
    for _ in 0..PUSH_ROUNDS {
        for (a, b) in overlapping_pairs(world) {
            let (first, second) = (&world.units[a], &world.units[b]);
            let (ax, ay) = first.step;
            let (bx, by) = second.step;
            if first.team == second.team && i64::from(ax) * i64::from(bx) + i64::from(ay) * i64::from(by) > 0 {
                queued[a] = true;
                queued[b] = true;
            }
            push_pair(world, a, b);
        }
    }
    queued
}
