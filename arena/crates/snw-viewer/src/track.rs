use snw_core::{Unit, World};
use snw_geometry::grid::Point;
use snw_protocol::Power;

use crate::frame::{STRUCTURE, UNIT, position_of, what};
use crate::layout::{EventRow, ShotRow};

pub const DEFAULT_DIR: (i32, i32) = (0, 1);

#[derive(Clone, Debug, PartialEq, Eq)]
struct UnitMark {
    id: u32,
    kind: u8,
    owner: u32,
    pos: Point,
    dir: (i32, i32),
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct StructureMark {
    id: u32,
    kind: u8,
    owner: u32,
    pos: Point,
    built: bool,
    power: Power,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Tracker {
    units: Vec<UnitMark>,
    structures: Vec<StructureMark>,
}

fn unit_mark(unit: &Unit, dir: (i32, i32)) -> UnitMark {
    UnitMark { id: unit.id, kind: unit.kind.index() as u8, owner: unit.owner, pos: unit.pos, dir }
}

fn structure_mark(structure: &snw_core::Structure) -> StructureMark {
    StructureMark {
        id: structure.id,
        kind: structure.kind.index() as u8,
        owner: structure.owner,
        pos: structure.pos,
        built: structure.built,
        power: structure.power,
    }
}

fn event(what: u8, class: u8, kind: u8, owner: u32, id: u32, pos: Point, value: u32) -> EventRow {
    EventRow { what, class, kind, owner: owner as u8, id, x: pos.x, y: pos.y, value }
}

// Why: 建筑消失事件的 value 记它消失前是否已完工，事件流据此区分建筑被毁和工地被毁。
fn vanished(gone: &StructureMark) -> EventRow {
    event(what::VANISHED, STRUCTURE, gone.kind, gone.owner, gone.id, gone.pos, u32::from(gone.built))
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
            units: world.units.iter().map(|unit| unit_mark(unit, DEFAULT_DIR)).collect(),
            structures: world.structures.iter().map(structure_mark).collect(),
        }
    }

    pub fn dir(&self, index: usize) -> (i32, i32) {
        self.units[index].dir
    }

    fn position_before(&self, id: u32) -> Option<Point> {
        if let Ok(index) = self.units.binary_search_by_key(&id, |mark| mark.id) {
            return Some(self.units[index].pos);
        }
        self.structures.binary_search_by_key(&id, |mark| mark.id).ok().map(|index| self.structures[index].pos)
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
            units.push(unit_mark(unit, dir));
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
                    if mark.built && !old.built {
                        events.push(event(what::COMPLETED, STRUCTURE, mark.kind, mark.owner, mark.id, mark.pos, 0));
                    }
                    if mark.owner != old.owner {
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
    }
}
