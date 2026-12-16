use snw_geometry::grid::Point;
use snw_protocol::rules::StrategyRules;
use snw_protocol::{FieldView, Point as Coord, StructureKind};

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

struct Zone {
    at: Point,
    starts_in_ms: u32,
    remaining_ms: u32,
    controller: Option<u32>,
}

fn zone(world: &World, rules: StrategyRules) -> Option<Zone> {
    if world.hubs.is_empty() || rules.period_ms == 0 {
        return None;
    }
    let now = world.time_ms();
    let phase = now % rules.period_ms;
    let round = now / rules.period_ms;
    let live = round > 0 && phase < rules.window_ms;
    let wait = if live { 0 } else { rules.period_ms - phase };
    if wait > rules.notice_ms || now.saturating_add(wait) >= world.max_time_ms {
        return None;
    }
    let index = if live { round - 1 } else { round };
    let middle = world.grid.extent() / 2;
    let mut hubs = world.hubs.clone();
    hubs.sort_unstable_by_key(|p| (p.d2(Point::new(middle, middle)), p.y, p.x));
    let at = hubs[index as usize % hubs.len()];
    let mut controller = None;
    if live {
        for u in &world.units {
            if world.is_starved(u)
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
    Some(Zone { at, starts_in_ms: wait, remaining_ms: if live { rules.window_ms - phase } else { 0 }, controller })
}

pub fn score(world: &mut World) {
    let Some(rules) = world.rules.field_rules() else { return };
    if let Some(team) = zone(world, rules).and_then(|z| z.controller) {
        let points = &mut world.teams[team as usize - 1].vp;
        *points = points.saturating_add(rules.vp_per_second);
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

pub fn resupply(world: &mut World) {
    let Some(rules) = world.rules.field_rules() else { return };
    let reach = i64::from(rules.reserve_range).pow(2);
    for depot in 0..world.structures.len() {
        let s = &world.structures[depot];
        if s.kind != StructureKind::Depot || !World::is_working(s) || s.charge == 0 || world.player(s.owner).brownout {
            continue;
        }
        let (pos, team) = (s.pos, s.team);
        for idx in 0..world.units.len() {
            let u = &world.units[idx];
            if u.team != team || world.scratch.in_supply[idx] || u.pos.d2(pos) > reach {
                continue;
            }
            let Some(max) = world.max_rations(u.kind, u.owner) else { continue };
            // 车和储能站共用每秒补给上限，多个储能站不能叠加补给。
            let give = world
                .rules
                .supply
                .truck_give
                .saturating_sub(world.scratch.received[idx])
                .min(max.saturating_sub(u.rations))
                .min(world.structures[depot].charge);
            world.units[idx].rations += give;
            world.scratch.received[idx] += give;
            world.structures[depot].charge -= give;
            if world.structures[depot].charge == 0 {
                break;
            }
        }
    }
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
        let cap = world.structure_max_hp(s.kind, owner);
        world.structures[idx].hp = s.hp.saturating_add(rules.repair_hp).min(cap);
    }
}
