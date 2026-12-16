use snw_protocol::{Point, Power, StructureKind, StructureView, UnitKind};

use crate::geometry::{cells, d2, within};
use crate::kernel::network::{Network, Step, reach};
use crate::orders::Orders;
use crate::situation::{Situation, site_of, working};

const DANGER_CELLS: i32 = 24;

pub fn count_mine(situation: &Situation, kind: StructureKind) -> usize {
    situation.my_structures().filter(|structure| structure.kind == kind).count()
}

pub fn occupied<'a>(situation: &Situation<'a>, center: Point) -> Option<&'a StructureView> {
    situation.state.structures.iter().find(|structure| site_of(structure) == center)
}

pub fn open_ores(situation: &Situation, network: &Network, reach_cells: i32) -> Vec<Point> {
    let memory = situation.memory;
    let mut ores: Vec<(i64, Point)> = memory
        .ores()
        .filter(|ore| ore.reserve != Some(0))
        .map(|ore| ore.center)
        .filter(|ore| within(*ore, memory.home, cells(reach_cells)))
        .filter(|ore| occupied(situation, *ore).is_none() && network.open(*ore))
        .filter(|ore| !situation.danger_near(*ore, cells(DANGER_CELLS)))
        .map(|ore| (situation.nearest_anchor(ore).map_or(i64::MAX, |anchor| d2(anchor, ore)), ore))
        .collect();
    ores.sort_by_key(|(cost, ore)| (*cost, d2(*ore, memory.home), ore.y, ore.x));
    ores.into_iter().map(|(_, ore)| ore).collect()
}

// Why: 一次只朝一个目标铺线，等这一节完工再铺下一节，免得能量被几条半截的线路分散。
pub fn reach_and_build(
    network: &Network,
    situation: &mut Situation,
    orders: &mut Orders,
    kind: StructureKind,
    target: Point,
    spacing: i32,
) -> Step {
    let pending = Network::pending(situation);
    match network.extend(situation, orders, target, spacing, &pending) {
        Step::Arrived => network.build_at(situation, orders, kind, target),
        other => other,
    }
}

pub fn grow_extractors(
    network: &Network,
    situation: &mut Situation,
    orders: &mut Orders,
    want: usize,
    reach_cells: i32,
    spacing: i32,
) -> Step {
    if count_mine(situation, StructureKind::Extractor) >= want {
        return Step::Arrived;
    }
    let link = reach(&situation.memory.rules);
    for ore in open_ores(situation, network, reach_cells) {
        let anchored = situation.nearest_anchor(ore).is_some_and(|anchor| within(anchor, ore, link));
        if anchored {
            match network.build_at(situation, orders, StructureKind::Extractor, ore) {
                Step::Stuck => continue,
                step => return step,
            }
        }
        match reach_and_build(network, situation, orders, StructureKind::Extractor, ore, spacing) {
            Step::Stuck => continue,
            step => return step,
        }
    }
    Step::Stuck
}

pub fn hubs_by_distance(situation: &Situation) -> Vec<Point> {
    let memory = situation.memory;
    let mut hubs = memory.hubs.clone();
    hubs.sort_by_key(|hub| (d2(*hub, memory.home), hub.y, hub.x));
    hubs
}

pub fn claim_hubs(
    network: &Network,
    situation: &mut Situation,
    orders: &mut Orders,
    count: usize,
    spacing: i32,
) -> Step {
    let me = situation.memory.me;
    let mut claimed = 0;
    for hub in hubs_by_distance(situation) {
        if claimed >= count {
            return Step::Arrived;
        }
        match occupied(situation, hub) {
            Some(structure) if structure.owner == me => {
                claimed += 1;
                if structure.built && structure.power != Power::Grid && !situation.danger_near(hub, cells(DANGER_CELLS))
                {
                    let pending = Network::pending(situation);
                    let step = network.extend(situation, orders, hub, spacing, &pending);
                    if !matches!(step, Step::Arrived | Step::Stuck) {
                        return step;
                    }
                }
                continue;
            }
            Some(_) => continue,
            None => {}
        }
        if situation.danger_near(hub, cells(DANGER_CELLS)) {
            continue;
        }
        match reach_and_build(network, situation, orders, StructureKind::Hubstation, hub, spacing) {
            Step::Stuck => continue,
            step => return step,
        }
    }
    Step::Arrived
}

pub fn mine_near(situation: &Situation, kind: StructureKind, at: Point, radius: i32) -> usize {
    situation
        .my_structures()
        .filter(|structure| structure.kind == kind && within(site_of(structure), at, radius))
        .count()
}

pub fn keep_near(
    network: &Network,
    situation: &mut Situation,
    orders: &mut Orders,
    kind: StructureKind,
    at: Point,
    count: usize,
    radius: i32,
) -> Step {
    if mine_near(situation, kind, at, radius) >= count {
        return Step::Arrived;
    }
    network.place(situation, orders, kind, at, |site| within(site, at, radius))
}

pub fn trainers<'s>(situation: &'s Situation, kind: UnitKind) -> Vec<&'s StructureView> {
    let rules = &situation.memory.rules;
    situation
        .my_structures()
        .filter(|structure| {
            structure.power == Power::Grid
                && working(structure)
                && matches!(structure.training, Some(None))
                && rules.structures[structure.kind].trains.as_ref().is_some_and(|list| list.contains(&kind))
        })
        .collect()
}

pub fn train_one(situation: &Situation, orders: &mut Orders, kind: UnitKind) -> bool {
    let mut options = trainers(situation, kind);
    options.sort_by_key(|structure| (structure.kind != StructureKind::Core, structure.id));
    options.into_iter().any(|trainer| orders.train(situation, trainer.id, kind))
}

// Why: 按人口比例补最缺的兵种；比例写成整数权重，能训练这个兵种的建筑都忙时换下一个。
pub fn train_mix(situation: &Situation, orders: &mut Orders, mix: &[(UnitKind, u32)]) -> Step {
    let rules = &situation.memory.rules;
    let have = |kind| situation.count_units(kind) * rules.units[kind].pop;
    let total_weight: u32 = mix.iter().map(|(_, weight)| weight).sum();
    if total_weight == 0 {
        return Step::Stuck;
    }
    let total_have: u32 = mix.iter().map(|(kind, _)| have(*kind)).sum::<u32>() + 1;
    let mut wanted: Vec<(i64, UnitKind)> = mix
        .iter()
        .filter(|(_, weight)| *weight > 0)
        .map(|(kind, weight)| {
            let share = i64::from(have(*kind)) * i64::from(total_weight);
            (share - i64::from(*weight) * i64::from(total_have), *kind)
        })
        .collect();
    wanted.sort_by_key(|(deficit, kind)| (*deficit, *kind as usize));
    for (_, kind) in wanted {
        let spec = &rules.units[kind];
        if orders.pop + spec.pop > rules.game.pop_cap {
            continue;
        }
        if orders.energy < spec.cost && !trainers(situation, kind).is_empty() {
            return Step::Short;
        }
        if train_one(situation, orders, kind) {
            return Step::Ordered(situation.memory.home);
        }
    }
    Step::Stuck
}

pub fn staging(memory: &crate::memory::MapMemory, target: Point, from: Point, reach: i32) -> Point {
    memory.clamp(crate::geometry::toward(target, from, reach), cells(6))
}

pub fn direct_extractor(network: &Network, situation: &mut Situation, orders: &mut Orders) -> Step {
    let link = reach(&situation.memory.rules);
    for ore in open_ores(situation, network, situation.memory.side) {
        if situation.nearest_anchor(ore).is_some_and(|anchor| within(anchor, ore, link)) {
            match network.build_at(situation, orders, StructureKind::Extractor, ore) {
                Step::Stuck => continue,
                step => return step,
            }
        }
    }
    Step::Stuck
}
