use snw_protocol::{Reason, Rejection};

use crate::events::destroyed_structure;
use crate::mechanisms::{capture, overdrive, strike};
use crate::placement::clear_sites;
use crate::world::{Accepted, Directive, Order, Structure, Training, Unit, World};

pub fn run(world: &mut World) {
    let mut accepted = std::mem::take(&mut world.scratch.accepted);
    draw_ids(world, &mut accepted);
    apply_scraps(world, &accepted);
    void_orphans(world, &mut accepted);
    void_build_conflicts(world, &mut accepted);
    apply_orders(world, &accepted);
    accepted.clear();
    world.scratch.accepted = accepted;
}

fn draw_ids(world: &mut World, accepted: &mut [Accepted]) {
    for entry in accepted.iter_mut() {
        if matches!(entry.directive, Directive::Build { .. } | Directive::Train { .. }) {
            entry.new_id = world.ids.draw();
        }
    }
}

fn apply_scraps(world: &mut World, accepted: &[Accepted]) {
    for entry in accepted {
        let Directive::Scrap { id } = entry.directive else {
            continue;
        };
        let Some(index) = world.structure_index(id) else {
            continue;
        };
        let structure = world.remove_structure(index);
        let notice = destroyed_structure(world.tick, &structure);
        world.scratch.notices.push(notice);
    }
}

fn reject_later(world: &mut World, entry: &mut Accepted, reason: Reason) {
    entry.voided = true;
    let rejection = Rejection { index: entry.index as i64, op: Some(entry.op.name().into()), reason };
    world.player_mut(entry.player).rejected.push(rejection);
}

fn void_orphans(world: &mut World, accepted: &mut [Accepted]) {
    for entry in accepted.iter_mut() {
        let orphaned = match &entry.directive {
            Directive::Upgrade { at, .. } | Directive::Train { at, .. } | Directive::Launch { at, .. } => {
                world.structure_index(*at).is_none()
            }
            Directive::Repair { at, target, .. } => {
                [*at, *target].iter().any(|id| world.structure(*id).is_none() && world.unit(*id).is_none())
            }
            Directive::Command { structures, .. } => structures.iter().any(|id| world.structure_index(*id).is_none()),
            _ => false,
        };
        if orphaned {
            reject_later(world, entry, Reason::NoSuchEntity);
        }
    }
}

fn void_build_conflicts(world: &mut World, accepted: &mut [Accepted]) {
    let builds: Vec<(Structure, u32)> = accepted
        .iter()
        .filter_map(|entry| match entry.directive {
            Directive::Build { kind, center } => Some((site(world, entry, kind, center), entry.player)),
            _ => None,
        })
        .collect();
    for entry in accepted.iter_mut() {
        let Directive::Build { kind, center } = entry.directive else {
            continue;
        };
        let mine = site(world, entry, kind, center);
        let contested = builds
            .iter()
            .any(|(other, player)| *player != entry.player && snw_geometry::body::overlaps(mine.body(), other.body()));
        if contested {
            reject_later(world, entry, Reason::Blocked);
        }
    }
}

fn site(
    world: &World,
    entry: &Accepted,
    kind: snw_protocol::StructureKind,
    center: snw_geometry::grid::Point,
) -> Structure {
    let max_hp = world.structure_max_hp(kind, entry.player);
    Structure {
        hp: (max_hp * world.rules.network.site_hp_pct / 100).max(1),
        built: false,
        ..world.new_structure(entry.new_id, kind, entry.player, center)
    }
}

fn assign(unit: &mut Unit, order: Option<Order>, queued: bool) {
    match order {
        None => {
            unit.order = None;
            unit.queue.clear();
            unit.begin_order();
        }
        Some(order) if !queued || unit.order.is_none() => {
            unit.order = Some(order);
            unit.queue.clear();
            unit.begin_order();
        }
        Some(order) => unit.queue.push(order),
    }
}

// Why: 规则 9.3：步兵收到新的不排队指令时，正在走的引导作废。
fn command(world: &mut World, units: &[u32], structures: &[u32], order: Option<Order>, queued: bool) {
    for id in units {
        let Some(index) = world.unit_index(*id) else {
            continue;
        };
        let replaced = order.is_none() || !queued;
        if replaced && world.units[index].is_sheltered() {
            crate::mechanisms::garrison::exit(world, index);
        }
        let unit = &mut world.units[index];
        let interrupted = replaced && unit.channel.take().is_some();
        assign(unit, order, queued);
        if interrupted {
            let owner = unit.owner;
            capture::broken(world, owner, *id);
        }
    }
    let target = match order {
        Some(Order::Attack { target }) => Some(target),
        _ => None,
    };
    for id in structures {
        if let Some(index) = world.structure_index(*id) {
            let structure = &mut world.structures[index];
            structure.assigned = target;
            structure.engaged = None;
        }
    }
}

fn apply_orders(world: &mut World, accepted: &[Accepted]) {
    let mut sites = Vec::new();
    let mut arrivals = Vec::new();
    for entry in accepted.iter().filter(|entry| !entry.voided) {
        match &entry.directive {
            Directive::Build { kind, center } => {
                world.player_mut(entry.player).energy -= world.structure_cost(*kind);
                let structure = site(world, entry, *kind, *center);
                // 桥的工地不挡路，站在上面的单位不用让开。
                if *kind != snw_protocol::StructureKind::Bridge {
                    sites.push(structure.id);
                }
                world.insert_structure(structure);
            }
            Directive::Upgrade { at, branch, cost } => {
                if let Some(i) = world.structure_index(*at) {
                    world.player_mut(entry.player).energy -= cost;
                    let s = &mut world.structures[i];
                    s.upgrade = Some(*branch);
                    if *branch == snw_protocol::Upgrade::Reinforced {
                        s.hp += world.rules.tactics.map_or(0, |t| t.relay_hp);
                    }
                    world.grid_dirty |= s.kind == snw_protocol::StructureKind::Relay;
                }
            }
            Directive::Train { at, kind, cost } => {
                world.player_mut(entry.player).energy -= cost;
                if let Some(index) = world.structure_index(*at) {
                    let training =
                        Training { kind: *kind, paid: *cost, unit_id: entry.new_id, done_ms: 0, waiting: false };
                    world.structures[index].training = Some(training);
                }
            }
            Directive::Command { units, structures, order, queued } => {
                command(world, units, structures, *order, *queued)
            }
            Directive::Stance { units, mode } => {
                for id in units {
                    if let Some(index) = world.unit_index(*id) {
                        world.units[index].stance = *mode;
                    }
                }
            }
            Directive::Give { to, amount } => {
                world.player_mut(entry.player).energy -= amount;
                arrivals.push((*to, amount * world.rules.economy.give_efficiency_pct / 100));
            }
            Directive::Radar { at, decoy, cost } => {
                crate::mechanisms::strategy::radar(world, entry.player, *at, *decoy, *cost)
            }
            Directive::Repair { at, target, cost } => {
                crate::mechanisms::strategy::repair(world, entry.player, *at, *target, *cost)
            }
            Directive::Launch { at, to, cost } => strike::launch(world, entry.player, *at, *to, *cost),
            Directive::Overdrive { id } => {
                if let Some(index) = world.structure_index(*id) {
                    overdrive::start(world, index);
                }
            }
            Directive::Scrap { .. } => {}
        }
    }
    clear_sites(world, &sites);
    for (to, amount) in arrivals {
        world.player_mut(to).energy += amount;
    }
}
