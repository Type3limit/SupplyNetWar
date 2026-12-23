use snw_protocol::{COORDS_PER_CELL, Point};

pub const CELL: i32 = COORDS_PER_CELL;
pub const DIRECTIONS: usize = 64;
const UNIT: i64 = 1000;
const TAU_MILLI: i64 = 6283;

// Why: 陪练的库禁用浮点数，方向只能查表；64 个方向的角度误差在 3 度以内，离出生环 100 多格时偏差不超过 6 格。
#[rustfmt::skip]
const COMPASS: [(i32, i32); DIRECTIONS] = [
    (1000, 0), (995, 98), (981, 195), (957, 290), (924, 383), (882, 471), (831, 556), (773, 634),
    (707, 707), (634, 773), (556, 831), (471, 882), (383, 924), (290, 957), (195, 981), (98, 995),
    (0, 1000), (-98, 995), (-195, 981), (-290, 957), (-383, 924), (-471, 882), (-556, 831), (-634, 773),
    (-707, 707), (-773, 634), (-831, 556), (-882, 471), (-924, 383), (-957, 290), (-981, 195), (-995, 98),
    (-1000, 0), (-995, -98), (-981, -195), (-957, -290), (-924, -383), (-882, -471), (-831, -556), (-773, -634),
    (-707, -707), (-634, -773), (-556, -831), (-471, -882), (-383, -924), (-290, -957), (-195, -981), (-98, -995),
    (0, -1000), (98, -995), (195, -981), (290, -957), (383, -924), (471, -882), (556, -831), (634, -773),
    (707, -707), (773, -634), (831, -556), (882, -471), (924, -383), (957, -290), (981, -195), (995, -98),
];

pub const fn cells(count: i32) -> i32 {
    count * CELL
}

pub fn d2(a: Point, b: Point) -> i64 {
    let (dx, dy) = (i64::from(a.x - b.x), i64::from(a.y - b.y));
    dx * dx + dy * dy
}

pub fn within(a: Point, b: Point, reach: i32) -> bool {
    d2(a, b) <= i64::from(reach) * i64::from(reach)
}

pub fn isqrt(value: i64) -> i64 {
    if value <= 0 {
        return 0;
    }
    let (mut root, mut next) = (value, (value + 1) / 2);
    while next < root {
        root = next;
        next = (root + value / root) / 2;
    }
    root
}

pub fn distance(a: Point, b: Point) -> i32 {
    isqrt(d2(a, b)) as i32
}

pub fn toward(from: Point, to: Point, length: i32) -> Point {
    let span = isqrt(d2(from, to));
    if span == 0 {
        return from;
    }
    let scale = |delta: i32| (i64::from(delta) * i64::from(length) / span) as i32;
    Point::new(from.x + scale(to.x - from.x), from.y + scale(to.y - from.y))
}

pub fn heading(from: Point, to: Point) -> usize {
    let (dx, dy) = (i64::from(to.x - from.x), i64::from(to.y - from.y));
    let mut best = (i64::MIN, 0);
    for (index, (cos, sin)) in COMPASS.iter().enumerate() {
        let dot = dx * i64::from(*cos) + dy * i64::from(*sin);
        if dot > best.0 {
            best = (dot, index);
        }
    }
    best.1
}

pub fn turn(direction: usize, steps: i32) -> usize {
    (direction as i32 + steps).rem_euclid(DIRECTIONS as i32) as usize
}

pub fn circumference(radius: i32) -> i32 {
    (i64::from(radius) * TAU_MILLI / UNIT) as i32
}

pub fn on_circle(center: Point, radius: i32, direction: usize) -> Point {
    let (cos, sin) = COMPASS[direction % DIRECTIONS];
    let scale = |unit: i32| (i64::from(radius) * i64::from(unit) / UNIT) as i32;
    Point::new(center.x + scale(cos), center.y + scale(sin))
}

pub fn centroid(points: impl Iterator<Item = Point>) -> Option<Point> {
    let (mut sx, mut sy, mut count) = (0_i64, 0_i64, 0_i64);
    for point in points {
        sx += i64::from(point.x);
        sy += i64::from(point.y);
        count += 1;
    }
    (count > 0).then(|| Point::new((sx / count) as i32, (sy / count) as i32))
}

// 最近的格角；正好在两个格角正中间时取靠近 home 的那个。
pub fn snap(point: Point, home: Point) -> Point {
    let nearest = |v: i32, home: i32| (v + CELL / 2 - i32::from(home < v)).div_euclid(CELL) * CELL;
    Point::new(nearest(point.x, home.x), nearest(point.y, home.y))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
}

impl Rect {
    pub fn around(center: Point, half: i32) -> Rect {
        Rect { x0: center.x - half, y0: center.y - half, x1: center.x + half, y1: center.y + half }
    }

    pub fn overlaps(self, other: Rect) -> bool {
        self.x0 < other.x1 && other.x0 < self.x1 && self.y0 < other.y1 && other.y0 < self.y1
    }

    pub fn touches_circle(self, center: Point, radius: i32) -> bool {
        let gx = i64::from(center.x - center.x.clamp(self.x0, self.x1));
        let gy = i64::from(center.y - center.y.clamp(self.y0, self.y1));
        gx * gx + gy * gy < i64::from(radius) * i64::from(radius)
    }
}

pub fn gap_to_rect(center: Point, radius: i32, rect: Rect) -> i32 {
    let dx = i64::from((rect.x0 - center.x).max(center.x - rect.x1).max(0));
    let dy = i64::from((rect.y0 - center.y).max(center.y - rect.y1).max(0));
    isqrt(dx * dx + dy * dy) as i32 - radius
}

pub fn away(from: Point, threat: Point, length: i32) -> Point {
    if from == threat {
        return from;
    }
    toward(from, threat, -length)
}
