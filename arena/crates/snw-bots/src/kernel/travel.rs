use std::cmp::Reverse;
use std::collections::BinaryHeap;

use snw_protocol::Point;

use crate::geometry::CELL;
use crate::memory::{BLOCK_CELLS, MapMemory};

const STRAIGHT: u32 = BLOCK_CELLS as u32 * CELL as u32;
const DIAGONAL: u32 = 2_828;
const PLAIN_WEIGHT: u32 = 100;
const UNREACHED: u32 = u32::MAX;
const REFRESH_MS: u32 = 30_000;
const NEIGHBORS: [(i32, i32); 8] = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)];

// Why: 路程按 2×2 格的方块算：方块里的格子全能走才算能走，斜着走还要两侧的方块都能走，2 格宽的断崖因此封得住，4 格宽的坡道里一定有一列能走的方块；河谷方块按规则 6.2 的权重加价。没探明的格子按平地算。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Field {
    side: i32,
    cost: Vec<u32>,
}

struct Blocks<'a> {
    side: i32,
    open: &'a [bool],
    wet: &'a [bool],
    river: u32,
}

impl Blocks<'_> {
    fn of(memory: &MapMemory) -> Blocks<'_> {
        Blocks {
            side: memory.block_side,
            open: &memory.block_open,
            wet: &memory.block_wet,
            river: PLAIN_WEIGHT * 100 / memory.rules.movement.river_speed_pct.max(1),
        }
    }

    fn open_at(&self, i: i32, j: i32) -> bool {
        i >= 0 && j >= 0 && i < self.side && j < self.side && self.open[(j * self.side + i) as usize]
    }

    fn weight(&self, index: usize) -> u32 {
        if self.wet[index] { self.river } else { PLAIN_WEIGHT }
    }

    fn step(&self, from: usize, to: usize, diagonal: bool) -> u32 {
        let base = if diagonal { DIAGONAL } else { STRAIGHT };
        base * (self.weight(from) + self.weight(to)) / (2 * PLAIN_WEIGHT)
    }
}

impl Field {
    fn block_of(&self, point: Point) -> Option<usize> {
        let size = BLOCK_CELLS * CELL;
        let (i, j) = (point.x.div_euclid(size), point.y.div_euclid(size));
        (i >= 0 && j >= 0 && i < self.side && j < self.side).then(|| (j * self.side + i) as usize)
    }

    fn center(&self, index: usize) -> Point {
        let size = BLOCK_CELLS * CELL;
        let (i, j) = (index as i32 % self.side, index as i32 / self.side);
        Point::new(i * size + size / 2, j * size + size / 2)
    }

    // 从目标出发算路程；stops 里任何一点所在的方块定下来就停，路程更远的方块不再展开。
    pub fn toward(memory: &MapMemory, target: Point, stops: &[Point]) -> Field {
        let blocks = Blocks::of(memory);
        let mut field = Field { side: blocks.side, cost: vec![UNREACHED; (blocks.side * blocks.side) as usize] };
        let Some(start) = field.block_of(target) else {
            return field;
        };
        let stop_blocks: Vec<usize> = stops.iter().filter_map(|point| field.block_of(*point)).collect();
        field.cost[start] = 0;
        let mut queue = BinaryHeap::from([Reverse((0_u32, start))]);
        while let Some(Reverse((cost, index))) = queue.pop() {
            if cost > field.cost[index] {
                continue;
            }
            if stop_blocks.contains(&index) {
                break;
            }
            let (i, j) = (index as i32 % blocks.side, index as i32 / blocks.side);
            for (di, dj) in NEIGHBORS {
                let diagonal = di != 0 && dj != 0;
                let passable = blocks.open_at(i + di, j + dj)
                    && (!diagonal || (blocks.open_at(i + di, j) && blocks.open_at(i, j + dj)));
                if !passable {
                    continue;
                }
                let next = ((j + dj) * blocks.side + i + di) as usize;
                let total = cost + blocks.step(index, next, diagonal);
                if total < field.cost[next] {
                    field.cost[next] = total;
                    queue.push(Reverse((total, next)));
                }
            }
        }
        field
    }

    pub fn cost(&self, point: Point) -> Option<u32> {
        self.block_of(point).map(|index| self.cost[index]).filter(|cost| *cost != UNREACHED)
    }

    pub fn nearest(&self, points: &[Point]) -> Option<(Point, u32)> {
        points
            .iter()
            .filter_map(|point| Some((*point, self.cost(*point)?)))
            .min_by_key(|(point, cost)| (*cost, point.y, point.x))
    }

    // 从 from 沿路程下降最快的方向走 length 远，返回走到的方块中心。
    pub fn descend(&self, from: Point, length: i32) -> Option<Point> {
        let mut index = self.block_of(from)?;
        let mut walked = 0_i64;
        while walked < i64::from(length) && self.cost[index] > 0 {
            let (i, j) = (index as i32 % self.side, index as i32 / self.side);
            let next = NEIGHBORS
                .iter()
                .map(|(di, dj)| (i + di, j + dj))
                .filter(|(ni, nj)| *ni >= 0 && *nj >= 0 && *ni < self.side && *nj < self.side)
                .map(|(ni, nj)| (nj * self.side + ni) as usize)
                .filter(|next| self.cost[*next] < self.cost[index])
                .min_by_key(|next| (self.cost[*next], *next))?;
            let diagonal = next as i32 % self.side != i && next as i32 / self.side != j;
            walked += i64::from(if diagonal { DIAGONAL } else { STRAIGHT });
            index = next;
        }
        Some(self.center(index))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Travel {
    target: Option<Point>,
    built_ms: u32,
    field: Field,
}

impl Travel {
    pub fn path_length(&mut self, memory: &MapMemory, from: Point, to: Point, now_ms: u32) -> Option<i32> {
        let stale = now_ms >= self.built_ms + REFRESH_MS;
        if self.target != Some(to) || stale || self.field.cost.is_empty() {
            self.field = Field::toward(memory, to, &[]);
            self.target = Some(to);
            self.built_ms = now_ms;
        }
        self.field.cost(from).map(|cost| cost as i32)
    }

    pub fn travel_ms(&mut self, memory: &MapMemory, from: Point, to: Point, speed: u32, now_ms: u32) -> Option<u32> {
        let length = self.path_length(memory, from, to, now_ms)?;
        Some((i64::from(length) * 1000 / i64::from(speed.max(1))) as u32)
    }
}
