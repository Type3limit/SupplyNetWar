// 山挡视线和直射；曲射的越过去打，但要有人看得见目标。
mod common;

use common::*;
use snw_core::{Scenario, ScenarioUnit, World};
use snw_protocol::{Command, Reason, Rules, Stance, StructureKind as S, Terrain, UnitKind as U};

fn passive(id: u32, owner: u32, kind: U, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { stance: Some(Stance::Passive), ..place_unit(id, owner, kind, x, y) }
}

// 一道 4 格厚的山脊竖在中间，上下两头能绕过去。
fn ridge() -> Scenario {
    let mut scenario = duel();
    paint(&mut scenario.rows, block(30, 24, 34, 40), '#');
    scenario
}

fn seen(world: &World, team: u32, id: u32) -> bool {
    world.sees_unit(team, unit(world, id))
}

#[test]
fn rock_hides_what_is_behind_it() {
    let mut scenario = ridge();
    scenario.units.extend([
        passive(10, 1, U::Infantry, 26_500, 32_500),
        passive(20, 2, U::Infantry, 37_500, 32_500),
        passive(21, 2, U::Infantry, 28_500, 44_500),
    ]);
    scenario.structures.push(place_structure(30, 2, S::Relay, 40_000, 30_000));
    let mut world = start(&scenario);
    assert!(!seen(&world, 1, 20), "隔着山看不见");
    assert!(seen(&world, 1, 21) && seen(&world, 2, 10), "没有山挡着的看得见");
    assert!(!world.sees_structure(1, structure(&world, 30)));
    let grid = world.grid;
    let visible = |i: i32, j: i32| world.team_visible(1).get(grid.index(i, j));
    assert!(visible(29, 32) && visible(33, 32), "山这一面的平地和整座山都看得见");
    assert!(!visible(34, 32) && !visible(36, 32), "山后面看不见");
    let open = {
        let mut rules = rules();
        rules.vision.rock_blocks = false;
        start_with(rules, &scenario)
    };
    assert!(seen(&open, 1, 20) && open.sees_structure(1, structure(&open, 30)), "旧规则里山不挡视线");
    let view = state(&mut world, 1);
    assert!(view.units.iter().all(|u| u.id != 20) && view.structures.iter().all(|s| s.id != 30));
}

#[test]
fn a_cliff_does_not_hide_the_ground_below_a_plateau() {
    let mut scenario = duel();
    paint(&mut scenario.rows, block(20, 20, 34, 40), '#');
    paint(&mut scenario.rows, block(22, 22, 32, 38), '^');
    scenario.units.extend([passive(10, 1, U::Infantry, 27_500, 30_500), passive(20, 2, U::Infantry, 38_500, 30_500)]);
    let world = start(&scenario);
    assert!(seen(&world, 1, 20), "从台地上看得见崖下");
    assert!(!seen(&world, 2, 10), "从崖下看不见台地上没开火的单位");
}

#[test]
fn direct_fire_needs_a_line_and_indirect_fire_needs_a_spotter() {
    let mut scenario = ridge();
    scenario.structures.extend([
        place_structure(40, 1, S::Relay, 14_000, 20_000),
        place_structure(41, 1, S::Relay, 22_000, 30_000),
        place_structure(42, 1, S::Turret, 27_000, 32_000),
    ]);
    scenario.units.extend([
        passive(11, 1, U::Siege, 22_500, 34_500),
        passive(12, 1, U::Scout, 32_500, 44_500),
        passive(20, 2, U::Heavy, 37_500, 32_500),
    ]);
    let mut world = start(&scenario);
    assert!(seen(&world, 1, 20), "侦察车绕到山边，看得见山后的重甲");
    ticks(&mut world, 8);
    assert_eq!(structure(&world, 42).fired_at, None, "炮塔隔着山打不到");
    let order = |id: u32| Command::Attack { ids: ids(&[id]), target: 20, queue: false };
    decide(&mut world, vec![(1, vec![order(42), order(11)])]);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::OutOfRange)]);
    assert_eq!(unit(&world, 11).fired_at, Some(20), "攻城炮越过山打");
    let hit = state(&mut world, 2)
        .events
        .into_iter()
        .find_map(|event| match event {
            snw_protocol::Event::Damaged { id: 20, hit, .. } => hit,
            _ => None,
        })
        .unwrap();
    assert_eq!(hit.direction, Some(snw_protocol::Bearing::W));
    assert_eq!(hit.attacker, None);
    assert!(serde_json::to_value(hit).unwrap().get("attacker").is_none());
    let weapon = world.rules.units[U::Siege].weapon().unwrap();
    assert!(weapon.indirect && world.rules.units.kinds().filter(|kind| world.rules.units[*kind].indirect).count() == 1);
}

#[test]
fn a_shooter_walks_until_it_has_a_line() {
    let mut scenario = ridge();
    scenario.units.extend([
        place_unit(10, 1, U::Infantry, 28_500, 34_500),
        passive(12, 1, U::Scout, 32_500, 46_500),
        passive(20, 2, U::Heavy, 36_500, 36_500),
    ]);
    let mut world = start(&scenario);
    let near = unit(&world, 10).pos.d2(unit(&world, 20).pos);
    let range = i64::from(world.rules.units[U::Infantry].weapon().unwrap().range);
    assert!(near < range * range, "直线距离在射程里");
    decide(&mut world, vec![(1, vec![Command::Attack { ids: ids(&[10]), target: 20, queue: false }])]);
    assert_eq!(unit(&world, 10).fired_at, None);
    run_until(&mut world, 200, |world| unit(world, 10).fired_at == Some(20));
    let (shooter, target) = (unit(&world, 10).pos, unit(&world, 20).pos);
    assert!(world.has_line(shooter, target) && shooter.y > 38_000, "绕过山脚才开火");
}

#[test]
fn a_remembered_building_behind_rock_is_not_forgotten() {
    let mut scenario = ridge();
    scenario.structures.push(place_structure(30, 2, S::Relay, 38_000, 41_000));
    scenario.units.push(passive(10, 1, U::Scout, 28_500, 46_500));
    let mut world = start(&scenario);
    assert!(world.sees_structure(1, structure(&world, 30)));
    decide(&mut world, vec![(1, vec![Command::Move { ids: ids(&[10]), x: 26_500, y: 30_500, queue: false }])]);
    ticks(&mut world, 80);
    assert!(!world.sees_structure(1, structure(&world, 30)));
    to_decision(&mut world);
    let view = state(&mut world, 1);
    let relay = view.structures.iter().find(|s| s.id == 30).expect("退到山后仍记得");
    assert!(!relay.visible);
}

#[test]
fn generated_maps_have_rock_and_cliffs() {
    let mut rules: Rules = rules();
    rules.vision.rock_blocks = true;
    let setup = snw_core::MatchSetup { seed: 2, teams: vec![vec![0], vec![1]], spawn_rotation: 0 };
    let world = World::new(rules, &setup).unwrap();
    let reach = world.rules.map.cliff_width as i32;
    let grid = world.grid;
    let near_high =
        |i: i32, j: i32| (-reach..=reach).any(|dj| (-reach..=reach).any(|di| world.is_high_cell(i + di, j + dj)));
    let (mut rock, mut cliff) = (0, 0);
    for cell in (0..grid.cells()).filter(|cell| world.terrain[*cell] == Terrain::Wall) {
        let (i, j) = grid.cell(cell);
        if near_high(i, j) { cliff += 1 } else { rock += 1 }
    }
    assert!(rock > 500 && cliff > 100, "山 {rock} 格，断崖 {cliff} 格");
}
