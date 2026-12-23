use snw_protocol::{Point, UnitKind};

use crate::geometry::d2;
use crate::kernel::squad::{Squad, Task};
use crate::kernel::{Kernel, Level};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::situation::Situation;
use crate::styles::{Strategy, Styled, enlist, taken};
use crate::{Bot, Conduct, driver::Driver};

// Why: 《数值调优标准》U1 要求“用公共内核的小队逻辑对打”：全部单位编成一队，朝最近的敌方单位推进，交战交给内核。
pub struct Drill {
    squad: Squad,
}

pub fn build(level: Level) -> Box<dyn Bot> {
    let squad = Squad::new(Task::Attack { at: Point::new(0, 0) }, Point::new(0, 0));
    Driver::boxed(Styled::new(Kernel::new(level), Drill { squad }))
}

impl Strategy for Drill {
    fn start(&mut self, _kernel: &mut Kernel, memory: &MapMemory) {
        self.squad = Squad::new(Task::Attack { at: memory.map_center() }, memory.home);
    }

    fn plan(&mut self, kernel: &mut Kernel, situation: &mut Situation, orders: &mut Orders) {
        self.squad.forget_dead(situation);
        let busy = taken(&[&self.squad], &[]);
        enlist(situation, &mut self.squad, &busy, usize::MAX);
        // enlist 只收打得着地面的单位，对打时防空车也要一起上。
        self.squad.members.extend(situation.my_units_of(UnitKind::Flak).map(|car| car.id));
        let memory = situation.memory;
        let center = self.squad.center(situation).unwrap_or(memory.home);
        let target = kernel
            .battle
            .foes
            .iter()
            .filter(|foe| !foe.structure)
            .min_by_key(|foe| (d2(foe.at, center), foe.id))
            .map_or(memory.map_center(), |foe| foe.at);
        self.squad.task = Task::Attack { at: target };
        kernel.lead(&self.squad, situation, orders);
    }

    fn posts_flaks(&self) -> bool {
        false
    }

    fn conduct(&self, _kernel: &Kernel) -> Vec<Conduct> {
        Vec::new()
    }
}
