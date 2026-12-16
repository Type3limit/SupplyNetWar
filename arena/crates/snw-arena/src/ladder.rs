use std::collections::BTreeMap;
use std::time::Instant;

use serde::Serialize;
use snw_bots::{BotEntry, Level, Role};
use snw_core::MatchSetup;
use snw_protocol::Rules;

use crate::pool;
use crate::runner::{Agent, Entrant, MatchReport, RunOptions, Runner, Thinking, Timing};
use crate::stats::{pct, wilson};

// Why: 《数值调优标准》6.7：S1 只对难度 3 及以下的相邻两级设门槛，S2 比同一流派的完整内核和简化内核；都用 95% 置信区间判断。
// S2 和 S1 一样按合并的胜率判断，单个流派只统计：固守一类很少交战的流派，内核的差别本来就体现不出来。
const S1_TARGET_PCT: f64 = 75.0;
const S1_FLOOR_PCT: f64 = 65.0;
const S1_TOP_TIER: u32 = 3;
const S2_TARGET_PCT: f64 = 70.0;
const S2_FLOOR_PCT: f64 = 60.0;
// Why: 《陪练脚本规格》第 2 节：被拒绝的指令不超过发出指令的 1%（木桩和随机除外），1 对 1 的地图上平均每次决策不超过 100 微秒。
const REJECTED_LIMIT_PCT: f64 = 1.0;
const DECISION_LIMIT_US: f64 = 100.0;
const UNRESTRICTED_TIER: u32 = 0;
const SEATS: usize = 2;

pub struct LadderOptions {
    pub rules: Rules,
    pub ruleset: String,
    pub games: u32,
    pub seed: u64,
    pub jobs: usize,
    pub tiers: Vec<u32>,
    pub kernels: bool,
    pub params: BTreeMap<&'static str, Vec<(String, i64)>>,
}

#[derive(Serialize)]
pub struct LadderReport {
    pub ruleset: String,
    pub games_per_pair: u32,
    pub seed: u64,
    pub jobs: usize,
    pub elapsed_ms: u64,
    pub pairs: Vec<PairReport>,
    pub s1: Vec<Verdict>,
    pub s2: Vec<Verdict>,
    pub bots: Vec<BotReport>,
    pub games: Vec<GameReport>,
}

#[derive(Serialize)]
pub struct PairReport {
    pub first: String,
    pub second: String,
    pub group: Group,
    pub same_tier: bool,
    pub games: u32,
    pub wins: u32,
    pub draws: u32,
    pub losses: u32,
    pub score_pct: f64,
}

#[derive(Serialize)]
pub struct Verdict {
    pub label: String,
    pub judged: bool,
    pub games: u32,
    pub score_pct: f64,
    pub low_pct: f64,
    pub high_pct: f64,
    pub target_pct: f64,
    pub floor_pct: f64,
    pub passed: bool,
}

#[derive(Serialize)]
pub struct BotReport {
    pub name: String,
    pub role: String,
    pub games: u32,
    pub decisions: u32,
    pub average_us: f64,
    pub longest_us: f64,
    pub commands: u32,
    pub rejected: u32,
    pub rejected_pct: f64,
    pub rejected_ok: bool,
    pub time_ok: bool,
}

#[derive(Serialize)]
pub struct GameReport {
    pub first: String,
    pub second: String,
    pub seed: u64,
    pub rotation: u32,
    pub winner: Option<String>,
    pub reason: &'static str,
    pub tick: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Group {
    Tiers,
    Kernels,
}

#[derive(Clone, Copy)]
struct Contender {
    entry: &'static BotEntry,
    level: Option<Level>,
}

impl Contender {
    fn name(&self) -> String {
        match self.level {
            Some(level) => format!("{}@{}", self.entry.info.name, level.name()),
            None => self.entry.info.name.to_owned(),
        }
    }

    fn tier(&self) -> u32 {
        self.entry.info.tier().unwrap_or(0)
    }

    fn role(&self) -> String {
        match (self.entry.info.role, self.level) {
            (Role::Ladder { tier }, _) => format!("难度 {tier}"),
            (Role::Benchmark { code, .. }, Some(Level::Simple)) => format!("流派基准 {code}，简化内核"),
            (Role::Benchmark { code, .. }, _) => format!("流派基准 {code}，完整内核"),
        }
    }

    fn unrestricted(&self) -> bool {
        self.entry.info.tier() == Some(UNRESTRICTED_TIER)
    }
}

#[derive(Clone, Copy)]
struct Pair {
    first: usize,
    second: usize,
    group: Group,
}

#[derive(Clone, Copy)]
struct Game {
    pair: usize,
    seed: u64,
    rotation: u32,
}

#[derive(Clone, Copy, Default)]
struct Tally {
    games: u32,
    thinking: Thinking,
    commands: u32,
    rejected: u32,
}

struct Played {
    winner: Option<usize>,
    reason: &'static str,
    tick: u32,
    seats: [Tally; SEATS],
}

impl Played {
    fn first_points(&self) -> f64 {
        match self.winner {
            Some(0) => 1.0,
            Some(_) => 0.0,
            None => 0.5,
        }
    }
}

pub fn run_ladder(options: &LadderOptions) -> Result<LadderReport, String> {
    if options.games == 0 || !options.games.is_multiple_of(2) {
        return Err(format!("每一对的局数要是正偶数，现在是 {}", options.games));
    }
    let (contenders, pairs) = lineup(options);
    if pairs.is_empty() {
        return Err("选中的难度里凑不出一对陪练".into());
    }
    let games: Vec<Game> = (0..pairs.len())
        .flat_map(|pair| {
            (0..u64::from(options.games / 2)).flat_map(move |map| {
                (0..SEATS as u32).map(move |rotation| Game { pair, seed: options.seed.wrapping_add(map), rotation })
            })
        })
        .collect();
    let workers = pool::workers(options.jobs, games.len());
    let started = Instant::now();
    let played: Vec<Played> = pool::run_all(workers, games.len(), |index| {
        let game = games[index];
        play(options, &contenders, pairs[game.pair], game)
    })?
    .into_iter()
    .collect::<Result<_, _>>()?;
    let elapsed_ms = started.elapsed().as_millis() as u64;
    let results = Results { contenders: &contenders, pairs: &pairs, games: &games, played: &played };
    Ok(LadderReport {
        ruleset: options.ruleset.clone(),
        games_per_pair: options.games,
        seed: options.seed,
        jobs: workers,
        elapsed_ms,
        pairs: results.pair_reports(),
        s1: results.s1(),
        s2: results.s2(),
        bots: results.bot_reports(),
        games: results.game_reports(),
    })
}

fn lineup(options: &LadderOptions) -> (Vec<Contender>, Vec<Pair>) {
    let mut contenders: Vec<Contender> = snw_bots::catalog()
        .iter()
        .filter(|entry| entry.info.tier().is_some_and(|tier| options.tiers.is_empty() || options.tiers.contains(&tier)))
        .map(|entry| Contender { entry, level: None })
        .collect();
    let mut pairs = Vec::new();
    for a in 0..contenders.len() {
        for b in a + 1..contenders.len() {
            let (first, second) = if contenders[b].tier() > contenders[a].tier() { (b, a) } else { (a, b) };
            if contenders[first].tier() - contenders[second].tier() <= 1 {
                pairs.push(Pair { first, second, group: Group::Tiers });
            }
        }
    }
    pairs.sort_by_key(|pair| {
        let (upper, lower) = (contenders[pair.first].tier(), contenders[pair.second].tier());
        (upper == lower, std::cmp::Reverse(upper), pair.first, pair.second)
    });
    if options.kernels {
        let styles = snw_bots::catalog()
            .iter()
            .filter(|entry| entry.levels.contains(&Level::Full) && entry.levels.contains(&Level::Simple));
        for entry in styles {
            let first = contenders.len();
            contenders.push(Contender { entry, level: Some(Level::Full) });
            contenders.push(Contender { entry, level: Some(Level::Simple) });
            pairs.push(Pair { first, second: first + 1, group: Group::Kernels });
        }
    }
    (contenders, pairs)
}

fn play(options: &LadderOptions, contenders: &[Contender], pair: Pair, game: Game) -> Result<Played, String> {
    let entrants = [pair.first, pair.second]
        .into_iter()
        .map(|index| {
            let contender = contenders[index];
            let params = options.params.get(contender.entry.info.name).map_or(&[][..], Vec::as_slice);
            let bot = contender.entry.create_at(params, contender.level).map_err(|error| error.to_string())?;
            Ok(Entrant { name: contender.name(), agent: Agent::Builtin(bot) })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let setup = MatchSetup {
        seed: game.seed,
        teams: (0..SEATS).map(|seat| vec![seat]).collect(),
        spawn_rotation: game.rotation,
    };
    let run = RunOptions { timing: Timing::Unlimited, match_id: format!("m-{:016x}", game.seed) };
    let report = Runner::new(options.rules.clone(), &setup, entrants, run, None)
        .and_then(Runner::run)
        .map_err(|error| format!("种子 {} 出生位轮换 {} 的对局出错：{error}", game.seed, game.rotation))?;
    Ok(played_from(&report))
}

fn played_from(report: &MatchReport) -> Played {
    let outcome = &report.outcome;
    let winner = outcome
        .winner_team
        .and_then(|team| report.seats.iter().find(|seat| seat.team == team))
        .map(|seat| seat.entrant);
    let mut seats = [Tally::default(); SEATS];
    for seat in &report.seats {
        seats[seat.entrant] =
            Tally { games: 1, thinking: seat.thinking, commands: seat.commands, rejected: seat.rejected };
    }
    Played { winner, reason: outcome.reason.name(), tick: outcome.tick, seats }
}

fn verdict(label: String, points: f64, games: u32, target_pct: f64, floor_pct: f64) -> Verdict {
    let (low, high) = wilson(points, f64::from(games));
    let score = pct(points, f64::from(games));
    Verdict {
        label,
        judged: true,
        games,
        score_pct: score,
        low_pct: low,
        high_pct: high,
        target_pct,
        floor_pct,
        passed: games > 0 && score >= target_pct && low >= floor_pct,
    }
}

struct Results<'a> {
    contenders: &'a [Contender],
    pairs: &'a [Pair],
    games: &'a [Game],
    played: &'a [Played],
}

impl Results<'_> {
    fn of_pair(&self, index: usize) -> impl Iterator<Item = &Played> {
        self.games.iter().zip(self.played).filter(move |(game, _)| game.pair == index).map(|(_, played)| played)
    }

    fn points(&self, pairs: &[usize]) -> (f64, u32) {
        pairs
            .iter()
            .flat_map(|index| self.of_pair(*index))
            .fold((0.0, 0), |(points, games), played| (points + played.first_points(), games + 1))
    }

    fn pair_reports(&self) -> Vec<PairReport> {
        self.pairs
            .iter()
            .enumerate()
            .map(|(index, pair)| {
                let results: Vec<&Played> = self.of_pair(index).collect();
                let wins = results.iter().filter(|result| result.winner == Some(0)).count() as u32;
                let losses = results.iter().filter(|result| result.winner == Some(1)).count() as u32;
                let count = results.len() as u32;
                let (first, second) = (self.contenders[pair.first], self.contenders[pair.second]);
                PairReport {
                    first: first.name(),
                    second: second.name(),
                    group: pair.group,
                    same_tier: pair.group == Group::Tiers && first.tier() == second.tier(),
                    games: count,
                    wins,
                    draws: count - wins - losses,
                    losses,
                    score_pct: pct(f64::from(wins) + f64::from(count - wins - losses) / 2.0, f64::from(count)),
                }
            })
            .collect()
    }

    fn s1(&self) -> Vec<Verdict> {
        let mut tiers: Vec<u32> = self.contenders.iter().filter(|c| c.level.is_none()).map(Contender::tier).collect();
        tiers.sort_unstable();
        tiers.dedup();
        tiers
            .windows(2)
            .filter(|window| window[1] == window[0] + 1 && window[1] <= S1_TOP_TIER)
            .map(|window| {
                let (lower, upper) = (window[0], window[1]);
                let chosen: Vec<usize> = (0..self.pairs.len())
                    .filter(|index| {
                        let pair = self.pairs[*index];
                        pair.group == Group::Tiers
                            && self.contenders[pair.first].tier() == upper
                            && self.contenders[pair.second].tier() == lower
                    })
                    .collect();
                let (points, games) = self.points(&chosen);
                verdict(format!("难度 {upper} 对难度 {lower}"), points, games, S1_TARGET_PCT, S1_FLOOR_PCT)
            })
            .collect()
    }

    fn s2(&self) -> Vec<Verdict> {
        let chosen: Vec<usize> =
            (0..self.pairs.len()).filter(|index| self.pairs[*index].group == Group::Kernels).collect();
        if chosen.is_empty() {
            return Vec::new();
        }
        let (points, games) = self.points(&chosen);
        let mut verdicts = vec![verdict("全部流派合并".into(), points, games, S2_TARGET_PCT, S2_FLOOR_PCT)];
        verdicts.extend(chosen.iter().map(|index| {
            let (points, games) = self.points(&[*index]);
            let name = self.contenders[self.pairs[*index].first].entry.info.name;
            Verdict {
                judged: false,
                ..verdict(format!("{name} 完整内核对简化内核"), points, games, S2_TARGET_PCT, S2_FLOOR_PCT)
            }
        }));
        verdicts
    }

    fn bot_reports(&self) -> Vec<BotReport> {
        let mut tallies = vec![Tally::default(); self.contenders.len()];
        for (game, result) in self.games.iter().zip(self.played) {
            let pair = self.pairs[game.pair];
            for (seat, contender) in [pair.first, pair.second].into_iter().enumerate() {
                let tally = &mut tallies[contender];
                let other = result.seats[seat];
                tally.games += other.games;
                tally.thinking.merge(other.thinking);
                tally.commands += other.commands;
                tally.rejected += other.rejected;
            }
        }
        self.contenders
            .iter()
            .zip(tallies)
            .filter(|(_, tally)| tally.games > 0)
            .map(|(contender, tally)| {
                let average_us = tally.thinking.average_ns() as f64 / 1000.0;
                let rejected_pct = pct(f64::from(tally.rejected), f64::from(tally.commands));
                BotReport {
                    name: contender.name(),
                    role: contender.role(),
                    games: tally.games,
                    decisions: tally.thinking.decisions,
                    average_us,
                    longest_us: tally.thinking.longest_ns as f64 / 1000.0,
                    commands: tally.commands,
                    rejected: tally.rejected,
                    rejected_pct,
                    rejected_ok: contender.unrestricted() || rejected_pct <= REJECTED_LIMIT_PCT,
                    time_ok: average_us <= DECISION_LIMIT_US,
                }
            })
            .collect()
    }

    fn game_reports(&self) -> Vec<GameReport> {
        self.games
            .iter()
            .zip(self.played)
            .map(|(game, result)| {
                let pair = self.pairs[game.pair];
                let seats = [pair.first, pair.second];
                GameReport {
                    first: self.contenders[pair.first].name(),
                    second: self.contenders[pair.second].name(),
                    seed: game.seed,
                    rotation: game.rotation,
                    winner: result.winner.map(|seat| self.contenders[seats[seat]].name()),
                    reason: result.reason,
                    tick: result.tick,
                }
            })
            .collect()
    }
}

fn print_verdicts(title: &str, verdicts: &[Verdict], empty: &str) {
    println!("{title}");
    if verdicts.is_empty() {
        println!("  {empty}");
    }
    for verdict in verdicts {
        println!(
            "  {}：{} 局，得分 {:.1}%，95% 置信区间 {:.1}% 到 {:.1}%，{}",
            verdict.label,
            verdict.games,
            verdict.score_pct,
            verdict.low_pct,
            verdict.high_pct,
            match (verdict.judged, verdict.passed) {
                (false, _) => "只统计",
                (true, true) => "达标",
                (true, false) => "未达标",
            }
        );
    }
}

pub fn print_ladder(report: &LadderReport) {
    println!(
        "陪练梯队：{}，每对 {} 局（{} 张地图，每张轮换出生位各打一次），种子从 {} 起，{} 个线程，用时 {}.{} 秒",
        report.ruleset,
        report.games_per_pair,
        report.games_per_pair / 2,
        report.seed,
        report.jobs,
        report.elapsed_ms / 1000,
        report.elapsed_ms % 1000 / 100
    );
    println!();
    println!("各对的胜负（前者的得分，平局算半局）");
    for pair in &report.pairs {
        let note = match pair.group {
            Group::Kernels => "，计入 S2",
            Group::Tiers if pair.same_tier => "，同级只统计",
            Group::Tiers if pair.score_pct < 50.0 => "，低于 50%，要对应《陪练脚本规格》第 4 节写明的弱点",
            Group::Tiers => "",
        };
        println!(
            "  {} 对 {}：{} 局，胜 {}，平 {}，负 {}，得分 {:.1}%{note}",
            pair.first, pair.second, pair.games, pair.wins, pair.draws, pair.losses, pair.score_pct
        );
    }
    println!();
    print_verdicts(
        &format!("指标 S1（目标不低于 {S1_TARGET_PCT:.0}%，硬线不低于 {S1_FLOOR_PCT:.0}%）"),
        &report.s1,
        "选中的难度里没有相邻的两级",
    );
    println!();
    print_verdicts(
        &format!("指标 S2（目标不低于 {S2_TARGET_PCT:.0}%，硬线不低于 {S2_FLOOR_PCT:.0}%）"),
        &report.s2,
        "这次没有比较内核",
    );
    println!();
    println!(
        "陪练的决策用时和指令（被拒绝的上限 {REJECTED_LIMIT_PCT:.0}%，木桩和随机除外；平均用时上限 {DECISION_LIMIT_US:.0} 微秒）"
    );
    for bot in &report.bots {
        let mut flags = Vec::new();
        if !bot.rejected_ok {
            flags.push("被拒绝的指令超过上限");
        }
        if !bot.time_ok {
            flags.push("平均用时超过上限");
        }
        let flags = if flags.is_empty() { String::new() } else { format!("；{}", flags.join("，")) };
        println!(
            "  {}（{}）：{} 局，决策 {} 次，平均 {:.1} 微秒，最长 {:.1} 微秒；指令 {} 条，被拒绝 {} 条（{:.2}%）{flags}",
            bot.name,
            bot.role,
            bot.games,
            bot.decisions,
            bot.average_us,
            bot.longest_us,
            bot.commands,
            bot.rejected,
            bot.rejected_pct
        );
    }
}
