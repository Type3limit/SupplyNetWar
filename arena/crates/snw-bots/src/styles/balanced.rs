use snw_protocol::{Point, StructureKind, UnitKind};

use crate::catalog::{BotInfo, Role};
use crate::geometry::{cells, d2, toward};
use crate::kernel::ledger::Spend;
use crate::kernel::network::{Step, reach};
use crate::kernel::plan::{
    claim_hubs, count_mine, grow_extractors, hubs_held, keep_costly, keep_factories, keep_towers, rear, towers_near,
    train_mix, train_one,
};
use crate::kernel::scout::Scout;
use crate::kernel::squad::{Squad, Task};
use crate::kernel::strike::keep_silos;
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
const REAR_CELLS: i32 = 8;
const SCOUT_MS: u32 = 90_000;
const BRIDGE_MS: u32 = 120_000;
const AIRFIELD_TARGETS: usize = 3;
const GARRISON_SHARE: usize = 4;

const PARAMS: &[ParamSpec] = &[
    ParamSpec {
        name: "eco_pct",
        default: 44,
        min: 20,
        max: 60,
        help: "经济（中继塔、采集站、枢纽站）占总花费的目标百分比",
    },
    ParamSpec {
        name: "defense_pct", default: 21, min: 0, max: 40, help: "防守建筑占总花费的目标百分比；其余是部队"
    },
    ParamSpec { name: "hubs", default: 2, min: 0, max: 3, help: "要占的枢纽数" },
    ParamSpec { name: "factory_s", default: 115, min: 0, max: 600, help: "最早在第几秒造兵工厂" },
    ParamSpec { name: "heavy_pct", default: 12, min: 0, max: 60, help: "重甲占部队人口的百分比" },
    ParamSpec { name: "siege_pct", default: 26, min: 0, max: 40, help: "攻城炮占部队人口的百分比" },
    ParamSpec { name: "raider_pct", default: 18, min: 0, max: 40, help: "游骑占部队人口的百分比" },
    ParamSpec { name: "attack_pop", default: 16, min: 8, max: 120, help: "主力的人口达到这个数才出击" },
    ParamSpec { name: "guard_pop", default: 1, min: 0, max: 30, help: "留在家里守的人口" },
    ParamSpec {
        name: "spacing_pct", default: 78, min: 50, max: 100, help: "中继塔间距占连线上限的百分比"
    },
    ParamSpec {
        name: "redundancy", default: 0, min: 0, max: 1, help: "1 表示给价值大的割点加一条备份线路"
    },
    ParamSpec { name: "trucks", default: 1, min: 0, max: 3, help: "主力出击时带的补给车数" },
    ParamSpec {
        name: "airfield_s", default: 99, min: 0, max: 1200, help: "最早在第几秒造机场，0 表示不造"
    },
    ParamSpec {
        name: "silo_s", default: 300, min: 0, max: 1200, help: "最早在第几秒造发射井，0 表示不造"
    },
];

const RULE: &str = "任何一类花费（经济、防守建筑、部队）不超过总花费的六成";

pub const INFO: BotInfo = BotInfo {
    name: "b0_balanced",
    title: "稳健均衡",
    role: Role::Benchmark { code: "B0", constraint: RULE },
    style: "经济、防守、兵力按固定比例推进，看对手调整，后期造机场和发射井",
    purpose: "流派基准组：调数值时代表稳健均衡，也是稳健陪练的底子",
    behavior: "按参数给定的比例在经济、防守建筑和部队之间分配花费：铺采集站和近处的枢纽，核心和枢纽旁放炮塔，给价值大的割点加备份线路；核心和兵工厂训练步兵、游骑、重甲、攻城炮混编，留一部分守家，主力攒够人口后带补给车出击，先拆对手已知的离集结点最近的枢纽站，没有已知的枢纽站时打最近的敌方核心，打残了就撤回。家里来敌时主力回防；对手的兵多出一截时先补塔和兵，扩张往后放。",
    weakness: "每样都做、每样都不极致，主力出击时家里只有少量守军。",
    counter: "趁它还在扩张，攒一大波步兵、重甲和攻城炮压过去，打残它再占枢纽，开阔图上最灵。快攻 b1_rush 就是这个打法。",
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
    fn due(&self, param: &str, situation: &Situation) -> bool {
        let seconds = self.params.count(param);
        seconds > 0 && situation.state.time_ms >= seconds * 1000
    }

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
        let tower = kernel.intel.tower(&memory.rules);
        let cost = |kind: StructureKind| memory.rules.structures[kind].cost.unwrap_or(0);
        if !self.affordable(kernel, Spend::Defense, cost(tower)) {
            return Step::Stuck;
        }
        let core_spot = toward(memory.home, memory.map_center(), cells(CORE_TURRET_CELLS));
        let count = kernel.intel.bulwark(situation).max(1);
        let step = keep_towers(&kernel.network, situation, orders, tower, core_spot, count, cells(CORE_TURRET_CELLS));
        if step != Step::Arrived {
            return step;
        }
        for hub in hubs_held(situation) {
            if towers_near(situation, hub, cells(HUB_TURRET_CELLS + 4)) == 0 {
                let spot = toward(hub, memory.map_center(), cells(HUB_TURRET_CELLS));
                return keep_towers(&kernel.network, situation, orders, tower, spot, 1, cells(HUB_TURRET_CELLS));
            }
        }
        if self.due("silo_s", situation) && self.affordable(kernel, Spend::Defense, cost(StructureKind::Silo)) {
            let spot = rear(memory, cells(REAR_CELLS));
            let step = keep_silos(kernel, situation, orders, spot, cells(REAR_CELLS + 4));
            if step == Step::Short {
                return step;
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
            let step = keep_factories(&kernel.network, situation, orders, spot, cells(FACTORY_CELLS));
            if step != Step::Arrived && step != Step::Stuck {
                return step;
            }
        }
        if !self.affordable(kernel, Spend::Army, rules.units[UnitKind::Heavy].cost) {
            return Step::Stuck;
        }
        if situation.state.time_ms >= SCOUT_MS {
            self.scout.recruit(situation, orders);
        }
        let intel = &kernel.intel;
        let armor = intel.count(UnitKind::Heavy) + intel.count(UnitKind::Siege) >= AIRFIELD_TARGETS;
        let early = armor && self.params.count("airfield_s") > 0;
        if (early || self.due("airfield_s", situation)) && count_mine(situation, StructureKind::Factory) > 0 {
            let spot = rear(memory, cells(REAR_CELLS));
            let radius = cells(REAR_CELLS + 4);
            let step = keep_costly(&kernel.network, situation, orders, StructureKind::Airfield, spot, radius);
            if step == Step::Short {
                return step;
            }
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
        let flying = count_mine(situation, StructureKind::Airfield) > 0;
        train_mix(situation, orders, &kernel.intel.answer(rules, &mix, flying))
    }

    fn spend(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) {
        let mut order = self.targets();
        let outnumbered = kernel.intel.bulwark(situation) > 1;
        order.sort_by_key(|(spend, target)| {
            let share = kernel.ledger.share_pct(*spend) as i64;
            // Why: 对手的兵比自己多一截时先补塔、再补兵，铺线和占枢纽往后放；经济铺得再开，核心没了也白搭。
            let urgent = match spend {
                Spend::Defense => 0,
                Spend::Army => 1,
                Spend::Economy => 2,
            };
            (if outnumbered { urgent } else { 0 }, share - i64::from(*target), *spend)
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
    // 发射井每隔两分半就能炸掉一片，见到就先拆它。
    fn objective(&mut self, situation: &Situation) -> Option<Point> {
        let memory = situation.memory;
        let chosen = situation
            .enemy_structures()
            .filter(|s| s.built && matches!(s.kind, StructureKind::Hubstation | StructureKind::Silo))
            .min_by_key(|s| {
                (s.kind != StructureKind::Silo, Some(s.id) != self.target, d2(site_of(s), self.rally), s.id)
            });
        self.target = chosen.map(|structure| structure.id);
        chosen.map(site_of).or_else(|| memory.nearest_enemy_core(memory.home).map(|core| core.center))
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
        if let Some(target) = self.objective(situation).filter(|_| situation.state.time_ms >= BRIDGE_MS) {
            kernel.crossing.plan(situation, orders, self.rally, target);
        }
        super::tactics::claim(situation, orders);
        super::tactics::capture(kernel, situation, orders);
        let infantry = situation.my_units_of(UnitKind::Infantry).count();
        super::tactics::garrison(situation, orders, &hubs_held(situation), infantry / GARRISON_SHARE);
        kernel.lead(&self.guard, situation, orders);
        kernel.lead(&self.army, situation, orders);
        let prey = situation.enemy_structures().find(|s| Some(s.id) == self.target).map(|s| s.kind);
        orders.memo(match prey {
            _ if threat_at_home(kernel, situation).is_some() => "敌军打到家门口，主力回防".to_owned(),
            Some(StructureKind::Silo) if self.attacking => "主力出击，先拆发射井".to_owned(),
            Some(_) if self.attacking => "主力出击，去拔枢纽站".to_owned(),
            None if self.attacking => "主力出击，直取核心".to_owned(),
            _ if kernel.intel.bulwark(situation) > 1 => "对手的兵比我多，先补防御塔".to_owned(),
            _ => format!("占枢纽、攒主力，人口 {}/{}", self.army.pop(situation), self.params.count("attack_pop")),
        });
        orders.mark(self.army.objective(), if self.attacking { "主力出击" } else { "主力集结" });
    }

    fn conduct(&self, kernel: &Kernel) -> Vec<Conduct> {
        let total = kernel.ledger.total();
        let within_cap =
            total <= CAP_FLOOR || Spend::ALL.iter().all(|spend| kernel.ledger.share_pct(*spend) <= CAP_PCT);
        vec![Conduct { rule: RULE, kept: within_cap }]
    }
}
