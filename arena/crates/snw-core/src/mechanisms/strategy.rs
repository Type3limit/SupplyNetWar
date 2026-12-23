use snw_geometry::grid::Point;
use snw_protocol::rules::StrategyRules;
use snw_protocol::{FieldView, Point as Coord};

use crate::world::{Player, World};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Pulse {
    pub at: Point,
    pub start: u32,
    pub decoy: bool,
}

fn active(player: &Player, now: u32, rules: StrategyRules) -> Option<Pulse> {
    player.pulse.filter(|p| !player.eliminated && now.saturating_sub(p.start) < rules.signal_ms)
}

pub(crate) fn cooldown(player: &Player, now: u32, rules: StrategyRules) -> u32 {
    player.pulse.map_or(0, |p| rules.signal_cooldown_ms.saturating_sub(now.saturating_sub(p.start)))
}

pub fn radar(world: &mut World, player: u32, at: Point, decoy: bool, cost: u32) {
    let start = world.time_ms();
    let owner = world.player_mut(player);
    owner.energy -= cost;
    owner.pulse = Some(Pulse { at, start, decoy });
}

fn contacts(world: &World, team: u32, scan: Point, rules: StrategyRules) -> Vec<Coord> {
    let cell = rules.contact_cell as i32;
    let bucket = |v: i32| (v / cell * cell + cell / 2).min(world.grid.extent());
    let echoes = world.units.iter().filter(|u| u.team != team).map(|u| u.pos);
    let decoys = world
        .players
        .iter()
        .filter(|p| p.team != team)
        .filter_map(|p| active(p, world.time_ms(), rules))
        .filter(|p| p.decoy)
        .filter(|p| {
            !world
                .units
                .iter()
                .any(|u| u.team == team && !world.is_starved(u) && u.pos.d2(p.at) <= i64::from(cell).pow(2))
        })
        .map(|p| p.at);
    let mut hits: Vec<_> = echoes
        .chain(decoys)
        .filter(|p| p.d2(scan) <= i64::from(rules.scan_range).pow(2))
        .map(|p| Coord::new(bucket(p.x), bucket(p.y)))
        .collect();
    hits.sort_unstable();
    hits.dedup();
    hits
}

pub(crate) fn fair_hub(world: &World) -> Option<Point> {
    use snw_geometry::route::{UNREACHABLE, goal_cell, path_costs};
    use snw_protocol::{StructureKind, UnitKind};
    let r = world.rules.tactics?;
    if !world.rules.features.strategy || world.max_time_ms <= r.final_ms || world.hubs.is_empty() {
        return None;
    }
    let mut pass = crate::setup::empty_passability(&world.rules, world.grid, &world.terrain);
    for s in world.structures.iter().filter(|s| s.kind.is_landmark()) {
        if s.kind == StructureKind::Bridge {
            pass.set_deck(world.deck(s.footprint())?, true);
        } else {
            pass.set_footprint(s.footprint(), true);
        }
    }
    let class = pass.class_of(crate::world::mover(&world.rules.units[UnitKind::Infantry]));
    let mut costs = vec![vec![UNREACHABLE; world.hubs.len()]; world.teams.len()];
    for core in world.structures.iter().filter(|s| s.kind == StructureKind::Core) {
        let start = goal_cell(&pass, class, core.pos)?;
        let distances = path_costs(&pass, class, start);
        for (cost, hub) in costs[core.team as usize - 1].iter_mut().zip(&world.hubs) {
            let (x, y) = hub.cell();
            *cost = (*cost).min(distances[world.grid.index(x, y)]);
        }
    }
    world
        .hubs
        .iter()
        .enumerate()
        .filter_map(|(i, p)| {
            let max = costs.iter().map(|v| v[i]).max()?;
            let min = costs.iter().map(|v| v[i]).min()?;
            (max != UNREACHABLE).then_some((max - min, max, p.y, p.x, *p))
        })
        .min_by_key(|v| (v.0, v.1, v.2, v.3))
        .map(|v| v.4)
}

pub struct Zone {
    pub decisive: bool,
    pub reward_pct: u32,
    pub at: Point,
    pub starts_in_ms: u32,
    pub remaining_ms: u32,
    pub controller: Option<u32>,
}

pub fn objective(world: &World) -> Option<Zone> {
    zone(world, world.rules.field_rules()?)
}

fn zone(world: &World, rules: StrategyRules) -> Option<Zone> {
    if world.hubs.is_empty() || rules.period_ms == 0 {
        return None;
    }
    let now = world.time_ms();
    let tactics = world.rules.tactics;
    let fast = tactics.map_or(u32::MAX, |t| t.accelerate_ms);
    let end = tactics.filter(|_| world.final_hub.is_some()).map_or(u32::MAX, |t| t.final_ms);
    let (origin, period, offset) = if now >= fast {
        (fast, (rules.period_ms / 2).max(1), fast.saturating_sub(1) / rules.period_ms)
    } else {
        (0, rules.period_ms, 0)
    };
    let round = (now - origin) / period;
    let last = origin + round * period;
    let running = last > 0 && now - last < rules.window_ms;
    let next = if running { last } else { last.saturating_add(period) };
    let start = if now >= end {
        end
    } else if now < fast {
        next.min(fast).min(end)
    } else {
        next.min(end)
    };
    let wait = start.saturating_sub(now);
    if wait > rules.notice_ms || start >= world.max_time_ms {
        return None;
    }
    let decisive = start == end;
    let live = wait == 0;
    let until = if decisive {
        world.max_time_ms
    } else {
        start.saturating_add(rules.window_ms).min(end).min(world.max_time_ms)
    };
    let remaining_ms = if live { until.saturating_sub(now) } else { 0 };
    let reward_pct = tactics.filter(|t| start >= t.bonus_ms).map_or(100, |t| t.bonus_pct);
    let at = if decisive {
        world.final_hub?
    } else {
        let index = if start == fast {
            fast.saturating_sub(1) / rules.period_ms
        } else {
            (offset + (start - origin) / period).saturating_sub(u32::from(origin == 0))
        };
        let middle = world.grid.extent() / 2;
        let mut hubs = world.hubs.clone();
        hubs.sort_unstable_by_key(|p| (p.d2(Point::new(middle, middle)), p.y, p.x));
        hubs[index as usize % hubs.len()]
    };
    let mut controller = None;
    if live {
        for u in &world.units {
            if world.is_starved(u)
                || world.flies(u.kind)
                || world.rules.units[u.kind].weapon().is_none()
                || u.pos.d2(at) > i64::from(rules.radius).pow(2)
            {
                continue;
            }
            if controller.is_some_and(|side| side != u.team) {
                controller = None;
                break;
            }
            controller = Some(u.team);
        }
    }
    Some(Zone { at, starts_in_ms: wait, remaining_ms, controller, decisive, reward_pct })
}

pub fn score(world: &mut World) {
    let Some(rules) = world.rules.field_rules() else { return };
    if let Some(z) = zone(world, rules)
        && let Some(team) = z.controller
    {
        world.teams[team as usize - 1].credit(rules.vp_per_second, z.reward_pct);
    }
}

pub fn view(world: &World, id: u32) -> Option<FieldView> {
    let rules = world.rules.field_rules()?;
    let player = world.player(id);
    let now = world.time_ms();
    let pulse = active(player, now, rules);
    let scan = pulse.filter(|p| !p.decoy).map(|p| p.at);
    let decoy = pulse.filter(|p| p.decoy).map(|p| p.at);
    let zone = zone(world, rules);
    let coord = |p: Point| Coord::new(p.x, p.y);
    Some(FieldView {
        decisive: zone.as_ref().is_some_and(|z| z.decisive),
        reward_pct: zone.as_ref().filter(|_| world.rules.tactics.is_some()).map(|z| z.reward_pct),
        zone: zone.as_ref().map(|z| coord(z.at)),
        controller: zone.as_ref().and_then(|z| z.controller),
        starts_in_ms: zone.as_ref().map_or(0, |z| z.starts_in_ms),
        remaining_ms: zone.as_ref().map_or(0, |z| z.remaining_ms),
        contacts: scan.map_or_else(Vec::new, |at| contacts(world, player.team, at, rules)),
        scan: scan.map(coord),
        decoy: decoy.map(coord),
        signal_cd_ms: cooldown(player, now, rules),
        repair_cd_ms: player.repair_ready_ms.saturating_sub(now),
    })
}

pub fn repair(world: &mut World, owner: u32, at: u32, target: u32, cost: u32) {
    let Some(rules) = world.rules.field_rules() else { return };
    let ready = world.time_ms().saturating_add(rules.repair_cooldown_ms);
    let player = world.player_mut(owner);
    player.energy -= cost;
    player.repair_ready_ms = ready;
    if let Some(idx) = world.unit_index(at) {
        world.units[idx].cargo -= rules.repair_stock;
    } else if let Some(idx) = world.structure_index(at) {
        world.structures[idx].charge -= rules.repair_stock;
    }
    if let Some(idx) = world.unit_index(target) {
        let unit = &mut world.units[idx];
        unit.hp = unit.hp.saturating_add(rules.repair_hp).min(world.rules.units[unit.kind].hp);
    } else if let Some(idx) = world.structure_index(target) {
        let s = &world.structures[idx];
        let cap = world.max_hp(s);
        world.structures[idx].hp = s.hp.saturating_add(rules.repair_hp).min(cap);
    }
}
