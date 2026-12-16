use crate::geometry::{cells, d2, toward, within};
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

fn work(situation: &mut Situation, orders: &mut Orders, u: &UnitView, hub: Point, reach: i32) {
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
        if situation.my_structures().any(|s| s.kind == StructureKind::SupplyStation) {
            return;
        }
        (StructureKind::SupplyStation, toward(site_of(fort), hub, cells(7)))
    } else {
        (StructureKind::Fort, toward(hub, situation.memory.map_center(), cells(16)))
    };
    if !situation.memory.rules.structures[kind].buildable {
        return;
    }
    if !within(at, goal, reach) {
        orders.move_to(&[u.id], goal);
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
    if situation.may_build
        && let Some(site) = situation.find_site(kind, goal, 7, |p| within(at, p, reach) && !within(at, p, cells(3)))
    {
        orders.build(situation, kind, site);
    }
}

pub fn plan(situation: &mut Situation, orders: &mut Orders) {
    let Some(e) = situation.memory.rules.engineering else { return };
    let Some(hub) = situation
        .my_structures()
        .filter(|s| s.kind == StructureKind::Hubstation && s.built)
        .map(site_of)
        .min_by_key(|p| d2(*p, situation.memory.map_center()))
    else {
        return;
    };
    let station = situation.my_structures().find(|s| s.kind == StructureKind::SupplyStation && s.built);
    if let Some(s) = station {
        dispatch(situation, orders, site_of(s), s.stock.unwrap_or(0), e.station_capacity);
    }
    let worker = situation.my_units_of(UnitKind::Sapper).next();
    if let Some(u) = worker {
        work(situation, orders, u, hub, e.build_range as i32);
    } else if situation.count_units(UnitKind::Sapper) == 0
        && (station.is_none() || !situation.my_structures().any(|s| s.kind == StructureKind::Fort))
    {
        train_one(situation, orders, UnitKind::Sapper);
    }
}
