use snw_geometry::body::{Body, edge_within};
use snw_geometry::grid::Point;
use snw_protocol::{Heat, Power, Status, StructureKind, StructureView};

use crate::geometry::{CELL, within};
use crate::orders::Orders;
use crate::situation::{Situation, site_of};

fn ready(s: &StructureView) -> bool {
    s.built && s.power == Power::Grid && s.status == Status::Online && s.heat == Heat::Cool
}

fn under_pressure(situation: &Situation, turret: &StructureView) -> bool {
    let memory = situation.memory;
    let rules = &memory.rules;
    let spec = &rules.structures[turret.kind];
    let Some(weapon) = spec.weapon() else {
        return false;
    };
    if turret.attack_cd.unwrap_or(0) >= rules.game.tick_ms * rules.game.decision_ticks {
        return false;
    }
    let body = Body::square(Point::new(turret.x, turret.y), spec.half_extent());
    let high = memory.footprint_high(turret.kind, site_of(turret));
    let threshold = weapon.attack * rules.overdrive.active_ms.div_ceil(weapon.cooldown_ms);
    let mut hp = 0;
    for enemy in situation.enemy_units() {
        let unit = &rules.units[enemy.kind];
        if enemy.starved || unit.weapon().is_none() {
            continue;
        }
        let target = Body::circle(Point::new(enemy.x, enemy.y), unit.radius as i32);
        let downhill = high && !memory.is_high(enemy.x.div_euclid(CELL), enemy.y.div_euclid(CELL));
        let range = weapon.range + if downhill { rules.combat.high_ground_range_bonus } else { 0 };
        if edge_within(body, target, range) {
            hp += enemy.hp;
            if hp >= threshold {
                return true;
            }
        }
    }
    false
}

fn can_finish(situation: &Situation) -> bool {
    let memory = situation.memory;
    let rules = &memory.rules;
    let Some(team) = situation.state.teams.iter().find(|team| team.id == memory.team) else {
        return false;
    };
    let pct = rules.overdrive.output_pct.get(&StructureKind::Hubstation).copied().unwrap_or(100);
    let rate = rules.economy.hub_vp * pct / 100;
    if rate <= rules.economy.hub_vp || team.vp >= memory.vp_goal {
        return false;
    }
    let hubs = situation.my_structures().filter(|s| s.kind == StructureKind::Hubstation && ready(s)).count() as u32;
    let seconds = rules.overdrive.active_ms / 1000;
    memory.vp_goal - team.vp <= hubs * rate * seconds
}

pub(crate) fn plan(situation: &Situation, orders: &mut Orders) {
    let rules = &situation.memory.rules;
    let finish = can_finish(situation);
    let mut firing: Vec<_> = situation
        .my_structures()
        .filter(|s| s.kind == StructureKind::Turret && s.heat == Heat::Overdrive)
        .map(site_of)
        .collect();
    for s in situation.my_structures() {
        let at = site_of(s);
        if s.heat != Heat::Cool {
            orders.mark(at, if s.heat == Heat::Overdrive { "超载" } else { "过热" });
        }
        if !ready(s) || orders.len() >= rules.limits.max_commands as usize {
            continue;
        }
        match s.kind {
            StructureKind::Hubstation if finish => {}
            StructureKind::Turret if rules.overdrive.output_pct.get(&s.kind).is_some_and(|pct| *pct > 100) => {
                let range = rules.structures[s.kind].range.unwrap_or(0) as i32;
                // 同一区域的炮塔错开超载，避免一起过热停火。
                if firing.iter().any(|other| within(at, *other, range)) || !under_pressure(situation, s) {
                    continue;
                }
                firing.push(at);
            }
            _ => continue,
        }
        orders.overdrive(s.id);
        orders.mark(at, "超载");
    }
}
