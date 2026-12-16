// Why: 测速需要读真实时钟，只在这个默认忽略的测试里用。
#![allow(clippy::disallowed_types)]

mod common;

use std::time::Instant;

use common::*;
use snw_bots::catalog::find;
use snw_core::{
    MatchSetup, Phase, Reply, ReplyLimits, Scenario, ScenarioOre, ScenarioPlayer, ScenarioPoint, ScenarioStructure,
    ScenarioUnit, Submission, World,
};
use snw_mapgen::generate;
use snw_protocol::{Command, StructureKind, Terrain, TimeInfo, UnitKind};

const SPACING: i32 = 2_100;
const MIX: [UnitKind; 5] =
    [UnitKind::Infantry, UnitKind::Infantry, UnitKind::Infantry, UnitKind::Heavy, UnitKind::Siege];

fn army_spots(rows: &[String], spawn: (i32, i32), count: usize, core_half: i32) -> Vec<(i32, i32)> {
    let side = rows.len() as i32;
    let wall = |i: i32, j: i32| {
        !(0..side).contains(&i) || !(0..side).contains(&j) || rows[j as usize].as_bytes()[i as usize] == b'#'
    };
    let clear = |x: i32, y: i32| {
        let (i, j) = (x.div_euclid(CELL), y.div_euclid(CELL));
        (-2..=2).all(|dj| (-2..=2).all(|di| !wall(i + di, j + dj)))
    };
    let mut spots = Vec::new();
    for step_y in -14..=14 {
        for step_x in -14..=14 {
            let (x, y) = (spawn.0 + step_x * SPACING, spawn.1 + step_y * SPACING);
            let inside_core = (x - spawn.0).abs() < core_half + 1_500 && (y - spawn.1).abs() < core_half + 1_500;
            if !inside_core && clear(x, y) {
                spots.push((x, y));
            }
        }
    }
    spots.sort_by_key(|(x, y)| {
        let (dx, dy) = (i64::from(x - spawn.0), i64::from(y - spawn.1));
        (dx * dx + dy * dy, *y, *x)
    });
    spots.truncate(count);
    spots
}

fn battle(players: usize, per_player: usize, seed: u64) -> Scenario {
    let rules = rules();
    let map = generate(&rules, seed, &vec![1; players]).expect("地图");
    let rows: Vec<String> = map.rows().into_iter().map(|row| row.replace(['o', 'H'], ".")).collect();
    let core_half = rules.structures[StructureKind::Core].half_extent();
    let mut structures = Vec::new();
    let mut units = Vec::new();
    for (index, group) in map.spawn_groups.iter().enumerate() {
        let owner = index as u32 + 1;
        let spawn = group[0];
        structures.push(ScenarioStructure {
            id: None,
            owner,
            kind: StructureKind::Core,
            x: spawn.x,
            y: spawn.y,
            built: true,
            hp: None,
            progress_ms: 0,
            charge: 0,
        });
        let spots = army_spots(&rows, (spawn.x, spawn.y), per_player, core_half);
        assert_eq!(spots.len(), per_player, "选手 {owner} 的出生点附近放不下");
        for (number, (x, y)) in spots.into_iter().enumerate() {
            let kind = MIX[number % MIX.len()];
            units.push(ScenarioUnit { id: None, owner, kind, x, y, hp: None, rations: None, cargo: 0, stance: None });
        }
    }
    Scenario {
        seed,
        rows,
        ores: map
            .ores
            .iter()
            .map(|ore| ScenarioOre { x: ore.center.x, y: ore.center.y, reserve: ore.reserve })
            .collect(),
        hubs: map.hubs.iter().map(|hub| ScenarioPoint { x: hub.x, y: hub.y }).collect(),
        players: (0..players).map(|team| ScenarioPlayer { team: team as u32 + 1, energy: None }).collect(),
        structures,
        units,
        vp_goal: None,
        max_time_ms: None,
        storms: None,
    }
}

fn charge(world: &mut World) {
    let center = i64::from(world.grid.extent() / 2);
    let orders = (1..=world.players.len() as u32)
        .map(|player| {
            let army: Vec<u32> = world.units.iter().filter(|unit| unit.owner == player).map(|unit| unit.id).collect();
            (player, vec![Command::AttackMove { ids: ids(&army), x: center, y: center, queue: false }])
        })
        .collect();
    decide(world, orders);
}

fn measure(name: &str, players: usize, per_player: usize, ticks: u32) {
    let scenario = battle(players, per_player, 5);
    let mut world = World::from_scenario(rules(), &scenario).expect("场景合法");
    assert!(world.terrain.contains(&Terrain::Wall));
    let started = Instant::now();
    charge(&mut world);
    let mut costs = vec![started.elapsed().as_micros() as u64];
    while world.tick <= ticks && !world.is_over() {
        let before = Instant::now();
        tick(&mut world);
        costs.push(before.elapsed().as_micros() as u64);
    }
    let alive = world.units.len();
    let total: u64 = costs.iter().sum();
    costs.sort_unstable();
    let mean = total / costs.len() as u64;
    let p99 = costs[costs.len() * 99 / 100];
    let max = costs[costs.len() - 1];
    println!(
        "{name}：{} 个 tick，单位 {} → {alive}；每 tick 平均 {mean} µs，p99 {p99} µs，最大 {max} µs；合计 {} ms",
        costs.len(),
        players * per_player,
        total / 1000
    );
}

#[test]
#[ignore = "测速：cargo test --release -p snw-core --test bench -- --ignored --nocapture"]
fn duel_with_full_armies() {
    measure("1 对 1，400 个单位", 2, 200, 2_400);
}

#[test]
#[ignore = "测速：cargo test --release -p snw-core --test bench -- --ignored --nocapture"]
fn eight_players_with_full_armies() {
    measure("8 人混战，1600 个单位", 8, 200, 2_400);
}

fn phase_costs(name: &str, players: usize, ticks: u32) {
    let scenario = battle(players, 200, 5);
    let mut timed = World::from_scenario(rules(), &scenario).expect("场景合法");
    let mut plain = timed.clone();
    charge(&mut timed);
    charge(&mut plain);
    let mut costs = [0_u128; Phase::ALL.len()];
    while timed.tick <= ticks && !timed.is_over() {
        let submissions = silent(&timed);
        let mut last = Instant::now();
        timed.step_observed(&submissions, |phase| {
            let now = Instant::now();
            costs[phase as usize] += (now - last).as_nanos();
            last = now;
        });
        tick(&mut plain);
    }
    assert_eq!(timed.checksum(), plain.checksum(), "分段计时与 World::step 的结果一致");
    let total: u128 = costs.iter().sum();
    let per_tick = |cost: u128| cost / 1000 / u128::from(ticks);
    let parts: Vec<String> =
        Phase::ALL.iter().zip(costs).map(|(phase, cost)| format!("{phase:?} {}", per_tick(cost))).collect();
    println!("{name}：每 tick 共 {} µs；{}", per_tick(total), parts.join("，"));
}

#[test]
#[ignore = "测速：cargo test --release -p snw-core --test bench -- --ignored --nocapture"]
fn phase_costs_per_tick() {
    phase_costs("1 对 1 分阶段", 2, 2_400);
    phase_costs("8 人分阶段", 8, 2_400);
}

fn enclose_center(scenario: &mut Scenario) -> i32 {
    let middle = scenario.rows.len() as i32 / 2;
    let near = |x: i32, y: i32| (x / CELL - middle).abs() <= 18 && (y / CELL - middle).abs() <= 18;
    scenario.ores.retain(|ore| !near(ore.x, ore.y));
    scenario.hubs.retain(|hub| !near(hub.x, hub.y));
    for j in middle - 12..middle + 12 {
        let row: Vec<u8> = scenario.rows[j as usize].bytes().collect();
        let painted: String = row
            .iter()
            .enumerate()
            .map(|(i, cell)| {
                let i = i as i32;
                let ring = (middle - 12..middle + 12).contains(&i)
                    && !((middle - 10..middle + 10).contains(&i) && (middle - 10..middle + 10).contains(&j));
                if ring { '#' } else { *cell as char }
            })
            .collect();
        scenario.rows[j as usize] = painted;
    }
    middle * CELL
}

fn scatter_into(world: &mut World, center: i32, round: i32, shared: bool) {
    let orders = (1..=world.players.len() as u32)
        .map(|player| {
            let army: Vec<u32> = world.units.iter().filter(|unit| unit.owner == player).map(|unit| unit.id).collect();
            let commands = army
                .iter()
                .enumerate()
                .map(|(number, id)| {
                    let spread = if shared { 0 } else { number as i32 };
                    let x = i64::from(center - 8_000 + (spread % 16) * 1_000 + round * 37);
                    let y = i64::from(center - 8_000 + (spread / 16) * 1_000);
                    Command::Move { ids: ids(&[*id]), x, y, queue: false }
                })
                .collect();
            (player, commands)
        })
        .collect();
    decide(world, orders);
}

fn unreachable_orders(name: &str, shared: bool) {
    let mut scenario = battle(2, 200, 5);
    let center = enclose_center(&mut scenario);
    let mut world = World::from_scenario(rules(), &scenario).expect("场景合法");
    let mut decisions = Vec::new();
    let mut others = Vec::new();
    for round in 0..5 {
        let before = Instant::now();
        scatter_into(&mut world, center, round, shared);
        decisions.push(before.elapsed().as_micros() as u64);
        for _ in 0..3 {
            let before = Instant::now();
            tick(&mut world);
            others.push(before.elapsed().as_micros() as u64);
        }
    }
    let inside = world
        .units
        .iter()
        .filter(|unit| (unit.pos.x - center).abs() < 10_000 && (unit.pos.y - center).abs() < 10_000)
        .count();
    assert_eq!(inside, 0, "围起来的区域进不去");
    let mean = |list: &[u64]| list.iter().sum::<u64>() / list.len() as u64;
    println!(
        "{name}：下令的 tick 平均 {} µs、最大 {} µs；其余 tick 平均 {} µs",
        mean(&decisions),
        decisions.iter().max().copied().unwrap_or(0),
        mean(&others)
    );
}

#[test]
#[ignore = "测速：cargo test --release -p snw-core --test bench -- --ignored --nocapture"]
fn orders_into_an_enclosed_area() {
    unreachable_orders("400 个单位各自走向围死区域里的不同点", false);
    unreachable_orders("400 个单位走向围死区域里的同一点", true);
}

#[test]
#[ignore = "测速：cargo test --release -p snw-core --test bench -- --ignored --nocapture"]
fn region_labels_after_a_footprint_change() {
    use snw_geometry::grid::Grid;
    use snw_geometry::passability::{CellRect, Passability};
    use snw_geometry::route::{Router, goal_cell, start_cell};
    let rules = rules();
    for players in [2_usize, 8] {
        let map = generate(&rules, 5, &vec![1; players]).expect("地图");
        let grid = Grid::new(map.side as i32);
        let walls: Vec<bool> = map.terrain.iter().map(|terrain| *terrain == Terrain::Wall).collect();
        let mut pass = Passability::new(grid, &walls, &rules.unit_radii());
        let mut router = Router::new(grid);
        let core = map.spawn_groups[0][0];
        let start = start_cell(&pass, 0, core.offset(6_000, 0)).expect("起点");
        let goal = goal_cell(&pass, 0, core.offset(8_000, 0)).expect("终点");
        let rect =
            CellRect { i0: core.x / CELL - 12, j0: core.y / CELL - 12, i1: core.x / CELL - 10, j1: core.y / CELL - 10 };
        let rounds = 50;
        let (mut changed, mut steady) = (0_u128, 0_u128);
        for round in 0..rounds {
            pass.set_footprint(rect, round % 2 == 0);
            let before = Instant::now();
            router.route(&pass, 0, start, goal, grid.center(goal));
            changed += before.elapsed().as_nanos();
            let before = Instant::now();
            router.route(&pass, 0, start, goal, grid.center(goal));
            steady += before.elapsed().as_nanos();
        }
        println!(
            "{players} 人地图 {}×{}：通行图变化后第一次寻路 {} µs，之后 {} µs",
            map.side,
            map.side,
            changed / rounds / 1000,
            steady / rounds / 1000
        );
    }
}

fn distinct_far_orders(name: &str, players: usize) {
    let scenario = battle(players, 200, 5);
    let mut world = World::from_scenario(rules(), &scenario).expect("场景合法");
    let center = world.grid.extent() / 2;
    let mut decisions = Vec::new();
    for round in 0..3 {
        let orders = (1..=world.players.len() as u32)
            .map(|player| {
                let army: Vec<u32> =
                    world.units.iter().filter(|unit| unit.owner == player).map(|unit| unit.id).collect();
                let commands = army
                    .iter()
                    .enumerate()
                    .map(|(number, id)| {
                        let (column, row) = ((number % 20) as i32, (number / 20) as i32 + player as i32 * 2);
                        let x = i64::from(center - 10_000 + column * 1_000 + round * 300);
                        let y = i64::from(center - 10_000 + row * 1_000);
                        Command::Move { ids: ids(&[*id]), x, y, queue: false }
                    })
                    .collect();
                (player, commands)
            })
            .collect();
        let before = Instant::now();
        decide(&mut world, orders);
        decisions.push(before.elapsed().as_micros() as u64);
        let mut rest = Vec::new();
        for _ in 0..3 {
            let before = Instant::now();
            tick(&mut world);
            rest.push(before.elapsed().as_micros() as u64);
        }
        let waiting = world.units.iter().filter(|unit| unit.nav.pending).count();
        println!("    之后三个 tick {:?} µs，还在等路线的单位 {waiting}", rest);
    }
    println!("{name}：下令的 tick {:?} µs", decisions);
}

#[test]
#[ignore = "测速：cargo test --release -p snw-core --test bench -- --ignored --nocapture"]
fn every_unit_to_its_own_far_point() {
    distinct_far_orders("1 对 1，400 个单位各自走向远处不同的点", 2);
    distinct_far_orders("8 人，1600 个单位各自走向远处不同的点", 8);
}

fn builtin_match(name: &str, entrants: &[&str], teams: Vec<Vec<usize>>, seed: u64) {
    let rules = first_batch();
    let setup = MatchSetup { seed, teams, spawn_rotation: 0 };
    let mut world = World::new(rules.clone(), &setup).expect("开局");
    let mut bots: Vec<_> =
        entrants.iter().map(|entrant| find(entrant).expect("陪练").create(&[]).expect("默认参数")).collect();
    for (entrant, bot) in bots.iter_mut().enumerate() {
        bot.on_init(&world.init_view(world.player_of_entrant(entrant), "bench"));
    }
    let bounds = ReplyLimits { limits: &rules.limits, extent: world.grid.extent() };
    let time = TimeInfo { reserve_ms: 0, last_ms: 0, timeouts: 0 };
    let mut costs: Vec<(u64, u32)> = Vec::new();
    let mut slow = [0_u128; Phase::ALL.len()];
    let (mut peak_units, mut waits, mut most_waiting) = (0, 0, 0);
    while !world.is_over() {
        let mut submissions = vec![Submission::Silent; world.players.len()];
        for (entrant, bot) in bots.iter_mut().enumerate() {
            let player = world.player_of_entrant(entrant);
            if world.player(player).eliminated {
                continue;
            }
            let delivery = world.take_delivery(player);
            let state = world.state_view(player, delivery, time);
            submissions[player as usize - 1] = Reply::from_message(bot.on_state(&state), world.tick, bounds).submission;
        }
        let mut first = true;
        while first || (!world.is_over() && !world.is_decision_tick(world.tick)) {
            let tick = world.tick;
            let mut parts = [0_u128; Phase::ALL.len()];
            let before = Instant::now();
            let mut last = before;
            world.step_observed(if first { &submissions } else { &[] }, |phase| {
                let now = Instant::now();
                parts[phase as usize] += (now - last).as_micros();
                last = now;
            });
            let cost = before.elapsed().as_micros() as u64;
            if cost > 2_000 {
                for (sum, part) in slow.iter_mut().zip(parts) {
                    *sum += part;
                }
            }
            costs.push((cost, tick));
            first = false;
        }
        peak_units = peak_units.max(world.units.len());
        let waiting = world.units.iter().filter(|unit| unit.nav.pending).count();
        waits += waiting;
        most_waiting = most_waiting.max(waiting);
    }
    let total: u64 = costs.iter().map(|(cost, _)| cost).sum();
    let mut sorted = costs.clone();
    sorted.sort_unstable();
    let p99 = sorted[sorted.len() * 99 / 100].0;
    let (max, at) = *sorted.last().expect("至少一个 tick");
    let over = costs.iter().filter(|(cost, _)| *cost > 2_000).count();
    let outcome = world.outcome.as_ref().expect("结果");
    println!(
        "{name}，种子 {seed}：{} 个 tick，单位峰值 {peak_units}，{:?} 结束，队伍 {:?} 获胜；每 tick 平均 {} µs，p99 {p99} µs，最大 {max} µs（tick {at}），超过 2 ms 的 {over} 个；合计 {} ms",
        costs.len(),
        outcome.reason,
        outcome.winner_team,
        total / costs.len() as u64,
        total / 1000
    );
    let parts: Vec<String> =
        Phase::ALL.iter().zip(slow).map(|(phase, cost)| format!("{phase:?} {}", cost / 1000)).collect();
    println!("    超过 2 ms 的 tick 分阶段合计（ms）：{}", parts.join("，"));
    println!("    决策 tick 结束时在等路线的单位：合计 {waits} 个次，最多 {most_waiting} 个");
}

#[test]
#[ignore = "测速：cargo test --release -p snw-core --test bench builtin -- --ignored --nocapture"]
fn builtin_matches_tick_costs() {
    let eight =
        ["b0_balanced", "b1_rush", "b3_hold", "b5_raid", "t20_turtle", "t21_expander", "b0_balanced", "b5_raid"];
    for seed in [3, 8] {
        builtin_match("8 人混战", &eight, (0..8).map(|entrant| vec![entrant]).collect(), seed);
        builtin_match("4 对 4", &eight, vec![vec![0, 1, 2, 3], vec![4, 5, 6, 7]], seed);
    }
}
