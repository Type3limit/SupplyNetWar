use std::cmp::Reverse;

use snw_protocol::{EndReason, Event, Power, RankEntry};

use crate::events::{destroyed_structure, destroyed_unit};
use crate::world::{Notice, Outcome, World};

pub fn run(world: &mut World) {
    eliminate(world);
    world.outcome = decide(world);
}

fn eliminate(world: &mut World) {
    let fallen: Vec<u32> = world
        .teams
        .iter()
        .filter(|team| team.eliminated_tick.is_none())
        .filter(|team| team.members.iter().all(|member| !world.player(*member).core_alive))
        .map(|team| team.id)
        .collect();
    if fallen.is_empty() {
        return;
    }
    let tick = world.tick;
    for team in &fallen {
        let worth = world.net_worth(*team);
        let entry = world.team_mut(*team);
        entry.worth_at_elimination = worth;
        entry.eliminated_tick = Some(tick);
        for member in entry.members.clone() {
            world.player_mut(member).eliminated = true;
        }
        world.scratch.notices.push(Notice::All(Event::TeamEliminated { tick, team: *team }));
    }
    let mut removed: Vec<(u32, Notice)> = world
        .units
        .iter()
        .filter(|unit| fallen.contains(&unit.team))
        .map(|unit| (unit.id, destroyed_unit(tick, unit)))
        .collect();
    world.units.retain(|unit| !fallen.contains(&unit.team));
    let sites: Vec<u32> = world
        .structures
        .iter()
        .filter(|structure| !structure.built && fallen.contains(&structure.team))
        .map(|structure| structure.id)
        .collect();
    for id in sites {
        if let Some(index) = world.structure_index(id) {
            let site = world.remove_structure(index);
            removed.push((site.id, destroyed_structure(tick, &site)));
        }
    }
    removed.sort_by_key(|(id, _)| *id);
    world.scratch.notices.extend(removed.into_iter().map(|(_, notice)| notice));
    for structure in world.structures.iter_mut().filter(|structure| structure.holder != 0) {
        if world.players[structure.holder as usize - 1].eliminated {
            structure.holder = 0;
        }
    }
    for structure in world.structures.iter_mut().filter(|structure| fallen.contains(&structure.team)) {
        if structure.kind.is_landmark() {
            structure.owner = 0;
            structure.team = 0;
            world.index.structures_dirty = true;
        }
        structure.training = None;
        structure.power = Power::Unpowered;
        structure.reboot_ms = 0;
        structure.component = None;
        structure.assigned = None;
        structure.engaged = None;
    }
    world.grid_dirty = true;
}

#[derive(Clone, Copy)]
struct Standing {
    team: u32,
    vp: u32,
    worth: u32,
    eliminated_tick: Option<u32>,
}

impl Standing {
    fn key(&self) -> (u32, u32, u32) {
        (self.eliminated_tick.unwrap_or(u32::MAX), self.vp, self.worth)
    }

    fn score(&self) -> (u32, u32) {
        (self.vp, self.worth)
    }
}

fn standings(world: &World) -> Vec<Standing> {
    world
        .teams
        .iter()
        .map(|team| Standing {
            team: team.id,
            vp: team.vp,
            worth: match team.eliminated_tick {
                Some(_) => team.worth_at_elimination,
                None => world.net_worth(team.id),
            },
            eliminated_tick: team.eliminated_tick,
        })
        .collect()
}

fn unique_best(candidates: &[Standing]) -> Option<u32> {
    let best = candidates.iter().map(Standing::score).max()?;
    let mut leaders = candidates.iter().filter(|standing| standing.score() == best);
    let leader = leaders.next()?;
    leaders.next().is_none().then_some(leader.team)
}

fn decide(world: &World) -> Option<Outcome> {
    let standings = standings(world);
    let alive: Vec<Standing> =
        standings.iter().copied().filter(|standing| standing.eliminated_tick.is_none()).collect();
    let (reason, winner) = if alive.len() == 1 {
        (EndReason::CoreKill, Some(alive[0].team))
    } else if alive.is_empty() {
        let last: Vec<Standing> =
            standings.iter().copied().filter(|standing| standing.eliminated_tick == Some(world.tick)).collect();
        (EndReason::CoreKill, unique_best(&last))
    } else if world.teams.iter().any(|team| team.vp >= world.vp_goal) {
        (EndReason::Vp, unique_best(&alive))
    } else if world.tick >= world.last_tick() {
        (EndReason::Time, unique_best(&alive))
    } else {
        return None;
    };
    Some(Outcome { reason, tick: world.tick, winner_team: winner, ranking: rank(world, standings, winner) })
}

fn rank(world: &World, mut standings: Vec<Standing>, winner: Option<u32>) -> Vec<RankEntry> {
    standings.sort_by_key(|standing| (standing.team != winner.unwrap_or(0), Reverse(standing.key()), standing.team));
    let tick_ms = world.rules.game.tick_ms;
    let mut ranking: Vec<RankEntry> = Vec::with_capacity(standings.len());
    for (position, standing) in standings.iter().enumerate() {
        let previous = position.checked_sub(1).map(|earlier| standings[earlier]);
        let tied = previous.is_some_and(|previous| {
            previous.key() == standing.key()
                && previous.team != winner.unwrap_or(0)
                && standing.team != winner.unwrap_or(0)
        });
        let rank = if tied { ranking[position - 1].rank } else { position as u32 + 1 };
        ranking.push(RankEntry {
            team: standing.team,
            rank,
            vp: standing.vp,
            net_worth: standing.worth,
            eliminated_ms: standing.eliminated_tick.map(|tick| (tick - 1) * tick_ms),
        });
    }
    ranking
}
