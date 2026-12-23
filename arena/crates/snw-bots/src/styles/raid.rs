use std::collections::BTreeSet;

use snw_protocol::{OrderView, Point, Rules, StructureKind, StructureView, UnitKind, UnitView, Weapon};

use crate::catalog::{BotInfo, Role};
use crate::geometry::{away, cells, centroid, d2, distance, isqrt, toward, within};
use crate::kernel::ledger::Ledger;
use crate::kernel::network::{Step, reach};
use crate::kernel::plan::{
    claim_hubs, count_mine, grow_extractors, keep_costly, keep_factories, keep_towers, rear, train_mix, train_one,
};
use crate::kernel::scout::Scout;
use crate::kernel::squad::{Squad, Task};
use crate::kernel::{Kernel, Level, armed};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::{Situation, position, site_of, working};
use crate::styles::{Strategy, Styled, count_kind, home_guard, taken, threat_at_home, units_of};
use crate::{Bot, Conduct, driver::Driver};

const ORE_REACH_CELLS: i32 = 80;
const FACTORY_CELLS: i32 = 12;
const HOME_TURRET_CELLS: i32 = 10;
const TOLL_PCT: u32 = 40;
const LAST_STAND_CELLS: i32 = 30;
const CHASE_CELLS: i32 = 40;
const DANGER_CELLS: i32 = 14;
const WARY_CELLS: i32 = 30;
const SIDESTEP_CELLS: i32 = 18;
const SAME_SPOT_CELLS: i32 = 4;
const TOWER_MARGIN_CELLS: i32 = 4;
// Why: 游骑同价打不过步兵，正面碰上大队人马一分钟就赔光；对手的生命值到自己的一半就撤。
const RAIDER_ODDS: u32 = 2;
const HOME_CELLS: i32 = 10;
const LURK_CELLS: i32 = 36;
const FLIGHT: usize = 2;
const RAIDER_SHARE_PCT: u32 = 60;
const REAR_CELLS: i32 = 8;
const AIRFIELD_MS: u32 = 240_000;
const BRIDGE_MS: u32 = 120_000;

const PARAMS: &[ParamSpec] = &[
    ParamSpec { name: "squad", default: 6, min: 2, max: 8, help: "每支游骑小队的人数" },
    ParamSpec { name: "squads", default: 3, min: 1, max: 4, help: "同时在外的游骑小队数" },
    ParamSpec { name: "first_raid_s", default: 81, min: 60, max: 600, help: "最早在第几秒派出第一支小队" },
    ParamSpec { name: "extractors", default: 10, min: 2, max: 12, help: "采集站的目标数" },
    ParamSpec { name: "turrets", default: 0, min: 0, max: 4, help: "核心旁的炮塔数" },
    ParamSpec {
        name: "prey", default: 0, min: 0, max: 2, help: "目标偏好：0 割点，1 采集站，2 最近的建筑"
    },
    ParamSpec {
        name: "retreat_pct", default: 31, min: 10, max: 90, help: "小队剩余生命低于出发时的这个百分比就回家"
    },
    ParamSpec { name: "guards", default: 8, min: 0, max: 20, help: "守家的步兵和重甲数" },
    ParamSpec { name: "hubs", default: 1, min: 0, max: 3, help: "要占的枢纽数" },
    ParamSpec { name: "gunships", default: 5, min: 0, max: 8, help: "武装直升机的数量" },
    ParamSpec {
        name: "strike",
        default: 24,
        min: 0,
        max: 30,
        help: "家里攒够这么多游骑就一起直取对手核心，0 表示从不",
    },
];

const RULE_SHARE: &str = "游骑和武装直升机占武装单位花费的六成以上";
const RULE_CAPTURE: &str = "不夺取";

pub const INFO: BotInfo = BotInfo {
    name: "b5_raid",
    title: "游击切线",
    role: Role::Benchmark {
        code: "B5", constraint: "游骑和武装直升机占武装单位花费的六成以上；不夺取"
    },
    style: "用游骑和武装直升机拆对手的中继塔，不打正面",
    purpose: "流派基准组：调数值时代表游击切线，也是游击陪练的底子",
    behavior: "经济够用即可，早早起兵工厂连续训练游骑，凑够一队就出发；按对手电网的形状挑割点、采集站或最近的建筑，先算一算要挨几座塔的火力，划不来就换一个，拆完接着去下一处；碰上打不过的敌军、挡在路上的防御塔就绕开，去拆没人守的地方，损失过半才回家补员，部队打光了先补兵再修电网。家里来敌时待命的游骑一起迎战；看见挡不住的大军压过来，或者攒够一大队，就算一算拆不拆得完对手的核心，拆得完才全队去换家。直升机不绕速射堡和重击塔。家里只留防御塔和少量步兵、重甲。",
    weakness: "正面打不过，遇到网状布线和纵深炮塔时收效很小。",
    counter: "给割点加备份线路，关键路段放炮塔和步兵，它们也打得到直升机；家里常备一队步兵，防它攒一大队游骑直取核心。",
    params: PARAMS,
};

#[derive(Clone, Debug, PartialEq, Eq)]
struct Band {
    members: BTreeSet<u32>,
    target: Option<u32>,
    strength: u32,
    returning: bool,
    strike: bool,
}

pub struct Raid {
    params: Params,
    guard: Squad,
    pool: BTreeSet<u32>,
    bands: Vec<Band>,
    scout: Scout,
}

pub fn build(params: Params, level: Level) -> Box<dyn Bot> {
    let placeholder = Squad::new(Task::Guard { at: Point::new(0, 0), radius: 0 }, Point::new(0, 0));
    let strategy =
        Raid { params, guard: placeholder, pool: BTreeSet::new(), bands: Vec::new(), scout: Scout::default() };
    Driver::boxed(Styled::new(Kernel::new(level), strategy))
}

// 花在游骑和武装直升机上的能量，和花在全部武装单位上的能量。
fn spending(ledger: &Ledger) -> (u32, u32) {
    let spent = |kinds: &[UnitKind]| kinds.iter().map(|kind| ledger.unit_spent(*kind)).sum::<u32>();
    let quick = spent(&[UnitKind::Raider, UnitKind::Gunship]);
    (quick, quick + spent(&[UnitKind::Infantry, UnitKind::Heavy, UnitKind::Siege]))
}

fn health(units: &[&UnitView]) -> u32 {
    units.iter().map(|unit| unit.hp).sum()
}

// 一支小队还剩多少生命、每秒拆得掉多少建筑、一千点生命值多少能量。
struct Force {
    hp: u32,
    strike: u32,
    price: u32,
    speed: u32,
    flies: bool,
}

impl Force {
    fn of(rules: &Rules, units: &[&UnitView]) -> Force {
        let kind = units[0].kind;
        let spec = &rules.units[kind];
        let strike = spec.weapon().map_or(0, |gun| gun.attack * gun.structure_damage_pct * 10 / gun.cooldown_ms);
        Force {
            hp: health(units),
            strike: (strike * units.len() as u32).max(1),
            price: spec.cost * 1000 / spec.hp,
            speed: spec.speed,
            flies: kind == UnitKind::Gunship,
        }
    }

    // Why: 一座炮塔每秒打掉二十几点生命，六个游骑冲进去一两秒就拆掉枢纽站，赔一个换一座是赚的；几座塔叠在一起、
    // 旁边还有步兵时才绕开。速射堡和重击塔打不着天上的（规则 7.10）。
    fn toll(&self, kernel: &Kernel, situation: &Situation, target: &StructureView) -> u32 {
        let at = site_of(target);
        let core_loss = situation.memory.rules.combat.core_loss.filter(|_| target.kind == StructureKind::Core);
        let pace = core_loss.map_or(self.strike, |loss| self.strike.min(loss.hp * 1000 / loss.window_ms));
        let shots = |gun: Weapon, from: Point, half: i32| {
            let reach = gun.range as i32 + half;
            let stay = 2000 * reach as u32 / self.speed + target.hp * 1000 / pace;
            let bites = within(from, at, reach) && gun.hits(self.flies);
            if bites { gun.attack * stay / gun.cooldown_ms } else { 0 }
        };
        let troops = kernel.battle.foes.iter().filter(|foe| !foe.structure);
        let fire: u32 = troops.filter_map(|foe| foe.weapon.map(|gun| shots(gun, foe.at, 0))).sum();
        fire + towers(situation).map(|(gun, from, half)| shots(gun, from, half)).sum::<u32>()
    }
}

// 对手通着电的防御塔和核心：武器、位置、半边长。看不见的当它还在。
fn towers<'s>(situation: &'s Situation) -> impl Iterator<Item = (Weapon, Point, i32)> + 's {
    let rules = &situation.memory.rules;
    situation.enemy_structures().filter(|tower| !tower.visible || working(tower)).filter_map(|tower| {
        let spec = &rules.structures[tower.kind];
        spec.weapon().map(|gun| (gun, site_of(tower), spec.half_extent()))
    })
}

// 给了 target 就打它，没给就走到 at；已经在做的不重复下令。
fn go(units: &[&UnitView], target: Option<u32>, at: Point, orders: &mut Orders) {
    let doing = |unit: &UnitView| match unit.order {
        Some(Some(OrderView::Attack { target: current })) => Some(current) == target,
        Some(Some(OrderView::Move { x, y })) => {
            target.is_none() && within(Point::new(x, y), at, cells(SAME_SPOT_CELLS))
        }
        _ => false,
    };
    let fresh: Vec<u32> = units.iter().filter(|unit| !doing(unit)).map(|unit| unit.id).collect();
    match target {
        Some(target) => orders.attack(&fresh, target),
        None => orders.move_to(&fresh, at),
    }
}

// 拆掉这座建筑对手亏多少能量：它的造价、停产的损失，和断在下游的那些建筑。
fn worth(prey: u32, kernel: &Kernel, situation: &Situation, structure: &StructureView) -> i64 {
    let cost = situation.memory.rules.structures[structure.kind].cost.unwrap_or(0);
    let idle = match structure.kind {
        StructureKind::Silo => 400,
        StructureKind::Hubstation => 160,
        StructureKind::Extractor | StructureKind::Factory | StructureKind::Airfield => 60,
        _ => 0,
    };
    let grid = &kernel.enemy_grid;
    let taste = match prey {
        0 => grid.index_of(structure.id).map_or(0, |index| grid.stranded[index]),
        1 if structure.kind == StructureKind::Extractor => 150,
        _ => 0,
    };
    i64::from(cost + idle + taste)
}

impl Raid {
    // 这附近有一群打不过的敌军时，返回它们的中心。
    // Why: 直升机只数打得着天上的对手；游骑打不着直升机，碰上了就走。塔的账另外算。
    fn menace(kernel: &Kernel, at: Point, reach: i32, force: &Force) -> Option<Point> {
        let near = || kernel.battle.armed_near(at, reach).filter(|foe| !foe.structure);
        let theirs: u32 = near().filter(|foe| foe.bites(force.flies)).map(|foe| foe.hp).sum();
        let beaten =
            if force.flies { theirs > force.hp } else { theirs * RAIDER_ODDS > force.hp || near().any(|foe| foe.air) };
        centroid(near().map(|foe| foe.at)).filter(|_| beaten)
    }

    fn outmatched(kernel: &Kernel, at: Point, force: &Force) -> bool {
        Raid::menace(kernel, at, cells(DANGER_CELLS), force).is_some()
    }

    // 挡在路上的塔：射程压着去目标的直线，又罩不到目标。罩着目标的躲不开，那笔账在 toll 里算。
    fn gauntlet(situation: &Situation, center: Point, goal: Point, force: &Force) -> Option<Point> {
        let margin = cells(TOWER_MARGIN_CELLS);
        let crosses = |at: Point, reach: i32| {
            let (dx, dy) = (i64::from(goal.x - center.x), i64::from(goal.y - center.y));
            let (px, py) = (i64::from(at.x - center.x), i64::from(at.y - center.y));
            let length = isqrt(dx * dx + dy * dy).max(1);
            dx * px + dy * py > 0 && (dx * py - dy * px).abs() / length < i64::from(reach)
        };
        towers(situation)
            .filter(|(gun, ..)| gun.hits(force.flies))
            .map(|(gun, at, half)| (at, gun.range as i32 + half + margin))
            .filter(|(at, reach)| within(*at, center, reach + margin) && !within(*at, goal, *reach))
            .filter(|(at, reach)| d2(*at, goal) < d2(center, goal) && crosses(*at, *reach))
            .map(|(at, _)| at)
            .min_by_key(|at| (d2(*at, center), at.y, at.x))
    }

    // Why: 直奔目标会一头撞进迎面压过来的大队人马，或者从防御塔底下穿过去。它们挡在前面时先贴着侧面走，绕过去以后再直奔目标；
    // 已经挨到跟前就先拉开，横着走还在它的射程里。
    fn around(kernel: &Kernel, situation: &Situation, center: Point, goal: Point, force: &Force) -> Point {
        let memory = situation.memory;
        let menace = Raid::menace(kernel, center, cells(WARY_CELLS), force);
        let menace = menace.filter(|at| d2(*at, goal) < d2(center, goal));
        let Some(ahead) = menace.or_else(|| Raid::gauntlet(situation, center, goal, force)) else { return goal };
        if within(ahead, center, cells(DANGER_CELLS)) {
            return memory.clamp(away(center, ahead, cells(SIDESTEP_CELLS)), cells(2));
        }
        let (dx, dy) = (ahead.x - center.x, ahead.y - center.y);
        let side = |x: i32, y: i32| {
            memory.clamp(toward(center, Point::new(center.x + x, center.y + y), cells(SIDESTEP_CELLS)), cells(2))
        };
        let (left, right) = (side(-dy, dx), side(dy, -dx));
        if d2(left, goal) <= d2(right, goal) { left } else { right }
    }

    fn form(&mut self, situation: &Situation) {
        let time = situation.state.time_ms;
        let size = self.params.count("squad") as usize;
        if time < self.params.count("first_raid_s") * 1000 {
            return;
        }
        // Why: 直升机过河越山不用绕，和游骑编在一起两边都得等。
        let ready = |kind: UnitKind| -> Vec<&UnitView> {
            let full = |unit: &&UnitView| {
                unit.kind == kind
                    && unit.rations == unit.max_rations
                    && within(position(unit), situation.memory.home, cells(LURK_CELLS))
            };
            units_of(situation, &self.pool).into_iter().filter(full).collect()
        };
        let gunships = ready(UnitKind::Gunship);
        let raiders = ready(UnitKind::Raider);
        let mass = self.params.count("strike") as usize;
        let strike = mass > 0 && raiders.len() >= mass;
        if !strike && self.bands.len() >= self.params.count("squads") as usize {
            return;
        }
        let size = if strike { raiders.len() } else { size };
        let (ready, size) = if gunships.len() >= FLIGHT && !strike { (gunships, FLIGHT) } else { (raiders, size) };
        if ready.len() < size {
            return;
        }
        let members: BTreeSet<u32> = ready.iter().take(size).map(|unit| unit.id).collect();
        self.pool.retain(|id| !members.contains(id));
        let strength = health(&ready[..size]);
        self.bands.push(Band { members, target: None, strength, returning: false, strike });
    }

    // Why: 压过来的敌军比自己全部的兵还多，家是守不住的，可这时候对手自己家里正空着。游骑比步兵快一倍、拆核心又快，
    // 看见大军过了半路就全队去换家，等它到了家门口再走就晚了。
    fn trade(&mut self, kernel: &Kernel, situation: &Situation) {
        let home = situation.memory.home;
        let Some(core) = situation.memory.nearest_enemy_core(home) else { return };
        let foes = kernel.battle.foes.iter().filter(|foe| !foe.structure && foe.bites(false));
        let invaders: u32 = foes.filter(|foe| d2(foe.at, home) < d2(foe.at, core.center)).map(|foe| foe.hp).sum();
        let army: u32 = situation.my_units().filter(|unit| armed(situation, unit)).map(|unit| unit.hp).sum();
        let raiders = |ids: &BTreeSet<u32>| -> Vec<&UnitView> {
            units_of(situation, ids).into_iter().filter(|unit| unit.kind == UnitKind::Raider).collect()
        };
        let pooled = raiders(&self.pool);
        let total = pooled.len() + self.bands.iter().map(|band| raiders(&band.members).len()).sum::<usize>();
        if invaders <= army || total < self.params.count("squad") as usize {
            return;
        }
        for band in self.bands.iter_mut().filter(|band| !raiders(&band.members).is_empty()) {
            band.strike = true;
            band.returning = false;
        }
        if !pooled.is_empty() {
            let members: BTreeSet<u32> = pooled.iter().map(|unit| unit.id).collect();
            self.pool.retain(|id| !members.contains(id));
            self.bands.push(Band { members, target: None, strength: health(&pooled), returning: false, strike: true });
        }
    }

    fn lead(&mut self, kernel: &Kernel, situation: &Situation, orders: &mut Orders) {
        let memory = situation.memory;
        let retreat = self.params.count("retreat_pct");
        let prey = self.params.count("prey");
        let fallback = self.scout.remaining(memory).first().copied();
        let mut claimed: Vec<u32> = self.bands.iter().filter_map(|band| band.target).collect();
        let mut done = Vec::new();
        let strikers = self.bands.iter().filter(|band| band.strike);
        let strikers: Vec<&UnitView> = strikers.flat_map(|band| units_of(situation, &band.members)).collect();
        for (index, band) in self.bands.iter_mut().enumerate() {
            let units = units_of(situation, &band.members);
            let Some(center) = centroid(units.iter().map(|unit| position(unit))) else {
                done.push(index);
                continue;
            };
            let force = Force::of(&memory.rules, &units);
            // Why: 一队六个拆不动核心，攒下一大队才冲。人是一边拆一边少的，拆得越来越慢，
            // 所以按满员算要挨的打不到总血量的一半才拆得完；拆不完就改去拆别的。已经冲到跟前的，掉头也要挨打，放宽一倍。
            if let Some(core) = memory.nearest_enemy_core(center).filter(|_| band.strike) {
                let all = Force::of(&memory.rules, &strikers);
                let target = situation.enemy_structures().find(|structure| structure.id == core.id);
                let margin = if within(center, core.center, cells(DANGER_CELLS)) { 1 } else { 2 };
                band.strike = target.is_some_and(|target| all.toll(kernel, situation, target) * margin <= all.hp);
                if band.strike {
                    band.target = Some(core.id);
                    let way = Raid::around(kernel, situation, center, core.center, &force);
                    let seen = situation.enemy_structures().any(|it| it.id == core.id && it.visible);
                    go(&units, (seen && way == core.center).then_some(core.id), way, orders);
                    continue;
                }
            }
            // Why: 游骑比步兵快一倍，路上碰到打不过的就换个没人守的地方拆，对手的大队人马只能跟着跑。
            let danger = Raid::menace(kernel, center, cells(DANGER_CELLS), &force);
            let pressed = danger.is_some();
            let gain = |structure: &StructureView| -> i64 {
                let at = site_of(structure);
                let toll = force.toll(kernel, situation, structure);
                if toll * 100 > force.hp * TOLL_PCT
                    || Raid::outmatched(kernel, at, &force)
                    || danger.is_some_and(|danger| d2(at, center) >= d2(at, danger))
                {
                    return 0;
                }
                let net = worth(prey, kernel, situation, structure) - i64::from(toll * force.price / 1000);
                net * 1000 / (i64::from(distance(center, at) / 1000) + 20)
            };
            let alive = situation.enemy_structures().find(|structure| Some(structure.id) == band.target);
            let target = alive.filter(|structure| gain(structure) > 0).or_else(|| {
                situation
                    .enemy_structures()
                    .filter(|structure| !matches!(structure.kind, StructureKind::Core | StructureKind::Wall))
                    .filter(|structure| !claimed.contains(&structure.id))
                    .map(|structure| (gain(structure), std::cmp::Reverse(structure.id), structure))
                    .filter(|(gain, ..)| *gain > 0)
                    .max_by_key(|(gain, id, _)| (*gain, *id))
                    .map(|(.., structure)| structure)
            });
            claimed.extend(target.map(|structure| structure.id));
            band.target = target.map(|structure| structure.id);
            if force.hp * 100 < band.strength * retreat || pressed && target.is_none() {
                band.returning = true;
            }
            if band.returning {
                if units.iter().all(|unit| within(position(unit), memory.home, cells(HOME_CELLS))) {
                    done.push(index);
                } else {
                    go(&units, None, Raid::around(kernel, situation, center, memory.home, &force), orders);
                }
                continue;
            }
            // Why: 在防御塔底下和步兵缠斗是白送；塔罩着的地方只冲进去拆目标，拆完就走。
            let shelled = towers(situation)
                .any(|(gun, at, half)| within(at, center, gun.range as i32 + half + cells(TOWER_MARGIN_CELLS)));
            let foes = kernel
                .battle
                .armed_near(center, cells(DANGER_CELLS))
                .any(|foe| !foe.structure && (force.flies || foe.bites(false)));
            let skirmish = !pressed && !shelled && foes;
            if skirmish {
                let squad = Squad {
                    members: band.members.clone(),
                    trucks: BTreeSet::new(),
                    task: Task::Attack { at: center },
                    home: memory.home,
                };
                kernel.lead(&squad, situation, orders);
                continue;
            }
            let ids: Vec<u32> = units.iter().map(|unit| unit.id).collect();
            // 落单的补给车、攻城炮和防空车追得上也打得过，比拆塔还划算。
            let quarry = situation
                .enemy_units()
                .filter(|unit| matches!(unit.kind, UnitKind::Truck | UnitKind::Siege | UnitKind::Flak) && !pressed)
                .filter(|unit| within(position(unit), center, cells(CHASE_CELLS)))
                .filter(|unit| !Raid::outmatched(kernel, position(unit), &force))
                .min_by_key(|unit| (d2(position(unit), center), unit.id));
            if let Some(quarry) = quarry {
                orders.attack(&ids, quarry.id);
                continue;
            }
            match target {
                Some(structure) => {
                    let way = Raid::around(kernel, situation, center, site_of(structure), &force);
                    let seen = structure.visible && !pressed && way == site_of(structure);
                    go(&units, seen.then_some(structure.id), way, orders);
                }
                None => {
                    let lurk = memory
                        .nearest_enemy_core(center)
                        .map(|core| toward(core.center, memory.home, cells(LURK_CELLS)))
                        .or(fallback)
                        .unwrap_or(memory.map_center());
                    if units.iter().all(|unit| crate::situation::idle(unit)) {
                        orders.move_to(&ids, lurk);
                    }
                }
            }
        }
        for index in done.into_iter().rev() {
            let band = self.bands.remove(index);
            self.pool.extend(band.members);
        }
    }

    fn economy(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) -> Step {
        let memory = situation.memory;
        let network = &kernel.network;
        let spacing = reach(&memory.rules) - cells(1);
        let factory_spot = toward(memory.home, memory.map_center(), cells(FACTORY_CELLS));
        if grow_extractors(network, situation, orders, 2, ORE_REACH_CELLS, spacing) == Step::Short {
            return Step::Short;
        }
        let factory = keep_factories(network, situation, orders, factory_spot, cells(FACTORY_CELLS));
        let turret_spot = toward(memory.home, memory.map_center(), cells(HOME_TURRET_CELLS));
        let turrets = (self.params.count("turrets") as usize).max(kernel.intel.bulwark(situation));
        let tower = kernel.intel.tower(&memory.rules);
        let towers = keep_towers(network, situation, orders, tower, turret_spot, turrets, cells(HOME_TURRET_CELLS));
        let hubs = self.params.count("hubs") as usize;
        let want = self.params.count("extractors") as usize;
        if factory == Step::Short
            || towers == Step::Short
            || claim_hubs(network, situation, orders, hubs, spacing) == Step::Short
            || grow_extractors(network, situation, orders, want, ORE_REACH_CELLS, spacing) == Step::Short
        {
            return Step::Short;
        }
        if situation.state.time_ms < AIRFIELD_MS || self.params.count("gunships") == 0 {
            return Step::Arrived;
        }
        let spot = rear(memory, cells(REAR_CELLS));
        keep_costly(network, situation, orders, StructureKind::Airfield, spot, cells(REAR_CELLS + 4))
    }

    // Why: 《数值调优标准》第 4 节：游骑要占武装单位花费的六成以上，守家的兵只在不破这条线时才训练。
    fn train(&self, kernel: &Kernel, situation: &Situation, orders: &mut Orders) {
        let rules = &situation.memory.rules;
        let raiders = count_kind(situation, UnitKind::Raider);
        let squad = self.params.count("squad");
        let wanted = squad * self.params.count("squads") + squad.max(self.params.count("strike"));
        self.scout.recruit(situation, orders);
        if count_mine(situation, StructureKind::Airfield) > 0
            && count_kind(situation, UnitKind::Gunship) < self.params.count("gunships")
        {
            train_one(situation, orders, UnitKind::Gunship);
        }
        if raiders < wanted {
            train_one(situation, orders, UnitKind::Raider);
        }
        let ledger = &kernel.ledger;
        let (quick, armed) = spending(ledger);
        let share_ok = quick * 100 >= (armed + rules.units[UnitKind::Heavy].cost) * RAIDER_SHARE_PCT;
        let guards = count_kind(situation, UnitKind::Infantry) + count_kind(situation, UnitKind::Heavy);
        if share_ok && guards < self.params.count("guards") {
            // 守家的兵照对手的编成挑：步兵来得多就练重甲顶住。
            train_mix(situation, orders, &kernel.intel.answer(rules, &[(UnitKind::Infantry, 100)], false));
        }
    }

    fn assign(&mut self, situation: &Situation) {
        self.guard.forget_dead(situation);
        let alive: BTreeSet<u32> = situation.my_units().map(|unit| unit.id).collect();
        self.pool.retain(|id| alive.contains(id));
        for band in &mut self.bands {
            band.members.retain(|id| alive.contains(id));
        }
        let mut busy = taken(&[&self.guard], &[self.scout.unit]);
        busy.extend(self.pool.iter().copied());
        busy.extend(self.bands.iter().flat_map(|band| band.members.iter().copied()));
        for unit in Kernel::recruits(situation, &busy) {
            if matches!(unit.kind, UnitKind::Raider | UnitKind::Gunship) {
                self.pool.insert(unit.id);
            } else if armed(situation, unit) {
                self.guard.members.insert(unit.id);
            }
        }
    }
}

impl Strategy for Raid {
    fn start(&mut self, _kernel: &mut Kernel, memory: &MapMemory) {
        self.guard = home_guard(memory);
        self.scout = Scout::new(memory);
    }

    fn plan(&mut self, kernel: &mut Kernel, situation: &mut Situation, orders: &mut Orders) {
        self.assign(situation);
        let mut busy = taken(&[&self.guard], &[self.scout.unit]);
        busy.extend(self.bands.iter().flat_map(|band| band.members.iter().copied()));
        let candidates: Vec<&UnitView> = units_of(situation, &self.pool)
            .into_iter()
            .chain(situation.my_units().filter(|unit| unit.kind == UnitKind::Scout))
            .filter(|unit| !busy.contains(&unit.id))
            .collect();
        let scouting = self.scout.unit;
        self.scout.step(situation, orders, situation.memory.home, &candidates);
        if let Some(id) = self.scout.unit.filter(|id| Some(*id) != scouting) {
            self.pool.remove(&id);
        }
        if let Some(id) = scouting.filter(|id| self.scout.unit != Some(*id))
            && situation.my_units().any(|u| u.id == id && u.kind == UnitKind::Raider)
        {
            self.pool.insert(id);
        }
        let home = situation.memory.home;
        self.trade(kernel, situation);
        // Why: 家被拆了，在外面拆得再多也是亏的；待命的游骑一起迎上去，打不过的只在核心和炮塔旁边打。
        let idle = units_of(situation, &self.pool);
        let alarm = threat_at_home(kernel, situation).filter(|at| {
            let holds =
                || Raid::menace(kernel, *at, cells(WARY_CELLS), &Force::of(&situation.memory.rules, &idle)).is_none();
            !idle.is_empty() && (within(*at, home, cells(LAST_STAND_CELLS)) || holds())
        });
        if alarm.is_none() {
            self.form(situation);
        }
        self.lead(kernel, situation, orders);
        if let Some(core) = situation.memory.nearest_enemy_core(home).filter(|_| situation.state.time_ms >= BRIDGE_MS) {
            kernel.crossing.plan(situation, orders, home, core.center);
        }
        // Why: 部队打光以后先补出一队人，不然能量全花在修了又被拆的中继塔上；凑够两队以后先把枢纽占回来，光有兵得不了分。
        let raiders = count_kind(situation, UnitKind::Raider);
        let squad = self.params.count("squad");
        if raiders < squad {
            self.train(kernel, situation, orders);
        }
        let short = self.economy(kernel, situation, orders) == Step::Short;
        if raiders >= squad && !(short && raiders >= squad * 2) {
            self.train(kernel, situation, orders);
        }
        super::tactics::claim(situation, orders);
        super::tactics::occupy(situation, orders);
        kernel.lead(&self.guard, situation, orders);
        if let Some(at) = alarm {
            let members = self.pool.clone();
            let squad = Squad { members, trucks: BTreeSet::new(), task: Task::Attack { at }, home };
            kernel.lead(&squad, situation, orders);
        } else {
            // Why: 迎敌的半路上看见对面人多，警报就撤了；手上还有攻击移动的也要叫回来，不然会一个个走进去送掉。
            let post = self.guard.objective();
            let away = |unit: &&UnitView| !within(position(unit), post, cells(HOME_CELLS));
            let strays: Vec<&UnitView> = units_of(situation, &self.pool).into_iter().filter(away).collect();
            go(&strays, None, post, orders);
        }
        orders.memo(match self.bands.len() {
            _ if self.bands.iter().any(|band| band.strike) => "游骑全队去换家，直取核心".to_owned(),
            0 => "攒游骑，凑够一队就出发".to_owned(),
            count => format!("{count} 队在外面切断电网，绕开大队人马"),
        });
        for band in &self.bands {
            if let Some(structure) =
                band.target.and_then(|id| situation.state.structures.iter().find(|structure| structure.id == id))
            {
                let label = match structure.kind {
                    StructureKind::Relay => "切断中继塔",
                    StructureKind::Extractor => "拆采集站",
                    StructureKind::Hubstation => "拆枢纽站",
                    StructureKind::Silo => "拆发射井",
                    StructureKind::Core => "直取核心",
                    _ => "偷袭这里",
                };
                orders.mark(site_of(structure), label);
            }
        }
    }

    fn conduct(&self, kernel: &Kernel) -> Vec<Conduct> {
        let (quick, armed) = spending(&kernel.ledger);
        let share = quick * 100 >= armed * RAIDER_SHARE_PCT;
        vec![Conduct { rule: RULE_SHARE, kept: share }, Conduct { rule: RULE_CAPTURE, kept: true }]
    }
}
