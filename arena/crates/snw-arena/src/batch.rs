use std::collections::BTreeMap;
use std::time::Instant;

use serde::Serialize;
use snw_core::MatchSetup;
use snw_protocol::{Rules, UnitKind};

use snw_bots::{BotEntry, Level};

use crate::pool;
use crate::runner::{Activity, Agent, Entrant, MatchReport, RunOptions, Runner, Thinking, Timing};
use crate::stats::{median, pct, wilson};

// Why: 《数值调优标准》W6：在时间上限的 15% 之前结束的对局算过早结束。
const SHORT_PCT: u64 = 15;

pub struct BatchOptions {
    pub rules: Rules,
    pub ruleset: String,
    pub players: Vec<String>,
    pub teams: Vec<Vec<usize>>,
    pub maps: u32,
    pub seed: u64,
    pub jobs: usize,
    pub timing: Timing,
}

#[derive(Clone, Debug, Serialize)]
pub struct BatchReport {
    pub ruleset: String,
    pub players: Vec<String>,
    pub teams: Vec<Vec<usize>>,
    pub maps: u32,
    pub rotations: u32,
    pub games: u32,
    pub seed: u64,
    pub jobs: usize,
    pub elapsed_ms: u64,
    pub entrants: Vec<EntrantReport>,
    pub endings: Endings,
    pub length: Length,
    pub records: Vec<GameRecord>,
}

#[derive(Clone, Debug, Serialize)]
pub struct EntrantReport {
    pub spec: String,
    pub games: u32,
    pub wins: u32,
    pub draws: u32,
    pub score_pct: f64,
    pub low_pct: f64,
    pub high_pct: f64,
    pub ranks: BTreeMap<u32, u32>,
    pub decisions: u32,
    pub average_us: f64,
    pub longest_us: f64,
    pub commands: u32,
    pub rejected: u32,
    pub rejected_pct: f64,
    pub conduct: Vec<ConductReport>,
    pub trained: BTreeMap<&'static str, u32>,
    pub unit_spend: BTreeMap<&'static str, u32>,
    pub units_lost_value: u32,
    pub structures_lost_value: u32,
    pub outages: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct ConductReport {
    pub rule: &'static str,
    pub broken: u32,
    pub games: u32,
    pub broken_pct: f64,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Endings {
    pub core_kill: u32,
    pub vp: u32,
    pub time: u32,
    pub eliminated: u32,
    pub draws: u32,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Length {
    pub median_pct: f64,
    pub short_pct: f64,
    pub median_tick: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct GameRecord {
    pub seed: u64,
    pub rotation: u32,
    pub map: String,
    pub reason: &'static str,
    pub tick: u32,
    pub last_tick: u32,
    pub scores: Vec<f64>,
    pub winners: Vec<usize>,
    #[serde(skip)]
    pub homes: Vec<(i32, i32)>,
    #[serde(skip)]
    pub extent: i32,
}

pub struct Played {
    pub record: GameRecord,
    pub seats: Vec<SeatTally>,
}

#[derive(Clone, Debug, Default)]
pub struct SeatTally {
    pub rank: u32,
    pub thinking: Thinking,
    pub commands: u32,
    pub rejected: u32,
    pub conduct: Vec<(&'static str, bool)>,
    pub activity: Activity,
}

// Why: N 支队伍的对局里第 k 名得 (N − k) ÷ (N − 1) 分，并列的取所占名次的平均（《数值调优标准》第 5 节）。
pub fn team_score(rank: u32, tied: u32, teams: u32) -> f64 {
    if teams < 2 {
        return 1.0;
    }
    let positions = rank..rank + tied.max(1);
    let sum: f64 =
        positions.clone().map(|position| f64::from(teams - position.min(teams)) / f64::from(teams - 1)).sum();
    sum / f64::from(positions.count() as u32)
}

pub fn summarize(report: &MatchReport, entrants: usize, last_tick: u32, seed: u64, rotation: u32) -> Played {
    let outcome = &report.outcome;
    let teams = outcome.ranking.len() as u32;
    let mut seats = vec![SeatTally::default(); entrants];
    let mut scores = vec![0.0; entrants];
    let mut homes = vec![(0, 0); entrants];
    for seat in &report.seats {
        homes[seat.entrant] = seat.home;
        let Some(entry) = outcome.ranking.iter().find(|entry| entry.team == seat.team) else {
            continue;
        };
        let tied = outcome.ranking.iter().filter(|other| other.rank == entry.rank).count() as u32;
        scores[seat.entrant] = team_score(entry.rank, tied, teams);
        seats[seat.entrant] = SeatTally {
            rank: entry.rank,
            thinking: seat.thinking,
            commands: seat.commands,
            rejected: seat.rejected,
            conduct: seat.conduct.iter().map(|conduct| (conduct.rule, conduct.kept)).collect(),
            activity: seat.activity,
        };
    }
    let winners =
        report.seats.iter().filter(|seat| outcome.winner_team == Some(seat.team)).map(|seat| seat.entrant).collect();
    let record = GameRecord {
        seed,
        rotation,
        map: report.map_label.clone(),
        reason: outcome.reason.name(),
        tick: outcome.tick,
        last_tick,
        scores,
        winners,
        homes,
        extent: report.extent,
    };
    Played { record, seats }
}

pub fn run_batch(options: &BatchOptions) -> Result<BatchReport, String> {
    if options.maps == 0 {
        return Err("地图数要是正整数".into());
    }
    let rotations = options.teams.len() as u32;
    let games: Vec<(u64, u32)> = (0..u64::from(options.maps))
        .flat_map(|map| (0..rotations).map(move |rotation| (options.seed.wrapping_add(map), rotation)))
        .collect();
    let workers = pool::workers(options.jobs, games.len());
    let started = Instant::now();
    let played: Vec<Played> = pool::run_all(workers, games.len(), |index| {
        let (seed, rotation) = games[index];
        play(options, seed, rotation)
    })?
    .into_iter()
    .collect::<Result<_, _>>()?;
    Ok(report(options, rotations, workers, started.elapsed().as_millis() as u64, played))
}

fn play(options: &BatchOptions, seed: u64, rotation: u32) -> Result<Played, String> {
    let max_line_bytes = options.rules.limits.max_line_bytes as usize;
    let entrants =
        options.players.iter().map(|spec| crate::make_entrant(spec, max_line_bytes)).collect::<Result<Vec<_>, _>>()?;
    play_entrants(&options.rules, entrants, &options.teams, options.timing, seed, rotation)
}

pub fn play_entrants(
    rules: &Rules,
    entrants: Vec<Entrant>,
    teams: &[Vec<usize>],
    timing: Timing,
    seed: u64,
    rotation: u32,
) -> Result<Played, String> {
    let count = entrants.len();
    let setup = MatchSetup { seed, teams: teams.to_vec(), spawn_rotation: rotation };
    let run = RunOptions { timing, match_id: format!("m-{seed:016x}") };
    let runner = Runner::new(rules.clone(), &setup, entrants, run, None).map_err(|error| error.to_string())?;
    let last_tick = runner.last_tick();
    let report = runner.run().map_err(|error| format!("种子 {seed} 出生位轮换 {rotation} 的对局出错：{error}"))?;
    Ok(summarize(&report, count, last_tick, seed, rotation))
}

#[derive(Clone)]
pub struct Builtin {
    pub entry: &'static BotEntry,
    pub level: Option<Level>,
    pub overrides: Vec<(String, i64)>,
}

impl Builtin {
    pub fn new(entry: &'static BotEntry, overrides: Vec<(String, i64)>) -> Builtin {
        Builtin { entry, level: None, overrides }
    }

    pub fn entrant(&self) -> Result<Entrant, String> {
        let bot = self.entry.create_at(&self.overrides, self.level).map_err(|error| error.to_string())?;
        Ok(Entrant { name: self.entry.info.name.to_owned(), agent: Agent::Builtin(bot) })
    }
}

// Why: 调优用的对局全是两个内置脚本 1 对 1，不计时，和陪练梯队的设置一致。
pub fn duel(rules: &Rules, first: &Builtin, second: &Builtin, seed: u64, rotation: u32) -> Result<Played, String> {
    let entrants = vec![first.entrant()?, second.entrant()?];
    play_entrants(rules, entrants, &[vec![0], vec![1]], Timing::Unlimited, seed, rotation)
}

pub fn entrant_report(spec: &str, rules: &Rules, tallies: &[(&SeatTally, f64)]) -> EntrantReport {
    let games = tallies.len() as u32;
    let points: f64 = tallies.iter().map(|(_, score)| score).sum();
    let wins = tallies.iter().filter(|(tally, score)| tally.rank == 1 && *score >= 1.0).count() as u32;
    let draws = tallies.iter().filter(|(_, score)| *score > 0.0 && *score < 1.0).count() as u32;
    let (low, high) = wilson(points, f64::from(games));
    let mut thinking = Thinking::default();
    let mut activity = Activity::default();
    let mut ranks = BTreeMap::new();
    let mut conduct: BTreeMap<&'static str, (u32, u32)> = BTreeMap::new();
    let (mut commands, mut rejected) = (0, 0);
    for (tally, _) in tallies {
        thinking.merge(tally.thinking);
        activity.merge(&tally.activity);
        *ranks.entry(tally.rank).or_insert(0) += 1;
        commands += tally.commands;
        rejected += tally.rejected;
        for (rule, kept) in &tally.conduct {
            let entry = conduct.entry(rule).or_insert((0, 0));
            entry.0 += u32::from(!kept);
            entry.1 += 1;
        }
    }
    let trained: BTreeMap<&'static str, u32> = UnitKind::ALL
        .iter()
        .filter(|kind| activity.trained[**kind as usize] > 0)
        .map(|kind| (kind.name(), activity.trained[*kind as usize]))
        .collect();
    let unit_spend = UnitKind::ALL
        .iter()
        .filter(|kind| activity.trained[**kind as usize] > 0)
        .map(|kind| (kind.name(), activity.unit_spend[*kind as usize]))
        .collect();
    EntrantReport {
        spec: spec.to_owned(),
        games,
        wins,
        draws,
        score_pct: pct(points, f64::from(games)),
        low_pct: low,
        high_pct: high,
        ranks,
        decisions: thinking.decisions,
        average_us: thinking.average_ns() as f64 / 1000.0,
        longest_us: thinking.longest_ns as f64 / 1000.0,
        commands,
        rejected,
        rejected_pct: pct(f64::from(rejected), f64::from(commands)),
        conduct: conduct
            .into_iter()
            .map(|(rule, (broken, games))| ConductReport {
                rule,
                broken,
                games,
                broken_pct: pct(f64::from(broken), f64::from(games)),
            })
            .collect(),
        trained,
        unit_spend,
        units_lost_value: Activity::unit_value(rules, &activity.lost_units),
        structures_lost_value: activity.structure_value(rules),
        outages: activity.outages,
    }
}

pub fn endings(records: &[&GameRecord]) -> (Endings, Length) {
    let mut endings = Endings::default();
    for record in records {
        match record.reason {
            "core_kill" => endings.core_kill += 1,
            "vp" => endings.vp += 1,
            "time" => endings.time += 1,
            _ => endings.eliminated += 1,
        }
        if record.winners.is_empty() {
            endings.draws += 1;
        }
    }
    let mut ticks: Vec<u64> =
        records.iter().map(|record| u64::from(record.tick) * 1000 / u64::from(record.last_tick.max(1))).collect();
    let short = ticks.iter().filter(|permille| **permille < SHORT_PCT * 10).count();
    let median_permille = median(&mut ticks);
    let mut raw: Vec<u64> = records.iter().map(|record| u64::from(record.tick)).collect();
    let length = Length {
        median_pct: median_permille as f64 / 10.0,
        short_pct: pct(short as f64, records.len() as f64),
        median_tick: median(&mut raw) as u32,
    };
    (endings, length)
}

fn report(options: &BatchOptions, rotations: u32, jobs: usize, elapsed_ms: u64, played: Vec<Played>) -> BatchReport {
    let entrants = options
        .players
        .iter()
        .enumerate()
        .map(|(index, spec)| {
            let tallies: Vec<(&SeatTally, f64)> =
                played.iter().map(|game| (&game.seats[index], game.record.scores[index])).collect();
            entrant_report(spec, &options.rules, &tallies)
        })
        .collect();
    let records: Vec<&GameRecord> = played.iter().map(|game| &game.record).collect();
    let (endings, length) = endings(&records);
    BatchReport {
        ruleset: options.ruleset.clone(),
        players: options.players.clone(),
        teams: options.teams.clone(),
        maps: options.maps,
        rotations,
        games: played.len() as u32,
        seed: options.seed,
        jobs,
        elapsed_ms,
        entrants,
        endings,
        length,
        records: played.into_iter().map(|game| game.record).collect(),
    }
}

pub fn print_endings(games: u32, endings: &Endings, length: &Length) {
    let share = |count: u32| pct(f64::from(count), f64::from(games));
    println!(
        "结束方式：拆光核心 {}（{:.1}%），胜利点达标 {}（{:.1}%），时间用完 {}（{:.1}%），平局 {}（{:.1}%）",
        endings.core_kill,
        share(endings.core_kill),
        endings.vp,
        share(endings.vp),
        endings.time,
        share(endings.time),
        endings.draws,
        share(endings.draws)
    );
    println!(
        "对局长度：中位数 {} tick，占时间上限 {:.1}%；在时间上限的 {SHORT_PCT}% 之前结束的 {:.1}%",
        length.median_tick, length.median_pct, length.short_pct
    );
}

pub fn unit_title(name: &str) -> &str {
    match name {
        "infantry" => "步兵",
        "raider" => "游骑",
        "heavy" => "重甲",
        "siege" => "攻城炮",
        "truck" => "补给车",
        "pioneer" => "前进车",
        "scout" => "侦察车",
        "sapper" => "工兵",
        "gunship" => "武装直升机",
        "flak" => "防空车",
        "destroyer" => "歼击车",
        "assault" => "突击兵",
        other => other,
    }
}

pub fn print_entrant(entrant: &EntrantReport) {
    let ranks: Vec<String> = entrant.ranks.iter().map(|(rank, count)| format!("第 {rank} 名 {count} 次")).collect();
    println!(
        "  {}：{} 局，胜 {}，平 {}，得分 {:.1}%（95% 置信区间 {:.1}% 到 {:.1}%）；{}",
        entrant.spec,
        entrant.games,
        entrant.wins,
        entrant.draws,
        entrant.score_pct,
        entrant.low_pct,
        entrant.high_pct,
        ranks.join("，")
    );
    println!(
        "    决策 {} 次，平均 {:.1} 微秒，最长 {:.1} 微秒；指令 {} 条，被拒绝 {} 条（{:.2}%）；大面积断电 {} 次",
        entrant.decisions,
        entrant.average_us,
        entrant.longest_us,
        entrant.commands,
        entrant.rejected,
        entrant.rejected_pct,
        entrant.outages
    );
    if !entrant.trained.is_empty() {
        let trained: Vec<String> = entrant
            .trained
            .iter()
            .map(|(kind, count)| {
                format!("{} {count}（花费 {}）", unit_title(kind), entrant.unit_spend.get(kind).copied().unwrap_or(0))
            })
            .collect();
        println!("    训练：{}", trained.join("，"));
    }
    println!("    损失：部队价值 {}，建筑价值 {}", entrant.units_lost_value, entrant.structures_lost_value);
    for conduct in &entrant.conduct {
        println!(
            "    行为约束“{}”：{} 局里违反 {} 局（{:.1}%）",
            conduct.rule, conduct.games, conduct.broken, conduct.broken_pct
        );
    }
}

pub fn print_batch(report: &BatchReport) {
    let teams: Vec<String> = report
        .teams
        .iter()
        .map(|team| team.iter().map(|index| report.players[*index].clone()).collect::<Vec<_>>().join(" + "))
        .collect();
    println!(
        "批量对战：{}，{}；{} 张地图，每张轮换出生位 {} 次，共 {} 局；种子从 {} 起，{} 个线程，用时 {}.{} 秒",
        report.ruleset,
        teams.join(" 对 "),
        report.maps,
        report.rotations,
        report.games,
        report.seed,
        report.jobs,
        report.elapsed_ms / 1000,
        report.elapsed_ms % 1000 / 100
    );
    println!();
    println!("各参赛方（得分：胜 1 分，平 0.5 分；多队按名次折算）");
    for entrant in &report.entrants {
        print_entrant(entrant);
    }
    println!();
    print_endings(report.games, &report.endings, &report.length);
}
