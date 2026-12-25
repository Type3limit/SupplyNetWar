use std::collections::BTreeMap;

use snw_geometry::body::Body;
use snw_geometry::deck::strip;
use snw_geometry::grid::{BitGrid, CELL, Grid, Point};
use snw_geometry::passability::{CellRect, Mover, Passability, Tread};
use snw_geometry::route::Router;
use snw_geometry::sight::{Run, Sightlines};
use snw_geometry::spatial::{Entry, SpatialHash};
use snw_protocol::rng::Rng;
use snw_protocol::{
    ChannelOp, Doctrine, EndReason, Event, InboxMsg, Mobility, Op, OrderView, Power, RankEntry, Rejection, Rules, Say,
    Stance, StormSpan, StructureKind, StructureView, Terrain, UnitKind, UnitSpec,
};

pub const MAX_ENTITY_ID: u32 = 2_147_483_647;
pub const BUCKET: i32 = 8 * CELL;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Training {
    pub paid: u32,
    pub kind: UnitKind,
    pub unit_id: u32,
    pub done_ms: u32,
    pub waiting: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Structure {
    pub upgrade: Option<snw_protocol::Upgrade>,
    pub emergency_seconds: u32,
    pub id: u32,
    pub kind: StructureKind,
    pub owner: u32,
    pub team: u32,
    pub pos: Point,
    pub half: i32,
    pub hp: u32,
    pub built: bool,
    pub progress_ms: u32,
    pub damage_taken: u32,
    // 核心在这个时段里已经掉了多少耐久（规则 7.11）。
    pub lost: u32,
    pub power: Power,
    pub joined_grid: bool,
    pub reboot_ms: u32,
    pub attack_cd: u32,
    pub charge: u32,
    pub stock: u32,
    pub training: Option<Training>,
    pub component: Option<u32>,
    pub assigned: Option<u32>,
    pub engaged: Option<u32>,
    pub fired_at: Option<u32>,
    pub high: bool,
    pub expose_ms: u32,
    pub overdrive_ms: u32,
    pub overheat_ms: u32,
    pub arm_ms: u32,
    // 中立设施归哪个选手；哪支队伍正在占，占了多久。
    pub holder: u32,
    pub claimant: u32,
    pub claim_ms: u32,
    pub seen_by: u64,
}

impl Structure {
    pub fn body(&self) -> Body {
        Body::square(self.pos, self.half)
    }

    pub fn footprint(&self) -> CellRect {
        footprint(self.pos, self.half)
    }
}

// Why: 规则 2.4：没写走法的旧规则里所有单位都能涉水。
pub(crate) fn mover(spec: &UnitSpec) -> Mover {
    let tread = match spec.mobility {
        None | Some(Mobility::Foot) => Tread::Wade,
        Some(Mobility::Vehicle) => Tread::Dry,
        Some(Mobility::Air) => Tread::Fly,
    };
    Mover { radius: spec.radius, tread }
}

pub fn footprint(center: Point, half: i32) -> CellRect {
    CellRect {
        i0: (center.x - half).div_euclid(CELL),
        j0: (center.y - half).div_euclid(CELL),
        i1: (center.x + half).div_euclid(CELL) - 1,
        j1: (center.y + half).div_euclid(CELL) - 1,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Order {
    Move { to: Point },
    AttackMove { to: Point },
    Patrol { to: Point, from: Option<Point> },
    Attack { target: u32 },
    Follow { target: u32 },
    Hold,
    Capture { target: u32 },
    Garrison { target: u32 },
    Clear { target: u32 },
    Sheltered { target: u32 },
}

impl Order {
    pub fn view(self) -> OrderView {
        match self {
            Order::Move { to } => OrderView::Move { x: to.x, y: to.y },
            Order::AttackMove { to } => OrderView::AttackMove { x: to.x, y: to.y },
            Order::Patrol { to, from } => OrderView::Patrol {
                x: to.x,
                y: to.y,
                from_x: from.map(|point| point.x),
                from_y: from.map(|point| point.y),
            },
            Order::Attack { target } => OrderView::Attack { target },
            Order::Follow { target } => OrderView::Follow { target },
            Order::Hold => OrderView::Hold,
            Order::Capture { target } => OrderView::Capture { target },
            Order::Garrison { target } => OrderView::Garrison { target },
            Order::Clear { target } => OrderView::Clear { target },
            Order::Sheltered { target } => OrderView::Sheltered { target },
        }
    }

    pub fn destination(self) -> Option<Point> {
        match self {
            Order::Move { to } | Order::AttackMove { to } | Order::Patrol { to, .. } => Some(to),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Nav {
    pub pending: bool,
    pub since: Option<u32>,
    pub target: Point,
    // 走上路线之前先依次经过的点，挤出夹缝时才有。
    pub lead: Vec<Point>,
    pub cells: Vec<u32>,
    pub cursor: usize,
    pub from: usize,
    pub waypoint: Point,
    pub final_leg: bool,
}

impl Nav {
    pub fn clear(&mut self) {
        self.pending = false;
        self.since = None;
        self.lead.clear();
        self.cells.clear();
        self.cursor = 0;
        self.from = 0;
        self.final_leg = false;
    }

    // Why: 还在排队的单位换了追击点仍按最初排队的 tick 排序，不会因为目标移动而一直排在后面。
    pub fn request(&mut self, target: Point) {
        let since = if self.pending { self.since } else { None };
        self.clear();
        self.pending = true;
        self.since = since;
        self.target = target;
    }

    pub fn has_route(&self) -> bool {
        !self.cells.is_empty()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Channel {
    pub op: ChannelOp,
    pub target: u32,
    pub owner: u32,
    pub done_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Unit {
    pub concealed: bool,
    pub(crate) occupying: Option<usize>,
    pub(crate) held_ms: u32,
    pub id: u32,
    pub kind: UnitKind,
    pub owner: u32,
    pub team: u32,
    pub pos: Point,
    pub radius: i32,
    pub class: usize,
    pub step: (i32, i32),
    pub hp: u32,
    pub rations: u32,
    pub cargo: u32,
    pub attack_cd: u32,
    pub stance: Stance,
    pub order: Option<Order>,
    pub queue: Vec<Order>,
    pub nav: Nav,
    pub engaged: Option<u32>,
    pub abandoned: Vec<u32>,
    pub rest: Point,
    pub stall_ms: u32,
    pub fired_at: Option<u32>,
    pub expose_ms: u32,
    pub channel: Option<Channel>,
    pub presses: Vec<crate::mechanisms::flank::Press>,
    pub flanked: bool,
    pub suppressed_ms: u32,
    pub seen_by: u64,
}

impl Unit {
    pub fn body(&self) -> Body {
        Body::circle(self.pos, self.radius)
    }

    pub fn is_sheltered(&self) -> bool {
        matches!(self.order, Some(Order::Sheltered { .. }))
    }

    pub fn is_anchor(&self) -> bool {
        matches!(self.order, Some(Order::Hold | Order::Sheltered { .. })) || self.channel.is_some()
    }

    pub fn begin_order(&mut self) {
        self.nav.clear();
        self.engaged = None;
        self.abandoned.clear();
        self.rest = self.pos;
        self.stall_ms = 0;
        if let Some(Order::Patrol { to, from: None }) = self.order {
            self.order = Some(Order::Patrol { to, from: Some(self.pos) });
        }
        if let Some(to) = self.order.and_then(Order::destination) {
            self.nav.request(to);
        }
    }

    pub fn finish_order(&mut self) {
        self.order = (!self.queue.is_empty()).then(|| self.queue.remove(0));
        self.begin_order();
    }

    pub fn order_count(&self) -> u32 {
        u32::from(self.order.is_some()) + self.queue.len() as u32
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Player {
    pub id: u32,
    pub team: u32,
    pub entrant: usize,
    pub energy: u32,
    pub income: u32,
    pub brownout: bool,
    pub core_alive: bool,
    pub eliminated: bool,
    pub doctrine: Option<Doctrine>,
    pub route_credit: i32,
    pub(crate) pulse: Option<crate::mechanisms::strategy::Pulse>,
    pub(crate) repair_ready_ms: u32,
    pub(crate) rejected: Vec<Rejection>,
    pub(crate) events: Vec<Event>,
    pub(crate) damage: BTreeMap<u32, (u32, u32, snw_protocol::DamageHit)>,
    pub(crate) inbox: Vec<InboxMsg>,
    pub(crate) terrain_sent: BitGrid,
}

impl Player {
    pub fn events_since(&self, tick: u32) -> impl Iterator<Item = &Event> {
        self.events.iter().rev().take_while(move |event| event.tick() >= tick)
    }

    pub fn rejections(&self) -> &[Rejection] {
        &self.rejected
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Team {
    pub id: u32,
    pub members: Vec<u32>,
    pub vp: u32,
    pub(crate) vp_fraction: u32,
    pub eliminated_tick: Option<u32>,
    pub worth_at_elimination: u32,
    pub(crate) visible: BitGrid,
    pub(crate) explored: BitGrid,
    pub(crate) explored_tick: Vec<u32>,
    pub(crate) memory: BTreeMap<u32, StructureView>,
}

pub const fn team_bit(team: u32) -> u64 {
    if team == 0 { 0 } else { 1 << (team - 1) }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ore {
    pub center: Point,
    pub half: i32,
    pub reserve: u32,
    pub high: bool,
    pub seen_by: u64,
}

impl Ore {
    pub fn body(&self) -> Body {
        Body::square(self.center, self.half)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    pub reason: EndReason,
    pub tick: u32,
    pub winner_team: Option<u32>,
    pub ranking: Vec<RankEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MapInfo {
    pub label: String,
    // 告诉脚本的那一段标签：open 或 choke。
    pub kind: Option<String>,
    pub retries: u32,
    pub generator_version: &'static str,
    pub ramp_cells: Vec<usize>,
    pub ford_cells: Vec<usize>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Component {
    pub has_core: bool,
    pub has_charge: bool,
    pub paid: bool,
    pub charging: bool,
    pub size: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Notice {
    Owner { player: u32, event: Event },
    All(Event),
    Witnessed { owner: u32, seen_by: u64, event: Event },
    Damaged { player: u32, id: u32, amount: u32, hit: snw_protocol::DamageHit },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Directive {
    Build { kind: StructureKind, center: Point },
    Scrap { id: u32 },
    Train { at: u32, kind: UnitKind, cost: u32 },
    Upgrade { at: u32, branch: snw_protocol::Upgrade, cost: u32 },
    Command { units: Vec<u32>, structures: Vec<u32>, order: Option<Order>, queued: bool },
    Stance { units: Vec<u32>, mode: Stance },
    Give { to: u32, amount: u32 },
    Overdrive { id: u32 },
    Radar { at: Point, decoy: bool, cost: u32 },
    Repair { at: u32, target: u32, cost: u32 },
    Launch { at: u32, to: Point, cost: u32 },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Accepted {
    pub player: u32,
    pub index: usize,
    pub op: Op,
    pub directive: Directive,
    pub new_id: u32,
    pub voided: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct IdPool {
    rng: Rng,
    issued: Vec<u32>,
}

impl IdPool {
    pub fn new(rng: Rng) -> IdPool {
        IdPool { rng, issued: Vec::new() }
    }

    pub fn reserve(&mut self, id: u32) -> bool {
        match self.issued.binary_search(&id) {
            Ok(_) => false,
            Err(position) => {
                self.issued.insert(position, id);
                true
            }
        }
    }

    pub fn bytes(&self) -> usize {
        4 * self.issued.len()
    }

    pub fn draw(&mut self) -> u32 {
        loop {
            let candidate = self.rng.range(1, MAX_ENTITY_ID);
            if let Err(position) = self.issued.binary_search(&candidate) {
                self.issued.insert(position, candidate);
                return candidate;
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Index {
    pub units: SpatialHash,
    pub structures: SpatialHash,
    pub structures_dirty: bool,
    pub entries: Vec<Entry>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Scratch {
    pub accepted: Vec<Accepted>,
    pub notices: Vec<Notice>,
    pub says: Vec<(u32, Say)>,
    pub found: Vec<u32>,
    pub union_parent: Vec<usize>,
    pub in_supply: Vec<bool>,
    pub received: Vec<u32>,
}

#[derive(Clone, Debug)]
pub struct World {
    pub rules: Rules,
    pub seed: u64,
    pub map: MapInfo,
    pub grid: Grid,
    pub terrain: Vec<Terrain>,
    pub high: BitGrid,
    pub ores: Vec<Ore>,
    pub hubs: Vec<Point>,
    pub hub_worth: Vec<u32>,
    pub(crate) final_hub: Option<Point>,
    pub(crate) wrecks: Vec<crate::mechanisms::tactics::Wreck>,
    pub strikes: Vec<crate::mechanisms::strike::Strike>,
    pub vp_goal: u32,
    pub max_time_ms: u32,
    pub storms: Vec<StormSpan>,
    pub tick: u32,
    pub players: Vec<Player>,
    pub teams: Vec<Team>,
    pub structures: Vec<Structure>,
    pub units: Vec<Unit>,
    pub outcome: Option<Outcome>,
    pub(crate) pass: Passability,
    pub(crate) lines: Option<Sightlines>,
    pub(crate) views: BTreeMap<(u32, u32), Vec<Run>>,
    pub(crate) router: Router,
    pub(crate) ids: IdPool,
    pub(crate) components: Vec<Component>,
    pub(crate) grid_dirty: bool,
    pub(crate) index: Index,
    pub(crate) scratch: Scratch,
    pub(crate) largest_radius: i32,
    pub(crate) largest_half: i32,
    pub(crate) largest_vision: i32,
}

impl World {
    pub fn player(&self, id: u32) -> &Player {
        &self.players[id as usize - 1]
    }

    pub(crate) fn player_mut(&mut self, id: u32) -> &mut Player {
        &mut self.players[id as usize - 1]
    }

    pub fn team(&self, id: u32) -> &Team {
        &self.teams[id as usize - 1]
    }

    pub(crate) fn team_mut(&mut self, id: u32) -> &mut Team {
        &mut self.teams[id as usize - 1]
    }

    pub fn player_of_entrant(&self, entrant: usize) -> u32 {
        self.players.iter().find(|player| player.entrant == entrant).map_or(0, |player| player.id)
    }

    pub fn passability(&self) -> &Passability {
        &self.pass
    }

    pub fn structure_index(&self, id: u32) -> Option<usize> {
        self.structures.binary_search_by_key(&id, |structure| structure.id).ok()
    }

    pub fn unit_index(&self, id: u32) -> Option<usize> {
        self.units.binary_search_by_key(&id, |unit| unit.id).ok()
    }

    pub fn structure(&self, id: u32) -> Option<&Structure> {
        self.structure_index(id).map(|index| &self.structures[index])
    }

    pub fn unit(&self, id: u32) -> Option<&Unit> {
        self.unit_index(id).map(|index| &self.units[index])
    }

    pub fn time_ms(&self) -> u32 {
        (self.tick - 1) * self.rules.game.tick_ms
    }

    pub fn is_decision_tick(&self, tick: u32) -> bool {
        (tick - 1).is_multiple_of(self.rules.game.decision_ticks)
    }

    pub fn is_second_tick(&self) -> bool {
        self.tick.is_multiple_of(self.rules.ticks_per_second())
    }

    pub fn is_upkeep_tick(&self) -> bool {
        (self.tick * self.rules.game.tick_ms).is_multiple_of(self.rules.game.upkeep_period_ms)
    }

    pub fn next_upkeep_ms(&self) -> u32 {
        let period = self.rules.game.upkeep_period_ms;
        (self.time_ms() / period + 1) * period
    }

    pub fn last_tick(&self) -> u32 {
        self.max_time_ms / self.rules.game.tick_ms
    }

    // Why: 规则 5.8：枢纽按位置分值，到后期全部加成；普通枢纽是 100。
    pub fn hub_pct(&self, hub: Point) -> u32 {
        let base = self.hubs.iter().position(|at| *at == hub).map_or(100, |index| self.hub_worth[index]);
        match self.rules.economy.hub_worth {
            Some(worth) if self.time_ms() >= worth.late_ms => base * worth.late_pct / 100,
            _ => base,
        }
    }

    // Why: 规则 5.5：桥面是占地里横跨河谷的那一条，由地形决定，桥塌了也算得出来。
    pub fn deck(&self, footprint: CellRect) -> Option<CellRect> {
        let bridges = self.rules.map.bridges?;
        let at = |i: i32, j: i32| self.grid.contains(i, j).then(|| self.grid.index(i, j));
        let land = |i, j| at(i, j).is_some_and(|cell| self.terrain[cell] == Terrain::Plain && !self.high.get(cell));
        let water = |i, j| at(i, j).is_some_and(|cell| self.terrain[cell] == Terrain::River);
        strip(footprint, bridges.deck_width as i32, land, water)
    }

    // 建筑占住自己的格子；桥不挡路，建成的桥让桥面通行。
    pub(crate) fn mark_ground(&mut self, structure: &Structure, present: bool) {
        if structure.kind != StructureKind::Bridge {
            self.pass.set_footprint(structure.footprint(), present);
        } else if let Some(deck) = self.deck(structure.footprint()).filter(|_| structure.built) {
            self.pass.set_deck(deck, present);
        }
    }

    pub(crate) fn insert_structure(&mut self, structure: Structure) {
        self.mark_ground(&structure, true);
        let position = self.structures.partition_point(|existing| existing.id < structure.id);
        self.structures.insert(position, structure);
        self.index.structures_dirty = true;
    }

    pub(crate) fn remove_structure(&mut self, index: usize) -> Structure {
        let structure = self.structures.remove(index);
        self.mark_ground(&structure, false);
        if structure.built {
            self.grid_dirty = true;
        }
        self.index.structures_dirty = true;
        structure
    }

    pub(crate) fn insert_unit(&mut self, unit: Unit) {
        let position = self.units.partition_point(|existing| existing.id < unit.id);
        self.units.insert(position, unit);
    }

    pub(crate) fn new_structure(&self, id: u32, kind: StructureKind, owner: u32, pos: Point) -> Structure {
        let team = if owner == 0 { 0 } else { self.player(owner).team };
        Structure {
            upgrade: None,
            emergency_seconds: 0,
            id,
            kind,
            owner,
            team,
            pos,
            half: self.rules.structures[kind].half_extent(),
            hp: self.structure_max_hp(kind, owner),
            built: true,
            progress_ms: 0,
            damage_taken: 0,
            lost: 0,
            power: Power::Unpowered,
            joined_grid: false,
            reboot_ms: 0,
            attack_cd: 0,
            charge: 0,
            stock: 0,
            training: None,
            component: None,
            assigned: None,
            engaged: None,
            fired_at: None,
            high: self.footprint_height(footprint(pos, self.rules.structures[kind].half_extent())) == Some(true),
            expose_ms: 0,
            overdrive_ms: 0,
            overheat_ms: 0,
            arm_ms: 0,
            holder: 0,
            claimant: 0,
            claim_ms: 0,
            seen_by: team_bit(team),
        }
    }

    pub(crate) fn new_unit(&self, id: u32, kind: UnitKind, owner: u32, pos: Point) -> Unit {
        let team = self.player(owner).team;
        let spec = &self.rules.units[kind];
        Unit {
            occupying: None,
            held_ms: 0,
            concealed: false,
            id,
            kind,
            owner,
            team,
            pos,
            radius: spec.radius as i32,
            class: self.pass.class_of(mover(spec)),
            step: (0, 0),
            hp: spec.hp,
            rations: self.max_rations(kind, owner).unwrap_or(0),
            cargo: 0,
            attack_cd: 0,
            stance: Stance::Auto,
            order: None,
            queue: Vec::new(),
            nav: Nav::default(),
            engaged: None,
            abandoned: Vec::new(),
            rest: pos,
            stall_ms: 0,
            fired_at: None,
            expose_ms: 0,
            channel: None,
            presses: Vec::new(),
            flanked: false,
            suppressed_ms: 0,
            seen_by: team_bit(team),
        }
    }

    pub fn is_high_cell(&self, i: i32, j: i32) -> bool {
        self.grid.contains(i, j) && self.high.get(self.grid.index(i, j))
    }

    pub fn high_at(&self, pos: Point) -> bool {
        let (i, j) = pos.cell();
        self.is_high_cell(i, j)
    }

    pub fn flies(&self, kind: UnitKind) -> bool {
        self.rules.units[kind].mobility == Some(Mobility::Air)
    }

    // 站在高地上；空中单位不算，它打别人没有高地加成。
    pub fn is_unit_high(&self, unit: &Unit) -> bool {
        !self.flies(unit.kind) && self.high_at(unit.pos)
    }

    // Why: 规则 7.2、14.1：在高地上或在空中的单位看得见高地，从高处打它也没有射程加成。
    pub fn is_unit_raised(&self, unit: &Unit) -> bool {
        self.flies(unit.kind) || self.high_at(unit.pos)
    }

    // Why: 规则 14.1：岩壁挡住地面单位之间的视线和直射；离高地不超过 map.cliff_width 格的岩壁是断崖，不挡。
    pub fn has_line(&self, from: Point, to: Point) -> bool {
        self.lines.as_ref().is_none_or(|lines| lines.clear(from.cell(), to.cell()))
    }

    pub fn footprint_height(&self, rect: CellRect) -> Option<bool> {
        let first = self.is_high_cell(rect.i0, rect.j0);
        rect.cells().all(|(i, j)| self.is_high_cell(i, j) == first).then_some(first)
    }

    pub fn is_wall_cell(&self, i: i32, j: i32) -> bool {
        self.grid.contains(i, j) && self.terrain[self.grid.index(i, j)] == Terrain::Wall
    }

    // Why: 规则 7.2：只有高处打低处才加射程，最小射程不变。
    pub fn range_bonus(&self, attacker_high: bool, target_high: bool) -> u32 {
        if attacker_high && !target_high { self.rules.combat.high_ground_range_bonus } else { 0 }
    }

    pub fn structure_max_hp(&self, kind: StructureKind, owner: u32) -> u32 {
        if kind.is_landmark() {
            return self.rules.structures[kind].hp;
        }
        let base = self.rules.structures[kind].hp;
        match self.player(owner).doctrine {
            Some(Doctrine::Fortress) => base * self.rules.doctrine.fortress.structure_hp_pct / 100,
            _ => base,
        }
    }

    pub fn max_rations(&self, kind: UnitKind, owner: u32) -> Option<u32> {
        let base = self.rules.units[kind].rations?;
        match self.player(owner).doctrine {
            Some(Doctrine::Mobile) => Some(base * self.rules.doctrine.mobile.rations_pct / 100),
            _ => Some(base),
        }
    }

    pub fn is_starved(&self, unit: &Unit) -> bool {
        self.rules.units[unit.kind].rations.is_some() && unit.rations == 0
    }

    pub fn step_length(&self, unit: &Unit) -> i32 {
        let base = self.rules.units[unit.kind].speed * self.rules.game.tick_ms / 1000;
        let fed = if self.is_starved(unit) { base * self.rules.supply.starved_speed_pct / 100 } else { base };
        let free = self.suppressed(unit, fed);
        let (i, j) = unit.pos.cell();
        let wading = !self.flies(unit.kind) && self.pass.is_river(i, j);
        let step = if wading { free * self.rules.movement.river_speed_pct / 100 } else { free };
        step as i32
    }

    // Why: 规则 7.8：被压制时移动和装填都慢下来，同一个百分比。
    pub(crate) fn suppressed(&self, unit: &Unit, value: u32) -> u32 {
        match self.rules.combat.suppress {
            Some(suppress) if unit.suppressed_ms > 0 => value * suppress.pct / 100,
            _ => value,
        }
    }

    pub fn is_powered(structure: &Structure) -> bool {
        structure.built && structure.power != Power::Unpowered
    }

    // Why: 规则 11.3：过热的建筑仍然导通，但不工作。
    pub fn is_working(structure: &Structure) -> bool {
        Self::is_powered(structure) && structure.reboot_ms == 0 && structure.overheat_ms == 0
    }

    // Why: 规则 10.2：磁暴时间表按游戏时间给出，开始时间落在某次磁暴的 [开始, 结束) 里的 tick 是磁暴 tick。
    pub fn is_storm_tick(&self, tick: u32) -> bool {
        let time = (tick - 1) * self.rules.game.tick_ms;
        self.storms.iter().any(|span| span.start_ms <= time && time < span.end_ms)
    }

    // Why: 规则 10.3：磁暴时视野减去 storm.vision_penalty，但不低于 storm.vision_min，本来就更小的不变。
    pub(crate) fn storm_vision(&self, vision: u32, storm: bool) -> u32 {
        if !storm || vision <= self.rules.storm.vision_min {
            return vision;
        }
        vision.saturating_sub(self.rules.storm.vision_penalty).max(self.rules.storm.vision_min)
    }

    pub fn reboot_ms(&self, owner: u32) -> u32 {
        match self.player(owner).doctrine {
            Some(Doctrine::Fortress) => self.rules.doctrine.fortress.reboot_ms,
            _ => self.rules.network.reboot_ms,
        }
    }

    pub fn vision_of_unit(&self, unit: &Unit, storm: bool) -> u32 {
        let vision =
            if self.is_starved(unit) { self.rules.vision.starved_unit } else { self.rules.units[unit.kind].vision };
        self.storm_vision(vision, storm)
    }

    pub fn vision_of_structure(&self, structure: &Structure, storm: bool) -> u32 {
        if structure.kind == StructureKind::House && structure.owner != 0 {
            return self.storm_vision(self.rules.units[UnitKind::Infantry].vision, storm);
        }
        if structure.built
            && structure.kind == StructureKind::Watchtower
            && let Some(t) = self.rules.tactics
        {
            return self.storm_vision(t.watch_radius, storm);
        }
        let vision = if !structure.built {
            self.rules.vision.site
        } else if structure.power == Power::Unpowered {
            self.rules.vision.dark_structure
        } else {
            self.rules.vision.structure
        };
        self.storm_vision(vision, storm)
    }

    pub fn is_over(&self) -> bool {
        self.outcome.is_some()
    }

    pub fn upkeep_due(&self, player: u32) -> u32 {
        let structures: u32 = self
            .structures
            .iter()
            .filter(|structure| structure.owner == player && structure.built && structure.power == Power::Grid)
            .map(|structure| self.rules.structures[structure.kind].upkeep)
            .sum();
        let units: u32 =
            self.units.iter().filter(|unit| unit.owner == player).map(|unit| self.rules.units[unit.kind].upkeep).sum();
        structures + units
    }

    pub fn pop(&self, player: u32) -> u32 {
        let alive: u32 =
            self.units.iter().filter(|unit| unit.owner == player).map(|unit| self.rules.units[unit.kind].pop).sum();
        let training: u32 = self
            .structures
            .iter()
            .filter(|structure| structure.owner == player)
            .filter_map(|structure| structure.training)
            .map(|training| self.rules.units[training.kind].pop)
            .sum();
        alive + training
    }

    pub fn structure_cost(&self, kind: StructureKind) -> u32 {
        match kind {
            StructureKind::Outpost => self.rules.units[UnitKind::Pioneer].cost,
            _ => self.rules.structures[kind].cost.unwrap_or(0),
        }
    }

    pub fn net_worth(&self, team: u32) -> u32 {
        let members = &self.team(team).members;
        let mut worth: u32 = members.iter().map(|member| self.player(*member).energy).sum();
        for structure in self.structures.iter().filter(|structure| members.contains(&structure.owner)) {
            if structure.kind != StructureKind::Core {
                worth += self.structure_cost(structure.kind);
                if structure.upgrade.is_some() {
                    worth += self.rules.tactics.map_or(0, |t| t.upgrade_cost);
                }
            }
            if let Some(training) = structure.training {
                worth += self.rules.units[training.kind].cost;
            }
        }
        for unit in self.units.iter().filter(|unit| members.contains(&unit.owner)) {
            worth += self.rules.units[unit.kind].cost;
        }
        for member in members {
            if self.player(*member).doctrine.is_some() {
                worth += self.rules.doctrine.research_cost;
            }
        }
        worth
    }

    pub fn explored(&self, team: u32, cell: usize) -> bool {
        self.team(team).explored.get(cell)
    }

    pub fn sees_unit(&self, team: u32, unit: &Unit) -> bool {
        unit.seen_by & team_bit(team) != 0
    }

    pub fn sees_structure(&self, team: u32, structure: &Structure) -> bool {
        structure.seen_by & team_bit(team) != 0
    }

    pub fn team_visible(&self, team: u32) -> &BitGrid {
        &self.team(team).visible
    }

    pub fn team_explored(&self, team: u32) -> &BitGrid {
        &self.team(team).explored
    }

    pub fn remembered(&self, team: u32) -> impl Iterator<Item = &StructureView> {
        self.team(team).memory.values()
    }

    pub(crate) fn refresh_structure_index(&mut self) {
        if !self.index.structures_dirty {
            return;
        }
        self.index.entries.clear();
        self.index.entries.extend(self.structures.iter().enumerate().map(|(index, structure)| Entry {
            index: index as u32,
            extent: structure.half,
            pos: structure.pos,
            tag: team_bit(structure.team),
        }));
        self.index.structures.rebuild(&self.index.entries);
        self.index.structures_dirty = false;
    }

    pub(crate) fn refresh_unit_index(&mut self) {
        self.index.entries.clear();
        self.index.entries.extend(self.units.iter().enumerate().filter(|(_, u)| !u.is_sheltered()).map(
            |(index, unit)| Entry { index: index as u32, extent: unit.radius, pos: unit.pos, tag: team_bit(unit.team) },
        ));
        self.index.units.rebuild(&self.index.entries);
    }

    pub(crate) fn structures_near(&self, center: Point, reach: i32, found: &mut Vec<u32>) {
        found.clear();
        self.index.structures.query_around(center, reach, |entry| found.push(entry.index));
        found.sort_unstable();
    }

    pub(crate) fn units_near(&self, center: Point, reach: i32, found: &mut Vec<u32>) {
        found.clear();
        self.index.units.query_around(center, reach, |entry| found.push(entry.index));
        found.sort_unstable();
    }

    pub(crate) fn each_unit_near(&self, center: Point, reach: i32, visit: impl FnMut(&Entry)) {
        self.index.units.query_around(center, reach, visit);
    }

    pub(crate) fn each_structure_near(&self, center: Point, reach: i32, visit: impl FnMut(&Entry)) {
        self.index.structures.query_around(center, reach, visit);
    }

    pub(crate) fn unit_buckets_near(&self, center: Point, reach: i32) -> impl Iterator<Item = (u64, &[Entry])> {
        self.index.units.buckets_around(center, reach)
    }

    pub(crate) fn structure_buckets_near(&self, center: Point, reach: i32) -> impl Iterator<Item = (u64, &[Entry])> {
        self.index.structures.buckets_around(center, reach)
    }
}
