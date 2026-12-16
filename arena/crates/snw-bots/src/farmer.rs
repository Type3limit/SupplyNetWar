use std::collections::BTreeSet;

use snw_protocol::{OrderView, Point, Power, StructureKind, UnitKind, UnitView};

use crate::Bot;
use crate::catalog::{BotInfo, Role};
use crate::driver::{Driver, Policy};
use crate::geometry::{DIRECTIONS, cells, circumference, d2, distance, heading, on_circle, toward, turn, within};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::{Situation, idle, position, site_of};

const SITE_SEARCH_CELLS: i32 = 6;
const TURRET_SEARCH_CELLS: i32 = 5;
const TURRET_RING_CELLS: i32 = 9;
const TURRET_SPREAD: [i32; 6] = [0, 6, -6, 12, -12, 18];
const GUARD_CELLS: i32 = 13;
const NEAR_CELLS: i32 = 4;
const MIN_PROGRESS_CELLS: i32 = 6;
const DANGER_CELLS: i32 = 30;
const FIRST_RING_CELLS: i32 = 30;
// Why: 补给车视野 18 格，相邻两圈相距 34 格、圈上的点相距约 30 格时，兜完各圈正好把两圈之间扫一遍，不留空隙。
const RING_STEP_CELLS: i32 = 34;
const ARC_STEP_CELLS: i32 = 30;
const VISION_CELLS: i32 = 18;
const EXTRACTORS_BEFORE_SCOUT: usize = 2;
// Why: 占地伸到视野外时，看不见的敌方单位会挡住建造；同一处被挡过就隔一段时间再试，免得反复被拒绝。
const BLOCKED_RETRY_MS: u32 = 60_000;
const BLOCKED_CLEAR_CELLS: i32 = 6;

const PARAMS: &[ParamSpec] = &[
    ParamSpec { name: "max_sites", default: 3, min: 1, max: 8, help: "同时在建的工地数上限" },
    ParamSpec { name: "reach", default: 120, min: 10, max: 400, help: "只去占离核心这么多格以内的矿脉" },
    ParamSpec { name: "turrets", default: 1, min: 0, max: 6, help: "核心旁的炮塔数" },
    ParamSpec { name: "guards", default: 3, min: 0, max: 20, help: "守家步兵的数量上限" },
    ParamSpec { name: "surplus", default: 250, min: 0, max: 5000, help: "能量超过这个数才训练守家步兵" },
    ParamSpec { name: "scouts", default: 2, min: 0, max: 4, help: "在家附近兜圈子找矿脉的补给车数" },
];

pub const INFO: BotInfo = BotInfo {
    name: "t10_farmer",
    title: "种田",
    role: Role::Ladder { tier: 1 },
    style: "只扩采集站，几乎不造兵",
    purpose: "学会惩罚贪经济的对手",
    behavior: "把家门口和视野内的矿脉全部盖上采集站，用最少的中继塔连接；派补给车在家附近兜圈子找矿脉；只在核心旁放一座炮塔；能量富余时才出少量步兵守家。弱点是没有兵。",
    weakness: "没有兵，采集站和中继塔只靠核心旁的一座炮塔保护，远处的线路一碰就断。",
    counter: "开局攒二十个左右的步兵，带着装满货的补给车直接打核心。快攻把参数 squad 设为 20 就是这个打法。",
    params: PARAMS,
};

pub struct Farmer {
    params: Params,
    waypoints: Vec<Point>,
    visited: BTreeSet<usize>,
    turret_spots: Vec<Point>,
    guard_spot: Point,
    next_ore: Option<Point>,
    blocked: Vec<(Point, u32)>,
}

impl Farmer {
    pub fn boxed(params: Params) -> Box<dyn Bot> {
        let policy = Farmer {
            params,
            waypoints: Vec::new(),
            visited: BTreeSet::new(),
            turret_spots: Vec::new(),
            guard_spot: Point::new(0, 0),
            next_ore: None,
            blocked: Vec::new(),
        };
        Driver::boxed(policy)
    }

    fn plan_waypoints(memory: &MapMemory, reach: i32) -> Vec<Point> {
        let mut radii: Vec<i32> =
            (0..).map(|ring| FIRST_RING_CELLS + ring * RING_STEP_CELLS).take_while(|radius| *radius <= reach).collect();
        if radii.last().is_none_or(|last| reach - last > VISION_CELLS) {
            radii.push(reach);
        }
        let mut points = Vec::new();
        for radius in radii {
            let count = (circumference(radius) / ARC_STEP_CELLS).clamp(8, DIRECTIONS as i32) as usize;
            let step = (DIRECTIONS / count).max(1);
            for direction in (0..DIRECTIONS).step_by(step) {
                let point = memory.clamp(on_circle(memory.home, cells(radius), direction), cells(NEAR_CELLS));
                if !points.iter().any(|seen| within(*seen, point, cells(NEAR_CELLS))) {
                    points.push(point);
                }
            }
        }
        points
    }

    fn open_ores(&self, situation: &Situation) -> Vec<Point> {
        let memory = situation.memory;
        let reach = cells(self.params.count("reach") as i32);
        let taken: Vec<Point> = situation
            .state
            .structures
            .iter()
            .filter(|structure| structure.kind == StructureKind::Extractor)
            .map(site_of)
            .collect();
        let mut ores: Vec<(i64, Point)> = memory
            .ores()
            .filter(|ore| ore.reserve != Some(0))
            .map(|ore| ore.center)
            .filter(|ore| within(*ore, memory.home, reach) && !taken.contains(ore))
            .filter(|ore| !situation.danger_near(*ore, cells(DANGER_CELLS)))
            .map(|ore| (situation.nearest_anchor(ore).map_or(i64::MAX, |anchor| d2(anchor, ore)), ore))
            .collect();
        ores.sort_by_key(|(cost, ore)| (*cost, d2(*ore, memory.home), ore.y, ore.x));
        ores.into_iter().map(|(_, ore)| ore).collect()
    }

    fn dark_structures(&self, situation: &Situation) -> Vec<Point> {
        situation
            .my_structures()
            .filter(|structure| {
                structure.built && structure.power == Power::Unpowered && structure.kind != StructureKind::Core
            })
            .map(site_of)
            .collect()
    }

    fn relay_step(&self, situation: &Situation, anchor: Point, target: Point) -> Option<Point> {
        let rules = &situation.memory.rules;
        let reach = rules.network.build_range.min(rules.network.link_range) as i32;
        let ideal = toward(anchor, target, reach - cells(1));
        let needed = distance(anchor, target) - cells(MIN_PROGRESS_CELLS);
        situation.find_site(StructureKind::Relay, ideal, SITE_SEARCH_CELLS, |site| {
            self.open(site) && within(anchor, site, reach) && distance(site, target) <= needed
        })
    }

    fn open(&self, site: Point) -> bool {
        !self.blocked.iter().any(|(point, _)| within(*point, site, cells(BLOCKED_CLEAR_CELLS)))
    }

    fn remember_blocked(&mut self, situation: &Situation) {
        let now = situation.state.time_ms;
        self.blocked.retain(|(_, until)| *until > now);
        for site in situation.blocked_sites() {
            self.blocked.push((site, now + BLOCKED_RETRY_MS));
        }
    }

    fn expand(&mut self, situation: &mut Situation, orders: &mut Orders) {
        let network = &situation.memory.rules.network;
        let link = network.build_range.min(network.link_range) as i32;
        let pending: Vec<Point> = situation.my_structures().filter(|structure| !structure.built).map(site_of).collect();
        let mut room = (self.params.count("max_sites") as usize).saturating_sub(pending.len());
        let mut waiting: Vec<Point> = pending;
        let ores = self.open_ores(situation);
        self.next_ore = ores.first().copied();
        let mut targets: Vec<(Point, bool)> =
            self.dark_structures(situation).into_iter().map(|point| (point, false)).collect();
        targets.extend(ores.into_iter().map(|ore| (ore, true)));
        for (target, is_ore) in targets {
            if room == 0 {
                return;
            }
            if is_ore && self.open(target) && situation.can_build(StructureKind::Extractor, target) {
                if orders.build(situation, StructureKind::Extractor, target) {
                    room -= 1;
                }
                continue;
            }
            let Some(anchor) = situation.nearest_anchor(target) else {
                return;
            };
            let reach = distance(anchor, target);
            if reach <= link {
                continue;
            }
            if waiting.iter().any(|site| distance(*site, target) < reach) {
                continue;
            }
            if let Some(site) = self.relay_step(situation, anchor, target)
                && orders.build(situation, StructureKind::Relay, site)
            {
                waiting.push(site);
                room -= 1;
            }
        }
    }

    fn fortify(&self, situation: &mut Situation, orders: &mut Orders) {
        let turrets = situation.my_structures().filter(|structure| structure.kind == StructureKind::Turret).count();
        if let Some(spot) = self.turret_spots.get(turrets)
            && let Some(site) =
                situation.find_site(StructureKind::Turret, *spot, TURRET_SEARCH_CELLS, |site| self.open(site))
        {
            orders.build(situation, StructureKind::Turret, site);
        }
    }

    fn train(&self, situation: &Situation, orders: &mut Orders) {
        let Some(core) = situation.my_core() else {
            return;
        };
        if !situation.idle_trainer(core.id) {
            return;
        }
        let extractors = situation
            .my_structures()
            .filter(|structure| structure.kind == StructureKind::Extractor && structure.built)
            .count();
        let exploring = self.visited.len() < self.waypoints.len();
        let trucks = situation.count_units(UnitKind::Truck);
        if exploring && extractors >= EXTRACTORS_BEFORE_SCOUT && trucks < self.params.count("scouts") {
            orders.train(situation, core.id, UnitKind::Truck);
            return;
        }
        let guards = situation.count_units(UnitKind::Infantry);
        if guards < self.params.count("guards") && orders.energy > self.params.count("surplus") {
            orders.train(situation, core.id, UnitKind::Infantry);
        }
    }

    fn explore(&mut self, situation: &Situation, orders: &mut Orders) {
        let trucks: Vec<&UnitView> = situation.my_units_of(UnitKind::Truck).collect();
        for truck in trucks {
            if !idle(truck) {
                continue;
            }
            let here = position(truck);
            let next = self
                .waypoints
                .iter()
                .enumerate()
                .filter(|(index, point)| {
                    !self.visited.contains(index)
                        && !situation.memory.explored(**point)
                        && !situation.danger_near(**point, cells(DANGER_CELLS))
                })
                .min_by_key(|(index, point)| (d2(**point, here), *index))
                .map(|(index, point)| (index, *point));
            match next {
                Some((index, point)) => {
                    self.visited.insert(index);
                    orders.move_to(&[truck.id], point);
                }
                None => {
                    self.visited.extend(0..self.waypoints.len());
                    if !within(here, self.guard_spot, cells(NEAR_CELLS)) {
                        orders.move_to(&[truck.id], self.guard_spot);
                    }
                }
            }
        }
    }

    fn guard(&self, situation: &Situation, orders: &mut Orders) {
        let loose: Vec<u32> = situation
            .my_units_of(UnitKind::Infantry)
            .filter(|unit| idle(unit) && !within(position(unit), self.guard_spot, cells(NEAR_CELLS)))
            .map(|unit| unit.id)
            .collect();
        orders.move_to(&loose, self.guard_spot);
    }

    fn narrate(&self, situation: &Situation, orders: &mut Orders) {
        let count = |kind: StructureKind, built: bool| {
            situation.my_structures().filter(|structure| structure.kind == kind && structure.built == built).count()
        };
        let mut memo = format!(
            "种田：采集站 {} 座（在建 {}），中继塔 {} 座，每秒收入 {}",
            count(StructureKind::Extractor, true),
            count(StructureKind::Extractor, false),
            count(StructureKind::Relay, true),
            situation.state.me.income
        );
        if self.visited.len() < self.waypoints.len() {
            memo.push_str(&format!("，探路 {}/{}", self.visited.len(), self.waypoints.len()));
        }
        orders.memo(memo);
        if let Some(ore) = self.next_ore {
            orders.mark(ore, "下一条矿脉");
        }
        for truck in situation.my_units_of(UnitKind::Truck) {
            if let Some(Some(OrderView::Move { x, y })) = truck.order {
                orders.mark(Point::new(x, y), "探路");
            }
        }
    }
}

impl Policy for Farmer {
    fn start(&mut self, memory: &MapMemory) {
        let reach = self.params.count("reach") as i32;
        self.waypoints = Farmer::plan_waypoints(memory, reach);
        let ahead = heading(memory.home, memory.map_center());
        let turrets = self.params.count("turrets") as usize;
        self.turret_spots = TURRET_SPREAD
            .iter()
            .take(turrets)
            .map(|offset| on_circle(memory.home, cells(TURRET_RING_CELLS), turn(ahead, *offset)))
            .collect();
        self.guard_spot = toward(memory.home, memory.map_center(), cells(GUARD_CELLS));
    }

    fn decide(&mut self, situation: &mut Situation, orders: &mut Orders) {
        self.remember_blocked(situation);
        if situation.memory.my_build_turn(situation.state.tick) {
            self.expand(situation, orders);
            self.fortify(situation, orders);
        }
        self.train(situation, orders);
        self.explore(situation, orders);
        self.guard(situation, orders);
        self.narrate(situation, orders);
    }
}
