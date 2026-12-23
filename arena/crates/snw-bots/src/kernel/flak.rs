use snw_protocol::{Point, StructureKind, UnitKind};

use crate::geometry::{cells, d2, toward, within};
use crate::kernel::Kernel;
use crate::kernel::plan::train_one;
use crate::orders::Orders;
use crate::situation::{Situation, position, site_of};

// 停在要护的建筑旁边几格；离它多近就算在岗；直升机飞到离它多近就迎上去。
const POST_CELLS: i32 = 7;
const DUTY_CELLS: i32 = 11;
const CHASE_CELLS: i32 = 30;
const AIR_CARS: usize = 2;

// Why: 防空车打不了地面，对手没有天上的东西就不造。发射井建成后谁都看得见，对手有几座就配几辆，一辆一次只拦得住一枚（规则 5.11）；
// 见过直升机或机场再加两辆。核心和枢纽轮流各停一辆，停在背对前线的一侧，少挨地面部队的打。
// 站位常被自己新造的建筑占住，所以在岗就不再下指令，赶路也用攻击移动：普通移动途中不开火，走不到位的车会一直干看着。
pub(crate) fn guard(kernel: &Kernel, situation: &Situation, orders: &mut Orders) {
    let memory = situation.memory;
    let known = |kind| situation.enemy_structures().filter(|s| s.kind == kind).count();
    let air = kernel.intel.count(UnitKind::Gunship) + known(StructureKind::Airfield) > 0;
    let wanted = known(StructureKind::Silo) + if air { AIR_CARS } else { 0 };
    if (situation.count_units(UnitKind::Flak) as usize) < wanted {
        train_one(situation, orders, UnitKind::Flak);
    }
    let mut hubs: Vec<Point> =
        situation.my_structures().filter(|s| s.kind == StructureKind::Hubstation).map(site_of).collect();
    hubs.sort_unstable_by_key(|hub| (d2(*hub, memory.home), hub.y, hub.x));
    let posts: Vec<(Point, Point)> =
        std::iter::once((memory.home, toward(memory.home, memory.map_center(), -cells(POST_CELLS))))
            .chain(hubs.into_iter().map(|hub| (hub, toward(hub, memory.home, cells(POST_CELLS)))))
            .collect();
    for (car, (ward, post)) in situation.my_units_of(UnitKind::Flak).zip(posts.iter().cycle()) {
        let here = position(car);
        let gunship = situation
            .enemy_units()
            .filter(|unit| unit.kind == UnitKind::Gunship)
            .map(position)
            .filter(|at| within(*at, *ward, cells(CHASE_CELLS)))
            .min_by_key(|at| (d2(here, *at), at.y, at.x));
        if let Some(to) = gunship.or_else(|| (!within(here, *ward, cells(DUTY_CELLS))).then_some(*post)) {
            orders.attack_move(&[car.id], memory.clamp(to, cells(2)));
        }
    }
}
