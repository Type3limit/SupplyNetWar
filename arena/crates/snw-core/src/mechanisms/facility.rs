use snw_geometry::body::edge_within;
use snw_protocol::{ClaimView, Event, UnitKind};

use crate::world::{Notice, Structure, World, team_bit};

// Why: 规则 5.9：步兵站在设施跟前、近处没有别队的地面部队，连着满 claim_ms 就归它的主人；中断就从头算。人走了设施还是他的。
pub fn advance(world: &mut World) {
    let Some(rules) = world.rules.facilities else { return };
    for index in 0..world.structures.len() {
        let facility = &world.structures[index];
        if !facility.kind.is_facility() {
            continue;
        }
        let mut present = 0;
        let mut taker = None;
        for unit in world.units.iter().filter(|unit| !unit.is_sheltered() && !world.flies(unit.kind)) {
            if edge_within(unit.body(), facility.body(), rules.range) {
                present |= team_bit(unit.team);
                let able = unit.kind == UnitKind::Infantry && !world.is_starved(unit);
                taker = taker.or(able.then_some((unit.owner, unit.team)));
            }
        }
        let owned = |team: u32| facility.holder != 0 && world.player(facility.holder).team == team;
        let taker = taker.filter(|(_, team)| present.count_ones() == 1 && !owned(*team));
        let elapsed = world.rules.game.tick_ms;
        let facility = &mut world.structures[index];
        let Some((owner, team)) = taker else {
            (facility.claimant, facility.claim_ms) = (0, 0);
            continue;
        };
        facility.claim_ms = if facility.claimant == team { facility.claim_ms + elapsed } else { elapsed };
        facility.claimant = team;
        if facility.claim_ms >= rules.claim_ms {
            facility.holder = owner;
            (facility.claimant, facility.claim_ms) = (0, 0);
            let (id, pos) = (facility.id, facility.pos);
            let event = Event::Claimed { tick: world.tick, id, by: owner, x: pos.x, y: pos.y };
            world.scratch.notices.push(Notice::All(event));
        }
    }
}

pub fn view(facility: &Structure) -> ClaimView {
    ClaimView { holder: facility.holder, claimant: facility.claimant, held_ms: facility.claim_ms }
}
