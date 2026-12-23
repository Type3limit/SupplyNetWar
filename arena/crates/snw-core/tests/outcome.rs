mod common;

use common::*;
use snw_core::{MatchSetup, Scenario, ScenarioPlayer, ScenarioStructure, ScenarioUnit, World};
use snw_protocol::{Command, EndReason, Stance, StructureKind, UnitKind};

fn wide() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario
}

fn passive(id: u32, owner: u32, kind: UnitKind, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

#[test]
fn destroying_the_last_enemy_core_wins() {
    let mut scenario = wide();
    scenario.structures[1].hp = Some(1);
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 76_000, 88_000));
    let mut world = start(&scenario);
    tick(&mut world);
    let outcome = world.outcome.clone().expect("对局结束");
    assert_eq!((outcome.reason, outcome.winner_team, outcome.tick), (EndReason::CoreKill, Some(1), 1));
    assert_eq!(outcome.ranking[1].eliminated_ms, Some(0));
}

#[test]
fn reaching_the_vp_goal_ends_the_match() {
    let rules = rules();
    let mut scenario = wide();
    scenario.hubs.push(hub(32_000, 48_000));
    scenario.structures.push(place_structure(20, 1, StructureKind::Hubstation, 32_000, 48_000));
    scenario.vp_goal = Some(3 * rules.economy.hub_vp * rules.economy.hub_worth.unwrap().center_pct / 100);
    let mut world = start(&scenario);
    let second = rules.ticks_per_second();
    run_until(&mut world, 10 * second, World::is_over);
    let outcome = world.outcome.clone().expect("对局结束");
    assert_eq!((outcome.reason, outcome.winner_team, outcome.tick), (EndReason::Vp, Some(1), 3 * second));
}

#[test]
fn time_up_compares_vp_then_net_worth() {
    let rules = rules();
    let mut scenario = wide();
    scenario.max_time_ms = Some(2_000);
    scenario.players[1].energy = Some(rules.game.start_energy + 1);
    let mut world = start(&scenario);
    run_until(&mut world, 100, World::is_over);
    let outcome = world.outcome.clone().expect("对局结束");
    assert_eq!((outcome.reason, outcome.winner_team, outcome.tick), (EndReason::Time, Some(2), 40));
    let mut level = wide();
    level.max_time_ms = Some(2_000);
    let mut world = start(&level);
    run_until(&mut world, 100, World::is_over);
    assert_eq!(world.outcome.clone().map(|outcome| outcome.winner_team), Some(None), "胜利点和净资产都相同判平局");
}

#[test]
fn net_worth_counts_energy_units_training_structures_and_sites_but_not_cores() {
    let rules = rules();
    let mut scenario = wide();
    scenario.structures.push(place_structure(20, 1, StructureKind::Relay, 32_000, 48_000));
    scenario.structures.push(place_site(21, 1, StructureKind::Turret, 16_000, 62_000));
    scenario.units.push(place_unit(10, 1, UnitKind::Heavy, 24_000, 60_000));
    let mut world = start(&scenario);
    decide(&mut world, vec![(1, vec![Command::Train { at: 1, kind: UnitKind::Infantry }])]);
    let cost = |kind: StructureKind| rules.structures[kind].cost.unwrap_or(0);
    let expected = world.player(1).energy
        + cost(StructureKind::Relay)
        + cost(StructureKind::Turret)
        + rules.units[UnitKind::Heavy].cost
        + rules.units[UnitKind::Infantry].cost;
    assert_eq!(world.net_worth(1), expected);
}

#[test]
fn ranking_orders_survivors_then_later_eliminations_and_ties_on_worth() {
    let mut scenario = wide();
    scenario.players = vec![
        ScenarioPlayer { team: 1, energy: None },
        ScenarioPlayer { team: 2, energy: Some(100) },
        ScenarioPlayer { team: 3, energy: Some(200) },
        ScenarioPlayer { team: 4, energy: None },
    ];
    scenario.structures = vec![
        core(1, 1, 16_000, 48_000),
        ScenarioStructure { hp: Some(1), ..core(2, 2, 80_000, 48_000) },
        ScenarioStructure { hp: Some(1), ..core(3, 3, 48_000, 80_000) },
        core(4, 4, 48_000, 16_000),
    ];
    scenario.units.push(place_unit(10, 1, UnitKind::Infantry, 68_000, 48_000));
    scenario.units.push(place_unit(11, 1, UnitKind::Infantry, 48_000, 68_000));
    scenario.units.push(passive(40, 4, UnitKind::Infantry, 48_000, 30_000));
    let mut world = start(&scenario);
    tick(&mut world);
    assert!(world.player(2).eliminated && world.player(3).eliminated && !world.is_over());
    let mut over = scenario.clone();
    over.max_time_ms = Some(1_000);
    let mut world = start(&over);
    run_until(&mut world, 100, World::is_over);
    let outcome = world.outcome.clone().expect("对局结束");
    let order: Vec<(u32, u32)> = outcome.ranking.iter().map(|entry| (entry.team, entry.rank)).collect();
    assert_eq!(order, vec![(1, 1), (4, 2), (3, 3), (2, 4)], "存活的按净资产排在前面，同一 tick 被淘汰的按净资产比较");
}

#[test]
fn scripts_learn_whether_the_map_is_open_or_a_choke_map() {
    let mut rules = rules();
    let setup = |seed| MatchSetup { seed, teams: vec![vec![0], vec![1]], spawn_rotation: 0 };
    let kinds: std::collections::BTreeSet<String> = (0..8)
        .map(|seed| {
            let world = World::new(rules.clone(), &setup(seed)).expect("开局");
            let kind = world.init_view(1, "m").map.kind.expect("自然地形的图都分开阔和隘口");
            assert!(world.map.label.starts_with(&kind), "种子 {seed}：{}", world.map.label);
            kind
        })
        .collect();
    assert_eq!(kinds, ["choke".to_owned(), "open".to_owned()].into());
    rules.map.natural_terrain = false;
    let world = World::new(rules, &setup(0)).expect("开局");
    assert_eq!(world.init_view(1, "m").map.kind, None, "旧的地形不分这两种");
}

#[test]
fn vp_goal_follows_the_formula_for_each_team_layout() {
    let rules = rules();
    for teams in [
        vec![vec![0], vec![1]],
        vec![vec![0, 1], vec![2, 3]],
        vec![vec![0], vec![1], vec![2]],
        vec![vec![0], vec![1, 2]],
    ] {
        let setup = MatchSetup { seed: 9, teams: teams.clone(), spawn_rotation: 0 };
        let world = World::new(rules.clone(), &setup).expect("开局");
        let players: u32 = teams.iter().map(|team| team.len() as u32).sum();
        let hubs = rules.hub_count(players);
        assert_eq!(world.hubs.len() as u32, hubs);
        let factor = rules.game.vp_goal_factor_by_teams[&(teams.len() as u32)];
        let worth: u32 = world.hub_worth.iter().sum();
        assert_eq!(world.hub_worth.len() as u32, hubs, "分队 {teams:?}");
        assert_eq!(world.vp_goal, factor * worth / 100 / teams.len() as u32, "分队 {teams:?}");
    }
}
