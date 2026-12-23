use std::cell::RefCell;

use snw_protocol::{Point, Rules, StructureKind};

use crate::geometry::{cells, toward, within};
use crate::kernel::power::GridMap;
use crate::kernel::travel::Field;
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::situation::{Situation, site_of};

const SITE_SEARCH_CELLS: i32 = 6;
const MIN_PROGRESS_CELLS: i32 = 6;
// Why: 占地伸到视野外时，看不见的敌方单位会挡住建造；同一处被挡过就隔一段时间再试，免得反复被拒绝。
const BLOCKED_RETRY_MS: u32 = 60_000;
const BLOCKED_CLEAR_CELLS: i32 = 6;
const BYPASS_CLEAR_CELLS: i32 = 4;
// Why: 8 人局的大地图上扩张陪练一次决策要看二三十个目标；缓存装不下时远处目标的路程场每次决策都要重算，8 人局里决策用时从约 0.2 毫秒涨到约 6 毫秒。
const CACHED_FIELDS: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Arrived,
    Ordered(Point),
    Waiting,
    Short,
    Stuck,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Network {
    blocked: Vec<(Point, u32)>,
    // Why: 同一个目标要连着铺好几节，路程场按目标和地形版本号缓存；铺网的接口都只借用 Network，缓存放在 RefCell 里。
    fields: RefCell<Vec<(Point, u32, Field)>>,
}

pub fn reach(rules: &Rules) -> i32 {
    rules.network.build_range.min(rules.network.link_range) as i32
}

impl Network {
    pub fn observe(&mut self, situation: &Situation) {
        let now = situation.state.time_ms;
        self.blocked.retain(|(_, until)| *until > now);
        for site in situation.blocked_sites() {
            self.blocked.push((site, now + BLOCKED_RETRY_MS));
        }
    }

    pub fn open(&self, site: Point) -> bool {
        !self.blocked.iter().any(|(point, _)| within(*point, site, cells(BLOCKED_CLEAR_CELLS)))
    }

    fn with_field<R>(&self, memory: &MapMemory, target: Point, anchors: &[Point], read: impl FnOnce(&Field) -> R) -> R {
        let mut fields = self.fields.borrow_mut();
        let version = memory.blocks_version;
        let cached = fields
            .iter()
            .position(|(point, seen, field)| *point == target && *seen == version && field.nearest(anchors).is_some());
        let index = cached.unwrap_or_else(|| {
            if fields.len() >= CACHED_FIELDS {
                fields.remove(0);
            }
            fields.push((target, version, Field::toward(memory, target, anchors)));
            fields.len() - 1
        });
        read(&fields[index].2)
    }

    pub fn pending(situation: &Situation) -> Vec<Point> {
        situation.my_structures().filter(|structure| !structure.built).map(site_of).collect()
    }

    pub fn build_at(&self, situation: &mut Situation, orders: &mut Orders, kind: StructureKind, center: Point) -> Step {
        if !situation.may_build || !self.open(center) || !situation.can_build(kind, center) {
            return Step::Stuck;
        }
        if orders.build(situation, kind, center) { Step::Ordered(center) } else { Step::Short }
    }

    // Why: 炮塔在高地上射程更远，低地的敌人也看不见它；附近有高地的位置就先用高地。
    pub fn place(
        &self,
        situation: &mut Situation,
        orders: &mut Orders,
        kind: StructureKind,
        near: Point,
        accept: impl Fn(Point) -> bool,
    ) -> Step {
        if !situation.may_build {
            return Step::Stuck;
        }
        let memory = situation.memory;
        let armed = memory.rules.structures[kind].weapon().is_some();
        let usable = |site: Point| self.open(site) && accept(site);
        let high = armed
            .then(|| {
                situation
                    .find_site(kind, near, SITE_SEARCH_CELLS, |site| memory.footprint_high(kind, site) && usable(site))
            })
            .flatten();
        let site = high.or_else(|| situation.find_site(kind, near, SITE_SEARCH_CELLS, usable));
        match site {
            Some(site) if orders.build(situation, kind, site) => Step::Ordered(site),
            Some(_) => Step::Short,
            None => Step::Stuck,
        }
    }

    // Why: 中继塔离依托越近，线路越密、越不怕磁暴，造价也越高；spacing 由战略给出。链条沿走得通的路线推进，绕开岩壁、经坡道上台地，每一节都要比依托离目标的路程更近，并且和依托之间不隔岩壁。
    pub fn extend(
        &self,
        situation: &mut Situation,
        orders: &mut Orders,
        target: Point,
        spacing: i32,
        pending: &[Point],
    ) -> Step {
        let memory = situation.memory;
        // Why: 磁暴里连线上限缩短，还按平时的间距放，新塔接不上电，下一次决策又会在旁边再放一座。
        let storm = situation.state.storm.active;
        let limit = if storm { memory.rules.storm.link_range as i32 } else { i32::MAX };
        let reach = reach(&memory.rules).min(limit);
        let anchors = situation.anchors().to_vec();
        if anchors.iter().any(|anchor| within(*anchor, target, reach) && memory.link_clear(*anchor, target)) {
            return Step::Arrived;
        }
        self.with_field(memory, target, &anchors, |field| {
            let Some((anchor, left)) = field.nearest(&anchors) else {
                return Step::Stuck;
            };
            let progress = cells(MIN_PROGRESS_CELLS) as u32;
            let ahead = |site: Point| field.cost(site).is_some_and(|cost| cost + progress <= left);
            // Why: 刚接上电的中继塔要重启几秒才能当依托，等它启动，别在旁边再盖一座。
            let linked = |site: Point| anchors.iter().any(|a| within(*a, site, reach) && memory.link_clear(*a, site));
            let booting = situation
                .my_structures()
                .filter(|s| s.built && s.kind == StructureKind::Relay)
                .any(|relay| ahead(site_of(relay)) && linked(site_of(relay)));
            if booting || pending.iter().any(|site| ahead(*site)) {
                return Step::Waiting;
            }
            let needed = left.saturating_sub(progress);
            let step = spacing.clamp(cells(MIN_PROGRESS_CELLS + 1), reach - cells(1));
            for length in [step, step * 2 / 3, step / 2] {
                let Some(ideal) = field.descend(anchor, length) else {
                    return Step::Stuck;
                };
                let placed = self.place(situation, orders, StructureKind::Relay, ideal, |site| {
                    within(anchor, site, reach)
                        && field.cost(site).is_some_and(|cost| cost <= needed)
                        && memory.link_clear(anchor, site)
                });
                if placed != Step::Stuck {
                    return placed;
                }
            }
            Step::Stuck
        })
    }

    // Why: 割点一倒下游整片熄灭；在割点的上游和下游邻居之间另放一座中继塔，两条路同时被切断才会断电。
    pub fn reinforce(&self, situation: &mut Situation, orders: &mut Orders, grid: &GridMap, min_value: u32) -> Step {
        let Some(weak) = grid.weakest().filter(|index| grid.stranded[*index] >= min_value) else {
            return Step::Arrived;
        };
        let Some(up) = grid.upstream(weak) else {
            return Step::Stuck;
        };
        let memory = situation.memory;
        let link = memory.rules.network.link_range as i32 - cells(1);
        let (cut, from) = (grid.nodes[weak].at, grid.nodes[up].at);
        let downstream: Vec<Point> = grid
            .neighbors(weak)
            .iter()
            .filter(|other| grid.hops[**other] > grid.hops[weak])
            .map(|other| grid.nodes[*other].at)
            .collect();
        let Some(to) = downstream.first().copied() else {
            return Step::Stuck;
        };
        let middle = Point::new((from.x + to.x) / 2, (from.y + to.y) / 2);
        let near = toward(middle, cut, -cells(BYPASS_CLEAR_CELLS));
        self.place(situation, orders, StructureKind::Relay, near, |site| {
            within(from, site, link)
                && within(to, site, link)
                && !within(cut, site, cells(BYPASS_CLEAR_CELLS))
                && memory.link_clear(from, site)
                && memory.link_clear(to, site)
        })
    }
}
