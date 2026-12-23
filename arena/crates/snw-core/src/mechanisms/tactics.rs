use crate::world::{Order, Structure, Team, Unit, World};
use snw_geometry::grid::Point;
use snw_protocol::rules::TacticsRules;
use snw_protocol::{OccupationView, Point as Coord, Power, StructureKind, UnitKind, Upgrade, WreckView};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Wreck {
    pub id: u32,
    pub pos: Point,
    pub energy: u32,
    pub rations: u32,
    pub worker: u32,
    pub remaining_ms: u32,
    pub recovered_ms: u32,
}

impl Team {
    pub(crate) fn credit(&mut self, base: u32, pct: u32) {
        let total = u64::from(self.vp_fraction) + u64::from(base) * u64::from(pct);
        self.vp = self.vp.saturating_add((total / 100).min(u64::from(u32::MAX)) as u32);
        self.vp_fraction = (total % 100) as u32;
    }
}

impl World {
    pub(crate) fn bonus_hp(&self, s: &Structure) -> u32 {
        if s.upgrade == Some(Upgrade::Reinforced) { self.rules.tactics.map_or(0, |t| t.relay_hp) } else { 0 }
    }
    pub fn max_hp(&self, s: &Structure) -> u32 {
        self.structure_max_hp(s.kind, s.owner).saturating_add(self.bonus_hp(s))
    }
    pub(crate) fn build_range(&self, s: &Structure) -> u32 {
        self.rules.network.build_range
            + if s.upgrade == Some(Upgrade::Reach) { self.rules.tactics.map_or(0, |t| t.relay_bonus) } else { 0 }
    }
    pub(crate) fn max_build_range(&self) -> u32 {
        self.rules.network.build_range + self.rules.tactics.map_or(0, |t| t.relay_bonus)
    }
    pub fn occupations(&self, team: Option<u32>) -> Vec<OccupationView> {
        if self.rules.tactics.is_none() {
            return vec![];
        }
        self.hubs
            .iter()
            .enumerate()
            .filter_map(|(i, p)| {
                let u = self
                    .units
                    .iter()
                    .filter(|u| u.occupying == Some(i) && team.is_none_or(|id| self.sees_unit(id, u)))
                    .max_by_key(|u| u.held_ms)?;
                Some(OccupationView { at: Coord::new(p.x, p.y), team: u.team, held_ms: u.held_ms })
            })
            .collect()
    }
    pub fn visible_wrecks(&self, team: Option<u32>) -> Vec<WreckView> {
        self.wrecks
            .iter()
            .filter_map(|w| {
                let (x, y) = w.pos.cell();
                if let Some(id) = team
                    && (!self.grid.contains(x, y) || !self.team_visible(id).get(self.grid.index(x, y)))
                {
                    return None;
                }
                let progress = team.is_none_or(|id| self.unit(w.worker).is_some_and(|u| self.sees_unit(id, u)));
                Some(WreckView {
                    id: w.id,
                    at: Coord::new(w.pos.x, w.pos.y),
                    energy: w.energy,
                    rations: w.rations,
                    remaining_ms: w.remaining_ms,
                    recovered_ms: if progress { w.recovered_ms } else { 0 },
                })
            })
            .collect()
    }
}

pub fn salvage(world: &mut World) {
    let Some(r) = world.rules.tactics else { return };
    let mut drop = |id, pos, energy: u32, cargo: u32| {
        let energy = energy.saturating_mul(r.recover_pct) / 100;
        let rations = cargo.saturating_mul(r.recover_pct) / 100;
        if energy + rations > 0 {
            world.wrecks.push(Wreck { id, pos, energy, rations, remaining_ms: r.wreck_ms, worker: 0, recovered_ms: 0 });
        }
    };
    for u in world.units.iter().filter(|u| u.hp == 0) {
        if u.kind == UnitKind::Truck {
            drop(u.id, u.pos, 0, u.cargo);
        } else {
            drop(u.id, u.pos, world.rules.units[u.kind].cost, 0);
        }
    }
    for s in world.structures.iter().filter(|s| s.hp == 0 && s.built && s.kind == StructureKind::Extractor) {
        drop(s.id, s.pos, world.rules.structures[s.kind].cost.unwrap_or(0), 0);
    }
    let excess = world.wrecks.len().saturating_sub(128);
    world.wrecks.drain(..excess);
}

fn eligible(world: &World, w: &Wreck, u: &Unit) -> bool {
    if u.is_sheltered() || u.step != (0, 0) || u.channel.is_some() || !matches!(u.order, None | Some(Order::Hold)) {
        return false;
    }
    if w.energy > 0 {
        return u.kind == UnitKind::Sapper && !world.is_starved(u);
    }
    if u.kind == UnitKind::Truck {
        return world.rules.units[u.kind].cargo.is_some_and(|max| u.cargo < max);
    }
    world.max_rations(u.kind, u.owner).is_some_and(|max| u.rations < max)
}

fn recover(world: &mut World, r: TacticsRules) {
    if world.wrecks.is_empty() {
        return;
    }
    let mut wrecks = std::mem::take(&mut world.wrecks);
    let reach = i64::from(r.recover_radius).pow(2);
    let elapsed = world.rules.game.tick_ms;
    let mut busy = Vec::new();
    for w in &mut wrecks {
        w.remaining_ms = w.remaining_ms.saturating_sub(elapsed);
        if w.remaining_ms == 0 {
            continue;
        }
        let nearby =
            world.units.iter().filter(|u| !u.is_sheltered() && !world.flies(u.kind) && u.pos.d2(w.pos) <= reach);
        let mut teams = 0;
        let worker = nearby
            .inspect(|u| teams |= crate::world::team_bit(u.team))
            .filter(|u| !busy.contains(&u.id) && eligible(world, w, u))
            .min_by_key(|u| (u.id != w.worker, u.pos.d2(w.pos), u.id))
            .map(|u| u.id)
            .filter(|_| teams.count_ones() == 1);
        if worker != Some(w.worker) {
            w.recovered_ms = 0;
        }
        w.worker = worker.unwrap_or(0);
        let Some(i) = worker.and_then(|id| world.unit_index(id)) else {
            continue;
        };
        busy.push(w.worker);
        w.recovered_ms += elapsed;
        if w.recovered_ms < r.recover_ms {
            continue;
        }
        let u = &world.units[i];
        let owner = u.owner;
        if w.energy > 0 {
            world.player_mut(owner).energy += w.energy;
            w.energy = 0;
        } else {
            let max = world.rules.units[u.kind].cargo.or_else(|| world.max_rations(u.kind, owner)).unwrap_or(0);
            let u = &mut world.units[i];
            let stock = if u.kind == UnitKind::Truck { &mut u.cargo } else { &mut u.rations };
            let amount = w.rations.min(max.saturating_sub(*stock));
            *stock += amount;
            w.rations -= amount;
        }
        w.recovered_ms = 0;
    }
    wrecks.retain(|w| w.remaining_ms > 0 && (w.energy > 0 || w.rations > 0));
    world.wrecks = wrecks;
}

pub fn advance(world: &mut World) {
    let Some(r) = world.rules.tactics else { return };
    recover(world, r);
    let reach = i64::from(r.occupy_radius).pow(2);
    let mut control = vec![0u64; world.hubs.len()];
    for s in world.structures.iter().filter(|s| s.kind == StructureKind::Hubstation) {
        if let Some(i) = world.hubs.iter().position(|p| *p == s.pos) {
            control[i] = u64::MAX;
        }
    }
    // Why: 规则 5.7：占地和争夺都要靠地面部队，飞在头顶上不算。
    for u in world.units.iter().filter(|u| !u.is_sheltered() && !world.flies(u.kind)) {
        for (p, mask) in world.hubs.iter().zip(&mut control) {
            if u.pos.d2(*p) <= reach {
                *mask |= crate::world::team_bit(u.team);
            }
        }
    }
    for u in &mut world.units {
        let hub = if u.kind == UnitKind::Infantry && !u.is_sheltered() && u.rations > 0 {
            world.hubs.iter().enumerate().position(|(i, p)| control[i].count_ones() == 1 && u.pos.d2(*p) <= reach)
        } else {
            None
        };
        if hub != u.occupying {
            u.held_ms = 0;
            u.occupying = hub;
        }
        if hub.is_some() {
            u.held_ms = (u.held_ms + world.rules.game.tick_ms).min(r.occupy_ms);
        }
    }
}

pub fn score(world: &mut World) {
    let Some(r) = world.rules.tactics else { return };
    let vp = world.rules.economy.hub_vp;
    let worth: Vec<u32> = world.hubs.iter().map(|hub| world.hub_pct(*hub)).collect();
    for (i, worth) in worth.iter().enumerate() {
        if let Some(u) =
            world.units.iter().find(|u| u.occupying == Some(i) && u.held_ms >= r.occupy_ms && u.rations > 0)
        {
            world.teams[u.team as usize - 1].credit(vp, r.occupy_pct * worth / 100);
        }
    }
    for s in world.structures.iter_mut().filter(|s| s.kind == StructureKind::Hubstation && World::is_working(s)) {
        let reserve = s.upgrade == Some(Upgrade::Reserve);
        if s.power == Power::Grid {
            if s.component.is_some_and(|i| world.components[i as usize].charging) {
                s.emergency_seconds = if reserve { r.reserve_seconds } else { r.island_seconds };
            }
        } else if s.emergency_seconds > 0 && s.component.is_some_and(|i| world.components[i as usize].paid) {
            s.emergency_seconds -= 1;
            let worth = world.hubs.iter().position(|hub| *hub == s.pos).map_or(100, |i| worth[i]);
            let pct = if reserve { r.reserve_pct } else { r.island_pct };
            world.teams[s.team as usize - 1].credit(vp, pct * worth / 100);
        }
    }
}
