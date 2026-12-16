use snw_protocol::{Point, StructureKind, UnitKind};

use crate::catalog::{BotInfo, Role};
use crate::geometry::{cells, d2, toward};
use crate::kernel::ledger::Spend;
use crate::kernel::network::{Step, reach};
use crate::kernel::plan::{claim_hubs, grow_extractors, hubs_by_distance, keep_near, mine_near, train_mix, train_one};
use crate::kernel::scout::Scout;
use crate::kernel::squad::{Squad, Task};
use crate::kernel::{Kernel, Level, armed};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::{Situation, site_of};
use crate::styles::{Strategy, Styled, count_kind, guard_spot, home_guard, taken, threat_at_home};
use crate::{Bot, Conduct, driver::Driver};

// Why: 《数值调优标准》第 4 节：B0 任何一类花费不超过总花费的六成；总花费很小时占比没有意义，先放过前几笔。
const CAP_PCT: u32 = 60;
const CAP_FLOOR: u32 = 600;
const ORE_REACH_CELLS: i32 = 90;
const FIRST_EXTRACTORS: usize = 3;
const RALLY_CELLS: i32 = 22;
const RALLY_RADIUS_CELLS: i32 = 34;
const FACTORY_CELLS: i32 = 12;
const CORE_TURRET_CELLS: i32 = 10;
const HUB_TURRET_CELLS: i32 = 8;
const REINFORCE_VALUE: u32 = 100;
const RETREAT_DIVISOR: u32 = 3;
const DEPART_CARGO: u32 = 300;

const PARAMS: &[ParamSpec] = &[
    ParamSpec {
        name: "eco_pct",
        default: 40,
        min: 20,
        max: 60,
        help: "经济（中继塔、采集站、枢纽站）占总花费的目标百分比",
    },
    ParamSpec {
        name: "defense_pct", default: 15, min: 0, max: 40, help: "防守建筑占总花费的目标百分比；其余是部队"
    },
    ParamSpec { name: "hubs", default: 2, min: 0, max: 3, help: "要占的枢纽数" },
    ParamSpec { name: "factory_s", default: 60, min: 0, max: 600, help: "最早在第几秒造兵工厂" },
    ParamSpec { name: "heavy_pct", default: 20, min: 0, max: 60, help: "重甲占部队人口的百分比" },
    ParamSpec { name: "siege_pct", default: 14, min: 0, max: 40, help: "攻城炮占部队人口的百分比" },
    ParamSpec { name: "raider_pct", default: 12, min: 0, max: 40, help: "游骑占部队人口的百分比" },
    ParamSpec { name: "attack_pop", default: 22, min: 8, max: 120, help: "主力的人口达到这个数才出击" },
    ParamSpec { name: "guard_pop", default: 4, min: 0, max: 30, help: "留在家里守的人口" },
    ParamSpec {
        name: "spacing_pct", default: 80, min: 50, max: 100, help: "中继塔间距占连线上限的百分比"
    },
    ParamSpec {
        name: "redundancy", default: 1, min: 0, max: 1, help: "1 表示给价值大的割点加一条备份线路"
    },
    ParamSpec { name: "trucks", default: 1, min: 0, max: 3, help: "主力出击时带的补给车数" },
];

const RULE: &str = "任何一类花费（经济、防守建筑、部队）不超过总花费的六成";

pub const INFO: BotInfo = BotInfo {
    name: "b0_balanced",
    title: "稳健均衡",
    role: Role::Benchmark { code: "B0", constraint: RULE },
    style: "经济、防守、兵力按固定比例推进，看对手调整",
    purpose: "流派基准组：调数值时代表稳健均衡，也是稳健陪练的底子",
    behavior: "按参数给定的比例在经济、防守建筑和部队之间分配花费：铺采集站和近处的枢纽，核心和枢纽旁放炮塔，给价值大的割点加备份线路；核心和兵工厂训练步兵、游骑、重甲、攻城炮混编，留一部分守家，主力攒够人口后带补给车出击，先拆对手已知的离集结点最近的枢纽站，没有已知的枢纽站时打最近的敌方核心，打残了就撤回。家里来敌时主力回防。",
    weakness: "每样都做、每样都不极致，主力出击时家里只有少量守军。",
    counter: "等它的主力出门后，用游骑绕过去打它的割点和采集站。",
    params: PARAMS,
};

pub struct Balanced {
    params: Params,
    guard: Squad,
    army: Squad,
    scout: Scout,
    rally: Point,
    attacking: bool,
    target: Option<u32>,
}

pub fn build(params: Params, level: Level) -> Box<dyn Bot> {
    let placeholder = Squad::new(Task::Guard { at: Point::new(0, 0), radius: 0 }, Point::new(0, 0));
    let strategy = Balanced {
        params,
        guard: placeholder.clone(),
        army: placeholder,
        scout: Scout::default(),
        rally: Point::new(0, 0),
        attacking: false,
        target: None,
    };
    Driver::boxed(Styled::new(Kernel::new(level), strategy))
}

impl Balanced {
    fn affordable(&self, kernel: &Kernel, spend: Spend, cost: u32) -> bool {
        !kernel.ledger.would_exceed(spend, cost, CAP_PCT, CAP_FLOOR)
    }

    fn targets(&self) -> [(Spend, u32); 3] {
        let eco = self.params.count("eco_pct");
        let defense = self.params.count("defense_pct");
        [(Spend::Economy, eco), (Spend::Defense, defense), (Spend::Army, 100u32.saturating_sub(eco + defense))]
    }

    fn economy(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) -> Step {
        let rules = &situation.memory.rules;
        if !self.affordable(kernel, Spend::Economy, rules.structures[StructureKind::Hubstation].cost.unwrap_or(0)) {
            return Step::Stuck;
        }
        let spacing = reach(rules) * self.params.count("spacing_pct") as i32 / 100;
        let first = grow_extractors(&kernel.network, situation, orders, FIRST_EXTRACTORS, ORE_REACH_CELLS, spacing);
        if first != Step::Arrived && first != Step::Stuck {
            return first;
        }
        let hubs = claim_hubs(&kernel.network, situation, orders, self.params.count("hubs") as usize, spacing);
        if hubs != Step::Arrived && hubs != Step::Stuck {
            return hubs;
        }
        grow_extractors(&kernel.network, situation, orders, usize::MAX, ORE_REACH_CELLS, spacing)
    }

    fn defense(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) -> Step {
        let memory = situation.memory;
        let cost = memory.rules.structures[StructureKind::Turret].cost.unwrap_or(0);
        if !self.affordable(kernel, Spend::Defense, cost) {
            return Step::Stuck;
        }
        let core_spot = toward(memory.home, memory.map_center(), cells(CORE_TURRET_CELLS));
        let step = keep_near(
            &kernel.network,
            situation,
            orders,
            StructureKind::Turret,
            core_spot,
            1,
            cells(CORE_TURRET_CELLS),
        );
        if step != Step::Arrived {
            return step;
        }
        let me = memory.me;
        let held: Vec<Point> = hubs_by_distance(situation)
            .into_iter()
            .filter(|hub| {
                situation.my_structures().any(|structure| site_of(structure) == *hub && structure.owner == me)
            })
            .collect();
        for hub in held {
            if mine_near(situation, StructureKind::Turret, hub, cells(HUB_TURRET_CELLS + 4)) == 0 {
                let spot = toward(hub, memory.map_center(), cells(HUB_TURRET_CELLS));
                return keep_near(
                    &kernel.network,
                    situation,
                    orders,
                    StructureKind::Turret,
                    spot,
                    1,
                    cells(HUB_TURRET_CELLS),
                );
            }
        }
        if self.params.count("redundancy") == 1 {
            return kernel.network.reinforce(situation, orders, &kernel.own_grid, REINFORCE_VALUE);
        }
        Step::Arrived
    }

    fn army(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) -> Step {
        let memory = situation.memory;
        let rules = &memory.rules;
        let factory_cost = rules.structures[StructureKind::Factory].cost.unwrap_or(0);
        let wants_factory = situation.state.time_ms >= self.params.count("factory_s") * 1000;
        if wants_factory && self.affordable(kernel, Spend::Army, factory_cost) {
            let spot = toward(memory.home, memory.map_center(), cells(FACTORY_CELLS));
            let step =
                keep_near(&kernel.network, situation, orders, StructureKind::Factory, spot, 1, cells(FACTORY_CELLS));
            if step != Step::Arrived && step != Step::Stuck {
                return step;
            }
        }
        if !self.affordable(kernel, Spend::Army, rules.units[UnitKind::Heavy].cost) {
            return Step::Stuck;
        }
        let trucks = self.params.count("trucks");
        if self.army.pop(situation) * 2 >= self.params.count("attack_pop")
            && count_kind(situation, UnitKind::Truck) < trucks
            && train_one(situation, orders, UnitKind::Truck)
        {
            return Step::Ordered(memory.home);
        }
        let heavy = self.params.count("heavy_pct");
        let siege = self.params.count("siege_pct");
        let raider = self.params.count("raider_pct");
        let infantry = 100u32.saturating_sub(heavy + siege + raider);
        let mix = [
            (UnitKind::Infantry, infantry),
            (UnitKind::Heavy, heavy),
            (UnitKind::Siege, siege),
            (UnitKind::Raider, raider),
        ];
        train_mix(situation, orders, &mix)
    }

    fn spend(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) {
        let mut order = self.targets();
        order.sort_by_key(|(spend, target)| {
            let share = kernel.ledger.share_pct(*spend) as i64;
            (share - i64::from(*target), *spend)
        });
        for (spend, _) in order {
            let step = match spend {
                Spend::Economy => self.economy(kernel, situation, orders),
                Spend::Defense => self.defense(kernel, situation, orders),
                Spend::Army => self.army(kernel, situation, orders),
            };
            if step == Step::Short {
                return;
            }
        }
    }

    fn assign(&mut self, situation: &Situation) {
        self.guard.forget_dead(situation);
        self.army.forget_dead(situation);
        let busy = taken(&[&self.guard, &self.army], &[self.scout.unit]);
        let trucks = self.params.count("trucks") as usize;
        for unit in Kernel::recruits(situation, &busy) {
            if armed(situation, unit) {
                if self.guard.pop(situation) < self.params.count("guard_pop") {
                    self.guard.members.insert(unit.id);
                } else {
                    self.army.members.insert(unit.id);
                }
            } else if unit.kind == UnitKind::Truck && self.army.trucks.len() < trucks {
                self.army.trucks.insert(unit.id);
            }
        }
    }

    // Why: 胜利点来自枢纽站，拆掉对手的枢纽站比打核心更直接地改变胜负；目标拆掉之前不换，免得主力在两个目标之间来回走。
    fn objective(&mut self, situation: &Situation) -> Option<Point> {
        let memory = situation.memory;
        let hubstations: Vec<&snw_protocol::StructureView> = situation
            .state
            .structures
            .iter()
            .filter(|structure| {
                structure.team != memory.team && structure.built && structure.kind == StructureKind::Hubstation
            })
            .collect();
        let kept = self.target.and_then(|id| hubstations.iter().find(|structure| structure.id == id));
        let chosen = kept
            .or_else(|| hubstations.iter().min_by_key(|structure| (d2(site_of(structure), self.rally), structure.id)));
        self.target = chosen.map(|structure| structure.id);
        chosen
            .map(|structure| site_of(structure))
            .or_else(|| memory.nearest_enemy_core(memory.home).map(|core| core.center))
    }

    fn command(&mut self, kernel: &Kernel, situation: &Situation) {
        let threat = threat_at_home(kernel, situation);
        let pop = self.army.pop(situation);
        let attack_pop = self.params.count("attack_pop");
        let loaded = self.army.trucks.is_empty()
            || self.army.truck_units(situation).iter().all(|truck| truck.cargo.unwrap_or(0) >= DEPART_CARGO);
        let target = self.objective(situation);
        if self.attacking && (pop * RETREAT_DIVISOR < attack_pop || target.is_none() || threat.is_some()) {
            self.attacking = false;
        } else if !self.attacking && pop >= attack_pop && loaded && threat.is_none() && target.is_some() {
            self.attacking = true;
        }
        self.army.task = match (self.attacking, target) {
            (true, Some(at)) => Task::Attack { at },
            _ => match threat {
                Some(at) => Task::Attack { at },
                None => Task::Guard { at: self.rally, radius: cells(RALLY_RADIUS_CELLS) },
            },
        };
    }
}

impl Strategy for Balanced {
    fn start(&mut self, _kernel: &mut Kernel, memory: &MapMemory) {
        self.rally = toward(memory.home, memory.map_center(), cells(RALLY_CELLS));
        self.guard = home_guard(memory);
        self.army = Squad::new(Task::Guard { at: self.rally, radius: cells(RALLY_RADIUS_CELLS) }, guard_spot(memory));
        self.scout = Scout::new(memory);
    }

    fn plan(&mut self, kernel: &mut Kernel, situation: &mut Situation, orders: &mut Orders) {
        let busy = taken(&[&self.guard, &self.army], &[self.scout.unit]);
        let free: Vec<&snw_protocol::UnitView> =
            Kernel::recruits(situation, &busy).into_iter().filter(|unit| armed(situation, unit)).collect();
        self.scout.step(situation, orders, self.rally, &free);
        self.assign(situation);
        self.command(kernel, situation);
        self.spend(kernel, situation, orders);
        kernel.lead(&self.guard, situation, orders);
        kernel.lead(&self.army, situation, orders);
        orders.memo(format!(
            "稳健均衡：主力人口 {}/{}{}，花费 经济 {}% 防守 {}% 部队 {}%",
            self.army.pop(situation),
            self.params.count("attack_pop"),
            if self.attacking { "，出击中" } else { "" },
            kernel.ledger.share_pct(Spend::Economy),
            kernel.ledger.share_pct(Spend::Defense),
            kernel.ledger.share_pct(Spend::Army),
        ));
        orders.mark(self.army.objective(), "主力");
    }

    fn conduct(&self, kernel: &Kernel) -> Vec<Conduct> {
        let total = kernel.ledger.total();
        let within_cap =
            total <= CAP_FLOOR || Spend::ALL.iter().all(|spend| kernel.ledger.share_pct(*spend) <= CAP_PCT);
        vec![Conduct { rule: RULE, kept: within_cap }]
    }
}
