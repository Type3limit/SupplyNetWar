use snw_geometry::body::{Body, edge_within};
use snw_geometry::grid::Point;
use snw_geometry::passability::{CellRect, Tread};
use snw_geometry::sight::Sightlines;
use snw_protocol::rules::CoreLossRules;
use snw_protocol::{Event, Mobility, Stance, StructureKind, Terrain, Weapon};

use crate::events::{Origin, destroyed_structure, destroyed_unit};
use crate::mechanisms::{flank, overdrive, strike};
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
    pub air: bool,
    pub vehicle: bool,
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
            high: world.is_unit_raised(unit),
            air: world.flies(unit.kind),
            vehicle: world.rules.units[unit.kind].mobility == Some(Mobility::Vehicle),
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
        air: false,
        vehicle: false,
    })
}

// Why: 规则 7.9、14.1：直射武器隔着岩壁打不到；曲射的越得过去，从空中开火和打空中目标都不受遮挡。
pub(crate) fn sight_needed(world: &World, weapon: Weapon, airborne: bool) -> Option<&Sightlines> {
    world.lines.as_ref().filter(|_| !weapon.indirect && !airborne)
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
    attack: u32,
    damage: u32,
    cooldown_ms: u32,
    suppresses: bool,
}

impl Shot {
    // Why: 规则 7.4：伤害在瞄准时就算好；扣护甲之前的攻击力也留着，夹击不看护甲（7.7）。
    fn new(world: &World, shooter: Shooter, weapon: Weapon, target: &Target) -> Shot {
        let (gun, owner) = match shooter {
            Shooter::Unit(index) => (None, world.units[index].owner),
            Shooter::Structure(index) => (Some(&world.structures[index]), world.structures[index].owner),
        };
        let attack = attack(world, gun, owner, weapon, target);
        let armor = if weapon.pierce { 0 } else { target.armor };
        Shot {
            shooter,
            target: target.id,
            attack,
            damage: attack.saturating_sub(armor).max(world.rules.combat.min_damage),
            cooldown_ms: weapon.cooldown_ms,
            suppresses: weapon.suppresses,
        }
    }

    fn at_missile(shooter: Shooter, weapon: Weapon, target: u32) -> Shot {
        let Weapon { attack, cooldown_ms, .. } = weapon;
        Shot { shooter, target, attack, damage: attack, cooldown_ms, suppresses: false }
    }
}

pub fn run(world: &mut World) {
    world.refresh_structure_index();
    world.refresh_unit_index();
    if let Some(loss) = world.rules.combat.core_loss
        && (world.tick * world.rules.game.tick_ms).is_multiple_of(loss.window_ms)
    {
        world.structures.iter_mut().for_each(|structure| structure.lost = 0);
    }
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
    weapon: Weapon,
    lines: Option<&'a Sightlines>,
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

    // 武器打不打得到这样的目标：打不打得着空中，中间有没有岩壁。
    fn open_to(&self, at: Point, air: bool, vehicle: bool) -> bool {
        self.weapon.can_target(air, vehicle)
            && (air || self.lines.is_none_or(|lines| lines.clear(self.body.center.cell(), at.cell())))
    }

    fn in_range(&self, target: &Target) -> bool {
        within_band(self.body, target.body, self.range + self.bonus(target.high), self.min_range)
            && self.open_to(target.body.center, target.air, target.vehicle)
    }
}

fn select_unit(world: &World, aim: &Aim) -> Option<u32> {
    let bit = team_bit(aim.team);
    let around = (aim.reach + aim.downhill) as i32 + aim.body.extent() + world.largest_radius;
    let mut best: Option<(i64, u32)> = None;
    world.each_unit_near(aim.body.center, around, |entry| {
        let target = Body::circle(entry.pos, entry.extent);
        let unit = &world.units[entry.index as usize];
        let high = world.is_unit_raised(unit);
        if entry.tag == bit || !aim.within_reach(target, high) {
            return;
        }
        let seen = unit.seen_by & bit != 0 && aim.allows(unit.id, target, high);
        let vehicle = world.rules.units[unit.kind].mobility == Some(Mobility::Vehicle);
        if seen && aim.open_to(entry.pos, world.flies(unit.kind), vehicle) {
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
        let seen = structure.seen_by & bit != 0 && aim.allows(structure.id, target, structure.high);
        if seen && aim.open_to(entry.pos, false, false) {
            keep_closer(&mut best, (aim.body.center.d2(entry.pos), structure.id));
        }
    });
    best.map(|(_, id)| id)
}

// Why: 规则 7.6：选中的目标一直打到它离开范围；唯一的例外是打着建筑或工地时，范围内出现了敌方单位，改选单位。
// 旧规则只在能开火的 tick 选目标，装填慢的攻城炮会趁装填继续往前走，把自己送进炮塔的射程；aim_while_reloading 打开后装填时也选。
fn choose(world: &World, aim: &Aim, kept: Option<Target>, ready: bool) -> Option<u32> {
    let ready = ready || world.rules.combat.aim_while_reloading;
    match kept {
        Some(target) if ready && target.structure => select_unit(world, aim).or(Some(target.id)),
        Some(target) => Some(target.id),
        None if ready => select_unit(world, aim).or_else(|| select_structure(world, aim)),
        None => None,
    }
}

// Why: 规则 7.4 和 11.2：炮塔和重炮台的攻击力在限电时按限电倍率下降，超载时按超载倍率放大，两者相乘。
fn attack(world: &World, shooter: Option<&Structure>, owner: u32, weapon: Weapon, target: &Target) -> u32 {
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
    attack
}

fn clear_obstacle(world: &World, index: usize, target: u32) -> Option<Shot> {
    let e = world.rules.engineering?;
    let u = &world.units[index];
    let s = world.structure(target)?;
    if u.kind != snw_protocol::UnitKind::Sapper
        || world.is_starved(u)
        || u.attack_cd != 0
        || !crate::mechanisms::engineering::clearable(world, u.team, s)
        || !world.sees_structure(u.team, s)
        || !edge_within(u.body(), s.body(), e.clear_range)
    {
        return None;
    }
    Some(Shot {
        shooter: Shooter::Unit(index),
        target,
        attack: e.clear_damage,
        damage: e.clear_damage,
        cooldown_ms: e.clear_cooldown_ms,
        suppresses: false,
    })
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
    let lines = sight_needed(world, weapon, world.flies(unit.kind));
    let fire = |target: Target| Shot::new(world, Shooter::Unit(index), weapon, &target);
    let reach = match unit.order {
        Some(Order::Attack { target }) => {
            let aim = Aim {
                body,
                team: unit.team,
                reach: weapon.range,
                range: weapon.range,
                min_range: weapon.min_range,
                downhill,
                weapon,
                lines,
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
    if weapon.air_only
        && let Some(missile) = strike::incoming(world, unit.team, body, weapon.range)
    {
        return (None, ready.then(|| Shot::at_missile(Shooter::Unit(index), weapon, missile)));
    }
    let aim = Aim {
        body,
        team: unit.team,
        reach,
        range: weapon.range,
        min_range: weapon.min_range,
        downhill,
        weapon,
        lines,
        abandoned: &unit.abandoned,
    };
    let kept = unit.engaged.and_then(|id| target_of(world, id)).filter(|target| {
        target.team != 0
            && target.hostile_to(unit.team)
            && aim.within_reach(target.body, target.high)
            && aim.allows(target.id, target.body, target.high)
            && aim.open_to(target.body.center, target.air, target.vehicle)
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
    let Some(mut weapon) = world.rules.structures[structure.kind].weapon() else {
        return (assigned, None);
    };
    if !World::is_working(structure) {
        return (assigned, None);
    }
    if structure.attack_cd > 0 {
        return (assigned, structure.engaged);
    }
    if let Some(t) = world.rules.tactics {
        match structure.upgrade {
            Some(snw_protocol::Upgrade::Rapid) => {
                weapon.cooldown_ms = (weapon.cooldown_ms * t.cooldown_pct).div_ceil(100)
            }
            Some(snw_protocol::Upgrade::Impact) => weapon.attack = weapon.attack * t.impact_pct / 100,
            _ => {}
        }
    }
    let body = structure.body();
    let aim = Aim {
        body,
        team: structure.team,
        reach: weapon.range,
        range: weapon.range,
        min_range: weapon.min_range,
        downhill: world.range_bonus(structure.high, false),
        weapon,
        lines: sight_needed(world, weapon, false),
        abandoned: &[],
    };
    let usable = |target: &Target| target.hostile_to(structure.team) && aim.in_range(target);
    let fire = |target: Target| Shot::new(world, Shooter::Structure(index), weapon, &target);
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

fn hit_fort_occupant(world: &mut World, target: u32, damage: u32, origin: Origin) {
    let Some(e) = world.rules.engineering else { return };
    let pct = if world.structure(target).is_some_and(|s| s.upgrade == Some(snw_protocol::Upgrade::Cover)) {
        world.rules.tactics.map_or(e.fort_damage_pct, |t| t.cover_damage_pct)
    } else {
        e.fort_damage_pct
    };
    let Some(u) = world.units.iter_mut().find(|u| u.hp > 0 && u.order == Some(Order::Sheltered { target })) else {
        return;
    };
    let amount = (u64::from(damage) * u64::from(pct)).div_ceil(100) as u32;
    u.hp = u.hp.saturating_sub(amount);
    world.scratch.notices.push(origin.unit(u, amount));
}

// Why: 规则 7.11：核心在一个时段里掉的耐久有上限，火力再集中也得拆上一阵，守方来得及回防。返回实际掉了多少。
pub(crate) fn wound(structure: &mut Structure, damage: u32, core_loss: Option<CoreLossRules>) -> u32 {
    let mut amount = damage;
    if let Some(loss) = core_loss.filter(|_| structure.kind == StructureKind::Core) {
        amount = damage.min(loss.hp - structure.lost);
        structure.lost += amount;
    }
    structure.hp = structure.hp.saturating_sub(amount);
    if !structure.built {
        structure.damage_taken += amount;
    }
    amount
}

// Why: 规则 7.7：只有单位造成的伤害享受夹击的加成，建筑的炮火照常扣护甲。
fn dealt(world: &World, shot: &Shot, flanked: bool) -> u32 {
    if flanked && matches!(shot.shooter, Shooter::Unit(_)) {
        return (shot.attack * world.rules.flank.damage_pct / 100).max(world.rules.combat.min_damage);
    }
    shot.damage
}

// Why: 规则 7.8：打中一个徒步单位，它和近旁同队的徒步单位一起被压制，所以整队步兵会被一座速射堡按住。
fn suppress(world: &mut World, at: Point, team: u32) {
    let Some(rules) = world.rules.combat.suppress else { return };
    let reach = i64::from(rules.radius).pow(2);
    for unit in &mut world.units {
        if unit.team == team
            && world.rules.units[unit.kind].mobility == Some(Mobility::Foot)
            && unit.pos.d2(at) <= reach
            && !unit.is_sheltered()
        {
            unit.suppressed_ms = rules.ms;
        }
    }
}

fn resolve(world: &mut World, shots: &[Shot]) {
    let exposure = world.rules.vision.high_ground_reveal_ms;
    if world.rules.features.flank {
        flank::judge(
            world,
            shots.iter().filter_map(|shot| match shot.shooter {
                Shooter::Unit(index) => Some((index, shot.target)),
                Shooter::Structure(_) => None,
            }),
        );
    }
    for shot in shots {
        let (shooter, origin) = match shot.shooter {
            Shooter::Unit(index) => {
                let unit = &mut world.units[index];
                unit.attack_cd = shot.cooldown_ms;
                unit.fired_at = Some(shot.target);
                unit.expose_ms = exposure;
                (unit.owner, Origin::Weapon { id: unit.id, pos: unit.pos, seen_by: unit.seen_by })
            }
            Shooter::Structure(index) => {
                let structure = &mut world.structures[index];
                structure.attack_cd = shot.cooldown_ms;
                structure.fired_at = Some(shot.target);
                structure.expose_ms = exposure;
                (structure.owner, Origin::Weapon { id: structure.id, pos: structure.pos, seen_by: structure.seen_by })
            }
        };
        if let Some(index) = world.unit_index(shot.target) {
            let amount = dealt(world, shot, world.units[index].flanked);
            let unit = &mut world.units[index];
            unit.hp = unit.hp.saturating_sub(amount);
            world.scratch.notices.push(origin.unit(unit, amount));
            let (team, pos, kind) = (unit.team, unit.pos, unit.kind);
            if shot.suppresses && world.rules.units[kind].mobility == Some(Mobility::Foot) {
                suppress(world, pos, team);
            }
        } else if let Some(index) = world.structure_index(shot.target) {
            let amount = overdrive::damage_taken(world, &world.structures[index], shot.damage);
            if world.structures[index].kind == StructureKind::Fort {
                hit_fort_occupant(world, shot.target, amount, origin);
            }
            let amount = wound(&mut world.structures[index], amount, world.rules.combat.core_loss);
            let target = &world.structures[index];
            if target.owner != 0 && amount > 0 {
                world.scratch.notices.push(origin.structure(target, amount));
            }
        } else {
            strike::hit(world, shot.target, shot.damage, shooter);
        }
    }
    let struck = strike::land(world);
    crate::mechanisms::garrison::evacuate(world);
    if struck || !shots.is_empty() {
        crate::mechanisms::tactics::salvage(world);
    }
    drown(world);
    remove_dead(world);
}

// Why: 规则 5.5：桥塌的时候，圆心还在河面上的车辆掉进水里报废，不留残骸；徒步单位落水后照常涉水。
fn drown(world: &mut World) {
    let fallen = |s: &&Structure| s.kind == StructureKind::Bridge && s.built && s.hp == 0;
    let decks: Vec<CellRect> =
        world.structures.iter().filter(fallen).filter_map(|s| world.deck(s.footprint())).collect();
    if decks.is_empty() {
        return;
    }
    for unit in &mut world.units {
        let (i, j) = unit.pos.cell();
        let over = decks.iter().any(|d| (d.i0..=d.i1).contains(&i) && (d.j0..=d.j1).contains(&j));
        if over && world.pass.tread(unit.class) == Tread::Dry && world.terrain[world.grid.index(i, j)] == Terrain::River
        {
            unit.hp = 0;
        }
    }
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
