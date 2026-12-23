use crate::grid::Grid;

// 一行里连续看得见的格子：行号、第一列、最后一列。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Run {
    pub j: i32,
    pub first: i32,
    pub last: i32,
}

// Why: 规则 14.1：两格之间的连线取格子中心，经过别的岩壁格的内部就算挡住。gap 记每格到最近的遮挡格隔几格，空旷的地方可以一次跳过好几格。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sightlines {
    grid: Grid,
    gap: Vec<u8>,
}

impl Sightlines {
    pub fn new(grid: Grid, opaque: &[bool]) -> Sightlines {
        let mut gap: Vec<u8> = opaque.iter().map(|hit| if *hit { 0 } else { u8::MAX }).collect();
        for forward in [true, false] {
            let way = if forward { -1 } else { 1 };
            for step in 0..grid.cells() {
                let index = if forward { step } else { grid.cells() - 1 - step };
                let (i, j) = grid.cell(index);
                for (di, dj) in [(way, 0), (-1, way), (0, way), (1, way)] {
                    if grid.contains(i + di, j + dj) {
                        gap[index] = gap[index].min(gap[grid.index(i + di, j + dj)].saturating_add(1));
                    }
                }
            }
        }
        Sightlines { grid, gap }
    }

    pub fn is_opaque(&self, i: i32, j: i32) -> bool {
        self.grid.contains(i, j) && self.gap[self.grid.index(i, j)] == 0
    }

    pub fn open_around(&self, (i, j): (i32, i32), cells: i32) -> bool {
        self.grid.contains(i, j) && i32::from(self.gap[self.grid.index(i, j)]) > cells
    }

    // 两端自己那一格不算遮挡；两个方向查出来的结果相同。
    pub fn clear(&self, from: (i32, i32), to: (i32, i32)) -> bool {
        let (dx, dy) = (to.0 - from.0, to.1 - from.1);
        let steep = dy.abs() > dx.abs();
        let (long, short) = if steep { (dy.abs(), dx.abs()) } else { (dx.abs(), dy.abs()) };
        let (ux, uy) = (dx.signum(), dy.signum());
        let gap = |along: i32, across: i32| {
            let (i, j) = if steep { (across * ux, along * uy) } else { (along * ux, across * uy) };
            let (i, j) = (from.0 + i, from.1 + j);
            if self.grid.contains(i, j) { i32::from(self.gap[self.grid.index(i, j)]) } else { 1 }
        };
        let mut along = 1;
        while along < long {
            let first = ((2 * along - 1) * short - long).div_euclid(2 * long) + 1;
            let last = -(-((2 * along + 1) * short + long)).div_euclid(2 * long) - 1;
            let room = gap(along, first);
            if room == 0 || (first < last && gap(along, last) == 0) {
                return false;
            }
            along += (room - 1).max(1);
        }
        true
    }

    // 从一格看出去，周围 reach 格的方块里看得见的格子；岩壁格本身总看得见。
    pub fn view(&self, from: (i32, i32), reach: i32) -> Vec<Run> {
        let last_cell = self.grid.side - 1;
        let mut runs: Vec<Run> = Vec::new();
        for j in (from.1 - reach).max(0)..=(from.1 + reach).min(last_cell) {
            let mut open: Option<Run> = None;
            for i in (from.0 - reach).max(0)..=(from.0 + reach).min(last_cell) {
                if self.is_opaque(i, j) || self.clear(from, (i, j)) {
                    let run = open.get_or_insert(Run { j, first: i, last: i });
                    run.last = i;
                } else {
                    runs.extend(open.take());
                }
            }
            runs.extend(open);
        }
        runs
    }
}
