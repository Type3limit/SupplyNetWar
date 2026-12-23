use snw_geometry::body::edge_within;
use snw_geometry::grid::{CELL, Point};
use snw_protocol::rng::{Rng, Stream};
use snw_protocol::{StructureKind, Terrain, UnitKind};

use crate::placement::spawn_point;
use crate::world::{Order, Structure, Unit, World, footprint, team_bit};

const TREE_GAP: i32 = 3;
const STREET_TRIES: usize = 60;
const STREET_PITCH: i32 = 9;
const STREET_SETBACK: i32 = 5;
const COPSE_MIN: u32 = 3;
const COPSE_MAX: u32 = 5;
const GROVE_MIN: u32 = 3;
const GROVE_MAX: u32 = 5;
const GROVE_SITES: usize = 7;
const LONE_TREE_PCT: u32 = 12;
const BRIDGEHEAD: i32 = 3;

struct Ground {
    spawns: Vec<Point>,
    margin: i64,
    entrances: Vec<bool>,
}

impl Ground {
    fn fits(&self, world: &World, kind: StructureKind, at: Point) -> bool {
        if self.spawns.iter().any(|p| p.d2(at) < self.margin * self.margin) {
            return false;
        }
        let high = world.high_at(at);
        footprint(at, world.rules.structures[kind].half_extent() + TREE_GAP * CELL).cells().all(|(x, y)| {
            if !world.grid.contains(x, y) || world.pass.is_blocked(x, y) {
                return false;
            }
            let cell = world.grid.index(x, y);
            world.terrain[cell] == Terrain::Plain && !self.entrances[cell] && world.high.get(cell) == high
        })
    }
}

fn plant(world: &mut World, kind: StructureKind, at: Point) {
    let id = world.ids.draw();
    let obstacle = world.new_structure(id, kind, 0, at);
    world.insert_structure(obstacle);
}

fn anywhere(world: &World, rng: &mut Rng) -> Point {
    let side = world.grid.side as u32;
    let mut pick = || rng.range(6, side - 6) as i32 * CELL;
    Point::new(pick(), pick())
}

// 一条短街：两边各三块宅基地，返回放得下的几块。
fn street(world: &World, rng: &mut Rng, ground: &Ground, middle: Point) -> Vec<Point> {
    let upright = rng.chance_pct(50);
    let mut lots = Vec::new();
    for side in [-1, 1] {
        for place in -1..=1 {
            let along = (place * STREET_PITCH + rng.range(0, 2) as i32 - 1) * CELL;
            let across = side * (STREET_SETBACK + rng.range(0, 1) as i32) * CELL;
            let at = if upright { middle.offset(across, along) } else { middle.offset(along, across) };
            if ground.fits(world, StructureKind::House, at) {
                lots.push(at);
            }
        }
    }
    lots
}

// Why: 《引擎实现说明》第 5 节：民居几栋一处，在低地枢纽旁边沿一条短街排开；街上放不下的才散到别处。
fn build_hamlets(world: &mut World, rng: &mut Rng, ground: &Ground, hubs: &[Point], total: u32) {
    let mut placed = 0;
    for (index, hub) in hubs.iter().enumerate() {
        let share = total as usize / hubs.len() + usize::from(index < total as usize % hubs.len());
        let mut best: Vec<Point> = Vec::new();
        for _ in 0..STREET_TRIES {
            let mut offset = || (rng.range(0, 32) as i32 - 16) * CELL;
            let middle = hub.offset(offset(), offset());
            let away = middle.d2(*hub);
            let (near, far) = (10 * i64::from(CELL), 16 * i64::from(CELL));
            if away < near * near || away > far * far {
                continue;
            }
            let lots = street(world, rng, ground, middle);
            if lots.len() > best.len() {
                best = lots;
            }
            if best.len() >= share {
                break;
            }
        }
        rng.shuffle(&mut best);
        for at in best.into_iter().take(share) {
            plant(world, StructureKind::House, at);
            placed += 1;
        }
    }
    for _ in placed..total {
        if let Some(at) = scattered(world, rng, ground, StructureKind::House) {
            plant(world, StructureKind::House, at);
        }
    }
}

fn scattered(world: &World, rng: &mut Rng, ground: &Ground, kind: StructureKind) -> Option<Point> {
    (0..96).map(|_| anywhere(world, rng)).find(|at| ground.fits(world, kind, *at))
}

// 周围 5 格和 10 格处有多少个方向是山或水。
fn shelter(world: &World, at: Point) -> u32 {
    let (i, j) = (at.x / CELL, at.y / CELL);
    let rough = |(di, dj): (i32, i32)| {
        world.grid.contains(i + di, j + dj)
            && matches!(world.terrain[world.grid.index(i + di, j + dj)], Terrain::Wall | Terrain::River)
    };
    let ring =
        [(5, 0), (-5, 0), (0, 5), (0, -5), (7, 7), (-7, 7), (7, -7), (-7, -7), (10, 0), (-10, 0), (0, 10), (0, -10)];
    ring.into_iter().filter(|offset| rough(*offset)).count() as u32
}

// 从 seat 起长出一丛互相挨着的树，至多 size 棵，返回种下的棵数。
fn copse(world: &mut World, rng: &mut Rng, ground: &Ground, seat: Point, size: u32) -> u32 {
    let mut trees = vec![seat];
    for _ in 0..size * 6 {
        if trees.len() as u32 >= size {
            break;
        }
        let near = *rng.pick(&trees).unwrap_or(&seat);
        let shift = (rng.range(0, 2) as i32 - 1) * CELL;
        let side = if rng.chance_pct(50) { 2 * CELL } else { -2 * CELL };
        let at = if rng.chance_pct(50) { near.offset(side, shift) } else { near.offset(shift, side) };
        let apart = trees.iter().all(|t| (t.x - at.x).abs().max((t.y - at.y).abs()) >= 2 * CELL);
        if apart && ground.fits(world, StructureKind::Tree, at) {
            trees.push(at);
        }
    }
    for at in &trees {
        plant(world, StructureKind::Tree, *at);
    }
    trees.len() as u32
}

// Why: 《引擎实现说明》第 5 节：树几棵一丛紧挨着，几丛一片长在山脚和河岸；丛和丛之间留 3 格，部队穿得过去。
fn grow_groves(world: &mut World, rng: &mut Rng, ground: &Ground, total: u32) {
    let lone = total * LONE_TREE_PCT / 100;
    let mut left = total - lone;
    for _ in 0..total {
        if left == 0 {
            break;
        }
        let seat = (0..GROVE_SITES)
            .map(|_| anywhere(world, rng))
            .filter(|at| ground.fits(world, StructureKind::Tree, *at))
            .max_by_key(|at| shelter(world, *at).min(4));
        let Some(seat) = seat else { continue };
        let size = rng.range(GROVE_MIN, GROVE_MAX) as usize;
        let mut grove = vec![seat];
        let trees = rng.range(COPSE_MIN, COPSE_MAX).min(left);
        left -= copse(world, rng, ground, seat, trees);
        for _ in 0..size * 8 {
            if grove.len() >= size || left == 0 {
                break;
            }
            let mut offset = || (rng.range(0, 20) as i32 - 10) * CELL;
            let step = (offset(), offset());
            let Some(near) = rng.pick(&grove) else { break };
            let at = near.offset(step.0, step.1);
            if ground.fits(world, StructureKind::Tree, at) {
                let trees = rng.range(COPSE_MIN, COPSE_MAX).min(left);
                left -= copse(world, rng, ground, at, trees);
                grove.push(at);
            }
        }
    }
    for _ in 0..lone + left {
        if let Some(at) = scattered(world, rng, ground, StructureKind::Tree) {
            plant(world, StructureKind::Tree, at);
        }
    }
}

pub fn populate(world: &mut World) {
    let map = &world.rules.map;
    let count = world.players.len() as u32;
    let lots =
        [(StructureKind::House, map.houses_per_player * count), (StructureKind::Tree, map.trees_per_player * count)];
    let mut rng = Rng::derive(world.seed, Stream::Map, 0x7472_6565);
    let margin = i64::from(map.home_clear_radius + 4) * i64::from(CELL);
    let spawns: Vec<_> = world.structures.iter().filter(|s| s.kind == StructureKind::Core).map(|s| s.pos).collect();
    let mut entrances = vec![false; world.grid.cells()];
    for &cell in world.map.ramp_cells.iter().chain(&world.map.ford_cells) {
        entrances[cell] = true;
    }
    // Why: 桥头留出几格空地，树和民居不会把桥堵住。
    for bridge in world.structures.iter().filter(|s| s.kind == StructureKind::Bridge) {
        for (i, j) in bridge.footprint().grown(BRIDGEHEAD).cells().filter(|(i, j)| world.grid.contains(*i, *j)) {
            entrances[world.grid.index(i, j)] = true;
        }
    }
    let hubs: Vec<_> = world.hubs.iter().copied().filter(|&p| !world.high_at(p)).collect();
    let ground = Ground { spawns, margin, entrances };
    if map.natural_terrain {
        let (houses, trees) = (lots[0].1, lots[1].1);
        build_hamlets(world, &mut rng, &ground, &hubs, houses);
        grow_groves(world, &mut rng, &ground, trees);
        return;
    }
    for (kind, total) in lots {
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
                    anywhere(world, &mut rng)
                };
                ground.fits(world, kind, at).then_some(at)
            });
            if let Some(at) = at {
                plant(world, kind, at);
            }
        }
    }
}

pub fn capacity(world: &World, house: &Structure) -> usize {
    match house.kind {
        StructureKind::House => world.rules.map.garrison_capacity as usize,
        StructureKind::Fort => world.rules.fort_capacity(house.upgrade) as usize,
        _ => 0,
    }
}

pub fn habitable(world: &World, house: &Structure) -> bool {
    capacity(world, house) > 0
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
        && world.units.iter().filter(|v| v.order == Some(Order::Sheltered { target })).count() < capacity(world, s)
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
    let (pos, half, class) = (house.pos, house.half, world.units[i].class);
    let exit = (0..=world.grid.side).find_map(|step| spawn_point(world, pos, half + step * CELL, class, &[]));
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
