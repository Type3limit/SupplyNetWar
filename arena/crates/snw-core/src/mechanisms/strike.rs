use snw_geometry::body::{Body, edge_within};
use snw_geometry::grid::Point;
use snw_protocol::rules::StrikeRules;
use snw_protocol::{Event, Power, StrikeView, StructureKind};

use crate::phases::combat::wound;
use crate::world::{Notice, World};

// 编号和单位、建筑用同一个计数器，防空炮火拿它当目标。旧规则里导弹打不下来，编号和耐久都是 0。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Strike {
    pub id: u32,
    pub hp: u32,
    pub by: u32,
    pub from: Point,
    pub at: Point,
    pub left_ms: u32,
}

// Why: 规则 5.10：发射井只在主电网里充能；断电、重启或主人限电时停下，已经充的不掉。
pub fn charge(world: &mut World) {
    let Some(rules) = world.rules.strike else { return };
    let elapsed = world.rules.game.tick_ms;
    for index in 0..world.structures.len() {
        let silo = &world.structures[index];
        let charging = silo.kind == StructureKind::Silo
            && World::is_working(silo)
            && silo.power == Power::Grid
            && !world.player(silo.owner).brownout;
        if charging {
            let silo = &mut world.structures[index];
            silo.arm_ms = (silo.arm_ms + elapsed).min(rules.charge_ms);
        }
    }
}

pub fn launch(world: &mut World, player: u32, at: u32, to: Point, cost: u32) {
    let (Some(rules), Some(index)) = (world.rules.strike, world.structure_index(at)) else { return };
    let silo = &mut world.structures[index];
    silo.arm_ms = 0;
    let from = silo.pos;
    world.player_mut(player).energy -= cost;
    let (id, hp) = rules.intercept.map_or((0, 0), |intercept| (world.ids.draw(), intercept.hp));
    world.strikes.push(Strike { id, hp, by: player, from, at: to, left_ms: rules.flight_ms });
    let event = Event::Launched { tick: world.tick, id: at, by: player, x: to.x, y: to.y };
    world.scratch.notices.push(Notice::All(event));
}

// 规则 5.11：够得着的敌方导弹里最先落地的那一枚。
// Why: 这个 tick 就要落地的不算，画面那边才分得清少了的导弹是落了地还是被打下来的。
pub(crate) fn incoming(world: &World, team: u32, body: Body, range: u32) -> Option<u32> {
    let window = world.rules.strike?.intercept?.window_ms;
    let low = |strike: &&Strike| strike.left_ms > world.rules.game.tick_ms && strike.left_ms <= window;
    let hostile = |strike: &&Strike| world.player(strike.by).team != team;
    let near = |strike: &&Strike| edge_within(body, Body::circle(strike.at, 0), range);
    let missiles = world.strikes.iter().filter(low).filter(hostile).filter(near);
    missiles.min_by_key(|strike| (strike.left_ms, strike.id)).map(|strike| strike.id)
}

// 防空炮火打中导弹；耐久打光就在半空炸掉，落点平安无事。
pub(crate) fn hit(world: &mut World, id: u32, damage: u32, by: u32) {
    let Some(index) = world.strikes.iter().position(|strike| strike.id == id) else { return };
    let strike = &mut world.strikes[index];
    strike.hp = strike.hp.saturating_sub(damage);
    if strike.hp == 0 {
        let Strike { at, .. } = world.strikes.remove(index);
        let event = Event::Intercepted { tick: world.tick, id, by, x: at.x, y: at.y };
        world.scratch.notices.push(Notice::All(event));
    }
}

// 推进飞行中的导弹，落地的当场炸开；返回这个 tick 有没有落地的。
pub(crate) fn land(world: &mut World) -> bool {
    let Some(rules) = world.rules.strike else { return false };
    let elapsed = world.rules.game.tick_ms;
    let mut landed = Vec::new();
    world.strikes.retain_mut(|strike| {
        strike.left_ms = strike.left_ms.saturating_sub(elapsed);
        if strike.left_ms == 0 {
            landed.push(*strike);
        }
        strike.left_ms > 0
    });
    for strike in &landed {
        blast(world, *strike, rules);
    }
    !landed.is_empty()
}

// Why: 规则 5.10：圈里的单位和建筑不分敌我一律受伤，护甲和掩体都不算；核心按比例减免，一枚导弹打不掉一座核心；中立设施打不坏。
fn blast(world: &mut World, strike: Strike, rules: StrikeRules) {
    let center = Body::circle(strike.at, 0);
    for unit in &mut world.units {
        if edge_within(center, unit.body(), rules.radius) {
            unit.hp = unit.hp.saturating_sub(rules.damage);
            world.scratch.notices.push(Notice::Damaged { player: unit.owner, id: unit.id, amount: rules.damage });
        }
    }
    for structure in &mut world.structures {
        if structure.kind.is_facility() || !edge_within(center, structure.body(), rules.radius) {
            continue;
        }
        let pct = if structure.kind == StructureKind::Core { rules.core_damage_pct } else { 100 };
        let amount = wound(structure, rules.damage * pct / 100, world.rules.combat.core_loss);
        if structure.owner != 0 && amount > 0 {
            world.scratch.notices.push(Notice::Damaged { player: structure.owner, id: structure.id, amount });
        }
    }
    let event = Event::Struck { tick: world.tick, by: strike.by, x: strike.at.x, y: strike.at.y };
    world.scratch.notices.push(Notice::All(event));
}

pub fn views(world: &World) -> Vec<StrikeView> {
    world
        .strikes
        .iter()
        .map(|strike| StrikeView {
            id: (strike.id != 0).then_some(strike.id),
            by: strike.by,
            x: strike.at.x,
            y: strike.at.y,
            lands_in_ms: strike.left_ms,
            hp: (strike.id != 0).then_some(strike.hp),
        })
        .collect()
}
