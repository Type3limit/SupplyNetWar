use snw_core::world::{footprint, team_bit};
use snw_core::{Order, Structure, World};
use snw_geometry::grid::Point;
use snw_protocol::{Stance, StructureKind};

use crate::layout::*;
use crate::network::Network;
use crate::track::Tracker;

pub const UNIT: u8 = 0;
pub const STRUCTURE: u8 = 1;
pub const NO_TRAINING: u8 = u8::MAX;
pub const PERMILLE: u32 = 1000;

pub mod flag {
    pub const START: u32 = 1;
    pub const OVER: u32 = 2;
}

pub mod what {
    pub const APPEARED: u8 = 1;
    pub const VANISHED: u8 = 2;
    pub const COMPLETED: u8 = 3;
    pub const CAPTURED: u8 = 4;
    pub const POWER: u8 = 5;
    pub const CLAIMED: u8 = 6;
    pub const STRUCK: u8 = 7;
    pub const PROMOTED: u8 = 8;
    pub const INTERCEPTED: u8 = 9;
}

pub mod unit_state {
    pub const MOVING: u16 = 1;
    pub const FIRED: u16 = 2;
    pub const STARVED: u16 = 4;
    pub const PASSIVE: u16 = 8;
    pub const HOLD: u16 = 16;
    pub const QUEUED: u16 = 32;
    pub const CONCEALED: u16 = 64;
    pub const FLANKED: u16 = 128;
    pub const SUPPRESSED: u16 = 256;
}

// 桥面的走向：不是桥、横着跨、竖着跨。
pub mod deck_code {
    pub const NONE: u8 = 0;
    pub const ACROSS: u8 = 1;
    pub const DOWN: u8 = 2;
}

pub mod structure_state {
    pub const BUILT: u16 = 1;
    pub const FIRED: u16 = 2;
    pub const WORKING: u16 = 4;
    pub const REBOOTING: u16 = 8;
    pub const WAITING: u16 = 16;
    pub const AIMING: u16 = 32;
    pub const ALERT: u16 = 64;
    pub const OVERDRIVE: u16 = 128;
}

pub mod player_state {
    pub const BROWNOUT: u8 = 1;
    pub const CORE_ALIVE: u8 = 2;
    pub const ELIMINATED: u8 = 4;
}

pub mod order_code {
    pub const NONE: u8 = 0;
    pub const MOVE: u8 = 1;
    pub const ATTACK_MOVE: u8 = 2;
    pub const PATROL: u8 = 3;
    pub const ATTACK: u8 = 4;
    pub const FOLLOW: u8 = 5;
    pub const HOLD: u8 = 6;
    pub const CAPTURE: u8 = 7;
    pub const GARRISON: u8 = 8;
    pub const SHELTERED: u8 = 9;
    pub const CLEAR: u8 = 10;
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Frame {
    pub tick: u32,
    pub stream: u32,
    pub flags: u32,
    pub players: Vec<PlayerRow>,
    pub teams: Vec<TeamRow>,
    pub ores: Vec<OreRow>,
    pub units: Vec<UnitRow>,
    pub structures: Vec<StructureRow>,
    pub links: Vec<LinkRow>,
    pub shots: Vec<ShotRow>,
    pub events: Vec<EventRow>,
    pub ghosts: Vec<GhostRow>,
    pub visible: Vec<VisibleRow>,
    pub explored: Vec<ExploredRow>,
    pub occupations: Vec<OccupationRow>,
    pub wrecks: Vec<WreckRow>,
    pub objectives: Vec<ObjectiveRow>,
    pub strikes: Vec<StrikeRow>,
    pub notes: Vec<NoteRow>,
}

impl Frame {
    pub fn encode(&self, out: &mut Vec<u8>) {
        let start = out.len();
        for value in [0, self.tick, self.stream, self.flags] {
            value.put(out);
        }
        let counts = [
            self.players.len(),
            self.teams.len(),
            self.ores.len(),
            self.units.len(),
            self.structures.len(),
            self.links.len(),
            self.shots.len(),
            self.events.len(),
            self.ghosts.len(),
            self.visible.len(),
            self.explored.len(),
            self.occupations.len(),
            self.wrecks.len(),
            self.objectives.len(),
            self.strikes.len(),
            self.notes.len(),
        ];
        for count in counts {
            (count as u32).put(out);
        }
        PlayerRow::write(&self.players, out);
        TeamRow::write(&self.teams, out);
        OreRow::write(&self.ores, out);
        UnitRow::write(&self.units, out);
        StructureRow::write(&self.structures, out);
        LinkRow::write(&self.links, out);
        ShotRow::write(&self.shots, out);
        EventRow::write(&self.events, out);
        GhostRow::write(&self.ghosts, out);
        VisibleRow::write(&self.visible, out);
        ExploredRow::write(&self.explored, out);
        OccupationRow::write(&self.occupations, out);
        WreckRow::write(&self.wrecks, out);
        ObjectiveRow::write(&self.objectives, out);
        StrikeRow::write(&self.strikes, out);
        NoteRow::write(&self.notes, out);
        let length = (out.len() - start) as u32;
        out[start..start + 4].copy_from_slice(&length.to_le_bytes());
    }
}

fn permille(done: u32, total: u32) -> u16 {
    if total == 0 {
        return PERMILLE as u16;
    }
    (u64::from(done.min(total)) * u64::from(PERMILLE) / u64::from(total)) as u16
}

pub fn position_of(world: &World, id: u32) -> Option<Point> {
    world.unit(id).map(|unit| unit.pos).or_else(|| world.structure(id).map(|structure| structure.pos))
}

fn order_of(world: &World, order: Option<Order>) -> (u8, i32, i32) {
    let at = |target: u32| position_of(world, target).map_or((0, 0), |pos| (pos.x, pos.y));
    match order {
        None => (order_code::NONE, 0, 0),
        Some(Order::Move { to }) => (order_code::MOVE, to.x, to.y),
        Some(Order::AttackMove { to }) => (order_code::ATTACK_MOVE, to.x, to.y),
        Some(Order::Patrol { to, .. }) => (order_code::PATROL, to.x, to.y),
        Some(Order::Attack { target }) => {
            let (x, y) = at(target);
            (order_code::ATTACK, x, y)
        }
        Some(Order::Follow { target }) => {
            let (x, y) = at(target);
            (order_code::FOLLOW, x, y)
        }
        Some(Order::Hold) => (order_code::HOLD, 0, 0),
        Some(Order::Sheltered { target }) => (order_code::SHELTERED, target as i32, 0),
        Some(Order::Clear { target }) => {
            let (x, y) = at(target);
            (order_code::CLEAR, x, y)
        }
        Some(Order::Garrison { target }) => {
            let (x, y) = at(target);
            (order_code::GARRISON, x, y)
        }
        Some(Order::Capture { target }) => {
            let (x, y) = at(target);
            (order_code::CAPTURE, x, y)
        }
    }
}

pub fn deck_of(world: &World, kind: StructureKind, pos: Point, half: i32) -> u8 {
    if kind != StructureKind::Bridge {
        return deck_code::NONE;
    }
    match world.deck(footprint(pos, half)) {
        Some(deck) if deck.i1 - deck.i0 < deck.j1 - deck.j0 => deck_code::DOWN,
        _ => deck_code::ACROSS,
    }
}

fn words(bits: &snw_geometry::grid::BitGrid) -> impl Iterator<Item = u32> + '_ {
    bits.words().iter().flat_map(|word| [*word as u32, (*word >> 32) as u32])
}

pub struct Sight<'a> {
    pub perspective: u32,
    pub explored_sent: &'a mut Vec<u64>,
    pub force_explored: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Scratch {
    links: Vec<(u32, u32)>,
    network: Network,
    by_x: Vec<(i32, u32)>,
}

fn aim_of(world: &World, structure: &Structure) -> Option<Point> {
    let target = structure.fired_at.or(structure.engaged).or(structure.assigned)?;
    position_of(world, target)
}

// Why: 警戒只用于画面（《引擎实现说明》8.3）：射程加 combat.acquire_extra 以内有本队看得见的敌方单位，距离取中心距离减去建筑半边长和单位半径。
fn is_alert(world: &World, structure: &Structure, by_x: &[(i32, u32)], widest: i64) -> bool {
    let Some(weapon) = world.rules.structures[structure.kind].weapon() else {
        return false;
    };
    if !World::is_working(structure) {
        return false;
    }
    let reach = i64::from(weapon.range) + i64::from(world.rules.combat.acquire_extra) + i64::from(structure.half);
    let x = i64::from(structure.pos.x);
    let from = by_x.partition_point(|(other, _)| i64::from(*other) < x - reach - widest);
    by_x[from..].iter().take_while(|(other, _)| i64::from(*other) <= x + reach + widest).any(|(_, index)| {
        let unit = &world.units[*index as usize];
        let limit = reach + i64::from(unit.radius);
        unit.team != structure.team
            && unit.seen_by & team_bit(structure.team) != 0
            && unit.pos.d2(structure.pos) <= limit * limit
    })
}

pub fn describe(world: &mut World, tracker: &Tracker, scratch: &mut Scratch, sight: Sight, frame: &mut Frame) {
    world.links(&mut scratch.links);
    let world: &World = world;
    let links = &scratch.links;
    scratch.network.analyse(world, links, sight.perspective);
    scratch.by_x.clear();
    scratch.by_x.extend(world.units.iter().enumerate().map(|(index, unit)| (unit.pos.x, index as u32)));
    scratch.by_x.sort_unstable();
    let widest = world.units.iter().map(|unit| i64::from(unit.radius)).max().unwrap_or(0);
    let team = (sight.perspective != 0).then_some(sight.perspective);
    frame.wrecks = world
        .visible_wrecks(team)
        .into_iter()
        .map(|w| WreckRow {
            x: w.at.x,
            y: w.at.y,
            energy: w.energy,
            rations: w.rations,
            remaining_ms: w.remaining_ms,
            recovered_ms: w.recovered_ms,
        })
        .collect();
    frame.occupations = world
        .occupations(team)
        .into_iter()
        .map(|o| OccupationRow { x: o.at.x, y: o.at.y, team: o.team as u8, held_ms: o.held_ms })
        .collect();
    frame.objectives = snw_core::mechanisms::strategy::objective(world)
        .into_iter()
        .map(|z| ObjectiveRow {
            x: z.at.x,
            y: z.at.y,
            starts_in_ms: z.starts_in_ms,
            remaining_ms: z.remaining_ms,
            decisive: z.decisive as u8,
            controller: z.controller.unwrap_or(0) as u8,
            reward_pct: z.reward_pct,
        })
        .collect();
    frame.strikes = world
        .strikes
        .iter()
        .map(|strike| StrikeRow {
            x: strike.at.x,
            y: strike.at.y,
            from_x: strike.from.x,
            from_y: strike.from.y,
            by: strike.by as u8,
            left_ms: strike.left_ms,
            id: strike.id,
        })
        .collect();
    let charge_ms = world.rules.strike.map_or(0, |rules| rules.charge_ms);
    let claim_ms = world.rules.facilities.map_or(0, |rules| rules.claim_ms);
    frame.players = world
        .players
        .iter()
        .map(|player| {
            let state = (if player.brownout { player_state::BROWNOUT } else { 0 })
                | (if player.core_alive { player_state::CORE_ALIVE } else { 0 })
                | (if player.eliminated { player_state::ELIMINATED } else { 0 });
            PlayerRow {
                id: player.id as u8,
                team: player.team as u8,
                state,
                energy: player.energy,
                income: player.income,
                pop: world.pop(player.id),
            }
        })
        .collect();
    frame.teams = world
        .teams
        .iter()
        .map(|team| TeamRow { id: team.id as u8, vp: team.vp, worth: world.net_worth(team.id) })
        .collect();
    frame.ores = world.ores.iter().map(|ore| OreRow { reserve: ore.reserve, seen: ore.seen_by as u32 }).collect();
    frame.units = world
        .units
        .iter()
        .enumerate()
        .map(|(index, unit)| {
            let (dir_x, dir_y) = tracker.dir(index);
            let (order, order_x, order_y) = order_of(world, unit.order);
            let state = (if unit.step != (0, 0) { unit_state::MOVING } else { 0 })
                | (if unit.concealed && team.is_none_or(|id| id == unit.team) { unit_state::CONCEALED } else { 0 })
                | (if unit.fired_at.is_some() { unit_state::FIRED } else { 0 })
                | (if world.is_starved(unit) { unit_state::STARVED } else { 0 })
                | (if unit.stance == Stance::Passive { unit_state::PASSIVE } else { 0 })
                | (if unit.is_anchor() { unit_state::HOLD } else { 0 })
                | (if unit.flanked { unit_state::FLANKED } else { 0 })
                | (if unit.suppressed_ms > 0 { unit_state::SUPPRESSED } else { 0 })
                | (if unit.queue.is_empty() { 0 } else { unit_state::QUEUED });
            UnitRow {
                id: unit.id,
                kind: unit.kind.index() as u8,
                owner: unit.owner as u8,
                state,
                x: unit.pos.x,
                y: unit.pos.y,
                dir_x,
                dir_y,
                hp: unit.hp,
                hp_max: world.rules.units[unit.kind].hp,
                rations: unit.rations,
                rations_max: world.max_rations(unit.kind, unit.owner).unwrap_or(0),
                cargo: unit.cargo,
                fired_at: unit.fired_at.unwrap_or(0),
                order,
                order_x,
                order_y,
                seen: unit.seen_by as u32,
                kills: tracker.kills(index),
            }
        })
        .collect();
    frame.structures = world
        .structures
        .iter()
        .enumerate()
        .map(|(index, structure)| {
            let spec = &world.rules.structures[structure.kind];
            let aim = aim_of(world, structure);
            let state = (if structure.built { structure_state::BUILT } else { 0 })
                | (if structure.fired_at.is_some() { structure_state::FIRED } else { 0 })
                | (if World::is_working(structure) { structure_state::WORKING } else { 0 })
                | (if structure.reboot_ms > 0 { structure_state::REBOOTING } else { 0 })
                | (if structure.training.is_some_and(|training| training.waiting) {
                    structure_state::WAITING
                } else {
                    0
                })
                | (if structure.overdrive_ms > 0 && team.is_none_or(|id| world.sees_structure(id, structure)) {
                    structure_state::OVERDRIVE
                } else {
                    0
                })
                | (if aim.is_some() { structure_state::AIMING } else { 0 })
                | (if is_alert(world, structure, &scratch.by_x, widest) { structure_state::ALERT } else { 0 });
            let progress = if structure.built {
                PERMILLE as u16
            } else {
                permille(structure.progress_ms, spec.build_ms.unwrap_or(0))
            };
            let (training, training_progress) = structure.training.map_or((NO_TRAINING, 0), |training| {
                (training.kind.index() as u8, permille(training.done_ms, world.rules.units[training.kind].train_ms))
            });
            StructureRow {
                id: structure.id,
                kind: structure.kind.index() as u8,
                owner: structure.owner as u8,
                state,
                x: structure.pos.x,
                y: structure.pos.y,
                half: structure.half,
                hp: structure.hp,
                hp_max: world.max_hp(structure),
                progress,
                power: structure.power.index() as u8,
                training,
                training_progress,
                upgrade: structure
                    .upgrade
                    .filter(|_| team.is_none_or(|id| world.sees_structure(id, structure)))
                    .map_or(0, |u| u.index() as u8 + 1),
                emergency_seconds: if team.is_none_or(|id| id == structure.team) {
                    structure.emergency_seconds
                } else {
                    0
                },
                charge: if structure.kind == StructureKind::SupplyStation { structure.stock } else { structure.charge },
                fired_at: structure.fired_at.unwrap_or(0),
                aim_x: aim.map_or(0, |at| at.x),
                aim_y: aim.map_or(0, |at| at.y),
                toward: scratch.network.toward(index),
                cut: scratch.network.cut(index),
                seen: structure.seen_by as u32,
                deck: deck_of(world, structure.kind, structure.pos, structure.half),
                arm: if structure.kind == StructureKind::Silo { permille(structure.arm_ms, charge_ms) } else { 0 },
                holder: structure.holder as u8,
                claimant: structure.claimant as u8,
                claim: if structure.claim_ms > 0 { permille(structure.claim_ms, claim_ms) } else { 0 },
            }
        })
        .collect();
    frame.links = links
        .iter()
        .filter_map(|(a, b)| {
            let (from, to) = (world.structure(*a)?, world.structure(*b)?);
            Some(LinkRow { a: *a, b: *b, ax: from.pos.x, ay: from.pos.y, bx: to.pos.x, by: to.pos.y })
        })
        .collect();
    frame.ghosts.clear();
    frame.visible.clear();
    frame.explored.clear();
    let team = sight.perspective;
    if team == 0 {
        return;
    }
    frame.ghosts = world
        .remembered(team)
        .filter(|view| world.structure(view.id).is_none_or(|structure| !world.sees_structure(team, structure)))
        .map(|view| GhostRow {
            id: view.id,
            kind: view.kind.index() as u8,
            owner: view.owner as u8,
            built: u8::from(view.built),
            x: view.x,
            y: view.y,
            hp: view.hp,
            hp_max: view.max_hp,
            deck: deck_of(
                world,
                view.kind,
                Point::new(view.x, view.y),
                world.rules.structures[view.kind].half_extent(),
            ),
        })
        .collect();
    frame.visible = words(world.team_visible(team)).map(|word| VisibleRow { word }).collect();
    let explored = world.team_explored(team);
    if sight.force_explored || sight.explored_sent.as_slice() != explored.words() {
        sight.explored_sent.clear();
        sight.explored_sent.extend_from_slice(explored.words());
        frame.explored = words(explored).map(|word| ExploredRow { word }).collect();
    }
}
