// 导弹、桥、中立设施、战绩和脚本的标记：画面事件、事件流和看点各记了什么。
mod common;

use snw_core::{Scenario, ScenarioPlayer, ScenarioStructure, ScenarioUnit, Submission, World};
use snw_protocol::{Command, Mark, StructureKind as S, UnitKind as U};
use snw_viewer::frame::{STRUCTURE, UNIT, what};
use snw_viewer::highlights::{HOTSPOT_TICKS, Highlight, Kind};
use snw_viewer::layout::{EventRow, ShotRow};
use snw_viewer::timeline::{FeedItem, Timeline};
use snw_viewer::track::Tracker;

const SIDE: usize = 64;

fn structure(id: u32, owner: u32, kind: S, x: i32, y: i32) -> ScenarioStructure {
    ScenarioStructure { id: Some(id), owner, kind, x, y, built: true, hp: None, progress_ms: 0, charge: 0 }
}

fn unit(id: u32, owner: u32, kind: U, x: i32, y: i32) -> ScenarioUnit {
    ScenarioUnit { id: Some(id), owner, kind, x, y, hp: None, rations: None, cargo: 0, stance: None }
}

fn scenario() -> Scenario {
    Scenario {
        seed: 1,
        rows: vec![".".repeat(SIDE); SIDE],
        ores: Vec::new(),
        hubs: Vec::new(),
        players: vec![ScenarioPlayer { team: 1, energy: Some(1_000) }, ScenarioPlayer { team: 2, energy: Some(1_000) }],
        structures: vec![structure(1, 1, S::Core, 8_000, 8_000), structure(2, 2, S::Core, 56_000, 56_000)],
        units: Vec::new(),
        vp_goal: None,
        max_time_ms: None,
        storms: None,
    }
}

struct Broadcast {
    world: World,
    tracker: Tracker,
    timeline: Timeline,
    events: Vec<(u32, EventRow)>,
    shots: Vec<ShotRow>,
}

impl Broadcast {
    fn new(scenario: &Scenario) -> Broadcast {
        let world = World::from_scenario(common::rules(), scenario).expect("场景合法");
        Broadcast {
            tracker: Tracker::new(&world),
            timeline: Timeline::new(&world),
            world,
            events: Vec::new(),
            shots: Vec::new(),
        }
    }

    fn step(&mut self, player: u32, commands: &[Command]) {
        let mut submissions = vec![Submission::Silent; self.world.players.len()];
        if !commands.is_empty() {
            assert!(self.world.decision_due(), "tick {} 不是决策 tick", self.world.tick);
            submissions[player as usize - 1] = Submission::from_commands(commands, None);
        }
        let tick = self.world.tick;
        self.world.step(&submissions);
        let (mut events, mut shots) = (Vec::new(), Vec::new());
        self.tracker.observe(&self.world, &mut events, &mut shots);
        self.timeline.record(tick, &self.world, &events, &shots);
        self.events.extend(events.into_iter().map(|event| (tick, event)));
        self.shots.extend(shots);
    }

    fn wait(&mut self, ticks: u32) {
        for _ in 0..ticks {
            self.step(1, &[]);
        }
    }

    fn feed(&self, kind: &str) -> Vec<&FeedItem> {
        self.timeline.feed.iter().filter(|item| item.kind == kind).collect()
    }

    fn event(&self, code: u8) -> Vec<&(u32, EventRow)> {
        self.events.iter().filter(|(_, event)| event.what == code).collect()
    }

    fn highlights(&self, kind: Kind) -> Vec<&Highlight> {
        self.timeline.highlights.list.iter().filter(|item| item.kind == kind).collect()
    }
}

#[test]
fn a_missile_is_a_launch_then_a_strike_and_the_feed_counts_what_it_destroyed() {
    let mut scenario = scenario();
    scenario.structures.extend([structure(3, 1, S::Silo, 18_000, 12_000), structure(4, 2, S::Relay, 44_000, 40_000)]);
    scenario.units.extend([unit(10, 2, U::Infantry, 42_500, 42_500), unit(11, 2, U::Infantry, 20_500, 50_500)]);
    let mut show = Broadcast::new(&scenario);
    let rules = show.world.rules.strike.expect("有导弹");
    show.world.structures.iter_mut().find(|s| s.id == 3).expect("发射井").arm_ms = rules.charge_ms;
    // 让落点探明过。
    show.world.units.iter_mut().for_each(|unit| unit.stance = snw_protocol::Stance::Passive);
    show.step(1, &[Command::Launch { at: 3, x: 20_000, y: 14_000 }]);
    let flight = rules.flight_ms / show.world.rules.game.tick_ms;
    assert_eq!(show.feed("launched").len(), 1);
    assert_eq!(show.world.strikes.len(), 1);
    show.wait(flight + 100);
    let (landing, blast) = show.event(what::STRUCK)[0];
    assert_eq!(*landing, flight, "发射的那个 tick 就算第一步");
    assert_eq!((blast.owner, blast.x, blast.y), (1, 20_000, 14_000));
    let struck = show.feed("struck");
    assert_eq!((struck.len(), struck[0].count, struck[0].losses.as_slice()), (1, 1, &[1, 0][..]), "炸掉了自己的发射井");
    let razed = show.feed("destroyed");
    assert_eq!((razed.len(), razed[0].by, razed[0].by_class), (1, 1, STRUCTURE), "被导弹炸掉的写明是谁的");
    let (launch, strike) = (show.highlights(Kind::Launch), show.highlights(Kind::Strike));
    assert_eq!((launch.len(), strike.len()), (1, 1));
    assert_eq!((launch[0].x, launch[0].y), (18_000, 12_000), "先看发射井");
    assert_eq!((strike[0].x, strike[0].y, strike[0].peak), (20_000, 14_000, landing - landing % HOTSPOT_TICKS));
    assert!(strike[0].from < strike[0].peak && strike[0].peak < strike[0].to, "落地前就切过去，落地后再留一会儿");
    let hotspots = &show.timeline.highlights.hotspots;
    assert!(hotspots.windows(2).all(|pair| pair[0].tick <= pair[1].tick), "热点按时间先后排列");
    let marker = show.timeline.markers.iter().find(|marker| marker.kind == "strike").expect("进度条上有标记");
    assert_eq!(marker.tick, *landing);
}

#[test]
fn a_missile_shot_down_is_an_interception_and_never_a_landing() {
    let mut scenario = scenario();
    scenario.structures.push(structure(3, 1, S::Silo, 18_000, 12_000));
    scenario.units.push(unit(10, 2, U::Flak, 32_500, 20_500));
    let mut show = Broadcast::new(&scenario);
    let rules = show.world.rules.strike.expect("有导弹");
    show.world.structures.iter_mut().find(|s| s.id == 3).expect("发射井").arm_ms = rules.charge_ms;
    show.step(1, &[Command::Launch { at: 3, x: 20_000, y: 14_000 }]);
    let missile = show.world.strikes[0].id;
    show.wait(rules.flight_ms / show.world.rules.game.tick_ms + 20);
    let downed = show.event(what::INTERCEPTED);
    let row = &downed[0].1;
    assert_eq!((downed.len(), row.id, row.owner, row.value), (1, missile, 1, 2), "谁的导弹，被谁打下来");
    let shots = show.shots.iter().filter(|shot| shot.target == missile);
    assert!(shots.clone().count() > 5 && shots.clone().all(|shot| (shot.to_x, shot.to_y) == (20_000, 14_000)));
    assert!(show.event(what::STRUCK).is_empty() && show.feed("struck").is_empty());
    let feed = show.feed("intercepted");
    assert_eq!((feed.len(), feed[0].player, feed[0].other), (1, 2, 1));
    assert!(show.timeline.markers.iter().all(|marker| marker.kind != "strike"), "没落地的不留落地标记");
}

#[test]
fn kills_go_to_the_costliest_shooter_and_earn_ranks() {
    let mut scenario = scenario();
    scenario.units.extend([unit(10, 1, U::Heavy, 30_500, 30_500), unit(11, 1, U::Infantry, 30_500, 32_500)]);
    for k in 0..4 {
        let target = unit(20 + k, 2, U::Sapper, 34_500, 28_500 + 2_000 * k as i32);
        scenario.units.push(ScenarioUnit { hp: Some(1), ..target });
    }
    let mut show = Broadcast::new(&scenario);
    show.wait(300);
    let gone = show.event(what::VANISHED).len() as u32;
    assert_eq!(gone, 4);
    let total: u32 = (0..show.world.units.len()).map(|index| u32::from(show.tracker.kills(index))).sum();
    assert_eq!(total, gone, "每个战果记给一个单位");
    let (_, promoted) = show.event(what::PROMOTED)[0];
    assert_eq!((promoted.class, promoted.owner, promoted.value), (UNIT, 1, 3));
    assert_eq!(show.feed("promoted")[0].count, 3);
}

#[test]
fn a_finished_bridge_names_its_builder_and_blowing_it_up_is_worth_watching() {
    let mut scenario = scenario();
    for row in &mut scenario.rows {
        row.replace_range(30..34, "~~~~");
    }
    let total = common::rules().structures[S::Bridge].build_ms.expect("能造");
    scenario.structures.push(ScenarioStructure {
        built: false,
        progress_ms: total - 200,
        ..structure(50, 1, S::Bridge, 32_000, 32_000)
    });
    scenario.units.extend([unit(9, 1, U::Sapper, 27_500, 30_500), unit(10, 1, U::Heavy, 27_500, 32_500)]);
    let mut show = Broadcast::new(&scenario);
    show.wait(12);
    let (_, done) = show.event(what::COMPLETED)[0];
    assert_eq!((done.owner, done.value), (0, 1), "桥归中立，value 记谁架的");
    assert!(show.event(what::CAPTURED).is_empty(), "架好不算被夺取");
    assert_eq!(show.feed("built")[0].player, 1);
    show.step(1, &[Command::Attack { ids: vec![10], target: 50, queue: false }]);
    show.wait(1_200);
    let razed = show.feed("destroyed");
    assert_eq!((razed.len(), razed[0].player, razed[0].by), (1, 0, 1));
    let fight = show.highlights(Kind::Fight);
    assert_eq!((fight.len(), fight[0].subject, fight[0].player), (1, S::Bridge.index() as u8, 1), "炸桥是一个看点");
}

#[test]
fn claiming_a_plant_is_announced() {
    let mut scenario = scenario();
    scenario.structures.push(structure(3, 0, S::PowerPlant, 30_000, 12_000));
    scenario.units.push(unit(10, 1, U::Infantry, 23_500, 12_500));
    let mut show = Broadcast::new(&scenario);
    show.wait(show.world.rules.facilities.expect("有设施").claim_ms / 50 + 20);
    let (_, claimed) = show.event(what::CLAIMED)[0];
    assert_eq!((claimed.owner, claimed.value, claimed.id), (1, 0, 3));
    assert_eq!(show.feed("claimed")[0].subject, S::PowerPlant.index() as u8);
    assert_eq!(show.highlights(Kind::Build).len(), 1);
}

#[test]
fn a_new_mark_becomes_one_plan() {
    let mut show = Broadcast::new(&scenario());
    let mark = |x: i32, label: &str| Mark { x, y: 56_000, label: Some(label.into()) };
    for second in 0..90 {
        let marks = [mark(50_000 + second * 100, "夹击"), mark(9_000, " ")];
        show.timeline.highlights.intend(show.world.tick, &show.world, 1, &marks);
        if second == 30 {
            show.timeline.highlights.intend(show.world.tick, &show.world, 1, &[mark(20_000, "炸桥")]);
        }
        show.wait(HOTSPOT_TICKS);
    }
    let plans = show.highlights(Kind::Plan);
    let notes: Vec<_> = plans.iter().map(|plan| (plan.note.as_str(), plan.from / HOTSPOT_TICKS)).collect();
    assert_eq!(notes, [("夹击", 0), ("炸桥", 30), ("夹击", 60)], "同一个打算一分钟内只报一次，空的不报");
    assert_eq!((plans[0].owner, plans[0].subject), (2, S::Core.index() as u8), "标记旁边是对手的核心");
}
