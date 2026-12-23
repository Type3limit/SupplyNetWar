use crate::geometry::{cells, d2, toward, within};
use crate::orders::Orders;
use crate::situation::{Situation, position, site_of};
use snw_protocol::{OrderView, Status, StructureKind, UnitKind};

pub fn contest(situation: &Situation, orders: &mut Orders) {
    let Some(field) = &situation.state.field else { return };
    let Some(at) = field.zone else { return };
    let Some(rules) = situation.memory.rules.field_rules() else { return };
    let label = if field.starts_in_ms > 0 {
        "准备抢据点"
    } else if field.controller == Some(situation.memory.team) {
        "守住据点"
    } else {
        "争夺据点"
    };
    orders.mark(at, label);
    if situation.enemy_units().any(|u| within(position(u), situation.memory.home, cells(24)) && !u.starved) {
        return;
    }
    let range = rules.radius as i32;
    if field.decisive {
        let mut reserve: Vec<_> = situation
            .my_units()
            .filter(|u| {
                !u.starved
                    && u.channel.is_none()
                    && !matches!(u.order, Some(Some(OrderView::Sheltered { .. } | OrderView::Garrison { .. })))
                    && crate::kernel::armed(situation, u)
            })
            .collect();
        reserve.sort_unstable_by_key(|u| (d2(position(u), at), u.id));
        for u in reserve.into_iter().take(6) {
            if within(position(u), at, range) {
                if matches!(u.order, Some(Some(OrderView::Hold))) {
                    orders.retain_order(u.id);
                } else {
                    orders.hold(&[u.id]);
                }
            } else if u.order == Some(Some(OrderView::AttackMove { x: at.x, y: at.y })) {
                orders.retain_order(u.id);
            } else {
                orders.attack_move(&[u.id], at);
            }
        }
        return;
    }
    let approach = Some(Some(OrderView::AttackMove { x: at.x, y: at.y }));
    let observed = field.contacts.iter().filter(|p| within(**p, at, range * 2)).count();
    let available =
        if field.starts_in_ms > 0 { field.starts_in_ms.saturating_add(rules.window_ms) } else { field.remaining_ms };
    // 抢点只调附近待命兵力，避免拆散正在进攻或撤退的小队。
    let candidate = situation
        .my_units()
        .filter(|u| {
            matches!(u.kind, UnitKind::Infantry | UnitKind::Raider)
                && !u.starved
                && u.hp >= u.max_hp.div_ceil(2)
                && u.channel.is_none()
                && (matches!(u.order, Some(None | Some(OrderView::Hold))) || u.order == approach)
                && u.queue.as_ref().is_none_or(Vec::is_empty)
        })
        .filter(|u| {
            if within(position(u), at, range) {
                return true;
            }
            if observed > 2 || !within(position(u), at, range * 4) {
                return false;
            }
            let travel = u64::from(situation.memory.rules.units[u.kind].speed)
                * u64::from(available.saturating_sub(1000))
                / 1000;
            within(position(u), at, range + travel.min(range as u64 * 3) as i32)
        })
        .min_by_key(|u| (!within(position(u), at, range), u.order != approach, d2(position(u), at), u.id));
    let Some(u) = candidate else { return };
    if within(position(u), at, range) {
        if matches!(u.order, Some(Some(OrderView::Hold))) {
            orders.retain_order(u.id);
        } else {
            orders.hold(&[u.id]);
        }
    } else if u.order == approach {
        orders.retain_order(u.id);
    } else {
        orders.attack_move(&[u.id], at);
    }
}

pub fn support(situation: &Situation, orders: &mut Orders) {
    let Some(field) = &situation.state.field else { return };
    let memory = situation.memory;
    let Some(rules) = memory.rules.field_rules() else { return };
    if let Some(at) = field.scan {
        orders.mark(at, "侦察");
    }
    if let Some(at) = field.decoy {
        orders.mark(at, "诱饵");
    }
    for at in field.contacts.iter().take(2) {
        orders.mark(*at, "雷达回波");
    }
    if situation.state.me.brownout {
        return;
    }
    let limit = memory.rules.limits.max_commands as usize;
    if let Some(at) = field.zone
        && field.starts_in_ms > 0
        && field.starts_in_ms <= rules.signal_ms
        && field.signal_cd_ms == 0
        && orders.len() < limit
        && orders.energy >= rules.signal_cost.saturating_add(situation.state.me.upkeep_due)
    {
        let decoy = situation.my_units().filter(|u| u.kind == UnitKind::Raider).count() >= 4;
        let destination = if decoy { toward(at, memory.home, rules.radius as i32) } else { at };
        orders.radar(destination, decoy, rules.signal_cost);
    }
    if field.repair_cd_ms > 0
        || orders.len() >= limit
        || orders.energy < rules.repair_cost.saturating_add(situation.state.me.upkeep_due)
    {
        return;
    }
    let trucks = situation
        .my_units()
        .filter(|u| u.kind == UnitKind::Truck && u.cargo.unwrap_or(0) >= rules.repair_stock)
        .map(|u| (u.id, position(u)));
    let depots = situation
        .my_structures()
        .filter(|s| {
            s.kind == StructureKind::Depot
                && matches!(s.status, Status::Online | Status::Island)
                && s.charge.unwrap_or(0) >= rules.repair_stock
        })
        .map(|s| (s.id, site_of(s)));
    for (id, at) in depots.chain(trucks) {
        let units = situation.my_units().map(|u| (u.id, position(u), u.hp, u.max_hp));
        let buildings = situation
            .my_structures()
            .filter(|s| s.built && !s.kind.is_landmark())
            .map(|s| (s.id, site_of(s), s.hp, s.max_hp));
        let target = units
            .chain(buildings)
            .filter(|(other, p, hp, max)| {
                *other != id && max - hp >= rules.repair_hp && within(at, *p, memory.rules.supply.truck_range as i32)
            })
            .min_by_key(|(other, _, hp, max)| (hp * 100 / max, *other));
        if let Some((target, p, ..)) = target {
            orders.repair(id, target, rules.repair_cost);
            orders.mark(p, "维修");
            break;
        }
    }
}
