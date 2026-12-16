use snw_protocol::{OrderView, Point, StructureKind, UnitKind};

use crate::catalog::{BotInfo, Role};
use crate::geometry::{cells, centroid, d2, toward, within};
use crate::kernel::network::{Step, reach};
use crate::kernel::plan::{claim_hubs, count_mine, grow_extractors, hubs_by_distance, keep_near, train_one};
use crate::kernel::squad::{Squad, Task};
use crate::kernel::{Kernel, Level, armed};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::{Situation, position, site_of};
use crate::styles::{Strategy, Styled, count_kind, guard_spot, taken, threat_at_home};
use crate::{Bot, Conduct, driver::Driver};

const ORE_REACH_CELLS: i32 = 60;
const HUB_GUARD_CELLS: i32 = 8;
const WALL_DISTANCE_CELLS: i32 = 12;
const CORE_TURRET_CELLS: i32 = 10;
const FACTORY_CELLS: i32 = 12;
const DEFEND_RADIUS_CELLS: i32 = 30;
const CLEAR_MIN_SIEGE: u32 = 1;

// Why: 龟缩陪练按《陪练脚本规格》第 4 节只守近处两个枢纽；固守拿分可以占到应得的份额加一。
const fn hold_params(hubs: i64) -> [ParamSpec; 10] {
    [
        ParamSpec {
            name: "hubs", default: hubs, min: 1, max: 3, help: "要占的枢纽数，不超过应得的份额加一"
        },
        ParamSpec { name: "hub_turrets", default: 2, min: 1, max: 4, help: "每个枢纽旁的炮塔数" },
        ParamSpec { name: "depots", default: 1, min: 0, max: 2, help: "每个枢纽旁的储能站数" },
        ParamSpec { name: "core_turrets", default: 1, min: 0, max: 3, help: "核心旁的炮塔数" },
        ParamSpec { name: "extractors", default: 5, min: 2, max: 10, help: "采集站的目标数" },
        ParamSpec { name: "factory_s", default: 300, min: 60, max: 900, help: "最早在第几秒造兵工厂" },
        ParamSpec { name: "siege", default: 2, min: 0, max: 8, help: "攻城炮的数量" },
        ParamSpec { name: "guards", default: 8, min: 0, max: 30, help: "守枢纽的步兵数" },
        ParamSpec {
            name: "clear_cells", default: 30, min: 10, max: 60, help: "清掉离自己枢纽这么多格以内的敌方建筑"
        },
        ParamSpec {
            name: "spacing_pct", default: 62, min: 40, max: 100, help: "中继塔间距占连线上限的百分比"
        },
    ]
}

const PARAMS: [ParamSpec; 10] = hold_params(3);
const TURTLE_PARAMS: [ParamSpec; 10] = hold_params(2);

const RULE_CORE: &str = "不主动进攻敌方核心";
const RULE_HUBS: &str = "占的枢纽不超过自己应得的份额加一";

pub const INFO: BotInfo = BotInfo {
    name: "b3_hold",
    title: "固守拿分",
    role: Role::Benchmark {
        code: "B3", constraint: "不主动进攻敌方核心；占的枢纽不超过自己应得的份额加一"
    },
    style: "占住近处的枢纽，利用民居、重击塔和墙体防守",
    purpose: "流派基准组：调数值时代表固守拿分，也是龟缩陪练的底子",
    behavior: "按参数占离家最近的几个枢纽，每个枢纽旁放重击塔和储能站，步兵进驻补给范围内的民居。枢纽前方按地形修筑墙体，中继塔按参数的间距加密，核心旁放速射堡。中期起兵工厂，出攻城炮配步兵，清掉离自己枢纽太近的敌方建筑，不去打对方的核心；步兵守在枢纽之间。",
    weakness: "放弃了地图的大部分，枢纽以外的矿脉和枢纽都让给对手。",
    counter: "占住其余的枢纽拿分，用攻城炮在炮塔射程外拆它的枢纽站。",
    params: &PARAMS,
};

pub const TURTLE: BotInfo = BotInfo {
    name: "t20_turtle",
    title: "龟缩",
    role: Role::Ladder { tier: 2 },
    style: "炮塔加储能站守住近处的枢纽，后期出攻城炮",
    purpose: "学会破静态防守和拼胜利点",
    behavior: "占住离家最近的 2 到 3 个枢纽，每个枢纽配炮塔和储能站，在枢纽前方按地形修筑墙体，中继塔按磁暴间距加密；中期起兵工厂，出攻城炮配步兵清掉靠近自己枢纽的敌方建筑，不去打对方的核心。弱点是放弃了地图的大部分。",
    weakness: "放弃了地图的大部分，只守近处的两个枢纽，别处的枢纽和矿脉都不争。",
    counter: "用扩张那样的打法占住其余的枢纽，胜利点涨得比它快。扩张陪练 t21_expander 就是这个打法。",
    params: &TURTLE_PARAMS,
};

pub struct Hold {
    params: Params,
    turtle: bool,
    defense: Squad,
    clear: Squad,
    most_hubs: u32,
    fair: u32,
    hit_core: bool,
}

pub fn build(params: Params, level: Level) -> Box<dyn Bot> {
    Driver::boxed(Styled::new(Kernel::new(level), Hold::new(params, false)))
}

// Why: 龟缩是固守拿分换成简化内核、参数取保守值的版本（《陪练脚本规格》第 6 节），中继塔间距按磁暴时的连线上限算。
pub fn turtle(params: Params, _level: Level) -> Box<dyn Bot> {
    Driver::boxed(Styled::new(Kernel::new(Level::Simple), Hold::new(params, true)))
}

impl Hold {
    fn new(params: Params, turtle: bool) -> Hold {
        let placeholder = Squad::new(Task::Guard { at: Point::new(0, 0), radius: 0 }, Point::new(0, 0));
        Hold {
            params,
            turtle,
            defense: placeholder.clone(),
            clear: placeholder,
            most_hubs: 0,
            fair: 0,
            hit_core: false,
        }
    }

    fn fair_hubs(memory: &MapMemory) -> u32 {
        memory.hubs.len() as u32 / memory.teams.max(1) + 1
    }

    fn hub_goal(&self, memory: &MapMemory) -> u32 {
        self.params.count("hubs").min(Hold::fair_hubs(memory))
    }

    fn spacing(&self, situation: &Situation) -> i32 {
        let rules = &situation.memory.rules;
        if self.turtle {
            return rules.storm.link_range as i32;
        }
        reach(rules) * self.params.count("spacing_pct") as i32 / 100
    }

    fn held(&self, situation: &Situation) -> Vec<Point> {
        let me = situation.memory.me;
        hubs_by_distance(situation)
            .into_iter()
            .filter(|hub| {
                situation.my_structures().any(|structure| site_of(structure) == *hub && structure.owner == me)
            })
            .collect()
    }

    fn fortify(kernel: &Kernel, situation: &mut Situation, orders: &mut Orders, hub: Point) {
        let memory = situation.memory;
        let wall = &memory.rules.structures[StructureKind::Wall];
        if !wall.buildable || !situation.my_structures().any(|s| s.built && site_of(s) == hub) {
            return;
        }
        let dx = hub.x - memory.home.x;
        let dy = hub.y - memory.home.y;
        let front = cells(WALL_DISTANCE_CELLS);
        let width = cells(wall.size as i32);
        for offset in [0, -width, width] {
            let at = if dx.abs() >= dy.abs() {
                Point::new(hub.x + dx.signum() * front, hub.y + offset)
            } else {
                Point::new(hub.x + offset, hub.y + dy.signum() * front)
            };
            if kernel.network.build_at(situation, orders, StructureKind::Wall, at) == Step::Short {
                break;
            }
        }
    }

    fn occupy(&self, situation: &Situation, orders: &mut Orders) {
        let rules = &situation.memory.rules.map;
        if rules.garrison_capacity == 0 {
            return;
        }
        let held = self.held(situation);
        for u in situation.my_units() {
            if matches!(u.order, Some(Some(OrderView::Garrison { .. } | OrderView::Sheltered { .. }))) {
                if u.starved || u.rations == Some(0) {
                    orders.move_to(&[u.id], situation.memory.home);
                } else {
                    orders.retain_order(u.id);
                }
            }
        }
        let forts = situation.my_structures().filter(|s| s.kind == StructureKind::Fort && s.built);
        let houses = situation.state.structures.iter().filter(|s| {
            s.kind == StructureKind::House
                && s.visible
                && (s.team == 0 || s.team == situation.memory.team)
                && held.iter().any(|h| within(site_of(s), *h, situation.memory.rules.supply.range as i32))
        });
        for s in forts.chain(houses).filter(|s| s.hp * 100 > s.max_hp * rules.evacuate_hp_pct) {
            let taken = situation
                .state
                .units
                .iter()
                .filter(|u| {
                    matches!(
                        u.order,
                        Some(Some(OrderView::Garrison { target } | OrderView::Sheltered { target })) if target == s.id
                    )
                })
                .count();
            let capacity = if s.kind == StructureKind::Fort {
                situation.memory.rules.engineering.map_or(0, |e| e.fort_capacity)
            } else {
                rules.garrison_capacity.min(2)
            };
            if taken >= capacity as usize {
                continue;
            }
            if let Some(soldier) = situation
                .my_units()
                .filter(|u| {
                    u.kind == UnitKind::Infantry
                        && !orders.steered(u.id)
                        && !u.starved
                        && u.rations.unwrap_or(0) > 15
                        && within(position(u), site_of(s), cells(2 * u.rations.unwrap_or(0) as i32))
                })
                .min_by_key(|u| (d2(position(u), site_of(s)), u.id))
            {
                orders.garrison(&[soldier.id], s.id);
                orders.mark(site_of(s), if s.kind == StructureKind::Fort { "驻守工事" } else { "驻守民居" });
            }
        }
    }

    fn build_up(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) {
        let memory = situation.memory;
        let network = &kernel.network;
        let spacing = self.spacing(situation);
        let core_spot = toward(memory.home, memory.map_center(), cells(CORE_TURRET_CELLS));
        let core_turrets = self.params.count("core_turrets") as usize;
        let mut steps = vec![keep_near(
            network,
            situation,
            orders,
            if memory.rules.structures[StructureKind::Bunker].buildable {
                StructureKind::Bunker
            } else {
                StructureKind::Turret
            },
            core_spot,
            core_turrets,
            cells(CORE_TURRET_CELLS),
        )];
        if count_mine(situation, StructureKind::Extractor) < 2 {
            steps.push(grow_extractors(network, situation, orders, 2, ORE_REACH_CELLS, spacing));
        }
        if steps.contains(&Step::Short) {
            return;
        }
        steps.push(claim_hubs(network, situation, orders, self.hub_goal(memory) as usize, spacing));
        for hub in self.held(situation) {
            let spot = toward(hub, memory.home, cells(HUB_GUARD_CELLS));
            let turrets = self.params.count("hub_turrets") as usize;
            steps.push(keep_near(
                network,
                situation,
                orders,
                if memory.rules.structures[StructureKind::Lance].buildable {
                    StructureKind::Lance
                } else {
                    StructureKind::Turret
                },
                spot,
                turrets,
                cells(HUB_GUARD_CELLS),
            ));
            let depots = self.params.count("depots") as usize;
            steps.push(keep_near(
                network,
                situation,
                orders,
                StructureKind::Depot,
                hub,
                depots,
                cells(HUB_GUARD_CELLS + 2),
            ));
            if steps.contains(&Step::Short) {
                return;
            }
            Self::fortify(kernel, situation, orders, hub);
        }
        let want = self.params.count("extractors") as usize;
        steps.push(grow_extractors(network, situation, orders, want, ORE_REACH_CELLS, spacing));
        if situation.state.time_ms >= self.params.count("factory_s") * 1000 {
            let spot = toward(memory.home, memory.map_center(), cells(FACTORY_CELLS));
            keep_near(network, situation, orders, StructureKind::Factory, spot, 1, cells(FACTORY_CELLS));
        }
    }

    fn train(&self, situation: &Situation, orders: &mut Orders) {
        if count_kind(situation, UnitKind::Infantry) < self.params.count("guards") {
            train_one(situation, orders, UnitKind::Infantry);
        }
        if count_kind(situation, UnitKind::Siege) < self.params.count("siege") {
            train_one(situation, orders, UnitKind::Siege);
        }
    }

    // Why: 清场只对离自己枢纽很近的敌方建筑出手，核心除外，所以不会变成进攻敌方核心（《数值调优标准》第 4 节 B3 的约束）。
    fn intruder(&self, situation: &Situation, held: &[Point]) -> Option<Point> {
        let reach = cells(self.params.count("clear_cells") as i32);
        situation
            .enemy_structures()
            .filter(|structure| structure.kind != StructureKind::Core)
            .map(site_of)
            .filter(|at| held.iter().any(|hub| within(*hub, *at, reach)))
            .min_by_key(|at| (d2(*at, situation.memory.home), at.y, at.x))
    }

    fn command(&mut self, kernel: &Kernel, situation: &Situation) {
        self.defense.forget_dead(situation);
        self.clear.forget_dead(situation);
        let memory = situation.memory;
        let busy = taken(&[&self.defense, &self.clear], &[]);
        for unit in Kernel::recruits(situation, &busy) {
            if !armed(situation, unit) {
                continue;
            }
            if unit.kind == UnitKind::Siege {
                self.clear.members.insert(unit.id);
            } else {
                self.defense.members.insert(unit.id);
            }
        }
        let held = self.held(situation);
        let mut posts = held.clone();
        posts.push(memory.home);
        let post = centroid(posts.into_iter()).unwrap_or(memory.home);
        let radius = held.iter().map(|hub| crate::geometry::distance(*hub, post)).max().unwrap_or(0)
            + cells(DEFEND_RADIUS_CELLS);
        self.defense.task = match threat_at_home(kernel, situation) {
            Some(at) => Task::Attack { at },
            None => Task::Guard { at: post, radius },
        };
        self.defense.home = guard_spot(memory);
        self.clear.home = post;
        let sieges = self.clear.units(situation).iter().filter(|unit| unit.kind == UnitKind::Siege).count() as u32;
        self.clear.task = match self.intruder(situation, &held) {
            Some(at) if sieges >= CLEAR_MIN_SIEGE => Task::Attack { at },
            _ => Task::Guard { at: post, radius },
        };
        let cores: Vec<Point> = situation
            .enemy_structures()
            .filter(|structure| structure.kind == StructureKind::Core)
            .map(site_of)
            .collect();
        self.hit_core |= [&self.defense, &self.clear]
            .iter()
            .any(|squad| matches!(squad.task, Task::Attack { at } if cores.contains(&at)));
    }
}

impl Strategy for Hold {
    fn start(&mut self, _kernel: &mut Kernel, memory: &MapMemory) {
        self.fair = Hold::fair_hubs(memory);
        let spot = guard_spot(memory);
        self.defense = Squad::new(Task::Guard { at: spot, radius: cells(DEFEND_RADIUS_CELLS) }, spot);
        self.clear = Squad::new(Task::Guard { at: spot, radius: cells(DEFEND_RADIUS_CELLS) }, spot);
    }

    fn plan(&mut self, kernel: &mut Kernel, situation: &mut Situation, orders: &mut Orders) {
        self.command(kernel, situation);
        self.build_up(kernel, situation, orders);
        crate::styles::engineering::plan(situation, orders);
        self.train(situation, orders);
        self.occupy(situation, orders);
        kernel.lead(&self.defense, situation, orders);
        kernel.lead(&self.clear, situation, orders);
        let held = self.held(situation).len() as u32;
        self.most_hubs = self.most_hubs.max(held);
        let name = if self.turtle { "龟缩" } else { "固守拿分" };
        let vp = situation.state.teams.iter().find(|team| team.id == situation.memory.team).map_or(0, |team| team.vp);
        orders.memo(format!("{name}：占枢纽 {held}/{}，胜利点 {vp}", self.hub_goal(situation.memory)));
        if let Task::Attack { at } = self.clear.task {
            orders.mark(at, "清场");
        }
    }

    fn conduct(&self, _kernel: &Kernel) -> Vec<Conduct> {
        vec![
            Conduct { rule: RULE_CORE, kept: !self.hit_core },
            Conduct { rule: RULE_HUBS, kept: self.most_hubs <= self.fair },
        ]
    }
}
