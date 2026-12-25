use snw_geometry::grid::Point;
use snw_protocol::{StructureKind, UnitKind};

use crate::world::{Order, Structure, World};

pub fn worker(world: &World, owner: u32, center: Point, busy: &[u32]) -> Option<u32> {
    let reach = i64::from(world.rules.engineering?.build_range).pow(2);
    world
        .units
        .iter()
        .filter(|u| {
            u.owner == owner
                && u.kind == UnitKind::Sapper
                && !world.is_starved(u)
                && matches!(u.order, None | Some(Order::Hold))
                && u.pos.d2(center) <= reach
                && !busy.contains(&u.id)
        })
        .min_by_key(|u| (u.pos.d2(center), u.id))
        .map(|u| u.id)
}

pub fn clearable(world: &World, team: u32, target: &Structure) -> bool {
    if target.kind == StructureKind::Wall {
        return target.team != 0
            && target.team != team
            && world.rules.engineering.is_some_and(|e| e.wall_support_range.is_some());
    }
    target.kind.is_landmark() && !target.kind.is_facility() && target.team == 0 && target.owner == 0
}

pub fn near_wall(world: &World, owner: u32, center: Point) -> bool {
    let Some(range) = world.rules.engineering.and_then(|e| e.wall_support_range) else { return false };
    world.structures.iter().any(|s| {
        s.owner == owner
            && s.kind == StructureKind::Wall
            && s.built
            && s.hp > 0
            && s.pos.d2(center) <= i64::from(range).pow(2)
    })
}

pub fn wall_build(world: &World, owner: u32, kind: StructureKind, center: Point) -> bool {
    match kind {
        StructureKind::Wall => world.rules.engineering.is_some_and(|e| e.wall_support_range.is_some()),
        StructureKind::Turret | StructureKind::Bunker | StructureKind::Lance => near_wall(world, owner, center),
        _ => false,
    }
}

pub fn unload(world: &mut World) {
    let Some(e) = world.rules.engineering else { return };
    let range = i64::from(world.rules.supply.truck_range).pow(2);
    for truck in &mut world.units {
        if truck.kind != UnitKind::Truck || truck.cargo == 0 {
            continue;
        }
        let station = world
            .structures
            .iter_mut()
            .filter(|s| {
                s.kind == StructureKind::SupplyStation
                    && s.built
                    && s.team == truck.team
                    && s.stock < world.rules.station_capacity(s.upgrade)
                    && s.pos.d2(truck.pos) <= range
            })
            .min_by_key(|s| (s.pos.d2(truck.pos), s.id));
        if let Some(s) = station {
            let transfer = e.unload_rate.min(truck.cargo).min(world.rules.station_capacity(s.upgrade) - s.stock);
            truck.cargo -= transfer;
            s.stock += transfer;
        }
    }
}
