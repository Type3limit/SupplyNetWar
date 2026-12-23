use snw_protocol::StructureKind;

use crate::world::{Structure, World};

// Why: 规则 11.1：核心、墙体、储能站和野战节点不能超载。
pub fn allowed(kind: StructureKind) -> bool {
    !kind.is_landmark()
        && !kind.is_fieldwork()
        && !matches!(
            kind,
            StructureKind::Bunker
                | StructureKind::Lance
                | StructureKind::Core
                | StructureKind::Depot
                | StructureKind::Outpost
                | StructureKind::Wall
                | StructureKind::Silo
        )
}

// Why: 规则 11.2：超载期间按建筑分列的倍率放大产出；不在超载期的建筑倍率是 100%。
pub fn output_pct(world: &World, structure: &Structure) -> u32 {
    if structure.overdrive_ms == 0 {
        return 100;
    }
    world.rules.overdrive.output_pct.get(&structure.kind).copied().unwrap_or(100)
}

// Why: 规则 11.3：过热的建筑受到的每次伤害按 overheat_damage_pct 放大。
pub fn damage_taken(world: &World, structure: &Structure, damage: u32) -> u32 {
    if structure.overheat_ms == 0 { damage } else { damage * world.rules.overdrive.overheat_damage_pct / 100 }
}

pub fn start(world: &mut World, index: usize) {
    let structure = &mut world.structures[index];
    structure.overdrive_ms = world.rules.overdrive.active_ms;
    world.grid_dirty |= structure.kind == StructureKind::Relay;
}

// Why: 规则 16.1：超载期减到 0 时同一步接着开始过热，接续开始的过热当步不减；中继塔的计时变化改变连线上限，电网要重算。
pub fn tick(world: &mut World) {
    let elapsed = world.rules.game.tick_ms;
    let overheat = world.rules.overdrive.overheat_ms;
    let mut regrid = false;
    for structure in &mut world.structures {
        let relay = structure.kind == StructureKind::Relay;
        if structure.overdrive_ms > 0 {
            structure.overdrive_ms = structure.overdrive_ms.saturating_sub(elapsed);
            if structure.overdrive_ms == 0 {
                structure.overheat_ms = overheat;
                regrid |= relay;
            }
        } else if structure.overheat_ms > 0 {
            structure.overheat_ms = structure.overheat_ms.saturating_sub(elapsed);
            regrid |= relay && structure.overheat_ms == 0;
        }
    }
    world.grid_dirty |= regrid;
}

// Why: 规则 11.4：中继塔的连线上限只看它的超载和过热计时；超载中的中继塔不受磁暴影响。
pub fn relay_limit(world: &World, structure: &Structure) -> Option<u32> {
    (structure.kind == StructureKind::Relay && structure.overdrive_ms > 0)
        .then_some(world.rules.overdrive.relay_link_range)
}

pub fn overheated_relay(structure: &Structure) -> bool {
    structure.kind == StructureKind::Relay && structure.overheat_ms > 0
}
