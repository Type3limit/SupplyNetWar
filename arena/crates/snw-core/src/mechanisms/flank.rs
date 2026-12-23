use snw_protocol::Event;

use crate::world::{Notice, World, team_bit};

// 一次来自敌方单位的攻击：谁打的、哪个 tick、开火时它在受害者的哪个方向。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Press {
    pub by: u32,
    pub tick: u32,
    pub offset: (i32, i32),
}

// Why: 规则 7.7：夹角要大于 120°；只大于 90° 的话，正面一字排开的长队打中间的单位也会算夹击。
fn opposed(a: Press, b: Press) -> bool {
    let [ax, ay, bx, by] = [a.offset.0, a.offset.1, b.offset.0, b.offset.1].map(i128::from);
    let dot = ax * bx + ay * by;
    dot < 0 && 4 * dot * dot > (ax * ax + ay * ay) * (bx * bx + by * by)
}

// Why: 同一个 tick 的开火同时结算，所以先记下全部攻击方向、判定完夹击，再算伤害。
pub(crate) fn judge(world: &mut World, hits: impl Iterator<Item = (usize, u32)>) {
    let tick = world.tick;
    let window = world.rules.ticks_for(world.rules.flank.window_ms);
    for (attacker, target) in hits {
        let (by, from) = (world.units[attacker].id, world.units[attacker].pos);
        let Some(index) = world.unit_index(target) else { continue };
        let victim = &mut world.units[index];
        victim.presses.retain(|press| press.by != by);
        victim.presses.push(Press { by, tick, offset: (from.x - victim.pos.x, from.y - victim.pos.y) });
    }
    for unit in &mut world.units {
        unit.presses.retain(|press| press.tick + window > tick);
        let caught = unit
            .presses
            .iter()
            .enumerate()
            .any(|(index, press)| unit.presses[index + 1..].iter().any(|other| opposed(*press, *other)));
        if caught && !unit.flanked {
            world.scratch.notices.push(Notice::Witnessed {
                owner: unit.owner,
                seen_by: unit.seen_by | team_bit(unit.team),
                event: Event::Flanked { tick, id: unit.id },
            });
        }
        unit.flanked = caught;
    }
}
