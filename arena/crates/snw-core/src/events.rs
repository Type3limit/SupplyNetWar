use snw_geometry::grid::Point;
use snw_protocol::{Bearing, DamageHit, EntityKind, EntityType, Event, HitSource, InboxMsg};

use crate::world::{Notice, Structure, Unit, World, team_bit};

#[derive(Clone, Copy)]
pub(crate) enum Origin {
    Weapon { id: u32, pos: Point, seen_by: u64 },
    Missile,
}

fn bearing(at: Point, from: Point) -> Option<Bearing> {
    let dx = i64::from(from.x - at.x);
    let dy = i64::from(from.y - at.y);
    if dx == 0 && dy == 0 {
        return None;
    }
    let sum = dx.abs() + dy.abs();
    if 2 * dx * dx > sum * sum {
        return Some(if dx > 0 { Bearing::E } else { Bearing::W });
    }
    if 2 * dy * dy > sum * sum {
        return Some(if dy > 0 { Bearing::S } else { Bearing::N });
    }
    Some(match (dx > 0, dy > 0) {
        (true, true) => Bearing::Se,
        (true, false) => Bearing::Ne,
        (false, true) => Bearing::Sw,
        (false, false) => Bearing::Nw,
    })
}

impl Origin {
    fn hit(self, kind: EntityKind, entity_type: EntityType, at: Point, hp: u32, team: u32) -> DamageHit {
        // 开火后可能暴露射手，按命中前的视野决定能否公开编号。
        let (source, direction, attacker) = match self {
            Self::Weapon { id, pos, seen_by } => {
                (HitSource::Weapon, bearing(at, pos), (seen_by & team_bit(team) != 0).then_some(id))
            }
            Self::Missile => (HitSource::Missile, None, None),
        };
        DamageHit { kind, entity_type, x: at.x, y: at.y, hp, source, direction, attacker }
    }

    pub(crate) fn unit(self, unit: &Unit, amount: u32) -> Notice {
        let hit = self.hit(EntityKind::Unit, EntityType::Unit(unit.kind), unit.pos, unit.hp, unit.team);
        Notice::Damaged { player: unit.owner, id: unit.id, amount, hit }
    }

    pub(crate) fn structure(self, s: &Structure, amount: u32) -> Notice {
        let kind = if s.built { EntityKind::Structure } else { EntityKind::Site };
        let hit = self.hit(kind, EntityType::Structure(s.kind), s.pos, s.hp, s.team);
        Notice::Damaged { player: s.owner, id: s.id, amount, hit }
    }
}

pub(crate) fn destroyed_structure(tick: u32, structure: &Structure) -> Notice {
    let kind = if structure.built { EntityKind::Structure } else { EntityKind::Site };
    Notice::Witnessed {
        owner: structure.owner,
        seen_by: structure.seen_by | team_bit(structure.team),
        event: Event::Destroyed {
            tick,
            id: structure.id,
            kind,
            entity_type: EntityType::Structure(structure.kind),
            owner: structure.owner,
            x: Some(structure.pos.x),
            y: Some(structure.pos.y),
        },
    }
}

pub(crate) fn destroyed_unit(tick: u32, unit: &Unit) -> Notice {
    Notice::Witnessed {
        owner: unit.owner,
        seen_by: unit.seen_by | team_bit(unit.team),
        event: Event::Destroyed {
            tick,
            id: unit.id,
            kind: EntityKind::Unit,
            entity_type: EntityType::Unit(unit.kind),
            owner: unit.owner,
            x: Some(unit.pos.x),
            y: Some(unit.pos.y),
        },
    }
}

pub(crate) fn route(world: &mut World) {
    let mut notices = std::mem::take(&mut world.scratch.notices);
    let tick = world.tick;
    for notice in notices.drain(..) {
        match notice {
            Notice::Owner { player, event } => {
                let recipient = world.player_mut(player);
                if !recipient.eliminated {
                    recipient.events.push(event);
                }
            }
            Notice::All(event) => {
                for player in world.players.iter_mut().filter(|player| !player.eliminated) {
                    player.events.push(event);
                }
            }
            Notice::Witnessed { owner, seen_by, event } => {
                for player in world.players.iter_mut().filter(|player| !player.eliminated) {
                    if player.id == owner || seen_by & team_bit(player.team) != 0 {
                        player.events.push(event);
                    }
                }
            }
            Notice::Damaged { player, id, amount, hit } => {
                let recipient = world.player_mut(player);
                if !recipient.eliminated {
                    let entry = recipient.damage.entry(id).or_insert((0, tick, hit));
                    *entry = (entry.0.saturating_add(amount), tick, hit);
                }
            }
        }
    }
    world.scratch.notices = notices;
    let says = std::mem::take(&mut world.scratch.says);
    for (from, say) in &says {
        let team = world.player(*from).team;
        for player in world.players.iter_mut().filter(|player| player.team == team && player.id != *from) {
            if !player.eliminated {
                player.inbox.push(InboxMsg::new(*from, tick, say.clone()));
            }
        }
    }
    world.scratch.says = says;
    world.scratch.says.clear();
}
