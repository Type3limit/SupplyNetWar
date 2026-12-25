use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use snw_core::mechanisms::strategy::objective;
use snw_core::replay::ReplayTick;
use snw_core::{Slot, Submission, World};
use snw_protocol::{Command, Event, Power, Rules, StructureKind, UnitKind};

use crate::batch::unit_title;

// 除了造什么、练什么以外的玩法。
#[derive(Clone, Copy)]
enum Act {
    Zone,
    Occupy,
    Capture,
    Overdrive,
    Flank,
    Garrison,
    Claim,
    Launch,
    Intercept,
    Demolish,
    Clear,
    Upgrade,
    Repair,
    Scan,
    Decoy,
    Memo,
    Mark,
}

impl Act {
    const ALL: [Act; 17] = [
        Act::Zone,
        Act::Occupy,
        Act::Capture,
        Act::Overdrive,
        Act::Flank,
        Act::Garrison,
        Act::Claim,
        Act::Launch,
        Act::Intercept,
        Act::Demolish,
        Act::Clear,
        Act::Upgrade,
        Act::Repair,
        Act::Scan,
        Act::Decoy,
        Act::Memo,
        Act::Mark,
    ];

    // 名字、量词、在文档里的位置。
    const fn label(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Act::Zone => ("控制临时据点", "秒", "规则 18.1"),
            Act::Occupy => ("步兵占枢纽", "次", "规则 5.7"),
            Act::Capture => ("夺取建筑", "座", "规则 9"),
            Act::Overdrive => ("超载", "次", "规则 11"),
            Act::Flank => ("夹击", "次", "规则 7.7"),
            Act::Garrison => ("驻守民居和工事", "人次", "规则第 5 节“民居驻守”"),
            Act::Claim => ("占领电厂和雷达站", "次", "规则 5.9"),
            Act::Launch => ("发射导弹", "枚", "规则 5.10"),
            Act::Intercept => ("拦截导弹", "枚", "规则 5.11"),
            Act::Demolish => ("炸桥", "座", "规则 5.5"),
            Act::Clear => ("工兵清障", "次", "规则第 5 节“侦察车和工兵”"),
            Act::Upgrade => ("建筑升级", "次", "规则第 5 节“建筑升级”"),
            Act::Repair => ("维修", "次", "规则 18.1"),
            Act::Scan => ("雷达扫描", "次", "规则 18.1"),
            Act::Decoy => ("雷达诱饵", "次", "规则 18.1"),
            Act::Memo => ("备注 memo", "句", "接口第 5 节"),
            Act::Mark => ("标记 marks", "种", "接口第 5 节"),
        }
    }

    fn open(self, rules: &Rules) -> bool {
        match self {
            Act::Zone | Act::Repair | Act::Scan | Act::Decoy => rules.features.strategy,
            Act::Occupy | Act::Upgrade => rules.tactics.is_some(),
            Act::Capture => rules.features.capture,
            Act::Overdrive => rules.features.overdrive,
            Act::Flank => rules.features.flank,
            Act::Garrison | Act::Clear => rules.engineering.is_some(),
            Act::Claim => rules.facilities.is_some(),
            Act::Launch => rules.strike.is_some(),
            Act::Intercept => rules.strike.is_some_and(|strike| strike.intercept.is_some()),
            Act::Demolish => rules.map.bridges.is_some(),
            Act::Memo | Act::Mark => true,
        }
    }
}

const fn structure_title(kind: StructureKind) -> &'static str {
    match kind {
        StructureKind::Core => "核心",
        StructureKind::Relay => "中继塔",
        StructureKind::Extractor => "采集站",
        StructureKind::Hubstation => "枢纽站",
        StructureKind::Factory => "兵工厂",
        StructureKind::Turret => "炮塔",
        StructureKind::Depot => "储能站",
        StructureKind::Battery => "重炮台",
        StructureKind::Outpost => "野战节点",
        StructureKind::Wall => "墙体",
        StructureKind::Tree => "树木",
        StructureKind::House => "民居",
        StructureKind::Bunker => "速射堡",
        StructureKind::Lance => "重击塔",
        StructureKind::Fort => "野战工事",
        StructureKind::SupplyStation => "补给站",
        StructureKind::Watchtower => "观察哨",
        StructureKind::Bridge => "桥",
        StructureKind::Airfield => "机场",
        StructureKind::Silo => "导弹发射井",
        StructureKind::PowerPlant => "电厂",
        StructureKind::RadarStation => "雷达站",
    }
}

// 每满一分钟记一行，用来找从哪一刻起、在哪一项上落后。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Minute {
    pub minute: u32,
    pub vp: u32,
    pub energy: u32,
    pub income: u32,
    pub extractors: u32,
    pub hubs: u32,
    pub relays: u32,
    pub towers: u32,
    // 活着的有武器的单位值多少能量。
    pub army: u32,
    // 开局以来损失的单位值多少能量。
    pub lost: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SeatUsage {
    pub player: u32,
    pub name: String,
    pub won: bool,
    pub trained: Vec<(&'static str, u32)>,
    pub built: Vec<(&'static str, u32)>,
    pub used: Vec<(&'static str, u32, &'static str)>,
    pub unused: Vec<String>,
    // 磁暴期间断电的己方建筑，座次。
    pub storm_outages: u32,
    pub silo_orders: u32,
    pub silo_ready: bool,
    pub landed: u32,
    pub minutes: Vec<Minute>,
}

#[derive(Clone, Default)]
struct Tally {
    trained: [u32; UnitKind::ALL.len()],
    built: [u32; StructureKind::ALL.len()],
    acts: [u32; Act::ALL.len()],
    zone_ms: u32,
    storm_outages: u32,
    silo_orders: u32,
    silo_ready: bool,
    landed: u32,
    trained_cost: u32,
    minutes: Vec<Minute>,
}

#[derive(Clone, Copy)]
struct Known {
    kind: StructureKind,
    owner: u32,
    holder: u32,
    built: bool,
    lit: bool,
}

// 逐个决策 tick 对照前后两个局面，数出每个选手用了哪些玩法。
pub struct Usage {
    tallies: Vec<Tally>,
    structures: BTreeMap<u32, Known>,
    units: BTreeSet<u32>,
    sheltered: BTreeSet<u32>,
    flanked: BTreeSet<u32>,
    occupied: BTreeSet<(i32, i32, u32)>,
    aimed: BTreeSet<(u32, u32)>,
    memos: BTreeSet<(u32, String)>,
    marks: BTreeSet<(u32, String)>,
}

impl Usage {
    pub fn new(world: &World) -> Usage {
        let mut usage = Usage {
            tallies: vec![Tally::default(); world.players.len()],
            structures: BTreeMap::new(),
            units: BTreeSet::new(),
            sheltered: BTreeSet::new(),
            flanked: BTreeSet::new(),
            occupied: BTreeSet::new(),
            aimed: BTreeSet::new(),
            memos: BTreeSet::new(),
            marks: BTreeSet::new(),
        };
        usage.structures = usage.survey(world);
        for unit in &world.units {
            usage.units.insert(unit.id);
            usage.tally(unit.owner).trained_cost += world.rules.units[unit.kind].cost;
        }
        usage
    }

    // `world` 是这个决策算完以后的局面。
    pub fn record(&mut self, world: &World, line: &ReplayTick) {
        self.count_commands(world, line);
        self.count_units(world);
        self.count_structures(world);
        self.count_places(world);
        self.count_missiles(world, line.tick);
        if world.time_ms().is_multiple_of(60_000) {
            self.close_minute(world);
        }
    }

    fn close_minute(&mut self, world: &World) {
        for player in &world.players {
            let lit = |kind: StructureKind| {
                let mine =
                    world.structures.iter().filter(|s| s.owner == player.id && s.built && s.power == Power::Grid);
                mine.filter(|s| s.kind == kind).count() as u32
            };
            let units =
                || world.units.iter().filter(|unit| unit.owner == player.id).map(|unit| &world.rules.units[unit.kind]);
            let minute = Minute {
                minute: world.time_ms() / 60_000,
                vp: world.team(player.team).vp,
                energy: player.energy,
                income: player.income,
                extractors: lit(StructureKind::Extractor),
                hubs: lit(StructureKind::Hubstation),
                relays: lit(StructureKind::Relay),
                towers: lit(StructureKind::Turret) + lit(StructureKind::Bunker) + lit(StructureKind::Lance),
                army: units().filter(|spec| spec.weapon().is_some()).map(|spec| spec.cost).sum(),
                lost: self.tallies[player.id as usize - 1].trained_cost - units().map(|spec| spec.cost).sum::<u32>(),
            };
            self.tally(player.id).minutes.push(minute);
        }
    }

    fn tally(&mut self, player: u32) -> &mut Tally {
        &mut self.tallies[player as usize - 1]
    }

    fn act(&mut self, player: u32, act: Act) {
        self.tally(player).acts[act as usize] += 1;
    }

    fn count_commands(&mut self, world: &World, line: &ReplayTick) {
        for (player, submission) in (1..).zip(&line.submissions) {
            let Submission::Commands { slots, .. } = submission else { continue };
            let refused = world.player(player).rejections();
            for (index, slot) in (0..).zip(slots) {
                let Slot::Command(command) = slot else { continue };
                if refused.iter().any(|rejection| rejection.index == index) {
                    continue;
                }
                let act = match command {
                    Command::Overdrive { .. } => Act::Overdrive,
                    Command::Build { kind: StructureKind::Silo, .. } => {
                        self.tally(player).silo_orders += 1;
                        continue;
                    }
                    Command::Launch { .. } => Act::Launch,
                    Command::Clear { .. } => Act::Clear,
                    Command::Upgrade { .. } => Act::Upgrade,
                    Command::Repair { .. } => Act::Repair,
                    Command::Radar { decoy, .. } => {
                        if *decoy {
                            Act::Decoy
                        } else {
                            Act::Scan
                        }
                    }
                    Command::Attack { target, .. } => {
                        self.aimed.extend(u32::try_from(*target).map(|target| (target, player)));
                        continue;
                    }
                    _ => continue,
                };
                self.act(player, act);
            }
        }
        for (player, memo) in &line.memos {
            if self.memos.insert((*player, memo.clone())) {
                self.act(*player, Act::Memo);
            }
        }
        for (player, marks) in &line.marks {
            for label in marks.iter().filter_map(|mark| mark.label.clone()) {
                if self.marks.insert((*player, label)) {
                    self.act(*player, Act::Mark);
                }
            }
        }
    }

    fn count_units(&mut self, world: &World) {
        let (mut sheltered, mut flanked) = (BTreeSet::new(), BTreeSet::new());
        for unit in &world.units {
            if self.units.insert(unit.id) {
                let tally = self.tally(unit.owner);
                tally.trained[unit.kind as usize] += 1;
                tally.trained_cost += world.rules.units[unit.kind].cost;
            }
            if unit.is_sheltered() && sheltered.insert(unit.id) && !self.sheltered.contains(&unit.id) {
                self.act(unit.owner, Act::Garrison);
            }
            if unit.flanked && flanked.insert(unit.id) && !self.flanked.contains(&unit.id) {
                let presses = unit.presses.iter().filter_map(|press| world.unit_index(press.by));
                let attackers: BTreeSet<u32> = presses.map(|index| world.units[index].owner).collect();
                for attacker in attackers {
                    self.act(attacker, Act::Flank);
                }
            }
        }
        (self.sheltered, self.flanked) = (sheltered, flanked);
    }

    fn survey(&self, world: &World) -> BTreeMap<u32, Known> {
        let row = |s: &snw_core::Structure| {
            // Why: 桥一架好就归中立，要记住工地是谁的才知道是谁架的。
            let site = self.structures.get(&s.id).filter(|before| !before.built);
            let owner = if s.owner == 0 { site.map_or(0, |before| before.owner) } else { s.owner };
            let lit = s.power == Power::Grid;
            (s.id, Known { kind: s.kind, owner, holder: s.holder, built: s.built, lit })
        };
        world.structures.iter().map(row).collect()
    }

    fn count_structures(&mut self, world: &World) {
        let storm = world.is_storm_tick(world.tick);
        let next = self.survey(world);
        let last = std::mem::replace(&mut self.structures, next.clone());
        for (id, now) in &next {
            let before = last.get(id);
            let standing = before.filter(|before| before.built);
            if now.owner != 0 && now.built && standing.is_none() {
                self.tally(now.owner).built[now.kind as usize] += 1;
            }
            // Why: 民居的主人随驻军变，不算夺取。
            if now.owner != 0
                && now.kind != StructureKind::House
                && standing.is_some_and(|before| before.owner != now.owner)
            {
                self.act(now.owner, Act::Capture);
            }
            if now.holder != 0 && before.is_some_and(|before| before.holder != now.holder) {
                self.act(now.holder, Act::Claim);
            }
            if storm && now.owner != 0 && !now.lit && standing.is_some_and(|before| before.lit) {
                self.tally(now.owner).storm_outages += 1;
            }
        }
        for (id, _) in
            last.iter().filter(|(id, s)| s.kind == StructureKind::Bridge && s.built && !next.contains_key(id))
        {
            let shooters: Vec<u32> = self.aimed.range((*id, 0)..=(*id, u32::MAX)).map(|(_, player)| *player).collect();
            for player in shooters {
                self.act(player, Act::Demolish);
            }
        }
    }

    fn count_missiles(&mut self, world: &World, tick: u32) {
        let Some(rules) = world.rules.strike else { return };
        for silo in world.structures.iter().filter(|s| s.kind == StructureKind::Silo && s.built) {
            self.tally(silo.owner).silo_ready |= silo.arm_ms >= rules.charge_ms;
        }
        // 发射与拦截事件对全场公开，取一份即可。
        let Some(viewer) = world.players.iter().find(|p| !p.eliminated) else { return };
        for event in viewer.events_since(tick) {
            match event {
                Event::Intercepted { by, .. } => self.act(*by, Act::Intercept),
                Event::Struck { by, .. } => self.tally(*by).landed += 1,
                _ => {}
            }
        }
    }

    fn count_places(&mut self, world: &World) {
        if let Some(zone) = objective(world)
            && zone.starts_in_ms == 0
            && let Some(team) = zone.controller
        {
            for member in &world.teams[team as usize - 1].members {
                self.tally(*member).zone_ms += world.rules.game.decision_ticks * world.rules.game.tick_ms;
            }
        }
        let needed = world.rules.tactics.map_or(u32::MAX, |tactics| tactics.occupy_ms);
        let held = world.occupations(None).into_iter().filter(|spot| spot.held_ms >= needed);
        let occupied: BTreeSet<(i32, i32, u32)> = held.map(|spot| (spot.at.x, spot.at.y, spot.team)).collect();
        for (_, _, team) in occupied.difference(&self.occupied.clone()) {
            for member in &world.teams[*team as usize - 1].members {
                self.act(*member, Act::Occupy);
            }
        }
        self.occupied = occupied;
    }

    pub fn finish(self, world: &World, entrants: &[String]) -> Vec<SeatUsage> {
        let rules = &world.rules;
        let available = |doctrine: bool| !doctrine || rules.features.doctrine;
        let winner = world.outcome.as_ref().and_then(|outcome| outcome.winner_team);
        world
            .players
            .iter()
            .zip(self.tallies)
            .map(|(player, mut tally)| {
                tally.acts[Act::Zone as usize] = tally.zone_ms / 1000;
                let mut unused = Vec::new();
                let mut trained = Vec::new();
                for kind in rules.units.kinds().filter(|kind| available(rules.units[*kind].doctrine.is_some())) {
                    match tally.trained[kind as usize] {
                        0 => unused.push(unit_title(kind.name()).to_owned()),
                        count => trained.push((unit_title(kind.name()), count)),
                    }
                }
                let mut built = Vec::new();
                let open = |kind: &StructureKind| {
                    let spec = &rules.structures[*kind];
                    spec.buildable && available(spec.doctrine.is_some())
                };
                for kind in rules.structures.kinds().filter(open) {
                    match tally.built[kind as usize] {
                        0 => unused.push(structure_title(kind).to_owned()),
                        count => built.push((structure_title(kind), count)),
                    }
                }
                let mut used = Vec::new();
                for act in Act::ALL.into_iter().filter(|act| act.open(rules)) {
                    let (name, measure, place) = act.label();
                    match tally.acts[act as usize] {
                        0 => unused.push(format!("{name}（{place}）")),
                        count => used.push((name, count, measure)),
                    }
                }
                SeatUsage {
                    player: player.id,
                    name: entrants[player.entrant].clone(),
                    won: winner == Some(player.team),
                    trained,
                    built,
                    used,
                    unused,
                    storm_outages: tally.storm_outages,
                    silo_orders: tally.silo_orders,
                    silo_ready: tally.silo_ready,
                    landed: tally.landed,
                    minutes: tally.minutes,
                }
            })
            .collect()
    }
}

pub fn print_usage(seats: &[SeatUsage]) {
    let list = |items: &[(&str, u32)]| -> String {
        let items: Vec<String> = items.iter().map(|(name, count)| format!("{name} {count}")).collect();
        items.join("、")
    };
    for seat in seats {
        println!("选手 {} {}", seat.player, seat.name);
        println!("  训练：{}", list(&seat.trained));
        println!("  建成：{}", list(&seat.built));
        let used: Vec<String> =
            seat.used.iter().map(|(name, count, measure)| format!("{name} {count} {measure}")).collect();
        println!("  用过：{}", used.join("、"));
        println!("  磁暴里断电：{} 座次", seat.storm_outages);
        println!("  没用到：{}", seat.unused.join("、"));
    }
    println!("每分钟的对比（采集站到防御塔只算通电的；部队是有武器的单位值多少能量，损失从开局累计）");
    println!("分钟 选手  胜利点  余额  收入 采集站 枢纽 中继塔 防御塔  部队  损失");
    let rows = seats.iter().map(|seat| seat.minutes.len()).max().unwrap_or(0);
    for (row, seat) in (0..rows).flat_map(|row| seats.iter().map(move |seat| (row, seat))) {
        if let Some(m) = seat.minutes.get(row) {
            println!(
                "{:>4} {:>4} {:>7} {:>5} {:>5} {:>6} {:>4} {:>6} {:>6} {:>5} {:>5}",
                m.minute,
                seat.player,
                m.vp,
                m.energy,
                m.income,
                m.extractors,
                m.hubs,
                m.relays,
                m.towers,
                m.army,
                m.lost
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use snw_core::mechanisms::strike::Strike;
    use snw_core::{Scenario, ScenarioPlayer, ScenarioStructure, ScenarioUnit};
    use snw_protocol::Mark;

    fn rules() -> Rules {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../supply-net-war/rules.json");
        Rules::from_json(&std::fs::read_to_string(path).expect("读 rules.json")).expect("rules.json 合法")
    }

    fn structure(id: u32, kind: StructureKind, owner: u32, x: i32, y: i32) -> ScenarioStructure {
        let text = format!(r#"{{"id":{id},"kind":"{}","owner":{owner},"x":{x},"y":{y}}}"#, kind.name());
        serde_json::from_str(&text).expect("建筑")
    }

    fn unit(id: u32, kind: UnitKind, owner: u32, x: i32, y: i32) -> ScenarioUnit {
        let text = format!(r#"{{"id":{id},"kind":"{}","owner":{owner},"x":{x},"y":{y}}}"#, kind.name());
        serde_json::from_str(&text).expect("单位")
    }

    fn play(world: &mut World, usage: &mut Usage, commands: Vec<Command>, decisions: u32) {
        let slots = commands.into_iter().map(Slot::Command).collect();
        let mut submissions = vec![Submission::Commands { slots, say: None }, Submission::Silent];
        for _ in 0..decisions {
            let line = ReplayTick {
                tick: world.tick,
                submissions: submissions.clone(),
                timeouts: vec![],
                memos: vec![(1, "进屋".into())],
                marks: vec![(1, vec![Mark { x: 30_000, y: 30_000, label: Some("守这里".into()) }])],
                checksum: None,
            };
            world.run_decision(&submissions);
            usage.record(world, &line);
            submissions[0] = Submission::Silent;
        }
    }

    #[test]
    fn mechanisms_are_counted_from_what_happened_in_the_world() {
        let scenario = Scenario {
            seed: 1,
            rows: vec![".".repeat(64); 64],
            ores: vec![],
            hubs: vec![],
            players: vec![ScenarioPlayer { team: 1, energy: Some(500) }, ScenarioPlayer { team: 2, energy: Some(500) }],
            structures: vec![
                structure(1, StructureKind::Core, 1, 12_000, 12_000),
                structure(2, StructureKind::Core, 2, 52_000, 52_000),
                structure(3, StructureKind::House, 0, 26_000, 12_000),
                structure(4, StructureKind::Factory, 1, 12_000, 24_000),
            ],
            units: vec![unit(10, UnitKind::Infantry, 1, 23_000, 12_000)],
            vp_goal: None,
            max_time_ms: None,
            storms: Some(vec![]),
        };
        let mut world = World::from_scenario(rules(), &scenario).expect("场景合法");
        let mut usage = Usage::new(&world);
        let orders = vec![
            Command::Garrison { ids: vec![10], target: 3, queue: false },
            Command::Overdrive { id: 4 },
            // 没有这座建筑，会被拒绝，不算用过。
            Command::Overdrive { id: 999 },
            Command::Train { at: 1, kind: UnitKind::Infantry },
            Command::Build { kind: StructureKind::Relay, x: 20_000, y: 20_000 },
        ];
        play(&mut world, &mut usage, orders, 100);
        let seats = usage.finish(&world, &["甲".into(), "乙".into()]);
        assert_eq!(seats[0].trained, [("步兵", 1)]);
        assert_eq!(seats[0].built, [("中继塔", 1)]);
        assert_eq!(
            seats[0].used,
            [("超载", 1, "次"), ("驻守民居和工事", 1, "人次"), ("备注 memo", 1, "句"), ("标记 marks", 1, "种")]
        );
        assert!(seats[0].unused.contains(&"夺取建筑（规则 9）".to_owned()));
        assert!(seats[0].unused.contains(&"武装直升机".to_owned()));
        assert!(!seats[0].unused.iter().any(|name| name == "重炮台" || name == "前进车"), "本版没有学说");
        assert!(seats[1].used.is_empty());
    }

    #[test]
    fn a_missile_shot_down_counts_for_the_flak_that_covers_it() {
        let scenario = Scenario {
            seed: 1,
            rows: vec![".".repeat(64); 64],
            ores: vec![],
            hubs: vec![],
            players: vec![ScenarioPlayer { team: 1, energy: Some(500) }, ScenarioPlayer { team: 2, energy: Some(500) }],
            structures: vec![
                structure(1, StructureKind::Core, 1, 12_000, 12_000),
                structure(2, StructureKind::Core, 2, 52_000, 52_000),
            ],
            units: vec![unit(10, UnitKind::Flak, 1, 30_000, 24_000)],
            vp_goal: None,
            max_time_ms: None,
            storms: Some(vec![]),
        };
        let mut world = World::from_scenario(rules(), &scenario).expect("场景合法");
        let (at, hp) = (world.units[0].pos, rules().strike.unwrap().intercept.unwrap().hp);
        world.strikes.push(Strike { id: 900, hp, by: 2, from: at, at, left_ms: 6_000 });
        let mut usage = Usage::new(&world);
        play(&mut world, &mut usage, vec![], 40);
        let seats = usage.finish(&world, &["甲".into(), "乙".into()]);
        assert!(seats[0].used.contains(&("拦截导弹", 1, "枚")));
        assert!(seats[1].used.is_empty());
    }

    #[test]
    fn a_row_is_kept_for_every_full_minute() {
        let scenario = Scenario {
            seed: 1,
            rows: vec![".".repeat(64); 64],
            ores: vec![],
            hubs: vec![],
            players: vec![ScenarioPlayer { team: 1, energy: Some(500) }, ScenarioPlayer { team: 2, energy: Some(500) }],
            structures: vec![
                structure(1, StructureKind::Core, 1, 12_000, 12_000),
                structure(2, StructureKind::Core, 2, 52_000, 52_000),
            ],
            // 队伍 2 的步兵站在队伍 1 的核心跟前，会被打死。
            units: vec![
                unit(10, UnitKind::Infantry, 1, 12_000, 20_000),
                unit(11, UnitKind::Infantry, 2, 20_000, 12_000),
            ],
            vp_goal: None,
            max_time_ms: None,
            storms: Some(vec![]),
        };
        let mut world = World::from_scenario(rules(), &scenario).expect("场景合法");
        let mut usage = Usage::new(&world);
        play(&mut world, &mut usage, vec![Command::Train { at: 1, kind: UnitKind::Infantry }], 700);
        let seats = usage.finish(&world, &["甲".into(), "乙".into()]);
        let price = world.rules.units[UnitKind::Infantry].cost;
        let minutes: Vec<u32> = seats[0].minutes.iter().map(|m| m.minute).collect();
        assert_eq!(minutes, [1, 2]);
        assert_eq!((seats[0].minutes[1].army, seats[0].minutes[1].lost), (2 * price, 0));
        assert_eq!((seats[1].minutes[1].army, seats[1].minutes[1].lost), (0, price));
        assert_eq!(seats[0].minutes[1].income, world.rules.economy.core_income);
    }
}
