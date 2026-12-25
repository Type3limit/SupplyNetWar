use snw_protocol::rules::StrikeRules;
use snw_protocol::{Point, Power, StrikeView, StructureKind, StructureView, UnitKind, UnitView};

use crate::geometry::{Rect, away, cells, gap_to_rect, toward, within};
use crate::kernel::Kernel;
use crate::kernel::network::Step;
use crate::orders::Orders;
use crate::situation::{Situation, position, site_of, working};

const DODGE_CELLS: i32 = 2;
const CORE_WORTH: i64 = 60;
const WINNING_WORTH: i64 = 100_000;

// Why: 规则 5.10：落点所有人都看得见，圈里不分敌我；导弹飞十几秒，走出圈就没事。防空车留下来拦它。
pub(crate) fn dodge(situation: &Situation, orders: &mut Orders) {
    let Some(rules) = situation.memory.rules.strike else { return };
    for strike in &situation.state.strikes {
        let at = Point::new(strike.x, strike.y);
        let safe = rules.radius as i32 + cells(DODGE_CELLS);
        let near = |unit: &&UnitView| unit.kind != UnitKind::Flak && within(position(unit), at, safe);
        for unit in situation.my_units().filter(near) {
            let here = position(unit);
            let out = if here == at { toward(at, situation.memory.home, safe) } else { away(here, at, safe) };
            orders.move_to(&[unit.id], out);
        }
    }
}

// Why: 一辆防空车一次只拦得住一枚，对手有几辆就多造几座井，攒够了一起打。上一座完工了再造下一座。
pub(crate) fn keep_silos(
    kernel: &Kernel,
    situation: &mut Situation,
    orders: &mut Orders,
    at: Point,
    radius: i32,
) -> Step {
    let rules = &situation.memory.rules;
    let Some(strike) = rules.strike.filter(|_| rules.structures[StructureKind::Silo].buildable) else {
        return Step::Arrived;
    };
    let most = strike.max_per_player.map_or(1, |most| most as usize);
    let wanted = (1 + kernel.intel.flaks()).min(most);
    let silos: Vec<bool> =
        situation.my_structures().filter(|s| s.kind == StructureKind::Silo).map(|silo| silo.built).collect();
    if silos.len() >= wanted || silos.contains(&false) {
        return Step::Arrived;
    }
    kernel.network.place(situation, orders, StructureKind::Silo, at, |site| within(site, at, radius))
}

// 落在这里值多少能量：能摧毁的敌方建筑按造价算，单位会躲，按三成算；误伤自己人加倍扣。
fn worth(situation: &Situation, rules: StrikeRules, at: Point) -> i64 {
    let memory = situation.memory;
    let radius = rules.radius as i32;
    let core_loss = memory.rules.combat.core_loss.map_or(u32::MAX, |loss| loss.hp);
    let mut total = 0;
    for structure in &situation.state.structures {
        let rect = Rect::around(site_of(structure), memory.half(structure.kind));
        if structure.team == 0 || gap_to_rect(at, 0, rect) > radius {
            continue;
        }
        let core = structure.kind == StructureKind::Core;
        let damage = if core { (rules.damage * rules.core_damage_pct / 100).min(core_loss) } else { rules.damage };
        let value = match (core, structure.hp <= damage) {
            (true, true) => WINNING_WORTH,
            (true, false) => CORE_WORTH,
            (false, true) => i64::from(memory.rules.structures[structure.kind].cost.unwrap_or(0)),
            (false, false) => 0,
        };
        total += if structure.team == memory.team { -2 * value } else { value };
    }
    for unit in &situation.state.units {
        let spec = &memory.rules.units[unit.kind];
        if within(at, position(unit), radius + spec.radius as i32) {
            total += if unit.team == memory.team { -i64::from(spec.cost) } else { i64::from(spec.cost) * 3 / 10 };
        }
    }
    total
}

// Why: 一枚导弹要花 strike.cost，摧毁的东西值这个数的两倍以上才发射。落点有几辆防空车罩着，就要多几枚同时到，凑不够就不打。
pub(crate) fn launch(kernel: &Kernel, situation: &Situation, orders: &mut Orders) {
    let memory = situation.memory;
    let Some(rules) = memory.rules.strike.filter(|_| !situation.state.me.brownout) else { return };
    let ready: Vec<&StructureView> = situation
        .my_structures()
        .filter(|silo| {
            silo.kind == StructureKind::Silo
                && working(silo)
                && silo.power == Power::Grid
                && silo.arming.is_some_and(|arming| arming.done >= arming.total)
        })
        .take((orders.energy / rules.cost.max(1)) as usize)
        .collect();
    if ready.is_empty() {
        return;
    }
    let aimed = |at: Point| {
        let mine = |strike: &&StrikeView| strike.by == situation.state.me.id;
        situation.state.strikes.iter().filter(mine).any(|s| within(Point::new(s.x, s.y), at, rules.radius as i32))
    };
    // 发射井没探明也看得见，但导弹只能打探明过的地方；已经有一枚在路上的地方不再补。
    let best = situation
        .enemy_structures()
        .map(site_of)
        .chain(situation.enemy_units().map(position))
        .filter(|at| memory.explored(*at) && !aimed(*at))
        .map(|at| (at, 1 + kernel.intel.cover(situation, at)))
        .filter(|(_, shots)| *shots <= ready.len())
        .map(|(at, shots)| (worth(situation, rules, at) - 2 * i64::from(rules.cost) * shots as i64, at, shots))
        .max_by_key(|(gain, at, _)| (*gain, at.y, at.x));
    if let Some((gain, at, shots)) = best
        && gain >= 0
    {
        for silo in &ready[..shots] {
            orders.launch(silo.id, at, rules.cost);
        }
        orders.mark(at, "导弹目标");
    }
}
