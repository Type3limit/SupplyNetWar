use std::collections::BTreeSet;

use snw_protocol::{OrderView, Point, Rules, StateMsg, Status, UnitView, Weapon};

use crate::geometry::{Rect, away, cells, centroid, distance, gap_to_rect, toward, within};
use crate::orders::Orders;
use crate::situation::{Situation, position};

const HUNGRY_PCT: u32 = 25;
const REFILLED_PCT: u32 = 75;
const SETTLED_CELLS: i32 = 6;
const TRUCK_BEHIND_CELLS: i32 = 4;
const TRUCK_SLACK_CELLS: i32 = 3;
const ENGAGE_EXTRA_CELLS: i32 = 6;
const KITE_MARGIN_CELLS: i32 = 2;
const RETREAT_CELLS: i32 = 8;
const THREAT_MARGIN_CELLS: i32 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Foe {
    pub id: u32,
    pub at: Point,
    pub radius: i32,
    pub half: i32,
    pub hp: u32,
    pub armor: u32,
    pub weapon: Option<Weapon>,
    pub speed: i32,
    pub structure: bool,
}

impl Foe {
    pub fn gap(&self, at: Point, radius: i32) -> i32 {
        if self.structure {
            gap_to_rect(at, radius, Rect::around(self.at, self.half))
        } else {
            (distance(at, self.at) - radius - self.radius).max(0)
        }
    }

    fn near(&self, at: Point, radius: i32, reach: i32) -> bool {
        within(at, self.at, reach + radius + self.radius + self.half * 3 / 2)
    }

    pub fn range(&self) -> i32 {
        self.weapon.map_or(0, |weapon| weapon.range as i32)
    }

    pub fn threat_to(&self, at: Point, radius: i32) -> bool {
        self.weapon.is_some() && self.near(at, radius, self.range() + cells(THREAT_MARGIN_CELLS) + self.speed / 2)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Battle {
    pub foes: Vec<Foe>,
    pub decision_ms: u32,
}

impl Battle {
    pub fn observe(state: &StateMsg, rules: &Rules, team: u32) -> Battle {
        let mut foes = Vec::new();
        for unit in state.units.iter().filter(|unit| unit.team != team) {
            let spec = &rules.units[unit.kind];
            let speed = if unit.starved { spec.speed * rules.supply.starved_speed_pct / 100 } else { spec.speed };
            foes.push(Foe {
                id: unit.id,
                at: position(unit),
                radius: spec.radius as i32,
                half: 0,
                hp: unit.hp,
                armor: spec.armor,
                weapon: spec.weapon().filter(|_| !unit.starved),
                speed: speed as i32,
                structure: false,
            });
        }
        for structure in state
            .structures
            .iter()
            .filter(|structure| structure.team != 0 && structure.team != team && structure.visible)
        {
            let spec = &rules.structures[structure.kind];
            let working =
                structure.built && matches!(structure.status, Status::Online | Status::Overdrive | Status::Island);
            foes.push(Foe {
                id: structure.id,
                at: Point::new(structure.x, structure.y),
                radius: 0,
                half: spec.half_extent(),
                hp: structure.hp,
                armor: 0,
                weapon: spec.weapon().filter(|_| working),
                speed: 0,
                structure: true,
            });
        }
        Battle { foes, decision_ms: rules.game.tick_ms * rules.game.decision_ticks }
    }

    pub fn near(&self, at: Point, reach: i32) -> Vec<&Foe> {
        self.foes.iter().filter(|foe| foe.near(at, 0, reach)).collect()
    }

    pub fn armed_near(&self, at: Point, reach: i32) -> impl Iterator<Item = &Foe> + '_ {
        self.foes.iter().filter(move |foe| foe.weapon.is_some() && foe.near(at, 0, reach))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Task {
    Guard { at: Point, radius: i32 },
    Attack { at: Point },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Squad {
    pub members: BTreeSet<u32>,
    pub trucks: BTreeSet<u32>,
    pub task: Task,
    pub home: Point,
}

pub fn damage(rules: &Rules, weapon: Weapon, foe: &Foe) -> u32 {
    let attack = if foe.structure { weapon.attack * weapon.structure_damage_pct / 100 } else { weapon.attack };
    let armor = if foe.structure { 0 } else { foe.armor };
    attack.saturating_sub(armor).max(rules.combat.min_damage)
}

fn ordered(unit: &UnitView, wanted: OrderView) -> bool {
    unit.order == Some(Some(wanted))
}

fn moving_to(unit: &UnitView, point: Point, slack: i32) -> bool {
    match unit.order {
        Some(Some(OrderView::Move { x, y } | OrderView::AttackMove { x, y })) => within(Point::new(x, y), point, slack),
        _ => false,
    }
}

pub fn send(orders: &mut Orders, unit: &UnitView, to: Point) {
    if !moving_to(unit, to, cells(1)) {
        orders.move_to(&[unit.id], to);
    }
}

pub fn charge(orders: &mut Orders, units: &[&UnitView], to: Point) {
    let stray: Vec<u32> = units
        .iter()
        .filter(|unit| !matches!(unit.order, Some(Some(OrderView::AttackMove { x, y })) if within(Point::new(x, y), to, cells(2))))
        .map(|unit| unit.id)
        .collect();
    orders.attack_move(&stray, to);
}

impl Squad {
    pub fn new(task: Task, home: Point) -> Squad {
        Squad { members: BTreeSet::new(), trucks: BTreeSet::new(), task, home }
    }

    pub fn forget_dead(&mut self, situation: &Situation) {
        let alive: BTreeSet<u32> = situation.my_units().map(|unit| unit.id).collect();
        self.members.retain(|id| alive.contains(id));
        self.trucks.retain(|id| alive.contains(id));
    }

    pub fn units<'s>(&self, situation: &'s Situation) -> Vec<&'s UnitView> {
        situation.my_units().filter(|unit| self.members.contains(&unit.id)).collect()
    }

    pub fn truck_units<'s>(&self, situation: &'s Situation) -> Vec<&'s UnitView> {
        situation.my_units().filter(|unit| self.trucks.contains(&unit.id)).collect()
    }

    pub fn pop(&self, situation: &Situation) -> u32 {
        let rules = &situation.memory.rules;
        self.units(situation).iter().map(|unit| rules.units[unit.kind].pop).sum()
    }

    pub fn center(&self, situation: &Situation) -> Option<Point> {
        centroid(self.units(situation).iter().map(|unit| position(unit)))
    }

    pub fn cargo(&self, situation: &Situation) -> u32 {
        self.truck_units(situation).iter().map(|truck| truck.cargo.unwrap_or(0)).sum()
    }

    pub fn objective(&self) -> Point {
        match self.task {
            Task::Guard { at, .. } | Task::Attack { at } => at,
        }
    }

    fn fed(&self, situation: &Situation, unit: &UnitView, trucks: &[&UnitView]) -> bool {
        let rules = &situation.memory.rules;
        let (Some(rations), Some(max)) = (unit.rations, unit.max_rations) else {
            return true;
        };
        if unit.starved {
            return false;
        }
        // 刚进补给圈就折返会在边界反复换向，撤回的部队补足口粮再出发。
        if matches!(self.task, Task::Attack { .. })
            && moving_to(unit, self.home, cells(1))
            && rations * 100 < max * REFILLED_PCT
        {
            return false;
        }
        rations * 100 > max * HUNGRY_PCT
            || situation.in_supply(position(unit))
            || trucks.iter().any(|truck| {
                truck.cargo.unwrap_or(0) > 0 && within(position(truck), position(unit), rules.supply.truck_range as i32)
            })
    }

    pub fn lead(&self, battle: &Battle, tactics: &dyn Tactics, situation: &Situation, orders: &mut Orders) {
        let units = self.units(situation);
        let trucks = self.truck_units(situation);
        let Some(center) = centroid(units.iter().map(|unit| position(unit))) else {
            for truck in &trucks {
                send(orders, truck, self.home);
            }
            return;
        };
        let (fed, hungry): (Vec<&UnitView>, Vec<&UnitView>) =
            units.iter().copied().partition(|unit| self.fed(situation, unit, &trucks));
        for unit in hungry {
            send(orders, unit, self.home);
        }
        let reach = units
            .iter()
            .filter_map(|unit| situation.memory.rules.units[unit.kind].weapon())
            .map(|weapon| weapon.range as i32)
            .max()
            .unwrap_or(0)
            + situation.memory.rules.combat.acquire_extra as i32
            + cells(ENGAGE_EXTRA_CELLS);
        let foes = match self.task {
            Task::Guard { at, radius } => battle.near(at, radius),
            Task::Attack { .. } => battle.near(center, reach),
        };
        if foes.is_empty() {
            self.advance(&fed, orders);
        } else {
            tactics.fight(&situation.memory.rules, battle, self, &fed, &foes, orders);
        }
        self.escort(&trucks, center, orders);
    }

    fn advance(&self, units: &[&UnitView], orders: &mut Orders) {
        match self.task {
            Task::Guard { at, .. } => {
                for unit in units {
                    if !within(position(unit), at, cells(SETTLED_CELLS)) && !moving_to(unit, at, cells(SETTLED_CELLS)) {
                        orders.move_to(&[unit.id], at);
                    }
                }
            }
            Task::Attack { at } => charge(orders, units, at),
        }
    }

    fn escort(&self, trucks: &[&UnitView], center: Point, orders: &mut Orders) {
        let spot = toward(center, self.home, cells(TRUCK_BEHIND_CELLS));
        for truck in trucks {
            if let (Some(stock), Some(capacity)) = (truck.cargo, truck.max_cargo)
                && (stock == 0 || moving_to(truck, self.home, cells(1)) && stock * 100 < capacity * REFILLED_PCT)
            {
                send(orders, truck, self.home);
                continue;
            }
            if !within(position(truck), spot, cells(TRUCK_SLACK_CELLS))
                && !moving_to(truck, spot, cells(TRUCK_SLACK_CELLS))
            {
                orders.move_to(&[truck.id], spot);
            }
        }
    }
}

pub trait Tactics: Send {
    fn fight(
        &self,
        rules: &Rules,
        battle: &Battle,
        squad: &Squad,
        units: &[&UnitView],
        foes: &[&Foe],
        orders: &mut Orders,
    );
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Plain;

impl Tactics for Plain {
    fn fight(
        &self,
        _rules: &Rules,
        _battle: &Battle,
        _squad: &Squad,
        units: &[&UnitView],
        foes: &[&Foe],
        orders: &mut Orders,
    ) {
        let Some(front) = centroid(foes.iter().map(|foe| foe.at)) else {
            return;
        };
        let idle: Vec<&UnitView> = units
            .iter()
            .copied()
            .filter(|unit| !matches!(unit.order, Some(Some(OrderView::AttackMove { .. } | OrderView::Attack { .. }))))
            .collect();
        charge(orders, &idle, front);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Skilled {
    pub retreat_pct: u32,
}

impl Skilled {
    fn threat<'f>(rules: &Rules, unit: &UnitView, foes: &[&'f Foe]) -> Option<&'f Foe> {
        let radius = rules.units[unit.kind].radius as i32;
        let at = position(unit);
        foes.iter().copied().filter(|foe| foe.threat_to(at, radius)).min_by_key(|foe| (foe.gap(at, radius), foe.id))
    }

    // Why: 冷却期间退出对手射程、冷却好了再上前，只有射程更远或速度更快时才划算（《陪练脚本规格》第 3 节）。
    // Why: 残血的单位不论射程和速度都这样做：没有回血，退出射程能让对手的火力落空，冷却好了再回来开火。
    fn kite_from(rules: &Rules, battle: &Battle, unit: &UnitView, threat: &Foe, wounded: bool) -> Option<Point> {
        let spec = &rules.units[unit.kind];
        let weapon = spec.weapon()?;
        let cooling = unit.attack_cd.unwrap_or(0) > battle.decision_ms;
        let faster = spec.speed as i32 > threat.speed;
        let outranges = weapon.range as i32 > threat.range();
        let radius = spec.radius as i32;
        let close = threat.gap(position(unit), radius) <= threat.range() + cells(KITE_MARGIN_CELLS);
        (cooling && close && (outranges || faster || wounded)).then(|| {
            let step = spec.speed as i32 * battle.decision_ms as i32 * 2 / 1000;
            away(position(unit), threat.at, step.max(cells(1)))
        })
    }
}

impl Tactics for Skilled {
    fn fight(
        &self,
        rules: &Rules,
        battle: &Battle,
        squad: &Squad,
        units: &[&UnitView],
        foes: &[&Foe],
        orders: &mut Orders,
    ) {
        let front = centroid(foes.iter().map(|foe| foe.at)).unwrap_or(squad.objective());
        let mut pledged = vec![0u32; foes.len()];
        let mut free = Vec::new();
        for unit in units {
            let spec = &rules.units[unit.kind];
            let Some(weapon) = spec.weapon() else {
                continue;
            };
            let (at, radius) = (position(unit), spec.radius as i32);
            if let Some(threat) = Skilled::threat(rules, unit, foes) {
                let wounded = unit.hp * 100 <= unit.max_hp * self.retreat_pct;
                if let Some(back) = Skilled::kite_from(rules, battle, unit, threat, wounded) {
                    orders.move_to(&[unit.id], back);
                    continue;
                }
            }
            if weapon.min_range > 0
                && let Some(close) = foes.iter().find(|foe| foe.gap(at, radius) <= weapon.min_range as i32 + cells(1))
            {
                send(orders, unit, away(at, close.at, cells(RETREAT_CELLS)));
                continue;
            }
            let kept = match unit.order {
                Some(Some(OrderView::Attack { target })) => foes
                    .iter()
                    .position(|foe| foe.id == target)
                    .filter(|index| in_reach(weapon, foes[*index], at, radius) && pledged[*index] < foes[*index].hp),
                _ => None,
            };
            match kept {
                Some(index) => pledged[index] += damage(rules, weapon, foes[index]),
                None => free.push((*unit, weapon, at, radius)),
            }
        }
        for (unit, weapon, at, radius) in free {
            let best = foes.iter().enumerate().filter(|(_, foe)| in_reach(weapon, foe, at, radius)).max_by_key(
                |(index, foe)| {
                    let left = foe.hp.saturating_sub(pledged[*index]);
                    let shots = left.div_ceil(damage(rules, weapon, foe)).max(1);
                    (!foe.structure, left > 0, menace(foe) / u64::from(shots), std::cmp::Reverse(foe.id))
                },
            );
            match best {
                Some((index, foe)) => {
                    pledged[index] += damage(rules, weapon, foe);
                    if !ordered(unit, OrderView::Attack { target: foe.id }) {
                        orders.attack(&[unit.id], foe.id);
                    }
                }
                None => charge(orders, &[unit], front),
            }
        }
    }
}

fn in_reach(weapon: Weapon, foe: &Foe, at: Point, radius: i32) -> bool {
    let gap = foe.gap(at, radius);
    gap <= weapon.range as i32 && gap > weapon.min_range as i32
}

// Why: 先打“每发能削掉对方最多火力”的目标：对方每秒伤害除以打死它还要的发数。
fn menace(foe: &Foe) -> u64 {
    foe.weapon.map_or(0, |weapon| u64::from(weapon.attack) * 1_000_000 / u64::from(weapon.cooldown_ms.max(1)))
}
