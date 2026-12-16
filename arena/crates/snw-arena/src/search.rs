use serde::Serialize;
use snw_bots::{BotEntry, ParamSpec};
use snw_protocol::Rules;

use crate::batch::{Builtin, Played, duel};
use crate::pool;
use crate::stats::{Rng, pct};

// Why: 《数值调优标准》第 4 节：违反行为约束的对局超过 5% 的候选不算这个流派，排在所有守约的候选之后。
const VIOLATION_LIMIT_PCT: f64 = 5.0;
const WARM_SPREAD_DIVISOR: i64 = 5;
const SEATS: u32 = 2;

pub type Overrides = Vec<(String, i64)>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Start {
    Scratch,
    Warm,
}

pub struct SearchOptions<'a> {
    pub rules: &'a Rules,
    pub bot: &'static BotEntry,
    pub pool: &'a [Builtin],
    pub start: Start,
    pub center: Overrides,
    pub candidates: usize,
    pub rounds: u32,
    pub sample_seed: u64,
    pub map_seed: u64,
    pub jobs: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct RoundReport {
    pub round: u32,
    pub candidates: usize,
    pub maps: u32,
    pub games: u32,
    pub best_score_pct: f64,
    pub best_violation_pct: f64,
    pub median_score_pct: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Versus {
    pub opponent: String,
    pub games: u32,
    pub score_pct: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct SearchReport {
    pub bot: &'static str,
    pub start: Start,
    pub candidates: usize,
    pub sample_seed: u64,
    pub map_seed: u64,
    pub games: u32,
    pub rounds: Vec<RoundReport>,
    pub best: Overrides,
    pub best_score_pct: f64,
    pub best_violation_pct: f64,
    pub versus: Vec<Versus>,
}

#[derive(Clone, Debug)]
struct Candidate {
    params: Overrides,
    points: f64,
    games: u32,
    violations: u32,
    versus: Vec<(f64, u32)>,
}

impl Candidate {
    fn score_pct(&self) -> f64 {
        pct(self.points, f64::from(self.games))
    }

    fn violation_pct(&self) -> f64 {
        pct(f64::from(self.violations), f64::from(self.games))
    }
}

pub fn defaults(specs: &[ParamSpec]) -> Overrides {
    specs.iter().map(|spec| (spec.name.to_owned(), spec.default)).collect()
}

fn value(params: &Overrides, spec: &ParamSpec) -> i64 {
    params.iter().find(|(name, _)| name == spec.name).map_or(spec.default, |(_, value)| *value)
}

fn sample(specs: &[ParamSpec], start: Start, center: &Overrides, rng: &mut Rng) -> Overrides {
    specs
        .iter()
        .map(|spec| {
            let chosen = match start {
                Start::Scratch => rng.between(spec.min, spec.max),
                Start::Warm => {
                    let spread = ((spec.max - spec.min) / WARM_SPREAD_DIVISOR).max(1);
                    let middle = value(center, spec);
                    rng.between((middle - spread).max(spec.min), (middle + spread).min(spec.max))
                }
            };
            (spec.name.to_owned(), chosen)
        })
        .collect()
}

fn rank(candidates: &mut [Candidate]) {
    candidates.sort_by(|a, b| {
        let a_out = a.violation_pct() > VIOLATION_LIMIT_PCT;
        let b_out = b.violation_pct() > VIOLATION_LIMIT_PCT;
        a_out.cmp(&b_out).then(b.score_pct().total_cmp(&a.score_pct()))
    });
}

// Why: 《数值调优标准》第 4 节的连续减半：每组候选和对手池里的每个脚本在同一批地图上轮换出生位各打一局，
// 按累计胜率淘汰一半，留下的候选地图数加倍，直到剩下 1 组。候选 0 是起点本身（从头搜时是默认参数）。
pub fn search(options: &SearchOptions) -> Result<SearchReport, String> {
    let specs = options.bot.info.params;
    let mut rng = Rng::new(options.sample_seed);
    let mut candidates: Vec<Candidate> = (0..options.candidates)
        .map(|index| {
            let params = if index == 0 {
                options.center.clone()
            } else {
                sample(specs, options.start, &options.center, &mut rng)
            };
            Candidate { params, points: 0.0, games: 0, violations: 0, versus: vec![(0.0, 0); options.pool.len()] }
        })
        .collect();
    let mut rounds = Vec::new();
    let mut first_map = options.map_seed;
    let mut total = 0u32;
    for round in 0..options.rounds {
        let maps = 1u64 << round;
        let jobs: Vec<(usize, usize, u64, u32)> = (0..candidates.len())
            .flat_map(|candidate| {
                (0..options.pool.len()).flat_map(move |opponent| {
                    (0..maps).flat_map(move |map| {
                        (0..SEATS).map(move |rotation| (candidate, opponent, first_map + map, rotation))
                    })
                })
            })
            .collect();
        let played: Vec<Played> = pool::run_all(options.jobs, jobs.len(), |index| {
            let (candidate, opponent, seed, rotation) = jobs[index];
            let me = Builtin::new(options.bot, candidates[candidate].params.clone());
            duel(options.rules, &me, &options.pool[opponent], seed, rotation)
        })?
        .into_iter()
        .collect::<Result<_, _>>()?;
        for ((candidate, opponent, _, _), game) in jobs.iter().zip(&played) {
            let entry = &mut candidates[*candidate];
            entry.points += game.record.scores[0];
            entry.games += 1;
            entry.versus[*opponent].0 += game.record.scores[0];
            entry.versus[*opponent].1 += 1;
            entry.violations += u32::from(game.seats[0].conduct.iter().any(|(_, kept)| !kept));
        }
        total += jobs.len() as u32;
        first_map += maps;
        rank(&mut candidates);
        let mut scores: Vec<f64> = candidates.iter().map(Candidate::score_pct).collect();
        rounds.push(RoundReport {
            round: round + 1,
            candidates: candidates.len(),
            maps: maps as u32,
            games: jobs.len() as u32,
            best_score_pct: candidates[0].score_pct(),
            best_violation_pct: candidates[0].violation_pct(),
            median_score_pct: crate::stats::percentile(&mut scores, 0.5),
        });
        let keep = candidates.len().div_ceil(2).max(1);
        candidates.truncate(keep);
    }
    let best = candidates.first().cloned().ok_or("没有候选参数")?;
    Ok(SearchReport {
        bot: options.bot.info.name,
        start: options.start,
        candidates: options.candidates,
        sample_seed: options.sample_seed,
        map_seed: options.map_seed,
        games: total,
        rounds,
        best_score_pct: best.score_pct(),
        best_violation_pct: best.violation_pct(),
        versus: options
            .pool
            .iter()
            .zip(&best.versus)
            .map(|(opponent, (points, games))| Versus {
                opponent: opponent.entry.info.name.to_owned(),
                games: *games,
                score_pct: pct(*points, f64::from(*games)),
            })
            .collect(),
        best: best.params,
    })
}

pub fn print_search(report: &SearchReport) {
    println!(
        "参数搜索：{}，{}，{} 组候选，共 {} 局，抽样种子 {}，地图种子从 {} 起",
        report.bot,
        match report.start {
            Start::Scratch => "从头搜",
            Start::Warm => "热启动",
        },
        report.candidates,
        report.games,
        report.sample_seed,
        report.map_seed
    );
    for round in &report.rounds {
        println!(
            "  第 {} 轮：{} 组候选，每组 {} 张地图，{} 局；最佳得分 {:.1}%（违反约束 {:.1}%），中位数 {:.1}%",
            round.round,
            round.candidates,
            round.maps,
            round.games,
            round.best_score_pct,
            round.best_violation_pct,
            round.median_score_pct
        );
    }
    let params: Vec<String> = report.best.iter().map(|(name, value)| format!("{name}={value}")).collect();
    println!("最优参数：{}", params.join(","));
    println!(
        "最优参数的累计得分 {:.1}%，违反约束 {:.1}%；对各对手：",
        report.best_score_pct, report.best_violation_pct
    );
    for versus in &report.versus {
        println!("  对 {}：{} 局，得分 {:.1}%", versus.opponent, versus.games, versus.score_pct);
    }
}
