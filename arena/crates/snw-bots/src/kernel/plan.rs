use snw_protocol::{Point, Power, StructureKind, StructureView, UnitKind};

use crate::geometry::{cells, d2, within};
use crate::kernel::network::{Network, Step, reach};
use crate::orders::Orders;
use crate::situation::{Situation, site_of, working};

const DANGER_CELLS: i32 = 24;
const SPARE_ENERGY: u32 = 220;
const MOST_FACTORIES: usize = 3;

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

// 近的、分值高的排在前面。
pub fn hubs_by_distance(situation: &Situation) -> Vec<Point> {
    let memory = situation.memory;
    let mut hubs = memory.hubs.clone();
    hubs.sort_by_key(|hub| (d2(*hub, memory.home) * 100 / i64::from(memory.worth(*hub).max(1)), hub.y, hub.x));
    hubs
}

pub fn hubs_held(situation: &Situation) -> Vec<Point> {
    hubs_by_distance(situation)
        .into_iter()
        .filter(|hub| situation.my_structures().any(|structure| site_of(structure) == *hub))
        .collect()
}

pub fn claim_hubs(
    network: &Network,
    situation: &mut Situation,
    orders: &mut Orders,
    count: usize,
    spacing: i32,
) -> Step {
    visit_hubs(network, situation, orders, count, spacing, true)
}

pub fn visit_hubs(
    network: &Network,
    situation: &mut Situation,
    orders: &mut Orders,
    count: usize,
    spacing: i32,
    expand: bool,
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
        if !expand || situation.danger_near(hub, cells(DANGER_CELLS)) {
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

// Why: 一座兵工厂每秒只练得掉三四点能量，收入比这多时钱越攒越多；攒下一笔就再开一座，等上一座完工再看要不要接着开。
pub fn keep_factories(
    network: &Network,
    situation: &mut Situation,
    orders: &mut Orders,
    at: Point,
    radius: i32,
) -> Step {
    let factories = || situation.my_structures().filter(|structure| structure.kind == StructureKind::Factory);
    let more = orders.energy >= SPARE_ENERGY && factories().all(|structure| structure.built);
    let count = if more { (factories().count() + 1).min(MOST_FACTORIES) } else { 1 };
    keep_near(network, situation, orders, StructureKind::Factory, at, count, radius)
}

// 附近的防御塔不论哪一种，凑够 count 座为止。
pub fn keep_towers(
    network: &Network,
    situation: &mut Situation,
    orders: &mut Orders,
    kind: StructureKind,
    at: Point,
    count: usize,
    radius: i32,
) -> Step {
    if towers_near(situation, at, radius) >= count {
        return Step::Arrived;
    }
    network.place(situation, orders, kind, at, |site| within(site, at, radius))
}

pub fn towers_near(situation: &Situation, at: Point, radius: i32) -> usize {
    let armed = |structure: &&StructureView| {
        structure.kind != StructureKind::Core
            && situation.memory.rules.structures[structure.kind].weapon().is_some()
            && within(site_of(structure), at, radius)
    };
    situation.my_structures().filter(armed).count()
}

// 离前线远的一侧，放怕挨打又贵的建筑。
pub fn rear(memory: &crate::memory::MapMemory, distance: i32) -> Point {
    memory.clamp(crate::geometry::toward(memory.home, memory.map_center(), -distance), cells(6))
}

// Why: 机场和发射井都贵，规则里有、家里还没有时才造；造了几座由调用方决定。
pub fn keep_costly(
    network: &Network,
    situation: &mut Situation,
    orders: &mut Orders,
    kind: StructureKind,
    at: Point,
    radius: i32,
) -> Step {
    if !situation.memory.rules.structures[kind].buildable || count_mine(situation, kind) > 0 {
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
