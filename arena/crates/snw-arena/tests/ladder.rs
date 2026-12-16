mod common;

use common::arena_json;

// Why: 决策用时按墙钟算。和 e2e 里同时开局的测试挤在一起时，CPU 超额占用会把平均用时放大三倍以上，所以天梯单独成一个测试程序，测试程序之间按顺序运行。
#[test]
fn the_ladder_meets_s1_and_every_bot_stays_within_its_limits() {
    let report = arena_json(&["ladder", "--games", "20", "--json"]);
    let s1 = report["s1"].as_array().expect("S1");
    let labels: Vec<&str> = s1.iter().filter_map(|tier| tier["label"].as_str()).collect();
    assert_eq!(labels, ["难度 1 对难度 0", "难度 2 对难度 1"]);
    for tier in s1 {
        assert_eq!(tier["passed"], true, "{tier}");
    }
    let s2 = report["s2"].as_array().expect("S2");
    assert_eq!(s2[0]["label"], "全部流派合并");
    assert_eq!(s2[0]["games"], 80, "四个基准脚本各打 20 局");
    assert!(s2.iter().skip(1).all(|style| style["judged"] == false), "单个流派只统计");
    for pair in report["pairs"].as_array().expect("各对") {
        assert_eq!(pair["games"], 20, "{pair}");
    }
    for bot in report["bots"].as_array().expect("陪练") {
        assert!(bot["rejected_ok"] == true && bot["time_ok"] == true, "{bot}");
    }
}
