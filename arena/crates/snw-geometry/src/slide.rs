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

    // 圆心斜对着格子，离它最近的是一个角。
    fn faces_corner(self, center: Point) -> bool {
        let (gx, gy) = self.gap(center);
        gx != 0 && gy != 0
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

pub fn touches_blocked(pass: &Passability, class: usize, center: Point) -> bool {
    let radius = pass.class_radius(class);
    let (i0, j0, i1, j1) = cell_range(center, radius);
    (j0..=j1).any(|j| (i0..=i1).any(|i| pass.blocks(class, i, j) && circle_hits_cell(center, radius, i, j)))
}

// Why: 贴墙走时圆会同时碰到前面那一格的角。按格子顺序处理，往西往北走时先碰到的是角，每一步都被顶回来一截；先离开正对着的墙面就碰不到角了，往哪边走都一样快。
// Why: 一轮里没有推出时，之后的轮次和最后的检查扫的是同一个包围盒和圆心，结果必然是原地且不接触岩壁。
pub fn slide(pass: &Passability, class: usize, start: Point, walls_first: bool) -> Option<Point> {
    let radius = pass.class_radius(class);
    let sweeps: &[Option<bool>] = if walls_first { &[Some(false), Some(true)] } else { &[None] };
    let mut center = start;
    for _ in 0..ROUNDS {
        let (i0, j0, i1, j1) = cell_range(center, radius);
        let mut pushed = false;
        for corners in sweeps {
            for (i, j) in (j0..=j1).flat_map(|j| (i0..=i1).map(move |i| (i, j))) {
                let cell = Square::cell(i, j);
                if pass.blocks(class, i, j)
                    && corners.is_none_or(|corners| cell.faces_corner(center) == corners)
                    && cell.hit_by(center, radius)
                {
                    center = push_out_of(center, radius, cell);
                    pushed = true;
                }
            }
        }
        if !pushed {
            return Some(center);
        }
    }
    (!touches_blocked(pass, class, center)).then_some(center)
}
