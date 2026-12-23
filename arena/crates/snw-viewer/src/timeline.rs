use std::collections::VecDeque;

use serde::Serialize;
use snw_core::World;
use snw_geometry::grid::{CELL, Point};
use snw_protocol::{Power, StructureKind};

use crate::frame::{STRUCTURE, UNIT, what};
use crate::highlights::Highlights;
use crate::layout::{EventRow, ShotRow};

pub const SAMPLE_TICKS: u32 = 20;
pub const BATTLE_WINDOW_TICKS: u32 = 100;
pub const BATTLE_DEATHS: usize = 8;
pub const OUTAGE_STRUCTURES: u32 = 3;

// Why: 这些建筑数量多、单座不要紧，建成和被导弹波及时都不逐座播报。
const MINOR: [StructureKind; 4] =
    [StructureKind::Relay, StructureKind::Extractor, StructureKind::Wall, StructureKind::Tree];
// Why: 引擎按占地边缘算爆炸波及到谁，这里只有中心，留出最大建筑的半边长。
const BLAST_MARGIN: i32 = 4 * CELL;

#[derive(Clone, Debug, Serialize)]
pub struct TeamSample {
    pub vp: u32,
    pub worth: u32,
    pub income: u32,
    pub army: u32,
    pub units: u32,
    pub structures: u32,
    pub powered: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct Sample {
    pub tick: u32,
    pub teams: Vec<TeamSample>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Marker {
    pub tick: u32,
    pub kind: &'static str,
    pub team: u32,
    pub count: u32,
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct FeedItem {
    pub tick: u32,
    pub kind: &'static str,
    pub player: u32,
    pub team: u32,
    pub subject: u8,
    pub by: u32,
    pub by_class: u8,
    pub by_kind: u8,
    pub other: u32,
    pub count: u32,
    pub losses: Vec<u32>,
    pub at: Option<[i32; 2]>,
}

impl FeedItem {
    fn new(tick: u32, kind: &'static str) -> FeedItem {
        FeedItem { tick, kind, ..FeedItem::default() }
    }
}

#[derive(Clone, Copy, Debug)]
struct Death {
    tick: u32,
    x: i32,
    y: i32,
    team: u32,
}

#[derive(Clone, Debug, Default)]
struct Battle {
    marker: usize,
    sum_x: i64,
    sum_y: i64,
    losses: Vec<u32>,
}

#[derive(Clone, Debug, Default)]
pub struct Timeline {
    pub samples: Vec<Sample>,
    pub markers: Vec<Marker>,
    pub feed: Vec<FeedItem>,
    pub highlights: Highlights,
    deaths: VecDeque<Death>,
    battle: Option<Battle>,
    brownout: Vec<bool>,
    fielded: Vec<u64>,
    leader: Option<u32>,
    armed: Vec<u32>,
}

fn team_of(world: &World, player: u8) -> u32 {
    if player == 0 {
        return 0;
    }
    world.player(u32::from(player)).team
}

fn core_of(world: &World, player: u32) -> Option<[i32; 2]> {
    world
        .structures
        .iter()
        .find(|structure| structure.owner == player && structure.kind == StructureKind::Core)
        .map(|structure| [structure.pos.x, structure.pos.y])
}

fn is_minor(kind: u8) -> bool {
    MINOR.iter().any(|minor| minor.index() as u8 == kind)
}

// 这个 tick 落地的导弹里，波及这一处的那一枚。
fn blast_at<'a>(world: &World, events: &'a [EventRow], x: i32, y: i32) -> Option<&'a EventRow> {
    let radius = world.rules.strike.map_or(0, |rules| rules.radius) as i32 + BLAST_MARGIN;
    let at = Point::new(x, y);
    events.iter().find(|event| {
        event.what == what::STRUCK && Point::new(event.x, event.y).d2(at) <= i64::from(radius) * i64::from(radius)
    })
}

fn is_outage(event: &EventRow) -> bool {
    event.class == STRUCTURE && event.what == what::POWER && event.value == Power::Unpowered.index() as u32
}

fn is_lost_structure(event: &EventRow) -> bool {
    event.class == STRUCTURE && event.what == what::VANISHED && event.value == 1
}

// Why: 攻击方取本 tick 向它开火次数最多的类型，并列时取编号最小的开火方所在的那一类，结果不依赖遍历顺序。
fn attacker(shots: &[ShotRow], target: u32) -> Option<(u8, u8, u8)> {
    let mut groups: Vec<((u8, u8, u8), u32, u32)> = Vec::new();
    for shot in shots.iter().filter(|shot| shot.target == target) {
        let key = (shot.class, shot.kind, shot.owner);
        match groups.iter_mut().find(|(other, ..)| *other == key) {
            Some(group) => {
                group.1 += 1;
                group.2 = group.2.min(shot.shooter);
            }
            None => groups.push((key, 1, shot.shooter)),
        }
    }
    groups.into_iter().max_by(|a, b| a.1.cmp(&b.1).then(b.2.cmp(&a.2))).map(|(key, ..)| key)
}

impl Timeline {
    pub fn new(world: &World) -> Timeline {
        let mut fielded = vec![0u64; world.players.len()];
        for unit in &world.units {
            fielded[unit.owner as usize - 1] |= 1 << unit.kind.index();
        }
        Timeline {
            brownout: world.players.iter().map(|player| player.brownout).collect(),
            fielded,
            ..Timeline::default()
        }
    }

    pub fn record(&mut self, tick: u32, world: &World, events: &[EventRow], shots: &[ShotRow]) {
        self.watch_battles(tick, world, events);
        self.watch_structures(tick, world, events, shots);
        self.watch_players(tick, world, events);
        self.watch_strikes(tick, world, events);
        self.highlights.record(tick, world, events, shots);
        if tick.is_multiple_of(SAMPLE_TICKS) {
            self.samples.push(sample(tick, world));
        }
    }

    pub fn finish(&mut self) {
        self.close_battle();
    }

    // Why: 大规模交战取 5 秒内至少 8 个单位阵亡，打完（窗口里不再有阵亡）才关闭，标记的位置是阵亡地点的平均值。
    fn watch_battles(&mut self, tick: u32, world: &World, events: &[EventRow]) {
        for death in events.iter().filter(|event| event.what == what::VANISHED && event.class == UNIT) {
            let death = Death { tick, x: death.x, y: death.y, team: team_of(world, death.owner) };
            self.deaths.push_back(death);
            if let Some(battle) = &mut self.battle {
                battle.sum_x += i64::from(death.x);
                battle.sum_y += i64::from(death.y);
                battle.losses[death.team as usize - 1] += 1;
                let marker = &mut self.markers[battle.marker];
                marker.count += 1;
                marker.x = (battle.sum_x / i64::from(marker.count)) as i32;
                marker.y = (battle.sum_y / i64::from(marker.count)) as i32;
            }
        }
        while self.deaths.front().is_some_and(|death| death.tick + BATTLE_WINDOW_TICKS <= tick) {
            self.deaths.pop_front();
        }
        if self.battle.is_some() && self.deaths.is_empty() {
            self.close_battle();
        }
        if self.battle.is_none() && self.deaths.len() >= BATTLE_DEATHS {
            let count = self.deaths.len() as u32;
            let sum_x: i64 = self.deaths.iter().map(|death| i64::from(death.x)).sum();
            let sum_y: i64 = self.deaths.iter().map(|death| i64::from(death.y)).sum();
            let mut losses = vec![0; world.teams.len()];
            for death in &self.deaths {
                losses[death.team as usize - 1] += 1;
            }
            let first = self.deaths.front().map_or(tick, |death| death.tick);
            self.markers.push(Marker {
                tick: first,
                kind: "battle",
                team: 0,
                count,
                x: (sum_x / i64::from(count)) as i32,
                y: (sum_y / i64::from(count)) as i32,
            });
            self.battle = Some(Battle { marker: self.markers.len() - 1, sum_x, sum_y, losses });
        }
    }

    fn close_battle(&mut self) {
        let Some(battle) = self.battle.take() else {
            return;
        };
        let marker = &self.markers[battle.marker];
        let mut item = FeedItem::new(marker.tick, "battle");
        item.count = marker.count;
        item.losses = battle.losses;
        item.at = Some([marker.x, marker.y]);
        self.feed.push(item);
    }

    fn watch_structures(&mut self, tick: u32, world: &World, events: &[EventRow], shots: &[ShotRow]) {
        let mut outages: Vec<(u32, u32, i64, i64)> = Vec::new();
        for event in events.iter().filter(|event| is_outage(event)) {
            let team = team_of(world, event.owner);
            match outages.iter_mut().find(|(owner, ..)| *owner == team) {
                Some(entry) => {
                    entry.1 += 1;
                    entry.2 += i64::from(event.x);
                    entry.3 += i64::from(event.y);
                }
                None => outages.push((team, 1, i64::from(event.x), i64::from(event.y))),
            }
        }
        let dark = |team: u32| outages.iter().find(|(owner, ..)| *owner == team).map_or(0, |entry| entry.1);
        for event in events.iter().filter(|event| event.class == STRUCTURE) {
            let team = team_of(world, event.owner);
            if event.what == what::VANISHED && event.kind == StructureKind::Core.index() as u8 {
                self.markers.push(Marker { tick, kind: "core", team, count: 1, x: event.x, y: event.y });
            }
            let bridge = event.kind == StructureKind::Bridge.index() as u8;
            if event.what == what::COMPLETED && (bridge || !is_minor(event.kind)) {
                let mut item = FeedItem::new(tick, "built");
                item.player = if bridge { event.value } else { u32::from(event.owner) };
                item.team = team_of(world, item.player as u8);
                item.subject = event.kind;
                item.at = Some([event.x, event.y]);
                self.feed.push(item);
            }
            if event.what == what::CLAIMED {
                let mut item = FeedItem::new(tick, "claimed");
                item.player = u32::from(event.owner);
                item.team = team;
                item.subject = event.kind;
                item.at = Some([event.x, event.y]);
                self.feed.push(item);
            }
            let blast = blast_at(world, events, event.x, event.y);
            if is_lost_structure(event) && !(is_minor(event.kind) && blast.is_some()) {
                let mut item = FeedItem::new(tick, "destroyed");
                item.player = u32::from(event.owner);
                item.team = team;
                item.subject = event.kind;
                if let Some((class, kind, owner)) = attacker(shots, event.id) {
                    item.by = u32::from(owner);
                    item.by_class = class;
                    item.by_kind = kind;
                } else if let Some(blast) = blast {
                    item.by = u32::from(blast.owner);
                    item.by_class = blast.class;
                    item.by_kind = blast.kind;
                }
                item.count = dark(team);
                item.at = Some([event.x, event.y]);
                self.feed.push(item);
            }
        }
        for (team, count, sum_x, sum_y) in outages.into_iter().filter(|(_, count, ..)| *count >= OUTAGE_STRUCTURES) {
            let (x, y) = ((sum_x / i64::from(count)) as i32, (sum_y / i64::from(count)) as i32);
            self.markers.push(Marker { tick, kind: "outage", team, count, x, y });
            let lost = events.iter().any(|event| is_lost_structure(event) && team_of(world, event.owner) == team);
            if !lost {
                let mut item = FeedItem::new(tick, "outage");
                item.team = team;
                item.count = count;
                item.at = Some([x, y]);
                self.feed.push(item);
            }
        }
    }

    fn watch_strikes(&mut self, tick: u32, world: &World, events: &[EventRow]) {
        let tick_ms = world.rules.game.tick_ms;
        if tick > 1 && world.is_storm_tick(tick) && !world.is_storm_tick(tick - 1) {
            self.feed.push(FeedItem::new(tick, "storm"));
        }
        let Some(rules) = world.rules.strike else {
            return;
        };
        for silo in world.structures.iter().filter(|structure| structure.kind == StructureKind::Silo) {
            let known = self.armed.contains(&silo.id);
            if silo.arm_ms < rules.charge_ms {
                self.armed.retain(|id| *id != silo.id);
            } else if !known {
                self.armed.push(silo.id);
                let mut item = FeedItem::new(tick, "armed");
                (item.player, item.team) = (silo.owner, silo.team);
                item.at = Some([silo.pos.x, silo.pos.y]);
                self.feed.push(item);
            }
        }
        for strike in world.strikes.iter().filter(|strike| strike.left_ms + tick_ms == rules.flight_ms) {
            let team = team_of(world, strike.by as u8);
            let landing = tick + strike.left_ms / tick_ms;
            self.markers.push(Marker { tick: landing, kind: "strike", team, count: 1, x: strike.at.x, y: strike.at.y });
            let mut item = FeedItem::new(tick, "launched");
            (item.player, item.team) = (strike.by, team);
            item.at = Some([strike.from.x, strike.from.y]);
            self.feed.push(item);
        }
        for downed in events.iter().filter(|event| event.what == what::INTERCEPTED) {
            // 没落地，时间轴上那个落地的标记撤掉。
            let there = |marker: &Marker| {
                marker.kind == "strike" && marker.tick > tick && (marker.x, marker.y) == (downed.x, downed.y)
            };
            if let Some(index) = self.markers.iter().position(there) {
                self.markers.remove(index);
            }
            let mut item = FeedItem::new(tick, "intercepted");
            item.player = downed.value;
            item.team = team_of(world, downed.value as u8);
            item.other = u32::from(downed.owner);
            item.at = Some([downed.x, downed.y]);
            self.feed.push(item);
        }
        for blast in events.iter().filter(|event| event.what == what::STRUCK) {
            let mut item = FeedItem::new(tick, "struck");
            item.player = u32::from(blast.owner);
            item.team = team_of(world, blast.owner);
            item.at = Some([blast.x, blast.y]);
            item.losses = vec![0; world.teams.len()];
            for gone in events.iter().filter(|event| event.what == what::VANISHED && event.owner != 0) {
                if blast_at(world, std::slice::from_ref(blast), gone.x, gone.y).is_some() {
                    item.count += 1;
                    item.losses[team_of(world, gone.owner) as usize - 1] += 1;
                }
            }
            self.feed.push(item);
        }
    }

    fn watch_players(&mut self, tick: u32, world: &World, events: &[EventRow]) {
        for team in world.teams.iter().filter(|team| team.eliminated_tick == Some(tick)) {
            self.markers.push(Marker { tick, kind: "eliminated", team: team.id, count: 0, x: 0, y: 0 });
            let mut item = FeedItem::new(tick, "eliminated");
            item.team = team.id;
            self.feed.push(item);
        }
        for (player, was) in world.players.iter().zip(self.brownout.iter_mut()) {
            if player.brownout && !*was {
                let mut item = FeedItem::new(tick, "brownout");
                item.player = player.id;
                item.team = player.team;
                item.at = core_of(world, player.id);
                self.feed.push(item);
            }
            *was = player.brownout;
        }
        for event in events.iter().filter(|event| event.what == what::PROMOTED) {
            let mut item = FeedItem::new(tick, "promoted");
            item.player = u32::from(event.owner);
            item.team = team_of(world, event.owner);
            item.subject = event.kind;
            item.count = event.value;
            item.at = Some([event.x, event.y]);
            self.feed.push(item);
        }
        for event in events.iter().filter(|event| event.what == what::APPEARED && event.class == UNIT) {
            let bit = 1u64 << event.kind;
            let fielded = &mut self.fielded[event.owner as usize - 1];
            if *fielded & bit == 0 {
                *fielded |= bit;
                let mut item = FeedItem::new(tick, "first_unit");
                item.player = u32::from(event.owner);
                item.team = team_of(world, event.owner);
                item.subject = event.kind;
                item.at = Some([event.x, event.y]);
                self.feed.push(item);
            }
        }
        let standing = || world.teams.iter().filter(|team| team.eliminated_tick.is_none());
        let top = standing().map(|team| team.vp).max().unwrap_or(0);
        let mut leaders = standing().filter(|team| team.vp == top);
        if let (Some(leader), None) = (leaders.next(), leaders.next()) {
            if let Some(previous) = self.leader.filter(|previous| *previous != leader.id) {
                let mut item = FeedItem::new(tick, "lead");
                item.team = leader.id;
                item.other = previous;
                self.feed.push(item);
            }
            self.leader = Some(leader.id);
        }
    }
}

fn sample(tick: u32, world: &World) -> Sample {
    let teams = world
        .teams
        .iter()
        .map(|team| {
            let ours = |owner: u32| owner != 0 && world.player(owner).team == team.id;
            TeamSample {
                vp: team.vp,
                worth: world.net_worth(team.id),
                income: world.players.iter().filter(|player| player.team == team.id).map(|player| player.income).sum(),
                army: world
                    .units
                    .iter()
                    .filter(|unit| ours(unit.owner) && world.rules.units[unit.kind].weapon().is_some())
                    .map(|unit| world.rules.units[unit.kind].cost)
                    .sum(),
                units: world.units.iter().filter(|unit| ours(unit.owner)).count() as u32,
                structures: world.structures.iter().filter(|structure| ours(structure.owner) && structure.built).count()
                    as u32,
                powered: world
                    .structures
                    .iter()
                    .filter(|structure| ours(structure.owner) && World::is_powered(structure))
                    .count() as u32,
            }
        })
        .collect();
    Sample { tick, teams }
}
