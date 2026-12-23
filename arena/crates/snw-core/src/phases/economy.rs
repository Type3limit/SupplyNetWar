use snw_protocol::{Event, Power, StructureKind};

use crate::mechanisms::overdrive;
use crate::world::{Notice, World};

pub fn run(world: &mut World) {
    collect_income(world);
    if world.is_upkeep_tick() {
        charge_upkeep(world);
    }
}

fn collect_income(world: &mut World) {
    let mut income: Vec<u32> = world
        .players
        .iter()
        .map(|player| if player.core_alive && !player.eliminated { world.rules.economy.core_income } else { 0 })
        .collect();
    let yield_per_second = world.rules.economy.extractor_income;
    let hub_vp = world.rules.economy.hub_vp;
    for structure in &world.structures {
        if let Some(rules) = world.rules.facilities
            && structure.kind == StructureKind::PowerPlant
            && structure.holder != 0
        {
            income[structure.holder as usize - 1] += rules.plant_income;
        }
        if structure.power != Power::Grid || !World::is_working(structure) {
            continue;
        }
        let pct = overdrive::output_pct(world, structure);
        match structure.kind {
            StructureKind::Extractor => {
                if let Some(ore) = world.ores.iter_mut().find(|ore| ore.center == structure.pos) {
                    let mined = ore.reserve.min(yield_per_second * pct / 100);
                    ore.reserve -= mined;
                    income[structure.owner as usize - 1] += mined;
                }
            }
            StructureKind::Hubstation => {
                let pct = pct * world.hub_pct(structure.pos) / 100;
                let team = &mut world.teams[structure.team as usize - 1];
                if let Some(t) = world.rules.tactics {
                    let rate = if structure.upgrade == Some(snw_protocol::Upgrade::Yield) {
                        pct * t.yield_pct / 100
                    } else {
                        pct
                    };
                    team.credit(hub_vp, rate);
                } else {
                    team.vp += hub_vp * pct / 100;
                }
            }
            _ => {}
        }
    }
    for (player, earned) in world.players.iter_mut().zip(income) {
        player.income = earned;
        player.energy += earned;
    }
}

fn charge_upkeep(world: &mut World) {
    let tick = world.tick;
    for index in 0..world.players.len() {
        if world.players[index].eliminated {
            continue;
        }
        let id = world.players[index].id;
        let due = world.upkeep_due(id);
        let player = &mut world.players[index];
        let short = player.energy < due;
        player.energy = player.energy.saturating_sub(due);
        if short != player.brownout {
            player.brownout = short;
            world.scratch.notices.push(Notice::Owner { player: id, event: Event::Brownout { tick, active: short } });
        }
    }
}
