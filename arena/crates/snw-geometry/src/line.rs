use crate::grid::{CELL, Point};
use crate::passability::{Passability, Tread};

fn floor_div(numerator: i64, denominator: i64) -> i64 {
    numerator.div_euclid(denominator)
}

fn ceil_div(numerator: i64, denominator: i64) -> i64 {
    -(-numerator).div_euclid(denominator)
}

fn sorted(from: Point, to: Point) -> (i64, i64, i64, i64) {
    let (a, b) = if (from.x, from.y) <= (to.x, to.y) { (from, to) } else { (to, from) };
    (i64::from(a.x), i64::from(a.y), i64::from(b.x), i64::from(b.y))
}

fn rows_touched(i: i64, low: (i64, i64), high: (i64, i64), accept: &impl Fn(i32, i32) -> bool) -> bool {
    let cell = i64::from(CELL);
    let first = ceil_div(low.0, low.1 * cell) - 1;
    let last = floor_div(high.0, high.1 * cell);
    (first..=last).all(|j| accept(i as i32, j as i32))
}

// Why: 《引擎实现说明》6.3 的“线段经过的格子”包括只擦过一个角的，所以按闭区间取每一列里的行。
fn touched_all(from: Point, to: Point, accept: impl Fn(i32, i32) -> bool) -> bool {
    let (ax, ay, bx, by) = sorted(from, to);
    let cell = i64::from(CELL);
    let first_column = ceil_div(ax, cell) - 1;
    let last_column = floor_div(bx, cell);
    if ax == bx {
        let (low, high) = (ay.min(by), ay.max(by));
        return (first_column..=last_column).all(|i| rows_touched(i, (low, 1), (high, 1), &accept));
    }
    let dx = bx - ax;
    let dy = by - ay;
    let y_at = |x: i64| ay * dx + (x - ax) * dy;
    (first_column..=last_column).all(|i| {
        let left = ax.max(i * cell);
        let right = bx.min((i + 1) * cell);
        let (y_left, y_right) = (y_at(left), y_at(right));
        rows_touched(i, (y_left.min(y_right), dx), (y_left.max(y_right), dx), &accept)
    })
}

pub fn segment_clear(pass: &Passability, class: usize, from: Point, to: Point) -> bool {
    touched_all(from, to, |i, j| pass.passable(class, i, j))
}

// Why: 《引擎实现说明》6.3：两端都不在河谷时不许抄近路踏进河谷，否则单位会放着浅滩不走；河谷不减速的单位不受这一条限制。
pub fn segment_walkable(pass: &Passability, class: usize, from: Point, to: Point) -> bool {
    let ((fi, fj), (ti, tj)) = (from.cell(), to.cell());
    let wade = pass.tread(class) != Tread::Wade || pass.is_river(fi, fj) || pass.is_river(ti, tj);
    touched_all(from, to, |i, j| pass.passable(class, i, j) && (wade || !pass.is_river(i, j)))
}

fn axis_enters(fixed: i64, low: i64, high: i64, blocked: impl Fn(i64, i64) -> bool) -> bool {
    let cell = i64::from(CELL);
    let across = floor_div(fixed, cell);
    let on_line = fixed.rem_euclid(cell) == 0;
    (floor_div(low, cell)..ceil_div(high, cell)).any(|along| {
        if on_line { blocked(along, across - 1) && blocked(along, across) } else { blocked(along, across) }
    })
}

// Why: 规则 4.1：线段只有经过岩壁的内部才算穿过。沿格线的线段要两侧都是岩壁；斜线经过的公共边和角一定挨着某个格子的内部，只看开区间里经过的格子就够了。
pub fn segment_enters(from: Point, to: Point, blocked: impl Fn(i32, i32) -> bool) -> bool {
    let (ax, ay, bx, by) = sorted(from, to);
    if ax == bx {
        return axis_enters(ax, ay.min(by), ay.max(by), |row, column| blocked(column as i32, row as i32));
    }
    if ay == by {
        return axis_enters(ay, ax, bx, |column, row| blocked(column as i32, row as i32));
    }
    let cell = i64::from(CELL);
    let dx = bx - ax;
    let dy = by - ay;
    let scaled_y = |x: i64| ay * dx + (x - ax) * dy;
    (floor_div(ax, cell)..ceil_div(bx, cell)).any(|i| {
        let left = ax.max(i * cell);
        let right = bx.min((i + 1) * cell);
        let (p, q) = (scaled_y(left).min(scaled_y(right)), scaled_y(left).max(scaled_y(right)));
        left < right && (floor_div(p, cell * dx)..ceil_div(q, cell * dx)).any(|j| blocked(i as i32, j as i32))
    })
}
