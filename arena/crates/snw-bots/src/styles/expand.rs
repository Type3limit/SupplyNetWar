use snw_protocol::{Point, StructureKind, UnitKind};

use crate::catalog::{BotInfo, Role};
use crate::geometry::{cells, d2};
use crate::kernel::network::{Network, Step, reach};
use crate::kernel::plan::{hubs_by_distance, occupied, open_ores, reach_and_build, train_one};
use crate::kernel::squad::Squad;
use crate::kernel::{Kernel, Level};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::Situation;
use crate::styles::{Strategy, Styled, count_kind, enlist, home_guard, taken, threat_at_home};
use crate::{Bot, Conduct, driver::Driver};

const DANGER_CELLS: i32 = 24;

const PARAMS: &[ParamSpec] = &[
    ParamSpec {
        name: "spacing_pct", default: 95, min: 50, max: 100, help: "中继塔间距占连线上限的百分比"
    },
    ParamSpec { name: "max_sites", default: 3, min: 1, max: 8, help: "同时在建的工地数上限" },
    ParamSpec {
        name: "reach", default: 400, min: 20, max: 600, help: "只去占离核心这么多格以内的矿脉和枢纽"
    },
    ParamSpec { name: "guards", default: 6, min: 0, max: 20, help: "守家的步兵数" },
];

pub const INFO: BotInfo = BotInfo {
    name: "t21_expander",
    title: "扩张",
    role: Role::Ladder { tier: 2 },
    style: "用单线快速铺到所有矿脉和枢纽，不留备份，也不防磁暴",
    purpose: "学会找割点、切线和趁磁暴进攻",
    behavior: "用间距接近上限的单线尽快连到视野内所有的矿脉和枢纽，不留冗余，不为磁暴做任何准备；兵力只有少量步兵。弱点是到处是割点，一场磁暴断一片。",
    weakness: "到处是割点，一场磁暴断一片；切断一座中继塔，下游的采集站和枢纽站全部熄灭。",
    counter: "派几支游骑小队专打它电网的割点。游击切线 b5_raid 用默认参数就是这个打法。",
    params: PARAMS,
};

pub struct Expand {
    params: Params,
    guard: Squad,
}

// Why: 扩张陪练是难度 2，用简化内核（《陪练脚本规格》第 1 节）。
pub fn build(params: Params, _level: Level) -> Box<dyn Bot> {
    let guard = Squad::new(crate::kernel::squad::Task::Guard { at: Point::new(0, 0), radius: 0 }, Point::new(0, 0));
    Driver::boxed(Styled::new(Kernel::new(Level::Simple), Expand { params, guard }))
}

impl Expand {
    fn targets(&self, kernel: &Kernel, situation: &Situation) -> Vec<(Point, StructureKind)> {
        let memory = situation.memory;
        let reach_cells = self.params.count("reach") as i32;
        let mut targets: Vec<(Point, StructureKind)> = open_ores(situation, &kernel.network, reach_cells)
            .into_iter()
            .map(|ore| (ore, StructureKind::Extractor))
            .collect();
        targets.extend(
            hubs_by_distance(situation)
                .into_iter()
                .filter(|hub| occupied(situation, *hub).is_none() && kernel.network.open(*hub))
                .filter(|hub| !situation.danger_near(*hub, cells(DANGER_CELLS)))
                .filter(|hub| crate::geometry::within(*hub, memory.home, cells(reach_cells)))
                .map(|hub| (hub, StructureKind::Hubstation)),
        );
        targets.sort_by_key(|(target, _)| {
            let anchor = situation.nearest_anchor(*target).map_or(i64::MAX, |anchor| d2(anchor, *target));
            (anchor, target.y, target.x)
        });
        targets
    }

    fn expand(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) {
        let spacing = reach(&situation.memory.rules) * self.params.count("spacing_pct") as i32 / 100;
        let pending = Network::pending(situation).len();
        let mut room = (self.params.count("max_sites") as usize).saturating_sub(pending);
        for (target, kind) in self.targets(kernel, situation) {
            if room == 0 {
                return;
            }
            match reach_and_build(&kernel.network, situation, orders, kind, target, spacing) {
                Step::Ordered(_) => room -= 1,
                Step::Short => return,
                _ => {}
            }
        }
    }
}

impl Strategy for Expand {
    fn start(&mut self, _kernel: &mut Kernel, memory: &MapMemory) {
        self.guard = home_guard(memory);
    }

    fn plan(&mut self, kernel: &mut Kernel, situation: &mut Situation, orders: &mut Orders) {
        self.guard.forget_dead(situation);
        let busy = taken(&[&self.guard], &[]);
        enlist(situation, &mut self.guard, &busy, 0);
        let threat = threat_at_home(kernel, situation);
        if count_kind(situation, UnitKind::Infantry) < self.params.count("guards") || threat.is_some() {
            train_one(situation, orders, UnitKind::Infantry);
        }
        self.expand(kernel, situation, orders);
        kernel.lead(&self.guard, situation, orders);
        let count =
            |kind| situation.my_structures().filter(|structure| structure.kind == kind && structure.built).count();
        orders.memo(format!(
            "到处铺线：采集站 {}，枢纽站 {}，中继塔 {}",
            count(StructureKind::Extractor),
            count(StructureKind::Hubstation),
            count(StructureKind::Relay)
        ));
    }

    fn conduct(&self, _kernel: &Kernel) -> Vec<Conduct> {
        Vec::new()
    }
}
