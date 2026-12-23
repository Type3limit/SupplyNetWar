mod common;

use common::*;
use snw_core::{Scenario, World};
use snw_protocol::{Command, Heat, Power, Reason, Stance, Status, StructureKind, UnitKind};

fn wide() -> Scenario {
    let mut scenario = duel();
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 16_000, 48_000), core(2, 2, 88_000, 88_000)];
    scenario
}

fn overdrive(world: &mut World, id: u32) {
    decide(world, vec![(1, vec![Command::Overdrive { id: i64::from(id) }])]);
}

fn settle_to_decision(world: &mut World) {
    while !world.decision_due() {
        tick(world);
    }
}

// Why: 规则 16.1：设置倒计时的那个 tick 算第 1 个，超载减到 0 的那一步接着开始过热、当步不减。
#[test]
fn overdrive_runs_then_overheats_for_the_rule_durations() {
    let rules = first_batch();
    let tick_ms = rules.game.tick_ms;
    let mut scenario = wide();
    scenario.structures.push(place_structure(10, 1, StructureKind::Turret, 24_000, 48_000));
    let mut world = start_with(rules.clone(), &scenario);
    overdrive(&mut world, 10);
    assert!(reasons(&world, 1).is_empty(), "超载指令被拒绝：{:?}", reasons(&world, 1));
    assert_eq!(
        structure(&world, 10).overdrive_ms,
        rules.overdrive.active_ms - tick_ms,
        "下达的 tick 算超载期的第 1 个 tick"
    );
    ticks(&mut world, ms_to_ticks(&rules, rules.overdrive.active_ms) - 2);
    assert_eq!((structure(&world, 10).overdrive_ms, structure(&world, 10).overheat_ms), (tick_ms, 0));
    tick(&mut world);
    assert_eq!(
        (structure(&world, 10).overdrive_ms, structure(&world, 10).overheat_ms),
        (0, rules.overdrive.overheat_ms)
    );
    for _ in 0..ms_to_ticks(&rules, rules.overdrive.overheat_ms) - 1 {
        tick(&mut world);
        let turret = structure(&world, 10);
        assert!(turret.overheat_ms > 0 && !World::is_working(turret), "过热的建筑不工作");
        assert_eq!(turret.power, Power::Grid, "过热的建筑仍然导通");
    }
    assert_eq!(structure(&world, 10).overheat_ms, tick_ms);
    tick(&mut world);
    assert_eq!(structure(&world, 10).overheat_ms, 0);
    assert!(World::is_working(structure(&world, 10)));
}

#[test]
fn overdrive_is_refused_for_wrong_targets_and_repeats() {
    let rules = first_batch();
    let mut scenario = wide();
    scenario.structures.push(place_structure(10, 1, StructureKind::Turret, 24_000, 48_000));
    scenario.structures.push(place_structure(11, 1, StructureKind::Depot, 16_000, 56_000));
    scenario.structures.push(place_structure(12, 1, StructureKind::Turret, 60_000, 20_000));
    let mut world = start_with(rules, &scenario);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                Command::Overdrive { id: 1 },
                Command::Overdrive { id: 11 },
                Command::Overdrive { id: 12 },
                Command::Overdrive { id: 10 },
                Command::Overdrive { id: 10 },
                Command::Overdrive { id: 2 },
            ],
        )],
    );
    assert_eq!(
        reasons(&world, 1),
        vec![
            (0, Reason::NotAllowed),
            (1, Reason::NotAllowed),
            (2, Reason::NotReady),
            (4, Reason::NotReady),
            (5, Reason::NoSuchEntity)
        ]
    );
    settle_to_decision(&mut world);
    overdrive(&mut world, 10);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::NotReady)], "超载中的建筑不能再次超载");
}

#[test]
fn overdrive_is_refused_when_the_feature_is_off() {
    let mut scenario = wide();
    scenario.structures.push(place_structure(10, 1, StructureKind::Turret, 24_000, 48_000));
    let mut world = start(&scenario);
    overdrive(&mut world, 10);
    assert_eq!(reasons(&world, 1), vec![(0, Reason::FeatureOff)]);
}

fn outpost_turret() -> Scenario {
    let mut scenario = wide();
    scenario.structures.push(place_structure(9, 1, StructureKind::Relay, 28_000, 48_000));
    scenario.structures.push(place_structure(10, 1, StructureKind::Turret, 40_000, 48_000));
    scenario
}

#[test]
fn overdriven_turrets_hit_harder_and_overheated_structures_take_more_damage() {
    let rules = first_batch();
    let turret = rules.structures[StructureKind::Turret].weapon().expect("炮塔有武器");
    let infantry = rules.units[UnitKind::Infantry].weapon().expect("步兵有武器");
    let mut scenario = outpost_turret();
    scenario.units.push(snw_core::ScenarioUnit {
        stance: Some(Stance::Passive),
        ..place_unit(30, 2, UnitKind::Heavy, 44_000, 58_000)
    });
    let mut world = start_with(rules.clone(), &scenario);
    overdrive(&mut world, 10);
    let full = unit(&world, 30).hp;
    let armor = rules.units[UnitKind::Heavy].armor;
    let pct = rules.overdrive.output_pct[&StructureKind::Turret];
    let boosted = (turret.attack * pct / 100).saturating_sub(armor).max(rules.combat.min_damage);
    run_until(&mut world, 40, |world| unit(world, 30).hp < full);
    assert_eq!(full - unit(&world, 30).hp, boosted, "超载的炮塔攻击力按倍率放大");

    let mut scenario = outpost_turret();
    scenario.units.push(place_unit(30, 2, UnitKind::Infantry, 62_000, 72_000));
    let mut world = start_with(rules.clone(), &scenario);
    overdrive(&mut world, 10);
    let active_ticks = ms_to_ticks(&rules, rules.overdrive.active_ms);
    ticks(&mut world, active_ticks);
    assert!(structure(&world, 10).overheat_ms > 0, "超载结束后进入过热");
    settle_to_decision(&mut world);
    decide(&mut world, vec![(2, vec![Command::AttackMove { ids: ids(&[30]), x: 40_000, y: 48_000, queue: false }])]);
    let before = structure(&world, 10).hp;
    run_until(&mut world, 200, |world| structure(world, 10).hp < before);
    let hit = infantry.attack * infantry.structure_damage_pct / 100;
    let hit = hit.max(rules.combat.min_damage);
    assert_eq!(
        before - structure(&world, 10).hp,
        hit * rules.overdrive.overheat_damage_pct / 100,
        "过热的建筑受到的伤害按倍率放大"
    );
}

#[test]
fn overdriven_factories_train_faster_and_hubs_score_double() {
    let rules = even_hubs(first_batch());
    let mut scenario = wide();
    scenario.hubs.push(hub(24_000, 56_000));
    scenario.structures.push(place_structure(10, 1, StructureKind::Hubstation, 24_000, 56_000));
    scenario.structures.push(place_structure(11, 1, StructureKind::Factory, 26_000, 40_000));
    let mut world = start_with(rules.clone(), &scenario);
    decide(
        &mut world,
        vec![(
            1,
            vec![
                Command::Overdrive { id: 10 },
                Command::Overdrive { id: 11 },
                Command::Train { at: 11, kind: UnitKind::Infantry },
            ],
        )],
    );
    assert!(reasons(&world, 1).is_empty(), "{:?}", reasons(&world, 1));
    let factory = structure(&world, 11);
    let pct = rules.overdrive.output_pct[&StructureKind::Factory];
    assert_eq!(
        factory.training.map(|training| training.done_ms),
        Some(rules.game.tick_ms * pct / 100),
        "兵工厂每 tick 推进 tick_ms × 倍率 / 100"
    );
    let hub_pct = rules.overdrive.output_pct[&StructureKind::Hubstation];
    run_until(&mut world, 40, |world| world.team(1).vp > 0);
    assert_eq!(world.team(1).vp, rules.economy.hub_vp * hub_pct / 100, "超载的枢纽站每秒胜利点按倍率放大");
}

#[test]
fn relays_link_further_while_overdriven_and_shorter_while_overheated() {
    let rules = first_batch();
    let normal = rules.network.link_range as i32;
    let boosted = rules.overdrive.relay_link_range as i32;
    let mut scenario = wide();
    scenario.structures.push(place_structure(10, 1, StructureKind::Relay, 16_000 + normal, 48_000));
    scenario.structures.push(place_structure(11, 1, StructureKind::Turret, 16_000 + normal + boosted, 48_000));
    let mut world = start_with(rules.clone(), &scenario);
    assert_eq!(structure(&world, 11).power, Power::Unpowered);
    overdrive(&mut world, 10);
    assert_eq!(structure(&world, 11).power, Power::Grid, "超载的中继塔按超载上限连线，另一端取较大的上限");
    let state = state(&mut world, 1);
    let relay = state.structures.iter().find(|view| view.id == 10).expect("中继塔在局面里");
    assert_eq!((relay.status, relay.heat), (Status::Overdrive, Heat::Overdrive));
    assert!(relay.timers.and_then(|timers| timers.overdrive).is_some());
    let active_ticks = ms_to_ticks(&rules, rules.overdrive.active_ms);
    ticks(&mut world, active_ticks);
    assert!(structure(&world, 10).overheat_ms > 0);
    assert_eq!(structure(&world, 11).power, Power::Unpowered, "过热的中继塔的连线上限是过热的上限");
    assert_eq!(structure(&world, 10).power, Power::Unpowered, "核心离过热的中继塔超过过热的上限");
}

fn lead_hold(world: &mut World) -> Vec<i64> {
    let mut bot = snw_bots::find("b3_hold").unwrap().create(&[]).unwrap();
    bot.on_init(&world.init_view(1, "overdrive"));
    let orders = bot.on_state(&state(world, 1));
    let ids = orders
        .commands
        .iter()
        .filter_map(|cmd| match cmd {
            Command::Overdrive { id } => Some(*id),
            _ => None,
        })
        .collect();
    decide(world, vec![(1, orders.commands)]);
    assert!(reasons(world, 1).is_empty());
    ids
}

#[test]
fn hold_staggers_nearby_turrets_and_ignores_a_lone_scout() {
    let mut scenario = wide();
    scenario.structures.push(place_structure(10, 1, StructureKind::Turret, 24_000, 45_000));
    scenario.structures.push(place_structure(11, 1, StructureKind::Turret, 24_000, 51_000));
    scenario.units.push(place_unit(20, 2, UnitKind::Raider, 35_000, 48_000));
    let mut world = start_with(first_batch(), &scenario);
    assert!(lead_hold(&mut world).is_empty());
    scenario.units[0].kind = UnitKind::Heavy;
    let mut world = start(&scenario);
    assert!(lead_hold(&mut world).is_empty());
    let mut world = start_with(first_batch(), &scenario);
    assert_eq!(lead_hold(&mut world), [10]);
    assert!(structure(&world, 10).overdrive_ms > 0);
    assert_eq!(structure(&world, 11).overdrive_ms, 0);
    settle_to_decision(&mut world);
    assert!(lead_hold(&mut world).is_empty());
}

#[test]
fn hold_uses_hub_overdrive_only_when_the_last_points_are_in_reach() {
    let rules = first_batch();
    let mut scenario = wide();
    scenario.hubs.push(hub(24_000, 56_000));
    scenario.structures.push(place_structure(10, 1, StructureKind::Hubstation, 24_000, 56_000));
    let rate = rules.economy.hub_vp * rules.overdrive.output_pct[&StructureKind::Hubstation] / 100;
    let goal = rate * (rules.overdrive.active_ms / 1000);
    scenario.vp_goal = Some(goal + 1);
    let mut world = start_with(rules.clone(), &scenario);
    assert!(lead_hold(&mut world).is_empty());
    scenario.vp_goal = Some(goal);
    let mut world = start_with(rules.clone(), &scenario);
    assert_eq!(lead_hold(&mut world), [10]);
    run_until(&mut world, rules.ticks_for(rules.overdrive.active_ms) + 1, World::is_over);
    assert_eq!(world.team(1).vp, goal);
}
