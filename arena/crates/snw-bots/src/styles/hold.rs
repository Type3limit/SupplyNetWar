use snw_protocol::{Point, StructureKind, UnitKind};

use crate::catalog::{BotInfo, Role};
use crate::geometry::{cells, centroid, d2, toward, within};
use crate::kernel::network::{Step, reach};
use crate::kernel::plan::{
    count_mine, grow_extractors, hubs_by_distance, hubs_held, keep_factories, keep_near, keep_towers, occupied, rear,
    train_mix, train_one, visit_hubs,
};
use crate::kernel::scout::Scout;
use crate::kernel::squad::{Squad, Task};
use crate::kernel::strike::keep_silos;
use crate::kernel::{Kernel, Level, armed};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::{Situation, site_of};
use crate::styles::{Strategy, Styled, count_kind, guard_spot, taken, threat_at_home};
use crate::{Bot, Conduct, driver::Driver};

const ORE_REACH_CELLS: i32 = 60;
const HUB_GUARD_CELLS: i32 = 8;
const WALL_DISTANCE_CELLS: i32 = 12;
const CORE_TURRET_CELLS: i32 = 10;
const FACTORY_CELLS: i32 = 12;
const DEFEND_RADIUS_CELLS: i32 = 30;
const CLEAR_MIN_SIEGE: u32 = 1;
const ALERT_CELLS: i32 = 120;
const ALERT_MS: u32 = 35_000;
const ALERT_UNITS: usize = 8;
const RAID_UNITS: usize = 3;
const RAID_MS: u32 = 90_000;
const HOME_GUARD_CELLS: i32 = 11;
const REAR_CELLS: i32 = 8;
const SCOUT_MS: u32 = 150_000;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Response {
    Routine,
    Intercept,
    DefendCore,
}

// Why: 龟缩陪练按《陪练脚本规格》第 4 节只守近处两个枢纽；固守拿分可以占到应得的份额加一。两份默认值的顺序和下面的参数一致。
const fn hold_params(d: [i64; 13]) -> [ParamSpec; 13] {
    [
        ParamSpec {
            name: "hubs", default: d[0], min: 1, max: 3, help: "要占的枢纽数，不超过应得的份额加一"
        },
        ParamSpec { name: "hub_turrets", default: d[1], min: 1, max: 4, help: "每个枢纽旁的炮塔数" },
        ParamSpec { name: "depots", default: d[2], min: 0, max: 2, help: "每个枢纽旁的储能站数" },
        ParamSpec { name: "core_turrets", default: d[3], min: 0, max: 3, help: "核心旁的炮塔数" },
        ParamSpec { name: "extractors", default: d[4], min: 2, max: 10, help: "采集站的目标数" },
        ParamSpec { name: "factory_s", default: d[5], min: 60, max: 900, help: "最早在第几秒造兵工厂" },
        ParamSpec { name: "siege", default: d[6], min: 0, max: 8, help: "攻城炮的数量" },
        ParamSpec {
            name: "guards",
            default: d[7],
            min: 0,
            max: 30,
            help: "守枢纽的兵力数，至少一半是步兵；该造的都造完以后不设上限",
        },
        ParamSpec {
            name: "reserve", default: d[8], min: 0, max: 6, help: "留守核心的重甲数，遇大规模进攻时加倍"
        },
        ParamSpec {
            name: "clear_cells",
            default: d[9],
            min: 10,
            max: 60,
            help: "清掉离自己枢纽这么多格以内的敌方建筑",
        },
        ParamSpec {
            name: "spacing_pct", default: d[10], min: 40, max: 100, help: "中继塔间距占连线上限的百分比"
        },
        ParamSpec {
            name: "silo_s", default: d[11], min: 0, max: 1200, help: "最早在第几秒造发射井，0 表示不造"
        },
        ParamSpec {
            name: "demolish_s", default: d[12], min: 0, max: 1200, help: "从第几秒起炸桥，0 表示不炸"
        },
    ]
}

const PARAMS: [ParamSpec; 13] = hold_params([3, 2, 2, 0, 3, 476, 1, 15, 0, 35, 67, 441, 112]);
const TURTLE_PARAMS: [ParamSpec; 13] = hold_params([2, 2, 1, 1, 5, 300, 2, 8, 0, 30, 62, 240, 100]);

const RULE_CORE: &str = "不主动进攻敌方核心";
const RULE_HUBS: &str = "占的枢纽不超过自己应得的份额加一";

pub const INFO: BotInfo = BotInfo {
    name: "b3_hold",
    title: "固守拿分",
    role: Role::Benchmark {
        code: "B3", constraint: "不主动进攻敌方核心；占的枢纽不超过自己应得的份额加一"
    },
    style: "占住近处的枢纽，利用民居、重击塔和墙体防守，炸掉来路上的桥，后期发射导弹",
    purpose: "流派基准组：调数值时代表固守拿分，也是龟缩陪练的底子",
    behavior: "优先占近处枢纽，再建兵工厂。步兵驻守民居和工事，其余守军照对手的编成配重甲或游骑，还缺枢纽时先开到下一个枢纽边上护着工地，补给车向前线补给站运粮。留守的重甲平时守核心，发现游骑小队时支援前线。大批敌军来袭时调兵回防，配合速射堡和重击塔保护核心。攻城炮清除枢纽附近的敌方建筑，避开敌方核心。",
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
    counter: "比它多占一个枢纽并且守住，胜利点就涨得比它快。固守 b3_hold 就是这个打法。",
    params: &TURTLE_PARAMS,
};

pub struct Hold {
    params: Params,
    turtle: bool,
    defense: Squad,
    clear: Squad,
    reserve: Squad,
    scout: Scout,
    alert_until: u32,
    raid_until: u32,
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
            reserve: placeholder.clone(),
            scout: Scout::default(),
            alert_until: 0,
            raid_until: 0,
            clear: placeholder,
            most_hubs: 0,
            fair: 0,
            hit_core: false,
        }
    }

    fn fair_hubs(memory: &MapMemory) -> u32 {
        memory.hubs.len() as u32 / memory.teams.max(1) + 1
    }

    fn due(&self, param: &str, situation: &Situation) -> bool {
        let seconds = self.params.count(param);
        seconds > 0 && situation.state.time_ms >= seconds * 1000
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

    fn factory(&self, kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) -> Step {
        let memory = situation.memory;
        let spot = toward(memory.home, memory.map_center(), cells(FACTORY_CELLS));
        if self.turtle {
            return keep_near(
                &kernel.network,
                situation,
                orders,
                StructureKind::Factory,
                spot,
                1,
                cells(FACTORY_CELLS),
            );
        }
        keep_factories(&kernel.network, situation, orders, spot, cells(FACTORY_CELLS))
    }

    fn build_up(
        &self,
        kernel: &Kernel,
        situation: &mut Situation,
        orders: &mut Orders,
        response: Response,
        held: &[Point],
    ) -> Step {
        let alert = response == Response::DefendCore;
        let memory = situation.memory;
        let network = &kernel.network;
        let spacing = self.spacing(situation);
        let core_spot = toward(memory.home, memory.map_center(), cells(CORE_TURRET_CELLS));
        // Why: 快攻冲核心，稳健的主力先拆枢纽；看不出它要打哪边，补的塔两头各放一半。
        let bulwark = if self.turtle { 0 } else { kernel.intel.bulwark(situation) };
        let (at_core, at_hubs) = (bulwark.div_ceil(2), bulwark / 2);
        let core_turrets = (self.params.count("core_turrets") as usize).max(at_core);
        let tower = kernel.intel.tower(&memory.rules);
        let first = if self.turtle { core_turrets } else { at_core.max(core_turrets.min(1)) };
        let radius = cells(CORE_TURRET_CELLS);
        let mut steps = vec![keep_towers(network, situation, orders, tower, core_spot, first, radius)];
        let mines = if self.turtle { 2 } else { self.params.count("extractors").min(3) as usize };
        if count_mine(situation, StructureKind::Extractor) < mines {
            steps.push(grow_extractors(network, situation, orders, mines, ORE_REACH_CELLS, spacing));
        }
        if steps.contains(&Step::Short) {
            return Step::Short;
        }
        let goal = self.hub_goal(memory) as usize;
        let expand = held.len() < goal && (!alert || held.len() < 2);
        steps.push(visit_hubs(network, situation, orders, goal, spacing, expand));
        let factory_due = situation.state.time_ms >= self.params.count("factory_s") * 1000;
        if !self.turtle && factory_due && self.factory(kernel, situation, orders) == Step::Short {
            return Step::Short;
        }
        if response != Response::Intercept && (alert || !held.is_empty()) {
            steps.push(keep_towers(network, situation, orders, tower, core_spot, core_turrets, radius));
        }
        if alert {
            return Step::Arrived;
        }
        for &hub in held {
            let spot = toward(hub, memory.home, cells(HUB_GUARD_CELLS));
            let turrets = (self.params.count("hub_turrets") as usize).max(at_hubs);
            steps.push(keep_towers(network, situation, orders, tower, spot, turrets, cells(HUB_GUARD_CELLS)));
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
                return Step::Short;
            }
            Self::fortify(kernel, situation, orders, hub);
        }
        if !self.turtle && self.due("silo_s", situation) {
            let spot = rear(memory, cells(REAR_CELLS));
            let radius = cells(REAR_CELLS + 4);
            if keep_silos(kernel, situation, orders, spot, radius) == Step::Short {
                return Step::Short;
            }
        }
        let want = self.params.count("extractors") as usize;
        let step = grow_extractors(network, situation, orders, want, ORE_REACH_CELLS, spacing);
        if self.turtle && factory_due {
            self.factory(kernel, situation, orders);
        }
        step
    }

    // Why: 只有步兵进得了民居和工事，先练够一半；剩下的照对手的编成配，步兵海来了有重甲顶，攻城炮来了有游骑追。
    // 该造的都造了，余下的能量就全用来练兵，攒着不花等于少一半守军。
    fn train(&self, kernel: &Kernel, situation: &Situation, orders: &mut Orders, spare: bool) {
        let guards = self.params.count("guards");
        let infantry = count_kind(situation, UnitKind::Infantry);
        if self.turtle && infantry < guards || infantry * 2 < guards {
            train_one(situation, orders, UnitKind::Infantry);
        } else if !self.turtle && (spare || (self.defense.members.len() as u32) < guards) {
            let base = [(UnitKind::Infantry, 100)];
            train_mix(situation, orders, &kernel.intel.answer(&situation.memory.rules, &base, false));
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

    fn response(&mut self, kernel: &Kernel, situation: &Situation) -> Response {
        if self.turtle {
            return Response::Routine;
        }
        let now = situation.state.time_ms;
        let nearby = kernel.battle.armed_near(situation.memory.home, cells(ALERT_CELLS));
        if nearby.filter(|f| !f.structure && f.bites(false)).count() >= ALERT_UNITS {
            self.alert_until = now + ALERT_MS;
        }
        if situation.enemy_units().filter(|u| u.kind == UnitKind::Raider && !u.starved).count() >= RAID_UNITS {
            self.raid_until = now + RAID_MS;
        }
        if now < self.alert_until {
            return Response::DefendCore;
        }
        if now < self.raid_until { Response::Intercept } else { Response::Routine }
    }

    // 站在守军圈外、够得着自己核心的敌军，取离核心最近的。
    fn besieger(&self, kernel: &Kernel, memory: &MapMemory) -> Option<Point> {
        let half = memory.rules.structures[StructureKind::Core].half_extent();
        let foes = kernel.battle.foes.iter().filter(|foe| !foe.structure);
        foes.filter(|foe| foe.bites(false) && within(foe.at, memory.home, foe.range() + half + cells(1)))
            .filter(|foe| !within(foe.at, self.reserve.home, cells(HOME_GUARD_CELLS)))
            .map(|foe| foe.at)
            .min_by_key(|at| (d2(*at, memory.home), at.y, at.x))
    }

    fn command(&mut self, kernel: &Kernel, situation: &Situation, response: Response, held: &[Point]) {
        self.defense.forget_dead(situation);
        self.clear.forget_dead(situation);
        self.reserve.forget_dead(situation);
        let memory = situation.memory;
        let busy = taken(&[&self.defense, &self.clear, &self.reserve], &[]);
        for unit in Kernel::recruits(situation, &busy) {
            if !armed(situation, unit) {
                continue;
            }
            let reserve = self.params.count("reserve") * if response == Response::DefendCore { 2 } else { 1 };
            if unit.kind == UnitKind::Heavy && (self.turtle || (self.reserve.members.len() as u32) < reserve) {
                self.reserve.members.insert(unit.id);
            } else if unit.kind == UnitKind::Siege {
                self.clear.members.insert(unit.id);
            } else {
                self.defense.members.insert(unit.id);
            }
        }
        self.reserve.task = Task::Guard { at: self.reserve.home, radius: cells(HOME_GUARD_CELLS) };
        if response == Response::DefendCore {
            // Why: 攻城炮站在守军圈外也轰得到核心，守着不动等于看着核心被拆。
            self.defense.task = match self.besieger(kernel, memory) {
                Some(at) => Task::Attack { at },
                None => self.reserve.task,
            };
            self.clear.task = self.reserve.task;
            self.clear.home = self.reserve.home;
            return;
        }
        // Why: 守军站在家和枢纽中间时，断掉的线路没人护着，中继塔修一座被拆一座，收入全赔进去；
        // 还缺枢纽就先开到下一个枢纽边上，等站修起来再回来。
        let short = !self.turtle && held.len() < self.hub_goal(memory) as usize;
        let next = hubs_by_distance(situation).into_iter().find(|hub| short && occupied(situation, *hub).is_none());
        let post = next.or_else(|| centroid(held.iter().copied().chain([memory.home]))).unwrap_or(memory.home);
        let radius = held.iter().map(|hub| crate::geometry::distance(*hub, post)).max().unwrap_or(0)
            + cells(DEFEND_RADIUS_CELLS);
        self.defense.task = match threat_at_home(kernel, situation) {
            Some(at) => Task::Attack { at },
            None => Task::Guard { at: post, radius },
        };
        self.defense.home = guard_spot(memory);
        if response == Response::Intercept {
            self.reserve.task = self.defense.task;
        }
        self.clear.home = post;
        let sieges = self.clear.units(situation).iter().filter(|unit| unit.kind == UnitKind::Siege).count() as u32;
        self.clear.task = match self.intruder(situation, held) {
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
        let inner = toward(memory.home, spot, cells(6));
        self.reserve = Squad::new(Task::Guard { at: inner, radius: cells(HOME_GUARD_CELLS) }, inner);
        self.defense = Squad::new(Task::Guard { at: spot, radius: cells(DEFEND_RADIUS_CELLS) }, spot);
        self.clear = Squad::new(Task::Guard { at: spot, radius: cells(DEFEND_RADIUS_CELLS) }, spot);
        self.scout = Scout::new(memory);
    }

    fn plan(&mut self, kernel: &mut Kernel, situation: &mut Situation, orders: &mut Orders) {
        let response = self.response(kernel, situation);
        let hubs = hubs_held(situation);
        self.command(kernel, situation, response, &hubs);
        let alert = response == Response::DefendCore;
        if !self.turtle && !alert {
            crate::styles::engineering::plan(&kernel.network, situation, orders);
        }
        let reserve = self.params.count("reserve") * if alert { 2 } else { 1 };
        if response != Response::Intercept && count_kind(situation, UnitKind::Heavy) < reserve {
            train_one(situation, orders, UnitKind::Heavy);
        }
        // Why: 攻城炮的射程比哪种塔都远，光添步兵和塔守不住，照着来敌的编成练兵才有游骑去打它。
        if alert && count_kind(situation, UnitKind::Infantry) < self.params.count("guards") * 2 {
            let mix = kernel.intel.answer(&situation.memory.rules, &[(UnitKind::Infantry, 100)], false);
            train_mix(situation, orders, &mix);
        }
        let spare = self.build_up(kernel, situation, orders, response, &hubs) != Step::Short;
        if self.turtle {
            crate::styles::engineering::plan(&kernel.network, situation, orders);
        }
        if !alert {
            self.train(kernel, situation, orders, spare);
            super::tactics::garrison(situation, orders, &hubs, usize::MAX);
        }
        if !self.turtle {
            if situation.state.time_ms >= SCOUT_MS {
                self.scout.recruit(situation, orders);
            }
            let cars: Vec<&snw_protocol::UnitView> = situation.my_units_of(UnitKind::Scout).collect();
            self.scout.step(situation, orders, situation.memory.home, &cars);
            if !alert {
                if self.due("demolish_s", situation) {
                    crate::kernel::bridge::demolish(situation, orders);
                }
                super::tactics::claim(situation, orders);
                super::tactics::capture(kernel, situation, orders);
            }
        }
        kernel.lead(&self.defense, situation, orders);
        kernel.lead(&self.clear, situation, orders);
        kernel.lead(&self.reserve, situation, orders);
        let held = hubs.len() as u32;
        self.most_hubs = self.most_hubs.max(held);
        let clearing = matches!(self.clear.task, Task::Attack { .. });
        orders.memo(match response {
            Response::DefendCore => "大军压过来了，全部收回来守核心".to_owned(),
            Response::Intercept => "有游骑来拆家，重甲去前线支援".to_owned(),
            Response::Routine if clearing => "拔掉枢纽边上的敌方建筑".to_owned(),
            Response::Routine if held == 0 => "先占近处的枢纽".to_owned(),
            Response::Routine => format!("守住 {held} 座枢纽拿分"),
        });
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
