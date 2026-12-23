use serde_json::json;
use snw_core::World;
use snw_geometry::grid::{BitGrid, CELL};
use snw_protocol::{Power, StructureKind, Terrain};

use crate::frame::{
    NO_TRAINING, STRUCTURE, UNIT, deck_code, deck_of, flag, order_code, player_state, structure_state, unit_state, what,
};
use crate::layout::{HEADER, sections};
use crate::session::{KEYFRAME_TICKS, Replay};

pub const FORMAT: u32 = 3;

pub fn scene(replay: &Replay, world: &World, last_tick: u32) -> String {
    let side = world.grid.side as usize;
    let terrain: String = world.terrain.iter().map(|terrain| char::from(b'0' + terrain.index() as u8)).collect();
    let high: String = (0..side * side).map(|cell| if world.high.get(cell) { '1' } else { '0' }).collect();
    let names = |kinds: &[&'static str]| kinds.to_vec();
    json!({
        "format": FORMAT,
        "rules": replay.header.rules,
        "setup": replay.header.setup,
        "result": replay.result,
        "map": {
            "label": world.map.label,
            "side": side,
            "cell": CELL,
            "words_per_row": BitGrid::new(side).words_per_row(),
            "terrain": terrain,
            "high": high,
            "ramp_cells": world.map.ramp_cells,
            "ford_cells": world.map.ford_cells,
            "terrain_names": names(&Terrain::ALL.iter().map(|kind| kind.name()).collect::<Vec<_>>()),
            "ores": world.ores.iter().map(|ore| json!({ "x": ore.center.x, "y": ore.center.y, "half": ore.half, "reserve": ore.reserve })).collect::<Vec<_>>(),
            "houses": world.structures.iter().filter(|s| s.kind == StructureKind::House).map(|s| json!({ "x": s.pos.x, "y": s.pos.y })).collect::<Vec<_>>(),
            "trees": world.structures.iter().filter(|s| s.kind == StructureKind::Tree).map(|s| json!({ "x": s.pos.x, "y": s.pos.y })).collect::<Vec<_>>(),
            "hubs": world.hubs.iter().zip(&world.hub_worth).map(|(hub, worth)| json!({ "x": hub.x, "y": hub.y, "worth": worth })).collect::<Vec<_>>(),
            "bridges": world.structures.iter().filter(|s| s.kind == StructureKind::Bridge).map(|s| json!({ "x": s.pos.x, "y": s.pos.y, "deck": deck_of(world, s.kind, s.pos, s.half) })).collect::<Vec<_>>(),
            "facilities": world.structures.iter().filter(|s| s.kind.is_facility()).map(|s| json!({ "kind": s.kind.name(), "x": s.pos.x, "y": s.pos.y })).collect::<Vec<_>>(),
        },
        "storms": world.storms,
        "players": world.players.iter().map(|player| json!({
            "id": player.id,
            "team": player.team,
            "entrant": player.entrant,
            "name": replay.header.entrants.get(player.entrant),
        })).collect::<Vec<_>>(),
        "teams": world.teams.iter().map(|team| json!({ "id": team.id, "members": team.members })).collect::<Vec<_>>(),
        "unit_kinds": world.rules.units.kinds().map(|kind| kind.name()).collect::<Vec<_>>(),
        "structure_kinds": world.rules.structures.kinds().map(|kind| kind.name()).collect::<Vec<_>>(),
        "upgrade_names": snw_protocol::Upgrade::ALL.iter().map(|u| u.name()).collect::<Vec<_>>(),
        "power_names": Power::ALL.iter().map(|kind| kind.name()).collect::<Vec<_>>(),
        "tick_ms": world.rules.game.tick_ms,
        "decision_ticks": world.rules.game.decision_ticks,
        "last_tick": last_tick,
        "keyframe_ticks": KEYFRAME_TICKS,
        "vp_goal": world.vp_goal,
        "max_time_ms": world.max_time_ms,
        "layout": { "header": HEADER, "sections": sections() },
        "codes": codes(),
    })
    .to_string()
}

fn codes() -> serde_json::Value {
    json!({
        "class": { "unit": UNIT, "structure": STRUCTURE },
        "no_training": NO_TRAINING,
        "flag": { "start": flag::START, "over": flag::OVER },
        "what": {
            "appeared": what::APPEARED,
            "vanished": what::VANISHED,
            "completed": what::COMPLETED,
            "captured": what::CAPTURED,
            "power": what::POWER,
            "claimed": what::CLAIMED,
            "struck": what::STRUCK,
            "intercepted": what::INTERCEPTED,
            "promoted": what::PROMOTED,
        },
        "deck": { "none": deck_code::NONE, "across": deck_code::ACROSS, "down": deck_code::DOWN },
        "unit_state": {
            "moving": unit_state::MOVING,
            "fired": unit_state::FIRED,
            "starved": unit_state::STARVED,
            "passive": unit_state::PASSIVE,
            "hold": unit_state::HOLD,
            "queued": unit_state::QUEUED,
            "concealed": unit_state::CONCEALED,
            "flanked": unit_state::FLANKED,
            "suppressed": unit_state::SUPPRESSED,
        },
        "structure_state": {
            "built": structure_state::BUILT,
            "fired": structure_state::FIRED,
            "working": structure_state::WORKING,
            "rebooting": structure_state::REBOOTING,
            "waiting": structure_state::WAITING,
            "aiming": structure_state::AIMING,
            "alert": structure_state::ALERT,
            "overdrive": structure_state::OVERDRIVE,
        },
        "player_state": {
            "brownout": player_state::BROWNOUT,
            "core_alive": player_state::CORE_ALIVE,
            "eliminated": player_state::ELIMINATED,
        },
        "order": {
            "none": order_code::NONE,
            "move": order_code::MOVE,
            "attack_move": order_code::ATTACK_MOVE,
            "patrol": order_code::PATROL,
            "attack": order_code::ATTACK,
            "follow": order_code::FOLLOW,
            "hold": order_code::HOLD,
            "capture": order_code::CAPTURE,
            "garrison": order_code::GARRISON,
            "sheltered": order_code::SHELTERED,
            "clear": order_code::CLEAR,
        },
    })
}
