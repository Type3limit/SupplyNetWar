use crate::fixed::{isqrt, scale_away_from_zero};
use crate::grid::{CELL, Point};
use crate::passability::Passability;

const ROUNDS: usize = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Square {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
}

impl Square {
    pub const fn cell(i: i32, j: i32) -> Square {
        Square { x0: i * CELL, y0: j * CELL, x1: (i + 1) * CELL, y1: (j + 1) * CELL }
    }

    pub const fn around(center: Point, half: i32) -> Square {
        Square { x0: center.x - half, y0: center.y - half, x1: center.x + half, y1: center.y + half }
    }

    fn gap(self, center: Point) -> (i64, i64) {
        let nearest_x = center.x.clamp(self.x0, self.x1);
        let nearest_y = center.y.clamp(self.y0, self.y1);
        (i64::from(center.x - nearest_x), i64::from(center.y - nearest_y))
    }

    pub fn hit_by(self, center: Point, radius: i32) -> bool {
        let (gx, gy) = self.gap(center);
        gx * gx + gy * gy < i64::from(radius) * i64::from(radius)
    }
}

pub fn circle_hits_cell(center: Point, radius: i32, i: i32, j: i32) -> bool {
    Square::cell(i, j).hit_by(center, radius)
}

pub fn push_out_of(center: Point, radius: i32, square: Square) -> Point {
    let (gx, gy) = square.gap(center);
    if gx != 0 || gy != 0 {
        let length = isqrt(gx * gx + gy * gy);
        let (px, py) = scale_away_from_zero(gx, gy, i64::from(radius) - length);
        return center.offset(px, py);
    }
    let moves = [
        (center.x - square.x0 + radius, Point::new(square.x0 - radius, center.y)),
        (square.x1 - center.x + radius, Point::new(square.x1 + radius, center.y)),
        (center.y - square.y0 + radius, Point::new(center.x, square.y0 - radius)),
        (square.y1 - center.y + radius, Point::new(center.x, square.y1 + radius)),
    ];
    let mut best = moves[0];
    for candidate in &moves[1..] {
        if candidate.0 < best.0 {
            best = *candidate;
        }
    }
    best.1
}

fn cell_range(center: Point, radius: i32) -> (i32, i32, i32, i32) {
    (
        (center.x - radius).div_euclid(CELL),
        (center.y - radius).div_euclid(CELL),
        (center.x + radius).div_euclid(CELL),
        (center.y + radius).div_euclid(CELL),
    )
}

pub fn touches_blocked(pass: &Passability, center: Point, radius: i32) -> bool {
    let (i0, j0, i1, j1) = cell_range(center, radius);
    (j0..=j1).any(|j| (i0..=i1).any(|i| pass.is_blocked(i, j) && circle_hits_cell(center, radius, i, j)))
}

// Why: 一轮里没有推出时，之后的轮次和最后的检查扫的是同一个包围盒和圆心，结果必然是原地且不接触岩壁。
pub fn slide(pass: &Passability, start: Point, radius: i32) -> Option<Point> {
    let mut center = start;
    for _ in 0..ROUNDS {
        let (i0, j0, i1, j1) = cell_range(center, radius);
        let mut pushed = false;
        for j in j0..=j1 {
            for i in i0..=i1 {
                if pass.is_blocked(i, j) && circle_hits_cell(center, radius, i, j) {
                    center = push_out_of(center, radius, Square::cell(i, j));
                    pushed = true;
                }
            }
        }
        if !pushed {
            return Some(center);
        }
    }
    (!touches_blocked(pass, center, radius)).then_some(center)
}
