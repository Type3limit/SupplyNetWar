use std::collections::BTreeSet;

use snw_protocol::rules::CoreLossRules;
use snw_protocol::{OrderView, Point, Rules, StructureKind, UnitKind, UnitView};

use crate::Bot;
use crate::catalog::{BotInfo, Role};
use crate::driver::{Driver, Policy};
use crate::geometry::{cells, centroid, d2, heading, on_circle, toward, turn, within};
use crate::kernel::scout::plan_lookouts;
use crate::memory::{EnemyCore, MapMemory};
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::{Situation, idle, position};

// Why: 补给范围是建筑中心 12 格以内；集结的一团步兵半径约 3 格，集结点离核心中心 9 格时整团都在范围内，补给车停在 7 格处驻守，不会被挤出去而装不上货。
const RALLY_CELLS: i32 = 9;
const PARKING_CELLS: i32 = 7;
const PARKING_TURN: i32 = 10;
const GATHERED_CELLS: i32 = 8;
// Why: 核心一侧挤满步兵后，新出厂的步兵会从另一侧出来，驻守的补给车不会被推开，可能把它挡在集结点 8 格以外；按离核心的距离算集结，一个被挡住的步兵不会让整波永远不出发。
const HOME_CELLS: i32 = RALLY_CELLS + GATHERED_CELLS;
const STAGING_MARGIN_CELLS: i32 = 6;
const STAGING_SEARCH_CELLS: i32 = 30;
const ARRIVED_CELLS: i32 = 8;
const LOOKOUT_MARGIN_CELLS: i32 = 6;
const REGROUP_WAIT_MS: u32 = 15_000;
const SPENT_DIVISOR: u32 = 4;

const PARAMS: &[ParamSpec] = &[
    ParamSpec {
        name: "squad",
        default: 0,
        min: 0,
        max: 200,
        help: "进攻的步兵数；0 表示自动计算：打掉一座满血核心所需的最少步兵数加 extra",
    },
    ParamSpec { name: "extra", default: 2, min: 0, max: 50, help: "自动计算人数时额外多带的步兵数" },
    ParamSpec { name: "depart_cargo", default: 300, min: 0, max: 600, help: "补给车装到这么多货才出发" },
    ParamSpec {
        name: "regroup_pct",
        default: 80,
        min: 0,
        max: 100,
        help: "到了敌方核心和已知炮塔射程外的重整点的人数达到这个百分比才发起强攻",
    },
];

pub const INFO: BotInfo = BotInfo {
    name: "t11_rusher",
    title: "快攻",
    role: Role::Ladder { tier: 1 },
    style: "开局连续出步兵直扑核心",
    purpose: "学会早期防守",
    behavior: "开局用起始能量在核心连续训练步兵，再训练一辆补给车，凑够参数规定的人数后带着补给车直奔最近发现的敌方核心。人数的默认值不写死，按当时的数值算：顶着核心的火力打掉一座满血核心所需的最少步兵数，再加 2 个；没发现时先派 1 个步兵探路。不扩张。不带补给车的话步兵会在半路断粮。弱点是一波打不死就没有后续，补给车被打掉也就散了。",
    weakness: "一波打不死就没有后续，补给车被打掉也就散了。",
    counter: "在核心旁放两座炮塔，挡住第一波；它不扩张，接着占枢纽拿分就赢了。固守 b3_hold 就是这个打法。",
    params: PARAMS,
};

pub fn infantry_to_kill_core(rules: &Rules) -> u32 {
    let (Some(core_gun), Some(rifle)) =
        (rules.structures[StructureKind::Core].weapon(), rules.units[UnitKind::Infantry].weapon())
    else {
        return 0;
    };
    let infantry = &rules.units[UnitKind::Infantry];
    let min_damage = rules.combat.min_damage;
    let core_hit = core_gun.attack.saturating_sub(infantry.armor).max(min_damage);
    let rifle_hit = (rifle.attack * rifle.structure_damage_pct / 100).max(min_damage);
    let duel = Duel {
        core_hp: rules.structures[StructureKind::Core].hp,
        infantry_hp: infantry.hp,
        core_gun: (core_hit, core_gun.cooldown_ms),
        rifle: (rifle_hit, rifle.cooldown_ms),
        core_loss: rules.combat.core_loss,
        tick_ms: rules.game.tick_ms,
    };
    let cap = rules.game.pop_cap / infantry.pop.max(1);
    (1..=cap).find(|count| duel.squad_wins(*count)).unwrap_or(cap)
}

struct Duel {
    core_hp: u32,
    infantry_hp: u32,
    core_gun: (u32, u32),
    rifle: (u32, u32),
    core_loss: Option<CoreLossRules>,
    tick_ms: u32,
}

impl Duel {
    fn squad_wins(&self, count: u32) -> bool {
        let mut core_left = self.core_hp;
        let mut focus_hp = self.infantry_hp;
        let mut alive = count;
        let (mut core_cd, mut rifle_cd) = (0, 0);
        let (mut clock, mut lost) = (0, 0);
        while alive > 0 {
            if self.core_loss.is_some_and(|loss| clock % loss.window_ms == 0) {
                lost = 0;
            }
            if rifle_cd == 0 {
                let most = self.core_loss.map_or(u32::MAX, |loss| loss.hp - lost);
                let hit = (alive * self.rifle.0).min(most);
                lost += hit;
                core_left = core_left.saturating_sub(hit);
                rifle_cd = self.rifle.1;
            }
            if core_cd == 0 {
                focus_hp = focus_hp.saturating_sub(self.core_gun.0);
                core_cd = self.core_gun.1;
            }
            if core_left == 0 {
                return true;
            }
            if focus_hp == 0 {
                alive -= 1;
                focus_hp = self.infantry_hp;
            }
            core_cd = core_cd.saturating_sub(self.tick_ms);
            rifle_cd = rifle_cd.saturating_sub(self.tick_ms);
            clock += self.tick_ms;
        }
        false
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Gather,
    March { core: u32, staging: Point, arrived_ms: Option<u32> },
    Assault { core: u32, staging: Point },
}

fn ordered_to(unit: &UnitView, point: Point) -> bool {
    match unit.order {
        Some(Some(OrderView::AttackMove { x, y } | OrderView::Move { x, y })) => x == point.x && y == point.y,
        _ => false,
    }
}

fn ids(units: &[&UnitView]) -> Vec<u32> {
    units.iter().map(|unit| unit.id).collect()
}

pub struct Rusher {
    params: Params,
    squad: u32,
    rally: Point,
    parking: Point,
    lookouts: Vec<Point>,
    phase: Phase,
    wave: BTreeSet<u32>,
    scout: Option<u32>,
}

impl Rusher {
    pub fn boxed(params: Params) -> Box<dyn Bot> {
        let policy = Rusher {
            params,
            squad: 0,
            rally: Point::new(0, 0),
            parking: Point::new(0, 0),
            lookouts: Vec::new(),
            phase: Phase::Gather,
            wave: BTreeSet::new(),
            scout: None,
        };
        Driver::boxed(policy)
    }

    fn exposed(situation: &Situation, point: Point) -> bool {
        let structures = &situation.memory.rules.structures;
        situation.enemy_structures().any(|structure| {
            let spec = &structures[structure.kind];
            spec.range.is_some_and(|range| {
                let danger = range as i32 + spec.half_extent() + cells(STAGING_MARGIN_CELLS);
                within(Point::new(structure.x, structure.y), point, danger)
            })
        })
    }

    // Why: 重整点要在核心和它旁边已知炮塔的射程之外，否则先到的步兵等后队时会被逐个打掉；沿核心指向 from 的方向往外找。
    fn staging_for(situation: &Situation, core: EnemyCore, from: Point) -> Point {
        let memory = situation.memory;
        let core_spec = &memory.rules.structures[StructureKind::Core];
        let reach = core_spec.range.unwrap_or(0) as i32 + core_spec.half_extent() + cells(STAGING_MARGIN_CELLS);
        let safe = (0..=STAGING_SEARCH_CELLS)
            .map(|extra| memory.clamp(toward(core.center, from, reach + cells(extra)), cells(LOOKOUT_MARGIN_CELLS)))
            .find(|point| !Rusher::exposed(situation, *point));
        safe.unwrap_or_else(|| memory.clamp(toward(core.center, from, reach), cells(LOOKOUT_MARGIN_CELLS)))
    }

    fn infantry<'s>(&self, situation: &'s Situation) -> Vec<&'s UnitView> {
        situation.my_units_of(UnitKind::Infantry).collect()
    }

    fn at_home<'s>(&self, situation: &'s Situation) -> Vec<&'s UnitView> {
        self.infantry(situation)
            .into_iter()
            .filter(|unit| !self.wave.contains(&unit.id) && Some(unit.id) != self.scout)
            .collect()
    }

    fn truck<'s>(&self, situation: &'s Situation) -> Option<&'s UnitView> {
        situation.my_units_of(UnitKind::Truck).min_by_key(|truck| truck.id)
    }

    fn forget_dead(&mut self, situation: &Situation) {
        let alive: BTreeSet<u32> = situation.my_units().map(|unit| unit.id).collect();
        self.wave.retain(|id| alive.contains(id));
        self.scout = self.scout.filter(|id| alive.contains(id));
    }

    fn train(&self, situation: &Situation, orders: &mut Orders) {
        let Some(core) = situation.my_core() else {
            return;
        };
        if !situation.idle_trainer(core.id) {
            return;
        }
        let home = self.at_home(situation).len() as u32;
        let unseen = situation.memory.nearest_enemy_core(situation.memory.home).is_none();
        let need_scout = unseen && self.scout.is_none();
        if home < self.squad + u32::from(need_scout) {
            orders.train(situation, core.id, UnitKind::Infantry);
        } else if situation.count_units(UnitKind::Truck) == 0 {
            orders.train(situation, core.id, UnitKind::Truck);
        }
    }

    fn scouting(&mut self, situation: &Situation, orders: &mut Orders) {
        let memory = situation.memory;
        if memory.nearest_enemy_core(memory.home).is_some() {
            if let Some(scout) = self.scout.take() {
                orders.move_to(&[scout], self.rally);
            }
            return;
        }
        let max_queue = memory.rules.movement.max_queue as usize;
        let route = self.remaining_lookouts(memory);
        if let Some(scout) = self.scout.and_then(|id| situation.my_units().find(|unit| unit.id == id)) {
            if scout.starved {
                orders.move_to(&[scout.id], self.rally);
                self.scout = None;
            } else if idle(scout) {
                orders.route(scout.id, &route, max_queue);
            }
            return;
        }
        let Some(first) = route.first().copied() else {
            return;
        };
        // Why: 断粮回家的侦察兵要先在补给范围里吃饱，否则刚出门又断粮，派出去也走不远。
        let candidate = self
            .at_home(situation)
            .into_iter()
            .filter(|unit| unit.rations == unit.max_rations)
            .min_by_key(|unit| (d2(position(unit), first), unit.id));
        if let Some(scout) = candidate {
            orders.route(scout.id, &route, max_queue);
            self.scout = Some(scout.id);
        }
    }

    fn remaining_lookouts(&self, memory: &MapMemory) -> Vec<Point> {
        self.lookouts.iter().copied().filter(|point| !memory.explored(*point)).collect()
    }

    fn advance(&mut self, situation: &Situation, orders: &mut Orders) {
        self.phase = match self.phase {
            Phase::Gather => self.gather(situation),
            Phase::March { core, staging, arrived_ms } => self.march(situation, orders, core, staging, arrived_ms),
            Phase::Assault { core, staging } => self.assault(situation, orders, core, staging),
        };
    }

    fn gather(&mut self, situation: &Situation) -> Phase {
        let memory = situation.memory;
        let Some(target) = memory.nearest_enemy_core(memory.home) else {
            return Phase::Gather;
        };
        let ready: Vec<u32> = self
            .at_home(situation)
            .into_iter()
            .filter(|unit| within(position(unit), memory.home, cells(HOME_CELLS)))
            .map(|unit| unit.id)
            .collect();
        let depart = self.params.count("depart_cargo");
        let loaded = self.truck(situation).is_some_and(|truck| truck.cargo.unwrap_or(0) >= depart);
        if (ready.len() as u32) < self.squad || !loaded {
            return Phase::Gather;
        }
        self.wave = ready.into_iter().collect();
        Phase::March { core: target.id, staging: Rusher::staging_for(situation, target, self.rally), arrived_ms: None }
    }

    fn fighters<'s>(&self, situation: &'s Situation) -> Vec<&'s UnitView> {
        self.infantry(situation).into_iter().filter(|unit| self.wave.contains(&unit.id)).collect()
    }

    fn spent(&self, fighters: &[&UnitView]) -> bool {
        let able = fighters.iter().filter(|unit| !unit.starved).count() as u32;
        able < (self.squad / SPENT_DIVISOR).max(1)
    }

    fn dissolve(&mut self, situation: &Situation, orders: &mut Orders) -> Phase {
        let members: Vec<u32> = self.wave.iter().copied().collect();
        orders.move_to(&members, self.rally);
        if let Some(truck) = self.truck(situation) {
            orders.park(truck.id, self.parking);
        }
        self.wave.clear();
        Phase::Gather
    }

    fn retarget(&mut self, situation: &Situation, orders: &mut Orders, from: Point) -> Phase {
        match situation.memory.nearest_enemy_core(from) {
            Some(next) => {
                Phase::March { core: next.id, staging: Rusher::staging_for(situation, next, from), arrived_ms: None }
            }
            None => self.dissolve(situation, orders),
        }
    }

    fn march(
        &mut self,
        situation: &Situation,
        orders: &mut Orders,
        core: u32,
        staging: Point,
        arrived_ms: Option<u32>,
    ) -> Phase {
        let fighters = self.fighters(situation);
        if self.spent(&fighters) {
            return self.dissolve(situation, orders);
        }
        let middle = centroid(fighters.iter().map(|unit| position(unit))).unwrap_or(self.rally);
        let Some(target) = situation.memory.enemy_core(core) else {
            return self.retarget(situation, orders, middle);
        };
        let staging =
            if Rusher::exposed(situation, staging) { Rusher::staging_for(situation, target, staging) } else { staging };
        let stray: Vec<&UnitView> = fighters
            .iter()
            .copied()
            .filter(|unit| {
                !ordered_to(unit, staging) && !(idle(unit) && within(position(unit), staging, cells(ARRIVED_CELLS)))
            })
            .collect();
        orders.attack_move(&ids(&stray), staging);
        self.escort(situation, orders, &fighters, middle);
        let now = situation.state.time_ms;
        let arrived =
            fighters.iter().filter(|unit| within(position(unit), staging, cells(ARRIVED_CELLS))).count() as u32;
        let arrived_ms = arrived_ms.or((arrived > 0).then_some(now));
        let enough = arrived * 100 >= fighters.len() as u32 * self.params.count("regroup_pct");
        let waited = arrived_ms.is_some_and(|since| now >= since + REGROUP_WAIT_MS);
        if enough || waited {
            return Phase::Assault { core, staging };
        }
        Phase::March { core, staging, arrived_ms }
    }

    fn escort(&self, situation: &Situation, orders: &mut Orders, fighters: &[&UnitView], middle: Point) {
        let Some(truck) = self.truck(situation) else {
            return;
        };
        let following = matches!(truck.order, Some(Some(OrderView::Follow { target })) if self.wave.contains(&target));
        if following {
            return;
        }
        if let Some(lead) = fighters.iter().min_by_key(|unit| (d2(position(unit), middle), unit.id)) {
            orders.follow(&[truck.id], lead.id);
        }
    }

    fn assault(&mut self, situation: &Situation, orders: &mut Orders, core: u32, staging: Point) -> Phase {
        let fighters = self.fighters(situation);
        if self.spent(&fighters) {
            return self.dissolve(situation, orders);
        }
        let Some(target) = situation.memory.enemy_core(core) else {
            let middle = centroid(fighters.iter().map(|unit| position(unit))).unwrap_or(self.rally);
            return self.retarget(situation, orders, middle);
        };
        let stray: Vec<&UnitView> = fighters.iter().copied().filter(|unit| !ordered_to(unit, target.center)).collect();
        orders.attack_move(&ids(&stray), target.center);
        if let Some(truck) = self.truck(situation)
            && !ordered_to(truck, staging)
            && !within(position(truck), staging, cells(GATHERED_CELLS))
        {
            orders.move_to(&[truck.id], staging);
        }
        Phase::Assault { core, staging }
    }

    fn muster(&self, situation: &Situation, orders: &mut Orders) {
        let idle_home: Vec<&UnitView> = self
            .at_home(situation)
            .into_iter()
            .filter(|unit| idle(unit) && !within(position(unit), self.rally, cells(GATHERED_CELLS)))
            .collect();
        orders.move_to(&ids(&idle_home), self.rally);
        // Why: 驻守是先移动再坚守，移动中途卡住时补给车会就地坚守；不在停车点附近就重新驻守，否则它回不了家装货，下一波永远出不了门。
        if self.phase == Phase::Gather
            && let Some(truck) = self.truck(situation)
            && !ordered_to(truck, self.parking)
            && (idle(truck) || !within(position(truck), self.parking, cells(GATHERED_CELLS)))
        {
            orders.park(truck.id, self.parking);
        }
    }

    fn narrate(&self, situation: &Situation, orders: &mut Orders) {
        let memory = situation.memory;
        let target = memory.nearest_enemy_core(memory.home);
        match self.phase {
            Phase::Gather => {
                let ready = self
                    .at_home(situation)
                    .into_iter()
                    .filter(|unit| within(position(unit), memory.home, cells(HOME_CELLS)))
                    .count();
                let cargo = self.truck(situation).map_or(0, |truck| truck.cargo.unwrap_or(0));
                let memo = match target {
                    Some(_) => format!(
                        "快攻：集结步兵 {ready}/{}，补给车装货 {cargo}/{}",
                        self.squad,
                        self.params.count("depart_cargo")
                    ),
                    None => format!("快攻：派步兵找敌方核心，集结步兵 {ready}/{}", self.squad),
                };
                orders.memo(memo);
                orders.mark(self.rally, "集结点");
            }
            Phase::March { staging, .. } => {
                orders.memo(format!("快攻：{} 名步兵带补给车开往敌方核心", self.wave.len()));
                orders.mark(staging, "重整点");
            }
            Phase::Assault { .. } => {
                orders.memo(format!("快攻：强攻敌方核心，剩 {} 名步兵", self.wave.len()));
            }
        }
        let core = match self.phase {
            Phase::March { core, .. } | Phase::Assault { core, .. } => memory.enemy_core(core),
            Phase::Gather => target,
        };
        if let Some(core) = core {
            orders.mark(core.center, "目标核心");
        }
    }
}

impl Policy for Rusher {
    fn start(&mut self, memory: &MapMemory) {
        self.squad = match self.params.count("squad") {
            0 => infantry_to_kill_core(&memory.rules) + self.params.count("extra"),
            fixed => fixed,
        };
        self.rally = toward(memory.home, memory.map_center(), cells(RALLY_CELLS));
        let ahead = heading(memory.home, memory.map_center());
        self.parking = on_circle(memory.home, cells(PARKING_CELLS), turn(ahead, PARKING_TURN));
        self.lookouts = plan_lookouts(memory);
    }

    fn decide(&mut self, situation: &mut Situation, orders: &mut Orders) {
        let situation = &*situation;
        self.forget_dead(situation);
        self.train(situation, orders);
        self.scouting(situation, orders);
        self.advance(situation, orders);
        self.muster(situation, orders);
        self.narrate(situation, orders);
    }
}
