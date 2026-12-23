use std::collections::BTreeMap;
use std::time::Instant;

use serde::Serialize;
use snw_bots::{BotEntry, Role};
use snw_protocol::{Rules, UnitKind};

use crate::batch::{Builtin, EntrantReport, GameRecord, Played, SeatTally, duel, endings, entrant_report, unit_title};
use crate::ladder::{LadderOptions, LadderReport, run_ladder};
use crate::pool;
use crate::search::{Overrides, SearchOptions, SearchReport, Start, defaults, search};
use crate::stats::{Rng, equilibrium, pct, percentile, wilson};
use crate::units::{ARMED, MAINSTAY, U1Report, u1};

// Why: 门槛全部照抄《数值调优标准》第 6 节；评估档位和局数见第 5 节。
const A1: Band = Band { target: (35.0, 65.0), floor: (30.0, 70.0) };
const A2: Band = Band { target: (45.0, 55.0), floor: (42.0, 58.0) };
const A4_EDGE_PCT: f64 = 55.0;
const A5_TARGET_PCT: f64 = 45.0;
const A5_FLOOR_PCT: f64 = 40.0;
const A3_TARGET_PCT: f64 = 35.0;
const A3_FLOOR_PCT: f64 = 50.0;
const A3_SUPPORT_PCT: f64 = 5.0;
const A3_SUPPORT_COUNT: usize = 4;
const BOOTSTRAP: usize = 200;
const W1: Band = Band { target: (30.0, 55.0), floor: (25.0, 60.0) };
const W2: Band = Band { target: (35.0, 60.0), floor: (30.0, 65.0) };
const W3: Band = Band { target: (0.0, 5.0), floor: (0.0, 10.0) };
const W4: Band = Band { target: (0.0, 1.0), floor: (0.0, 3.0) };
const W5: Band = Band { target: (40.0, 75.0), floor: (30.0, 90.0) };
const W6: Band = Band { target: (0.0, 5.0), floor: (0.0, 10.0) };
const W6_RUSH: Band = Band { target: (0.0, 5.0), floor: (0.0, 15.0) };
const W6_SHORT_PERMILLE: u64 = 150;
const W6_RUSH_PERMILLE: u64 = 80;
const U2_SHARE_PCT: f64 = 10.0;
const U2_STYLES: usize = 2;
const U2_CAP_PCT: f64 = 60.0;
const S5_TARGET: f64 = 3.0;
const S5_FLOOR: f64 = 1.0;
const P1_TARGET_PTS: f64 = 2.0;
const P1_FLOOR_PTS: f64 = 4.0;
const P2_TARGET_PTS: f64 = 10.0;
const P2_FLOOR_PTS: f64 = 15.0;
const P7_GAP_PTS: f64 = 10.0;
const P7_TARGET_PCT: f64 = 50.0;
const P7_FLOOR_PCT: f64 = 100.0 / 3.0;
const CONVERGED_PTS: f64 = 3.0;
const VIOLATION_LIMIT_PCT: f64 = 5.0;
const GAME_BUDGET_MS: f64 = 2000.0;
const RUSH: &str = "b1_rush";
const P1_STYLES: [&str; 3] = ["b0_balanced", "b1_rush", "b3_hold"];
const WARM_CANDIDATES: usize = 16;
const WARM_ROUNDS: u32 = 4;
const SEARCH_MAPS: u64 = 100;
const MATRIX_SEEDS: u64 = 0;
const P1_SEEDS: u64 = 20_000;
const LADDER_SEEDS: u64 = 40_000;
const SEARCH_SEEDS: u64 = 100_000;
const CHECK_SEEDS: u64 = 200_000;

#[derive(Clone, Copy)]
struct Band {
    target: (f64, f64),
    floor: (f64, f64),
}

impl Band {
    fn judge(&self, point: f64, low: f64, high: f64) -> Status {
        let inside = |range: (f64, f64), value: f64| value >= range.0 && value <= range.1;
        if !inside(self.floor, point) {
            Status::Crossed
        } else if inside(self.target, point) && inside(self.floor, low) && inside(self.floor, high) {
            Status::Met
        } else {
            Status::Missed
        }
    }

    fn text(&self) -> (String, String) {
        (range_text(self.target), range_text(self.floor))
    }
}

fn range_text(range: (f64, f64)) -> String {
    if range.0 <= 0.0 { format!("不超过 {:.0}%", range.1) } else { format!("{:.0}% 到 {:.0}%", range.0, range.1) }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Met,
    Missed,
    Crossed,
    Skipped,
}

impl Status {
    fn text(self) -> &'static str {
        match self {
            Status::Met => "达标",
            Status::Missed => "未达标",
            Status::Crossed => "越过硬线",
            Status::Skipped => "未测",
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Metric {
    pub code: &'static str,
    pub name: &'static str,
    pub value: String,
    pub target: String,
    pub floor: String,
    pub status: Status,
    pub detail: Vec<String>,
}

pub struct TuneOptions {
    pub rules: Rules,
    pub ruleset: String,
    pub start: Option<Start>,
    pub warm: BTreeMap<String, Overrides>,
    pub games: u32,
    pub ladder_games: u32,
    pub p1_games: u32,
    pub u1_per_side: u32,
    pub check_games: u32,
    pub candidates: usize,
    pub rounds: u32,
    pub seed: u64,
    pub jobs: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct Check {
    pub bot: &'static str,
    pub first: Overrides,
    pub second: Overrides,
    pub first_pct: f64,
    pub second_pct: f64,
    pub games: u32,
    pub gap_pts: f64,
    pub converged: bool,
    pub retried: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Cell {
    pub first: &'static str,
    pub second: &'static str,
    pub games: u32,
    pub score_pct: f64,
    pub low_pct: f64,
    pub high_pct: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Weight {
    pub style: &'static str,
    pub point_pct: f64,
    pub median_pct: f64,
    pub low_pct: f64,
    pub high_pct: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct StyleReport {
    pub style: &'static str,
    pub code: &'static str,
    pub constraint: &'static str,
    pub params: Overrides,
    pub average_pct: f64,
    pub against_mix_pct: f64,
    pub play: EntrantReport,
    pub buckets: Buckets,
}

#[derive(Serialize)]
pub struct TuneReport {
    pub rules_version: String,
    pub ruleset: String,
    pub seed: u64,
    pub jobs: usize,
    pub elapsed_s: u64,
    pub games_total: u32,
    pub game_ms: f64,
    pub search_games: u32,
    pub searches: Vec<SearchReport>,
    pub checks: Vec<Check>,
    pub styles: Vec<StyleReport>,
    pub matrix: Vec<Cell>,
    pub weights: Vec<Weight>,
    pub metrics: Vec<Metric>,
    pub ladder: LadderReport,
    pub u1: U1Report,
    pub p1_buckets: Buckets,
    pub seeds: Vec<(&'static str, u64, u64)>,
    pub skipped: Vec<(&'static str, &'static str)>,
}

fn styles() -> Vec<&'static BotEntry> {
    snw_bots::catalog().iter().filter(|entry| matches!(entry.info.role, Role::Benchmark { .. })).collect()
}

fn lineup(styles: &[&'static BotEntry], params: &BTreeMap<&'static str, Overrides>) -> Vec<Builtin> {
    styles.iter().map(|entry| Builtin::new(entry, params[entry.info.name].clone())).collect()
}

fn games_against(
    options: &TuneOptions,
    me: &Builtin,
    pool: &[Builtin],
    games: u32,
    first_seed: u64,
) -> Result<Vec<Played>, String> {
    let maps = (games / pool.len().max(1) as u32 / 2).max(1);
    let jobs: Vec<(usize, u64, u32)> = (0..pool.len())
        .flat_map(|opponent| {
            (0..u64::from(maps)).flat_map(move |map| (0..2).map(move |rotation| (opponent, first_seed + map, rotation)))
        })
        .collect();
    pool::run_all(options.jobs, jobs.len(), |index| {
        let (opponent, seed, rotation) = jobs[index];
        duel(&options.rules, me, &pool[opponent], seed, rotation)
    })?
    .into_iter()
    .collect()
}

fn average_points(played: &[Played]) -> f64 {
    pct(played.iter().map(|game| game.record.scores[0]).sum(), played.len() as f64)
}

// Why: 《数值调优标准》第 4 节：从头搜两轮，第一轮每个脚本搜一遍，第二轮用不同的种子搜两遍并做收敛检查，
// 两遍的最优参数各和对手池打满检查局数，平均胜率相差超过 3 个百分点就把候选数加倍重搜。
// 每次搜索的候选 0 是起点：第一轮是默认参数，第二轮是第一轮的最优参数，其余候选在整个取值范围内抽取。
fn search_phase(
    options: &TuneOptions,
    styles: &[&'static BotEntry],
    params: &mut BTreeMap<&'static str, Overrides>,
) -> Result<(Vec<SearchReport>, Vec<Check>), String> {
    let mut reports = Vec::new();
    let mut checks = Vec::new();
    let Some(start) = options.start else {
        return Ok((reports, checks));
    };
    let mut counter = 0u64;
    let mut run = |entry: &'static BotEntry,
                   params: &BTreeMap<&'static str, Overrides>,
                   candidates: usize,
                   rounds: u32,
                   center: Overrides| {
        counter += 1;
        let pool = lineup(styles, params);
        search(&SearchOptions {
            rules: &options.rules,
            bot: entry,
            pool: &pool,
            start,
            center,
            candidates,
            rounds,
            sample_seed: options.seed.wrapping_add(counter),
            map_seed: options.seed + SEARCH_SEEDS + counter * SEARCH_MAPS,
            jobs: options.jobs,
        })
    };
    if start == Start::Warm {
        for entry in styles {
            let report = run(entry, params, WARM_CANDIDATES, WARM_ROUNDS, params[entry.info.name].clone())?;
            params.insert(entry.info.name, report.best.clone());
            reports.push(report);
        }
        return Ok((reports, checks));
    }
    for entry in styles {
        let report = run(entry, params, options.candidates, options.rounds, defaults(entry.info.params))?;
        params.insert(entry.info.name, report.best.clone());
        reports.push(report);
    }
    for (index, entry) in styles.iter().enumerate() {
        let mut candidates = options.candidates;
        let mut retried = false;
        loop {
            let center = params[entry.info.name].clone();
            let first = run(entry, params, candidates, options.rounds, center.clone())?;
            let second = run(entry, params, candidates, options.rounds, center)?;
            let pool = lineup(styles, params);
            let check_seed = options.seed + CHECK_SEEDS + index as u64 * 1000;
            let first_played = games_against(
                options,
                &Builtin::new(entry, first.best.clone()),
                &pool,
                options.check_games,
                check_seed,
            )?;
            let second_played = games_against(
                options,
                &Builtin::new(entry, second.best.clone()),
                &pool,
                options.check_games,
                check_seed,
            )?;
            let (first_pct, second_pct) = (average_points(&first_played), average_points(&second_played));
            let gap = (first_pct - second_pct).abs();
            let best = if first_pct >= second_pct { first.best.clone() } else { second.best.clone() };
            checks.push(Check {
                bot: entry.info.name,
                first: first.best.clone(),
                second: second.best.clone(),
                first_pct,
                second_pct,
                games: (first_played.len() + second_played.len()) as u32,
                gap_pts: gap,
                converged: gap <= CONVERGED_PTS,
                retried,
            });
            reports.push(first);
            reports.push(second);
            params.insert(entry.info.name, best);
            if gap <= CONVERGED_PTS || retried {
                break;
            }
            candidates *= 2;
            retried = true;
        }
    }
    Ok((reports, checks))
}

struct Pairing {
    first: usize,
    second: usize,
    played: Vec<Played>,
}

fn matrix_games(options: &TuneOptions, lineup: &[Builtin]) -> Result<Vec<Pairing>, String> {
    let pairs: Vec<(usize, usize)> =
        (0..lineup.len()).flat_map(|a| (a + 1..lineup.len()).map(move |b| (a, b))).collect();
    let maps = u64::from((options.games / 2).max(1));
    let jobs: Vec<(usize, u64, u32)> = (0..pairs.len())
        .flat_map(|pair| (0..maps).flat_map(move |map| (0..2).map(move |rotation| (pair, map, rotation))))
        .collect();
    let played: Vec<Played> = pool::run_all(options.jobs, jobs.len(), |index| {
        let (pair, map, rotation) = jobs[index];
        let (a, b) = pairs[pair];
        duel(&options.rules, &lineup[a], &lineup[b], options.seed + MATRIX_SEEDS + map, rotation)
    })?
    .into_iter()
    .collect::<Result<_, _>>()?;
    let mut pairings: Vec<Pairing> =
        pairs.iter().map(|(first, second)| Pairing { first: *first, second: *second, played: Vec::new() }).collect();
    for ((pair, _, _), game) in jobs.into_iter().zip(played) {
        pairings[pair].played.push(game);
    }
    Ok(pairings)
}

fn score_of(pairings: &[Pairing], style: usize, opponent: usize) -> Option<(f64, u32)> {
    pairings.iter().find_map(|pairing| {
        let points: f64 = if pairing.first == style && pairing.second == opponent {
            pairing.played.iter().map(|game| game.record.scores[0]).sum()
        } else if pairing.first == opponent && pairing.second == style {
            pairing.played.iter().map(|game| game.record.scores[1]).sum()
        } else {
            return None;
        };
        Some((points, pairing.played.len() as u32))
    })
}

fn win_matrix(pairings: &[Pairing], count: usize, resample: Option<&mut Rng>) -> Vec<Vec<f64>> {
    let mut matrix = vec![vec![0.5; count]; count];
    let mut rng = resample;
    for pairing in pairings {
        let games = pairing.played.len();
        let points: f64 = match rng.as_deref_mut() {
            Some(rng) => (0..games).map(|_| pairing.played[rng.below(games as u64) as usize].record.scores[0]).sum(),
            None => pairing.played.iter().map(|game| game.record.scores[0]).sum(),
        };
        let rate = if games == 0 { 0.5 } else { points / games as f64 };
        matrix[pairing.first][pairing.second] = rate;
        matrix[pairing.second][pairing.first] = 1.0 - rate;
    }
    matrix
}

fn payoff(matrix: &[Vec<f64>]) -> Vec<Vec<f64>> {
    matrix.iter().map(|row| row.iter().map(|rate| rate - 0.5).collect()).collect()
}

type SeatRecord<'p> = (&'p SeatTally, f64, &'p GameRecord);
type Buckets = BTreeMap<String, (u32, f64)>;

fn seat_records(pairings: &[Pairing], style: usize) -> Vec<SeatRecord<'_>> {
    pairings
        .iter()
        .flat_map(|pairing| {
            let seat = if pairing.first == style {
                Some(0)
            } else if pairing.second == style {
                Some(1)
            } else {
                None
            };
            pairing
                .played
                .iter()
                .filter_map(move |game| seat.map(|seat| (&game.seats[seat], game.record.scores[seat], &game.record)))
        })
        .collect()
}

fn buckets(records: &[SeatRecord]) -> Buckets {
    let mut totals: Buckets = BTreeMap::new();
    for (_, score, record) in records {
        for part in record.map.split('-') {
            let entry = totals.entry(part.to_owned()).or_insert((0, 0.0));
            entry.0 += 1;
            entry.1 += score;
        }
    }
    totals.into_iter().map(|(name, (games, points))| (name, (games, pct(points, f64::from(games))))).collect()
}

fn metric(
    code: &'static str,
    name: &'static str,
    value: String,
    band: (String, String),
    status: Status,
    detail: Vec<String>,
) -> Metric {
    Metric { code, name, value, target: band.0, floor: band.1, status, detail }
}

fn worst(statuses: impl Iterator<Item = Status>) -> Status {
    statuses.max().unwrap_or(Status::Skipped)
}

fn proportion(band: Band, count: usize, total: usize) -> (f64, Status) {
    let (low, high) = wilson(count as f64, total as f64);
    let point = pct(count as f64, total as f64);
    (point, band.judge(point, low, high))
}

struct Evaluation<'a> {
    names: Vec<&'static str>,
    pairings: &'a [Pairing],
    matrix: Vec<Vec<f64>>,
    weights: Vec<f64>,
}

impl Evaluation<'_> {
    fn cells(&self) -> Vec<Cell> {
        self.pairings
            .iter()
            .map(|pairing| {
                let points: f64 = pairing.played.iter().map(|game| game.record.scores[0]).sum();
                let games = pairing.played.len() as u32;
                let (low, high) = wilson(points, f64::from(games));
                Cell {
                    first: self.names[pairing.first],
                    second: self.names[pairing.second],
                    games,
                    score_pct: pct(points, f64::from(games)),
                    low_pct: low,
                    high_pct: high,
                }
            })
            .collect()
    }

    fn a1(&self, cells: &[Cell]) -> Metric {
        let detail: Vec<String> = cells
            .iter()
            .map(|cell| {
                let status = A1.judge(cell.score_pct, cell.low_pct, cell.high_pct);
                format!(
                    "{} 对 {}：{:.1}%（{:.1}% 到 {:.1}%），{}",
                    cell.first,
                    cell.second,
                    cell.score_pct,
                    cell.low_pct,
                    cell.high_pct,
                    status.text()
                )
            })
            .collect();
        let status = worst(cells.iter().map(|cell| A1.judge(cell.score_pct, cell.low_pct, cell.high_pct)));
        let spread = cells.iter().map(|cell| (cell.score_pct - 50.0).abs()).fold(0.0, f64::max);
        metric(
            "A1",
            "任意两个流派之间的胜率",
            format!("离 50% 最远的一格差 {spread:.1} 个百分点"),
            A1.text(),
            status,
            detail,
        )
    }

    fn a2(&self) -> (Metric, Vec<f64>) {
        let count = self.names.len();
        let mut averages = Vec::new();
        let mut detail = Vec::new();
        let mut statuses = Vec::new();
        for style in 0..count {
            let (points, games) = (0..count)
                .filter(|other| *other != style)
                .filter_map(|other| score_of(self.pairings, style, other))
                .fold((0.0, 0u32), |(points, games), (p, g)| (points + p, games + g));
            let rates: Vec<f64> =
                (0..count).filter(|other| *other != style).map(|other| self.matrix[style][other]).collect();
            let average = 100.0 * rates.iter().sum::<f64>() / rates.len().max(1) as f64;
            let (low, high) = wilson(points, f64::from(games));
            let status = A2.judge(average, low, high);
            statuses.push(status);
            averages.push(average);
            detail.push(format!(
                "{}：{:.1}%（{:.1}% 到 {:.1}%），{}",
                self.names[style],
                average,
                low,
                high,
                status.text()
            ));
        }
        let spread = averages.iter().map(|average| (average - 50.0).abs()).fold(0.0, f64::max);
        let metric = metric(
            "A2",
            "每个流派对其余流派的平均胜率",
            format!("离 50% 最远的差 {spread:.1} 个百分点"),
            A2.text(),
            worst(statuses.into_iter()),
            detail,
        );
        (metric, averages)
    }

    fn a3(&self, rng_seed: u64) -> (Metric, Vec<Weight>) {
        let count = self.names.len();
        let mut rng = Rng::new(rng_seed);
        let mut samples: Vec<Vec<f64>> = vec![Vec::with_capacity(BOOTSTRAP); count];
        for _ in 0..BOOTSTRAP {
            let matrix = win_matrix(self.pairings, count, Some(&mut rng));
            for (style, weight) in equilibrium(&payoff(&matrix)).into_iter().enumerate() {
                samples[style].push(100.0 * weight);
            }
        }
        let weights: Vec<Weight> = (0..count)
            .map(|style| {
                let values = &mut samples[style];
                Weight {
                    style: self.names[style],
                    point_pct: 100.0 * self.weights[style],
                    median_pct: percentile(values, 0.5),
                    low_pct: percentile(values, 0.05),
                    high_pct: percentile(values, 0.95),
                }
            })
            .collect();
        let top_median = weights.iter().map(|weight| weight.median_pct).fold(0.0, f64::max);
        let top_high = weights.iter().map(|weight| weight.high_pct).fold(0.0, f64::max);
        let supported = weights.iter().filter(|weight| weight.median_pct >= A3_SUPPORT_PCT).count();
        let status = if top_high > A3_FLOOR_PCT {
            Status::Crossed
        } else if top_median <= A3_TARGET_PCT && supported >= A3_SUPPORT_COUNT {
            Status::Met
        } else {
            Status::Missed
        };
        let detail = weights
            .iter()
            .map(|weight| {
                format!(
                    "{}：中位数 {:.1}%，90% 区间 {:.1}% 到 {:.1}%",
                    weight.style, weight.median_pct, weight.low_pct, weight.high_pct
                )
            })
            .collect();
        let value = format!(
            "最大权重的中位数 {top_median:.1}%，区间上界最大 {top_high:.1}%，权重不低于 5% 的流派 {supported} 个"
        );
        let band = (
            format!("不超过 {A3_TARGET_PCT:.0}%，并且至少 {A3_SUPPORT_COUNT} 个流派的权重不低于 {A3_SUPPORT_PCT:.0}%"),
            format!("不超过 {A3_FLOOR_PCT:.0}%"),
        );
        (metric("A3", "均衡混合策略里单个流派的权重", value, band, status, detail), weights)
    }

    fn a4(&self, cells: &[Cell]) -> Metric {
        let count = self.names.len();
        let edges = |style: usize| {
            let mut ahead = false;
            let mut behind = false;
            for cell in cells {
                let (rate, low, high) = if cell.first == self.names[style] {
                    (cell.score_pct, cell.low_pct, cell.high_pct)
                } else if cell.second == self.names[style] {
                    (100.0 - cell.score_pct, 100.0 - cell.high_pct, 100.0 - cell.low_pct)
                } else {
                    continue;
                };
                ahead |= rate >= A4_EDGE_PCT && low > 50.0;
                behind |= rate <= 100.0 - A4_EDGE_PCT && high < 50.0;
            }
            (ahead, behind)
        };
        let failing: Vec<&str> =
            (0..count).filter(|style| edges(*style) != (true, true)).map(|style| self.names[style]).collect();
        let status = match failing.len() {
            0 => Status::Met,
            1 | 2 => Status::Missed,
            _ => Status::Crossed,
        };
        let detail = (0..count)
            .map(|style| {
                let (ahead, behind) = edges(style);
                format!(
                    "{}：{}明显占优的对手，{}明显吃亏的对手",
                    self.names[style],
                    if ahead { "有" } else { "没有" },
                    if behind { "有" } else { "没有" }
                )
            })
            .collect();
        metric(
            "A4",
            "每个流派至少有一个明显占优和一个明显吃亏的对手",
            format!("不满足的流派 {} 个", failing.len()),
            ("全部流派满足".into(), "至多 2 个流派不满足".into()),
            status,
            detail,
        )
    }

    fn a5(&self) -> (Metric, Vec<f64>) {
        let count = self.names.len();
        let against: Vec<f64> = (0..count)
            .map(|style| 100.0 * (0..count).map(|other| self.weights[other] * self.matrix[style][other]).sum::<f64>())
            .collect();
        let lowest = against.iter().copied().fold(100.0, f64::min);
        let status = if lowest < A5_FLOOR_PCT {
            Status::Crossed
        } else if lowest < A5_TARGET_PCT {
            Status::Missed
        } else {
            Status::Met
        };
        let detail = (0..count).map(|style| format!("{}：{:.1}%", self.names[style], against[style])).collect();
        let band = (format!("不低于 {A5_TARGET_PCT:.0}%"), format!("不低于 {A5_FLOOR_PCT:.0}%"));
        (metric("A5", "每个流派对均衡混合策略的胜率", format!("最低 {lowest:.1}%"), band, status, detail), against)
    }
}

fn w_metrics(pairings: &[Pairing], names: &[&'static str]) -> Vec<Metric> {
    let records: Vec<&GameRecord> =
        pairings.iter().flat_map(|pairing| pairing.played.iter().map(|game| &game.record)).collect();
    let total = records.len();
    let (ending, length) = endings(&records);
    let mut metrics = Vec::new();
    for (code, name, band, count) in [
        ("W1", "以拆光核心结束的对局比例", W1, ending.core_kill),
        ("W2", "以胜利点达标结束的对局比例", W2, ending.vp),
        ("W3", "打到时间用完的对局比例", W3, ending.time),
        ("W4", "平局比例", W4, ending.draws),
    ] {
        let (point, status) = proportion(band, count as usize, total);
        metrics.push(metric(code, name, format!("{point:.1}%（{count}/{total} 局）"), band.text(), status, Vec::new()));
    }
    metrics.push(metric(
        "W5",
        "对局长度的中位数占时间上限的比例",
        format!("{:.1}%", length.median_pct),
        W5.text(),
        W5.judge(length.median_pct, length.median_pct, length.median_pct),
        Vec::new(),
    ));
    let rush = names.iter().position(|name| *name == RUSH);
    let with_rush = |pairing: &&Pairing| rush.is_some_and(|rush| pairing.first == rush || pairing.second == rush);
    let early = |pairings: Vec<&Pairing>, permille: u64| {
        let records: Vec<&GameRecord> =
            pairings.iter().flat_map(|pairing| pairing.played.iter().map(|game| &game.record)).collect();
        let short = records
            .iter()
            .filter(|record| u64::from(record.tick) * 1000 < u64::from(record.last_tick) * permille)
            .count();
        (short, records.len())
    };
    let (short, count) = early(pairings.iter().filter(|pairing| !with_rush(pairing)).collect(), W6_SHORT_PERMILLE);
    let (point, status) = proportion(W6, short, count);
    let (rush_short, rush_count) = early(pairings.iter().filter(with_rush).collect(), W6_RUSH_PERMILLE);
    let (rush_point, rush_status) = proportion(W6_RUSH, rush_short, rush_count);
    metrics.push(metric(
        "W6",
        "在时间上限的 15% 之前结束的对局比例（不含快攻斩首）",
        format!("{point:.1}%（{short}/{count} 局）"),
        W6.text(),
        status,
        vec![format!(
            "快攻斩首参与的对局在时间上限的 8% 之前结束 {rush_point:.1}%（{rush_short}/{rush_count} 局），{}",
            rush_status.text()
        )],
    ));
    metrics
}

fn u_metrics(styles: &[StyleReport], u1: &U1Report) -> Vec<Metric> {
    let mut metrics = Vec::new();
    let edges: Vec<String> =
        u1.edges.iter().map(|(winner, loser)| format!("{} 胜 {}", winner.name(), loser.name())).collect();
    let u1_status = if u1.every_unit_has_both {
        Status::Met
    } else if u1.none_dominates {
        Status::Missed
    } else {
        Status::Crossed
    };
    let mut u1_detail: Vec<String> = u1
        .matchups
        .iter()
        .map(|matchup| {
            format!(
                "{} 对 {}：{} 局，前者胜 {}，后者胜 {}，平 {}",
                army_text(&matchup.first),
                army_text(&matchup.second),
                matchup.games,
                matchup.first_wins,
                matchup.second_wins,
                matchup.draws
            )
        })
        .collect();
    u1_detail.push(format!("占优关系：{}", if edges.is_empty() { "无".into() } else { edges.join("，") }));
    metrics.push(metric(
        "U1",
        "等造价对打时，每种有武器的单位至少有一种占优和一种吃亏的对手",
        if u1.every_unit_has_both { "全部满足".into() } else { "有单位不满足".into() },
        ("全部满足".into(), "没有哪种单位对其余所有单位都占优".into()),
        u1_status,
        u1_detail,
    ));
    let mut covered = [0usize; ARMED.len()];
    let mut overall = [0u32; ARMED.len()];
    let mut detail = Vec::new();
    for style in styles {
        let spend: Vec<u32> =
            ARMED.iter().map(|kind| style.play.unit_spend.get(kind.name()).copied().unwrap_or(0)).collect();
        let armed: u32 = spend.iter().sum();
        let mut parts = Vec::new();
        for (index, kind) in ARMED.iter().enumerate() {
            let share = pct(f64::from(spend[index]), f64::from(armed));
            overall[index] += spend[index];
            covered[index] += usize::from(share >= U2_SHARE_PCT);
            parts.push(format!("{} {share:.0}%", unit_title(kind.name())));
        }
        detail.push(format!("{}：{}", style.style, parts.join("，")));
    }
    let armed_total: u32 = overall.iter().sum();
    let top = overall.iter().map(|spend| pct(f64::from(*spend), f64::from(armed_total))).fold(0.0, f64::max);
    let short: Vec<&str> = ARMED
        .iter()
        .enumerate()
        .take(MAINSTAY)
        .filter(|(index, _)| covered[*index] < U2_STYLES)
        .map(|(_, kind)| unit_title(kind.name()))
        .collect();
    let u2_status = if top > U2_CAP_PCT {
        Status::Crossed
    } else if short.is_empty() {
        Status::Met
    } else {
        Status::Missed
    };
    detail.push(format!("全部对局合计占比最高的一种 {top:.1}%"));
    metrics.push(metric(
        "U2",
        "每种有武器的单位占武装单位总花费的比例",
        if short.is_empty() { "全部满足".into() } else { format!("不满足的单位：{}", short.join("、")) },
        (
            format!("步兵、游骑、重甲、攻城炮各在至少 {U2_STYLES} 个流派里不低于 {U2_SHARE_PCT:.0}%"),
            format!("没有哪种单位合计超过 {U2_CAP_PCT:.0}%"),
        ),
        u2_status,
        detail,
    ));
    let rush = styles.iter().find(|style| style.style == RUSH);
    let (trucks, games) = rush.map_or((0, 0), |style| {
        (style.play.trained.get(UnitKind::Truck.name()).copied().unwrap_or(0), style.play.games)
    });
    let per_game = f64::from(trucks) / f64::from(games.max(1));
    let u3_status = if trucks == 0 {
        Status::Crossed
    } else if per_game >= 1.0 {
        Status::Met
    } else {
        Status::Missed
    };
    metrics.push(metric(
        "U3",
        "补给车在需要离开电网作战的流派里的使用",
        format!("快攻斩首平均每局 {per_game:.2} 辆"),
        ("平均每局不少于 1 辆".into(), "不为 0".into()),
        u3_status,
        vec!["运营转后期（B2）和机动（B7）还没有实现，只统计快攻斩首".into()],
    ));
    metrics
}

fn army_text(army: &[(UnitKind, u32)]) -> String {
    army.iter().map(|(kind, count)| format!("{}×{count}", unit_title(kind.name()))).collect::<Vec<_>>().join("+")
}

fn s_metrics(ladder: &LadderReport, pairings: &[Pairing]) -> Vec<Metric> {
    let verdicts = |list: &[crate::ladder::Verdict]| -> (Status, Vec<String>, String) {
        let judged: Vec<&crate::ladder::Verdict> = list.iter().filter(|verdict| verdict.judged).collect();
        let status = if judged.is_empty() {
            Status::Skipped
        } else if judged.iter().all(|verdict| verdict.passed) {
            Status::Met
        } else if judged.iter().all(|verdict| verdict.score_pct >= verdict.floor_pct) {
            Status::Missed
        } else {
            Status::Crossed
        };
        let detail = list
            .iter()
            .map(|verdict| {
                format!(
                    "{}：{} 局，{:.1}%（{:.1}% 到 {:.1}%）{}",
                    verdict.label,
                    verdict.games,
                    verdict.score_pct,
                    verdict.low_pct,
                    verdict.high_pct,
                    if verdict.judged { "" } else { "，只统计" }
                )
            })
            .collect();
        let value = judged.iter().map(|verdict| format!("{:.1}%", verdict.score_pct)).collect::<Vec<_>>().join("，");
        (status, detail, value)
    };
    let (s1_status, s1_detail, s1_value) = verdicts(&ladder.s1);
    let (s2_status, s2_detail, s2_value) = verdicts(&ladder.s2);
    let mut outages: Vec<u64> = pairings
        .iter()
        .flat_map(|pairing| {
            pairing
                .played
                .iter()
                .map(|game| u64::from(game.seats.iter().map(|seat| seat.activity.outages).sum::<u32>()))
        })
        .collect();
    let median = crate::stats::median(&mut outages) as f64;
    let s5_status = if median < S5_FLOOR {
        Status::Crossed
    } else if median < S5_TARGET {
        Status::Missed
    } else {
        Status::Met
    };
    vec![
        metric(
            "S1",
            "陪练梯队高一级对低一级的合并胜率",
            s1_value,
            ("不低于 75%".into(), "不低于 65%".into()),
            s1_status,
            s1_detail,
        ),
        metric(
            "S2",
            "同一流派完整内核对简化内核的胜率",
            s2_value,
            ("不低于 70%".into(), "不低于 60%".into()),
            s2_status,
            s2_detail,
        ),
        metric(
            "S5",
            "每局大面积断电次数的中位数",
            format!("{median:.0} 次"),
            (format!("不少于 {S5_TARGET:.0} 次"), format!("不少于 {S5_FLOOR:.0} 次")),
            s5_status,
            vec!["夹击和夺取的次数还没有统计，这一版只统计大面积断电".into()],
        ),
    ]
}

fn octant(home: (i32, i32), extent: i32) -> usize {
    let (dx, dy) = (f64::from(home.0) - f64::from(extent) / 2.0, f64::from(home.1) - f64::from(extent) / 2.0);
    let angle = dy.atan2(dx).to_degrees().rem_euclid(360.0);
    ((angle + 22.5) / 45.0) as usize % 8
}

const DIRECTIONS: [&str; 8] = ["东", "东南", "南", "西南", "西", "西北", "北", "东北"];

fn p1(options: &TuneOptions, lineup: &[Builtin], names: &[&'static str]) -> Result<(Metric, Buckets), String> {
    let mirrors: Vec<usize> =
        P1_STYLES.iter().filter_map(|style| names.iter().position(|name| name == style)).collect();
    if mirrors.is_empty() || options.p1_games == 0 {
        let metric = metric(
            "P1",
            "镜像对局里胜率和出生位置的关系",
            "未测".into(),
            ("".into(), "".into()),
            Status::Skipped,
            Vec::new(),
        );
        return Ok((metric, BTreeMap::new()));
    }
    let jobs: Vec<(usize, u64)> =
        (0..options.p1_games as u64).map(|game| (mirrors[game as usize % mirrors.len()], game)).collect();
    let played: Vec<Played> = pool::run_all(options.jobs, jobs.len(), |index| {
        let (style, game) = jobs[index];
        duel(&options.rules, &lineup[style], &lineup[style], options.seed + P1_SEEDS + game, 0)
    })?
    .into_iter()
    .collect::<Result<_, _>>()?;
    let mut buckets: Buckets = BTreeMap::new();
    for game in &played {
        for seat in 0..2 {
            let score = game.record.scores[seat];
            for key in [
                format!("出生位 {}", seat + 1),
                format!("方位 {}", DIRECTIONS[octant(game.record.homes[seat], game.record.extent)]),
            ] {
                let entry = buckets.entry(key).or_insert((0, 0.0));
                entry.0 += 1;
                entry.1 += score;
            }
        }
    }
    let rates: Buckets =
        buckets.into_iter().map(|(key, (count, points))| (key, (count, pct(points, f64::from(count))))).collect();
    let gap = rates.values().map(|(_, rate)| (rate - 50.0).abs()).fold(0.0, f64::max);
    let status = if gap > P1_FLOOR_PTS {
        Status::Crossed
    } else if gap > P1_TARGET_PTS {
        Status::Missed
    } else {
        Status::Met
    };
    let detail = rates.iter().map(|(key, (count, rate))| format!("{key}：{count} 次，{rate:.1}%")).collect();
    let metric = metric(
        "P1",
        "同一个脚本自己打自己，胜率和出生位置的关系",
        format!("各桶离 50% 最远 {gap:.1} 个百分点（{} 局）", played.len()),
        (format!("不超过 {P1_TARGET_PTS:.0} 个百分点"), format!("不超过 {P1_FLOOR_PTS:.0} 个百分点")),
        status,
        detail,
    );
    Ok((metric, rates))
}

fn map_title(label: &str) -> &str {
    match label {
        "open" => "开阔",
        "choke" => "多隘口",
        "rich" => "矿多",
        "poor" => "矿少",
        "central" => "枢纽集中",
        "spread" => "枢纽分散",
        other => other,
    }
}

fn p2(styles: &[StyleReport]) -> Metric {
    let mut gaps = Vec::new();
    let mut detail = Vec::new();
    for style in styles {
        let parts: Vec<String> = style
            .buckets
            .iter()
            .map(|(bucket, (games, rate))| {
                gaps.push((rate - style.play.score_pct).abs());
                format!("{} {rate:.1}%（{games} 局）", map_title(bucket))
            })
            .collect();
        detail.push(format!("{}（总体 {:.1}%）：{}", style.style, style.play.score_pct, parts.join("，")));
    }
    let gap = gaps.into_iter().fold(0.0, f64::max);
    let status = if gap > P2_FLOOR_PTS {
        Status::Crossed
    } else if gap > P2_TARGET_PTS {
        Status::Missed
    } else {
        Status::Met
    };
    metric(
        "P2",
        "每个流派在每类地图上的胜率与总体胜率的差",
        format!("最大差 {gap:.1} 个百分点"),
        (format!("不超过 {P2_TARGET_PTS:.0} 个百分点"), format!("不超过 {P2_FLOOR_PTS:.0} 个百分点")),
        status,
        detail,
    )
}

fn p7(pairings: &[Pairing], names: &[&'static str]) -> Metric {
    let mut swung = 0;
    let mut detail = Vec::new();
    for pairing in pairings {
        let rate = |kind: &str| {
            let scores: Vec<f64> = pairing
                .played
                .iter()
                .filter(|game| game.record.map.starts_with(kind))
                .map(|game| game.record.scores[0])
                .collect();
            pct(scores.iter().sum(), scores.len() as f64)
        };
        let (choke, open) = (rate("choke"), rate("open"));
        swung += usize::from((choke - open).abs() >= P7_GAP_PTS);
        let title = format!("{} 对 {}", names[pairing.first], names[pairing.second]);
        detail.push(format!("{title}：隘口图 {choke:.1}%，开阔图 {open:.1}%"));
    }
    let share = pct(swung as f64, pairings.len() as f64);
    let status = if share < P7_FLOOR_PCT {
        Status::Crossed
    } else if share < P7_TARGET_PCT {
        Status::Missed
    } else {
        Status::Met
    };
    metric(
        "P7",
        "在隘口图和开阔图上胜率相差 10 个百分点以上的对阵",
        format!("{} 组对阵里有 {swung} 组", pairings.len()),
        ("不少于一半".into(), "不少于三分之一".into()),
        status,
        detail,
    )
}

const SKIPPED: [(&str, &str); 12] = [
    ("D1 到 D3", "学说属于完整规则，引擎还没有实现"),
    ("N1", "要用同一个脚本的疏网和密网两个版本，还没有写"),
    ("N2", "暗线还没有实现；夺取和超载用到的局数还没有统计"),
    ("N3", "磁暴期间断电的选手比例还没有统计"),
    ("N4", "定版档的指标，并且依赖六个机制"),
    ("S3、S4", "要用《引擎实现说明》第 8 节的胜率估计，它还没有实现"),
    ("S6", "定版档的指标，并且依赖六个机制"),
    ("P3 到 P6", "定版档的指标"),
    ("B2、B4、B6 到 B9", "基准组这一版只有 B0、B1、B3、B5（《数值调优标准》第 8 节第 2 步）"),
    ("完整规则", "暗线和学说还没有实现，第 5 节要求的完整规则这一版做不到"),
    ("保留集", "保留集只在定版评估时使用"),
    ("漏洞搜索", "定版档的工作"),
];

pub fn run_tune(options: &TuneOptions) -> Result<TuneReport, String> {
    let started = Instant::now();
    let styles = styles();
    let names: Vec<&'static str> = styles.iter().map(|entry| entry.info.name).collect();
    let mut params: BTreeMap<&'static str, Overrides> = styles
        .iter()
        .map(|entry| {
            (entry.info.name, options.warm.get(entry.info.name).cloned().unwrap_or_else(|| defaults(entry.info.params)))
        })
        .collect();
    let (searches, checks) = search_phase(options, &styles, &mut params)?;
    let search_games: u32 =
        searches.iter().map(|report| report.games).sum::<u32>() + checks.iter().map(|check| check.games).sum::<u32>();
    let lineup = lineup(&styles, &params);
    let matrix_started = Instant::now();
    let pairings = matrix_games(options, &lineup)?;
    let matrix_games_count: usize = pairings.iter().map(|pairing| pairing.played.len()).sum();
    let game_ms =
        matrix_started.elapsed().as_secs_f64() * 1000.0 * pool::workers(options.jobs, matrix_games_count) as f64
            / matrix_games_count.max(1) as f64;
    let matrix = win_matrix(&pairings, names.len(), None);
    let weights = equilibrium(&payoff(&matrix));
    let evaluation = Evaluation { names: names.clone(), pairings: &pairings, matrix, weights };
    let cells = evaluation.cells();
    let (a2, averages) = evaluation.a2();
    let (a3, weight_report) = evaluation.a3(options.seed);
    let (a5, against) = evaluation.a5();
    let style_reports: Vec<StyleReport> = styles
        .iter()
        .enumerate()
        .map(|(index, entry)| {
            let records = seat_records(&pairings, index);
            let tallies: Vec<(&SeatTally, f64)> = records.iter().map(|(tally, score, _)| (*tally, *score)).collect();
            let (code, constraint) = match entry.info.role {
                Role::Benchmark { code, constraint } => (code, constraint),
                Role::Ladder { .. } => ("", ""),
            };
            StyleReport {
                style: entry.info.name,
                code,
                constraint,
                params: params[entry.info.name].clone(),
                average_pct: averages[index],
                against_mix_pct: against[index],
                play: entrant_report(entry.info.name, &options.rules, &tallies),
                buckets: buckets(&records),
            }
        })
        .collect();
    let mut ladder = run_ladder(&LadderOptions {
        rules: options.rules.clone(),
        ruleset: options.ruleset.clone(),
        games: options.ladder_games,
        seed: options.seed + LADDER_SEEDS,
        jobs: options.jobs,
        tiers: Vec::new(),
        kernels: true,
        params: params.clone(),
    })?;
    // Why: 每一局都能用种子复现，JSON 只留梯队的汇总，免得报告随局数膨胀。
    ladder.games.clear();
    let u1_report = u1(&options.rules, options.u1_per_side, options.seed, options.jobs)?;
    let (p1_metric, p1_buckets) = p1(options, &lineup, &names)?;
    let mut metrics = vec![evaluation.a1(&cells), a2, a3, evaluation.a4(&cells), a5];
    metrics.extend(w_metrics(&pairings, &names));
    metrics.extend(u_metrics(&style_reports, &u1_report));
    metrics.extend(s_metrics(&ladder, &pairings));
    metrics.push(p1_metric);
    metrics.push(p2(&style_reports));
    metrics.push(p7(&pairings, &names));
    metrics.push(health(&style_reports));
    metrics.push(conduct(&style_reports));
    metrics.push(cost(game_ms));
    let games_total = search_games
        + matrix_games_count as u32
        + ladder.pairs.iter().map(|pair| pair.games).sum::<u32>()
        + options.p1_games
        + u1_report.matchups.iter().map(|matchup| matchup.games).sum::<u32>();
    Ok(TuneReport {
        rules_version: options.rules.rules_version.clone(),
        ruleset: options.ruleset.clone(),
        seed: options.seed,
        jobs: options.jobs,
        elapsed_s: started.elapsed().as_secs(),
        games_total,
        game_ms,
        search_games,
        searches,
        checks,
        styles: style_reports,
        matrix: cells,
        weights: weight_report,
        metrics,
        ladder,
        u1: u1_report,
        p1_buckets,
        seeds: seed_ranges(options),
        skipped: SKIPPED.to_vec(),
    })
}

fn seed_ranges(options: &TuneOptions) -> Vec<(&'static str, u64, u64)> {
    let base = options.seed;
    let mut ranges = vec![
        ("流派矩阵", base + MATRIX_SEEDS, base + MATRIX_SEEDS + u64::from(options.games / 2).max(1) - 1),
        ("P1 镜像对局", base + P1_SEEDS, base + P1_SEEDS + u64::from(options.p1_games).max(1) - 1),
        ("陪练梯队", base + LADDER_SEEDS, base + LADDER_SEEDS + u64::from(options.ladder_games / 2).max(1) - 1),
        ("U1 场景", base, base),
    ];
    if options.start.is_some() {
        ranges.push(("参数搜索", base + SEARCH_SEEDS + SEARCH_MAPS, base + CHECK_SEEDS - 1));
        ranges.push(("收敛检查", base + CHECK_SEEDS, base + CHECK_SEEDS + 1000 * styles().len() as u64 - 1));
    }
    ranges
}

// Why: 《陪练脚本规格》第 2 节：基准脚本平均每次决策不超过 100 微秒，被拒绝的指令不超过 1%。
fn health(styles: &[StyleReport]) -> Metric {
    let detail: Vec<String> = styles
        .iter()
        .map(|style| {
            format!("{}：平均 {:.1} 微秒，被拒绝 {:.2}%", style.style, style.play.average_us, style.play.rejected_pct)
        })
        .collect();
    let ok = styles.iter().all(|style| style.play.average_us <= 100.0 && style.play.rejected_pct <= 1.0);
    let slowest = styles.iter().map(|style| style.play.average_us).fold(0.0, f64::max);
    metric(
        "脚本",
        "基准脚本的决策用时和被拒绝的指令",
        format!("最慢平均 {slowest:.1} 微秒"),
        ("平均不超过 100 微秒，被拒绝不超过 1%".into(), "同左".into()),
        if ok { Status::Met } else { Status::Crossed },
        detail,
    )
}

fn conduct(styles: &[StyleReport]) -> Metric {
    let mut worst_pct: f64 = 0.0;
    let mut detail = Vec::new();
    for style in styles {
        for rule in &style.play.conduct {
            worst_pct = worst_pct.max(rule.broken_pct);
            detail.push(format!(
                "{}“{}”：{} 局里违反 {} 局（{:.1}%）",
                style.style, rule.rule, rule.games, rule.broken, rule.broken_pct
            ));
        }
    }
    metric(
        "约束",
        "各脚本违反行为约束的对局比例",
        format!("最高 {worst_pct:.1}%"),
        (format!("不超过 {VIOLATION_LIMIT_PCT:.0}%"), "超过时参数范围要改".into()),
        if worst_pct <= VIOLATION_LIMIT_PCT { Status::Met } else { Status::Missed },
        detail,
    )
}

fn cost(game_ms: f64) -> Metric {
    metric(
        "耗时",
        "一局两人对局用一个线程的耗时",
        format!("{:.0} 毫秒", game_ms),
        (format!("不超过 {GAME_BUDGET_MS:.0} 毫秒"), "超出时按实测缩减局数".into()),
        if game_ms <= GAME_BUDGET_MS { Status::Met } else { Status::Missed },
        Vec::new(),
    )
}

pub fn status_text(status: Status) -> &'static str {
    status.text()
}

fn params_text(params: &Overrides) -> String {
    params.iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>().join(", ")
}

fn table(out: &mut String, header: &[&str], rows: &[Vec<String>]) {
    out.push_str(&format!("| {} |\n", header.join(" | ")));
    out.push_str(&format!("|{}\n", " --- |".repeat(header.len())));
    for row in rows {
        out.push_str(&format!("| {} |\n", row.join(" | ")));
    }
    out.push('\n');
}

pub fn markdown(report: &TuneReport) -> String {
    let mut out = String::new();
    out.push_str("# 调优评估报告\n\n");
    out.push_str("## 1. 概况\n\n");
    out.push_str(&format!("- **规则：** `rules.json` 版本 {}，{}。\n", report.rules_version, report.ruleset));
    out.push_str(&format!(
        "- **对局：** 共 {} 局，其中参数搜索和收敛检查 {} 局；开发集种子从 {} 起；{} 个线程，用时 {} 分 {} 秒。\n",
        report.games_total,
        report.search_games,
        report.seed,
        report.jobs,
        report.elapsed_s / 60,
        report.elapsed_s % 60
    ));
    out.push_str(&format!(
        "- **单局耗时：** 一局两人对局用一个线程平均 {:.0} 毫秒（上限 2000 毫秒）。\n",
        report.game_ms
    ));
    let codes: Vec<String> = report.styles.iter().map(|style| format!("{} {}", style.code, style.style)).collect();
    out.push_str(&format!("- **基准组：** {}。\n\n", codes.join("、")));

    out.push_str("## 2. 指标\n\n");
    let rows: Vec<Vec<String>> = report
        .metrics
        .iter()
        .map(|metric| {
            vec![
                metric.code.into(),
                metric.name.into(),
                metric.value.clone(),
                metric.target.clone(),
                metric.floor.clone(),
                metric.status.text().into(),
            ]
        })
        .collect();
    table(&mut out, &["编号", "指标", "数值", "目标", "硬线", "结果"], &rows);
    out.push_str("### 2.1 明细\n\n");
    for metric in report.metrics.iter().filter(|metric| !metric.detail.is_empty()) {
        out.push_str(&format!("- **{}：**\n", metric.code));
        for line in &metric.detail {
            out.push_str(&format!("    - {line}\n"));
        }
    }
    out.push('\n');

    out.push_str("## 3. 流派胜率矩阵和均衡混合策略\n\n");
    out.push_str("每格是行对列的得分（胜 1 分，平 0.5 分），括号里是 95% 置信区间。\n\n");
    let names: Vec<&str> = report.styles.iter().map(|style| style.style).collect();
    let mut header = vec![""];
    header.extend(names.iter().copied());
    let rows: Vec<Vec<String>> = names
        .iter()
        .map(|row| {
            let mut cells = vec![(*row).to_owned()];
            for column in &names {
                let cell = report.matrix.iter().find_map(|cell| {
                    if cell.first == *row && cell.second == *column {
                        Some(format!("{:.1}%（{:.1} 到 {:.1}）", cell.score_pct, cell.low_pct, cell.high_pct))
                    } else if cell.first == *column && cell.second == *row {
                        Some(format!(
                            "{:.1}%（{:.1} 到 {:.1}）",
                            100.0 - cell.score_pct,
                            100.0 - cell.high_pct,
                            100.0 - cell.low_pct
                        ))
                    } else {
                        None
                    }
                });
                cells.push(cell.unwrap_or_else(|| "—".into()));
            }
            cells
        })
        .collect();
    table(&mut out, &header, &rows);
    let rows: Vec<Vec<String>> = report
        .weights
        .iter()
        .zip(&report.styles)
        .map(|(weight, style)| {
            vec![
                weight.style.into(),
                format!("{:.1}%", weight.point_pct),
                format!("{:.1}%", weight.median_pct),
                format!("{:.1}% 到 {:.1}%", weight.low_pct, weight.high_pct),
                format!("{:.1}%", style.average_pct),
                format!("{:.1}%", style.against_mix_pct),
            ]
        })
        .collect();
    table(
        &mut out,
        &["流派", "均衡权重", "重采样中位数", "90% 区间", "平均胜率（A2）", "对均衡混合的胜率（A5）"],
        &rows,
    );

    out.push_str("## 4. 参数搜索\n\n");
    if report.searches.is_empty() {
        out.push_str("这次没有搜索参数，用的是给定的参数。\n\n");
    } else {
        out.push_str(&format!(
            "搜索和收敛检查共 {} 局。每次搜索的每轮最佳得分如下（累计得分，违反约束超过 5% 的候选排在最后）。\n\n",
            report.search_games
        ));
        let rows: Vec<Vec<String>> = report
            .searches
            .iter()
            .map(|search| {
                let curve: Vec<String> =
                    search.rounds.iter().map(|round| format!("{:.1}", round.best_score_pct)).collect();
                vec![
                    search.bot.into(),
                    match search.start {
                        Start::Scratch => "从头搜".into(),
                        Start::Warm => "热启动".into(),
                    },
                    search.candidates.to_string(),
                    search.games.to_string(),
                    curve.join(" → "),
                    format!("{:.1}%", search.best_violation_pct),
                ]
            })
            .collect();
        table(&mut out, &["脚本", "方式", "候选", "局数", "每轮最佳得分（%）", "最优候选违反约束"], &rows);
    }
    if !report.checks.is_empty() {
        let rows: Vec<Vec<String>> = report
            .checks
            .iter()
            .map(|check| {
                vec![
                    check.bot.into(),
                    format!("{:.1}%", check.first_pct),
                    format!("{:.1}%", check.second_pct),
                    format!("{:.1}", check.gap_pts),
                    check.games.to_string(),
                    if check.converged { "收敛".into() } else { "未收敛".into() },
                    if check.retried { "是".into() } else { "否".into() },
                ]
            })
            .collect();
        out.push_str("收敛检查：两遍搜索的最优参数各和对手池打满检查局数，平均胜率相差不超过 3 个百分点算收敛。\n\n");
        table(&mut out, &["脚本", "第一遍", "第二遍", "相差（百分点）", "局数", "结论", "候选数加倍重搜过"], &rows);
    }
    let rows: Vec<Vec<String>> = report
        .styles
        .iter()
        .map(|style| vec![format!("{} {}", style.code, style.style), params_text(&style.params)])
        .collect();
    out.push_str("评估用的基准脚本参数：\n\n");
    table(&mut out, &["脚本", "参数"], &rows);

    out.push_str("## 5. 各流派的对局统计\n\n");
    let rows: Vec<Vec<String>> = report
        .styles
        .iter()
        .map(|style| {
            let play = &style.play;
            let spend: Vec<String> =
                play.unit_spend.iter().map(|(kind, spend)| format!("{} {spend}", unit_title(kind))).collect();
            vec![
                style.style.into(),
                play.games.to_string(),
                format!("{:.1}%", play.score_pct),
                format!("{:.1}", play.average_us),
                format!("{:.2}%", play.rejected_pct),
                spend.join("，"),
                play.outages.to_string(),
            ]
        })
        .collect();
    table(&mut out, &["流派", "局数", "得分", "平均决策微秒", "被拒绝指令", "训练花费", "大面积断电"], &rows);

    out.push_str("## 6. 陪练梯队\n\n");
    let rows: Vec<Vec<String>> = report
        .ladder
        .pairs
        .iter()
        .map(|pair| {
            vec![
                format!("{} 对 {}", pair.first, pair.second),
                pair.games.to_string(),
                format!("{:.1}%", pair.score_pct),
            ]
        })
        .collect();
    table(&mut out, &["对阵", "局数", "前者得分"], &rows);

    out.push_str("## 7. 没有测的项目\n\n");
    for (item, reason) in &report.skipped {
        out.push_str(&format!("- **{item}：** {reason}。\n"));
    }
    out.push('\n');
    out.push_str("## 8. 没有达标的指标\n\n");
    let failing: Vec<&Metric> =
        report.metrics.iter().filter(|metric| matches!(metric.status, Status::Missed | Status::Crossed)).collect();
    if failing.is_empty() {
        out.push_str("全部测了的指标都达标。\n");
    }
    for metric in failing {
        out.push_str(&format!(
            "- **{}（{}）：** {}，{}。\n",
            metric.code,
            metric.name,
            metric.value,
            metric.status.text()
        ));
    }
    out
}
