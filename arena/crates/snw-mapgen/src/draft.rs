use std::collections::VecDeque;

use snw_geometry::fixed::isqrt;
use snw_geometry::grid::Grid;
use snw_geometry::passability::{Passability, river_weight};
use snw_geometry::route::{UNREACHABLE, path_costs};
use snw_protocol::rng::Rng;
use snw_protocol::{Rules, StructureKind, Terrain};

use crate::lattice::{Lattice, Prefix, block_cells, d2, disc, within_cells};
use crate::plateau::Plateau;

const BLOB_MIN: u32 = 3;
const BLOB_MAX: u32 = 12;
const SMOOTH_ROUNDS: usize = 2;
const RIVER_WIDTH_MIN: u32 = 3;
const RIVER_WIDTH_MAX: u32 = 6;
const RIVER_MEET_RADIUS: i32 = 8;
const RIVER_DRIFT_PCT: u32 = 40;
const HOME_ORE_MIN: i64 = 12;
const HOME_ORE_MAX: i64 = 18;
const CENTER_HUB_RADIUS: i32 = 16;
const HUB_BAND: i64 = 3;
const MATCH_SLACK: u32 = 3_000;
pub const NEAR_ORE: u32 = 40_000;
pub const FAR_ORE: u32 = 80_000;
// Why: walls inside the 2R ring make exits and buildable area differ between spawns far beyond the fairness tolerance.
const OPEN_MARGIN: i32 = 2;
const NO_OWNER: u8 = u8::MAX;

pub const COMPASS: [(i32, i32); 8] = [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)];

pub struct Draft<'a> {
    pub rules: &'a Rules,
    pub grid: Grid,
    pub terrain: Vec<Terrain>,
    pub high: Vec<bool>,
    pub reserved: Vec<bool>,
    pub home: Vec<bool>,
    pub open_ground: Vec<bool>,
    pub occupied: Vec<bool>,
    pub cores: Vec<Lattice>,
    pub pass: Passability,
    pub costs: Vec<Vec<u32>>,
    pub owner: Vec<u8>,
    pub home_ores: usize,
    pub ores: Vec<(Lattice, u32)>,
    pub hubs: Vec<Lattice>,
    pub plateaus: Vec<Plateau>,
    pub fords: Vec<Vec<Lattice>>,
    pub ramp_cells: Vec<usize>,
    pub ford_cells: Vec<usize>,
}

impl<'a> Draft<'a> {
    pub fn new(rules: &'a Rules, grid: Grid, cores: Vec<Lattice>) -> Draft<'a> {
        let cells = grid.cells();
        let radius = rules.map.home_clear_radius as i32;
        let home = (0..cells).map(|cell| cores.iter().any(|core| within_cells(grid, cell, *core, radius))).collect();
        let open_reach = 2 * radius + OPEN_MARGIN;
        let open_ground =
            (0..cells).map(|cell| cores.iter().any(|core| within_cells(grid, cell, *core, open_reach))).collect();
        let mut occupied = vec![false; cells];
        let core_size = rules.structures[StructureKind::Core].size as i32;
        for core in &cores {
            let (i0, j0, i1, j1) = block_cells(*core, core_size);
            for j in j0..=j1 {
                for i in i0..=i1 {
                    occupied[grid.index(i, j)] = true;
                }
            }
        }
        let pass = Passability::new(grid, &vec![false; cells], &[largest_radius(rules)]);
        Draft {
            rules,
            grid,
            terrain: vec![Terrain::Plain; cells],
            high: vec![false; cells],
            reserved: vec![false; cells],
            home,
            open_ground,
            occupied,
            cores,
            pass,
            costs: Vec::new(),
            owner: Vec::new(),
            home_ores: 0,
            ores: Vec::new(),
            hubs: Vec::new(),
            plateaus: Vec::new(),
            fords: Vec::new(),
            ramp_cells: Vec::new(),
            ford_cells: Vec::new(),
        }
    }

    fn home_radius(&self) -> i32 {
        self.rules.map.home_clear_radius as i32
    }

    pub fn cell_of(&self, point: Lattice) -> usize {
        self.grid.index(point.0, point.1)
    }

    fn paint(&mut self, i: i32, j: i32, terrain: Terrain) -> bool {
        if !self.grid.contains(i, j) {
            return false;
        }
        let index = self.grid.index(i, j);
        let guarded = if terrain == Terrain::Wall { self.open_ground[index] } else { self.home[index] };
        if guarded || self.terrain[index] == terrain {
            return false;
        }
        self.terrain[index] = terrain;
        true
    }

    pub fn draw_walls(&mut self, rng: &mut Rng, wall_pct: u32) {
        let cells = self.grid.cells();
        let target = cells * wall_pct as usize / 100;
        let mut walls = 0;
        let mut blobs = 0;
        while walls < target && blobs < cells {
            blobs += 1;
            let (ci, cj) = self.grid.cell(rng.below(cells as u32) as usize);
            let radius = rng.range(BLOB_MIN, BLOB_MAX) as i32;
            for (di, dj) in disc(radius) {
                walls += usize::from(self.paint(ci + di, cj + dj, Terrain::Wall));
            }
        }
        for _ in 0..SMOOTH_ROUNDS {
            self.smooth();
        }
    }

    fn smooth(&mut self) {
        let before = self.terrain.clone();
        for index in 0..self.grid.cells() {
            if self.open_ground[index] {
                continue;
            }
            let (i, j) = self.grid.cell(index);
            let walls = COMPASS
                .iter()
                .filter(|(di, dj)| {
                    self.grid.contains(i + di, j + dj) && before[self.grid.index(i + di, j + dj)] == Terrain::Wall
                })
                .count();
            if walls >= 5 {
                self.terrain[index] = Terrain::Wall;
            } else if walls < 3 && before[index] == Terrain::Wall {
                self.terrain[index] = Terrain::Plain;
            }
        }
    }

    pub fn draw_rivers(&mut self, rng: &mut Rng, rivers: u32) {
        let side = self.grid.side;
        let middle = side / 2;
        let meet_offsets = disc(RIVER_MEET_RADIUS);
        let mut courses: Vec<(Vec<Lattice>, i32)> = Vec::new();
        for _ in 0..rivers {
            let width = rng.range(RIVER_WIDTH_MIN, RIVER_WIDTH_MAX) as i32;
            let reach = i64::from(width) * i64::from(width);
            let band: Vec<(i32, i32)> = disc(width)
                .into_iter()
                .filter(|(di, dj)| 4 * (i64::from(*di) * i64::from(*di) + i64::from(*dj) * i64::from(*dj)) <= reach)
                .collect();
            let offset = meet_offsets[rng.below(meet_offsets.len() as u32) as usize];
            let meet = (middle + offset.0, middle + offset.1);
            let first = rng.below(4);
            let mut halves = Vec::with_capacity(2);
            for edge in [first, (first + 2) % 4] {
                let along = rng.below(side as u32) as i32;
                let start = match edge {
                    0 => (along, 0),
                    1 => (side - 1, along),
                    2 => (along, side - 1),
                    _ => (0, along),
                };
                halves.push(self.draw_river_path(rng, start, meet, &band));
            }
            let mut course = halves.remove(0);
            let mut back = halves.remove(0);
            back.pop();
            course.extend(back.into_iter().rev());
            courses.push((course, width));
        }
        for (course, width) in courses {
            self.cut_fords(rng, &course, width);
        }
    }

    // Why: 《引擎实现说明》第 5 节：浅滩按河道长度等分，过河只能走这几处，地形才有可争夺的通道。
    fn cut_fords(&mut self, rng: &mut Rng, course: &[Lattice], width: i32) {
        let map = &self.rules.map;
        let fords = rng.range(map.ford_count_min, map.ford_count_max) as usize;
        let reach = disc(width / 2 + 1);
        let cut: Vec<Lattice> = (1..=fords).map(|t| course[course.len() * t / (fords + 1)]).collect();
        for (ci, cj) in cut.iter().copied() {
            for (di, dj) in &reach {
                let (i, j) = (ci + di, cj + dj);
                if self.grid.contains(i, j) && self.terrain[self.grid.index(i, j)] == Terrain::River {
                    let index = self.grid.index(i, j);
                    self.terrain[index] = Terrain::Plain;
                    self.ford_cells.push(index);
                }
            }
        }
        self.fords.push(cut);
    }

    fn draw_river_path(&mut self, rng: &mut Rng, start: Lattice, meet: Lattice, band: &[(i32, i32)]) -> Vec<Lattice> {
        let mut at = start;
        let mut course = Vec::new();
        loop {
            course.push(at);
            for (di, dj) in band {
                self.paint(at.0 + di, at.1 + dj, Terrain::River);
            }
            if at == meet {
                return course;
            }
            let closer: Vec<Lattice> = COMPASS
                .iter()
                .map(|(di, dj)| (at.0 + di, at.1 + dj))
                .filter(|next| d2(*next, meet) < d2(at, meet))
                .collect();
            at = if rng.chance_pct(RIVER_DRIFT_PCT) {
                closer[rng.below(closer.len() as u32) as usize]
            } else {
                closer.iter().copied().min_by_key(|next| d2(*next, meet)).unwrap_or(meet)
            };
        }
    }

    pub fn fill_unreachable(&mut self) -> Option<()> {
        let start = self.cell_of(self.cores[0]);
        let mut reached = vec![false; self.grid.cells()];
        let mut queue = VecDeque::from([start]);
        reached[start] = true;
        while let Some(cell) = queue.pop_front() {
            let (i, j) = self.grid.cell(cell);
            for (di, dj) in COMPASS {
                if !self.grid.contains(i + di, j + dj) {
                    continue;
                }
                let next = self.grid.index(i + di, j + dj);
                if !reached[next] && self.terrain[next].walkable() {
                    reached[next] = true;
                    queue.push_back(next);
                }
            }
        }
        if self.cores.iter().any(|core| !reached[self.cell_of(*core)]) {
            return None;
        }
        for (cell, terrain) in self.terrain.iter_mut().enumerate() {
            if !reached[cell] && terrain.walkable() {
                *terrain = Terrain::Wall;
            }
            if *terrain == Terrain::Wall {
                self.high[cell] = false;
            }
        }
        Some(())
    }

    pub fn build_passability(&mut self) {
        let walls: Vec<bool> = self.terrain.iter().map(|terrain| *terrain == Terrain::Wall).collect();
        let rivers: Vec<bool> = self.terrain.iter().map(|terrain| *terrain == Terrain::River).collect();
        self.pass = Passability::new(self.grid, &walls, &[largest_radius(self.rules)])
            .with_rivers(&rivers, river_weight(self.rules.movement.river_speed_pct));
    }

    pub fn measure_paths(&mut self) -> Option<()> {
        self.costs = self.cores.iter().map(|core| path_costs(&self.pass, 0, self.cell_of(*core))).collect();
        self.owner = (0..self.grid.cells()).map(|cell| self.closest_core(cell)).collect();
        self.cores.iter().all(|core| self.costs[0][self.cell_of(*core)] != UNREACHABLE).then_some(())
    }

    fn closest_core(&self, cell: usize) -> u8 {
        let mut best = (UNREACHABLE, NO_OWNER);
        let mut tied = false;
        for (core, costs) in self.costs.iter().enumerate() {
            if costs[cell] < best.0 {
                best = (costs[cell], core as u8);
                tied = false;
            } else if costs[cell] == best.0 {
                tied = true;
            }
        }
        if tied || best.0 == UNREACHABLE { NO_OWNER } else { best.1 }
    }

    fn obstacles(&self) -> Prefix {
        Prefix::new(self.grid, |cell| {
            matches!(self.terrain[cell], Terrain::Wall | Terrain::River) || self.occupied[cell] || self.reserved[cell]
        })
    }

    fn homes(&self) -> Prefix {
        Prefix::new(self.grid, |cell| self.home[cell])
    }

    fn area_clear(&self, center: Lattice, size: i32, allow_home: bool) -> bool {
        let (i0, j0, i1, j1) = grown(block_cells(center, size));
        if i0 < 0 || j0 < 0 || i1 >= self.grid.side || j1 >= self.grid.side {
            return false;
        }
        (j0..=j1).all(|j| {
            (i0..=i1).all(|i| {
                let index = self.grid.index(i, j);
                !self.occupied[index]
                    && !self.reserved[index]
                    && !matches!(self.terrain[index], Terrain::Wall | Terrain::River)
                    && (allow_home || !self.home[index])
            })
        })
    }

    fn put_block(&mut self, center: Lattice, size: i32, terrain: Terrain) {
        let (i0, j0, i1, j1) = block_cells(center, size);
        for j in j0..=j1 {
            for i in i0..=i1 {
                let index = self.grid.index(i, j);
                self.terrain[index] = terrain;
                self.occupied[index] = true;
            }
        }
    }

    pub fn size_of(&self, kind: StructureKind) -> i32 {
        self.rules.structures[kind].size as i32
    }

    pub fn place_home_ores(&mut self, rng: &mut Rng) -> Option<()> {
        let size = self.size_of(StructureKind::Extractor);
        let map = &self.rules.map;
        let reserves: Vec<u32> =
            (0..map.home_ore_count).map(|_| rng.range(map.ore_reserve_min, map.ore_reserve_max)).collect();
        let ring: Vec<(i32, i32)> = disc(HOME_ORE_MAX as i32)
            .into_iter()
            .filter(|(a, b)| i64::from(a * a + b * b) >= HOME_ORE_MIN * HOME_ORE_MIN)
            .collect();
        for (index, core) in self.cores.clone().into_iter().enumerate() {
            if map.paired_duel && self.cores.len() == 2 && index == 1 {
                for ((x, y), reserve) in self.ores.clone() {
                    let center = (core.0 + self.cores[0].0 - x, core.1 + self.cores[0].1 - y);
                    if !self.area_clear(center, size, true) {
                        return None;
                    }
                    self.put(center, size, Terrain::Ore, reserve);
                }
                break;
            }
            let mut order = reserves.clone();
            rng.shuffle(&mut order);
            for reserve in order {
                let candidates: Vec<Lattice> = ring
                    .iter()
                    .map(|(a, b)| (core.0 + a, core.1 + b))
                    .filter(|point| self.area_clear(*point, size, true))
                    .collect();
                let center = *rng.pick(&candidates)?;
                self.put(center, size, Terrain::Ore, reserve);
            }
        }
        self.home_ores = self.ores.len();
        Some(())
    }

    pub fn place_central_hubs(&mut self) -> Option<()> {
        let size = self.size_of(StructureKind::Hubstation);
        for _ in 0..self.rules.map.hubs_extra {
            self.place_central_hub(size)?;
        }
        Some(())
    }

    pub fn place_low_hubs(&mut self, rng: &mut Rng, spread_pct: u32) -> Option<()> {
        let size = self.size_of(StructureKind::Hubstation);
        let in_band =
            move |draft: &Draft, core: usize, center: Lattice| draft.hub_in_band(core, center, spread_pct, HUB_BAND);
        let map = &self.rules.map;
        for _ in map.high_hubs_per_player..map.hubs_per_player {
            self.place_matched(rng, size, Terrain::Hub, 0, &in_band, |_| 0, 0)?;
        }
        Some(())
    }

    fn place_central_hub(&mut self, size: i32) -> Option<()> {
        let middle = self.grid.side / 2;
        let spread = |draft: &Draft, point: Lattice| {
            let cell = draft.cell_of(point);
            let paths = draft.costs.iter().map(|costs| costs[cell]);
            let (low, high) = paths.fold((UNREACHABLE, 0), |(low, high), path| (low.min(path), high.max(path)));
            (high == UNREACHABLE, high - low)
        };
        let center = disc(CENTER_HUB_RADIUS)
            .iter()
            .map(|(a, b)| (middle + a, middle + b))
            .filter(|point| self.area_clear(*point, size, false))
            .filter(|point| !spread(self, *point).0)
            .min_by_key(|point| (spread(self, *point).1, point.1, point.0))?;
        self.put(center, size, Terrain::Hub, 0);
        Some(())
    }

    pub fn hub_in_band(&self, core: usize, center: Lattice, spread_pct: u32, band: i64) -> bool {
        let middle = (self.grid.side / 2, self.grid.side / 2);
        let spawn_radius = isqrt(d2(self.cores[core], middle));
        let target = spawn_radius * i64::from(spread_pct) / 100;
        let low = (target - band).max(0);
        let high = target + band;
        (low * low..=high * high).contains(&d2(center, middle))
    }

    pub fn place_outer_ores(&mut self, rng: &mut Rng, rich: bool) -> Option<()> {
        let size = self.size_of(StructureKind::Extractor);
        let map = &self.rules.map;
        let middle = (map.ore_reserve_min + map.ore_reserve_max) / 2;
        let (low, high) = if rich { (middle, map.ore_reserve_max) } else { (map.ore_reserve_min, middle) };
        let outer_ok = |draft: &Draft, core: usize, center: Lattice| {
            let cell = draft.cell_of(center);
            let own = draft.costs[core][cell];
            let all_far = draft.costs.iter().all(|costs| costs[cell] > NEAR_ORE);
            let exclusive = own > FAR_ORE
                || draft.costs.iter().enumerate().all(|(other, costs)| other == core || costs[cell] > FAR_ORE);
            all_far && exclusive
        };
        for _ in 0..map.outer_ore_per_player {
            let reserve = rng.range(low, high);
            self.place_matched(rng, size, Terrain::Ore, reserve, &outer_ok, |cost| u8::from(cost > FAR_ORE), 0)?;
        }
        Some(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn place_matched(
        &mut self,
        rng: &mut Rng,
        size: i32,
        terrain: Terrain,
        reserve: u32,
        allowed: &dyn Fn(&Draft, usize, Lattice) -> bool,
        class_of: fn(u32) -> u8,
        spacing: i32,
    ) -> Option<Vec<Lattice>> {
        let homes = self.homes();
        let obstacles = self.obstacles();
        let mut lists: Vec<Vec<(u32, Lattice)>> = vec![Vec::new(); self.cores.len()];
        for b in 0..self.grid.side {
            for a in 0..self.grid.side {
                let center = (a, b);
                let cell = self.cell_of(center);
                let core = usize::from(self.owner[cell]);
                if core >= lists.len() {
                    continue;
                }
                let area = grown(block_cells(center, size));
                if obstacles.clear(area) && homes.clear(area) && allowed(self, core, center) {
                    lists[core].push((self.costs[core][cell], center));
                }
            }
        }
        for list in &mut lists {
            list.sort_unstable();
        }
        let matches = |list: &[(u32, Lattice)], reference: u32| {
            let low = list.partition_point(|(cost, _)| *cost + MATCH_SLACK < reference);
            list[low..]
                .iter()
                .take_while(|(cost, _)| *cost <= reference + MATCH_SLACK)
                .any(|(cost, _)| class_of(*cost) == class_of(reference))
        };
        let feasible: Vec<(u32, Lattice)> =
            lists[0].iter().copied().filter(|(cost, _)| lists[1..].iter().all(|list| matches(list, *cost))).collect();
        let (reference, first) = *rng.pick(&feasible)?;
        self.put(first, size, terrain, reserve);
        let mut placed = vec![first];
        let gap = i64::from(spacing) * i64::from(spacing);
        for list in &lists[1..] {
            let options: Vec<Lattice> = list
                .iter()
                .filter(|(cost, center)| {
                    cost.abs_diff(reference) <= MATCH_SLACK
                        && class_of(*cost) == class_of(reference)
                        && self.area_clear(*center, size, false)
                        && placed.iter().all(|earlier| d2(*earlier, *center) > gap)
                })
                .map(|(_, center)| *center)
                .collect();
            let center = *rng.pick(&options)?;
            self.put(center, size, terrain, reserve);
            placed.push(center);
        }
        Some(placed)
    }

    fn put(&mut self, center: Lattice, size: i32, terrain: Terrain, reserve: u32) {
        self.put_block(center, size, terrain);
        if terrain == Terrain::Hub {
            self.hubs.push(center);
        } else {
            self.ores.push((center, reserve));
        }
    }

    pub fn verify_guarantees(&self) -> Option<()> {
        let radius = i64::from(self.home_radius());
        let home_clear = self
            .home
            .iter()
            .zip(&self.terrain)
            .all(|(home, terrain)| !*home || !matches!(terrain, Terrain::Wall | Terrain::River | Terrain::Hub));
        if !home_clear {
            return None;
        }
        for core in &self.cores {
            let ores = self.ores.iter().filter(|(center, _)| d2(*center, *core) <= radius * radius).count();
            if ores as u32 != self.rules.map.home_ore_count {
                return None;
            }
        }
        let targets: Vec<Lattice> = self
            .cores
            .iter()
            .copied()
            .chain(self.hubs.iter().copied())
            .chain(self.ores.iter().map(|(c, _)| *c))
            .collect();
        if targets.iter().any(|target| self.costs[0][self.cell_of(*target)] == UNREACHABLE) {
            return None;
        }
        self.linked(&targets).then_some(())
    }
}

fn largest_radius(rules: &Rules) -> u32 {
    rules.unit_radii().last().copied().unwrap_or(1000)
}

fn grown(rect: (i32, i32, i32, i32)) -> (i32, i32, i32, i32) {
    (rect.0 - 1, rect.1 - 1, rect.2 + 1, rect.3 + 1)
}
