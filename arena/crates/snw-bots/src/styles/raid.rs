use std::collections::BTreeSet;

use snw_protocol::{OrderView, Point, StructureKind, StructureView, UnitKind, UnitView};

use crate::catalog::{BotInfo, Role};
use crate::geometry::{cells, centroid, d2, distance, toward, within};
use crate::kernel::network::{Step, reach};
use crate::kernel::plan::{claim_hubs, grow_extractors, keep_near, train_one};
use crate::kernel::scout::Scout;
use crate::kernel::squad::{Squad, Task};
use crate::kernel::{Kernel, Level, armed};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::{Situation, position, site_of};
use crate::styles::{Strategy, Styled, count_kind, home_guard, taken, units_of};
use crate::{Bot, Conduct, driver::Driver};

const ORE_REACH_CELLS: i32 = 80;
const FACTORY_CELLS: i32 = 12;
const HOME_TURRET_CELLS: i32 = 10;
const COVER_MARGIN_CELLS: i32 = 4;
const DANGER_CELLS: i32 = 14;
const HOME_CELLS: i32 = 10;
const LURK_CELLS: i32 = 36;
const RAIDER_SHARE_PCT: u32 = 60;

const PARAMS: &[ParamSpec] = &[
    ParamSpec { name: "squad", default: 4, min: 2, max: 8, help: "每支游骑小队的人数" },
    ParamSpec { name: "squads", default: 3, min: 1, max: 4, help: "同时在外的游骑小队数" },
    ParamSpec { name: "first_raid_s", default: 90, min: 60, max: 600, help: "最早在第几秒派出第一支小队" },
    ParamSpec { name: "extractors", default: 6, min: 2, max: 12, help: "采集站的目标数" },
    ParamSpec { name: "turrets", default: 4, min: 0, max: 4, help: "核心旁的炮塔数" },
    ParamSpec {
        name: "prey", default: 1, min: 0, max: 2, help: "目标偏好：0 割点，1 采集站，2 最近的建筑"
    },
    ParamSpec {
        name: "retreat_pct", default: 50, min: 10, max: 90, help: "小队剩余生命低于出发时的这个百分比就回家"
    },
    ParamSpec { name: "guards", default: 8, min: 0, max: 20, help: "守家的步兵数" },
    ParamSpec { name: "hubs", default: 3, min: 0, max: 3, help: "要占的枢纽数" },
];

const RULE_SHARE: &str = "游骑占武装单位花费的六成以上";
const RULE_CAPTURE: &str = "不夺取";

pub const INFO: BotInfo = BotInfo {
    name: "b5_raid",
    title: "游击切线",
    role: Role::Benchmark { code: "B5", constraint: "游骑占武装单位花费的六成以上；不夺取" },
    style: "用游骑拆对手的中继塔，不打正面",
    purpose: "流派基准组：调数值时代表游击切线，也是游击陪练的底子",
    behavior: "经济够用即可，早早起兵工厂连续训练游骑，凑够一队就出发；按对手电网的形状挑割点、采集站或最近的建筑，避开炮塔和核心的射程，拆完就换下一个目标；碰上打不过的敌军或损失过半就回家补员。家里只留炮塔和少量步兵。",
    weakness: "正面打不过，遇到网状布线和纵深炮塔时收效很小。",
    counter: "给割点加备份线路，关键路段放炮塔；稳健均衡默认参数就是这个打法。",
    params: PARAMS,
};

#[derive(Clone, Debug, PartialEq, Eq)]
struct Band {
    members: BTreeSet<u32>,
    target: Option<u32>,
    strength: u32,
    returning: bool,
}

pub struct Raid {
    params: Params,
    guard: Squad,
    pool: BTreeSet<u32>,
    bands: Vec<Band>,
    scout: Scout,
}

pub fn build(params: Params, level: Level) -> Box<dyn Bot> {
    let placeholder = Squad::new(Task::Guard { at: Point::new(0, 0), radius: 0 }, Point::new(0, 0));
    let strategy =
        Raid { params, guard: placeholder, pool: BTreeSet::new(), bands: Vec::new(), scout: Scout::default() };
    Driver::boxed(Styled::new(Kernel::new(level), strategy))
}

fn health(units: &[&UnitView]) -> u32 {
    units.iter().map(|unit| unit.hp).sum()
}

fn covered(situation: &Situation, at: Point) -> bool {
    let rules = &situation.memory.rules;
    situation.enemy_structures().any(|structure| {
        let Some(weapon) = rules.structures[structure.kind].weapon() else {
            return false;
        };
        let reach = weapon.range as i32 + rules.structures[structure.kind].half_extent() + cells(COVER_MARGIN_CELLS);
        within(site_of(structure), at, reach)
    })
}

fn pick(prey: u32, kernel: &Kernel, situation: &Situation, from: Point, claimed: &[u32]) -> Option<u32> {
    let grid = &kernel.enemy_grid;
    let worth = |structure: &StructureView| -> i64 {
        let stranded = grid.index_of(structure.id).map_or(0, |index| grid.stranded[index]);
        let base = match prey {
            0 => i64::from(stranded) * 4,
            1 if structure.kind == StructureKind::Extractor => 400,
            _ => 0,
        };
        base * 1000 / (i64::from(distance(from, site_of(structure)) / 1000) + 20)
    };
    situation
        .enemy_structures()
        .filter(|structure| structure.kind != StructureKind::Core && !claimed.contains(&structure.id))
        .filter(|structure| !covered(situation, site_of(structure)))
        .max_by_key(|structure| (worth(structure), -d2(site_of(structure), from), std::cmp::Reverse(structure.id)))
        .map(|structure| structure.id)
}

impl Raid {
    fn outmatched(kernel: &Kernel, center: Point, ours: u32) -> bool {
        let theirs: u32 = kernel
            .battle
            .armed_near(center, cells(DANGER_CELLS))
            .map(|foe| if foe.structure { foe.hp * 2 } else { foe.hp })
            .sum();
        theirs > ours
    }

    fn form(&mut self, situation: &Situation) {
        let time = situation.state.time_ms;
        let size = self.params.count("squad") as usize;
        if time < self.params.count("first_raid_s") * 1000 || self.bands.len() >= self.params.count("squads") as usize {
            return;
        }
        let ready: Vec<&UnitView> = units_of(situation, &self.pool)
            .into_iter()
            .filter(|unit| {
                unit.rations == unit.max_rations && within(position(unit), situation.memory.home, cells(LURK_CELLS))
            })
            .collect();
        if ready.len() < size {
            return;
        }
        let members: BTreeSet<u32> = ready.iter().take(size).map(|unit| unit.id).collect();
        self.pool.retain(|id| !members.contains(id));
        let strength = health(&ready[..size]);
        self.bands.push(Band { members, target: None, strength, returning: false });
    }

    fn lead(&mut self, kernel: &Kernel, situation: &Situation, orders: &mut Orders) {
        let memory = situation.memory;
        let retreat = self.params.count("retreat_pct");
        let prey = self.params.count("prey");
        let fallback = self.scout.remaining(memory).first().copied();
        let mut claimed: Vec<u32> = self.bands.iter().filter_map(|band| band.target).collect();
        let mut done = Vec::new();
        for (index, band) in self.bands.iter_mut().enumerate() {
            let units = units_of(situation, &band.members);
            let Some(center) = centroid(units.iter().map(|unit| position(unit))) else {
                done.push(index);
                continue;
            };
            let ours = health(&units);
            if ours * 100 < band.strength * retreat || Raid::outmatched(kernel, center, ours) {
                band.returning = true;
            }
            if band.returning {
                if units.iter().all(|unit| within(position(unit), memory.home, cells(HOME_CELLS))) {
                    done.push(index);
                } else {
                    let stray: Vec<u32> = units
                        .iter()
                        .filter(|unit| !matches!(unit.order, Some(Some(OrderView::Move { x, y })) if Point::new(x, y) == memory.home))
                        .map(|unit| unit.id)
                        .collect();
                    orders.move_to(&stray, memory.home);
                }
                continue;
            }
            let skirmish = kernel
                .battle
                .foes
                .iter()
                .any(|foe| !foe.structure && foe.weapon.is_some() && within(foe.at, center, cells(DANGER_CELLS)));
            if skirmish {
                let squad = Squad {
                    members: band.members.clone(),
                    trucks: BTreeSet::new(),
                    task: Task::Attack { at: center },
                    home: memory.home,
                };
                kernel.lead(&squad, situation, orders);
                continue;
            }
            let alive =
                band.target.and_then(|id| situation.state.structures.iter().find(|structure| structure.id == id));
            let target = match alive {
                Some(structure) if !covered(situation, site_of(structure)) => Some(structure),
                _ => {
                    band.target = None;
                    None
                }
            };
            let target = target.or_else(|| {
                let pick = pick(prey, kernel, situation, center, &claimed)?;
                band.target = Some(pick);
                claimed.push(pick);
                situation.state.structures.iter().find(|structure| structure.id == pick)
            });
            let ids: Vec<u32> = units.iter().map(|unit| unit.id).collect();
            match target {
                Some(structure) if structure.visible => {
                    let fresh: Vec<u32> = units
                        .iter()
                        .filter(|unit| unit.order != Some(Some(OrderView::Attack { target: structure.id })))
                        .map(|unit| unit.id)
                        .collect();
                    orders.attack(&fresh, structure.id);
                }
                Some(structure) => {
                    let at = site_of(structure);
                    if units.iter().any(
                        |unit| !matches!(unit.order, Some(Some(OrderView::Move { x, y })) if Point::new(x, y) == at),
                    ) {
                        orders.move_to(&ids, at);
                    }
                }
                None => {
                    let lurk = memory
                        .nearest_enemy_core(center)
                        .map(|core| toward(core.center, memory.home, cells(LURK_CELLS)))
                        .or(fallback)
                        .unwrap_or(memory.map_center());
                    if units.iter().all(|unit| crate::situation::idle(unit)) {
                        orders.move_to(&ids, lurk);
                    }
                }
            }
        }
        for index in done.into_iter().rev() {
            let band = self.bands.remove(index);
            self.pool.extend(band.members);
        }
    }

    fn economy(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) {
        let memory = situation.memory;
        let network = &kernel.network;
        let spacing = reach(&memory.rules) - cells(1);
        let factory_spot = toward(memory.home, memory.map_center(), cells(FACTORY_CELLS));
        let mut steps = vec![grow_extractors(network, situation, orders, 2, ORE_REACH_CELLS, spacing)];
        if steps.contains(&Step::Short) {
            return;
        }
        steps.push(keep_near(
            network,
            situation,
            orders,
            StructureKind::Factory,
            factory_spot,
            1,
            cells(FACTORY_CELLS),
        ));
        let turret_spot = toward(memory.home, memory.map_center(), cells(HOME_TURRET_CELLS));
        let turrets = self.params.count("turrets") as usize;
        steps.push(keep_near(
            network,
            situation,
            orders,
            StructureKind::Turret,
            turret_spot,
            turrets,
            cells(HOME_TURRET_CELLS),
        ));
        if steps.contains(&Step::Short) {
            return;
        }
        let want = self.params.count("extractors") as usize;
        steps.push(grow_extractors(network, situation, orders, want, ORE_REACH_CELLS, spacing));
        if !steps.contains(&Step::Short) {
            claim_hubs(network, situation, orders, self.params.count("hubs") as usize, spacing);
        }
    }

    // Why: 《数值调优标准》第 4 节：游骑要占武装单位花费的六成以上，守家的步兵只在不破这条线时才训练。
    fn train(&self, kernel: &Kernel, situation: &Situation, orders: &mut Orders) {
        let rules = &situation.memory.rules;
        let raiders = count_kind(situation, UnitKind::Raider);
        let wanted = self.params.count("squad") * (self.params.count("squads") + 1);
        if !self.scout.done(situation.memory)
            && self.scout.unit.is_none()
            && count_kind(situation, UnitKind::Scout) == 0
            && rules.units[UnitKind::Scout].hp > 0
        {
            train_one(situation, orders, UnitKind::Scout);
        }
        if raiders < wanted {
            train_one(situation, orders, UnitKind::Raider);
        }
        let ledger = &kernel.ledger;
        let raider_spent = ledger.unit_spent(UnitKind::Raider);
        let armed_spent: u32 = [UnitKind::Infantry, UnitKind::Raider, UnitKind::Heavy, UnitKind::Siege]
            .iter()
            .map(|kind| ledger.unit_spent(*kind))
            .sum();
        let infantry_cost = rules.units[UnitKind::Infantry].cost;
        let share_ok = raider_spent * 100 >= (armed_spent + infantry_cost) * RAIDER_SHARE_PCT;
        if share_ok && count_kind(situation, UnitKind::Infantry) < self.params.count("guards") {
            train_one(situation, orders, UnitKind::Infantry);
        }
    }

    fn assign(&mut self, situation: &Situation) {
        self.guard.forget_dead(situation);
        let alive: BTreeSet<u32> = situation.my_units().map(|unit| unit.id).collect();
        self.pool.retain(|id| alive.contains(id));
        for band in &mut self.bands {
            band.members.retain(|id| alive.contains(id));
        }
        let mut busy = taken(&[&self.guard], &[self.scout.unit]);
        busy.extend(self.pool.iter().copied());
        busy.extend(self.bands.iter().flat_map(|band| band.members.iter().copied()));
        for unit in Kernel::recruits(situation, &busy) {
            if unit.kind == UnitKind::Raider {
                self.pool.insert(unit.id);
            } else if armed(situation, unit) {
                self.guard.members.insert(unit.id);
            }
        }
    }
}

impl Strategy for Raid {
    fn start(&mut self, _kernel: &mut Kernel, memory: &MapMemory) {
        self.guard = home_guard(memory);
        self.scout = Scout::new(memory);
    }

    fn plan(&mut self, kernel: &mut Kernel, situation: &mut Situation, orders: &mut Orders) {
        self.assign(situation);
        let mut busy = taken(&[&self.guard], &[self.scout.unit]);
        busy.extend(self.bands.iter().flat_map(|band| band.members.iter().copied()));
        let candidates: Vec<&UnitView> = units_of(situation, &self.pool)
            .into_iter()
            .chain(situation.my_units().filter(|unit| unit.kind == UnitKind::Scout))
            .filter(|unit| !busy.contains(&unit.id))
            .collect();
        let scouting = self.scout.unit;
        self.scout.step(situation, orders, situation.memory.home, &candidates);
        if let Some(id) = self.scout.unit.filter(|id| Some(*id) != scouting) {
            self.pool.remove(&id);
        }
        if let Some(id) = scouting.filter(|id| self.scout.unit != Some(*id))
            && situation.my_units().any(|u| u.id == id && u.kind == UnitKind::Raider)
        {
            self.pool.insert(id);
        }
        self.form(situation);
        self.lead(kernel, situation, orders);
        self.economy(kernel, situation, orders);
        self.train(kernel, situation, orders);
        kernel.lead(&self.guard, situation, orders);
        let home: Vec<&UnitView> = units_of(situation, &self.pool)
            .into_iter()
            .filter(|unit| {
                crate::situation::idle(unit) && !within(position(unit), self.guard.objective(), cells(HOME_CELLS))
            })
            .collect();
        let ids: Vec<u32> = home.iter().map(|unit| unit.id).collect();
        orders.move_to(&ids, self.guard.objective());
        orders.memo(format!("游击切线：在外 {} 队，家里待命游骑 {}", self.bands.len(), self.pool.len()));
        for band in &self.bands {
            if let Some(structure) =
                band.target.and_then(|id| situation.state.structures.iter().find(|structure| structure.id == id))
            {
                orders.mark(site_of(structure), "目标");
            }
        }
    }

    fn conduct(&self, kernel: &Kernel) -> Vec<Conduct> {
        let ledger = &kernel.ledger;
        let armed_spent: u32 = [UnitKind::Infantry, UnitKind::Raider, UnitKind::Heavy, UnitKind::Siege]
            .iter()
            .map(|kind| ledger.unit_spent(*kind))
            .sum();
        let share = ledger.unit_spent(UnitKind::Raider) * 100 >= armed_spent * RAIDER_SHARE_PCT;
        vec![Conduct { rule: RULE_SHARE, kept: share }, Conduct { rule: RULE_CAPTURE, kept: true }]
    }
}
