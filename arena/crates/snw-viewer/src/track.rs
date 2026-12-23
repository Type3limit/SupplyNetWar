use snw_core::mechanisms::strike::Strike;
use snw_core::{Unit, World};
use snw_geometry::grid::Point;
use snw_protocol::{Power, StructureKind};

use crate::frame::{STRUCTURE, UNIT, position_of, what};
use crate::layout::{EventRow, ShotRow};

pub const DEFAULT_DIR: (i32, i32) = (0, 1);
// 战果到这些数时各升一级军衔。
pub const RANKS: [u16; 3] = [3, 6, 10];

#[derive(Clone, Debug, PartialEq, Eq)]
struct UnitMark {
    id: u32,
    kind: u8,
    owner: u32,
    pos: Point,
    dir: (i32, i32),
    kills: u16,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct StructureMark {
    id: u32,
    kind: u8,
    owner: u32,
    pos: Point,
    built: bool,
    power: Power,
    holder: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Tracker {
    units: Vec<UnitMark>,
    structures: Vec<StructureMark>,
    strikes: Vec<Strike>,
}

fn unit_mark(unit: &Unit, dir: (i32, i32), kills: u16) -> UnitMark {
    UnitMark { id: unit.id, kind: unit.kind.index() as u8, owner: unit.owner, pos: unit.pos, dir, kills }
}

fn structure_mark(structure: &snw_core::Structure) -> StructureMark {
    StructureMark {
        id: structure.id,
        kind: structure.kind.index() as u8,
        owner: structure.owner,
        pos: structure.pos,
        built: structure.built,
        power: structure.power,
        holder: structure.holder,
    }
}

fn event(what: u8, class: u8, kind: u8, owner: u32, id: u32, pos: Point, value: u32) -> EventRow {
    EventRow { what, class, kind, owner: owner as u8, id, x: pos.x, y: pos.y, value }
}

// Why: 建筑消失事件的 value 记它消失前是否已完工，事件流据此区分建筑被毁和工地被毁。
fn vanished(gone: &StructureMark) -> EventRow {
    event(what::VANISHED, STRUCTURE, gone.kind, gone.owner, gone.id, gone.pos, u32::from(gone.built))
}

fn rank_of(kills: u16) -> usize {
    RANKS.iter().filter(|least| kills >= **least).count()
}

// Why: 战绩只用于画面（《引擎实现说明》8.3）：每个被打掉的敌方单位和建筑记给这个 tick 打它的单位里造价最高的一个，并列取编号小的。
fn credit(world: &World, shots: &[ShotRow], gone: &[(u32, u32)]) -> Vec<u32> {
    let team = |player: u32| world.player(player).team;
    let cost = |id: u32| world.unit(id).map_or(0, |unit| world.rules.units[unit.kind].cost);
    gone.iter()
        .filter(|(_, owner)| *owner != 0)
        .filter_map(|(target, owner)| {
            shots
                .iter()
                .filter(|shot| {
                    shot.class == UNIT && shot.target == *target && team(u32::from(shot.owner)) != team(*owner)
                })
                .map(|shot| shot.shooter)
                .min_by_key(|id| (std::cmp::Reverse(cost(*id)), *id))
        })
        .collect()
}

// Why: 朝向只用于画面（《引擎实现说明》8.3）：移动了取移动方向，没动但开火了朝向目标，否则保持。
fn facing(unit: &Unit, aim: Option<Point>, previous: Option<(i32, i32)>) -> (i32, i32) {
    if unit.step != (0, 0) {
        return unit.step;
    }
    match aim.map(|target| (target.x - unit.pos.x, target.y - unit.pos.y)) {
        Some(offset) if offset != (0, 0) => offset,
        _ => previous.unwrap_or(DEFAULT_DIR),
    }
}

impl Tracker {
    pub fn new(world: &World) -> Tracker {
        Tracker {
            units: world.units.iter().map(|unit| unit_mark(unit, DEFAULT_DIR, 0)).collect(),
            structures: world.structures.iter().map(structure_mark).collect(),
            strikes: world.strikes.clone(),
        }
    }

    pub fn dir(&self, index: usize) -> (i32, i32) {
        self.units[index].dir
    }

    pub fn kills(&self, index: usize) -> u16 {
        self.units[index].kills
    }

    fn position_before(&self, id: u32) -> Option<Point> {
        if let Ok(index) = self.units.binary_search_by_key(&id, |mark| mark.id) {
            return Some(self.units[index].pos);
        }
        if let Ok(index) = self.structures.binary_search_by_key(&id, |mark| mark.id) {
            return Some(self.structures[index].pos);
        }
        // 防空车朝导弹开火时没有地面上的目标，拿落点代替。
        self.strikes.iter().find(|strike| strike.id == id).map(|strike| strike.at)
    }

    fn aim(&self, world: &World, target: Option<u32>) -> Option<Point> {
        target.and_then(|id| self.position_before(id).or_else(|| position_of(world, id)))
    }

    pub fn observe(&mut self, world: &World, events: &mut Vec<EventRow>, shots: &mut Vec<ShotRow>) {
        events.clear();
        shots.clear();
        for unit in world.units.iter().filter(|unit| unit.fired_at.is_some()) {
            let to = self.aim(world, unit.fired_at).unwrap_or(unit.pos);
            shots.push(ShotRow {
                shooter: unit.id,
                target: unit.fired_at.unwrap_or(0),
                class: UNIT,
                kind: unit.kind.index() as u8,
                owner: unit.owner as u8,
                from_x: unit.pos.x,
                from_y: unit.pos.y,
                to_x: to.x,
                to_y: to.y,
            });
        }
        for structure in world.structures.iter().filter(|structure| structure.fired_at.is_some()) {
            let to = self.aim(world, structure.fired_at).unwrap_or(structure.pos);
            shots.push(ShotRow {
                shooter: structure.id,
                target: structure.fired_at.unwrap_or(0),
                class: STRUCTURE,
                kind: structure.kind.index() as u8,
                owner: structure.owner as u8,
                from_x: structure.pos.x,
                from_y: structure.pos.y,
                to_x: to.x,
                to_y: to.y,
            });
        }
        let fallen = self.units.iter().filter(|mark| world.unit(mark.id).is_none()).map(|mark| (mark.id, mark.owner));
        let razed =
            self.structures.iter().filter(|mark| world.structure(mark.id).is_none()).map(|mark| (mark.id, mark.owner));
        let credited = credit(world, shots, &fallen.chain(razed).collect::<Vec<_>>());
        let mut units = Vec::with_capacity(world.units.len());
        let mut before = self.units.iter().peekable();
        for unit in &world.units {
            while let Some(gone) = before.next_if(|mark| mark.id < unit.id) {
                events.push(event(what::VANISHED, UNIT, gone.kind, gone.owner, gone.id, gone.pos, 0));
            }
            let previous = before.next_if(|mark| mark.id == unit.id);
            if previous.is_none() {
                events.push(event(what::APPEARED, UNIT, unit.kind.index() as u8, unit.owner, unit.id, unit.pos, 0));
            }
            let dir = facing(unit, self.aim(world, unit.fired_at), previous.map(|mark| mark.dir));
            let earned = credited.iter().filter(|id| **id == unit.id).count() as u16;
            let before = previous.map_or(0, |mark| mark.kills);
            let kills = before.saturating_add(earned);
            if rank_of(kills) > rank_of(before) {
                events.push(event(
                    what::PROMOTED,
                    UNIT,
                    unit.kind.index() as u8,
                    unit.owner,
                    unit.id,
                    unit.pos,
                    u32::from(kills),
                ));
            }
            units.push(unit_mark(unit, dir, kills));
        }
        for gone in before {
            events.push(event(what::VANISHED, UNIT, gone.kind, gone.owner, gone.id, gone.pos, 0));
        }
        self.units = units;
        let mut structures = Vec::with_capacity(world.structures.len());
        let mut before = self.structures.iter().peekable();
        for structure in &world.structures {
            let mark = structure_mark(structure);
            while let Some(gone) = before.next_if(|old| old.id < mark.id) {
                events.push(vanished(gone));
            }
            match before.next_if(|old| old.id == mark.id) {
                None => events.push(event(what::APPEARED, STRUCTURE, mark.kind, mark.owner, mark.id, mark.pos, 0)),
                Some(old) => {
                    // Why: 架好的桥归中立，谁架的只有完工这一刻知道，记在 value 里。
                    let finished = mark.built && !old.built;
                    if finished {
                        events.push(event(
                            what::COMPLETED,
                            STRUCTURE,
                            mark.kind,
                            mark.owner,
                            mark.id,
                            mark.pos,
                            old.owner,
                        ));
                    }
                    if mark.holder != old.holder {
                        events.push(event(
                            what::CLAIMED,
                            STRUCTURE,
                            mark.kind,
                            mark.holder,
                            mark.id,
                            mark.pos,
                            old.holder,
                        ));
                    }
                    if mark.owner != old.owner && !finished {
                        events.push(event(
                            what::CAPTURED,
                            STRUCTURE,
                            mark.kind,
                            mark.owner,
                            mark.id,
                            mark.pos,
                            old.owner,
                        ));
                    }
                    if mark.power != old.power {
                        events.push(event(
                            what::POWER,
                            STRUCTURE,
                            mark.kind,
                            mark.owner,
                            mark.id,
                            mark.pos,
                            mark.power.index() as u32,
                        ));
                    }
                }
            }
            structures.push(mark);
        }
        for gone in before {
            events.push(vanished(gone));
        }
        self.structures = structures;
        self.watch_strikes(world, events, shots);
    }

    // 上个 tick 只剩一步的导弹，这个 tick 落了地；别的不见了，就是被打下来的，value 记是谁打的。
    fn watch_strikes(&mut self, world: &World, events: &mut Vec<EventRow>, shots: &[ShotRow]) {
        let silo = StructureKind::Silo.index() as u8;
        for strike in &self.strikes {
            if strike.left_ms <= world.rules.game.tick_ms {
                events.push(event(what::STRUCK, STRUCTURE, silo, strike.by, strike.id, strike.at, 0));
            } else if world.strikes.iter().all(|now| now.id != strike.id) {
                let by = shots.iter().find(|shot| shot.target == strike.id).map_or(0, |shot| u32::from(shot.owner));
                events.push(event(what::INTERCEPTED, STRUCTURE, silo, strike.by, strike.id, strike.at, by));
            }
        }
        self.strikes.clone_from(&world.strikes);
    }
}
