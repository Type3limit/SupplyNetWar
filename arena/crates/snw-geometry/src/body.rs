use crate::grid::Point;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Body {
    pub center: Point,
    pub half: i32,
    pub radius: i32,
}

impl Body {
    pub const fn circle(center: Point, radius: i32) -> Body {
        Body { center, half: 0, radius }
    }

    pub const fn square(center: Point, half: i32) -> Body {
        Body { center, half, radius: 0 }
    }

    pub const fn extent(self) -> i32 {
        self.half + self.radius
    }
}

fn gap(delta: i32, halves: i32) -> i64 {
    (i64::from(delta.unsigned_abs()) - i64::from(halves)).max(0)
}

pub fn core_gap_d2(a: Body, b: Body) -> i64 {
    let halves = a.half + b.half;
    let gx = gap(a.center.x - b.center.x, halves);
    let gy = gap(a.center.y - b.center.y, halves);
    gx * gx + gy * gy
}

pub fn edge_within(a: Body, b: Body, range: u32) -> bool {
    let reach = i64::from(range) + i64::from(a.radius) + i64::from(b.radius);
    core_gap_d2(a, b) <= reach * reach
}

pub fn edge_beyond(a: Body, b: Body, range: u32) -> bool {
    !edge_within(a, b, range)
}

pub fn point_within(point: Point, body: Body, range: u32) -> bool {
    edge_within(Body::circle(point, 0), body, range)
}

pub fn overlaps(a: Body, b: Body) -> bool {
    let radii = i64::from(a.radius) + i64::from(b.radius);
    if radii == 0 {
        let halves = a.half + b.half;
        return (a.center.x - b.center.x).abs() < halves && (a.center.y - b.center.y).abs() < halves;
    }
    core_gap_d2(a, b) < radii * radii
}
