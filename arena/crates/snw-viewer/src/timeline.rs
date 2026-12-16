use std::collections::VecDeque;

use serde::Serialize;
use snw_core::World;
use snw_geometry::grid::CELL;
use snw_protocol::{Power, StructureKind};

use crate::frame::{STRUCTURE, UNIT, what};
use crate::layout::{EventRow, ShotRow};

pub const SAMPLE_TICKS: u32 = 20;
pub const BATTLE_WINDOW_TICKS: u32 = 100;
pub const BATTLE_DEATHS: usize = 8;
pub const OUTAGE_STRUCTURES: u32 = 3;
pub const HOTSPOT_TICKS: u32 = 20;
pub const HOTSPOT_BLOCK: i32 = 16 * CELL;

// Why: 镜头热点的计分（《引擎实现说明》8.7）：开火最常见、分数最低，核心被毁一次就决定镜头。
pub mod heat {
    pub const UNIT_SHOT: u32 = 1;
    pub const STRUCTURE_SHOT: u32 = 2;
    pub const UNIT_DEATH: u32 = 4;
    pub const STRUCTURE_LOST: u32 = 12;
    pub const CORE_LOST: u32 = 60;
    pub const OUTAGE: u32 = 3;
}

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

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Hotspot {
    pub tick: u32,
    pub x: i32,
    pub y: i32,
    pub score: u32,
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
struct Heat {
    per_row: usize,
    score: Vec<u32>,
    sum_x: Vec<i64>,
    sum_y: Vec<i64>,
    touched: bool,
}

impl Heat {
    fn new(extent: i32) -> Heat {
        let per_row = (extent.max(1) as usize).div_ceil(HOTSPOT_BLOCK as usize);
        let blocks = per_row * per_row;
        Heat { per_row, score: vec![0; blocks], sum_x: vec![0; blocks], sum_y: vec![0; blocks], touched: false }
    }

    fn add(&mut self, x: i32, y: i32, score: u32) {
        let last = self.per_row as i32 - 1;
        let i = x.div_euclid(HOTSPOT_BLOCK).clamp(0, last) as usize;
        let j = y.div_euclid(HOTSPOT_BLOCK).clamp(0, last) as usize;
        let block = j * self.per_row + i;
        self.score[block] += score;
        self.sum_x[block] += i64::from(score) * i64::from(x);
        self.sum_y[block] += i64::from(score) * i64::from(y);
        self.touched = true;
    }

    fn around(&self, i: usize, j: usize) -> impl Iterator<Item = usize> + '_ {
        let rows = j.saturating_sub(1)..=(j + 1).min(self.per_row - 1);
        rows.flat_map(move |row| {
            (i.saturating_sub(1)..=(i + 1).min(self.per_row - 1)).map(move |column| row * self.per_row + column)
        })
    }

    fn close(&mut self, tick: u32) -> Option<Hotspot> {
        if !self.touched {
            return None;
        }
        let mut best: Option<(u32, usize, usize)> = None;
        for j in 0..self.per_row {
            for i in 0..self.per_row {
                let sum: u32 = self.around(i, j).map(|block| self.score[block]).sum();
                if sum > 0 && best.is_none_or(|(top, ..)| sum > top) {
                    best = Some((sum, i, j));
                }
            }
        }
        let hotspot = best.map(|(score, i, j)| {
            let x: i64 = self.around(i, j).map(|block| self.sum_x[block]).sum();
            let y: i64 = self.around(i, j).map(|block| self.sum_y[block]).sum();
            Hotspot { tick, x: (x / i64::from(score)) as i32, y: (y / i64::from(score)) as i32, score }
        });
        self.score.iter_mut().for_each(|value| *value = 0);
        self.sum_x.iter_mut().for_each(|value| *value = 0);
        self.sum_y.iter_mut().for_each(|value| *value = 0);
        self.touched = false;
        hotspot
    }
}

#[derive(Clone, Debug, Default)]
pub struct Timeline {
    pub samples: Vec<Sample>,
    pub markers: Vec<Marker>,
    pub feed: Vec<FeedItem>,
    pub hotspots: Vec<Hotspot>,
    deaths: VecDeque<Death>,
    battle: Option<Battle>,
    brownout: Vec<bool>,
    fielded: Vec<u64>,
    leader: Option<u32>,
    heat: Heat,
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
            heat: Heat::new(world.grid.extent()),
            ..Timeline::default()
        }
    }

    pub fn record(&mut self, tick: u32, world: &World, events: &[EventRow], shots: &[ShotRow]) {
        self.watch_battles(tick, world, events);
        self.watch_structures(tick, world, events, shots);
        self.watch_players(tick, world, events);
        self.watch_heat(tick, world, events, shots);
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
            let quiet = [StructureKind::Relay.index() as u8, StructureKind::Extractor.index() as u8];
            if event.what == what::COMPLETED && !quiet.contains(&event.kind) {
                let mut item = FeedItem::new(tick, "built");
                item.player = u32::from(event.owner);
                item.team = team;
                item.subject = event.kind;
                item.at = Some([event.x, event.y]);
                self.feed.push(item);
            }
            if is_lost_structure(event) {
                let mut item = FeedItem::new(tick, "destroyed");
                item.player = u32::from(event.owner);
                item.team = team;
                item.subject = event.kind;
                if let Some((class, kind, owner)) = attacker(shots, event.id) {
                    item.by = u32::from(owner);
                    item.by_class = class;
                    item.by_kind = kind;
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

    fn watch_heat(&mut self, tick: u32, world: &World, events: &[EventRow], shots: &[ShotRow]) {
        for shot in shots {
            let score = if shot.class == STRUCTURE { heat::STRUCTURE_SHOT } else { heat::UNIT_SHOT };
            let (x, y) = ((shot.from_x / 2 + shot.to_x / 2), (shot.from_y / 2 + shot.to_y / 2));
            self.heat.add(x, y, score);
        }
        for event in events {
            let score = match (event.what, event.class) {
                (what::VANISHED, UNIT) => heat::UNIT_DEATH,
                (what::VANISHED, _) if event.kind == StructureKind::Core.index() as u8 => heat::CORE_LOST,
                (what::VANISHED, _) => heat::STRUCTURE_LOST,
                _ if is_outage(event) => heat::OUTAGE,
                _ => continue,
            };
            self.heat.add(event.x, event.y, score);
        }
        if (tick + 1).is_multiple_of(HOTSPOT_TICKS) || world.is_over() {
            let window = tick - tick % HOTSPOT_TICKS;
            self.hotspots.extend(self.heat.close(window));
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
