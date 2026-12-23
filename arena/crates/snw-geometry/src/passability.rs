use crate::grid::{BitGrid, CELL, Grid};

const WALL: u8 = 1;
const FOOTPRINT: u8 = 2;
const WATER: u8 = 4;
pub const PLAIN_WEIGHT: u32 = 100;

// Why: 规则 2.4：徒步单位能涉水，车辆只能走桥和浅滩，空中单位不受地形和建筑阻挡。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Tread {
    Wade,
    Dry,
    Fly,
}

impl Tread {
    const fn mask(self) -> u8 {
        match self {
            Tread::Wade => WALL | FOOTPRINT,
            Tread::Dry => WALL | FOOTPRINT | WATER,
            Tread::Fly => 0,
        }
    }
}

// 半径和走法都相同的单位共用一张通行图。
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Mover {
    pub radius: u32,
    pub tread: Tread,
}

impl From<u32> for Mover {
    fn from(radius: u32) -> Mover {
        Mover { radius, tread: Tread::Wade }
    }
}

// Why: 《引擎实现说明》6.2：河谷格子的权重是平地的 100 / 速度百分比倍，走一步的花费按两端权重的平均值放大。
pub fn river_weight(speed_pct: u32) -> u32 {
    100 * PLAIN_WEIGHT / speed_pct.max(1)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CellRect {
    pub i0: i32,
    pub j0: i32,
    pub i1: i32,
    pub j1: i32,
}

impl CellRect {
    pub fn cells(self) -> impl Iterator<Item = (i32, i32)> {
        (self.j0..=self.j1).flat_map(move |j| (self.i0..=self.i1).map(move |i| (i, j)))
    }

    pub fn grown(self, by: i32) -> CellRect {
        CellRect { i0: self.i0 - by, j0: self.j0 - by, i1: self.i1 + by, j1: self.j1 + by }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct MoverClass {
    mover: Mover,
    reach: i32,
    offsets: Vec<(i32, i32)>,
    near: Vec<u16>,
    newly_blocked: Vec<u32>,
    newly_blocked_mark: BitGrid,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Passability {
    grid: Grid,
    blocked: Vec<u8>,
    classes: Vec<MoverClass>,
    version: u32,
    bed: BitGrid,
    rivers: BitGrid,
    river_weight: u32,
}

fn blocking_offsets(radius: i32) -> (i32, Vec<(i32, i32)>) {
    let reach = (radius + CELL / 2 + CELL - 1) / CELL;
    let limit = i64::from(radius) * i64::from(radius);
    let mut offsets = Vec::new();
    for dj in -reach..=reach {
        for di in -reach..=reach {
            let gx = i64::from((CELL * di.abs() - CELL / 2).max(0));
            let gy = i64::from((CELL * dj.abs() - CELL / 2).max(0));
            if gx * gx + gy * gy < limit {
                offsets.push((di, dj));
            }
        }
    }
    (reach, offsets)
}

impl Passability {
    pub fn new<M: Copy + Into<Mover>>(grid: Grid, walls: &[bool], movers: &[M]) -> Passability {
        let blocked: Vec<u8> = walls.iter().map(|wall| if *wall { WALL } else { 0 }).collect();
        let classes = movers
            .iter()
            .map(|mover| {
                let mover: Mover = (*mover).into();
                let (reach, offsets) = blocking_offsets(mover.radius as i32);
                MoverClass {
                    mover,
                    reach,
                    offsets,
                    near: vec![0; grid.cells()],
                    newly_blocked: Vec::new(),
                    newly_blocked_mark: BitGrid::new(grid.side as usize),
                }
            })
            .collect();
        let dry = BitGrid::new(grid.side as usize);
        let (bed, rivers) = (dry.clone(), dry);
        let mut passability =
            Passability { grid, blocked, classes, version: 0, bed, rivers, river_weight: PLAIN_WEIGHT };
        for class in 0..passability.classes.len() {
            passability.recount(class);
        }
        passability
    }

    fn recount(&mut self, class: usize) {
        for index in 0..self.grid.cells() {
            let (i, j) = self.grid.cell(index);
            let count = self.count_near(class, i, j);
            self.classes[class].near[index] = count;
        }
    }

    pub fn with_rivers(mut self, rivers: &[bool], river_weight: u32) -> Passability {
        for (index, river) in rivers.iter().enumerate() {
            if *river {
                self.bed.set(index);
                self.rivers.set(index);
                self.blocked[index] |= WATER;
            }
        }
        self.river_weight = river_weight;
        for class in 0..self.classes.len() {
            if self.tread(class) == Tread::Dry {
                self.recount(class);
            }
        }
        self
    }

    pub fn is_river(&self, i: i32, j: i32) -> bool {
        self.grid.contains(i, j) && self.rivers.get(self.grid.index(i, j))
    }

    pub fn weight(&self, index: usize) -> u32 {
        if self.rivers.get(index) { self.river_weight } else { PLAIN_WEIGHT }
    }

    pub fn max_weight(&self) -> u32 {
        self.river_weight.max(PLAIN_WEIGHT)
    }

    pub fn step_cost_bound(&self, base: u32) -> u32 {
        base * self.max_weight() / PLAIN_WEIGHT
    }

    pub fn step_cost(&self, from: usize, to: usize, base: u32) -> u32 {
        self.step_cost_from(self.weight(from), to, base)
    }

    pub fn step_cost_from(&self, from_weight: u32, to: usize, base: u32) -> u32 {
        base * (from_weight + self.weight(to)) / (2 * PLAIN_WEIGHT)
    }

    fn count_near(&self, class: usize, i: i32, j: i32) -> u16 {
        let offsets = &self.classes[class].offsets;
        offsets.iter().filter(|(di, dj)| self.blocks(class, i + di, j + dj)).count() as u16
    }

    pub fn grid(&self) -> Grid {
        self.grid
    }

    pub fn version(&self) -> u32 {
        self.version
    }

    pub fn class_count(&self) -> usize {
        self.classes.len()
    }

    pub fn class_radius(&self, class: usize) -> i32 {
        self.classes[class].mover.radius as i32
    }

    pub fn tread(&self, class: usize) -> Tread {
        self.classes[class].mover.tread
    }

    pub fn class_of(&self, mover: impl Into<Mover>) -> usize {
        let mover = mover.into();
        self.classes.iter().position(|class| class.mover == mover).unwrap_or(0)
    }

    pub fn is_blocked(&self, i: i32, j: i32) -> bool {
        !self.grid.contains(i, j) || self.blocked[self.grid.index(i, j)] & (WALL | FOOTPRINT) != 0
    }

    // 这一类单位的身体能不能碰到这一格。
    pub fn blocks(&self, class: usize, i: i32, j: i32) -> bool {
        !self.grid.contains(i, j) || self.blocked[self.grid.index(i, j)] & self.tread(class).mask() != 0
    }

    pub fn is_wall(&self, i: i32, j: i32) -> bool {
        self.grid.contains(i, j) && self.blocked[self.grid.index(i, j)] & WALL != 0
    }

    pub fn passable(&self, class: usize, i: i32, j: i32) -> bool {
        self.grid.contains(i, j) && self.classes[class].near[self.grid.index(i, j)] == 0
    }

    pub fn passable_index(&self, class: usize, index: usize) -> bool {
        self.classes[class].near[index] == 0
    }

    pub fn passable_row(&self, class: usize, j: i32) -> impl Iterator<Item = bool> + '_ {
        let side = self.grid.side as usize;
        let start = j as usize * side;
        self.classes[class].near[start..start + side].iter().map(|count| *count == 0)
    }

    // 给一格加上或去掉一种阻挡，更新受它影响的单位类；没有哪一类的通行变了就返回 false。
    fn mark(&mut self, i: i32, j: i32, flag: u8, present: bool) -> bool {
        let index = self.grid.index(i, j);
        let before = self.blocked[index];
        let after = if present { before | flag } else { before & !flag };
        self.blocked[index] = after;
        let mut changed = false;
        for class in &mut self.classes {
            let mask = class.mover.tread.mask();
            if (before & mask != 0) == (after & mask != 0) {
                continue;
            }
            changed = true;
            for (di, dj) in &class.offsets {
                let (ni, nj) = (i - di, j - dj);
                if !self.grid.contains(ni, nj) {
                    continue;
                }
                let near_index = self.grid.index(ni, nj);
                if present {
                    class.near[near_index] += 1;
                    if class.near[near_index] == 1 && !class.newly_blocked_mark.get(near_index) {
                        class.newly_blocked_mark.set(near_index);
                        class.newly_blocked.push(near_index as u32);
                    }
                } else {
                    class.near[near_index] -= 1;
                }
            }
        }
        changed
    }

    pub fn set_footprint(&mut self, rect: CellRect, present: bool) {
        let mut changed = false;
        for (i, j) in rect.cells() {
            changed |= self.grid.contains(i, j) && self.mark(i, j, FOOTPRINT, present);
        }
        if changed {
            self.version += 1;
        }
    }

    // Why: 规则 5.5：桥面上的河谷格对车辆通行、对徒步单位不减速；桥塌了恢复成河谷。
    pub fn set_deck(&mut self, rect: CellRect, present: bool) {
        for (i, j) in rect.cells() {
            if !self.grid.contains(i, j) || !self.bed.get(self.grid.index(i, j)) {
                continue;
            }
            let index = self.grid.index(i, j);
            if present {
                self.rivers.unset(index)
            } else {
                self.rivers.set(index)
            }
            self.mark(i, j, WATER, !present);
        }
        self.version += 1;
    }

    pub fn reach(&self, class: usize) -> i32 {
        self.classes[class].reach
    }

    pub fn newly_blocked(&self, class: usize) -> &[u32] {
        &self.classes[class].newly_blocked
    }

    pub fn was_newly_blocked(&self, class: usize, index: usize) -> bool {
        self.classes[class].newly_blocked_mark.get(index)
    }

    pub fn any_newly_blocked(&self) -> bool {
        self.classes.iter().any(|class| !class.newly_blocked.is_empty())
    }

    pub fn clear_newly_blocked(&mut self) {
        for class in &mut self.classes {
            for index in class.newly_blocked.drain(..) {
                class.newly_blocked_mark.unset(index as usize);
            }
        }
    }
}
