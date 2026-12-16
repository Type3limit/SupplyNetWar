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
            StructureKind::Hubstation => world.teams[structure.team as usize - 1].vp += hub_vp * pct / 100,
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
