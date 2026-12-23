use crate::geometry::{CELL, cells, d2, distance, toward, within};
use crate::kernel::ledger::{Ledger, Spend};
use crate::kernel::{Kernel, armed};
use crate::orders::Orders;
use crate::situation::{Situation, position, site_of, working};
use snw_protocol::{OrderView, Point, Power, Status, StructureKind as K, UnitKind, Upgrade as U};

const CLAIM_CELLS_PER_RATION: i32 = 2;
const CLAIM_CLEAR_CELLS: i32 = 16;
const CAPTURE_CREW: usize = 2;
const CAPTURE_REACH_CELLS: i32 = 25;
const CAPTURE_CLEAR_CELLS: i32 = 13;

pub(super) fn upgrade(s: &Situation, o: &mut Orders, ledger: &Ledger) {
    let Some(t) = s.memory.rules.tactics else { return };
    if s.state.time_ms < 180000
        || !s.state.time_ms.is_multiple_of(30000)
        || s.state.me.brownout
        || o.energy < t.upgrade_cost + 120
        || o.len() >= s.memory.rules.limits.max_commands as usize
    {
        return;
    }
    let options = s
        .my_structures()
        .filter(|v| v.upgrade.is_none() && v.built && (v.kind.is_fieldwork() || v.power == Power::Grid && working(v)))
        .filter(|v| !ledger.would_exceed(Spend::of_structure(v.kind), t.upgrade_cost, 58, 600))
        .filter_map(|v| {
            let at = site_of(v);
            let threatened = s.danger_near(at, cells(26));
            let (rank, branch) = match v.kind {
                K::Hubstation if threatened && v.emergency_seconds.unwrap_or(0) > 0 => (0, U::Reserve),
                K::Hubstation => (2, U::Yield),
                K::Factory if v.training.flatten().is_some() => (3, if o.energy > 300 { U::Speed } else { U::Economy }),
                K::Relay if threatened || v.hp < v.max_hp => (1, U::Reinforced),
                K::Relay
                    if s.memory.hubs.iter().any(|p| {
                        within(*p, at, (s.memory.rules.network.build_range + t.relay_bonus) as i32)
                            && !within(*p, at, s.memory.rules.network.build_range as i32)
                    }) =>
                {
                    (6, U::Reach)
                }
                K::Turret => (
                    if threatened { 0 } else { 5 },
                    if s.enemy_units().any(|u| u.kind == UnitKind::Heavy && within(position(u), at, cells(24))) {
                        U::Impact
                    } else {
                        U::Rapid
                    },
                ),
                K::Fort => (
                    4,
                    if s.my_units_of(UnitKind::Infantry).filter(|u| within(at, position(u), cells(12))).count() > 3 {
                        U::Capacity
                    } else {
                        U::Cover
                    },
                ),
                K::SupplyStation => (
                    5,
                    if v.stock.unwrap_or(0) >= s.memory.rules.station_capacity(None) * 3 / 4 {
                        U::Storage
                    } else {
                        U::Radius
                    },
                ),
                _ => return None,
            };
            Some((rank, v.id, branch))
        });
    if let Some((_, id, branch)) = options.min() {
        o.upgrade(id, branch, t.upgrade_cost);
    }
}

// Why: 规则 5.9：步兵在设施跟前站满 claim_ms 就归自己，走了还是自己的；派离得最近的一个去，占下就归队。
pub(super) fn claim(s: &Situation, o: &mut Orders) {
    let Some(r) = s.memory.rules.facilities else { return };
    let ours = |player: u32| s.memory.mates.contains(&player);
    // 离对手核心近得多的那几座占了也守不住，不去来回抢。
    let ahead = |at: Point| {
        let rival = s.memory.nearest_enemy_core(at).map_or(i32::MAX, |core| distance(core.center, at));
        distance(s.memory.home, at) <= rival
    };
    let open = s.state.structures.iter().filter(|v| v.claim.is_some_and(|c| !ours(c.holder)) && ahead(site_of(v)));
    let trips = open.flat_map(|v| {
        let half = s.memory.half(v.kind);
        s.my_units_of(UnitKind::Infantry)
            .filter(|u| !u.starved && u.channel.is_none() && u.hp * 2 >= u.max_hp && !o.steered(u.id))
            .filter(|u| !matches!(u.order, Some(Some(OrderView::Garrison { .. } | OrderView::Sheltered { .. }))))
            .filter_map(move |u| {
                let post = toward(site_of(v), s.memory.home, half * 3 / 2 + cells(1));
                let fresh =
                    u.rations.unwrap_or(0) as i32 * CLAIM_CELLS_PER_RATION >= distance(position(u), post) / CELL;
                fresh.then_some((u.order != Some(Some(OrderView::Move { x: post.x, y: post.y })), v, u, post))
            })
    });
    let safe = trips.filter(|(.., post)| {
        !s.danger_near(*post, cells(CLAIM_CLEAR_CELLS))
            && !s.enemy_units().any(|e| within(position(e), *post, cells(CLAIM_CLEAR_CELLS)))
    });
    let Some((_, facility, u, post)) = safe.min_by_key(|(new, v, u, post)| (*new, d2(position(u), *post), v.id, u.id))
    else {
        return;
    };
    let here = position(u);
    o.mark(site_of(facility), if facility.kind == K::PowerPlant { "占领电厂" } else { "占领雷达站" });
    if within(here, post, r.range as i32 / 2) || u.order == Some(Some(OrderView::Move { x: post.x, y: post.y })) {
        o.retain_order(u.id);
    } else {
        o.move_to(&[u.id], post);
    }
}

// Why: 规则 9：熄灭的敌方建筑，步兵在跟前引导几秒就归自己，不用拆。派离得最近的两个去，旁边的敌军比自己人多就不去；小队不再打这座建筑。
pub(super) fn capture(kernel: &mut Kernel, s: &Situation, o: &mut Orders) {
    if !s.memory.rules.features.capture {
        return;
    }
    let dark = s.enemy_structures().filter(|v| {
        let grid = !v.kind.is_fieldwork() && !v.kind.is_landmark() && !matches!(v.kind, K::Core | K::Wall);
        grid && v.visible && v.built && v.status == Status::Dark
    });
    for v in dark {
        let at = site_of(v);
        let near = |p: Point| within(p, at, cells(CAPTURE_CLEAR_CELLS));
        let friends = s.my_units().filter(|u| armed(s, u) && near(position(u))).count();
        let foes = s.enemy_units().filter(|u| armed(s, u) && !u.starved && near(position(u))).count();
        if foes > friends || s.danger_near(at, cells(CAPTURE_CLEAR_CELLS)) {
            continue;
        }
        let mut crew: Vec<_> = s
            .my_units_of(UnitKind::Infantry)
            .filter(|u| !u.starved && !o.steered(u.id) && within(position(u), at, cells(CAPTURE_REACH_CELLS)))
            .filter(|u| !matches!(u.order, Some(Some(OrderView::Garrison { .. } | OrderView::Sheltered { .. }))))
            .collect();
        crew.sort_unstable_by_key(|u| (d2(position(u), at), u.id));
        crew.truncate(CAPTURE_CREW);
        if crew.is_empty() {
            continue;
        }
        for u in crew {
            if u.order == Some(Some(OrderView::Capture { target: v.id })) {
                o.retain_order(u.id);
            } else {
                o.capture(&[u.id], v.id);
            }
        }
        kernel.battle.foes.retain(|foe| foe.id != v.id);
        o.mark(at, "夺取");
    }
}

// 步兵进工事和枢纽旁的民居（规则第 5 节“民居驻守”），最多 most 个。
pub(super) fn garrison(s: &Situation, o: &mut Orders, held: &[Point], most: usize) {
    let rules = &s.memory.rules.map;
    if rules.garrison_capacity == 0 {
        return;
    }
    let mut inside = 0;
    for u in s.my_units() {
        if matches!(u.order, Some(Some(OrderView::Garrison { .. } | OrderView::Sheltered { .. }))) {
            if u.starved || u.rations == Some(0) {
                o.move_to(&[u.id], s.memory.home);
            } else {
                o.retain_order(u.id);
                inside += 1;
            }
        }
    }
    let forts = s.my_structures().filter(|v| v.kind == K::Fort && v.built);
    let houses = s.state.structures.iter().filter(|v| {
        v.kind == K::House
            && v.visible
            && (v.team == 0 || v.team == s.memory.team)
            && held.iter().any(|h| within(site_of(v), *h, s.memory.rules.supply.range as i32))
    });
    for v in forts.chain(houses).filter(|v| v.hp * 100 > v.max_hp * rules.evacuate_hp_pct) {
        let taken = s.state.units.iter().filter(|u| {
            matches!(
                u.order,
                Some(Some(OrderView::Garrison { target } | OrderView::Sheltered { target })) if target == v.id
            )
        });
        let capacity =
            if v.kind == K::Fort { s.memory.rules.fort_capacity(v.upgrade) } else { rules.garrison_capacity.min(2) };
        if inside >= most || taken.count() >= capacity as usize {
            continue;
        }
        let soldier = s
            .my_units_of(UnitKind::Infantry)
            .filter(|u| {
                !o.steered(u.id)
                    && !u.starved
                    && u.rations.unwrap_or(0) > 15
                    && within(position(u), site_of(v), cells(2 * u.rations.unwrap_or(0) as i32))
            })
            .min_by_key(|u| (d2(position(u), site_of(v)), u.id));
        if let Some(soldier) = soldier {
            o.garrison(&[soldier.id], v.id);
            o.mark(site_of(v), if v.kind == K::Fort { "驻守工事" } else { "驻守民居" });
            inside += 1;
        }
    }
}

pub(super) fn occupy(s: &Situation, o: &mut Orders) {
    let Some(t) = s.memory.rules.tactics else { return };
    if s.danger_near(s.memory.home, cells(22)) {
        return;
    }
    let candidates = s
        .memory
        .hubs
        .iter()
        .filter(|p| !s.state.structures.iter().any(|v| v.kind == K::Hubstation && site_of(v) == **p))
        .filter(|p| !s.danger_near(**p, cells(10)))
        .flat_map(|p| {
            s.my_units_of(UnitKind::Infantry).filter_map(move |u| {
                let distance = d2(position(u), *p);
                let available = matches!(u.order, Some(None | Some(OrderView::Hold)))
                    || u.order == Some(Some(OrderView::AttackMove { x: p.x, y: p.y }));
                (available
                    && u.rations.unwrap_or(0) > 12
                    && !u.starved
                    && u.channel.is_none()
                    && distance <= i64::from(cells(28)).pow(2))
                .then_some((distance, u, *p))
            })
        });
    if let Some((_, u, p)) = candidates.filter(|(_, u, _)| !o.steered(u.id)).min_by_key(|(d, u, _)| (*d, u.id)) {
        if within(position(u), p, t.occupy_radius as i32) {
            if matches!(u.order, Some(Some(OrderView::Hold))) {
                o.retain_order(u.id);
            } else {
                o.hold(&[u.id]);
            }
        } else if u.order == Some(Some(OrderView::AttackMove { x: p.x, y: p.y })) {
            o.retain_order(u.id);
        } else {
            o.attack_move(&[u.id], p);
        }
    }
}
