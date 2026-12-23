use std::collections::BTreeMap;

use snw_geometry::body::edge_within;
use snw_protocol::{ChannelOp, Event, Power, StructureKind, UnitKind};

use crate::world::{Channel, Notice, Order, Structure, World, team_bit};

// Why: 规则 9.1：熄灭的敌方建筑可以夺取，核心、墙体和工地不能；是否熄灭按最近一次电网重算的结果判断。
pub fn capturable(structure: &Structure, team: u32) -> bool {
    structure.built
        && !structure.kind.is_landmark()
        && !matches!(
            structure.kind,
            StructureKind::Core
                | StructureKind::Wall
                | StructureKind::Fort
                | StructureKind::SupplyStation
                | StructureKind::Watchtower
        )
        && structure.team != team
        && structure.power == Power::Unpowered
}

pub fn broken(world: &mut World, owner: u32, unit: u32) {
    let event = Event::ChannelBroken { tick: world.tick, id: unit, op: ChannelOp::Capture };
    world.scratch.notices.push(Notice::Owner { player: owner, event });
}

enum Step {
    Wait,
    Finish,
    Break,
    Start(u32),
    Advance,
}

fn step_of(world: &World, index: usize) -> Step {
    let unit = &world.units[index];
    let Some(Order::Capture { target }) = unit.order else {
        return if unit.channel.is_some() { Step::Break } else { Step::Wait };
    };
    let structure = world.structure(target).filter(|structure| capturable(structure, unit.team));
    match (unit.channel, structure) {
        (Some(_), None) => Step::Break,
        (None, None) => Step::Finish,
        (Some(channel), Some(structure)) if structure.owner != channel.owner || world.is_starved(unit) => Step::Break,
        (Some(_), Some(_)) => Step::Advance,
        (None, Some(structure)) => {
            let near = edge_within(unit.body(), structure.body(), world.rules.capture.range);
            if near && !world.is_starved(unit) && unit.kind == UnitKind::Infantry {
                Step::Start(structure.owner)
            } else {
                Step::Wait
            }
        }
    }
}

// Why: 规则 9.2、9.3 和 16.2：第 5 步里，走到距离内的步兵开始引导，开始的 tick 算第 1 个；已在引导的推进；目标不再可夺、易主或步兵断粮时引导作废，指令随之完成。
pub fn advance(world: &mut World) {
    let tick_ms = world.rules.game.tick_ms;
    let channel_ms = world.rules.capture.channel_ms;
    let mut finished: BTreeMap<u32, Vec<usize>> = BTreeMap::new();
    for index in 0..world.units.len() {
        match step_of(world, index) {
            Step::Wait => {}
            Step::Finish => world.units[index].finish_order(),
            Step::Break => {
                let unit = &mut world.units[index];
                unit.channel = None;
                if matches!(unit.order, Some(Order::Capture { .. })) {
                    unit.finish_order();
                }
                let (owner, id) = (unit.owner, unit.id);
                broken(world, owner, id);
            }
            Step::Start(owner) => {
                let unit = &mut world.units[index];
                let Some(Order::Capture { target }) = unit.order else {
                    continue;
                };
                unit.channel = Some(Channel { op: ChannelOp::Capture, target, owner, done_ms: tick_ms });
                if tick_ms >= channel_ms {
                    finished.entry(target).or_default().push(index);
                }
            }
            Step::Advance => {
                let unit = &mut world.units[index];
                let Some(channel) = unit.channel.as_mut() else {
                    continue;
                };
                channel.done_ms += tick_ms;
                if channel.done_ms >= channel_ms {
                    finished.entry(channel.target).or_default().push(index);
                }
            }
        }
    }
    for (target, units) in finished {
        complete(world, target, &units);
    }
}

// Why: 规则 9.5：不同队伍同一 tick 完成对同一座建筑的引导，全部失败；同一队的归其中编号最小的步兵的主人。
fn complete(world: &mut World, target: u32, units: &[usize]) {
    let first = world.units[units[0]].team;
    let contested = units.iter().any(|index| world.units[*index].team != first);
    let winner = units.iter().map(|index| &world.units[*index]).min_by_key(|unit| unit.id).map_or(0, |unit| unit.owner);
    for index in units {
        let unit = &mut world.units[*index];
        unit.channel = None;
        unit.finish_order();
        if contested {
            let (owner, id) = (unit.owner, unit.id);
            broken(world, owner, id);
        }
    }
    if let Some(index) = world.structure_index(target).filter(|_| !contested) {
        transfer(world, index, winner);
    }
}

// Why: 规则 9.4：易主后保留位置、编号、生命值（不超过新上限）、电量和超载过热计时，清除训练、指定目标和武器冷却；从当 tick 的第 6 步起按新主人的电网重算供电。
fn transfer(world: &mut World, index: usize, owner: u32) {
    let team = world.player(owner).team;
    let max_hp = world.structure_max_hp(world.structures[index].kind, owner) + world.bonus_hp(&world.structures[index]);
    let tick = world.tick;
    let structure = &mut world.structures[index];
    let from = structure.owner;
    let witnesses = structure.seen_by | team_bit(structure.team) | team_bit(team);
    structure.owner = owner;
    structure.emergency_seconds = 0;
    structure.arm_ms = 0;
    structure.team = team;
    structure.hp = structure.hp.min(max_hp);
    structure.training = None;
    structure.attack_cd = 0;
    structure.assigned = None;
    structure.engaged = None;
    structure.seen_by |= team_bit(team);
    let (id, pos) = (structure.id, structure.pos);
    world.grid_dirty = true;
    world.index.structures_dirty = true;
    world.team_mut(team).memory.remove(&id);
    let event = Event::Captured { tick, id, from, to: owner, x: pos.x, y: pos.y };
    world.scratch.notices.push(Notice::Witnessed { owner: from, seen_by: witnesses, event });
}
