pub fn isqrt(value: i64) -> i64 {
    if value <= 0 {
        return 0;
    }
    (value as u64).isqrt() as i64
}

pub fn isqrt_ceil(value: i64) -> i64 {
    let root = isqrt(value);
    if root * root == value { root } else { root + 1 }
}

// Why: dividing by the ceiling root keeps a scaled step no longer than the target length.
pub fn scale_toward_zero(dx: i64, dy: i64, target: i64) -> (i32, i32) {
    let length = isqrt_ceil(dx * dx + dy * dy);
    if length == 0 {
        return (0, 0);
    }
    ((dx * target / length) as i32, (dy * target / length) as i32)
}

fn div_away_from_zero(numerator: i64, denominator: i64) -> i64 {
    let quotient = numerator / denominator;
    if numerator % denominator == 0 { quotient } else { quotient + numerator.signum() }
}

// Why: dividing by the floor root keeps a push at least as long as the target length.
pub fn scale_away_from_zero(dx: i64, dy: i64, target: i64) -> (i32, i32) {
    let length = isqrt(dx * dx + dy * dy);
    if length == 0 {
        return (0, 0);
    }
    (div_away_from_zero(dx * target, length) as i32, div_away_from_zero(dy * target, length) as i32)
}

pub fn octile(di: i32, dj: i32) -> u32 {
    let (a, b) = (di.unsigned_abs(), dj.unsigned_abs());
    1000 * a.max(b) + 414 * a.min(b)
}
