use std::collections::BTreeMap;

use snw_geometry::body::{Body, edge_within, overlaps};
use snw_geometry::grid::Point;
use snw_geometry::passability::CellRect;
use snw_protocol::{Command, Op, Power, Reason, Rejection, Stance, StructureKind, Terrain, UnitKind, Weapon};

use crate::mechanisms::{capture, engineering, overdrive};
use crate::phases::combat::sight_needed;
use crate::tick::{Slot, Submission};
use crate::world::{Accepted, Directive, MAX_ENTITY_ID, Order, Structure, Unit, World, footprint};

#[derive(Clone, Copy)]
enum Entity<'a> {
    Structure(&'a Structure),
    Unit(&'a Unit),
}

impl Entity<'_> {
    fn owner(self) -> u32 {
        match self {
            Entity::Structure(structure) => structure.owner,
            Entity::Unit(unit) => unit.owner,
        }
    }

    fn team(self) -> u32 {
        match self {
            Entity::Structure(structure) => structure.team,
            Entity::Unit(unit) => unit.team,
        }
    }

    fn high(self, world: &World) -> bool {
        match self {
            Entity::Structure(structure) => structure.high,
            Entity::Unit(unit) => world.is_unit_raised(unit),
        }
    }

    fn flies(self, world: &World) -> bool {
        matches!(self, Entity::Unit(unit) if world.flies(unit.kind))
    }

    fn weapon(self, world: &World) -> Option<Weapon> {
        match self {
            Entity::Structure(structure) => world.rules.structures[structure.kind].weapon(),
            Entity::Unit(unit) => world.rules.units[unit.kind].weapon(),
        }
    }

    fn body(self) -> Body {
        match self {
            Entity::Structure(structure) => structure.body(),
            Entity::Unit(unit) => unit.body(),
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Slots {
    unqueued: bool,
    queued: bool,
    total: u32,
}

struct Ledger {
    energy: u32,
    pop: u32,
    busy: Vec<u32>,
    builds: Vec<(StructureKind, CellRect)>,
    builders: Vec<u32>,
    scrapped: Vec<u32>,
    upgraded: Vec<u32>,
    overdriven: Vec<u32>,
    launched: Vec<u32>,
    radar: bool,
    repair: bool,
    slots: BTreeMap<u32, Slots>,
}

struct Context<'a> {
    world: &'a World,
    player: u32,
    team: u32,
    over_limit: bool,
}

#[derive(Default)]
struct Verdict(Option<Reason>);

impl Verdict {
    fn note(&mut self, reason: Reason) {
        self.0 = Some(self.0.map_or(reason, |earlier| earlier.min(reason)));
    }

    fn finish<T>(self, accept: impl FnOnce() -> T) -> Result<T, Reason> {
        match self.0 {
            Some(reason) => Err(reason),
            None => Ok(accept()),
        }
    }
}

#[derive(Default)]
struct Group {
    units: Vec<u32>,
    structures: Vec<u32>,
}

pub fn run(world: &mut World, submissions: &[Submission]) {
    world.refresh_structure_index();
    world.refresh_unit_index();
    let mut accepted = std::mem::take(&mut world.scratch.accepted);
    let mut says = std::mem::take(&mut world.scratch.says);
    accepted.clear();
    says.clear();
    for (index, submission) in submissions.iter().enumerate() {
        if world.players[index].eliminated {
            continue;
        }
        let player = world.players[index].id;
        let mut rejected = std::mem::take(&mut world.players[index].rejected);
        rejected.clear();
        match submission {
            Submission::Silent => {}
            Submission::Void => rejected.push(Rejection { index: -1, op: None, reason: Reason::BadFormat }),
            Submission::Commands { slots, say } => {
                validate_player(world, player, slots, &mut accepted, &mut rejected);
                if let Some(say) = say {
                    says.push((player, say.clone()));
                }
            }
        }
        world.players[index].rejected = rejected;
    }
    world.scratch.accepted = accepted;
    world.scratch.says = says;
}

fn validate_player(
    world: &World,
    player: u32,
    slots: &[Slot],
    accepted: &mut Vec<Accepted>,
    rejected: &mut Vec<Rejection>,
) {
    let mut ledger = Ledger {
        energy: world.player(player).energy,
        pop: world.pop(player),
        busy: Vec::new(),
        builds: Vec::new(),
        builders: Vec::new(),
        scrapped: Vec::new(),
        upgraded: Vec::new(),
        overdriven: Vec::new(),
        launched: Vec::new(),
        radar: false,
        repair: false,
        slots: BTreeMap::new(),
    };
    for s in world.structures.iter().filter(|s| s.owner == player && !s.built) {
        if needs_builder(world, player, s.kind, s.pos)
            && let Some(worker) = engineering::worker(world, player, s.pos, &ledger.builders)
        {
            ledger.builders.push(worker);
        }
    }
    let max_commands = world.rules.limits.max_commands as usize;
    let team = world.player(player).team;
    for (index, slot) in slots.iter().enumerate() {
        let command = match slot {
            Slot::Malformed { op, reason } => {
                rejected.push(Rejection { index: index as i64, op: op.clone(), reason: *reason });
                continue;
            }
            Slot::Command(command) => command,
        };
        let context = Context { world, player, team, over_limit: index >= max_commands };
        match check(&context, &ledger, command) {
            Ok(directive) => {
                book(world, player, &mut ledger, &directive);
                accepted.push(Accepted { player, index, op: command.op(), directive, new_id: 0, voided: false });
            }
            Err(reason) => {
                rejected.push(Rejection { index: index as i64, op: Some(command.op().name().into()), reason });
            }
        }
    }
}

fn book(world: &World, player: u32, ledger: &mut Ledger, directive: &Directive) {
    match directive {
        Directive::Build { kind, center } => {
            ledger.energy -= world.structure_cost(*kind);
            if needs_builder(world, player, *kind, *center)
                && let Some(id) = engineering::worker(world, player, *center, &ledger.builders)
            {
                ledger.builders.push(id);
            }
            ledger.builds.push((*kind, footprint(*center, world.rules.structures[*kind].half_extent())));
        }
        Directive::Scrap { id } => ledger.scrapped.push(*id),
        Directive::Upgrade { at, cost, .. } => {
            ledger.upgraded.push(*at);
            ledger.energy -= cost;
        }
        Directive::Train { at, kind, cost } => {
            ledger.energy -= cost;
            ledger.pop += world.rules.units[*kind].pop;
            ledger.busy.push(*at);
        }
        Directive::Command { units, structures, order, queued } => {
            for id in units {
                let initial = world.unit(*id).map_or(0, Unit::order_count);
                let slots = ledger.slots.entry(*id).or_insert(Slots { total: initial, ..Slots::default() });
                if *queued {
                    slots.queued = true;
                    slots.total += 1;
                } else {
                    slots.unqueued = true;
                    slots.total = u32::from(order.is_some());
                }
            }
            for id in structures {
                ledger.slots.entry(*id).or_default().unqueued = true;
            }
        }
        Directive::Stance { .. } => {}
        Directive::Radar { cost, .. } => {
            ledger.energy -= cost;
            ledger.radar = true;
        }
        Directive::Repair { cost, .. } => {
            ledger.energy -= cost;
            ledger.repair = true;
        }
        Directive::Give { amount, .. } => ledger.energy -= amount,
        Directive::Overdrive { id } => ledger.overdriven.push(*id),
        Directive::Launch { at, cost, .. } => {
            ledger.energy -= cost;
            ledger.launched.push(*at);
        }
    }
}

fn check(context: &Context, ledger: &Ledger, command: &Command) -> Result<Directive, Reason> {
    if let Some(reason) = command.structural_problem() {
        return Err(reason);
    }
    match command {
        Command::Build { kind, x, y } => check_build(context, ledger, *kind, *x, *y),
        Command::Scrap { id } => check_scrap(context, ledger, *id),
        Command::Train { at, kind } => check_train(context, ledger, *at, *kind),
        Command::Move { ids, x, y, queue }
        | Command::AttackMove { ids, x, y, queue }
        | Command::Patrol { ids, x, y, queue } => {
            check_point_order(context, ledger, command.op(), ids, (*x, *y), *queue)
        }
        Command::Attack { ids, target, queue } => check_attack(context, ledger, ids, *target, *queue),
        Command::Follow { ids, target, queue } => check_follow(context, ledger, ids, *target, *queue),
        Command::Hold { ids, queue } => check_hold(context, ledger, ids, *queue),
        Command::Stop { ids } => check_stop(context, ledger, ids),
        Command::Stance { ids, mode } => check_stance(context, ledger, ids, *mode),
        Command::Give { to, amount } => check_give(context, ledger, *to, *amount),
        Command::Clear { ids, target, queue } => check_clear(context, ledger, ids, *target, *queue),
        Command::Garrison { ids, target, queue } => check_garrison(context, ledger, ids, *target, *queue),
        Command::Capture { ids, target, queue } => check_capture(context, ledger, ids, *target, *queue),
        Command::Overdrive { id } => check_overdrive(context, ledger, *id),
        Command::Radar { x, y, decoy } => check_radar(context, ledger, *x, *y, *decoy),
        Command::Upgrade { at, branch } => check_upgrade(context, ledger, *at, *branch),
        Command::Repair { at, target } => check_repair(context, ledger, *at, *target),
        Command::Launch { at, x, y } => check_launch(context, ledger, *at, *x, *y),
        // Why: World::new refuses rules that switch these mechanisms on, so in a running match they are always off.
        Command::Hack { .. } | Command::Deploy { .. } | Command::Cable { .. } | Command::Research { .. } => {
            Err(Reason::FeatureOff)
        }
    }
}

fn check_clear(
    context: &Context,
    ledger: &Ledger,
    ids: &[i64],
    target: i64,
    queued: bool,
) -> Result<Directive, Reason> {
    let world = context.world;
    if world.rules.engineering.is_none() {
        return Err(Reason::FeatureOff);
    }
    let target = visible_entity(context, target).ok_or(Reason::NoSuchEntity)?;
    let Entity::Structure(s) = target else { return Err(Reason::NotAllowed) };
    if !engineering::clearable(world, context.team, s) {
        return Err(Reason::NotAllowed);
    }
    let mut verdict = Verdict::default();
    let group = check_members(context, ledger, ids, Some(queued), &mut verdict, |entity, verdict| match entity {
        Entity::Unit(u) if u.kind == UnitKind::Sapper => {
            if world.is_starved(u) {
                verdict.note(Reason::NotReady)
            }
        }
        _ => verdict.note(Reason::NotAllowed),
    });
    verdict.finish(|| Directive::Command {
        units: group.units,
        structures: Vec::new(),
        order: Some(Order::Clear { target: s.id }),
        queued,
    })
}

fn check_garrison(
    context: &Context,
    ledger: &Ledger,
    ids: &[i64],
    target: i64,
    queued: bool,
) -> Result<Directive, Reason> {
    let world = context.world;
    if world.rules.map.garrison_capacity == 0 && world.rules.engineering.is_none() {
        return Err(Reason::FeatureOff);
    }
    let Some(Entity::Structure(house)) = visible_entity(context, target) else { return Err(Reason::NoSuchEntity) };
    if crate::mechanisms::garrison::capacity(world, house) == 0 || (house.team != 0 && house.team != context.team) {
        return Err(Reason::NotAllowed);
    }
    if !crate::mechanisms::garrison::habitable(world, house) {
        return Err(Reason::NotReady);
    }
    let mut verdict = Verdict::default();
    let group = check_members(context, ledger, ids, Some(queued), &mut verdict, |entity, verdict| match entity {
        Entity::Unit(u) if u.kind == UnitKind::Infantry => {
            if world.is_starved(u) || u.is_sheltered() {
                verdict.note(Reason::NotReady)
            }
        }
        _ => verdict.note(Reason::NotAllowed),
    });
    let inside = world.units.iter().filter(|u| u.order == Some(Order::Sheltered { target: house.id })).count();
    if inside + group.units.len() > crate::mechanisms::garrison::capacity(world, house) {
        verdict.note(Reason::Limit)
    }
    verdict.finish(|| Directive::Command {
        units: group.units,
        structures: Vec::new(),
        order: Some(Order::Garrison { target: house.id }),
        queued,
    })
}

fn check_capture(
    context: &Context,
    ledger: &Ledger,
    ids: &[i64],
    target: i64,
    queued: bool,
) -> Result<Directive, Reason> {
    let world = context.world;
    if !world.rules.features.capture {
        return Err(Reason::FeatureOff);
    }
    let mut verdict = Verdict::default();
    let group = check_members(context, ledger, ids, Some(queued), &mut verdict, |entity, verdict| match entity {
        Entity::Unit(unit) if unit.kind == UnitKind::Infantry => {
            if world.is_starved(unit) {
                verdict.note(Reason::NotReady);
            }
        }
        _ => verdict.note(Reason::NotAllowed),
    });
    let goal = match visible_entity(context, target) {
        Some(Entity::Structure(structure)) => {
            if structure.team == context.team
                || structure.kind.is_landmark()
                || matches!(
                    structure.kind,
                    StructureKind::Core
                        | StructureKind::Wall
                        | StructureKind::Fort
                        | StructureKind::SupplyStation
                        | StructureKind::Watchtower
                )
                || !structure.built
            {
                verdict.note(Reason::NotAllowed);
            } else if !capture::capturable(structure, context.team) {
                verdict.note(Reason::NotReady);
            }
            structure.id
        }
        Some(Entity::Unit(_)) => {
            verdict.note(Reason::NotAllowed);
            0
        }
        None => {
            verdict.note(Reason::NoSuchEntity);
            0
        }
    };
    let order = Some(Order::Capture { target: goal });
    verdict.finish(|| Directive::Command { units: group.units, structures: Vec::new(), order, queued })
}

// Why: 规则 11.1：只能超载己方工作中、在网的建筑，核心、储能站和野战节点不能；超载中、过热中的不能再超载，同一个决策 tick 也只能下一次。
fn check_radar(context: &Context, ledger: &Ledger, x: i64, y: i64, decoy: bool) -> Result<Directive, Reason> {
    let world = context.world;
    let rules = world.rules.field_rules().ok_or(Reason::FeatureOff)?;
    let player = world.player(context.player);
    if ledger.radar {
        return Err(Reason::Duplicate);
    }
    if context.over_limit {
        return Err(Reason::Limit);
    }
    if player.brownout
        || !player.core_alive
        || crate::mechanisms::strategy::cooldown(player, world.time_ms(), rules) > 0
    {
        return Err(Reason::NotReady);
    }
    let at = map_point(world, x, y).ok_or(Reason::OutOfRange)?;
    if ledger.energy < rules.signal_cost {
        return Err(Reason::NoEnergy);
    }
    Ok(Directive::Radar { at, decoy, cost: rules.signal_cost })
}

fn check_repair(context: &Context, ledger: &Ledger, at: i64, target: i64) -> Result<Directive, Reason> {
    let world = context.world;
    let rules = world.rules.field_rules().ok_or(Reason::FeatureOff)?;
    let source = visible_entity(context, at).ok_or(Reason::NoSuchEntity)?;
    let recipient = visible_entity(context, target).ok_or(Reason::NoSuchEntity)?;
    if source.owner() != context.player || recipient.owner() != context.player {
        return Err(Reason::NotOwner);
    }
    if at == target {
        return Err(Reason::NotAllowed);
    }
    if ledger.repair {
        return Err(Reason::Duplicate);
    }
    if context.over_limit {
        return Err(Reason::Limit);
    }
    let player = world.player(context.player);
    let stocked = match source {
        Entity::Unit(u) if u.kind == UnitKind::Truck => u.cargo >= rules.repair_stock,
        Entity::Structure(s) if s.kind == StructureKind::Depot => {
            World::is_working(s) && s.charge >= rules.repair_stock
        }
        _ => return Err(Reason::NotAllowed),
    };
    let damaged = match recipient {
        Entity::Unit(u) => u.hp < world.rules.units[u.kind].hp,
        Entity::Structure(s) => !s.kind.is_landmark() && s.built && s.hp < world.max_hp(s),
    };
    if !stocked || !damaged || player.brownout || player.repair_ready_ms > world.time_ms() {
        return Err(Reason::NotReady);
    }
    if !edge_within(source.body(), recipient.body(), world.rules.supply.truck_range) {
        return Err(Reason::OutOfRange);
    }
    if ledger.energy < rules.repair_cost {
        return Err(Reason::NoEnergy);
    }
    Ok(Directive::Repair { at: at as u32, target: target as u32, cost: rules.repair_cost })
}

// Why: 规则 5.10：充满能、在主电网里工作的发射井才能发射，落点要在己方探明过的地面上。
fn check_launch(context: &Context, ledger: &Ledger, at: i64, x: i64, y: i64) -> Result<Directive, Reason> {
    let world = context.world;
    let rules = world.rules.strike.ok_or(Reason::FeatureOff)?;
    let entity = visible_entity(context, at).ok_or(Reason::NoSuchEntity)?;
    if entity.owner() != context.player {
        return Err(Reason::NotOwner);
    }
    let Entity::Structure(silo) = entity else { return Err(Reason::NotAllowed) };
    if silo.kind != StructureKind::Silo {
        return Err(Reason::NotAllowed);
    }
    if ledger.launched.contains(&silo.id) || ledger.scrapped.contains(&silo.id) {
        return Err(Reason::Duplicate);
    }
    if context.over_limit {
        return Err(Reason::Limit);
    }
    if !World::is_working(silo)
        || silo.power != Power::Grid
        || silo.arm_ms < rules.charge_ms
        || world.player(context.player).brownout
    {
        return Err(Reason::NotReady);
    }
    let to = map_point(world, x, y).ok_or(Reason::OutOfRange)?;
    let (i, j) = to.cell();
    if !world.grid.contains(i, j) || !world.explored(context.team, world.grid.index(i, j)) {
        return Err(Reason::BadTerrain);
    }
    if ledger.energy < rules.cost {
        return Err(Reason::NoEnergy);
    }
    Ok(Directive::Launch { at: silo.id, to, cost: rules.cost })
}

fn check_overdrive(context: &Context, ledger: &Ledger, id: i64) -> Result<Directive, Reason> {
    if !context.world.rules.features.overdrive {
        return Err(Reason::FeatureOff);
    }
    let mut verdict = Verdict::default();
    let group = check_members(context, ledger, &[id], None, &mut verdict, |entity, verdict| match entity {
        Entity::Structure(structure) if overdrive::allowed(structure.kind) => {
            let ready = World::is_working(structure)
                && structure.power == Power::Grid
                && structure.overdrive_ms == 0
                && structure.overheat_ms == 0
                && !ledger.overdriven.contains(&structure.id);
            if !ready {
                verdict.note(Reason::NotReady);
            }
        }
        _ => verdict.note(Reason::NotAllowed),
    });
    verdict.finish(|| Directive::Overdrive { id: group.structures.first().copied().unwrap_or(0) })
}

fn visible_entity<'a>(context: &Context<'a>, id: i64) -> Option<Entity<'a>> {
    let world = context.world;
    let id = u32::try_from(id).ok().filter(|id| (1..=MAX_ENTITY_ID).contains(id))?;
    if let Some(structure) = world.structure(id) {
        let seen = structure.team == context.team || world.sees_structure(context.team, structure);
        return seen.then_some(Entity::Structure(structure));
    }
    let unit = world.unit(id)?;
    (unit.team == context.team || world.sees_unit(context.team, unit)).then_some(Entity::Unit(unit))
}

fn map_point(world: &World, x: i64, y: i64) -> Option<Point> {
    let extent = i64::from(world.grid.extent());
    ((0..=extent).contains(&x) && (0..=extent).contains(&y)).then(|| Point::new(x as i32, y as i32))
}

fn note_slot(context: &Context, ledger: &Ledger, entity: Entity, queued: bool, verdict: &mut Verdict) {
    match entity {
        Entity::Unit(unit) => {
            let slots =
                ledger.slots.get(&unit.id).copied().unwrap_or(Slots { total: unit.order_count(), ..Slots::default() });
            if !queued && (slots.unqueued || slots.queued) {
                verdict.note(Reason::Duplicate);
            }
            if queued && slots.total > context.world.rules.movement.max_queue {
                verdict.note(Reason::Limit);
            }
        }
        Entity::Structure(structure) => {
            if ledger.slots.get(&structure.id).is_some_and(|slots| slots.unqueued) {
                verdict.note(Reason::Duplicate);
            }
        }
    }
}

fn check_members(
    context: &Context,
    ledger: &Ledger,
    ids: &[i64],
    slot: Option<bool>,
    verdict: &mut Verdict,
    allowed: impl Fn(Entity, &mut Verdict),
) -> Group {
    let mut group = Group::default();
    for id in ids {
        let Some(entity) = visible_entity(context, *id) else {
            verdict.note(Reason::NoSuchEntity);
            continue;
        };
        if entity.owner() != context.player {
            verdict.note(Reason::NotOwner);
            continue;
        }
        allowed(entity, verdict);
        if let Some(queued) = slot {
            note_slot(context, ledger, entity, queued, verdict);
        }
        match entity {
            Entity::Unit(unit) => group.units.push(unit.id),
            Entity::Structure(structure) => group.structures.push(structure.id),
        }
    }
    if context.over_limit {
        verdict.note(Reason::Limit);
    }
    group
}

fn units_only(entity: Entity, verdict: &mut Verdict) {
    if matches!(entity, Entity::Structure(_)) {
        verdict.note(Reason::NotAllowed);
    }
}

fn armed(world: &World, entity: Entity) -> bool {
    entity.weapon(world).is_some()
}

fn check_point_order(
    context: &Context,
    ledger: &Ledger,
    op: Op,
    ids: &[i64],
    (x, y): (i64, i64),
    queued: bool,
) -> Result<Directive, Reason> {
    let mut verdict = Verdict::default();
    let group = check_members(context, ledger, ids, Some(queued), &mut verdict, units_only);
    let point = map_point(context.world, x, y);
    if point.is_none() {
        verdict.note(Reason::OutOfRange);
    }
    let to = point.unwrap_or_default();
    let order = match op {
        Op::AttackMove => Order::AttackMove { to },
        Op::Patrol => Order::Patrol { to, from: None },
        _ => Order::Move { to },
    };
    verdict.finish(|| Directive::Command { units: group.units, structures: Vec::new(), order: Some(order), queued })
}

fn check_attack(
    context: &Context,
    ledger: &Ledger,
    ids: &[i64],
    target: i64,
    queued: bool,
) -> Result<Directive, Reason> {
    let world = context.world;
    let mut verdict = Verdict::default();
    let victim = visible_entity(context, target);
    match victim {
        None => verdict.note(Reason::NoSuchEntity),
        Some(victim) if victim.team() == context.team => verdict.note(Reason::NotAllowed),
        Some(Entity::Structure(s)) if s.kind.is_facility() => verdict.note(Reason::NotAllowed),
        Some(_) => {}
    }
    let mut group = Group::default();
    for id in ids {
        let Some(entity) = visible_entity(context, *id) else {
            verdict.note(Reason::NoSuchEntity);
            continue;
        };
        if entity.owner() != context.player {
            verdict.note(Reason::NotOwner);
            continue;
        }
        // Why: 规则 7.10：打不着空中的武器不能指定空中单位为目标，只打空中的不能指定地面目标。
        let airborne = victim.is_some_and(|victim| victim.flies(world));
        let vehicle = matches!(victim, Some(Entity::Unit(u)) if world.rules.units[u.kind].mobility == Some(snw_protocol::Mobility::Vehicle));
        if entity.weapon(world).is_none_or(|weapon| victim.is_some() && !weapon.can_target(airborne, vehicle)) {
            verdict.note(Reason::NotAllowed);
        }
        note_slot(context, ledger, entity, queued && matches!(entity, Entity::Unit(_)), &mut verdict);
        match entity {
            Entity::Unit(unit) => group.units.push(unit.id),
            Entity::Structure(structure) => {
                if !World::is_working(structure) {
                    verdict.note(Reason::NotReady);
                }
                if let (Some(weapon), Some(victim)) = (entity.weapon(world), victim) {
                    let range = weapon.range + world.range_bonus(structure.high, victim.high(world));
                    let (from, to) = (structure.pos.cell(), victim.body().center.cell());
                    let reachable = edge_within(structure.body(), victim.body(), range)
                        && (weapon.min_range == 0 || !edge_within(structure.body(), victim.body(), weapon.min_range))
                        && sight_needed(world, weapon, airborne).is_none_or(|lines| lines.clear(from, to));
                    if !reachable {
                        verdict.note(Reason::OutOfRange);
                    }
                }
                group.structures.push(structure.id);
            }
        }
    }
    if context.over_limit {
        verdict.note(Reason::Limit);
    }
    let target = target as u32;
    verdict.finish(|| Directive::Command {
        units: group.units,
        structures: group.structures,
        order: Some(Order::Attack { target }),
        queued,
    })
}

fn check_follow(
    context: &Context,
    ledger: &Ledger,
    ids: &[i64],
    target: i64,
    queued: bool,
) -> Result<Directive, Reason> {
    let mut verdict = Verdict::default();
    match visible_entity(context, target) {
        None => verdict.note(Reason::NoSuchEntity),
        Some(Entity::Structure(_)) => verdict.note(Reason::NotAllowed),
        Some(Entity::Unit(_)) => {}
    }
    let group = check_members(context, ledger, ids, Some(queued), &mut verdict, units_only);
    let target = target as u32;
    verdict.finish(|| Directive::Command {
        units: group.units,
        structures: Vec::new(),
        order: Some(Order::Follow { target }),
        queued,
    })
}

fn check_hold(context: &Context, ledger: &Ledger, ids: &[i64], queued: bool) -> Result<Directive, Reason> {
    let mut verdict = Verdict::default();
    let group = check_members(context, ledger, ids, Some(queued), &mut verdict, units_only);
    verdict.finish(|| Directive::Command {
        units: group.units,
        structures: Vec::new(),
        order: Some(Order::Hold),
        queued,
    })
}

fn check_stop(context: &Context, ledger: &Ledger, ids: &[i64]) -> Result<Directive, Reason> {
    let world = context.world;
    let mut verdict = Verdict::default();
    let group = check_members(context, ledger, ids, Some(false), &mut verdict, |entity, verdict| {
        if matches!(entity, Entity::Structure(_)) && !armed(world, entity) {
            verdict.note(Reason::NotAllowed);
        }
    });
    verdict.finish(|| Directive::Command {
        units: group.units,
        structures: group.structures,
        order: None,
        queued: false,
    })
}

fn check_stance(context: &Context, ledger: &Ledger, ids: &[i64], mode: Stance) -> Result<Directive, Reason> {
    let world = context.world;
    let mut verdict = Verdict::default();
    let group = check_members(context, ledger, ids, None, &mut verdict, |entity, verdict| {
        if matches!(entity, Entity::Structure(_)) || !armed(world, entity) {
            verdict.note(Reason::NotAllowed);
        }
    });
    verdict.finish(|| Directive::Stance { units: group.units, mode })
}

fn needs_builder(world: &World, player: u32, kind: StructureKind, center: Point) -> bool {
    kind.is_fieldwork() || (engineering::wall_build(world, player, kind, center) && !has_anchor(world, player, center))
}

fn has_anchor(world: &World, player: u32, center: Point) -> bool {
    let reach = world.max_build_range();
    let mut found = Vec::new();
    world.structures_near(center, reach as i32, &mut found);
    found.iter().any(|index| {
        let structure = &world.structures[*index as usize];
        structure.owner == player
            && structure.pos.d2(center) <= i64::from(world.build_range(structure)).pow(2)
            && World::is_working(structure)
            && (structure.power == Power::Grid || structure.kind == StructureKind::Outpost)
    })
}

fn terrain_fits(context: &Context, kind: StructureKind, center: Point, rect: CellRect) -> bool {
    let world = context.world;
    let grid = world.grid;
    let spec = &world.rules.structures[kind];
    let inside = grid.contains(rect.i0, rect.j0) && grid.contains(rect.i1, rect.j1);
    if !inside {
        return false;
    }
    // Why: 规则 5.5：桥要跨过河谷，占地里河谷和岸都有，只是不能压住晶矿和枢纽。
    let bridge = spec.terrain == Terrain::River;
    let cells_fit = rect.cells().all(|(i, j)| {
        let cell = grid.index(i, j);
        let terrain = world.terrain[cell];
        let fits = if bridge { !matches!(terrain, Terrain::Ore | Terrain::Hub) } else { terrain == spec.terrain };
        world.explored(context.team, cell) && fits
    }) && world.footprint_height(rect).is_some();
    let block_fits = match spec.terrain {
        Terrain::Ore => world.ores.iter().any(|ore| ore.center == center),
        Terrain::Hub => world.hubs.contains(&center),
        Terrain::River => world.deck(rect).is_some(),
        _ => true,
    };
    cells_fit && block_fits
}

fn site_blocked(context: &Context, kind: StructureKind, center: Point, half: i32) -> bool {
    let world = context.world;
    let site = Body::square(center, half);
    let mut found = Vec::new();
    world.structures_near(center, half + world.largest_half, &mut found);
    if found.iter().any(|index| overlaps(site, world.structures[*index as usize].body())) {
        return true;
    }
    if kind == StructureKind::Bridge {
        return false;
    }
    world.units_near(center, half + world.largest_radius, &mut found);
    found.iter().any(|index| {
        let unit = &world.units[*index as usize];
        unit.team != context.team && !world.flies(unit.kind) && overlaps(site, unit.body())
    })
}

fn rects_overlap(a: CellRect, b: CellRect) -> bool {
    a.i0 <= b.i1 && b.i0 <= a.i1 && a.j0 <= b.j1 && b.j0 <= a.j1
}

// 规则 5.10：名下的发射井到了上限就不能再造，工地和同一拍里先下的单都算。
fn silos_full(context: &Context, ledger: &Ledger) -> bool {
    let Some(most) = context.world.rules.strike.and_then(|rules| rules.max_per_player) else { return false };
    let mine = |s: &&Structure| s.owner == context.player && s.kind == StructureKind::Silo;
    let ordered = ledger.builds.iter().filter(|(kind, _)| *kind == StructureKind::Silo).count();
    context.world.structures.iter().filter(mine).count() + ordered >= most as usize
}

fn check_build(context: &Context, ledger: &Ledger, kind: StructureKind, x: i64, y: i64) -> Result<Directive, Reason> {
    let world = context.world;
    let spec = &world.rules.structures[kind];
    if spec.size == 0 {
        return Err(Reason::NotAllowed);
    }
    if spec.doctrine.is_some() && !world.rules.features.doctrine {
        return Err(Reason::FeatureOff);
    }
    let mut verdict = Verdict::default();
    if !spec.buildable || !world.rules.doctrine_available(spec.doctrine, world.player(context.player).doctrine) {
        verdict.note(Reason::NotAllowed);
    }
    if context.over_limit || kind == StructureKind::Silo && silos_full(context, ledger) {
        verdict.note(Reason::Limit);
    }
    if ledger.energy < world.structure_cost(kind) {
        verdict.note(Reason::NoEnergy);
    }
    let half = spec.half_extent();
    let Some(center) = map_point(world, x, y) else {
        verdict.note(Reason::OutOfRange);
        return verdict.finish(|| Directive::Build { kind, center: Point::default() });
    };
    let rect = footprint(center, half);
    if ledger.builds.iter().any(|(_, earlier)| rects_overlap(*earlier, rect)) {
        verdict.note(Reason::Duplicate);
    }
    if !terrain_fits(context, kind, center, rect) {
        verdict.note(Reason::BadTerrain);
    }
    if needs_builder(world, context.player, kind, center) {
        if engineering::worker(world, context.player, center, &ledger.builders).is_none() {
            verdict.note(Reason::NoAnchor);
        }
    } else if !has_anchor(world, context.player, center) {
        verdict.note(Reason::NoAnchor);
    }
    if verdict.0.is_none() && site_blocked(context, kind, center, half) {
        verdict.note(Reason::Blocked);
    }
    verdict.finish(|| Directive::Build { kind, center })
}

fn check_upgrade(
    context: &Context,
    ledger: &Ledger,
    at: i64,
    branch: snw_protocol::Upgrade,
) -> Result<Directive, Reason> {
    let rules = context.world.rules.tactics.ok_or(Reason::FeatureOff)?;
    let entity = visible_entity(context, at).ok_or(Reason::NoSuchEntity)?;
    if entity.owner() != context.player {
        return Err(Reason::NotOwner);
    }
    let Entity::Structure(s) = entity else { return Err(Reason::NotAllowed) };
    if s.kind != branch.building() {
        return Err(Reason::NotAllowed);
    }
    if s.upgrade.is_some() || ledger.upgraded.contains(&s.id) || ledger.scrapped.contains(&s.id) {
        return Err(Reason::Duplicate);
    }
    if !s.built || (!s.kind.is_fieldwork() && (!World::is_working(s) || s.power != Power::Grid)) {
        return Err(Reason::NotReady);
    }
    if context.over_limit {
        return Err(Reason::Limit);
    }
    if ledger.energy < rules.upgrade_cost {
        return Err(Reason::NoEnergy);
    }
    Ok(Directive::Upgrade { at: s.id, branch, cost: rules.upgrade_cost })
}

fn check_scrap(context: &Context, ledger: &Ledger, id: i64) -> Result<Directive, Reason> {
    let entity = visible_entity(context, id).ok_or(Reason::NoSuchEntity)?;
    if entity.owner() != context.player {
        return Err(Reason::NotOwner);
    }
    let Entity::Structure(structure) = entity else {
        return Err(Reason::NotAllowed);
    };
    // 自己的桥只有工地，架好就归中立了。
    if structure.kind == StructureKind::Core
        || (structure.kind.is_landmark() && structure.kind != StructureKind::Bridge)
    {
        return Err(Reason::NotAllowed);
    }
    if structure.kind == StructureKind::Fort
        && context.world.units.iter().any(|u| u.order == Some(Order::Sheltered { target: structure.id }))
    {
        return Err(Reason::Busy);
    }
    if ledger.scrapped.contains(&structure.id) || ledger.upgraded.contains(&structure.id) {
        return Err(Reason::Duplicate);
    }
    if context.over_limit {
        return Err(Reason::Limit);
    }
    Ok(Directive::Scrap { id: structure.id })
}

fn check_train(context: &Context, ledger: &Ledger, at: i64, kind: UnitKind) -> Result<Directive, Reason> {
    let world = context.world;
    let unit_spec = &world.rules.units[kind];
    if unit_spec.doctrine.is_some() && !world.rules.features.doctrine {
        return Err(Reason::FeatureOff);
    }
    let entity = visible_entity(context, at).ok_or(Reason::NoSuchEntity)?;
    if entity.owner() != context.player {
        return Err(Reason::NotOwner);
    }
    let Entity::Structure(trainer) = entity else {
        return Err(Reason::NotAllowed);
    };
    let doctrine = world.player(context.player).doctrine;
    if !world.rules.structures[trainer.kind].can_train(kind)
        || !world.rules.doctrine_available(unit_spec.doctrine, doctrine)
    {
        return Err(Reason::NotAllowed);
    }
    if context.over_limit || ledger.pop + unit_spec.pop > world.rules.game.pop_cap {
        return Err(Reason::Limit);
    }
    if trainer.training.is_some() || ledger.busy.contains(&trainer.id) {
        return Err(Reason::Busy);
    }
    if !World::is_working(trainer) || trainer.power != Power::Grid {
        return Err(Reason::NotReady);
    }
    let cost = world.rules.train_cost(kind, trainer.upgrade);
    if ledger.energy < cost {
        return Err(Reason::NoEnergy);
    }
    Ok(Directive::Train { at: trainer.id, kind, cost })
}

fn shares_grid(world: &World, a: u32, b: u32) -> bool {
    let grid_components = |player: u32| {
        world
            .structures
            .iter()
            .filter(move |structure| structure.owner == player && structure.power == Power::Grid)
            .filter_map(|structure| structure.component)
    };
    grid_components(a).any(|component| grid_components(b).any(|other| other == component))
}

fn check_give(context: &Context, ledger: &Ledger, to: i64, amount: i64) -> Result<Directive, Reason> {
    let world = context.world;
    let teammate = u32::try_from(to)
        .ok()
        .filter(|to| *to >= 1 && *to as usize <= world.players.len() && *to != context.player)
        .filter(|to| world.player(*to).team == context.team)
        .ok_or(Reason::NotAllowed)?;
    if context.over_limit {
        return Err(Reason::Limit);
    }
    if !shares_grid(world, context.player, teammate) {
        return Err(Reason::NoAnchor);
    }
    let amount = u32::try_from(amount).ok().filter(|amount| *amount <= ledger.energy).ok_or(Reason::NoEnergy)?;
    Ok(Directive::Give { to: teammate, amount })
}
