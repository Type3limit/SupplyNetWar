use snw_protocol::{EntityKind, EntityType, Event, InboxMsg};

use crate::world::{Notice, Structure, Unit, World, team_bit};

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
            Notice::Damaged { player, id, amount } => {
                let recipient = world.player_mut(player);
                if !recipient.eliminated {
                    let entry = recipient.damage.entry(id).or_insert((0, tick));
                    entry.0 += amount;
                    entry.1 = tick;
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
