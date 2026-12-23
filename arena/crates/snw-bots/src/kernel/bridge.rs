use snw_protocol::{DeckView, Mobility, OrderView, Point, StructureKind, UnitKind, UnitView};

use crate::geometry::{cells, d2, distance, toward, within};
use crate::kernel::plan::train_one;
use crate::kernel::travel::Field;
use crate::orders::Orders;
use crate::situation::{Situation, idle, position, site_of};

const SURVEY_MS: u32 = 20_000;
const DETOUR_PCT: u32 = 130;
const SEARCH_CELLS: i32 = 8;
const STANDOFF_CELLS: i32 = 3;
const CLEAR_CELLS: i32 = 26;
const CREW_CELLS: i32 = 90;
const CREW: usize = 4;
const LOW_RATIONS: u32 = 15;

// Why: 规则 2.4：车辆只能从桥和浅滩过河。绕路比涉水远出三成以上，就派工兵在近路上架一座桥；近路上原来有桥、被炸掉了的，在原处重架。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Crossing {
    surveyed: Option<u32>,
    site: Option<Point>,
    seen: Vec<Point>,
}

fn decks(situation: &Situation) -> Vec<DeckView> {
    situation.state.structures.iter().filter(|s| s.built).filter_map(|s| s.deck).collect()
}

fn survey(situation: &Situation, from: Point, to: Point) -> Option<Point> {
    let memory = situation.memory;
    let direct = Field::toward(memory, to, &[from]);
    let mut decks = decks(situation);
    let detour = |decks: &[DeckView]| Field::on_dry_land(memory, decks, to, &[from]).cost(from).unwrap_or(u32::MAX);
    let around = detour(&decks);
    if u64::from(around) * 100 < u64::from(direct.cost(from)?) * u64::from(DETOUR_PCT) {
        return None;
    }
    let ford = direct.route(from).into_iter().find(|at| memory.wet_block(*at))?;
    let site = situation.find_space(StructureKind::Bridge, ford, SEARCH_CELLS, |_| true)?;
    decks.push(memory.deck(site)?);
    (u64::from(detour(&decks)) * u64::from(DETOUR_PCT) < u64::from(around) * 100).then_some(site)
}

impl Crossing {
    // 见过的桥里，在两头之间的近路上、现在没了的那一座。
    fn fallen(&self, situation: &Situation, from: Point, to: Point) -> Option<Point> {
        let by_way = |at: Point| distance(from, at) + distance(at, to);
        let vacant = |at: &Point| situation.find_space(StructureKind::Bridge, *at, 0, |_| true).is_some();
        let gone = self.seen.iter().copied().filter(vacant);
        gone.filter(|at| by_way(*at) * 100 <= distance(from, to) * DETOUR_PCT as i32)
            .min_by_key(|at| (by_way(*at), at.y, at.x))
    }

    pub fn plan(&mut self, situation: &mut Situation, orders: &mut Orders, from: Point, to: Point) {
        let memory = situation.memory;
        let Some(e) = memory.rules.engineering else { return };
        if !memory.rules.structures[StructureKind::Bridge].buildable {
            return;
        }
        let now = situation.state.time_ms;
        for bridge in situation.state.structures.iter().filter(|s| s.kind == StructureKind::Bridge && s.built) {
            if !self.seen.contains(&site_of(bridge)) {
                self.seen.push(site_of(bridge));
            }
        }
        let started = situation.my_structures().find(|s| s.kind == StructureKind::Bridge).map(site_of);
        if started.is_none() && self.surveyed.is_none_or(|last| now >= last + SURVEY_MS) {
            self.surveyed = Some(now);
            self.site = self.fallen(situation, from, to).or_else(|| survey(situation, from, to));
        }
        let quiet = |at: &Point| {
            !situation.danger_near(*at, cells(CLEAR_CELLS))
                && !situation.enemy_units().any(|u| within(position(u), *at, cells(CLEAR_CELLS)))
        };
        let site = started.or(self.site).filter(quiet);
        let near = site.unwrap_or(from);
        let Some(worker) = situation.my_units_of(UnitKind::Sapper).min_by_key(|u| (d2(position(u), near), u.id)) else {
            if site.is_some() && situation.count_units(UnitKind::Sapper) == 0 {
                train_one(situation, orders, UnitKind::Sapper);
            }
            return;
        };
        // 没活干、河边有敌人或者口粮快没了，就回补给范围里待命。
        let Some(site) = site.filter(|_| !worker.starved && worker.rations.unwrap_or(0) >= LOW_RATIONS) else {
            if idle(worker) && !situation.in_supply(position(worker)) {
                orders.move_to(&[worker.id], memory.home);
            }
            return;
        };
        orders.mark(site, "架桥");
        if !within(position(worker), site, e.build_range as i32) {
            // Why: 规则第 5 节“野外施工”：工兵离桥的中心不超过 build_range 才能干活，留一格余量。
            let bank = toward(site, from, e.build_range as i32 - cells(1));
            if worker.order != Some(Some(OrderView::Move { x: bank.x, y: bank.y })) {
                orders.move_to(&[worker.id], bank);
            }
        } else if !idle(worker) {
            orders.stop(&[worker.id]);
        } else if started.is_none() && situation.may_build && situation.can_build(StructureKind::Bridge, site) {
            orders.build(situation, StructureKind::Bridge, site);
        }
    }
}

// Why: 规则 5.5：桥塌了车辆只能绕去浅滩，桥上的一起掉进河里。防守的一方派几个步兵去炸离家最近的桥，附近有敌军就不去。
pub(crate) fn demolish(situation: &Situation, orders: &mut Orders) {
    let home = situation.memory.home;
    let safe = |at: Point| {
        !situation.danger_near(at, cells(CLEAR_CELLS))
            && !situation.my_units().any(|u| {
                situation.memory.rules.units[u.kind].mobility == Some(Mobility::Vehicle)
                    && d2(position(u), home) > d2(at, home)
            })
    };
    let bridge = situation
        .state
        .structures
        .iter()
        .filter(|s| s.kind == StructureKind::Bridge && s.team == 0 && s.built && safe(site_of(s)))
        .min_by_key(|s| (d2(site_of(s), home), s.id));
    let Some(bridge) = bridge.filter(|s| within(site_of(s), home, cells(CREW_CELLS))) else { return };
    let at = site_of(bridge);
    let near = toward(at, home, situation.memory.half(StructureKind::Bridge) + cells(STANDOFF_CELLS));
    // 看不见的建筑不能当攻击目标，先走到桥头。
    let going = |u: &UnitView| {
        u.order == Some(Some(OrderView::Attack { target: bridge.id }))
            || !bridge.visible && u.order == Some(Some(OrderView::Move { x: near.x, y: near.y }))
    };
    let mut crew: Vec<&UnitView> = situation
        .my_units_of(UnitKind::Infantry)
        .filter(|u| !u.starved && u.hp * 2 >= u.max_hp && u.rations.unwrap_or(0) * 2 >= u.max_rations.unwrap_or(0))
        .filter(|u| !orders.steered(u.id))
        .filter(|u| !matches!(u.order, Some(Some(OrderView::Garrison { .. } | OrderView::Sheltered { .. }))))
        .collect();
    crew.sort_by_key(|u| (!going(u), d2(position(u), at), u.id));
    crew.truncate(CREW);
    if crew.len() < CREW {
        return;
    }
    for soldier in crew {
        if going(soldier) {
            orders.retain_order(soldier.id);
        } else if bridge.visible {
            orders.attack(&[soldier.id], bridge.id);
        } else {
            orders.move_to(&[soldier.id], near);
        }
    }
    orders.mark(at, "炸桥");
}
