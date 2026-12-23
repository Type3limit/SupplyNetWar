use crate::geometry::{cells, d2, toward, within};
use crate::kernel::network::Network;
use crate::kernel::plan::train_one;
use crate::orders::Orders;
use crate::situation::{Situation, idle, position, site_of};
use snw_protocol::{OrderView, Point, StructureKind, UnitKind, UnitView};

fn dispatch(situation: &Situation, orders: &mut Orders, station: Point, stock: u32, capacity: u32) {
    let Some(truck) = situation.my_units_of(UnitKind::Truck).next() else {
        if situation.count_units(UnitKind::Truck) == 0 {
            train_one(situation, orders, UnitKind::Truck);
        }
        return;
    };
    if !idle(truck) {
        return;
    }
    let cargo = truck.cargo.unwrap_or(0);
    let at = position(truck);
    let reach = situation.memory.rules.supply.truck_range as i32;
    let minimum = truck.max_cargo.unwrap_or(0).min(capacity / 2);
    if cargo == 0 || stock >= capacity || (cargo < minimum && !within(at, station, reach)) {
        if !situation.in_supply(at) {
            orders.move_to(&[truck.id], situation.memory.home);
        }
        return;
    }
    if !within(at, station, reach) {
        orders.move_to(&[truck.id], station);
        orders.mark(station, "运送口粮");
    }
}

fn work(network: &Network, situation: &mut Situation, orders: &mut Orders, u: &UnitView, hub: Point) {
    let memory = situation.memory;
    let Some(e) = memory.rules.engineering else { return };
    let reach = e.build_range as i32;
    let at = position(u);
    if u.starved || u.rations.unwrap_or(0) < 15 {
        if !situation.in_supply(at) && !matches!(u.order, Some(Some(OrderView::Move { .. }))) {
            orders.move_to(&[u.id], hub);
        }
        return;
    }
    if !idle(u) {
        return;
    }
    if let Some(site) = situation.my_structures().find(|s| s.kind.is_fieldwork() && !s.built) {
        if !within(at, site_of(site), reach) {
            orders.move_to(&[u.id], site_of(site));
        }
        return;
    }
    let fort = situation.my_structures().find(|s| s.kind == StructureKind::Fort);
    let (kind, goal) = if let Some(fort) = fort {
        if !situation.my_structures().any(|s| s.kind == StructureKind::SupplyStation) {
            (StructureKind::SupplyStation, toward(site_of(fort), hub, cells(7)))
        } else if memory.rules.tactics.is_some()
            && !situation.my_structures().any(|s| s.kind == StructureKind::Watchtower)
        {
            let front = memory.nearest_enemy_core(hub).map_or(memory.map_center(), |core| core.center);
            (StructureKind::Watchtower, toward(site_of(fort), front, cells(5)))
        } else {
            if let Some(w) = situation
                .state
                .wrecks
                .iter()
                .filter(|w| w.energy > 0 && within(w.at, at, cells(12)))
                .min_by_key(|w| d2(at, w.at))
                && !within(at, w.at, memory.rules.tactics.map_or(0, |r| r.recover_radius as i32))
            {
                orders.move_to(&[u.id], w.at);
            }
            return;
        }
    } else {
        let front = memory.nearest_enemy_core(hub).map_or(memory.map_center(), |core| core.center);
        (StructureKind::Fort, toward(hub, front, cells(14)))
    };
    if !situation.memory.rules.structures[kind].buildable {
        return;
    }
    if !within(at, goal, reach + cells(7)) {
        orders.move_to(&[u.id], toward(goal, hub, reach * 4 / 5));
        return;
    }
    if let Some(tree) = situation
        .state
        .structures
        .iter()
        .find(|s| s.visible && s.team == 0 && s.kind == StructureKind::Tree && within(goal, site_of(s), cells(3)))
    {
        orders.clear(&[u.id], tree.id);
        return;
    }
    if !situation.may_build {
        return;
    }
    let usable = |p| {
        network.open(p)
            && memory.link_clear(hub, p)
            && fort.is_none_or(|s| within(p, site_of(s), e.station_range as i32))
    };
    if let Some(site) = situation.find_site(kind, goal, 7, |p| usable(p) && !within(at, p, cells(3))) {
        orders.build(situation, kind, site);
    } else if let Some(site) = situation.find_space(kind, goal, 7, usable) {
        orders.move_to(&[u.id], toward(site, hub, reach * 4 / 5));
    }
}

pub fn plan(network: &Network, situation: &mut Situation, orders: &mut Orders) {
    if situation.memory.rules.engineering.is_none() {
        return;
    }
    let fort = situation.my_structures().find(|s| s.kind == StructureKind::Fort);
    let anchor = fort.map_or(situation.memory.home, site_of);
    let Some(hub) = situation
        .my_structures()
        .filter(|s| s.kind == StructureKind::Hubstation && s.built)
        .map(site_of)
        .min_by_key(|p| d2(*p, anchor))
    else {
        return;
    };
    let station = situation.my_structures().find(|s| s.kind == StructureKind::SupplyStation && s.built);
    if let Some(s) = station {
        dispatch(
            situation,
            orders,
            site_of(s),
            s.stock.unwrap_or(0),
            situation.memory.rules.station_capacity(s.upgrade),
        );
    }
    let worker = situation.my_units_of(UnitKind::Sapper).next();
    if let Some(u) = worker {
        work(network, situation, orders, u, hub);
    } else if situation.count_units(UnitKind::Sapper) == 0 && (station.is_none() || fort.is_none()) {
        train_one(situation, orders, UnitKind::Sapper);
    }
}
