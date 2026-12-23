use snw_protocol::{Command, Point, Power, Reason, StateMsg, Status, StructureKind, StructureView, UnitKind, UnitView};

use crate::geometry::{CELL, Rect, d2, snap, within};
use crate::memory::MapMemory;

pub fn idle(unit: &UnitView) -> bool {
    matches!(unit.order, Some(None))
}

pub fn position(unit: &UnitView) -> Point {
    Point::new(unit.x, unit.y)
}

pub fn site_of(structure: &StructureView) -> Point {
    Point::new(structure.x, structure.y)
}

pub fn working(structure: &StructureView) -> bool {
    structure.built && matches!(structure.status, Status::Online | Status::Overdrive)
}

pub struct Situation<'a> {
    pub state: &'a StateMsg,
    pub memory: &'a MapMemory,
    pub rejected: Vec<(Command, Reason)>,
    pub may_build: bool,
    footprints: Vec<Rect>,
    anchors: Vec<Point>,
    extended: Vec<Point>,
    suppliers: Vec<Point>,
}

struct Obstacles {
    footprints: Vec<Rect>,
    enemies: Vec<(Point, i32)>,
}

impl<'a> Situation<'a> {
    pub fn new(state: &'a StateMsg, memory: &'a MapMemory, rejected: Vec<(Command, Reason)>) -> Situation<'a> {
        let footprints = state
            .structures
            .iter()
            .map(|structure| Rect::around(site_of(structure), memory.half(structure.kind)))
            .collect();
        let mut anchors = Vec::new();
        let mut extended = Vec::new();
        for s in &state.structures {
            if s.owner != memory.me || s.power != Power::Grid || !working(s) {
                continue;
            }
            anchors.push(site_of(s));
            if s.upgrade == Some(snw_protocol::Upgrade::Reach) {
                extended.push(site_of(s));
            }
        }
        let suppliers = state
            .structures
            .iter()
            .filter(|structure| {
                structure.team == memory.team
                    && structure.built
                    && !structure.kind.is_fieldwork()
                    && matches!(structure.status, Status::Online | Status::Overdrive | Status::Island)
            })
            .map(site_of)
            .collect();
        Situation { state, memory, rejected, may_build: true, footprints, anchors, extended, suppliers }
    }

    pub fn in_supply(&self, point: Point) -> bool {
        let range = self.memory.rules.supply.range as i32;
        !self.state.me.brownout && self.suppliers.iter().any(|supplier| within(*supplier, point, range))
    }

    pub fn blocked_sites(&self) -> impl Iterator<Item = Point> + '_ {
        self.rejected.iter().filter_map(|(command, reason)| match command {
            Command::Build { x, y, .. } if *reason == Reason::Blocked => Some(Point::new(*x as i32, *y as i32)),
            _ => None,
        })
    }

    pub fn my_structures(&self) -> impl Iterator<Item = &'a StructureView> + '_ {
        let me = self.memory.me;
        self.state.structures.iter().filter(move |structure| structure.owner == me)
    }

    pub fn my_units(&self) -> impl Iterator<Item = &'a UnitView> + '_ {
        let me = self.memory.me;
        self.state.units.iter().filter(move |unit| unit.owner == me)
    }

    pub fn my_units_of(&self, kind: UnitKind) -> impl Iterator<Item = &'a UnitView> + '_ {
        self.my_units().filter(move |unit| unit.kind == kind)
    }

    pub fn enemy_units(&self) -> impl Iterator<Item = &'a UnitView> + '_ {
        let team = self.memory.team;
        self.state.units.iter().filter(move |unit| unit.team != team)
    }

    pub fn enemy_structures(&self) -> impl Iterator<Item = &'a StructureView> + '_ {
        let team = self.memory.team;
        self.state.structures.iter().filter(move |structure| structure.team != 0 && structure.team != team)
    }

    pub fn my_core(&self) -> Option<&'a StructureView> {
        self.my_structures().find(|structure| structure.kind == StructureKind::Core)
    }

    pub fn anchors(&self) -> &[Point] {
        &self.anchors
    }

    pub fn nearest_anchor(&self, target: Point) -> Option<Point> {
        self.anchors.iter().copied().min_by_key(|anchor| (d2(*anchor, target), anchor.y, anchor.x))
    }

    pub fn idle_trainer(&self, id: u32) -> bool {
        self.my_structures().any(|structure| {
            structure.id == id
                && structure.power == Power::Grid
                && working(structure)
                && matches!(structure.training, Some(None))
        })
    }

    pub fn count_units(&self, kind: UnitKind) -> u32 {
        let alive = self.my_units_of(kind).count();
        let training = self
            .my_structures()
            .filter(|structure| matches!(structure.training, Some(Some(training)) if training.kind == kind))
            .count();
        (alive + training) as u32
    }

    pub fn danger_near(&self, point: Point, radius: i32) -> bool {
        self.enemy_structures().any(|structure| {
            self.memory.rules.structures[structure.kind].weapon().is_some() && within(site_of(structure), point, radius)
        })
    }

    pub fn reserve(&mut self, kind: StructureKind, center: Point) {
        self.footprints.push(Rect::around(center, self.memory.half(kind)));
    }

    pub fn can_build(&self, kind: StructureKind, center: Point) -> bool {
        let rect = Rect::around(center, self.memory.half(kind));
        self.site_free(kind, center, &self.obstacles(rect)) && self.can_start(kind, center)
    }

    // Why: 找位置时先挑出和搜索范围有交集的占地和敌方单位，每个候选位置只和它们比，结果不变。
    fn obstacles(&self, area: Rect) -> Obstacles {
        let rules = &self.memory.rules;
        Obstacles {
            footprints: self.footprints.iter().copied().filter(|rect| rect.overlaps(area)).collect(),
            enemies: self
                .enemy_units()
                .map(|unit| (Point::new(unit.x, unit.y), rules.units[unit.kind].radius as i32))
                .filter(|(at, radius)| area.touches_circle(*at, *radius))
                .collect(),
        }
    }

    fn site_free(&self, kind: StructureKind, center: Point, obstacles: &Obstacles) -> bool {
        let memory = self.memory;
        let rect = Rect::around(center, memory.half(kind));
        let inside = rect.x0 >= 0 && rect.y0 >= 0 && rect.x1 <= memory.extent() && rect.y1 <= memory.extent();
        inside
            && center.x % CELL == 0
            && center.y % CELL == 0
            && !obstacles.footprints.iter().any(|other| other.overlaps(rect))
            && !obstacles.enemies.iter().any(|(at, radius)| rect.touches_circle(*at, *radius))
            && memory.fits_terrain(kind, center)
    }

    fn can_start(&self, kind: StructureKind, center: Point) -> bool {
        if !kind.is_fieldwork() {
            return self.reaches_grid(center);
        }
        let Some(e) = self.memory.rules.engineering else { return false };
        self.my_units_of(UnitKind::Sapper)
            .any(|u| !u.starved && idle(u) && within(position(u), center, e.build_range as i32))
    }

    fn reaches_grid(&self, center: Point) -> bool {
        let memory = self.memory;
        let reach = memory.rules.network.build_range as i32;
        self.anchors.iter().any(|anchor| within(*anchor, center, reach) && memory.link_clear(*anchor, center))
            || memory.rules.tactics.is_some_and(|t| {
                self.extended.iter().any(|anchor| {
                    within(*anchor, center, reach + t.relay_bonus as i32) && memory.link_clear(*anchor, center)
                })
            })
    }

    pub fn find_site(
        &self,
        kind: StructureKind,
        near: Point,
        radius_cells: i32,
        accept: impl Fn(Point) -> bool,
    ) -> Option<Point> {
        self.find_space(kind, near, radius_cells, |site| accept(site) && self.can_start(kind, site))
    }

    pub fn find_space(
        &self,
        kind: StructureKind,
        near: Point,
        radius_cells: i32,
        accept: impl Fn(Point) -> bool,
    ) -> Option<Point> {
        // Why: 从最近的格角找起，一样近的取离家近的；坐标一律往小取的话，每座建筑都会偏西北半格，两边就不公平了。
        let home = self.memory.home;
        let origin = snap(near, home);
        let obstacles = self.obstacles(Rect::around(origin, radius_cells * CELL + self.memory.half(kind)));
        for ring in 0..=radius_cells {
            let mut best: Option<(i64, i64, i32, i32)> = None;
            for dy in -ring..=ring {
                for dx in -ring..=ring {
                    if dx.abs() != ring && dy.abs() != ring {
                        continue;
                    }
                    let center = Point::new(origin.x + dx * CELL, origin.y + dy * CELL);
                    let key = (d2(center, near), d2(center, home), center.y, center.x);
                    // Why: 连线要沿线段逐格查岩壁，先查占地这类便宜的条件，再查调用方的条件，最后才走线段。
                    let skip = best.is_some_and(|best| key >= best)
                        || !self.site_free(kind, center, &obstacles)
                        || !accept(center);
                    if skip {
                        continue;
                    }
                    best = Some(key);
                }
            }
            if let Some((.., y, x)) = best {
                return Some(Point::new(x, y));
            }
        }
        None
    }
}
