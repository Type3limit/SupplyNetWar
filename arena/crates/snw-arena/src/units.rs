use serde::Serialize;
use snw_bots::{Bot, Level};
use snw_core::{Reply, ReplyLimits, Scenario, ScenarioPlayer, ScenarioStructure, ScenarioUnit, Submission, World};
use snw_protocol::{Rules, StructureKind, TimeInfo, UnitKind};

use crate::pool;
use crate::stats::pct;

// Why: 《数值调优标准》6.3 的 U1：不小于 100×100 格的开阔地，有补给，两边各放总造价最接近 900 的同一种单位，
// 两队中心相距 40 格，用公共内核的小队逻辑对打，位置对调各打 25 次；50 局里赢 30 局以上算占优。
const SIDE_CELLS: i32 = 128;
const BUDGET: u32 = 900;
const GAP_CELLS: i32 = 40;
const SPACING_CELLS: i32 = 2;
const CORE_MARGIN_CELLS: i32 = 6;
const LIMIT_MS: u32 = 180_000;
const EDGE_PCT: u32 = 60;
const CELL: i32 = 1000;
const JITTER: i32 = 500;

pub const ARMED: [UnitKind; 8] = [
    UnitKind::Infantry,
    UnitKind::Raider,
    UnitKind::Heavy,
    UnitKind::Siege,
    UnitKind::Gunship,
    UnitKind::Flak,
    UnitKind::Destroyer,
    UnitKind::Assault,
];
// Why: 武装直升机和防空车看对手的阵容才出，U2 只列出它们的占比，达标与否只看前四种。
pub const MAINSTAY: usize = 4;

#[derive(Clone, Debug, Serialize)]
pub struct Skirmish {
    pub left: Vec<(UnitKind, u32)>,
    pub right: Vec<(UnitKind, u32)>,
    pub left_level: Level,
    pub right_level: Level,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Fight {
    pub left_value: u32,
    pub right_value: u32,
    pub ms: u32,
}

impl Fight {
    pub fn left_points(&self) -> f64 {
        match self.left_value.cmp(&self.right_value) {
            std::cmp::Ordering::Greater => 1.0,
            std::cmp::Ordering::Less => 0.0,
            std::cmp::Ordering::Equal => 0.5,
        }
    }
}

pub fn count_for(rules: &Rules, kind: UnitKind) -> u32 {
    let cost = rules.units[kind].cost.max(1);
    let low = BUDGET / cost;
    if BUDGET - low * cost <= (low + 1) * cost - BUDGET { low.max(1) } else { low + 1 }
}

fn mix(seed: u64, salt: u64) -> u64 {
    let mut value = seed ^ salt.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    value ^= value >> 33;
    value = value.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
    value ^= value >> 33;
    value
}

fn jitter(seed: u64, salt: u64) -> i32 {
    (mix(seed, salt) % (2 * JITTER as u64 + 1)) as i32 - JITTER
}

fn formation(owner: u32, army: &[(UnitKind, u32)], center_x: i32, seed: u64) -> Vec<ScenarioUnit> {
    let kinds: Vec<UnitKind> =
        army.iter().flat_map(|(kind, count)| std::iter::repeat_n(*kind, *count as usize)).collect();
    let columns = (1..).find(|columns: &i32| columns * columns >= kinds.len() as i32).unwrap_or(1);
    let rows = (kinds.len() as i32 + columns - 1) / columns;
    kinds
        .iter()
        .enumerate()
        .map(|(index, kind)| {
            let (column, row) = (index as i32 % columns, index as i32 / columns);
            let salt = u64::from(owner) << 32 | index as u64;
            let x = center_x + (column * 2 - (columns - 1)) * SPACING_CELLS * CELL / 2 + jitter(seed, salt);
            let y = SIDE_CELLS / 2 * CELL + (row * 2 - (rows - 1)) * SPACING_CELLS * CELL / 2 + jitter(seed, salt ^ 1);
            ScenarioUnit { id: None, owner, kind: *kind, x, y, hp: None, rations: None, cargo: 0, stance: None }
        })
        .collect()
}

fn scenario(skirmish: &Skirmish, seed: u64) -> Scenario {
    let middle = SIDE_CELLS / 2 * CELL;
    let left_x = middle - GAP_CELLS * CELL / 2;
    let right_x = middle + GAP_CELLS * CELL / 2;
    let core = |owner: u32, x: i32| ScenarioStructure {
        id: None,
        owner,
        kind: StructureKind::Core,
        x,
        y: middle,
        built: true,
        hp: None,
        progress_ms: 0,
        charge: 0,
    };
    Scenario {
        seed,
        rows: vec![".".repeat(SIDE_CELLS as usize); SIDE_CELLS as usize],
        ores: Vec::new(),
        hubs: Vec::new(),
        players: (1..=2).map(|team| ScenarioPlayer { team, energy: Some(0) }).collect(),
        structures: vec![core(1, CORE_MARGIN_CELLS * CELL), core(2, (SIDE_CELLS - CORE_MARGIN_CELLS) * CELL)],
        units: [formation(1, &skirmish.left, left_x, seed), formation(2, &skirmish.right, right_x, seed)].concat(),
        vp_goal: None,
        max_time_ms: Some(LIMIT_MS),
        storms: None,
    }
}

fn armed_value(world: &World, owner: u32) -> u32 {
    world
        .units
        .iter()
        .filter(|unit| unit.owner == owner && world.rules.units[unit.kind].weapon().is_some())
        .map(|unit| world.rules.units[unit.kind].cost * unit.hp / world.rules.units[unit.kind].hp.max(1))
        .sum()
}

// Why: U1 测的是有补给时的对打，场景里没有电网，把断粮扣口粮关掉等同于处处有补给。
pub fn supplied(rules: &Rules) -> Rules {
    let mut rules = rules.clone();
    rules.supply.decay = 0;
    rules
}

pub fn fight(rules: &Rules, skirmish: &Skirmish, seed: u64) -> Result<Fight, String> {
    let mut world =
        World::from_scenario(rules.clone(), &scenario(skirmish, seed)).map_err(|error| error.to_string())?;
    let mut bots: Vec<Box<dyn Bot>> = vec![snw_bots::drill(skirmish.left_level), snw_bots::drill(skirmish.right_level)];
    let players: Vec<u32> = (0..bots.len()).map(|entrant| world.player_of_entrant(entrant)).collect();
    for (bot, player) in bots.iter_mut().zip(&players) {
        bot.on_init(&world.init_view(*player, "u1"));
    }
    let limits = world.rules.limits.clone();
    let extent = world.grid.extent();
    while !world.is_over() && armed_value(&world, players[0]) > 0 && armed_value(&world, players[1]) > 0 {
        let tick = world.tick;
        let mut submissions = vec![Submission::Silent; world.players.len()];
        for (bot, player) in bots.iter_mut().zip(&players) {
            let delivery = world.take_delivery(*player);
            let state = world.state_view(*player, delivery, TimeInfo::default());
            let message = bot.on_state(&state);
            let bounds = ReplyLimits { limits: &limits, extent };
            submissions[*player as usize - 1] = Reply::from_message(message, tick, bounds).submission;
        }
        world.run_decision(&submissions);
    }
    let ms = world.tick * world.rules.game.tick_ms;
    Ok(Fight { left_value: armed_value(&world, players[0]), right_value: armed_value(&world, players[1]), ms })
}

#[derive(Clone, Debug, Serialize)]
pub struct Matchup {
    pub first: Vec<(UnitKind, u32)>,
    pub second: Vec<(UnitKind, u32)>,
    pub first_level: Level,
    pub second_level: Level,
    pub games: u32,
    pub first_wins: u32,
    pub second_wins: u32,
    pub draws: u32,
    pub first_score_pct: f64,
    pub first_value_left: u32,
    pub second_value_left: u32,
    pub average_ms: u32,
}

// Why: 两边对调位置各打 per_side 局，抵消出生在左边或右边的差别；每局的单位站位用不同的种子抖动。
pub fn matchup(
    rules: &Rules,
    first: (&[(UnitKind, u32)], Level),
    second: (&[(UnitKind, u32)], Level),
    per_side: u32,
    seed: u64,
    jobs: usize,
) -> Result<Matchup, String> {
    let rules = supplied(rules);
    let games = (per_side * 2) as usize;
    let fights = pool::run_all(pool::workers(jobs, games), games, |index| {
        let swapped = index % 2 == 1;
        let (left, right) = if swapped { (second, first) } else { (first, second) };
        let skirmish =
            Skirmish { left: left.0.to_vec(), right: right.0.to_vec(), left_level: left.1, right_level: right.1 };
        let fight = fight(&rules, &skirmish, seed.wrapping_add(index as u64 / 2))?;
        Ok::<_, String>(if swapped {
            Fight { left_value: fight.right_value, right_value: fight.left_value, ms: fight.ms }
        } else {
            fight
        })
    })?
    .into_iter()
    .collect::<Result<Vec<Fight>, String>>()?;
    let first_wins = fights.iter().filter(|fight| fight.left_value > fight.right_value).count() as u32;
    let second_wins = fights.iter().filter(|fight| fight.left_value < fight.right_value).count() as u32;
    let points: f64 = fights.iter().map(Fight::left_points).sum();
    Ok(Matchup {
        first: first.0.to_vec(),
        second: second.0.to_vec(),
        first_level: first.1,
        second_level: second.1,
        games: games as u32,
        first_wins,
        second_wins,
        draws: games as u32 - first_wins - second_wins,
        first_score_pct: pct(points, games as f64),
        first_value_left: fights.iter().map(|fight| fight.left_value).sum(),
        second_value_left: fights.iter().map(|fight| fight.right_value).sum(),
        average_ms: (fights.iter().map(|fight| u64::from(fight.ms)).sum::<u64>() / games.max(1) as u64) as u32,
    })
}

#[derive(Clone, Debug, Serialize)]
pub struct U1Report {
    pub matchups: Vec<Matchup>,
    pub edges: Vec<(UnitKind, UnitKind)>,
    pub every_unit_has_both: bool,
    pub none_dominates: bool,
}

pub fn edge(matchup: &Matchup) -> Option<bool> {
    let threshold = matchup.games * EDGE_PCT / 100;
    if matchup.first_wins > threshold {
        Some(true)
    } else if matchup.second_wins > threshold {
        Some(false)
    } else {
        None
    }
}

pub fn u1(rules: &Rules, per_side: u32, seed: u64, jobs: usize) -> Result<U1Report, String> {
    let mut matchups = Vec::new();
    let mut edges = Vec::new();
    let armed: Vec<_> = ARMED.into_iter().filter(|kind| rules.units[*kind].weapon().is_some()).collect();
    for (index, first) in armed.iter().enumerate() {
        for second in &armed[index + 1..] {
            let a = [(*first, count_for(rules, *first))];
            let b = [(*second, count_for(rules, *second))];
            let result = matchup(rules, (&a, Level::Full), (&b, Level::Full), per_side, seed, jobs)?;
            match edge(&result) {
                Some(true) => edges.push((*first, *second)),
                Some(false) => edges.push((*second, *first)),
                None => {}
            }
            matchups.push(result);
        }
    }
    let beats = |kind: UnitKind| edges.iter().filter(|(winner, _)| *winner == kind).count();
    let loses = |kind: UnitKind| edges.iter().filter(|(_, loser)| *loser == kind).count();
    Ok(U1Report {
        every_unit_has_both: armed.iter().all(|kind| beats(*kind) > 0 && loses(*kind) > 0),
        none_dominates: armed.iter().all(|kind| beats(*kind) < armed.len().saturating_sub(1)),
        matchups,
        edges,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules() -> Rules {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../supply-net-war/rules.json");
        Rules::from_json(&std::fs::read_to_string(path).expect("读 rules.json"))
            .expect("rules.json 合法")
            .with_ruleset(snw_protocol::Ruleset::Basic)
    }

    #[test]
    fn hungry_infantry_and_empty_truck_refill_then_rejoin_the_push() {
        let skirmish = Skirmish {
            left: vec![(UnitKind::Infantry, 1), (UnitKind::Truck, 1)],
            right: vec![],
            left_level: Level::Full,
            right_level: Level::Full,
        };
        let mut setup = scenario(&skirmish, 1);
        setup.units[0].rations = Some(5);
        setup.units[0].x = 24 * CELL;
        setup.units[1].x = 36 * CELL;
        let mut world = World::from_scenario(rules(), &setup).expect("补给场景");
        let mut bot = snw_bots::drill(Level::Full);
        bot.on_init(&world.init_view(1, "resupply"));
        let mut restocked = false;
        let mut refed = false;
        while !world.is_over() && world.tick * world.rules.game.tick_ms < 45_000 {
            let delivery = world.take_delivery(1);
            let state = world.state_view(1, delivery, TimeInfo::default());
            let bounds = ReplyLimits { limits: &world.rules.limits, extent: world.grid.extent() };
            let reply = Reply::from_message(bot.on_state(&state), world.tick, bounds);
            world.run_decision(&[reply.submission, Submission::Silent]);
            for unit in &world.units {
                refed |= unit.kind == UnitKind::Infantry && unit.rations >= 20;
                restocked |= unit.kind == UnitKind::Truck && unit.cargo >= 100;
            }
            if refed && restocked && world.units.iter().all(|unit| unit.pos.x >= 42 * CELL) {
                return;
            }
        }
        panic!("补给后未能继续推进，步兵补粮 {refed}，补给车装货 {restocked}");
    }

    // Why: 《陪练脚本规格》第 3 节：完整内核比简化内核多集火、残血后撤和边打边退，同样的兵力对打应当明显占优。
    #[test]
    fn the_full_kernel_beats_the_simple_kernel_with_the_same_army() {
        let rules = rules();
        let armies: [Vec<(UnitKind, u32)>; 6] = [
            vec![(UnitKind::Infantry, 30)],
            vec![(UnitKind::Infantry, 18), (UnitKind::Heavy, 4)],
            vec![(UnitKind::Infantry, 18), (UnitKind::Siege, 3)],
            vec![(UnitKind::Raider, 20)],
            vec![(UnitKind::Heavy, 10)],
            vec![(UnitKind::Infantry, 12), (UnitKind::Heavy, 3), (UnitKind::Siege, 3)],
        ];
        let (mut points, mut games) = (0.0, 0);
        for army in &armies {
            let result = matchup(&rules, (army, Level::Full), (army, Level::Simple), 5, 1, 16).expect("对打");
            assert!(
                result.first_wins > result.second_wins,
                "{army:?}：完整内核胜 {}，负 {}",
                result.first_wins,
                result.second_wins
            );
            points += result.first_score_pct * f64::from(result.games) / 100.0;
            games += result.games;
        }
        let rate = 100.0 * points / f64::from(games);
        assert!(rate >= 75.0, "完整内核合计得分 {rate:.1}%");
    }

    // Why: 防空车平时由内核停在核心旁边，对打时不上前的话，U1 里它整场不开火。
    #[test]
    fn flaks_come_forward_and_beat_the_same_cost_of_gunships() {
        let rules = rules();
        let army = |kind| [(kind, count_for(&rules, kind))];
        let (flaks, gunships) = (army(UnitKind::Flak), army(UnitKind::Gunship));
        let result = matchup(&rules, (&flaks, Level::Full), (&gunships, Level::Full), 5, 1, 16).expect("对打");
        assert_eq!(result.first_wins, result.games, "{result:?}");
        assert_eq!(result.second_value_left, 0, "{result:?}");
    }

    #[test]
    #[ignore = "调试用：打印 U1"]
    fn print_u1() {
        let rules = rules();
        let report = u1(&rules, 5, 1, 16).expect("U1");
        for matchup in &report.matchups {
            println!(
                "{:?} 对 {:?}：{} 胜 {} 负 {} 平；剩余价值 {} 对 {}；平均 {} 毫秒",
                matchup.first,
                matchup.second,
                matchup.first_wins,
                matchup.second_wins,
                matchup.draws,
                matchup.first_value_left,
                matchup.second_value_left,
                matchup.average_ms
            );
        }
        println!("占优关系 {:?}", report.edges);
    }
}
