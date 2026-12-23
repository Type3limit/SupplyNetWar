#![allow(dead_code)]

use std::path::PathBuf;

use snw_core::{
    Scenario, ScenarioOre, ScenarioPlayer, ScenarioPoint, ScenarioStructure, ScenarioUnit, Structure, Submission, Unit,
    World,
};
use snw_protocol::{Command, Reason, Rules, Ruleset, StateMsg, StructureKind, TimeInfo, UnitKind};

pub const SIDE: usize = 64;
pub const CELL: i32 = 1000;

pub fn pack_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supply-net-war")
}

pub fn pack_rules() -> Rules {
    let text = std::fs::read_to_string(pack_dir().join("rules.json")).expect("读取资料包的 rules.json");
    Rules::from_json(&text).expect("rules.json 合法")
}

pub fn rules() -> Rules {
    pack_rules().with_ruleset(Ruleset::Basic)
}

// 每座枢纽同分、后期也不加成的规则，单独量别的得分时用。
pub fn even_hubs(mut rules: Rules) -> Rules {
    rules.economy.hub_worth = None;
    rules
}

pub fn first_batch() -> Rules {
    let mut rules = rules();
    rules.features.capture = true;
    rules.features.storm = true;
    rules.features.overdrive = true;
    rules
}

pub fn start_with(rules: Rules, scenario: &Scenario) -> World {
    World::from_scenario(rules, scenario).expect("场景合法")
}

pub fn plain(side: usize) -> Vec<String> {
    vec![".".repeat(side); side]
}

pub fn paint(rows: &mut [String], cells: impl IntoIterator<Item = (usize, usize)>, symbol: char) {
    for (i, j) in cells {
        let mut row: Vec<char> = rows[j].chars().collect();
        row[i] = symbol;
        rows[j] = row.into_iter().collect();
    }
}

pub fn block(i0: usize, j0: usize, i1: usize, j1: usize) -> Vec<(usize, usize)> {
    (j0..j1).flat_map(|j| (i0..i1).map(move |i| (i, j))).collect()
}

pub fn core(id: u32, owner: u32, x: i32, y: i32) -> ScenarioStructure {
    place_structure(id, owner, StructureKind::Core, x, y)
}

pub fn place_structure(id: u32, owner: u32, kind: StructureKind, x: i32, y: i32) -> ScenarioStructure {
    ScenarioStructure { id: Some(id), owner, kind, x, y, built: true, hp: None, progress_ms: 0, charge: 0 }
}

pub fn place_site(id: u32, owner: u32, kind: StructureKind, x: i32, y: i32) -> ScenarioStructure {
    ScenarioStructure { built: false, ..place_structure(id, owner, kind, x, y) }
}

pub fn place_unit(id: u32, owner: u32, kind: UnitKind, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { id: Some(id), owner, kind, x, y, hp: None, rations: None, cargo: 0, stance: None }
}

pub fn ore(x: i32, y: i32, reserve: u32) -> ScenarioOre {
    ScenarioOre { x, y, reserve }
}

pub fn hub(x: i32, y: i32) -> ScenarioPoint {
    ScenarioPoint { x, y }
}

pub fn duel() -> Scenario {
    Scenario {
        seed: 1,
        rows: plain(SIDE),
        ores: Vec::new(),
        hubs: Vec::new(),
        players: vec![ScenarioPlayer { team: 1, energy: None }, ScenarioPlayer { team: 2, energy: None }],
        structures: vec![core(1, 1, 8_000, 8_000), core(2, 2, 56_000, 56_000)],
        units: Vec::new(),
        vp_goal: None,
        max_time_ms: None,
        storms: None,
    }
}

pub fn start(scenario: &Scenario) -> World {
    World::from_scenario(rules(), scenario).expect("场景合法")
}

pub fn ids(list: &[u32]) -> Vec<i64> {
    list.iter().map(|id| i64::from(*id)).collect()
}

pub fn silent(world: &World) -> Vec<Submission> {
    vec![Submission::Silent; world.players.len()]
}

pub fn decide(world: &mut World, orders: Vec<(u32, Vec<Command>)>) {
    assert!(world.decision_due(), "tick {} 不是决策 tick", world.tick);
    let mut submissions = silent(world);
    for (player, commands) in orders {
        submissions[player as usize - 1] = Submission::from_commands(&commands, None);
    }
    world.step(&submissions);
}

pub fn tick(world: &mut World) {
    let submissions = silent(world);
    world.step(&submissions);
}

pub fn ticks(world: &mut World, count: u32) {
    for _ in 0..count {
        tick(world);
    }
}

pub fn to_decision(world: &mut World) {
    tick(world);
    while !world.is_over() && !world.decision_due() {
        tick(world);
    }
}

pub fn run_until(world: &mut World, limit: u32, done: impl Fn(&World) -> bool) -> u32 {
    for _ in 0..limit {
        if done(world) {
            return world.tick;
        }
        tick(world);
    }
    panic!("{limit} 个 tick 内没有达到预期，停在 tick {}", world.tick);
}

pub fn unit(world: &World, id: u32) -> &Unit {
    world.unit(id).unwrap_or_else(|| panic!("没有单位 {id}"))
}

pub fn structure(world: &World, id: u32) -> &Structure {
    world.structure(id).unwrap_or_else(|| panic!("没有建筑 {id}"))
}

pub fn reasons(world: &World, player: u32) -> Vec<(i64, Reason)> {
    world.player(player).rejections().iter().map(|rejection| (rejection.index, rejection.reason)).collect()
}

pub fn state(world: &mut World, player: u32) -> StateMsg {
    let delivery = world.take_delivery(player);
    world.state_view(player, delivery, TimeInfo::default())
}

pub fn ms_to_ticks(rules: &Rules, ms: u32) -> u32 {
    ms / rules.game.tick_ms
}

pub fn isqrt(value: i64) -> i64 {
    let mut root = 0_i64;
    while (root + 1) * (root + 1) <= value {
        root += 1;
    }
    root
}
