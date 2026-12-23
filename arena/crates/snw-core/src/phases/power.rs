use snw_geometry::line::segment_enters;
use snw_protocol::{Event, Power, StructureKind};

use crate::mechanisms::{overdrive, storm};
use crate::world::{Component, Notice, Structure, World};

pub(crate) fn recompute(world: &mut World) {
    storm::turn(world);
    if world.grid_dirty {
        rebuild_components(world);
        world.grid_dirty = false;
    }
    evaluate_components(world);
    apply_power(world);
}

fn conducts(world: &World, structure: &Structure) -> bool {
    structure.built
        && !structure.kind.is_landmark()
        && !structure.kind.is_fieldwork()
        && structure.kind != StructureKind::Wall
        && world.team(structure.team).eliminated_tick.is_none()
}

fn find(parent: &mut [usize], mut node: usize) -> usize {
    let mut root = node;
    while parent[root] != root {
        root = parent[root];
    }
    while parent[node] != root {
        let next = parent[node];
        parent[node] = root;
        node = next;
    }
    root
}

// Why: 规则 4.1、10.3 和 11.4：超载中的中继塔用超载的上限且不受磁暴影响；其余建筑磁暴时一律用磁暴的上限，平时高地上的中继塔用高地的上限。
fn link_limit(world: &World, structure: &Structure, storm: bool) -> u32 {
    let network = &world.rules.network;
    let base = if let Some(limit) = overdrive::relay_limit(world, structure) {
        limit
    } else if storm {
        world.rules.storm.link_range
    } else if structure.kind == StructureKind::Relay && structure.high {
        network.high_relay_link_range
    } else {
        network.link_range
    };
    if structure.upgrade == Some(snw_protocol::Upgrade::Reach) {
        base + world.rules.tactics.map_or(0, |t| t.relay_bonus)
    } else {
        base
    }
}

// Why: 规则 4.1 和 11.4：两端上限不同时取较大的；只要有一端是过热的中继塔，上限固定为过热的上限；岩壁挡住的线段不连。
fn linked(world: &World, a: &Structure, b: &Structure, storm: bool) -> bool {
    let limit = if overdrive::overheated_relay(a) || overdrive::overheated_relay(b) {
        world.rules.overdrive.overheat_relay_link_range
    } else {
        link_limit(world, a, storm).max(link_limit(world, b, storm))
    };
    let limit = i64::from(limit);
    a.team == b.team
        && conducts(world, b)
        && a.pos.d2(b.pos) <= limit * limit
        && !segment_enters(a.pos, b.pos, |i, j| world.is_wall_cell(i, j))
}

fn each_link(world: &World, found: &mut Vec<u32>, mut visit: impl FnMut(usize, usize)) {
    let network = &world.rules.network;
    let reach = network
        .link_range
        .max(network.high_relay_link_range)
        .max(world.rules.overdrive.relay_link_range)
        .max(world.rules.storm.link_range) as i32
        + world.rules.tactics.map_or(0, |t| t.relay_bonus) as i32;
    let storm = world.is_storm_tick(world.tick);
    for index in 0..world.structures.len() {
        let structure = &world.structures[index];
        if !conducts(world, structure) {
            continue;
        }
        world.structures_near(structure.pos, reach, found);
        for other in found.iter().map(|other| *other as usize).filter(|other| *other > index) {
            if linked(world, structure, &world.structures[other], storm) {
                visit(index, other);
            }
        }
    }
}

impl World {
    pub fn links(&mut self, links: &mut Vec<(u32, u32)>) {
        self.refresh_structure_index();
        links.clear();
        let mut found = Vec::new();
        each_link(self, &mut found, |a, b| links.push((self.structures[a].id, self.structures[b].id)));
    }
}

fn rebuild_components(world: &mut World) {
    world.refresh_structure_index();
    let count = world.structures.len();
    let mut parent = std::mem::take(&mut world.scratch.union_parent);
    let mut found = std::mem::take(&mut world.scratch.found);
    parent.clear();
    parent.extend(0..count);
    each_link(world, &mut found, |index, other| {
        let (a, b) = (find(&mut parent, index), find(&mut parent, other));
        parent[a.max(b)] = a.min(b);
    });
    world.components.clear();
    let mut label = vec![u32::MAX; count];
    for index in 0..count {
        if !conducts(world, &world.structures[index]) {
            world.structures[index].component = None;
            continue;
        }
        let root = find(&mut parent, index);
        if label[root] == u32::MAX {
            label[root] = world.components.len() as u32;
            world.components.push(Component::default());
        }
        world.components[label[root] as usize].size += 1;
        world.structures[index].component = Some(label[root]);
    }
    world.scratch.union_parent = parent;
    world.scratch.found = found;
}

fn evaluate_components(world: &mut World) {
    for component in &mut world.components {
        component.has_core = false;
        component.has_charge = false;
        component.charging = false;
    }
    for structure in &world.structures {
        let Some(label) = structure.component else {
            continue;
        };
        let component = &mut world.components[label as usize];
        component.has_core |= structure.kind == StructureKind::Core;
        component.has_charge |= world.rules.structures[structure.kind].storage().is_some() && structure.charge > 0;
    }
}

pub(crate) fn component_power(component: &Component) -> Power {
    if component.has_core {
        Power::Grid
    } else if component.has_charge {
        Power::Island
    } else {
        Power::Unpowered
    }
}

fn apply_power(world: &mut World) {
    let tick = world.tick;
    for index in 0..world.structures.len() {
        let structure = &world.structures[index];
        if !structure.built || structure.kind.is_landmark() {
            continue;
        }
        let power =
            structure.component.map_or(Power::Unpowered, |label| component_power(&world.components[label as usize]));
        let mut reboot_ms = world.reboot_ms(structure.owner);
        if structure.upgrade == Some(snw_protocol::Upgrade::Reinforced)
            && let Some(t) = world.rules.tactics
        {
            reboot_ms = reboot_ms * t.reboot_pct / 100;
        }
        let structure = &mut world.structures[index];
        if !structure.joined_grid {
            structure.joined_grid = true;
            structure.power = power;
            structure.reboot_ms = 0;
            continue;
        }
        if structure.power == power {
            continue;
        }
        if structure.power == Power::Unpowered {
            structure.reboot_ms = reboot_ms;
        }
        if power == Power::Unpowered {
            structure.reboot_ms = 0;
        }
        structure.power = power;
        let event = Event::PowerChanged { tick, id: structure.id, power };
        world.scratch.notices.push(Notice::Owner { player: structure.owner, event });
    }
}
