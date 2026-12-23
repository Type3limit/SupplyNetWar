use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap, VecDeque};

use crate::fixed::octile;
use crate::grid::{CELL, Grid, Point};
use crate::passability::Passability;

pub const STRAIGHT: u32 = 1000;
pub const DIAGONAL: u32 = 1414;
pub const FLOW_GROUP: usize = 8;
const FLOW_CACHE: usize = 8;
const UNREACHED: u32 = u32::MAX;

const NEIGHBORS: [(i32, i32, u32); 8] = [
    (-1, -1, DIAGONAL),
    (0, -1, STRAIGHT),
    (1, -1, DIAGONAL),
    (-1, 0, STRAIGHT),
    (1, 0, STRAIGHT),
    (-1, 1, DIAGONAL),
    (0, 1, STRAIGHT),
    (1, 1, DIAGONAL),
];

pub fn step_allowed(pass: &Passability, class: usize, i: i32, j: i32, di: i32, dj: i32) -> bool {
    pass.passable(class, i + di, j + dj)
        && (di == 0 || dj == 0 || (pass.passable(class, i + di, j) && pass.passable(class, i, j + dj)))
}

// Why: 寻路的内层循环一次读出 3×3 的可通行性，第 k 位对应 NEIGHBORS[k]，结果和逐个调用 step_allowed 相同。
pub fn step_mask(pass: &Passability, class: usize, i: i32, j: i32) -> u8 {
    let open = |di: i32, dj: i32| pass.passable(class, i + di, j + dj);
    let (north, west, east, south) = (open(0, -1), open(-1, 0), open(1, 0), open(0, 1));
    u8::from(north && west && open(-1, -1))
        | u8::from(north) << 1
        | u8::from(north && east && open(1, -1)) << 2
        | u8::from(west) << 3
        | u8::from(east) << 4
        | u8::from(south && west && open(-1, 1)) << 5
        | u8::from(south) << 6
        | u8::from(south && east && open(1, 1)) << 7
}

// Why: 开放列表按（f，h，格子编号）出队；三项打包成一个整数，比较的次序和元组相同。
fn open_key(f: u32, h: u32, cell: usize) -> u128 {
    u128::from(f) << 64 | u128::from(h) << 32 | cell as u128
}

fn steps(mask: u8) -> impl Iterator<Item = (i32, i32, u32)> {
    NEIGHBORS.into_iter().enumerate().filter(move |(bit, _)| mask >> bit & 1 == 1).map(|(_, step)| step)
}

fn closer(candidate: (i64, usize), best: Option<(i64, usize)>) -> bool {
    best.is_none_or(|best| candidate < best)
}

pub fn start_cell(pass: &Passability, class: usize, position: Point) -> Option<usize> {
    let grid = pass.grid();
    let (i, j) = position.cell();
    if pass.passable(class, i, j) {
        return Some(grid.index(i, j));
    }
    let mut best = None;
    for (di, dj, _) in NEIGHBORS {
        if !pass.passable(class, i + di, j + dj) {
            continue;
        }
        let index = grid.index(i + di, j + dj);
        let candidate = (grid.center(index).d2(position), index);
        if closer(candidate, best) {
            best = Some(candidate);
        }
    }
    best.map(|(_, index)| index)
}

// Why: 建筑挨得近时，单位会停在自己这一档走不通的缝里。四格都空着的格角容得下半径不超过一格的单位，沿这样的格角往外找，直到挨着一个 open 的格子；返回途中拐弯的格角和那个格子。
fn squeeze(
    pass: &Passability,
    class: usize,
    from: Point,
    open: impl Fn(usize) -> bool,
    range: i32,
) -> Option<(Vec<Point>, usize)> {
    type Pair = (i32, i32);
    let start = from.cell();
    let around = |(x, y): Pair| [(x - 1, y - 1), (x, y - 1), (x - 1, y), (x, y)];
    let roomy = |corner: &Pair| around(*corner).iter().all(|(i, j)| !pass.blocks(class, *i, *j));
    let mut queue: VecDeque<Pair> = around((start.0 + 1, start.1 + 1)).into_iter().filter(roomy).collect();
    let mut came: BTreeMap<Pair, Pair> = queue.iter().map(|corner| (*corner, *corner)).collect();
    while let Some(corner) = queue.pop_front() {
        let exit = around(corner).into_iter().map(|(i, j)| pass.grid().index(i, j)).find(|cell| open(*cell));
        if let Some(exit) = exit {
            let (mut path, mut at, mut heading) = (vec![corner], corner, None);
            while came[&at] != at {
                let before = came[&at];
                let step = Some((at.0 - before.0, at.1 - before.1));
                if step == heading {
                    path.pop();
                }
                path.push(before);
                (at, heading) = (before, step);
            }
            return Some((path.into_iter().rev().map(|(x, y)| Point::new(x * CELL, y * CELL)).collect(), exit));
        }
        for (di, dj) in [(0, -1), (-1, 0), (1, 0), (0, 1)] {
            let next = (corner.0 + di, corner.1 + dj);
            let away = (next.0 - start.0).abs().max((next.1 - start.1).abs());
            if away * CELL <= range && !came.contains_key(&next) && roomy(&next) {
                came.insert(next, corner);
                queue.push_back(next);
            }
        }
    }
    None
}

pub fn goal_cell(pass: &Passability, class: usize, target: Point) -> Option<usize> {
    let (ci, cj) = target.cell();
    if pass.passable(class, ci, cj) {
        return Some(pass.grid().index(ci, cj));
    }
    nearest_cell(pass.grid(), target, |index| pass.passable_index(class, index))
}

// Why: 第 k 圈的格子中心离目标点至少 k × CELL − CELL / 2，这个下界超过已找到的距离后不必再往外扫。
pub fn nearest_cell(grid: Grid, target: Point, accept: impl Fn(usize) -> bool) -> Option<usize> {
    let (ci, cj) = target.cell();
    let mut best: Option<(i64, usize)> = None;
    for k in 0..=2 * grid.side {
        let bound = i64::from(k * CELL - CELL / 2);
        if k > 0 && best.is_some_and(|(d2, _)| bound * bound > d2) {
            break;
        }
        for j in cj - k..=cj + k {
            let edge_row = j == cj - k || j == cj + k;
            let step = if edge_row { 1 } else { 2 * k };
            let mut i = ci - k;
            while i <= ci + k {
                if grid.contains(i, j) && accept(grid.index(i, j)) {
                    let index = grid.index(i, j);
                    let candidate = (grid.center(index).d2(target), index);
                    if closer(candidate, best) {
                        best = Some(candidate);
                    }
                }
                i += step;
            }
        }
    }
    best.map(|(_, index)| index)
}

const NO_REGION: u32 = u32::MAX;

fn region_root(parents: &mut [u32], mut cell: u32) -> u32 {
    while parents[cell as usize] != cell {
        let grand = parents[parents[cell as usize] as usize];
        parents[cell as usize] = grand;
        cell = grand;
    }
    cell
}

fn unite(parents: &mut [u32], a: u32, b: u32) {
    let (first, second) = (region_root(parents, a), region_root(parents, b));
    if first != second {
        parents[first.max(second) as usize] = first.min(second);
    }
}

#[derive(Clone, Copy, Debug)]
struct Run {
    head: u32,
    first: u32,
    last: u32,
}

// Why: 斜走要求两侧的直邻格也可通行，所以按 8 邻接走得通的两格按 4 邻接也走得通；连通区域只需把每行的连续段和上一行相交的段合并。
#[derive(Clone, Debug, Default)]
struct Regions {
    version: Option<u32>,
    labels: Vec<u32>,
    parents: Vec<u32>,
    runs: Vec<Run>,
}

impl Regions {
    fn add_run(&mut self, base: usize, first: usize, last: usize, previous: &mut std::ops::Range<usize>) {
        let head = (base + first) as u32;
        let (first, last) = (first as u32, last as u32);
        self.parents[head as usize] = head;
        while previous.start < previous.end && self.runs[previous.start].last < first {
            previous.start += 1;
        }
        for index in previous.clone() {
            let above = self.runs[index];
            if above.first > last {
                break;
            }
            unite(&mut self.parents, head, above.head);
        }
        self.runs.push(Run { head, first, last });
    }

    fn refresh(&mut self, pass: &Passability, class: usize) -> &[u32] {
        if self.version == Some(pass.version()) {
            return &self.labels;
        }
        let side = pass.grid().side as usize;
        let cells = pass.grid().cells();
        self.parents.resize(cells, 0);
        self.runs.clear();
        let mut previous = 0..0;
        for j in 0..side {
            let row = self.runs.len();
            let mut open: Option<usize> = None;
            for (i, passable) in pass.passable_row(class, j as i32).enumerate() {
                match (passable, open) {
                    (true, None) => open = Some(i),
                    (false, Some(first)) => {
                        self.add_run(j * side, first, i - 1, &mut previous);
                        open = None;
                    }
                    _ => {}
                }
            }
            if let Some(first) = open {
                self.add_run(j * side, first, side - 1, &mut previous);
            }
            previous = row..self.runs.len();
        }
        self.labels.clear();
        self.labels.resize(cells, NO_REGION);
        for index in 0..self.runs.len() {
            let run = self.runs[index];
            let root = region_root(&mut self.parents, run.head);
            let start = run.head as usize;
            self.labels[start..=start + (run.last - run.first) as usize].fill(root);
        }
        self.version = Some(pass.version());
        &self.labels
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Route {
    pub cells: Vec<u32>,
    pub reached_goal: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Planned {
    pub routes: Vec<Route>,
    pub work: u64,
}

#[derive(Clone, Copy, Debug, Default)]
struct Node {
    g: u32,
    parent: u32,
    seen: u32,
    closed: u32,
}

#[derive(Clone, Debug)]
pub struct Search {
    grid: Grid,
    nodes: Vec<Node>,
    generation: u32,
    heap: BinaryHeap<Reverse<u128>>,
    explored: Vec<u32>,
    pub pops: u64,
}

impl Search {
    pub fn new(grid: Grid) -> Search {
        let cells = grid.cells();
        Search {
            grid,
            nodes: vec![Node::default(); cells],
            generation: 0,
            heap: BinaryHeap::new(),
            explored: Vec::new(),
            pops: 0,
        }
    }

    fn begin(&mut self) {
        if self.generation == u32::MAX {
            self.nodes.fill(Node::default());
            self.generation = 0;
        }
        self.generation += 1;
        self.heap.clear();
        self.explored.clear();
    }

    fn heuristic(&self, cell: usize, goal: (i32, i32)) -> u32 {
        let (i, j) = self.grid.cell(cell);
        octile(i - goal.0, j - goal.1)
    }

    fn astar(&mut self, pass: &Passability, class: usize, start: usize, goal: usize) -> Option<Vec<u32>> {
        self.begin();
        let generation = self.generation;
        let goal_ij = self.grid.cell(goal);
        self.nodes[start] = Node { g: 0, parent: start as u32, seen: generation, closed: 0 };
        let h = self.heuristic(start, goal_ij);
        self.heap.push(Reverse(open_key(h, h, start)));
        while let Some(Reverse(key)) = self.heap.pop() {
            let cell = key as u32 as usize;
            if self.nodes[cell].closed == generation {
                continue;
            }
            self.nodes[cell].closed = generation;
            self.explored.push(cell as u32);
            self.pops += 1;
            if cell == goal {
                return Some(self.trace(start, goal));
            }
            let (i, j) = self.grid.cell(cell);
            let (base, weight) = (self.nodes[cell].g, pass.weight(cell));
            for (di, dj, cost) in steps(step_mask(pass, class, i, j)) {
                let next = self.grid.index(i + di, j + dj);
                let node = self.nodes[next];
                if node.closed == generation {
                    continue;
                }
                let g = base + pass.step_cost_from(weight, next, cost);
                if node.seen == generation && g >= node.g {
                    continue;
                }
                self.nodes[next] = Node { g, parent: cell as u32, seen: generation, closed: node.closed };
                let h = self.heuristic(next, goal_ij);
                self.heap.push(Reverse(open_key(g + h, h, next)));
            }
        }
        None
    }

    fn trace(&self, start: usize, goal: usize) -> Vec<u32> {
        let mut cells = vec![goal as u32];
        let mut cell = goal;
        while cell != start {
            cell = self.nodes[cell].parent as usize;
            cells.push(cell as u32);
        }
        cells.reverse();
        cells
    }

    fn nearest_explored(&self, target: Point) -> usize {
        let mut best: Option<(i64, usize)> = None;
        for cell in &self.explored {
            let index = *cell as usize;
            let candidate = (self.grid.center(index).d2(target), index);
            if closer(candidate, best) {
                best = Some(candidate);
            }
        }
        best.map_or(0, |(_, index)| index)
    }

    pub fn route(&mut self, pass: &Passability, class: usize, start: usize, goal: usize, target: Point) -> Route {
        if let Some(cells) = self.astar(pass, class, start, goal) {
            return Route { cells, reached_goal: true };
        }
        let fallback = self.nearest_explored(target);
        let cells = self.astar(pass, class, start, fallback).unwrap_or_else(|| vec![start as u32]);
        Route { cells, reached_goal: false }
    }
}

#[derive(Clone, Debug)]
pub struct FlowField {
    goal: u32,
    class: usize,
    version: u32,
    cost: Vec<u32>,
    next: Vec<u32>,
    rank: Vec<u32>,
    heap: BinaryHeap<Reverse<u64>>,
    pub pops: u64,
}

impl FlowField {
    pub fn new(pass: &Passability, class: usize, goal: usize) -> FlowField {
        let cells = pass.grid().cells();
        let mut field = FlowField {
            goal: goal as u32,
            class,
            version: pass.version(),
            cost: vec![UNREACHED; cells],
            next: vec![goal as u32; cells],
            rank: vec![UNREACHED; cells],
            heap: BinaryHeap::new(),
            pops: 0,
        };
        field.cost[goal] = 0;
        field.heap.push(Reverse(goal as u64));
        field
    }

    pub fn is_settled(&self, cell: usize) -> bool {
        self.rank[cell] != UNREACHED
    }

    pub fn cost(&self, cell: usize) -> Option<u32> {
        self.is_settled(cell).then_some(self.cost[cell])
    }

    pub fn rank(&self, cell: usize) -> Option<u32> {
        self.is_settled(cell).then_some(self.rank[cell])
    }

    pub fn settle(&mut self, pass: &Passability, cells: &[u32]) {
        let grid = pass.grid();
        let mut wanted: Vec<u32> = cells.iter().copied().filter(|cell| !self.is_settled(*cell as usize)).collect();
        wanted.sort_unstable();
        wanted.dedup();
        let mut waiting = wanted.len();
        while waiting > 0 {
            let Some(Reverse(key)) = self.heap.pop() else {
                return;
            };
            let (cost, cell) = ((key >> 32) as u32, key as u32 as usize);
            if self.is_settled(cell) || cost > self.cost[cell] {
                continue;
            }
            self.rank[cell] = self.pops as u32;
            self.pops += 1;
            if wanted.binary_search(&(cell as u32)).is_ok() {
                waiting -= 1;
            }
            let (i, j) = grid.cell(cell);
            let weight = pass.weight(cell);
            for (di, dj, step) in steps(step_mask(pass, self.class, i, j)) {
                let neighbor = grid.index(i + di, j + dj);
                if self.is_settled(neighbor) {
                    continue;
                }
                let candidate = cost + pass.step_cost_from(weight, neighbor, step);
                if candidate < self.cost[neighbor] {
                    self.cost[neighbor] = candidate;
                    self.next[neighbor] = cell as u32;
                    self.heap.push(Reverse(u64::from(candidate) << 32 | neighbor as u64));
                }
            }
        }
    }

    pub fn path_from(&self, start: usize) -> Option<Vec<u32>> {
        if !self.is_settled(start) {
            return None;
        }
        let mut cells = vec![start as u32];
        let mut cell = start;
        while cell != self.goal as usize {
            cell = self.next[cell] as usize;
            cells.push(cell as u32);
        }
        Some(cells)
    }
}

#[derive(Clone, Debug)]
pub struct Router {
    pub search: Search,
    flows: BTreeMap<(u32, usize), (u64, FlowField)>,
    clock: u64,
    regions: Vec<Regions>,
}

impl Router {
    pub fn new(grid: Grid) -> Router {
        Router { search: Search::new(grid), flows: BTreeMap::new(), clock: 0, regions: Vec::new() }
    }

    fn regions(&mut self, pass: &Passability, class: usize) -> &[u32] {
        if self.regions.len() <= class {
            self.regions.resize_with(class + 1, Regions::default);
        }
        self.regions[class].refresh(pass, class)
    }

    // 路线从哪一格起，以及走到这一格之前要先经过的点；range 是挤缝最远走多远，0 表示不挤。
    pub fn approach(
        &mut self,
        pass: &Passability,
        class: usize,
        from: Point,
        goal: usize,
        range: i32,
    ) -> Option<(Vec<Point>, usize)> {
        let start = start_cell(pass, class, from);
        if range > 0 {
            let labels = self.regions(pass, class);
            let open = |cell: usize| labels[cell] == labels[goal];
            if !start.is_some_and(open)
                && let Some(way) = squeeze(pass, class, from, open, range)
            {
                return Some(way);
            }
        }
        start.map(|start| (Vec::new(), start))
    }

    // Why: A* 走不到目标格时出过队的格子正好是起点所在的连通区域；先按区域编号判断，结果和 Search::route 相同，却不必搜完整个区域。
    pub fn route(&mut self, pass: &Passability, class: usize, start: usize, goal: usize, target: Point) -> Route {
        if !pass.passable_index(class, start) {
            return self.search.route(pass, class, start, goal, target);
        }
        let grid = pass.grid();
        let labels = self.regions(pass, class);
        let region = labels[start];
        let destination = if labels[goal] == region {
            goal
        } else {
            nearest_cell(grid, target, |index| labels[index] == region).unwrap_or(start)
        };
        let cells = self.search.astar(pass, class, start, destination).unwrap_or_else(|| vec![start as u32]);
        Route { cells, reached_goal: destination == goal }
    }

    fn flow(&mut self, pass: &Passability, class: usize, goal: usize) -> &mut FlowField {
        self.clock += 1;
        let key = (goal as u32, class);
        let fresh = self.flows.get(&key).is_some_and(|(_, field)| field.version == pass.version());
        if !fresh {
            self.flows.remove(&key);
            if self.flows.len() >= FLOW_CACHE {
                let oldest = self.flows.iter().min_by_key(|(_, (used, _))| *used).map(|(key, _)| *key);
                if let Some(oldest) = oldest {
                    self.flows.remove(&oldest);
                }
            }
        }
        let entry = self.flows.entry(key).or_insert_with(|| (0, FlowField::new(pass, class, goal)));
        entry.0 = self.clock;
        &mut entry.1
    }

    // Why: 工作量和缓存无关：A* 每次从头搜，按出队的格子数计；流场按这一组最远的起点格在流场里的出队序号计。
    pub fn route_group(
        &mut self,
        pass: &Passability,
        class: usize,
        starts: &[u32],
        goal: usize,
        target: Point,
    ) -> Planned {
        let searched = self.search.pops;
        if starts.len() < FLOW_GROUP {
            let routes = starts.iter().map(|start| self.route(pass, class, *start as usize, goal, target)).collect();
            return Planned { routes, work: self.search.pops - searched };
        }
        let labels = self.regions(pass, class);
        let reachable: Vec<u32> =
            starts.iter().copied().filter(|start| labels[*start as usize] == labels[goal]).collect();
        let field = self.flow(pass, class, goal);
        field.settle(pass, &reachable);
        let flowed = reachable
            .iter()
            .filter_map(|start| field.rank(*start as usize))
            .max()
            .map_or(0, |rank| u64::from(rank) + 1);
        let paths: Vec<Option<Vec<u32>>> = starts.iter().map(|start| field.path_from(*start as usize)).collect();
        let routes = paths
            .into_iter()
            .zip(starts)
            .map(|(path, start)| match path {
                Some(cells) => Route { cells, reached_goal: true },
                None => self.route(pass, class, *start as usize, goal, target),
            })
            .collect();
        Planned { routes, work: flowed + self.search.pops - searched }
    }
}

pub const UNREACHABLE: u32 = u32::MAX;

pub fn path_costs(pass: &Passability, class: usize, start: usize) -> Vec<u32> {
    let span = pass.step_cost_bound(DIAGONAL) as usize + 1;
    let grid = pass.grid();
    let mut cost = vec![UNREACHABLE; grid.cells()];
    if !pass.passable_index(class, start) {
        return cost;
    }
    let mut buckets: Vec<Vec<u32>> = vec![Vec::new(); span];
    cost[start] = 0;
    buckets[0].push(start as u32);
    let mut pending = 1_usize;
    let mut current = 0_u32;
    while pending > 0 {
        let slot = current as usize % span;
        while let Some(cell) = buckets[slot].pop() {
            pending -= 1;
            let cell = cell as usize;
            if cost[cell] != current {
                continue;
            }
            let (i, j) = grid.cell(cell);
            let weight = pass.weight(cell);
            for (di, dj, step) in steps(step_mask(pass, class, i, j)) {
                let neighbor = grid.index(i + di, j + dj);
                let candidate = current + pass.step_cost_from(weight, neighbor, step);
                if candidate < cost[neighbor] {
                    cost[neighbor] = candidate;
                    buckets[candidate as usize % span].push(neighbor as u32);
                    pending += 1;
                }
            }
        }
        current += 1;
    }
    cost
}
