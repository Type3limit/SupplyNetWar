use crate::grid::Point;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Perimeter {
    pub center: Point,
    pub half: i32,
}

impl Perimeter {
    pub const fn length(self) -> i64 {
        8 * self.half as i64
    }

    fn corners(self) -> (i32, i32, i32, i32) {
        (self.center.x - self.half, self.center.y - self.half, self.center.x + self.half, self.center.y + self.half)
    }

    pub fn at(self, position: i64) -> Point {
        let (x0, y0, x1, y1) = self.corners();
        let side = 2 * i64::from(self.half);
        let s = position.rem_euclid(self.length());
        let offset = |base: i64| (s - base) as i32;
        if s < side {
            Point::new(x0 + offset(0), y0)
        } else if s < 2 * side {
            Point::new(x1, y0 + offset(side))
        } else if s < 3 * side {
            Point::new(x1 - offset(2 * side), y1)
        } else {
            Point::new(x0, y1 - offset(3 * side))
        }
    }

    pub fn position_of(self, point: Point) -> i64 {
        let (x0, y0, x1, y1) = self.corners();
        let side = 2 * i64::from(self.half);
        if point.y == y0 && point.x < x1 {
            i64::from(point.x - x0)
        } else if point.x == x1 && point.y < y1 {
            side + i64::from(point.y - y0)
        } else if point.y == y1 && point.x > x0 {
            2 * side + i64::from(x1 - point.x)
        } else {
            3 * side + i64::from(y1 - point.y)
        }
    }

    pub fn nearest(self, point: Point) -> Point {
        let (x0, y0, x1, y1) = self.corners();
        let clamped = Point::new(point.x.clamp(x0, x1), point.y.clamp(y0, y1));
        if clamped != point {
            return clamped;
        }
        let candidates = [
            (point.y - y0, Point::new(point.x, y0)),
            (y1 - point.y, Point::new(point.x, y1)),
            (point.x - x0, Point::new(x0, point.y)),
            (x1 - point.x, Point::new(x1, point.y)),
        ];
        let mut best = candidates[0];
        for candidate in &candidates[1..] {
            if (candidate.0, candidate.1.y, candidate.1.x) < (best.0, best.1.y, best.1.x) {
                best = *candidate;
            }
        }
        best.1
    }

    pub fn walk(self, from: Point, spacing: i32) -> impl Iterator<Item = Point> {
        let start = self.position_of(self.nearest(from));
        let spacing = i64::from(spacing.max(1));
        let count = (self.length() + spacing - 1) / spacing;
        (0..count).map(move |step| self.at(start + step * spacing))
    }
}
