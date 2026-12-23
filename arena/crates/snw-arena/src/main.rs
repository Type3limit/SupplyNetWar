mod batch;
mod cpu;
mod ladder;
mod pool;
mod process;
mod runner;
mod search;
mod serve;
mod stats;
mod tune;
mod units;
mod usage;
mod view;

use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{SystemTime, UNIX_EPOCH};

use clap::{Args, Parser, Subcommand, ValueEnum};
use snw_bots::{Level, ParamError, Params};
use snw_core::replay::{ReplayLine, Resimulation};
use snw_core::{MatchSetup, World};
use snw_mapgen::generate;
use snw_protocol::{COORDS_PER_CELL, Rules, Ruleset};

use crate::ladder::{LadderOptions, print_ladder, run_ladder};
use crate::process::{ScriptProcess, launch_for};
use crate::runner::{Agent, Entrant, MatchReport, RunOptions, Runner, Timing};

const STDERR_CAP_BYTES: usize = 1 << 20;

#[derive(Parser)]
#[command(name = "arena", about = "补给网战争的比赛引擎")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// 任意数量的脚本打一局，输出结果，可选写出回放
    Run(RunArgs),
    /// 把一个内置陪练当作独立的脚本进程运行；加 --info 输出它的说明，加 --list 列出全部陪练
    Bot(BotArgs),
    /// 陪练梯队两两对打，流派基准的完整内核对简化内核：输出各对的胜负、指标 S1 和 S2、每个陪练的决策用时和被拒绝的指令
    Ladder(LadderArgs),
    /// 同一组参赛方在多张地图上批量对战，每张地图轮换出生位各打一次，输出胜率、名次分布、结束方式、对局长度和行为约束
    Batch(BatchArgs),
    /// 用连续减半为一个基准脚本搜索参数，对手池是全部基准脚本
    Search(SearchArgs),
    /// 跑一次调优评估：搜索基准脚本的参数，测《数值调优标准》第 6 节的指标，在 reports 目录写出 Markdown 和 JSON 报告
    Tune(TuneArgs),
    /// 按种子、人数和分队生成并打印一张地图
    Map(MapArgs),
    /// 读取回放，重新模拟并核对局面校验值和结果，再列出每个选手用了哪些机制、哪些没用到
    Report(ReportArgs),
    /// 在本机起一个只监听 127.0.0.1 的网页服务，用浏览器播放回放
    View(ViewArgs),
}

#[derive(Clone, Copy, ValueEnum)]
enum RulesetArg {
    Basic,
    Full,
}

#[derive(Clone, Copy, ValueEnum)]
enum FeatureArg {
    Capture,
    Storm,
    Overdrive,
    Cable,
    Doctrine,
    Flank,
    Strategy,
}

#[derive(Clone, Copy, ValueEnum)]
enum TimingArg {
    Cpu,
    Wall,
}

#[derive(Args)]
struct RulesArgs {
    /// rules.json 的路径
    #[arg(long, default_value = "rules.json")]
    rules: PathBuf,
    /// 规则集：full 按规则文件里 features 的开关打，basic 把这些机制全部关掉
    #[arg(long, value_enum, default_value = "full")]
    ruleset: RulesetArg,
    /// 在规则集之上再打开的机制，可以重复；暗线和学说还没有实现，打开会报错
    #[arg(long = "feature", value_enum)]
    features: Vec<FeatureArg>,
    /// 双人局配对出生区矿脉，保留随机出生偏移与其他地形
    #[arg(long)]
    paired_duel: bool,
}

#[derive(Args)]
struct RunArgs {
    /// 参赛方：内置陪练写名字，可带参数，如 t11_rusher:extra=3,depart_cargo=200；脚本写 .py、.js 文件或带 bot.json 的目录
    #[arg(long = "player", required = true)]
    players: Vec<String>,
    /// 分队，用 | 分开各队，用 , 分开队员，编号是 --player 的顺序（从 0 起），如 0,1|2,3；省略时每人一队
    #[arg(long)]
    teams: Option<String>,
    /// 对局种子，十进制或 0x 开头的十六进制；省略时随机
    #[arg(long)]
    seed: Option<String>,
    /// 出生位轮换的步数
    #[arg(long, default_value_t = 0)]
    rotation: u32,
    #[command(flatten)]
    rules: RulesArgs,
    /// 回放文件的输出路径
    #[arg(long)]
    replay: Option<PathBuf>,
    /// 计时方式：cpu 按脚本进程消耗的 CPU 时间，wall 按真实时间
    #[arg(long, value_enum, default_value = "cpu")]
    timing: TimingArg,
    /// 关闭时间限制，方便调试
    #[arg(long)]
    no_time_limit: bool,
}

#[derive(Args)]
struct BotArgs {
    /// 陪练的名字
    name: Option<String>,
    /// 覆盖参数，写法是 名字=整数，可以重复
    #[arg(long = "param")]
    params: Vec<String>,
    /// 输出陪练的说明后退出
    #[arg(long)]
    info: bool,
    /// 列出全部内置陪练
    #[arg(long)]
    list: bool,
}

#[derive(Args)]
struct LadderArgs {
    /// 每一对打的局数，要是偶数：每张地图轮换出生位各打一次
    #[arg(long, default_value_t = 20)]
    games: u32,
    /// 第一张地图的种子，十进制或 0x 开头的十六进制；之后的地图依次加 1
    #[arg(long, default_value = "1")]
    seed: String,
    /// 同时跑的对局数；省略时取本机的逻辑核数
    #[arg(long)]
    jobs: Option<usize>,
    /// 参加的难度，用逗号分开，如 0,1；省略时取全部陪练
    #[arg(long, value_delimiter = ',')]
    tiers: Vec<u32>,
    /// 不跑指标 S2，即各流派基准的完整内核对简化内核
    #[arg(long)]
    no_s2: bool,
    #[command(flatten)]
    rules: RulesArgs,
    /// 输出 JSON，包括每一局的结果
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
struct BatchArgs {
    /// 参赛方，写法同 run 的 --player；内置陪练可加 @simple 或 @full 选内核，如 b0_balanced@simple:attack_pop=40
    #[arg(long = "player", required = true)]
    players: Vec<String>,
    /// 分队，写法同 run 的 --teams；省略时每人一队
    #[arg(long)]
    teams: Option<String>,
    /// 地图数；每张地图按队伍数轮换出生位各打一次
    #[arg(long, default_value_t = 10)]
    maps: u32,
    /// 第一张地图的种子，十进制或 0x 开头的十六进制；之后的地图依次加 1
    #[arg(long, default_value = "1")]
    seed: String,
    /// 同时跑的对局数；省略时取本机的逻辑核数
    #[arg(long)]
    jobs: Option<usize>,
    #[command(flatten)]
    rules: RulesArgs,
    /// 计时方式：cpu 按脚本进程消耗的 CPU 时间，wall 按真实时间
    #[arg(long, value_enum, default_value = "cpu")]
    timing: TimingArg,
    /// 输出 JSON，包括每一局的结果
    #[arg(long)]
    json: bool,
}

#[derive(Clone, Copy, ValueEnum)]
enum StartArg {
    Scratch,
    Warm,
}

#[derive(Args)]
struct SearchArgs {
    /// 要搜索参数的基准脚本
    bot: String,
    /// 从头搜在整个取值范围内抽取候选；热启动在当前参数附近抽取
    #[arg(long, value_enum, default_value = "scratch")]
    start: StartArg,
    /// 候选组数
    #[arg(long, default_value_t = 32)]
    candidates: usize,
    /// 轮数；每轮淘汰一半候选，留下的候选地图数加倍
    #[arg(long, default_value_t = 5)]
    rounds: u32,
    /// 抽样候选用的随机种子
    #[arg(long, default_value = "1")]
    seed: String,
    /// 第一张地图的种子
    #[arg(long, default_value = "100000")]
    maps: String,
    /// 对手池里各基准脚本的参数，写法同 run 的 --player，如 b1_rush:wave=20；没写的用默认参数
    #[arg(long = "pool")]
    pool: Vec<String>,
    /// 同时跑的对局数；省略时取本机的逻辑核数
    #[arg(long)]
    jobs: Option<usize>,
    #[command(flatten)]
    rules: RulesArgs,
    /// 输出 JSON
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
struct TuneArgs {
    /// 参数搜索：scratch 从头搜两轮并做收敛检查，warm 在上一份报告的参数附近搜一轮，none 不搜、用 --params-from 或默认参数
    #[arg(long, default_value = "scratch")]
    search: String,
    /// 读取上一份报告（JSON）里的基准脚本参数，用作热启动的起点或不搜时的参数
    #[arg(long)]
    params_from: Option<PathBuf>,
    /// 流派矩阵每组对阵的局数，要是偶数；标准档是 400
    #[arg(long, default_value_t = 400)]
    games: u32,
    /// 陪练梯队每一对的局数，要是偶数
    #[arg(long, default_value_t = 400)]
    ladder_games: u32,
    /// P1 镜像对局的总局数
    #[arg(long, default_value_t = 10_000)]
    p1_games: u32,
    /// U1 每种对阵每一边的局数
    #[arg(long, default_value_t = 25)]
    u1_per_side: u32,
    /// 收敛检查时最优参数和对手池打的局数
    #[arg(long, default_value_t = 4000)]
    check_games: u32,
    /// 从头搜的候选组数
    #[arg(long, default_value_t = 32)]
    candidates: usize,
    /// 从头搜的轮数
    #[arg(long, default_value_t = 5)]
    rounds: u32,
    /// 开发集种子的起点
    #[arg(long, default_value = "1")]
    seed: String,
    /// 同时跑的对局数；省略时取本机的逻辑核数
    #[arg(long)]
    jobs: Option<usize>,
    #[command(flatten)]
    rules: RulesArgs,
    /// 报告的目录
    #[arg(long, default_value = "reports")]
    out: PathBuf,
    /// 报告的文件名（不含扩展名）
    #[arg(long, default_value = "baseline")]
    name: String,
}

#[derive(Args)]
struct MapArgs {
    /// 地图种子，十进制或 0x 开头的十六进制
    #[arg(long, default_value = "1")]
    seed: String,
    /// 分队，写法同 run 的 --teams，例如 0|1 或 0,1|2,3
    #[arg(long, default_value = "0|1")]
    teams: String,
    #[command(flatten)]
    rules: RulesArgs,
}

#[derive(Args)]
struct ReportArgs {
    /// 回放文件
    replay: PathBuf,
    /// 只输出 JSON 格式的机制统计
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
struct ViewArgs {
    /// 回放文件
    replay: PathBuf,
    /// 播放器所在的目录，即 viewer 构建出的 dist
    #[arg(long, default_value = "viewer/dist")]
    viewer: PathBuf,
    /// 监听的端口；0 表示由系统分配空闲端口
    #[arg(long, default_value_t = 0)]
    port: u16,
    /// 只起网页服务，不打开浏览器
    #[arg(long)]
    no_open: bool,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let result = match cli.command {
        Commands::Run(args) => run(args),
        Commands::Bot(args) => bot(args),
        Commands::Ladder(args) => ladder(args),
        Commands::Batch(args) => batch(args),
        Commands::Search(args) => search_command(args),
        Commands::Tune(args) => tune_command(args),
        Commands::Map(args) => map(args),
        Commands::Report(args) => report(&args.replay, args.json),
        Commands::View(args) => view::view(view::ViewOptions {
            replay: args.replay,
            viewer: args.viewer,
            port: args.port,
            open: !args.no_open,
        }),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("arena：{message}");
            ExitCode::FAILURE
        }
    }
}

fn load_rules(args: &RulesArgs) -> Result<Rules, String> {
    let text =
        std::fs::read_to_string(&args.rules).map_err(|error| format!("读不到 {}：{error}", args.rules.display()))?;
    let rules = Rules::from_json(&text).map_err(|error| error.to_string())?;
    let mut rules = rules.with_ruleset(match args.ruleset {
        RulesetArg::Basic => Ruleset::Basic,
        RulesetArg::Full => Ruleset::Full,
    });
    rules.map.paired_duel |= args.paired_duel;
    for feature in &args.features {
        let switch = match feature {
            FeatureArg::Capture => &mut rules.features.capture,
            FeatureArg::Storm => &mut rules.features.storm,
            FeatureArg::Overdrive => &mut rules.features.overdrive,
            FeatureArg::Cable => &mut rules.features.cable,
            FeatureArg::Doctrine => &mut rules.features.doctrine,
            FeatureArg::Flank => &mut rules.features.flank,
            FeatureArg::Strategy => &mut rules.features.strategy,
        };
        *switch = true;
    }
    rules.validate().map_err(|error| error.to_string())?;
    Ok(rules)
}

fn parse_seed(text: &str) -> Result<u64, String> {
    let parsed = match text.strip_prefix("0x") {
        Some(hex) => u64::from_str_radix(hex, 16),
        None => text.parse::<u64>(),
    };
    parsed.map_err(|_| format!("种子 {text} 不是整数"))
}

fn fresh_seed() -> u64 {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_nanos());
    let mut rng = snw_protocol::rng::Rng::from_seed(nanos as u64 ^ u64::from(std::process::id()));
    rng.next_u64()
}

fn parse_teams(text: Option<&str>, players: usize) -> Result<Vec<Vec<usize>>, String> {
    let Some(text) = text else {
        return Ok((0..players).map(|player| vec![player]).collect());
    };
    text.split('|')
        .map(|team| {
            team.split(',')
                .map(|member| member.trim().parse::<usize>().map_err(|_| format!("分队写法不对：{text}")))
                .collect()
        })
        .collect()
}

type Overrides = Vec<(String, i64)>;

pub struct BotSpec {
    pub entry: &'static snw_bots::BotEntry,
    pub level: Option<Level>,
    pub overrides: Overrides,
}

// Why: 陪练写成 名字[@内核][:参数=值,...]，例如 b0_balanced@simple:attack_pop=40；内核只对用公共内核的陪练有意义。
pub fn parse_bot_spec(spec: &str) -> Option<Result<BotSpec, String>> {
    let (head, params) = spec.split_once(':').unwrap_or((spec, ""));
    let (name, level) = match head.split_once('@') {
        Some((name, level)) => (name, Some(level)),
        None => (head, None),
    };
    let entry = snw_bots::find(name)?;
    let level = match level.map(|text| Level::from_name(text).ok_or_else(|| format!("没有 {text} 这一档内核"))) {
        Some(Err(error)) => return Some(Err(error)),
        Some(Ok(level)) => Some(level),
        None => None,
    };
    let overrides: Result<Overrides, ParamError> =
        params.split(',').filter(|part| !part.is_empty()).map(Params::parse_override).collect();
    Some(overrides.map(|overrides| BotSpec { entry, level, overrides }).map_err(|error| error.to_string()))
}

pub fn make_entrant(spec: &str, max_line_bytes: usize) -> Result<Entrant, String> {
    if let Some(parsed) = parse_bot_spec(spec) {
        let parsed = parsed?;
        let bot = parsed.entry.create_at(&parsed.overrides, parsed.level).map_err(|error| error.to_string())?;
        return Ok(Entrant { name: spec.to_owned(), agent: Agent::Builtin(bot) });
    }
    let launch = launch_for(Path::new(spec)).map_err(|error| error.to_string())?;
    let process = ScriptProcess::spawn(&launch, max_line_bytes, STDERR_CAP_BYTES)
        .map_err(|error| format!("启动 {spec} 失败：{error}"))?;
    Ok(Entrant { name: spec.to_owned(), agent: Agent::Script(process) })
}

fn run(args: RunArgs) -> Result<(), String> {
    let rules = load_rules(&args.rules)?;
    let teams = parse_teams(args.teams.as_deref(), args.players.len())?;
    let seed = match &args.seed {
        Some(text) => parse_seed(text)?,
        None => fresh_seed(),
    };
    let setup = MatchSetup { seed, teams, spawn_rotation: args.rotation };
    let max_line_bytes = rules.limits.max_line_bytes as usize;
    let entrants = args.players.iter().map(|spec| make_entrant(spec, max_line_bytes)).collect::<Result<Vec<_>, _>>()?;
    let timing = match (args.no_time_limit, args.timing) {
        (true, _) => Timing::Unlimited,
        (false, TimingArg::Cpu) => Timing::Cpu,
        (false, TimingArg::Wall) => Timing::Wall,
    };
    let options = RunOptions { timing, match_id: format!("m-{seed:016x}") };
    let mut replay = match &args.replay {
        Some(path) => {
            Some(BufWriter::new(File::create(path).map_err(|error| format!("建不了 {}：{error}", path.display()))?))
        }
        None => None,
    };
    let sink = replay.as_mut().map(|writer| writer as &mut dyn Write);
    let report = Runner::new(rules, &setup, entrants, options, sink)
        .map_err(|error| error.to_string())?
        .run()
        .map_err(|error| error.to_string())?;
    if let Some(mut writer) = replay {
        writer.flush().map_err(|error| error.to_string())?;
    }
    print_report(seed, &report);
    Ok(())
}

fn print_report(seed: u64, report: &MatchReport) {
    let outcome = &report.outcome;
    println!("种子 {seed:016x}，地图 {}（重试 {} 次）", report.map_label, report.map_retries);
    let winner = outcome.winner_team.map_or("平局".to_owned(), |team| format!("队伍 {team} 获胜"));
    println!("结果：{}，结束方式 {}，tick {}", winner, outcome.reason.name(), outcome.tick);
    for entry in &outcome.ranking {
        let members: Vec<String> = report
            .seats
            .iter()
            .filter(|seat| seat.team == entry.team)
            .map(|seat| format!("{}（选手 {}）", seat.name, seat.player))
            .collect();
        let eliminated =
            entry.eliminated_ms.map_or(String::new(), |ms| format!("，第 {}.{:03} 秒被淘汰", ms / 1000, ms % 1000));
        println!(
            "  第 {} 名 队伍 {}：{}；胜利点 {}，净资产 {}{eliminated}",
            entry.rank,
            entry.team,
            members.join("、"),
            entry.vp,
            entry.net_worth
        );
    }
    for seat in &report.seats {
        let crashed = if seat.crashed { "，进程已退出" } else { "" };
        let average_ns = seat.thinking.average_ns();
        println!(
            "  选手 {} {}：发出指令 {} 条，被拒绝 {} 条，超时 {} 次决策，平均每次决策 {}.{} 微秒{crashed}",
            seat.player,
            seat.name,
            seat.commands,
            seat.rejected,
            seat.timeouts,
            average_ns / 1000,
            average_ns % 1000 / 100
        );
        if !seat.stderr.is_empty() {
            let text = String::from_utf8_lossy(&seat.stderr);
            for line in text.lines().take(20) {
                println!("    stderr｜{line}");
            }
        }
    }
}

fn bot(args: BotArgs) -> Result<(), String> {
    if args.list {
        for entry in snw_bots::catalog() {
            let role = match entry.info.role {
                snw_bots::Role::Ladder { tier } => format!("难度 {tier}"),
                snw_bots::Role::Benchmark { code, .. } => format!("流派基准 {code}"),
            };
            println!("{}\t{}\t{}\t{}", entry.info.name, entry.info.title, role, entry.info.style);
        }
        return Ok(());
    }
    let name = args.name.ok_or("请给出陪练的名字，或用 --list 列出全部陪练")?;
    let spec = parse_bot_spec(&name).ok_or_else(|| format!("没有陪练 {name}"))??;
    if args.info {
        print!("{}", spec.entry.info_text());
        return Ok(());
    }
    let mut overrides = spec.overrides;
    for text in &args.params {
        overrides.push(Params::parse_override(text).map_err(|error| error.to_string())?);
    }
    let bot = spec.entry.create_at(&overrides, spec.level).map_err(|error| error.to_string())?;
    serve::serve(bot).map_err(|error| error.to_string())
}

fn ruleset_title(args: &RulesArgs) -> String {
    let base = match args.ruleset {
        RulesetArg::Basic => "入门规则",
        RulesetArg::Full => "完整规则",
    };
    let mut extra: Vec<&str> = args
        .features
        .iter()
        .map(|feature| match feature {
            FeatureArg::Capture => "夺取",
            FeatureArg::Storm => "磁暴",
            FeatureArg::Overdrive => "超载",
            FeatureArg::Cable => "暗线",
            FeatureArg::Doctrine => "学说",
            FeatureArg::Flank => "夹击",
            FeatureArg::Strategy => "前线补给、侦察、据点和维修",
        })
        .collect();
    if args.paired_duel {
        extra.push("双人局家矿配对");
    }
    if extra.is_empty() { base.to_owned() } else { format!("{base}，另开{}", extra.join("、")) }
}

fn default_jobs(jobs: Option<usize>) -> usize {
    jobs.unwrap_or_else(|| std::thread::available_parallelism().map_or(1, usize::from))
}

fn print_json(value: &impl serde::Serialize) -> Result<(), String> {
    println!("{}", serde_json::to_string_pretty(value).map_err(|error| error.to_string())?);
    Ok(())
}

fn batch(args: BatchArgs) -> Result<(), String> {
    let rules = load_rules(&args.rules)?;
    let teams = parse_teams(args.teams.as_deref(), args.players.len())?;
    let timing = match args.timing {
        TimingArg::Cpu => Timing::Cpu,
        TimingArg::Wall => Timing::Wall,
    };
    let options = batch::BatchOptions {
        rules,
        ruleset: ruleset_title(&args.rules),
        players: args.players,
        teams,
        maps: args.maps,
        seed: parse_seed(&args.seed)?,
        jobs: default_jobs(args.jobs),
        timing,
    };
    let report = batch::run_batch(&options)?;
    if args.json {
        return print_json(&report);
    }
    batch::print_batch(&report);
    Ok(())
}

fn search_command(args: SearchArgs) -> Result<(), String> {
    let rules = load_rules(&args.rules)?;
    let entry = snw_bots::find(&args.bot).ok_or_else(|| format!("没有陪练 {}", args.bot))?;
    if !matches!(entry.info.role, snw_bots::Role::Benchmark { .. }) {
        return Err(format!("{} 不是基准脚本", args.bot));
    }
    let mut chosen: std::collections::BTreeMap<&'static str, Vec<(String, i64)>> = std::collections::BTreeMap::new();
    for text in &args.pool {
        let spec = parse_bot_spec(text).ok_or_else(|| format!("没有陪练 {text}"))??;
        chosen.insert(spec.entry.info.name, spec.overrides);
    }
    let pool: Vec<batch::Builtin> = snw_bots::catalog()
        .iter()
        .filter(|other| matches!(other.info.role, snw_bots::Role::Benchmark { .. }))
        .map(|other| batch::Builtin::new(other, chosen.get(other.info.name).cloned().unwrap_or_default()))
        .collect();
    let start = match args.start {
        StartArg::Scratch => search::Start::Scratch,
        StartArg::Warm => search::Start::Warm,
    };
    let report = search::search(&search::SearchOptions {
        rules: &rules,
        bot: entry,
        pool: &pool,
        start,
        center: search::defaults(entry.info.params)
            .into_iter()
            .map(|(name, value)| {
                let own = chosen.get(entry.info.name).and_then(|list| list.iter().find(|(key, _)| *key == name));
                (name, own.map_or(value, |(_, value)| *value))
            })
            .collect(),
        candidates: args.candidates,
        rounds: args.rounds,
        sample_seed: parse_seed(&args.seed)?,
        map_seed: parse_seed(&args.maps)?,
        jobs: default_jobs(args.jobs),
    })?;
    if args.json {
        return print_json(&report);
    }
    search::print_search(&report);
    Ok(())
}

fn params_from(path: &Path) -> Result<std::collections::BTreeMap<String, Vec<(String, i64)>>, String> {
    let text = std::fs::read_to_string(path).map_err(|error| format!("读不到 {}：{error}", path.display()))?;
    let report: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| format!("{} 不是 JSON：{error}", path.display()))?;
    let styles = report["styles"].as_array().ok_or_else(|| format!("{} 里没有 styles", path.display()))?;
    styles
        .iter()
        .map(|style| {
            let name = style["style"].as_str().ok_or("styles 里缺少 style")?.to_owned();
            let params: Vec<(String, i64)> =
                serde_json::from_value(style["params"].clone()).map_err(|error| error.to_string())?;
            Ok((name, params))
        })
        .collect()
}

fn tune_command(args: TuneArgs) -> Result<(), String> {
    let rules = load_rules(&args.rules)?;
    let start = match args.search.as_str() {
        "scratch" => Some(search::Start::Scratch),
        "warm" => Some(search::Start::Warm),
        "none" => None,
        other => return Err(format!("--search 只能是 scratch、warm 或 none，收到 {other}")),
    };
    if args.games == 0 || !args.games.is_multiple_of(2) || !args.ladder_games.is_multiple_of(2) {
        return Err("--games 和 --ladder-games 要是正偶数".into());
    }
    let warm = match &args.params_from {
        Some(path) => params_from(path)?,
        None => std::collections::BTreeMap::new(),
    };
    let options = tune::TuneOptions {
        rules,
        ruleset: ruleset_title(&args.rules),
        start,
        warm,
        games: args.games,
        ladder_games: args.ladder_games,
        p1_games: args.p1_games,
        u1_per_side: args.u1_per_side,
        check_games: args.check_games,
        candidates: args.candidates,
        rounds: args.rounds,
        seed: parse_seed(&args.seed)?,
        jobs: default_jobs(args.jobs),
    };
    let report = tune::run_tune(&options)?;
    std::fs::create_dir_all(&args.out).map_err(|error| format!("建不了 {}：{error}", args.out.display()))?;
    let json_path = args.out.join(format!("{}.json", args.name));
    let markdown_path = args.out.join(format!("{}.md", args.name));
    let json = serde_json::to_string_pretty(&report).map_err(|error| error.to_string())?;
    std::fs::write(&json_path, json + "\n").map_err(|error| format!("写不了 {}：{error}", json_path.display()))?;
    std::fs::write(&markdown_path, tune::markdown(&report))
        .map_err(|error| format!("写不了 {}：{error}", markdown_path.display()))?;
    println!("报告已写出：{} 和 {}", markdown_path.display(), json_path.display());
    for metric in &report.metrics {
        println!("  {} {}：{}，{}", metric.code, metric.name, metric.value, tune::status_text(metric.status));
    }
    Ok(())
}

fn ladder(args: LadderArgs) -> Result<(), String> {
    let rules = load_rules(&args.rules)?;
    let ruleset = ruleset_title(&args.rules);
    let jobs = default_jobs(args.jobs);
    let options = LadderOptions {
        rules,
        ruleset,
        games: args.games,
        seed: parse_seed(&args.seed)?,
        jobs,
        tiers: args.tiers,
        kernels: !args.no_s2,
        params: std::collections::BTreeMap::new(),
    };
    let report = run_ladder(&options)?;
    if args.json {
        return print_json(&report);
    }
    print_ladder(&report);
    Ok(())
}

fn map(args: MapArgs) -> Result<(), String> {
    let rules = load_rules(&args.rules)?;
    let seed = parse_seed(&args.seed)?;
    let teams = parse_teams(Some(&args.teams), 0)?;
    let sizes: Vec<u32> = teams.iter().map(|team| team.len() as u32).collect();
    let map = generate(&rules, seed, &sizes).map_err(|error| error.to_string())?;
    println!("种子 {seed:016x}，边长 {}，风格 {}，重试 {} 次", map.side, map.style.label(&rules), map.retries);
    let mut rows: Vec<Vec<char>> = map.rows().iter().map(|row| row.chars().collect()).collect();
    for (team, group) in map.spawn_groups.iter().enumerate() {
        for spawn in group {
            let (i, j) = (spawn.x / COORDS_PER_CELL, spawn.y / COORDS_PER_CELL);
            rows[j as usize][i as usize] = char::from_digit(team as u32 + 1, 36).unwrap_or('C');
        }
    }
    for row in rows {
        println!("{}", row.into_iter().collect::<String>());
    }
    let setup = MatchSetup { seed, teams, spawn_rotation: 0 };
    let world = World::new(rules, &setup).map_err(|error| error.to_string())?;
    println!("胜利点门槛 {}，枢纽 {} 个，矿脉 {} 条", world.vp_goal, world.hubs.len(), world.ores.len());
    Ok(())
}

fn report(path: &Path, json: bool) -> Result<(), String> {
    let file = File::open(path).map_err(|error| format!("打不开 {}：{error}", path.display()))?;
    let mut resimulation: Option<Resimulation> = None;
    let mut entrants = Vec::new();
    let mut usage = None;
    let mut finished = false;
    for (number, line) in BufReader::new(file).lines().enumerate() {
        let line = line.map_err(|error| error.to_string())?;
        let parsed: ReplayLine =
            serde_json::from_str(&line).map_err(|error| format!("第 {} 行不是回放记录：{error}", number + 1))?;
        match parsed {
            ReplayLine::Header(header) => {
                let started = Resimulation::start(&header).map_err(|error| error.to_string())?;
                usage = Some(usage::Usage::new(&started.world));
                entrants = header.entrants;
                resimulation = Some(started);
            }
            ReplayLine::Tick(tick) => {
                let simulation = resimulation.as_mut().ok_or("回放缺少开头的 header")?;
                simulation.apply(&tick).map_err(|error| error.to_string())?;
                if let Some(usage) = &mut usage {
                    usage.record(&simulation.world, &tick);
                }
            }
            ReplayLine::Result(result) => {
                let simulation = resimulation.as_ref().ok_or("回放缺少开头的 header")?;
                simulation.finish(&result).map_err(|error| error.to_string())?;
                finished = true;
                let seats = usage.take().map(|usage| usage.finish(&simulation.world, &entrants)).unwrap_or_default();
                if json {
                    print_json(&seats)?;
                    continue;
                }
                let winner = result.winner_team.map_or("平局".to_owned(), |team| format!("队伍 {team} 获胜"));
                println!(
                    "重放一致：核对了 {} 个局面校验值；{}，结束方式 {}，tick {}",
                    simulation.checked,
                    winner,
                    result.reason.name(),
                    result.tick
                );
                usage::print_usage(&seats);
            }
        }
    }
    if finished { Ok(()) } else { Err("回放没有结果记录，可能没有写完".into()) }
}
