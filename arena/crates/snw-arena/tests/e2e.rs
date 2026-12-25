use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;

mod common;

use common::{arena, arena_json, checked, pack};

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn python() -> String {
    std::env::var("SNW_PYTHON").unwrap_or_else(|_| if cfg!(windows) { "python".into() } else { "python3".into() })
}

fn require_python() {
    let probe =
        Command::new(python()).args(["-c", "import sys, jsonschema; assert sys.version_info >= (3, 9)"]).output();
    assert!(
        probe.is_ok_and(|output| output.status.success()),
        "这项测试需要 Python 3.9 以上和 jsonschema 包；当前的解释器是 {}，可用环境变量 SNW_PYTHON 指定",
        python()
    );
}

fn pack_rules() -> serde_json::Value {
    let text = fs::read_to_string(pack().join("rules.json")).expect("读 rules.json");
    serde_json::from_str(&text).expect("rules.json 合法")
}

fn player_line(summary: &str, player: u32) -> &str {
    let prefix = format!("  选手 {player} ");
    summary
        .lines()
        .find(|line| line.starts_with(&prefix))
        .unwrap_or_else(|| panic!("汇总里没有选手 {player}：{summary}"))
}

fn issued(line: &str) -> u32 {
    let count = line.split("发出指令 ").nth(1).and_then(|rest| rest.split(' ').next());
    count.and_then(|count| count.parse().ok()).unwrap_or_else(|| panic!("读不出指令数：{line}"))
}

fn workdir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("snw-e2e-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("建临时目录");
    dir
}

fn arena_run(
    rules: &Path,
    timing: &[&str],
    players: &[OsString],
    teams: Option<&str>,
    seed: u64,
    replay: &Path,
) -> String {
    let mut command = Command::new(arena());
    command.arg("run").arg("--rules").arg(rules).args(timing);
    command.arg("--seed").arg(seed.to_string()).arg("--replay").arg(replay);
    for player in players {
        command.arg("--player").arg(player);
    }
    if let Some(teams) = teams {
        command.arg("--teams").arg(teams);
    }
    checked(command.output().expect("启动 arena"))
}

fn play(players: &[OsString], teams: Option<&str>, seed: u64, replay: &Path) -> String {
    arena_run(&pack().join("rules.json"), &["--no-time-limit"], players, teams, seed, replay)
}

fn report(replay: &Path) -> String {
    checked(Command::new(arena()).arg("report").arg(replay).output().expect("启动 arena"))
}

fn decisions(replay: &Path) -> Vec<String> {
    fs::read_to_string(replay).expect("读回放").lines().skip(1).map(str::to_owned).collect()
}

fn script(dir: &Path, command: &[String]) -> OsString {
    let manifest = serde_json::json!({ "command": command });
    fs::write(dir.join("bot.json"), manifest.to_string()).expect("写 bot.json");
    dir.as_os_str().to_owned()
}

fn named(names: &[&str]) -> Vec<OsString> {
    names.iter().map(|name| OsStr::new(name).to_owned()).collect()
}

#[test]
fn quickstart_example_finishes_a_match_against_the_dummy() {
    require_python();
    let dir = workdir("quickstart");
    let replay = dir.join("replay.jsonl");
    let quickstart = pack().join("examples").join("quickstart_bot.py").into_os_string();
    let summary = play(&[quickstart, OsString::from("t00_dummy")], None, 7, &replay);
    let line = player_line(&summary, 1);
    assert!(issued(line) > 0 && line.contains("被拒绝 0 条") && !line.contains("进程已退出"), "{line}");
    assert!(report(&replay).contains("重放一致"));
}

fn duel(first: &str, second: &str, seed: u64, rotation: u32) -> String {
    let mut command = Command::new(arena());
    command.arg("run").arg("--rules").arg(pack().join("rules.json")).arg("--no-time-limit");
    command.args(["--seed", &seed.to_string(), "--rotation", &rotation.to_string()]);
    command.args(["--player", first, "--player", second]);
    checked(command.output().expect("启动 arena"))
}

fn duels(first: &str, second: &str, maps: u64) -> Vec<String> {
    thread::scope(|scope| {
        let games: Vec<_> = (1..=maps)
            .flat_map(|seed| [0, 1].map(|rotation| scope.spawn(move || duel(first, second, seed, rotation))))
            .collect();
        games.into_iter().map(|game| game.join().expect("对局线程")).collect()
    })
}

fn wins(first: &str, second: &str, maps: u64) -> usize {
    let first_place = |summary: &String| {
        let line = summary.lines().find(|line| line.starts_with("  第 1 名 ")).unwrap_or_default();
        !summary.contains("结果：平局") && line.contains(&format!("：{first}（"))
    };
    duels(first, second, maps).iter().filter(|summary| first_place(summary)).count()
}

#[test]
fn every_builtin_bot_sends_the_same_commands_in_process_and_as_a_script() {
    for entry in snw_bots::catalog() {
        let name = entry.info.name;
        let opponent = if name == "t11_rusher" { "t10_farmer" } else { "t11_rusher" };
        let dir = workdir(name);
        let outside = script(&dir, &[arena().display().to_string(), "bot".into(), name.into()]);
        let (inside_replay, outside_replay) = (dir.join("inside.jsonl"), dir.join("outside.jsonl"));
        play(&named(&[name, opponent]), None, 5, &inside_replay);
        play(&[outside, OsString::from(opponent)], None, 5, &outside_replay);
        assert_eq!(decisions(&inside_replay), decisions(&outside_replay), "{name}");
    }
}

#[test]
fn each_weakness_falls_to_the_counter_in_the_bot_info() {
    assert!(wins("t11_rusher:squad=20", "t10_farmer", 10) > 10, "人数设为 20 的快攻打种田");
    // Why: 种田不进攻，也不占枢纽，拼胜利点会输；两座炮塔要做到的是核心不被拆掉。
    let fallen = duels("t10_farmer:turrets=2", "t11_rusher", 10);
    let fallen = fallen.iter().filter(|summary| summary.contains("结束方式 core_kill")).count();
    assert!(fallen < 10, "两座炮塔的种田守快攻，核心被拆 {fallen} 局");
    assert!(wins("b3_hold", "t11_rusher", 10) > 10, "守住以后占枢纽拿分的固守打快攻");
    assert!(wins("b5_raid", "t21_expander", 10) > 10, "默认参数的游击切线打扩张");
    assert!(wins("b3_hold", "t20_turtle", 10) > 10, "多占一个枢纽的固守打龟缩");
}

#[test]
fn batch_reports_scores_endings_and_conduct_for_every_entrant() {
    let report =
        arena_json(&["batch", "--player", "b3_hold@simple", "--player", "b5_raid:squads=2", "--maps", "3", "--json"]);
    assert_eq!(report["games"], 6, "三张地图各轮换两次出生位");
    let records = report["records"].as_array().expect("每一局");
    assert_eq!(records.len(), 6);
    let entrants = report["entrants"].as_array().expect("参赛方");
    assert_eq!(entrants[0]["spec"], "b3_hold@simple");
    let points: f64 = entrants.iter().map(|entrant| entrant["score_pct"].as_f64().expect("得分")).sum();
    assert!((points - 100.0).abs() < 1e-6, "两人对局双方得分相加为 100%");
    let rules: Vec<&str> =
        entrants[1]["conduct"].as_array().expect("行为约束").iter().filter_map(|rule| rule["rule"].as_str()).collect();
    assert_eq!(rules.len(), 2, "游击切线报告两条行为约束：{rules:?}");
    let endings = &report["endings"];
    let ended: u64 =
        ["core_kill", "vp", "time", "eliminated"].iter().map(|key| endings[key].as_u64().expect("结束方式")).sum();
    assert_eq!(ended, 6);
}

#[test]
fn search_halves_the_candidates_and_reports_the_best_parameters() {
    let report = arena_json(&["search", "b1_rush", "--candidates", "4", "--rounds", "2", "--json"]);
    let rounds = report["rounds"].as_array().expect("每轮");
    assert_eq!(rounds.len(), 2);
    assert_eq!((rounds[0]["candidates"].as_u64(), rounds[1]["candidates"].as_u64()), (Some(4), Some(2)));
    assert_eq!((rounds[0]["maps"].as_u64(), rounds[1]["maps"].as_u64()), (Some(1), Some(2)));
    assert_eq!(rounds[0]["games"], 4 * 4 * 2, "4 组候选对 4 个基准脚本，每张地图轮换两次出生位");
    let names: Vec<&str> =
        report["best"].as_array().expect("参数").iter().filter_map(|pair| pair[0].as_str()).collect();
    let catalog = snw_bots::find("b1_rush").expect("b1_rush");
    assert_eq!(names, catalog.info.params.iter().map(|spec| spec.name).collect::<Vec<_>>());
    assert_eq!(report["versus"].as_array().map(Vec::len), Some(4));
}

#[test]
fn tune_writes_a_markdown_and_a_json_report_with_every_metric() {
    let dir = workdir("tune");
    let mut command = Command::new(arena());
    command.args([
        "tune",
        "--search",
        "none",
        "--games",
        "4",
        "--ladder-games",
        "2",
        "--p1-games",
        "6",
        "--u1-per-side",
        "1",
    ]);
    command.arg("--rules").arg(pack().join("rules.json")).args(["--ruleset", "basic"]).arg("--out").arg(&dir);
    command.args(["--name", "smoke"]);
    let summary = checked(command.output().expect("启动 arena"));
    assert!(summary.contains("报告已写出"), "{summary}");
    let report: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(dir.join("smoke.json")).expect("JSON 报告")).expect("JSON");
    let codes: Vec<&str> =
        report["metrics"].as_array().expect("指标").iter().filter_map(|metric| metric["code"].as_str()).collect();
    for code in [
        "A1", "A2", "A3", "A4", "A5", "W1", "W2", "W3", "W4", "W5", "W6", "U1", "U2", "U3", "S1", "S2", "S5", "P1",
        "P2",
    ] {
        assert!(codes.contains(&code), "报告缺少 {code}：{codes:?}");
    }
    let weights: f64 = report["weights"]
        .as_array()
        .expect("均衡权重")
        .iter()
        .map(|weight| weight["point_pct"].as_f64().expect("权重"))
        .sum();
    assert!((weights - 100.0).abs() < 0.1, "均衡混合策略的权重相加为 100%：{weights}");
    assert_eq!(report["matrix"].as_array().map(Vec::len), Some(6), "四个基准脚本两两对阵");
    let markdown = fs::read_to_string(dir.join("smoke.md")).expect("Markdown 报告");
    assert!(markdown.starts_with("# 调优评估报告") && markdown.contains("## 7. 没有测的项目"), "{markdown}");
}

#[test]
fn bots_finish_matches_of_every_size_and_shape() {
    let dir = workdir("shapes");
    let shapes: [(&[&str], Option<&str>); 4] = [
        (&["t10_farmer", "t11_rusher", "t01_random"], None),
        (&["t11_rusher", "t10_farmer", "t00_dummy"], Some("0|1,2")),
        (&["t10_farmer", "t11_rusher", "t11_rusher", "t10_farmer", "t01_random", "t00_dummy"], Some("0,1|2,3|4,5")),
        (
            &[
                "t10_farmer",
                "t11_rusher",
                "t10_farmer",
                "t11_rusher",
                "t11_rusher",
                "t10_farmer",
                "t10_farmer",
                "t01_random",
            ],
            Some("0,1,2,3|4,5,6,7"),
        ),
    ];
    thread::scope(|scope| {
        for (index, (players, teams)) in shapes.into_iter().enumerate() {
            let replay = dir.join(format!("shape-{index}.jsonl"));
            scope.spawn(move || {
                let summary = play(&named(players), teams, 3, &replay);
                assert!(summary.contains("结果："), "{summary}");
                assert!(report(&replay).contains("重放一致"), "{players:?}");
            });
        }
    });
}

#[test]
fn the_same_seed_replays_identically() {
    let dir = workdir("determinism");
    let (first, second) = (dir.join("first.jsonl"), dir.join("second.jsonl"));
    let players = named(&["t01_random", "t11_rusher", "t10_farmer", "t01_random"]);
    play(&players, Some("0,1|2,3"), 11, &first);
    play(&players, Some("0,1|2,3"), 11, &second);
    assert_eq!(fs::read_to_string(&first).ok(), fs::read_to_string(&second).ok());
    assert!(report(&first).contains("重放一致"));
}

#[test]
fn paired_duel_and_strategy_are_independent_and_replayable() {
    let dir = workdir("strategy");
    let mut rules = pack_rules();
    rules["features"]["strategy"] = serde_json::json!(false);
    let plain = dir.join("rules.json");
    fs::write(&plain, rules.to_string()).expect("写规则");
    let players = named(&["b0_balanced", "b5_raid"]);
    for (paired, strategy) in [(true, false), (false, true), (true, true)] {
        let file = dir.join(format!("paired-{paired}-strategy-{strategy}.jsonl"));
        let mut flags = vec!["--no-time-limit"];
        if paired {
            flags.push("--paired-duel");
        }
        if strategy {
            flags.extend(["--feature", "strategy"]);
        }
        arena_run(&plain, &flags, &players, None, 172007, &file);
        let text = fs::read_to_string(&file).unwrap();
        let header: serde_json::Value = serde_json::from_str(text.lines().next().unwrap()).unwrap();
        let rules = &header["rules"];
        assert_eq!(rules["map"]["paired_duel"].as_bool().unwrap_or(false), paired);
        assert_eq!(rules["features"]["strategy"].as_bool().unwrap_or(false), strategy);
        assert!(report(&file).contains("重放一致"));
    }
}

#[test]
fn engine_messages_match_the_published_schemas() {
    require_python();
    let dir = workdir("schemas");
    let record = dir.join("messages.jsonl");
    let recorder = fixtures().join("recorder.py").display().to_string();
    let watcher = script(&dir, &[python(), "-X".into(), "utf8".into(), recorder, record.display().to_string()]);
    let players =
        vec![watcher, OsString::from("t11_rusher"), OsString::from("t10_farmer"), OsString::from("t01_random")];
    play(&players, Some("0,1|2,3"), 3, &dir.join("replay.jsonl"));
    let validation =
        Command::new(python()).arg(fixtures().join("validate.py")).arg(pack().join("schema")).arg(&record).output();
    let summary = checked(validation.expect("启动 python"));
    assert!(summary.contains("\"init\": 1") && summary.contains("\"end\": 1"), "{summary}");
}

#[test]
fn python_receives_damage_on_its_core_without_polling_for_hp_changes() {
    require_python();
    let dir = workdir("damage");
    let record = dir.join("messages.jsonl");
    let recorder = fixtures().join("recorder.py").display().to_string();
    let watcher = script(&dir, &[python(), "-X".into(), "utf8".into(), recorder, record.display().to_string()]);
    play(&[watcher, OsString::from("t11_rusher")], None, 44, &dir.join("replay.jsonl"));
    let received = fs::read_to_string(&record).unwrap();
    let mut hits = 0;
    for line in received.lines().filter(|line| line.contains("\"damaged\"")) {
        let message: serde_json::Value = serde_json::from_str(line).unwrap();
        let damaged: Vec<_> = message["events"].as_array().unwrap().iter().filter(|e| e["type"] == "damaged").collect();
        assert_eq!(damaged.len(), 1);
        let hit = &damaged[0]["hit"];
        assert_eq!(hit["entity_type"], "core");
        assert_eq!(hit["kind"], "structure");
        assert!(hit["hp"].is_number() && hit["x"].is_number() && hit["y"].is_number());
        hits += 1;
    }
    assert!(hits > 0);
}

#[test]
fn a_late_script_skips_decisions_and_then_gets_the_latest_state() {
    require_python();
    let dir = workdir("timeout");
    let mut rules = pack_rules();
    rules["limits"]["reserve_ms"] = serde_json::json!(0);
    let decision_ticks = rules["match"]["decision_ticks"].as_u64().unwrap_or(0);
    let tight = dir.join("rules.json");
    fs::write(&tight, rules.to_string()).expect("写规则");
    let record = dir.join("messages.jsonl");
    let recorder = fixtures().join("recorder.py").display().to_string();
    let late = script(
        &dir,
        &[python(), "-X".into(), "utf8".into(), recorder, record.display().to_string(), "3".into(), "1000".into()],
    );
    let quickstart = pack().join("examples").join("quickstart_bot.py").into_os_string();
    arena_run(&tight, &["--timing", "wall"], &[late, quickstart], None, 7, &dir.join("replay.jsonl"));
    let states: Vec<serde_json::Value> = fs::read_to_string(&record)
        .expect("读记录")
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).expect("记录是 JSON"))
        .filter(|message| message["type"] == "state")
        .collect();
    let ticks: Vec<u64> = states.iter().map(|state| state["tick"].as_u64().unwrap_or(0)).collect();
    assert_eq!(&ticks[..3], &[1, 1 + decision_ticks, 1 + 2 * decision_ticks]);
    let resumed = ticks.windows(2).position(|pair| pair[1] > pair[0] + decision_ticks).map(|index| index + 1);
    let resumed = resumed.expect("超时期间跳过了决策 tick");
    assert_eq!(resumed, 3, "停顿的那一条之后直接跳到最新的局面");
    let after = &states[resumed];
    assert!(after["time"]["timeouts"].as_u64().unwrap_or(0) >= 1, "{}", after["time"]);
    assert_eq!(after["rejected"], serde_json::json!([]), "迟到的回复被丢弃，不算作废的消息");
    assert!(states.len() > resumed + 1, "恢复以后照常收到局面");
}
