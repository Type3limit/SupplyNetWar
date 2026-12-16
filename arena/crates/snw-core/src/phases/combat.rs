use snw_geometry::body::{Body, edge_within};
use snw_protocol::{Event, Stance, StructureKind, Weapon};

use crate::events::{destroyed_structure, destroyed_unit};
use crate::mechanisms::overdrive;
use crate::world::{Notice, Order, Structure, World, team_bit};

#[derive(Clone, Copy)]
pub(crate) struct Target {
    pub id: u32,
    pub team: u32,
    pub body: Body,
    pub armor: u32,
    pub seen_by: u64,
    pub structure: bool,
    pub high: bool,
}

impl Target {
    pub fn hostile_to(&self, team: u32) -> bool {
        self.team != team && self.seen_by & team_bit(team) != 0
    }
}

pub(crate) fn target_of(world: &World, id: u32) -> Option<Target> {
    if let Some(unit) = world.unit(id) {
        if unit.is_sheltered() {
            return None;
        }
        return Some(Target {
            id,
            team: unit.team,
            body: unit.body(),
            armor: world.rules.units[unit.kind].armor,
            seen_by: unit.seen_by,
            structure: false,
            high: world.is_unit_high(unit),
        });
    }
    let structure = world.structure(id)?;
    Some(Target {
        id,
        team: structure.team,
        body: structure.body(),
        armor: 0,
        seen_by: structure.seen_by,
        structure: true,
        high: structure.high,
    })
}

pub(crate) fn within_band(attacker: Body, target: Body, reach: u32, min_range: u32) -> bool {
    edge_within(attacker, target, reach) && (min_range == 0 || !edge_within(attacker, target, min_range))
}

#[derive(Clone, Copy)]
enum Shooter {
    Unit(usize),
    Structure(usize),
}

#[derive(Clone, Copy)]
struct Shot {
    shooter: Shooter,
    target: u32,
    damage: u32,
    cooldown_ms: u32,
}

pub fn run(world: &mut World) {
    world.refresh_structure_index();
    world.refresh_unit_index();
    let mut shots = Vec::new();
    aim_units(world, &mut shots);
    aim_structures(world, &mut shots);
    resolve(world, &shots);
}

fn keep_closer(best: &mut Option<(i64, u32)>, key: (i64, u32)) {
    if best.is_none_or(|best| key < best) {
        *best = Some(key);
    }
}

struct Aim<'a> {
    body: Body,
    team: u32,
    reach: u32,
    range: u32,
    min_range: u32,
    downhill: u32,
    abandoned: &'a [u32],
}

impl Aim<'_> {
    fn bonus(&self, target_high: bool) -> u32 {
        if target_high { 0 } else { self.downhill }
    }

    fn within_reach(&self, target: Body, target_high: bool) -> bool {
        within_band(self.body, target, self.reach + self.bonus(target_high), self.min_range)
    }

    // Why: 放弃过的目标（规则 7.6）只在射程内才算数，不再按选择范围去追它。
    fn allows(&self, id: u32, target: Body, target_high: bool) -> bool {
        !self.abandoned.contains(&id)
            || within_band(self.body, target, self.range + self.bonus(target_high), self.min_range)
    }

    fn in_range(&self, target: &Target) -> bool {
        within_band(self.body, target.body, self.range + self.bonus(target.high), self.min_range)
    }
}

fn select_unit(world: &World, aim: &Aim) -> Option<u32> {
    let bit = team_bit(aim.team);
    let around = (aim.reach + aim.downhill) as i32 + aim.body.extent() + world.largest_radius;
    let mut best: Option<(i64, u32)> = None;
    world.each_unit_near(aim.body.center, around, |entry| {
        let target = Body::circle(entry.pos, entry.extent);
        let high = world.high_at(entry.pos);
        if entry.tag == bit || !aim.within_reach(target, high) {
            return;
        }
        let unit = &world.units[entry.index as usize];
        if unit.seen_by & bit != 0 && aim.allows(unit.id, target, high) {
            keep_closer(&mut best, (aim.body.center.d2(entry.pos), unit.id));
        }
    });
    best.map(|(_, id)| id)
}

fn select_structure(world: &World, aim: &Aim) -> Option<u32> {
    let bit = team_bit(aim.team);
    let around = (aim.reach + aim.downhill) as i32 + aim.body.extent() + world.largest_half;
    let mut best: Option<(i64, u32)> = None;
    world.each_structure_near(aim.body.center, around, |entry| {
        let target = Body::square(entry.pos, entry.extent);
        let structure = &world.structures[entry.index as usize];
        if structure.team == 0 || entry.tag == bit || !aim.within_reach(target, structure.high) {
            return;
        }
        if structure.seen_by & bit != 0 && aim.allows(structure.id, target, structure.high) {
            keep_closer(&mut best, (aim.body.center.d2(entry.pos), structure.id));
        }
    });
    best.map(|(_, id)| id)
}

// Why: 规则 7.6：选中的目标一直打到它离开范围；唯一的例外是打着建筑或工地时，范围内出现了敌方单位，能开火的 tick 改选单位。
fn choose(world: &World, aim: &Aim, kept: Option<Target>, ready: bool) -> Option<u32> {
    match kept {
        Some(target) if ready && target.structure => select_unit(world, aim).or(Some(target.id)),
        Some(target) => Some(target.id),
        None if ready => select_unit(world, aim).or_else(|| select_structure(world, aim)),
        None => None,
    }
}

// Why: 规则 7.4 和 11.2：炮塔和重炮台的攻击力在限电时按限电倍率下降，超载时按超载倍率放大，两者相乘。
fn damage(world: &World, shooter: Option<&Structure>, owner: u32, weapon: Weapon, target: &Target) -> u32 {
    let mut attack = weapon.attack;
    let gun = shooter.filter(|structure| {
        matches!(
            structure.kind,
            StructureKind::Turret | StructureKind::Battery | StructureKind::Bunker | StructureKind::Lance
        )
    });
    if gun.is_some() && world.player(owner).brownout {
        attack = attack * world.rules.economy.brownout_attack_pct / 100;
    }
    if let Some(structure) = gun {
        attack = attack * overdrive::output_pct(world, structure) / 100;
    }
    if target.structure {
        attack = attack * weapon.structure_damage_pct / 100;
    }
    attack.saturating_sub(target.armor).max(world.rules.combat.min_damage)
}

fn clear_obstacle(world: &World, index: usize, target: u32) -> Option<Shot> {
    let e = world.rules.engineering?;
    let u = &world.units[index];
    let s = world.structure(target)?;
    if u.kind != snw_protocol::UnitKind::Sapper
        || world.is_starved(u)
        || u.attack_cd != 0
        || !crate::mechanisms::engineering::clearable(s)
        || !world.sees_structure(u.team, s)
        || !edge_within(u.body(), s.body(), e.clear_range)
    {
        return None;
    }
    Some(Shot { shooter: Shooter::Unit(index), target, damage: e.clear_damage, cooldown_ms: e.clear_cooldown_ms })
}

fn aim_unit(world: &World, index: usize) -> (Option<u32>, Option<Shot>) {
    let unit = &world.units[index];
    if let Some(Order::Clear { target }) = unit.order {
        return (None, clear_obstacle(world, index, target));
    }
    let Some(mut weapon) = world.rules.units[unit.kind].weapon() else {
        return (None, None);
    };
    if world.is_starved(unit) {
        return (None, None);
    }
    if let Some(Order::Sheltered { target }) = unit.order
        && world.structure(target).is_some_and(|s| s.kind == StructureKind::House)
    {
        weapon.range += world.rules.map.garrison_range_bonus;
    }
    let ready = unit.attack_cd == 0;
    let body = unit.body();
    let downhill = world.range_bonus(world.is_unit_high(unit), false);
    let fire = |target: Target| Shot {
        shooter: Shooter::Unit(index),
        target: target.id,
        damage: damage(world, None, unit.owner, weapon, &target),
        cooldown_ms: weapon.cooldown_ms,
    };
    let reach = match unit.order {
        Some(Order::Attack { target }) => {
            let aim = Aim {
                body,
                team: unit.team,
                reach: weapon.range,
                range: weapon.range,
                min_range: weapon.min_range,
                downhill,
                abandoned: &[],
            };
            let shot = target_of(world, target)
                .filter(|target| ready && target.hostile_to(unit.team))
                .filter(|target| aim.in_range(target))
                .map(fire);
            return (None, shot);
        }
        Some(
            Order::Move { .. }
            | Order::Follow { .. }
            | Order::Capture { .. }
            | Order::Garrison { .. }
            | Order::Clear { .. },
        ) => {
            return (None, None);
        }
        None | Some(Order::Hold | Order::Sheltered { .. }) => weapon.range,
        Some(Order::AttackMove { .. } | Order::Patrol { .. }) => weapon.range + world.rules.combat.acquire_extra,
    };
    if unit.stance == Stance::Passive {
        return (None, None);
    }
    let aim = Aim {
        body,
        team: unit.team,
        reach,
        range: weapon.range,
        min_range: weapon.min_range,
        downhill,
        abandoned: &unit.abandoned,
    };
    let kept = unit.engaged.and_then(|id| target_of(world, id)).filter(|target| {
        target.team != 0
            && target.hostile_to(unit.team)
            && aim.within_reach(target.body, target.high)
            && aim.allows(target.id, target.body, target.high)
    });
    let engaged = choose(world, &aim, kept, ready);
    let shot = engaged.and_then(|id| target_of(world, id)).filter(|target| ready && aim.in_range(target)).map(fire);
    (engaged, shot)
}

fn aim_units(world: &mut World, shots: &mut Vec<Shot>) {
    let mut choices = Vec::with_capacity(world.units.len());
    for index in 0..world.units.len() {
        let (engaged, shot) = aim_unit(world, index);
        choices.push(engaged);
        shots.extend(shot);
    }
    for (unit, engaged) in world.units.iter_mut().zip(choices) {
        unit.engaged = engaged;
        unit.fired_at = None;
    }
}

fn aim_structure(world: &World, index: usize, shots: &mut Vec<Shot>) -> (Option<u32>, Option<u32>) {
    let structure = &world.structures[index];
    let assigned =
        structure.assigned.filter(|id| target_of(world, *id).is_some_and(|target| target.team != structure.team));
    let Some(weapon) = world.rules.structures[structure.kind].weapon() else {
        return (assigned, None);
    };
    if !World::is_working(structure) {
        return (assigned, None);
    }
    if structure.attack_cd > 0 {
        return (assigned, structure.engaged);
    }
    let body = structure.body();
    let aim = Aim {
        body,
        team: structure.team,
        reach: weapon.range,
        range: weapon.range,
        min_range: weapon.min_range,
        downhill: world.range_bonus(structure.high, false),
        abandoned: &[],
    };
    let usable = |target: &Target| target.hostile_to(structure.team) && aim.in_range(target);
    let fire = |target: Target| Shot {
        shooter: Shooter::Structure(index),
        target: target.id,
        damage: damage(world, Some(structure), structure.owner, weapon, &target),
        cooldown_ms: weapon.cooldown_ms,
    };
    if let Some(target) = assigned.and_then(|id| target_of(world, id)).filter(usable) {
        shots.push(fire(target));
        return (assigned, None);
    }
    let kept = structure.engaged.and_then(|id| target_of(world, id)).filter(|v| v.team != 0 && usable(v));
    let engaged = choose(world, &aim, kept, true);
    shots.extend(engaged.and_then(|id| target_of(world, id)).map(fire));
    (assigned, engaged)
}

fn aim_structures(world: &mut World, shots: &mut Vec<Shot>) {
    let mut choices = Vec::with_capacity(world.structures.len());
    for index in 0..world.structures.len() {
        choices.push(aim_structure(world, index, shots));
    }
    for (structure, (assigned, engaged)) in world.structures.iter_mut().zip(choices) {
        structure.assigned = assigned;
        structure.engaged = engaged;
        structure.fired_at = None;
    }
}

fn hit_fort_occupant(world: &mut World, target: u32, damage: u32) {
    let Some(e) = world.rules.engineering else { return };
    let Some(u) = world.units.iter_mut().find(|u| u.hp > 0 && u.order == Some(Order::Sheltered { target })) else {
        return;
    };
    let amount = (u64::from(damage) * u64::from(e.fort_damage_pct)).div_ceil(100) as u32;
    u.hp = u.hp.saturating_sub(amount);
    world.scratch.notices.push(Notice::Damaged { player: u.owner, id: u.id, amount });
}

fn resolve(world: &mut World, shots: &[Shot]) {
    let exposure = world.rules.vision.high_ground_reveal_ms;
    for shot in shots {
        match shot.shooter {
            Shooter::Unit(index) => {
                let unit = &mut world.units[index];
                unit.attack_cd = shot.cooldown_ms;
                unit.fired_at = Some(shot.target);
                unit.expose_ms = exposure;
            }
            Shooter::Structure(index) => {
                let structure = &mut world.structures[index];
                structure.attack_cd = shot.cooldown_ms;
                structure.fired_at = Some(shot.target);
                structure.expose_ms = exposure;
            }
        }
        let victim = if let Some(index) = world.unit_index(shot.target) {
            let unit = &mut world.units[index];
            unit.hp = unit.hp.saturating_sub(shot.damage);
            (unit.owner, shot.damage)
        } else if let Some(index) = world.structure_index(shot.target) {
            let amount = overdrive::damage_taken(world, &world.structures[index], shot.damage);
            if world.structures[index].kind == StructureKind::Fort {
                hit_fort_occupant(world, shot.target, amount);
            }
            let structure = &mut world.structures[index];
            structure.hp = structure.hp.saturating_sub(amount);
            if !structure.built {
                structure.damage_taken += amount;
            }
            (structure.owner, amount)
        } else {
            continue;
        };
        if victim.0 == 0 {
            continue;
        }
        world.scratch.notices.push(Notice::Damaged { player: victim.0, id: shot.target, amount: victim.1 });
    }
    crate::mechanisms::garrison::evacuate(world);
    remove_dead(world);
}

fn remove_dead(world: &mut World) {
    let tick = world.tick;
    let mut fallen: Vec<(u32, Notice)> =
        world.units.iter().filter(|unit| unit.hp == 0).map(|unit| (unit.id, destroyed_unit(tick, unit))).collect();
    world.units.retain(|unit| unit.hp > 0);
    let wrecks: Vec<u32> =
        world.structures.iter().filter(|structure| structure.hp == 0).map(|structure| structure.id).collect();
    let mut lost_cores = Vec::new();
    for id in wrecks {
        let Some(index) = world.structure_index(id) else {
            continue;
        };
        let structure = world.remove_structure(index);
        if structure.kind == StructureKind::Core {
            lost_cores.push(structure.owner);
        }
        fallen.push((structure.id, destroyed_structure(tick, &structure)));
    }
    fallen.sort_by_key(|(id, _)| *id);
    world.scratch.notices.extend(fallen.into_iter().map(|(_, notice)| notice));
    for player in lost_cores {
        world.player_mut(player).core_alive = false;
        world.scratch.notices.push(Notice::All(Event::CoreLost { tick, player }));
    }
}
