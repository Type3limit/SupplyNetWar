pub mod balanced;
pub mod drill;
mod engineering;
pub mod expand;
pub mod hold;
pub mod raid;
pub mod rush;
mod tactics;

use std::collections::BTreeSet;

use snw_protocol::{Point, UnitKind, UnitView};

use crate::Conduct;
use crate::driver::Policy;
use crate::geometry::{cells, toward};
use crate::kernel::squad::{Squad, Task};
use crate::kernel::{Kernel, Level, armed, spendable};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::situation::Situation;

const HOME_GUARD_CELLS: i32 = 12;
const HOME_RADIUS_CELLS: i32 = 40;

pub trait Strategy: Send {
    fn start(&mut self, kernel: &mut Kernel, memory: &MapMemory);
    fn plan(&mut self, kernel: &mut Kernel, situation: &mut Situation, orders: &mut Orders);
    fn conduct(&self, kernel: &Kernel) -> Vec<Conduct>;

    // 磁暴前要不要补中继塔。
    fn braces(&self) -> bool {
        true
    }

    // 防空车要不要由内核派去守核心和枢纽。
    fn posts_flaks(&self) -> bool {
        true
    }
}

pub struct Styled<S> {
    kernel: Kernel,
    strategy: S,
}

impl<S: Strategy> Styled<S> {
    pub fn new(kernel: Kernel, strategy: S) -> Styled<S> {
        Styled { kernel, strategy }
    }
}

impl<S: Strategy> Policy for Styled<S> {
    fn start(&mut self, memory: &MapMemory) {
        self.strategy.start(&mut self.kernel, memory);
    }

    fn decide(&mut self, situation: &mut Situation, orders: &mut Orders) {
        self.kernel.observe(situation);
        situation.may_build = situation.memory.my_build_turn(situation.state.tick);
        orders.energy = spendable(situation.state);
        crate::kernel::strike::dodge(situation, orders);
        crate::kernel::strike::launch(&self.kernel, situation, orders);
        if self.kernel.level == Level::Full && self.strategy.posts_flaks() {
            crate::kernel::flak::guard(&self.kernel, situation, orders);
        }
        if self.kernel.level == Level::Full && self.strategy.braces() {
            crate::kernel::storm::brace(&self.kernel, situation, orders);
        }
        if situation.memory.rules.features.strategy {
            crate::kernel::strategy::contest(situation, orders);
        }
        self.strategy.plan(&mut self.kernel, situation, orders);
        if situation.memory.rules.features.strategy {
            crate::kernel::strategy::support(situation, orders);
        }
        if situation.memory.rules.features.overdrive {
            crate::kernel::overdrive::plan(situation, orders);
        }
        tactics::upgrade(situation, orders, &self.kernel.ledger);
        self.kernel.settle(situation, orders);
    }

    fn conduct(&self) -> Vec<Conduct> {
        self.strategy.conduct(&self.kernel)
    }
}

pub fn guard_spot(memory: &MapMemory) -> Point {
    toward(memory.home, memory.map_center(), cells(HOME_GUARD_CELLS))
}

pub fn home_guard(memory: &MapMemory) -> Squad {
    Squad::new(Task::Guard { at: guard_spot(memory), radius: cells(HOME_RADIUS_CELLS) }, guard_spot(memory))
}

pub fn taken(squads: &[&Squad], extra: &[Option<u32>]) -> BTreeSet<u32> {
    let mut ids: BTreeSet<u32> =
        squads.iter().flat_map(|squad| squad.members.iter().chain(&squad.trucks)).copied().collect();
    ids.extend(extra.iter().flatten());
    ids
}

pub fn enlist(situation: &Situation, squad: &mut Squad, taken: &BTreeSet<u32>, trucks: usize) {
    for unit in Kernel::recruits(situation, taken) {
        if armed(situation, unit) {
            squad.members.insert(unit.id);
        } else if unit.kind == UnitKind::Truck && squad.trucks.len() < trucks {
            squad.trucks.insert(unit.id);
        }
    }
}

pub fn count_kind(situation: &Situation, kind: UnitKind) -> u32 {
    situation.count_units(kind)
}

pub fn threat_at_home(kernel: &Kernel, situation: &Situation) -> Option<Point> {
    let memory = situation.memory;
    let mine: Vec<Point> = situation.my_structures().map(crate::situation::site_of).collect();
    kernel
        .battle
        .foes
        .iter()
        .filter(|foe| !foe.structure && foe.bites(false))
        .filter(|foe| mine.iter().any(|at| crate::geometry::within(*at, foe.at, cells(HOME_RADIUS_CELLS / 2))))
        .min_by_key(|foe| (crate::geometry::d2(foe.at, memory.home), foe.id))
        .map(|foe| foe.at)
}

pub fn units_of<'s>(situation: &'s Situation, ids: &BTreeSet<u32>) -> Vec<&'s UnitView> {
    situation.my_units().filter(|unit| ids.contains(&unit.id)).collect()
}
