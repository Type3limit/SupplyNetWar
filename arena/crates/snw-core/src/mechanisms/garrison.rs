use snw_geometry::body::edge_within;
use snw_geometry::grid::{CELL, Point};
use snw_protocol::rng::{Rng, Stream};
use snw_protocol::{StructureKind, Terrain, UnitKind};

use crate::placement::spawn_point;
use crate::world::{Order, Structure, Unit, World, footprint, team_bit};

pub fn populate(world: &mut World) {
    let map = &world.rules.map;
    let count = world.players.len() as u32;
    let lots =
        [(StructureKind::House, map.houses_per_player * count), (StructureKind::Tree, map.trees_per_player * count)];
    let mut rng = Rng::derive(world.seed, Stream::Map, 0x7472_6565);
    let side = world.grid.side as u32;
    let margin = i64::from(map.home_clear_radius + 4) * i64::from(CELL);
    let spawns: Vec<_> = world.structures.iter().map(|s| s.pos).collect();
    let mut entrances = vec![false; world.grid.cells()];
    for &cell in world.map.ramp_cells.iter().chain(&world.map.ford_cells) {
        entrances[cell] = true;
    }
    let hubs: Vec<_> = world.hubs.iter().copied().filter(|&p| !world.high_at(p)).collect();
    for (kind, total) in lots {
        let half = world.rules.structures[kind].half_extent();
        for slot in 0..total {
            // 每个低地枢纽单独尝试选址，避免一处受阻后其余枢纽都没有民居。
            let hub = hubs.get(slot as usize).filter(|_| kind == StructureKind::House);
            let at = (0..96).find_map(|attempt| {
                let at = if let Some(hub) = hub.filter(|_| attempt < 48) {
                    let mut offset = || (rng.range(0, 24) as i32 - 12) * CELL;
                    let at = hub.offset(offset(), offset());
                    if at.d2(*hub) > (12_i64 * i64::from(CELL)).pow(2) {
                        return None;
                    }
                    at
                } else {
                    let mut pick = || rng.range(6, side - 6) as i32 * CELL;
                    Point::new(pick(), pick())
                };
                if spawns.iter().any(|p| p.d2(at) < margin * margin) {
                    return None;
                }
                let clear = footprint(at, half + 3 * CELL);
                let high = world.high_at(at);
                clear
                    .cells()
                    .all(|(x, y)| {
                        if !world.grid.contains(x, y) || world.pass.is_blocked(x, y) {
                            return false;
                        }
                        let cell = world.grid.index(x, y);
                        world.terrain[cell] == Terrain::Plain && !entrances[cell] && world.high.get(cell) == high
                    })
                    .then_some(at)
            });
            if let Some(at) = at {
                let id = world.ids.draw();
                let obstacle = world.new_structure(id, kind, 0, at);
                world.insert_structure(obstacle);
            }
        }
    }
}

pub fn capacity(world: &World, kind: StructureKind) -> usize {
    match kind {
        StructureKind::House => world.rules.map.garrison_capacity as usize,
        StructureKind::Fort => world.rules.engineering.map_or(0, |e| e.fort_capacity as usize),
        _ => 0,
    }
}

pub fn habitable(world: &World, house: &Structure) -> bool {
    capacity(world, house.kind) > 0
        && house.built
        && u64::from(house.hp) * 100
            > u64::from(world.structure_max_hp(house.kind, house.owner)) * u64::from(world.rules.map.evacuate_hp_pct)
}

pub fn can_enter(world: &World, u: &Unit, target: u32) -> bool {
    let Some(s) = world.structure(target) else { return false };
    u.kind == UnitKind::Infantry
        && !world.is_starved(u)
        && habitable(world, s)
        && (s.team == 0 || s.team == u.team)
        && world.sees_structure(u.team, s)
        && world.units.iter().filter(|v| v.order == Some(Order::Sheltered { target })).count() < capacity(world, s.kind)
}

pub fn enter(world: &mut World) {
    for i in 0..world.units.len() {
        let u = &world.units[i];
        let Some(Order::Garrison { target }) = u.order else { continue };
        if !can_enter(world, u, target) {
            world.units[i].finish_order();
            continue;
        }
        let Some(h) = world.structure_index(target) else { continue };
        let s = &mut world.structures[h];
        if !edge_within(u.body(), s.body(), world.rules.movement.arrive_radius) {
            continue;
        }
        if s.team == 0 {
            s.owner = u.owner;
            s.team = u.team;
            world.index.structures_dirty = true;
        }
        let unit = &mut world.units[i];
        unit.pos = s.pos;
        unit.step = (0, 0);
        unit.order = Some(Order::Sheltered { target });
        unit.seen_by = team_bit(unit.team);
        unit.begin_order();
    }
}

pub fn exit(world: &mut World, i: usize) {
    let Some(Order::Sheltered { target }) = world.units[i].order else { return };
    let Some(h) = world.structure_index(target) else { return };
    world.refresh_unit_index();
    let house = &world.structures[h];
    let (pos, half, radius) = (house.pos, house.half, world.units[i].radius);
    let exit = (0..=world.grid.side).find_map(|step| spawn_point(world, pos, half + step * CELL, radius, &[]));
    let u = &mut world.units[i];
    u.pos = exit.unwrap_or(pos);
    u.step = (0, 0);
    u.finish_order();
    if world.structures[h].kind == StructureKind::Fort {
        return;
    }
    let next = world.units.iter().find(|v| v.order == Some(Order::Sheltered { target }));
    let house = &mut world.structures[h];
    house.team = next.map_or(0, |v| v.team);
    house.owner = next.map_or(0, |v| v.owner);
    world.index.structures_dirty = true;
}

pub fn evacuate(world: &mut World) {
    for i in 0..world.units.len() {
        let Some(Order::Sheltered { target }) = world.units[i].order else { continue };
        if world.structure(target).is_some_and(|s| !habitable(world, s)) {
            exit(world, i);
        }
    }
}
