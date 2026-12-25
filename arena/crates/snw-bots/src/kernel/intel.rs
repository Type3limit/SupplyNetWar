use std::collections::BTreeMap;

use snw_protocol::{Event, Point, Rules, StructureKind, UnitKind};

use crate::geometry::within;
use crate::situation::{Situation, position};

const REMEMBER_MS: u32 = 120_000;
const DENIED_MS: u32 = 300_000;
const ARMOR_PCT: u32 = 40;
const SOFT_PCT: u32 = 60;
// 对手的兵里打得着天上的不到这个比例，直升机就能白打它。
const OPEN_SKY_PCT: u32 = 20;
const EXCESS_PER_TOWER: u32 = 150;
const MOST_TOWERS: u32 = 5;

// seen 是最近两分钟里见过的敌方单位，看着它死的就划掉；造什么塔、练什么兵都看这份名单。denied 是最近被别人拦下的导弹原定的落点。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Intel {
    seen: BTreeMap<u32, (UnitKind, u32)>,
    denied: Vec<(Point, u32)>,
}

impl Intel {
    pub fn observe(&mut self, situation: &Situation) {
        let now = situation.state.time_ms;
        for unit in situation.enemy_units() {
            self.seen.insert(unit.id, (unit.kind, now));
        }
        for event in &situation.state.events {
            match event {
                Event::Destroyed { id, .. } => {
                    self.seen.remove(id);
                }
                Event::Intercepted { by, x, y, .. } if *by != situation.state.me.id => {
                    self.denied.push((Point::new(*x, *y), now));
                }
                _ => {}
            }
        }
        self.seen.retain(|_, (_, at)| now < *at + REMEMBER_MS);
        self.denied.retain(|(_, at)| now < *at + DENIED_MS);
    }

    pub fn count(&self, kind: UnitKind) -> usize {
        self.seen.values().filter(|(seen, _)| *seen == kind).count()
    }

    // 对手大概有几辆防空车。Why: 防空车多半停在看不见的地方，被拦下几枚就当有几辆。
    pub fn flaks(&self) -> usize {
        self.count(UnitKind::Flak).max(self.denied.len())
    }

    // 其中罩得住 at 的有几辆。
    pub fn cover(&self, situation: &Situation, at: Point) -> usize {
        let flak = &situation.memory.rules.units[UnitKind::Flak];
        let reach = flak.weapon().map_or(0, |gun| (gun.range + flak.radius) as i32);
        let parked = situation
            .enemy_units()
            .filter(|unit| unit.kind == UnitKind::Flak && within(position(unit), at, reach))
            .count();
        parked.max(self.denied.iter().filter(|(spot, _)| within(*spot, at, reach)).count())
    }

    // 某种兵占见过的敌方兵力造价的百分比；什么都没见过时是 0。
    fn share(&self, rules: &Rules, kind: UnitKind) -> u32 {
        let total: u32 = self.seen.values().map(|(kind, _)| rules.units[*kind].cost).sum();
        self.count(kind) as u32 * rules.units[kind].cost * 100 / total.max(1)
    }

    // Why: 重击塔专打重甲，速射堡专压步兵和游骑，两样都打不着天上的；见到武装直升机或者看不清对手时放炮塔。
    pub fn tower(&self, rules: &Rules) -> StructureKind {
        let ready = |kind: StructureKind| rules.structures[kind].buildable;
        let soft = self.share(rules, UnitKind::Infantry)
            + self.share(rules, UnitKind::Assault)
            + self.share(rules, UnitKind::Raider);
        if self.count(UnitKind::Gunship) > 0 {
            StructureKind::Turret
        } else if self.share(rules, UnitKind::Heavy) >= ARMOR_PCT && ready(StructureKind::Lance) {
            StructureKind::Lance
        } else if soft >= SOFT_PCT && ready(StructureKind::Bunker) {
            StructureKind::Bunker
        } else {
            StructureKind::Turret
        }
    }

    // Why: 步兵和重甲要花塔价的一倍半到两倍才打得下防御塔。对手的兵比自己多出来的部分拿塔补上，等大军到了家门口再盖就晚了。
    pub fn bulwark(&self, situation: &Situation) -> usize {
        let rules = &situation.memory.rules;
        let price = |kind: UnitKind| {
            let spec = &rules.units[kind];
            spec.weapon().filter(|gun| gun.hits(false)).map_or(0, |_| spec.cost)
        };
        let theirs: u32 = self.seen.values().map(|(kind, _)| price(*kind)).sum();
        let mine: u32 = situation.my_units().map(|unit| price(unit.kind)).sum();
        (theirs.saturating_sub(mine) / EXCESS_PER_TOWER).min(MOST_TOWERS) as usize
    }

    // Why: 单位互相克制，照着对手的编成补克制它的兵；一半仍按原来的比例练，免得被对手牵着走。
    pub fn answer(&self, rules: &Rules, base: &[(UnitKind, u32)], flying: bool) -> Vec<(UnitKind, u32)> {
        let mut mix: Vec<(UnitKind, u32)> = base.to_vec();
        if self.seen.is_empty() {
            return mix;
        }
        let whole: u32 = base.iter().map(|(_, weight)| weight).sum();
        for (_, weight) in &mut mix {
            *weight *= 100;
        }
        let mut costs = [0u32; UnitKind::ALL.len()];
        for (kind, _) in self.seen.values() {
            costs[kind.index()] += rules.units[*kind].cost;
        }
        let total = costs.iter().sum::<u32>().max(1);
        let share = |kind: UnitKind| costs[kind.index()] * 100 / total;
        let guard: u32 = rules.units.kinds().filter(|k| rules.units[*k].anti_air).map(share).sum();
        for kind in rules.units.kinds().filter(|k| share(*k) > 0) {
            let answer = match kind {
                UnitKind::Heavy if flying && guard < OPEN_SKY_PCT => UnitKind::Gunship,
                UnitKind::Heavy if rules.units[UnitKind::Destroyer].cost > 0 => UnitKind::Destroyer,
                UnitKind::Siege | UnitKind::Destroyer if rules.units[UnitKind::Assault].cost > 0 => UnitKind::Assault,
                UnitKind::Raider if flying && guard < OPEN_SKY_PCT => UnitKind::Gunship,
                UnitKind::Infantry | UnitKind::Assault | UnitKind::Heavy => UnitKind::Heavy,
                UnitKind::Raider | UnitKind::Gunship => UnitKind::Infantry,
                _ => UnitKind::Raider,
            };
            let weight = share(kind) * whole;
            match mix.iter_mut().find(|(have, _)| *have == answer) {
                Some((_, total)) => *total += weight,
                None => mix.push((answer, weight)),
            }
        }
        mix
    }
}
