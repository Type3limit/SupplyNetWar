use snw_protocol::{Power, StructureKind};

use crate::phases::power::component_power;
use crate::world::World;

pub fn run(world: &mut World) {
    charge_depots(world);
    drain_islands(world);
    feed_units(world);
    run_trucks(world);
    if let Some(e) = world.rules.engineering {
        distribute(world, StructureKind::SupplyStation, e.station_range);
    }
    if let Some(strategy) = world.rules.field_rules() {
        distribute(world, StructureKind::Depot, strategy.reserve_range);
    }
}

fn charge_depots(world: &mut World) {
    for structure in &mut world.structures {
        let Some(storage) = world.rules.structures[structure.kind].storage() else {
            continue;
        };
        if World::is_working(structure) && structure.power == Power::Grid {
            structure.charge = (structure.charge + storage.rate).min(storage.max);
            if let Some(i) = structure.component
                && structure.charge > 0
            {
                world.components[i as usize].charging = true;
            }
        }
    }
}

fn drain_islands(world: &mut World) {
    let drain = world.rules.network.island_drain;
    let mut owed: Vec<u32> = world
        .components
        .iter()
        .map(|component| if component_power(component) == Power::Island { component.size * drain } else { 0 })
        .collect();
    for structure in &mut world.structures {
        let Some(label) = structure.component else {
            continue;
        };
        let debt = &mut owed[label as usize];
        if *debt == 0 || world.rules.structures[structure.kind].storage().is_none() {
            continue;
        }
        let taken = structure.charge.min(*debt);
        structure.charge -= taken;
        *debt -= taken;
    }
    for (c, debt) in world.components.iter_mut().zip(owed) {
        c.paid = debt == 0;
    }
}

fn feed_units(world: &mut World) {
    world.refresh_unit_index();
    world.refresh_structure_index();
    let reach = world.rules.supply.range;
    let reach2 = i64::from(reach) * i64::from(reach);
    let mut found = std::mem::take(&mut world.scratch.found);
    let mut in_supply = std::mem::take(&mut world.scratch.in_supply);
    in_supply.clear();
    for unit in &world.units {
        let fed = !world.player(unit.owner).brownout && {
            world.structures_near(unit.pos, reach as i32, &mut found);
            found.iter().any(|index| {
                let structure = &world.structures[*index as usize];
                structure.team == unit.team && World::is_working(structure) && structure.pos.d2(unit.pos) <= reach2
            })
        };
        in_supply.push(fed);
    }
    let (regen, decay) = (world.rules.supply.regen, world.rules.supply.decay);
    for index in 0..world.units.len() {
        let unit = &world.units[index];
        let Some(max) = world.max_rations(unit.kind, unit.owner) else {
            continue;
        };
        let unit = &mut world.units[index];
        unit.rations =
            if in_supply[index] { (unit.rations + regen).min(max) } else { unit.rations.saturating_sub(decay) };
    }
    world.scratch.found = found;
    world.scratch.in_supply = in_supply;
}

fn run_trucks(world: &mut World) {
    let rules = &world.rules.supply;
    let (reach, give, load) = (rules.truck_range, rules.truck_give, rules.truck_load);
    let reach2 = i64::from(reach) * i64::from(reach);
    let in_supply = std::mem::take(&mut world.scratch.in_supply);
    let mut received = std::mem::take(&mut world.scratch.received);
    let mut found = std::mem::take(&mut world.scratch.found);
    received.clear();
    received.resize(world.units.len(), 0);
    for truck in 0..world.units.len() {
        if world.rules.units[world.units[truck].kind].cargo.is_none() {
            continue;
        }
        let (center, team) = (world.units[truck].pos, world.units[truck].team);
        world.units_near(center, reach as i32, &mut found);
        let outside = found.len();
        found.extend(
            world
                .units
                .iter()
                .enumerate()
                .filter(|(_, u)| u.is_sheltered() && u.team == team && u.pos.d2(center) <= reach2)
                .map(|(i, _)| i as u32),
        );
        if found.len() != outside {
            found.sort_unstable()
        }
        for index in found.iter().map(|index| *index as usize) {
            let unit = &world.units[index];
            let Some(max) = world.max_rations(unit.kind, unit.owner) else {
                continue;
            };
            if unit.team != team || in_supply[index] || unit.rations >= max || unit.pos.d2(center) > reach2 {
                continue;
            }
            let amount = give.saturating_sub(received[index]).min(max - unit.rations).min(world.units[truck].cargo);
            world.units[index].rations += amount;
            world.units[truck].cargo -= amount;
            received[index] += amount;
        }
    }
    crate::mechanisms::engineering::unload(world);
    for (index, unit) in world.units.iter_mut().enumerate() {
        if let Some(capacity) = world.rules.units[unit.kind].cargo
            && in_supply[index]
        {
            unit.cargo = (unit.cargo + load).min(capacity);
        }
    }
    world.scratch.in_supply = in_supply;
    world.scratch.received = received;
    world.scratch.found = found;
}

fn distribute(world: &mut World, kind: StructureKind, range: u32) {
    for i in 0..world.structures.len() {
        let s = &world.structures[i];
        if s.kind != kind || !s.built {
            continue;
        }
        let mut stock = match kind {
            StructureKind::SupplyStation => s.stock,
            StructureKind::Depot if World::is_working(s) && !world.player(s.owner).brownout => s.charge,
            _ => continue,
        };
        if stock == 0 {
            continue;
        }
        let bonus = if s.upgrade == Some(snw_protocol::Upgrade::Radius) {
            world.rules.tactics.map_or(0, |t| t.station_bonus)
        } else {
            0
        };
        let reach = i64::from(range + bonus).pow(2);
        let (team, center) = (s.team, s.pos);
        for j in 0..world.units.len() {
            let unit = &world.units[j];
            if unit.team != team || world.scratch.in_supply[j] || unit.pos.d2(center) > reach {
                continue;
            }
            let Some(max) = world.max_rations(unit.kind, unit.owner) else { continue };
            let amount = world
                .rules
                .supply
                .truck_give
                .saturating_sub(world.scratch.received[j])
                .min(max.saturating_sub(unit.rations))
                .min(stock);
            world.units[j].rations += amount;
            world.scratch.received[j] += amount;
            stock -= amount;
            if stock == 0 {
                break;
            }
        }
        if kind == StructureKind::SupplyStation {
            world.structures[i].stock = stock;
        } else {
            world.structures[i].charge = stock;
        }
    }
}
