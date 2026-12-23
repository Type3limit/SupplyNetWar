use snw_protocol::{OrderView, Point, UnitKind, UnitView};

use crate::geometry::{DIRECTIONS, away, cells, centroid, circumference, d2, heading, on_circle, toward, turn, within};
use crate::kernel::armed;
use crate::kernel::plan::train_one;
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::situation::{Situation, idle, position, site_of};

const LOOKOUT_MARGIN_CELLS: i32 = 6;
const SWEEP_STEP: usize = 4;
const LOOKOUT_SPACING_CELLS: i32 = 20;
const FRIEND_CLEAR_CELLS: i32 = 40;
const WATCH_CELLS: i32 = 27;
const WATCH_SLACK_CELLS: i32 = 4;
const SHY_CELLS: i32 = 16;
const SHY_STEP_CELLS: i32 = 12;

// Why: 生成器把所有核心放在同一个以地图中心为圆心的环上，各队在环上均分后再各自错开（《引擎实现说明》第 5 节第 3 步），所以先沿各队应在的那段弧走一遍，再沿环扫一圈。
pub fn plan_lookouts(memory: &MapMemory) -> Vec<Point> {
    let center = memory.map_center();
    let radius = memory.spawn_radius();
    let team_center = centroid(memory.friends.iter().copied()).unwrap_or(memory.home);
    let own = heading(center, team_center);
    let teams = memory.teams.max(2) as usize;
    let arc = arc_steps(memory, teams);
    let mut expected: Vec<usize> = (1..teams).map(|k| turn(own, (k * DIRECTIONS / teams) as i32)).collect();
    expected.sort_by_key(|direction| {
        let point = on_circle(center, radius, *direction);
        (d2(point, memory.home), point.y, point.x)
    });
    let mut points: Vec<Point> = Vec::new();
    for direction in expected {
        let last = points.last().copied().unwrap_or(memory.home);
        let mut ends = [turn(direction, -arc), turn(direction, arc)].map(|end| on_circle(center, radius, end));
        ends.sort_by_key(|point| (d2(*point, last), point.y, point.x));
        add_lookouts(&mut points, ends);
    }
    let mut sweep: Vec<Point> =
        (0..DIRECTIONS).step_by(SWEEP_STEP).map(|direction| on_circle(center, radius, direction)).collect();
    while !sweep.is_empty() {
        let last = points.last().copied().unwrap_or(memory.home);
        let index = sweep
            .iter()
            .enumerate()
            .min_by_key(|(_, point)| (d2(**point, last), point.y, point.x))
            .map_or(0, |(index, _)| index);
        add_lookouts(&mut points, [sweep.remove(index)]);
    }
    points
        .into_iter()
        .map(|point| memory.clamp(point, cells(LOOKOUT_MARGIN_CELLS)))
        .filter(|point| !memory.near_friends(*point, cells(FRIEND_CLEAR_CELLS)))
        .collect()
}

fn add_lookouts(points: &mut Vec<Point>, candidates: impl IntoIterator<Item = Point>) {
    for point in candidates {
        if !points.iter().any(|seen| within(*seen, point, cells(LOOKOUT_SPACING_CELLS))) {
            points.push(point);
        }
    }
}

// Why: 每队最多错开周长的 1/(16 × 队数)，两队之间最多差两倍；从弧的一头走到另一头时步兵的视野要盖住整段，所以两头各往里收一个视野半径。
fn arc_steps(memory: &MapMemory, teams: usize) -> i32 {
    let ring = i64::from(circumference(memory.spawn_radius()).max(1));
    let spread = ring / (8 * teams as i64);
    let vision = i64::from(memory.rules.units[UnitKind::Infantry].vision);
    let end = (spread - vision).max(0);
    ((end * DIRECTIONS as i64 + ring / 2) / ring) as i32
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Scout {
    lookouts: Vec<Point>,
    pub unit: Option<u32>,
    lost: usize,
}

impl Scout {
    pub fn new(memory: &MapMemory) -> Scout {
        Scout { lookouts: plan_lookouts(memory), unit: None, lost: 0 }
    }

    pub fn remaining(&self, memory: &MapMemory) -> Vec<Point> {
        self.lookouts.iter().copied().filter(|point| !memory.explored(*point)).collect()
    }

    // 手上没有侦察车就练一辆。
    pub fn recruit(&self, situation: &Situation, orders: &mut Orders) {
        let known = situation.memory.rules.units[UnitKind::Scout].hp > 0;
        if known && self.unit.is_none() && situation.count_units(UnitKind::Scout) == 0 {
            train_one(situation, orders, UnitKind::Scout);
        }
    }

    pub fn done(&self, memory: &MapMemory) -> bool {
        memory.nearest_enemy_core(memory.home).is_some() || self.remaining(memory).is_empty()
    }

    // Why: 断粮回家的侦察兵要先在补给范围里吃饱，否则刚出门又断粮；游骑口粮多、跑得快，优先派它。
    pub fn step(&mut self, situation: &Situation, orders: &mut Orders, home: Point, candidates: &[&UnitView]) {
        let memory = situation.memory;
        let alive = self.unit.and_then(|id| situation.my_units().find(|unit| unit.id == id));
        if self.done(memory) {
            if let Some(scout) = alive.filter(|unit| unit.kind != UnitKind::Scout) {
                orders.move_to(&[scout.id], home);
            }
            let car = |unit: &&UnitView| unit.kind == UnitKind::Scout;
            let watcher = alive.filter(car).or_else(|| situation.my_units().find(car));
            self.unit = watcher.map(|unit| unit.id);
            if let Some(scout) = watcher {
                watch(situation, orders, scout, home);
            }
            return;
        }
        let mut route = self.remaining(memory);
        // Why: 上一个侦察兵死在半路，说明那条路有人守着；下一个换个方向先去，不接着往同一处送。
        if alive.is_none() && self.unit.take().is_some() {
            self.lost += 1;
        }
        let first = self.lost % route.len().max(1);
        route.rotate_left(first);
        let max_queue = memory.rules.movement.max_queue as usize;
        match alive {
            Some(scout) if scout.starved => {
                orders.move_to(&[scout.id], home);
                self.unit = None;
            }
            Some(scout) => {
                if idle(scout) {
                    orders.route(scout.id, &route, max_queue);
                }
            }
            None => {
                let first = route.first().copied().unwrap_or(home);
                let pick = candidates.iter().filter(|unit| unit.rations == unit.max_rations).min_by_key(|unit| {
                    (unit.kind != UnitKind::Scout, unit.kind != UnitKind::Raider, d2(position(unit), first), unit.id)
                });
                if let Some(scout) = pick {
                    orders.route(scout.id, &route, max_queue);
                    self.unit = Some(scout.id);
                }
            }
        }
    }
}

// 离侦察车太近、打得着它的敌方单位。
fn threatened(situation: &Situation, scout: &UnitView) -> Option<Point> {
    let here = position(scout);
    situation
        .enemy_units()
        .filter(|unit| armed(situation, unit) && !unit.starved)
        .map(position)
        .filter(|at| within(*at, here, cells(SHY_CELLS)))
        .min_by_key(|at| (d2(*at, here), at.y, at.x))
}

// Why: 开完路的侦察车守在敌方最靠前的建筑外面：它看得比谁都远，攻城炮和导弹要靠它报点，家里也早一步知道来了什么兵。
fn watch(situation: &Situation, orders: &mut Orders, scout: &UnitView, home: Point) {
    let memory = situation.memory;
    let here = position(scout);
    if let Some(threat) = threatened(situation, scout) {
        orders.move_to(&[scout.id], memory.clamp(away(here, threat, cells(SHY_STEP_CELLS)), cells(2)));
        return;
    }
    let hungry = scout.rations.unwrap_or(0) * 4 < scout.max_rations.unwrap_or(0);
    let front = situation.enemy_structures().map(site_of).min_by_key(|at| (d2(*at, home), at.y, at.x));
    let post = match front {
        Some(front) if !hungry => toward(front, home, cells(WATCH_CELLS)),
        _ => home,
    };
    if within(here, memory.clamp(post, cells(2)), cells(WATCH_SLACK_CELLS)) {
        orders.retain_order(scout.id);
    } else if !matches!(scout.order, Some(Some(OrderView::Move { x, y })) if within(Point::new(x, y), post, cells(WATCH_SLACK_CELLS)))
    {
        orders.move_to(&[scout.id], memory.clamp(post, cells(2)));
    }
}
