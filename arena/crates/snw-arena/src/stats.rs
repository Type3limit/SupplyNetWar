const Z95: f64 = 1.96;

pub fn pct(part: f64, whole: f64) -> f64 {
    if whole > 0.0 { 100.0 * part / whole } else { 0.0 }
}

pub fn wilson(points: f64, count: f64) -> (f64, f64) {
    if count <= 0.0 {
        return (0.0, 100.0);
    }
    let p = points / count;
    let z2 = Z95 * Z95;
    let denominator = 1.0 + z2 / count;
    let center = (p + z2 / (2.0 * count)) / denominator;
    let half = Z95 * (p * (1.0 - p) / count + z2 / (4.0 * count * count)).sqrt() / denominator;
    (100.0 * (center - half).max(0.0), 100.0 * (center + half).min(1.0))
}

pub fn median(values: &mut [u64]) -> u64 {
    if values.is_empty() {
        return 0;
    }
    values.sort_unstable();
    let middle = values.len() / 2;
    if values.len() % 2 == 1 { values[middle] } else { (values[middle - 1] + values[middle]) / 2 }
}

pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed ^ 0x6A09_E667_F3BC_C908)
    }

    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut value = self.0;
        value = (value ^ (value >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        value ^ (value >> 31)
    }

    pub fn below(&mut self, bound: u64) -> u64 {
        if bound == 0 { 0 } else { self.next() % bound }
    }

    pub fn between(&mut self, low: i64, high: i64) -> i64 {
        low + self.below((high - low + 1).max(1) as u64) as i64
    }
}

pub fn percentile(values: &mut [f64], fraction: f64) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(f64::total_cmp);
    let index = ((values.len() - 1) as f64 * fraction).round() as usize;
    values[index.min(values.len() - 1)]
}

fn normalize(logits: &mut [f64]) {
    let top = logits.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let total: f64 = logits.iter().map(|value| (value - top).exp()).sum();
    let shift = top + total.ln();
    for value in logits.iter_mut() {
        *value -= shift;
    }
}

fn weights(logits: &[f64]) -> Vec<f64> {
    logits.iter().map(|value| value.exp()).collect()
}

fn times(matrix: &[Vec<f64>], vector: &[f64]) -> Vec<f64> {
    matrix.iter().map(|row| row.iter().zip(vector).map(|(a, b)| a * b).sum()).collect()
}

fn times_transposed(matrix: &[Vec<f64>], vector: &[f64]) -> Vec<f64> {
    (0..vector.len()).map(|column| matrix.iter().zip(vector).map(|(row, weight)| row[column] * weight).sum()).collect()
}

fn step(logits: &[f64], gain: &[f64], eta: f64, tau: f64) -> Vec<f64> {
    let mut next: Vec<f64> =
        logits.iter().zip(gain).map(|(logit, gain)| (1.0 - eta * tau) * logit + eta * gain).collect();
    normalize(&mut next);
    next
}

const TEMPERATURES: [f64; 4] = [1e-1, 1e-2, 1e-3, 1e-4];
const MAX_STEPS: usize = 200_000;
const SETTLED: f64 = 1e-12;

// Why: 《数值调优标准》A3 要求均衡不唯一时取熵最大的那个。给双方加熵正则后均衡唯一，正则系数逐级减小时
// 正则化的解收敛到熵最大的均衡；每一级用带预测步的乘性更新求解，它对正则化的零和博弈线性收敛。
pub fn equilibrium(payoff: &[Vec<f64>]) -> Vec<f64> {
    let count = payoff.len();
    if count == 0 {
        return Vec::new();
    }
    let norm = payoff.iter().map(|row| row.iter().map(|value| value.abs()).sum::<f64>()).fold(0.0, f64::max).max(1e-9);
    let mut row = vec![-(count as f64).ln(); count];
    let mut column = row.clone();
    for tau in TEMPERATURES {
        let eta = 1.0 / (tau + norm);
        for _ in 0..MAX_STEPS {
            let (x, y) = (weights(&row), weights(&column));
            let row_bar = step(&row, &times(payoff, &y), eta, tau);
            let column_gain: Vec<f64> = times_transposed(payoff, &x).iter().map(|value| -value).collect();
            let column_bar = step(&column, &column_gain, eta, tau);
            let next_row = step(&row, &times(payoff, &weights(&column_bar)), eta, tau);
            let column_gain: Vec<f64> =
                times_transposed(payoff, &weights(&row_bar)).iter().map(|value| -value).collect();
            let next_column = step(&column, &column_gain, eta, tau);
            let change = weights(&next_row).iter().zip(&x).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
            row = next_row;
            column = next_column;
            if change < SETTLED {
                break;
            }
        }
    }
    weights(&row)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rock_paper_scissors_has_the_uniform_equilibrium() {
        let payoff = vec![vec![0.0, -0.2, 0.2], vec![0.2, 0.0, -0.2], vec![-0.2, 0.2, 0.0]];
        for weight in equilibrium(&payoff) {
            assert!((weight - 1.0 / 3.0).abs() < 1e-3, "{weight}");
        }
    }

    #[test]
    fn a_dominant_strategy_takes_all_the_weight() {
        let payoff = vec![vec![0.0, 0.1, 0.2], vec![-0.1, 0.0, 0.1], vec![-0.2, -0.1, 0.0]];
        let weights = equilibrium(&payoff);
        assert!(weights[0] > 0.99, "{weights:?}");
    }

    #[test]
    fn ties_between_equilibria_go_to_the_highest_entropy() {
        let payoff = vec![vec![0.0, 0.0], vec![0.0, 0.0]];
        let weights = equilibrium(&payoff);
        assert!((weights[0] - 0.5).abs() < 1e-6, "{weights:?}");
    }
}
