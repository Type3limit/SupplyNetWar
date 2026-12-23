use snw_protocol::{Point, StructureKind, UnitKind};

use crate::catalog::{BotInfo, Role};
use crate::geometry::{cells, toward, within};
use crate::kernel::network::{Step, reach};
use crate::kernel::plan::{
    claim_hubs, count_mine, direct_extractor, grow_extractors, keep_costly, keep_factories, keep_near, rear, staging,
    train_mix,
};
use crate::kernel::scout::Scout;
use crate::kernel::squad::{Squad, Task};
use crate::kernel::{Kernel, Level};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::{Situation, position};
use crate::styles::{Strategy, Styled, count_kind, enlist, taken};
use crate::{Bot, Conduct, driver::Driver};

const RALLY_CELLS: i32 = 10;
const RALLY_RADIUS_CELLS: i32 = 30;
const STAGING_MARGIN_CELLS: i32 = 6;
const ARRIVED_CELLS: i32 = 8;
const REGROUP_WAIT_MS: u32 = 15_000;
const SPENT_DIVISOR: u32 = 4;
const LATER_REACH_CELLS: i32 = 90;
const FACTORY_CELLS: i32 = 12;
const REAR_CELLS: i32 = 8;
const AIRFIELD_TARGETS: usize = 3;
const BEFORE_HUBS: usize = 3;

const PARAMS: &[ParamSpec] = &[
    ParamSpec { name: "wave", default: 37, min: 6, max: 60, help: "第一波进攻的人口" },
    ParamSpec { name: "followup", default: 15, min: 4, max: 60, help: "之后每一波进攻的人口" },
    ParamSpec { name: "raider_pct", default: 12, min: 0, max: 60, help: "游骑占进攻部队人口的百分比" },
    ParamSpec { name: "heavy_pct", default: 35, min: 0, max: 60, help: "重甲占进攻部队人口的百分比" },
    ParamSpec { name: "siege_pct", default: 22, min: 0, max: 40, help: "攻城炮占进攻部队人口的百分比" },
    ParamSpec {
        name: "factory",
        default: 1,
        min: 0,
        max: 2,
        help: "第一波之前造兵工厂：0 不造，1 造一座，2 钱多时接着造",
    },
    ParamSpec {
        name: "extractors", default: 3, min: 0, max: 3, help: "第一波之前在核心旁直接盖的采集站数"
    },
    ParamSpec {
        name: "later_extractors", default: 5, min: 0, max: 12, help: "第一波出发后采集站的目标数"
    },
    ParamSpec { name: "later_hubs", default: 4, min: 0, max: 4, help: "第一波出发后要占的枢纽数" },
    ParamSpec { name: "trucks", default: 1, min: 1, max: 3, help: "每一波带的补给车数" },
    ParamSpec { name: "depart_cargo", default: 354, min: 100, max: 600, help: "补给车装到这么多货才出发" },
    ParamSpec {
        name: "regroup_pct", default: 80, min: 50, max: 100, help: "到了重整点的人数达到这个百分比才强攻"
    },
];

const RULE_ECONOMY: &str = "第一波进攻出发前不建采集站以外的经济建筑";
const RULE_TARGET: &str = "以拆核心为目标";

pub const INFO: BotInfo = BotInfo {
    name: "b1_rush",
    title: "快攻斩首",
    role: Role::Benchmark {
        code: "B1", constraint: "第一波进攻出发前不建采集站以外的经济建筑；以拆核心为目标"
    },
    style: "尽早出兵，直奔敌方核心",
    purpose: "流派基准组：调数值时代表快攻斩首",
    behavior: "开局只在核心旁直接盖少量采集站，核心和兵工厂连续出兵，凑够一波后带着装满货的补给车开到敌方核心射程外重整，人到齐了强攻核心。部队在外时新兵在家集结，凑够一组再一起去增援；一波打残就退回集结点，和新兵合成下一波。第一波出发后才铺中继塔扩采集站、占枢纽，供后续的波次。",
    weakness: "前期没有防守建筑，经济起步慢；第一波被挡住后要等很久才有下一波。",
    counter: "早早占住三个枢纽，赶在它拆掉核心之前拿够分，隘口图上最灵。固守 b3_hold 就是这个打法。",
    params: PARAMS,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Gather,
    March { core: u32, staging: Point, since: Option<u32> },
    Assault { core: u32 },
}

pub struct Rush {
    params: Params,
    rally: Point,
    wave: Squad,
    reserve: Squad,
    scout: Scout,
    phase: Phase,
    waves: u32,
    early_network: Option<u32>,
}

pub fn build(params: Params, level: Level) -> Box<dyn Bot> {
    let strategy = Rush {
        params,
        rally: Point::new(0, 0),
        wave: Squad::new(Task::Guard { at: Point::new(0, 0), radius: 0 }, Point::new(0, 0)),
        reserve: Squad::new(Task::Guard { at: Point::new(0, 0), radius: 0 }, Point::new(0, 0)),
        scout: Scout::default(),
        phase: Phase::Gather,
        waves: 0,
        early_network: None,
    };
    Driver::boxed(Styled::new(Kernel::new(level), strategy))
}

impl Rush {
    fn wave_size(&self) -> u32 {
        if self.waves == 0 { self.params.count("wave") } else { self.params.count("followup") }
    }

    fn gather_task(&self) -> Task {
        Task::Guard { at: self.rally, radius: cells(RALLY_RADIUS_CELLS) }
    }

    fn economy(&mut self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) {
        if self.waves == 0 {
            if count_mine(situation, StructureKind::Extractor) < self.params.count("extractors") as usize {
                direct_extractor(&kernel.network, situation, orders);
            }
            let spot = toward(situation.memory.home, situation.memory.map_center(), cells(FACTORY_CELLS));
            let radius = cells(FACTORY_CELLS);
            match self.params.count("factory") {
                0 => Step::Stuck,
                1 => keep_near(&kernel.network, situation, orders, StructureKind::Factory, spot, 1, radius),
                _ => keep_factories(&kernel.network, situation, orders, spot, radius),
            };
            return;
        }
        // Why: 第一波没拆掉核心，对手就能靠枢纽的分数拖赢；采集站够用以后先占枢纽，再接着扩。
        let spacing = reach(&situation.memory.rules) - cells(1);
        let want = self.params.count("later_extractors") as usize;
        let hubs = self.params.count("later_hubs") as usize;
        let grow = |situation: &mut Situation, orders: &mut Orders, want| {
            grow_extractors(&kernel.network, situation, orders, want, LATER_REACH_CELLS, spacing)
        };
        if grow(situation, orders, want.min(BEFORE_HUBS)) != Step::Short
            && claim_hubs(&kernel.network, situation, orders, hubs, spacing) != Step::Short
            && grow(situation, orders, want) != Step::Short
        {
            let spot = toward(situation.memory.home, situation.memory.map_center(), cells(FACTORY_CELLS));
            keep_factories(&kernel.network, situation, orders, spot, cells(FACTORY_CELLS));
            if kernel.intel.count(UnitKind::Heavy) >= AIRFIELD_TARGETS {
                let spot = rear(situation.memory, cells(REAR_CELLS));
                let radius = cells(REAR_CELLS + 4);
                keep_costly(&kernel.network, situation, orders, StructureKind::Airfield, spot, radius);
            }
        }
    }

    fn train(&self, kernel: &Kernel, situation: &Situation, orders: &mut Orders) {
        let raider = self.params.count("raider_pct");
        let heavy = self.params.count("heavy_pct");
        let siege = self.params.count("siege_pct");
        let infantry = 100u32.saturating_sub(raider + heavy + siege);
        let gathering = if self.phase == Phase::Gather { &self.wave } else { &self.reserve };
        if gathering.pop(situation) < self.wave_size() {
            let sapper = if situation.memory.rules.units[UnitKind::Sapper].weapon().is_some() && heavy + raider > 0 {
                infantry.min(12)
            } else {
                0
            };
            let mix = [
                (UnitKind::Infantry, infantry - sapper),
                (UnitKind::Raider, raider),
                (UnitKind::Heavy, heavy),
                (UnitKind::Siege, siege),
                (UnitKind::Sapper, sapper),
            ];
            let flying = count_mine(situation, StructureKind::Airfield) > 0;
            let mix = kernel.intel.answer(&situation.memory.rules, &mix, flying);
            if train_mix(situation, orders, &mix) == Step::Short || !orders.is_empty() {
                return;
            }
        }
        if count_kind(situation, UnitKind::Truck) < self.params.count("trucks") {
            crate::kernel::plan::train_one(situation, orders, UnitKind::Truck);
        }
    }

    fn loaded(&self, situation: &Situation) -> bool {
        let trucks = self.wave.truck_units(situation);
        trucks.len() as u32 >= self.params.count("trucks")
            && trucks.iter().all(|truck| truck.cargo.unwrap_or(0) >= self.params.count("depart_cargo"))
    }

    fn spent(&self, situation: &Situation) -> bool {
        let able = self.wave.units(situation).iter().filter(|unit| !unit.starved).count() as u32;
        able < (self.wave_size() / SPENT_DIVISOR).max(1)
    }

    fn staging_for(&self, situation: &Situation, target: Point, from: Point) -> Point {
        let core = &situation.memory.rules.structures[StructureKind::Core];
        let reach = core.range.unwrap_or(0) as i32 + core.half_extent() + cells(STAGING_MARGIN_CELLS);
        staging(situation.memory, target, from, reach)
    }

    fn advance(&mut self, situation: &Situation) {
        let memory = situation.memory;
        self.phase = match self.phase {
            Phase::Gather => {
                let ready = self.wave.pop(situation) >= self.wave_size() && self.loaded(situation);
                match memory.nearest_enemy_core(memory.home) {
                    Some(core) if ready => {
                        if self.waves == 0 {
                            let built =
                                |kind| situation.my_structures().filter(|structure| structure.kind == kind).count();
                            self.early_network =
                                Some((built(StructureKind::Relay) + built(StructureKind::Hubstation)) as u32);
                        }
                        self.waves += 1;
                        Phase::March {
                            core: core.id,
                            staging: self.staging_for(situation, core.center, self.rally),
                            since: None,
                        }
                    }
                    _ => Phase::Gather,
                }
            }
            Phase::March { core, staging, since } => {
                let units = self.wave.units(situation);
                let arrived = units.iter().filter(|unit| within(position(unit), staging, cells(ARRIVED_CELLS))).count();
                let now = situation.state.time_ms;
                let since = since.or((arrived > 0).then_some(now));
                let enough = arrived as u32 * 100 >= units.len() as u32 * self.params.count("regroup_pct");
                if memory.enemy_core(core).is_none() {
                    self.retarget(situation)
                } else if enough || since.is_some_and(|start| now >= start + REGROUP_WAIT_MS) {
                    Phase::Assault { core }
                } else {
                    Phase::March { core, staging, since }
                }
            }
            Phase::Assault { core } => {
                if memory.enemy_core(core).is_none() {
                    self.retarget(situation)
                } else {
                    Phase::Assault { core }
                }
            }
        };
        if self.phase != Phase::Gather && self.spent(situation) {
            self.phase = Phase::Gather;
        }
        self.wave.task = match self.phase {
            Phase::Gather => self.gather_task(),
            Phase::March { staging, .. } => Task::Attack { at: staging },
            Phase::Assault { core } => {
                Task::Attack { at: memory.enemy_core(core).map_or(self.rally, |found| found.center) }
            }
        };
    }

    fn retarget(&self, situation: &Situation) -> Phase {
        let from = self.wave.center(situation).unwrap_or(self.rally);
        match situation.memory.nearest_enemy_core(from) {
            Some(next) => {
                Phase::March { core: next.id, staging: self.staging_for(situation, next.center, from), since: None }
            }
            None => Phase::Gather,
        }
    }
}

impl Strategy for Rush {
    fn start(&mut self, _kernel: &mut Kernel, memory: &MapMemory) {
        self.rally = toward(memory.home, memory.map_center(), cells(RALLY_CELLS));
        self.wave = Squad::new(self.gather_task(), self.rally);
        self.reserve = self.wave.clone();
        self.scout = Scout::new(memory);
    }

    fn plan(&mut self, kernel: &mut Kernel, situation: &mut Situation, orders: &mut Orders) {
        self.wave.forget_dead(situation);
        self.reserve.forget_dead(situation);
        // Why: 新兵一个一个跟过去，只会一个一个送掉；凑够一组再去和前面的会合。
        if self.phase == Phase::Gather || self.reserve.pop(situation) >= self.params.count("followup") {
            self.wave.members.append(&mut self.reserve.members);
            self.wave.trucks.append(&mut self.reserve.trucks);
        }
        let busy = taken(&[&self.wave, &self.reserve], &[self.scout.unit]);
        let free: Vec<&snw_protocol::UnitView> = Kernel::recruits(situation, &busy)
            .into_iter()
            .filter(|unit| crate::kernel::armed(situation, unit))
            .collect();
        self.scout.step(situation, orders, self.rally, &free);
        let busy = taken(&[&self.wave, &self.reserve], &[self.scout.unit]);
        let trucks = self.params.count("trucks") as usize;
        let gathering = if self.phase == Phase::Gather { &mut self.wave } else { &mut self.reserve };
        enlist(situation, gathering, &busy, trucks);
        self.advance(situation);
        self.economy(kernel, situation, orders);
        self.train(kernel, situation, orders);
        if self.phase == Phase::Gather {
            super::tactics::claim(situation, orders);
            if self.waves > 0 {
                super::tactics::occupy(situation, orders);
            }
        }
        super::tactics::capture(kernel, situation, orders);
        if let Some(core) = situation.memory.nearest_enemy_core(self.rally) {
            kernel.crossing.plan(situation, orders, self.rally, core.center);
        }
        kernel.lead(&self.wave, situation, orders);
        kernel.lead(&self.reserve, situation, orders);
        let memo = match self.phase {
            Phase::Gather => {
                format!("第 {} 波集结，人口 {}/{}", self.waves + 1, self.wave.pop(situation), self.wave_size())
            }
            Phase::March { .. } => format!("第 {} 波出发，直奔核心", self.waves),
            Phase::Assault { .. } => format!("第 {} 波强攻核心", self.waves),
        };
        orders.memo(memo);
        orders.mark(self.wave.objective(), if self.phase == Phase::Gather { "集结" } else { "直取核心" });
    }

    // Why: 行为约束 RULE_ECONOMY：第一波出发前不建中继塔。
    fn braces(&self) -> bool {
        self.waves > 0
    }

    fn conduct(&self, kernel: &Kernel) -> Vec<Conduct> {
        let early = self.early_network.unwrap_or_else(|| {
            kernel.ledger.built(StructureKind::Relay) + kernel.ledger.built(StructureKind::Hubstation)
        });
        vec![Conduct { rule: RULE_ECONOMY, kept: early == 0 }, Conduct { rule: RULE_TARGET, kept: true }]
    }
}
