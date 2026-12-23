use std::collections::VecDeque;

use serde::Serialize;
use snw_core::mechanisms::strategy::objective;
use snw_core::{Order, Unit, World};
use snw_geometry::grid::{CELL, Point};
use snw_protocol::{Mark, Power, StructureKind};

use crate::frame::{STRUCTURE, UNIT, position_of, what};
use crate::layout::{EventRow, ShotRow};

pub const HOTSPOT_TICKS: u32 = 20;
pub const NO_SUBJECT: u8 = u8::MAX;

// Why: 看点的计分（《引擎实现说明》8.7）：开火最常见、分数最低，核心被毁一次就决定镜头。
pub mod heat {
    pub const UNIT_SHOT: u32 = 1;
    pub const STRUCTURE_SHOT: u32 = 2;
    pub const UNIT_DEATH: u32 = 4;
    pub const STRUCTURE_LOST: u32 = 12;
    pub const CORE_LOST: u32 = 60;
    pub const BRIDGE_LOST: u32 = 24;
    pub const OUTAGE: u32 = 3;
    pub const CLAIMED: u32 = 8;
    pub const BLAST: u32 = 40;
    pub const NOTED: u32 = 6;
}

const LINK: i64 = 22 * CELL as i64;
const MERGE: i64 = 12 * CELL as i64;
const CORE_AREA: i64 = 30 * CELL as i64;
const HUB_AREA: i64 = 10 * CELL as i64;
const ZONE_AREA: i64 = 18 * CELL as i64;
const TARGET_AREA: i64 = 10 * CELL as i64;
// 导弹落地前后、脚本写下打算之后、单位成了王牌之后，各自值得看这么多秒。
const LAUNCH_SECONDS: u32 = 4;
const INCOMING_SECONDS: u32 = 5;
const AFTERMATH_SECONDS: u32 = 4;
const PLAN_SECONDS: u32 = 5;
const ACE_SECONDS: u32 = 7;
// Why: 脚本每次都重发全部标记；同一句话在附近写过不久的不算新的打算，一个选手也不能一直占着镜头。
const PLAN_AREA: i64 = 24 * CELL as i64;
const PLAN_REPEAT_TICKS: u32 = 60 * HOTSPOT_TICKS;
const PLAN_REST_TICKS: u32 = 20 * HOTSPOT_TICKS;
const ACE_KILLS: u32 = 6;
const MARCH_WINDOWS: usize = 3;
const MARCH_DISTANCE: i64 = 5 * CELL as i64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Fight,
    March,
    Build,
    Zone,
    Launch,
    Strike,
    Plan,
    Ace,
}

impl Kind {
    // 一秒里至少几分才算新的看点。行军的分数是造价除以 30，4 分相当于 4 名步兵。
    fn least(self) -> u32 {
        match self {
            Kind::Fight => 2,
            Kind::March => 4,
            _ => 1,
        }
    }

    // 连续这么多 tick 没有新的事就结束。
    fn idle(self) -> u32 {
        HOTSPOT_TICKS
            * match self {
                Kind::March => 3,
                Kind::Build => 25,
                _ => 6,
            }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Core,
    Zone,
    Hub,
    Field,
}

// player 是动手的一方，owner 是挨打或被当作目标的一方，host 是附近那座核心的主人，subject 是涉及的最值钱的建筑类型
// （王牌是单位类型），aim 是动手的一方开火的平均方向（长度 1000），note 是脚本在地图上写的标记。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Highlight {
    pub kind: Kind,
    pub from: u32,
    pub to: u32,
    pub peak: u32,
    pub x: i32,
    pub y: i32,
    pub player: u32,
    pub owner: u32,
    pub place: Place,
    pub host: u32,
    pub subject: u8,
    pub aim: [i32; 2],
    pub note: String,
}

impl Highlight {
    fn new(kind: Kind, window: u32, at: Point) -> Highlight {
        Highlight {
            kind,
            from: window,
            to: window,
            peak: window,
            x: at.x,
            y: at.y,
            player: 0,
            owner: 0,
            place: Place::Field,
            host: 0,
            subject: NO_SUBJECT,
            aim: [0, 0],
            note: String::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Hotspot {
    pub tick: u32,
    pub highlight: u32,
    pub x: i32,
    pub y: i32,
    pub reach: i32,
    pub score: u32,
}

#[derive(Clone, Copy, Debug)]
struct Spark {
    at: Point,
    score: u32,
    player: u32,
    victim: u32,
    goal: Point,
    aim: (i32, i32),
    subject: Option<(u8, u32)>,
}

#[derive(Clone, Debug)]
struct Open {
    index: usize,
    key: u32,
    at: Point,
    seen: u32,
    best: u32,
    value: u32,
    dealt: Vec<u32>,
    taken: Vec<u32>,
    aim: Vec<(i64, i64)>,
}

#[derive(Clone, Debug, Default)]
pub struct Highlights {
    pub list: Vec<Highlight>,
    pub hotspots: Vec<Hotspot>,
    open: Vec<Open>,
    fight: Vec<Spark>,
    build: Vec<Spark>,
    trail: VecDeque<Vec<(u32, Point)>>,
    zone: Option<usize>,
    landings: Vec<(u32, Point)>,
    plans: Vec<Intent>,
    shows: Vec<Show>,
}

// 时段定好了的看点，每秒记一个热点；unit 不为 0 时跟着这个单位走。
#[derive(Clone, Copy, Debug)]
struct Show {
    index: usize,
    unit: u32,
    reach: i32,
    score: u32,
}

#[derive(Clone, Debug)]
struct Intent {
    player: u32,
    label: String,
    at: Point,
    tick: u32,
}

struct Group {
    open: Option<usize>,
    center: Point,
    sparks: Vec<Spark>,
}

fn square(reach: i64) -> i64 {
    reach * reach
}

fn balance(sparks: &[Spark]) -> (Point, i32, u32) {
    let total: i64 = sparks.iter().map(|spark| i64::from(spark.score)).sum();
    let mean = |axis: fn(Point) -> i32| {
        (sparks.iter().map(|spark| i64::from(spark.score) * i64::from(axis(spark.at))).sum::<i64>() / total) as i32
    };
    let center = Point::new(mean(|at| at.x), mean(|at| at.y));
    let spread = sparks.iter().map(|spark| i64::from(spark.score) * center.d2(spark.at)).sum::<i64>() / total;
    (center, ((spread as f64).sqrt() * 1.5) as i32, total as u32)
}

// 这个编号此刻或本 tick 刚消失时的主人，建筑另给出类型。
fn target_of(world: &World, events: &[EventRow], id: u32) -> (u32, Option<(u8, u32)>) {
    if let Some(unit) = world.unit(id) {
        return (unit.owner, None);
    }
    if let Some(structure) = world.structure(id) {
        return (structure.owner, Some((structure.kind.index() as u8, structure.owner)));
    }
    let gone = events.iter().find(|event| event.what == what::VANISHED && event.id == id);
    gone.map_or((0, None), |event| {
        let owner = u32::from(event.owner);
        (owner, (event.class == STRUCTURE).then_some((event.kind, owner)))
    })
}

fn place_of(world: &World, at: Point) -> (Place, u32) {
    let core = world
        .structures
        .iter()
        .filter(|structure| structure.kind == StructureKind::Core)
        .min_by_key(|core| core.pos.d2(at))
        .filter(|core| core.pos.d2(at) <= square(CORE_AREA));
    if let Some(core) = core {
        return (Place::Core, core.owner);
    }
    if objective(world).is_some_and(|zone| zone.at.d2(at) <= square(ZONE_AREA)) {
        return (Place::Zone, 0);
    }
    let hub = world.hubs.iter().any(|hub| hub.d2(at) <= square(HUB_AREA));
    (if hub { Place::Hub } else { Place::Field }, 0)
}

impl Highlights {
    pub fn record(&mut self, tick: u32, world: &World, events: &[EventRow], shots: &[ShotRow]) {
        self.collect(tick, world, events, shots);
        if !(tick + 1).is_multiple_of(HOTSPOT_TICKS) && !world.is_over() {
            return;
        }
        let window = tick - tick % HOTSPOT_TICKS;
        self.open.retain(|open| open.seen + self.list[open.index].kind.idle() >= window);
        let fight = std::mem::take(&mut self.fight);
        self.gather(Kind::Fight, 0, &fight, window, world);
        let build = std::mem::take(&mut self.build);
        for player in &world.players {
            let own: Vec<Spark> = build.iter().filter(|spark| spark.player == player.id).copied().collect();
            self.gather(Kind::Build, player.id, &own, window, world);
        }
        self.march(window, world);
        self.watch_zone(window, world);
        self.watch_strikes(tick, window, world);
        self.play_shows(window, world);
    }

    // Why: 一次开火的分数平分到开火方和目标，看点的中心落在双方之间；打树木、空民居等中立物不计分。
    fn collect(&mut self, tick: u32, world: &World, events: &[EventRow], shots: &[ShotRow]) {
        for shot in shots {
            let (victim, subject) = target_of(world, events, shot.target);
            if victim == 0 && !subject.is_some_and(|(kind, _)| kind == StructureKind::Bridge.index() as u8) {
                continue;
            }
            let score = if shot.class == STRUCTURE { heat::STRUCTURE_SHOT } else { heat::UNIT_SHOT };
            let player = u32::from(shot.owner);
            let (from, to) = (Point::new(shot.from_x, shot.from_y), Point::new(shot.to_x, shot.to_y));
            let aim = (to.x - from.x, to.y - from.y);
            for at in [from, to] {
                self.fight.push(Spark { at, score, player, victim, goal: at, aim, subject });
            }
        }
        for event in events.iter().filter(|event| event.owner != 0 || is_bridge(event)) {
            let at = Point::new(event.x, event.y);
            let owner = u32::from(event.owner);
            let subject = (event.class == STRUCTURE).then_some((event.kind, owner));
            let lost =
                |score: u32| Spark { at, score: 2 * score, player: 0, victim: owner, goal: at, aim: (0, 0), subject };
            let made = |score: u32| Spark { at, score, player: owner, victim: 0, goal: at, aim: (0, 0), subject };
            match (event.what, event.class) {
                (what::VANISHED, UNIT) => self.fight.push(lost(heat::UNIT_DEATH)),
                (what::VANISHED, _) if event.kind == StructureKind::Core.index() as u8 => {
                    self.fight.push(lost(heat::CORE_LOST));
                }
                (what::VANISHED, _) if owner == 0 => self.fight.push(lost(heat::BRIDGE_LOST)),
                (what::COMPLETED, _) if owner == 0 => {}
                (what::CLAIMED, _) => self.build.push(made(heat::CLAIMED)),
                (what::PROMOTED, _) => self.promote(tick, event),
                (what::VANISHED, _) => {
                    let team = world.player(owner).team;
                    let dark = events
                        .iter()
                        .filter(|other| {
                            other.class == STRUCTURE
                                && other.what == what::POWER
                                && other.value == Power::Unpowered.index() as u32
                                && other.owner != 0
                                && world.player(u32::from(other.owner)).team == team
                        })
                        .count() as u32;
                    self.fight.push(lost(heat::STRUCTURE_LOST + heat::OUTAGE * dark));
                }
                (what::COMPLETED, STRUCTURE) => {
                    let cost = world.rules.structures[StructureKind::ALL[event.kind as usize]].cost.unwrap_or(0);
                    self.build.push(made(1 + cost / 25));
                }
                (what::APPEARED, UNIT) => self.build.push(made(1)),
                _ => {}
            }
        }
    }

    // Why: 每件事归到最近的同类看点，都离得远时另起一个；同一处的事因此一直是同一个看点，导播不会在它的几个中心之间来回跳。
    fn gather(&mut self, kind: Kind, key: u32, sparks: &[Spark], window: u32, world: &World) {
        let mut groups: Vec<Group> = self
            .open
            .iter()
            .enumerate()
            .filter(|(_, open)| open.key == key && self.list[open.index].kind == kind)
            .map(|(at, open)| Group { open: Some(at), center: open.at, sparks: Vec::new() })
            .collect();
        for spark in sparks {
            let near = groups
                .iter_mut()
                .map(|group| (group.center.d2(spark.at), group))
                .filter(|(distance, _)| *distance <= square(LINK))
                .min_by_key(|(distance, _)| *distance);
            if let Some((_, group)) = near {
                group.sparks.push(*spark);
                if group.open.is_none() {
                    group.center = balance(&group.sparks).0;
                }
            } else {
                groups.push(Group { open: None, center: spark.at, sparks: vec![*spark] });
            }
        }
        for group in groups.into_iter().filter(|group| !group.sparks.is_empty()) {
            self.add(kind, key, &group, window, world);
        }
        self.merge(kind, key);
    }

    fn add(&mut self, kind: Kind, key: u32, group: &Group, window: u32, world: &World) {
        let (center, reach, total) = balance(&group.sparks);
        let score = if kind == Kind::Fight { total.div_ceil(2) } else { total };
        if group.open.is_none() && score < kind.least() {
            return;
        }
        let at = group.open.unwrap_or_else(|| {
            self.list.push(Highlight::new(kind, window, center));
            self.open.push(Open {
                index: self.list.len() - 1,
                key,
                at: center,
                seen: window,
                best: 0,
                value: 0,
                dealt: vec![0; world.players.len() + 1],
                taken: vec![0; world.players.len() + 1],
                aim: vec![(0, 0); world.players.len() + 1],
            });
            self.open.len() - 1
        });
        let open = &mut self.open[at];
        let item = &mut self.list[open.index];
        (open.at, open.seen, item.to) = (center, window, window + HOTSPOT_TICKS);
        // Why: 行军的目标一路在变，每秒重记；其余的看点记最激烈的那一秒，建筑记最值钱的一座。
        if kind == Kind::March {
            (open.best, open.value) = (0, 0);
        }
        // Why: 一场仗从野外一路打到主基地时，中途可能有一秒更激烈；拆掉核心是它的结局，最高潮总归算在那一秒。
        let core = StructureKind::Core.index() as u8;
        let on_core = |spark: &&Spark| spark.subject.is_some_and(|(subject, _)| subject == core);
        let fell = group.sparks.iter().filter(on_core).any(|spark| spark.player == 0);
        if score > open.best || fell {
            open.best = if fell { u32::MAX } else { score };
            (item.peak, item.x, item.y) = (window, center.x, center.y);
            // Why: 核心被毁的那一秒它已经不在局面里，看这一秒打的是不是核心，决胜的一战才不会记成野外交火。
            let struck = group.sparks.iter().find(on_core).and_then(|spark| spark.subject);
            (item.place, item.host) = match struck {
                Some((_, owner)) => (Place::Core, owner),
                None => place_of(world, if kind == Kind::March { group.sparks[0].goal } else { center }),
            };
        }
        for spark in &group.sparks {
            open.dealt[spark.player as usize] += 1;
            open.taken[spark.victim as usize] += 1;
            let aim = &mut open.aim[spark.player as usize];
            *aim = (aim.0 + i64::from(spark.aim.0), aim.1 + i64::from(spark.aim.1));
            let Some((subject, owner)) = spark.subject else { continue };
            let value = world.rules.structures[StructureKind::ALL[subject as usize]].cost.unwrap_or(u32::MAX);
            if value > open.value {
                open.value = value;
                (item.subject, item.owner) = (subject, owner);
            }
        }
        let team = |player: usize| world.players[player - 1].team;
        let most = |counts: &[u32], foe: usize| {
            (1..counts.len())
                .filter(|player| counts[*player] > 0 && (foe == 0 || team(*player) != team(foe)))
                .max_by_key(|player| counts[*player])
                .unwrap_or(0)
        };
        if kind == Kind::Fight {
            if item.subject == NO_SUBJECT {
                item.owner = most(&open.taken, 0) as u32;
            }
            let foe = most(&open.dealt, item.owner as usize);
            item.player = if foe == 0 { most(&open.taken, item.owner as usize) } else { foe } as u32;
            let (x, y) = open.aim[foe];
            let length = (x as f64).hypot(y as f64).max(1.0);
            item.aim = [(x as f64 / length * 1000.0) as i32, (y as f64 / length * 1000.0) as i32];
        } else {
            item.player = group.sparks[0].player;
        }
        let highlight = open.index as u32;
        self.hotspots.push(Hotspot { tick: window, highlight, x: center.x, y: center.y, reach, score });
    }

    fn merge(&mut self, kind: Kind, key: u32) {
        let mut kept: Vec<Point> = Vec::new();
        let list = &self.list;
        self.open.retain(|open| {
            if open.key != key || list[open.index].kind != kind {
                return true;
            }
            let alone = kept.iter().all(|at| at.d2(open.at) > square(MERGE));
            if alone {
                kept.push(open.at);
            }
            alone
        });
    }

    // Why: 导弹要飞很久，发射和落地是两个看点：发射时拍发射井，落地前几秒切到落点。
    fn watch_strikes(&mut self, tick: u32, window: u32, world: &World) {
        let Some(rules) = world.rules.strike else {
            return;
        };
        self.landings.retain(|(landing, _)| landing + HOTSPOT_TICKS > window);
        for strike in &world.strikes {
            let landing = tick + strike.left_ms / world.rules.game.tick_ms;
            if self.landings.contains(&(landing, strike.at)) {
                continue;
            }
            self.landings.push((landing, strike.at));
            let silo = StructureKind::Silo.index() as u8;
            self.show(
                Highlight { player: strike.by, subject: silo, ..Highlight::new(Kind::Launch, window, strike.from) },
                LAUNCH_SECONDS,
                Show { index: 0, unit: 0, reach: 10 * CELL, score: heat::BLAST },
            );
            let fall = landing - landing % HOTSPOT_TICKS;
            let (place, host) = place_of(world, strike.at);
            let (subject, owner) = nearest(world, strike.at).unwrap_or((NO_SUBJECT, 0));
            self.show(
                Highlight {
                    peak: fall,
                    player: strike.by,
                    owner,
                    place,
                    host,
                    subject,
                    ..Highlight::new(Kind::Strike, fall - INCOMING_SECONDS * HOTSPOT_TICKS, strike.at)
                },
                INCOMING_SECONDS + AFTERMATH_SECONDS,
                Show { index: 0, unit: 0, reach: rules.radius as i32, score: heat::BLAST },
            );
        }
    }

    fn show(&mut self, mut item: Highlight, seconds: u32, show: Show) {
        item.to = item.from + seconds * HOTSPOT_TICKS;
        self.shows.push(Show { index: self.list.len(), ..show });
        self.list.push(item);
    }

    // Why: 王牌一直在动，每秒记一次它走到了哪里，导播跟着它拍；它阵亡了就停在最后的位置。
    fn play_shows(&mut self, window: u32, world: &World) {
        let (list, hotspots) = (&mut self.list, &mut self.hotspots);
        self.shows.retain(|show| {
            let item = &mut list[show.index];
            if let Some(unit) = world.unit(show.unit) {
                (item.x, item.y) = (unit.pos.x, unit.pos.y);
            }
            if (item.from..item.to).contains(&window) {
                let Show { index, reach, score, .. } = *show;
                hotspots.push(Hotspot { tick: window, highlight: index as u32, x: item.x, y: item.y, reach, score });
            }
            window < item.to
        });
    }

    // Why: 脚本用标记写下要做的事，导播提前切过去看它怎么做（《引擎实现说明》8.7）。
    pub fn intend(&mut self, tick: u32, world: &World, player: u32, marks: &[Mark]) {
        self.plans.retain(|plan| plan.tick + PLAN_REPEAT_TICKS > tick);
        let zone = objective(world).map(|zone| zone.at);
        for mark in marks {
            let Some(label) = mark.label.as_ref().filter(|label| !label.trim().is_empty()) else {
                continue;
            };
            let at = Point::new(mark.x, mark.y);
            // 据点自己就是一个看点，双方又都会标它。
            if zone.is_some_and(|zone| zone.d2(at) <= square(ZONE_AREA)) {
                continue;
            }
            let mut own = self.plans.iter().filter(|plan| plan.player == player);
            if own.any(|plan| {
                plan.tick + PLAN_REST_TICKS > tick || (plan.label == *label && plan.at.d2(at) <= square(PLAN_AREA))
            }) {
                continue;
            }
            self.plans.push(Intent { player, label: label.clone(), at, tick });
            let (place, host) = place_of(world, at);
            let (subject, owner) = nearest(world, at).unwrap_or((NO_SUBJECT, 0));
            let window = tick - tick % HOTSPOT_TICKS;
            self.show(
                Highlight {
                    player,
                    owner,
                    place,
                    host,
                    subject,
                    note: label.clone(),
                    ..Highlight::new(Kind::Plan, window, at)
                },
                PLAN_SECONDS,
                Show { index: 0, unit: 0, reach: 10 * CELL, score: heat::NOTED },
            );
        }
    }

    fn promote(&mut self, tick: u32, event: &EventRow) {
        if event.value < ACE_KILLS {
            return;
        }
        let window = tick - tick % HOTSPOT_TICKS;
        self.show(
            Highlight {
                player: u32::from(event.owner),
                subject: event.kind,
                note: event.value.to_string(),
                ..Highlight::new(Kind::Ace, window, Point::new(event.x, event.y))
            },
            ACE_SECONDS,
            Show { index: 0, unit: event.id, reach: 5 * CELL, score: heat::NOTED },
        );
    }

    // Why: 行军只看 3 秒里挪动了 5 格以上的作战单位，守在原地和来回调整的不算；按队伍和要去谁的地盘分开，进攻和回撤因此是两个看点。
    fn march(&mut self, window: u32, world: &World) {
        if let Some(before) = self.trail.front().filter(|_| self.trail.len() == MARCH_WINDOWS) {
            let mut columns: Vec<(u32, Vec<Spark>)> = Vec::new();
            for unit in world.units.iter().filter(|unit| is_armed(world, unit)) {
                let Ok(index) = before.binary_search_by_key(&unit.id, |(id, _)| *id) else { continue };
                if before[index].1.d2(unit.pos) < square(MARCH_DISTANCE) {
                    continue;
                }
                let goal = goal_of(world, unit);
                let subject = nearest(world, goal);
                let host = subject.map_or_else(|| place_of(world, goal).1, |(_, owner)| owner);
                let score = world.rules.units[unit.kind].cost.div_ceil(30);
                let spark = Spark { at: unit.pos, score, player: unit.owner, victim: 0, goal, aim: (0, 0), subject };
                let key = unit.team * 100 + host;
                match columns.iter_mut().find(|(other, _)| *other == key) {
                    Some((_, sparks)) => sparks.push(spark),
                    None => columns.push((key, vec![spark])),
                }
            }
            for (key, sparks) in columns {
                self.gather(Kind::March, key, &sparks, window, world);
            }
        }
        if self.trail.len() == MARCH_WINDOWS {
            self.trail.pop_front();
        }
        self.trail.push_back(world.units.iter().map(|unit| (unit.id, unit.pos)).collect());
    }

    // Why: 据点从预告到关闭是一个看点，peak 记开放的时刻，热点的分数记范围里的作战单位数。
    fn watch_zone(&mut self, window: u32, world: &World) {
        let Some(zone) = objective(world) else {
            self.zone = None;
            return;
        };
        let live = zone.starts_in_ms == 0;
        let index = self
            .zone
            .filter(|index| {
                let item = &self.list[*index];
                (item.x, item.y) == (zone.at.x, zone.at.y) && (live || item.peak == item.from)
            })
            .unwrap_or_else(|| {
                self.list.push(Highlight { place: Place::Zone, ..Highlight::new(Kind::Zone, window, zone.at) });
                self.list.len() - 1
            });
        self.zone = Some(index);
        let item = &mut self.list[index];
        if live && item.peak == item.from {
            item.peak = window;
        }
        item.to = window + HOTSPOT_TICKS;
        let radius = world.rules.strategy.map_or(0, |rules| rules.radius);
        let near = |unit: &&Unit| is_armed(world, unit) && unit.pos.d2(zone.at) <= square(i64::from(radius));
        let score = world.units.iter().filter(near).count() as u32;
        if score > 0 {
            let (x, y) = (zone.at.x, zone.at.y);
            self.hotspots.push(Hotspot { tick: window, highlight: index as u32, x, y, reach: radius as i32, score });
        }
    }
}

fn is_bridge(event: &EventRow) -> bool {
    event.class == STRUCTURE && event.kind == StructureKind::Bridge.index() as u8
}

fn is_armed(world: &World, unit: &Unit) -> bool {
    world.rules.units[unit.kind].weapon().is_some() && !unit.is_sheltered()
}

fn goal_of(world: &World, unit: &Unit) -> Point {
    let target = match unit.order {
        Some(Order::Attack { target } | Order::Capture { target } | Order::Follow { target }) => {
            position_of(world, target)
        }
        order => order.and_then(Order::destination),
    };
    target.unwrap_or(unit.pos)
}

fn nearest(world: &World, at: Point) -> Option<(u8, u32)> {
    world
        .structures
        .iter()
        .filter(|structure| structure.owner != 0)
        .min_by_key(|structure| structure.pos.d2(at))
        .filter(|structure| structure.pos.d2(at) <= square(TARGET_AREA))
        .map(|structure| (structure.kind.index() as u8, structure.owner))
}
