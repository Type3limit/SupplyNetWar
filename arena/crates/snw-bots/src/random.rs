use snw_protocol::rng::{Rng, Stream};
use snw_protocol::{Point, Stance, StructureKind, UnitKind, UnitView};

use crate::Bot;
use crate::catalog::{BotInfo, Role};
use crate::driver::{Driver, Policy};
use crate::geometry::{CELL, cells};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::{ParamSpec, Params};
use crate::situation::Situation;

const BUILD_TRIES: u32 = 8;
const WANDER_CELLS: u32 = 24;
const EDGE_CELLS: i32 = 2;
const STANCE_PCT: u32 = 5;

const PARAMS: &[ParamSpec] = &[
    ParamSpec {
        name: "seed", default: 1, min: 0, max: i64::MAX, help: "随机数种子，同样的种子和对局给出同样的指令"
    },
    ParamSpec {
        name: "move_pct",
        default: 30,
        min: 0,
        max: 100,
        help: "每个单位这个决策 tick 随机换一条移动类指令的概率（%）",
    },
    ParamSpec {
        name: "attack_pct",
        default: 50,
        min: 0,
        max: 100,
        help: "每个能打的单位随机指定一个看得见的敌人的概率（%）",
    },
    ParamSpec {
        name: "build_pct", default: 20, min: 0, max: 100, help: "这个决策 tick 随机下一张建造单的概率（%）"
    },
    ParamSpec {
        name: "train_pct",
        default: 30,
        min: 0,
        max: 100,
        help: "每座空闲的训练建筑随机训练一个单位的概率（%）",
    },
];

pub const INFO: BotInfo = BotInfo {
    name: "t01_random",
    title: "随机",
    role: Role::Ladder { tier: 0 },
    style: "随机发合法指令",
    purpose: "检查脚本在混乱局面下不崩",
    behavior: "每个决策 tick 从当前合法的指令里按种子随机挑若干条发出，包括建造、训练、移动和攻击。不研究学说。",
    weakness: "没有目标，建筑和单位散在各处，电网没有规划，兵力不集中。",
    counter: "守住家门口，攒一队步兵沿最短路线直接打核心。",
    params: PARAMS,
};

const BUILDABLE: [StructureKind; 8] = [
    StructureKind::Relay,
    StructureKind::Extractor,
    StructureKind::Hubstation,
    StructureKind::Factory,
    StructureKind::Turret,
    StructureKind::Depot,
    StructureKind::Bunker,
    StructureKind::Lance,
];

#[derive(Clone, Copy)]
enum Wander {
    Move,
    AttackMove,
    Patrol,
    Follow,
    Hold,
    Stop,
}

const ARMED_WANDERS: [Wander; 6] =
    [Wander::Move, Wander::AttackMove, Wander::Patrol, Wander::Follow, Wander::Hold, Wander::Stop];
const UNARMED_WANDERS: [Wander; 3] = [Wander::Move, Wander::Follow, Wander::Stop];

pub struct RandomBot {
    params: Params,
    rng: Rng,
}

impl RandomBot {
    pub fn boxed(params: Params) -> Box<dyn Bot> {
        Driver::boxed(RandomBot { params, rng: Rng::from_seed(0) })
    }

    fn chance(&mut self, name: &str) -> bool {
        let pct = self.params.count(name);
        self.rng.chance_pct(pct)
    }

    fn offset(&mut self, reach: u32) -> i32 {
        self.rng.range(0, 2 * reach) as i32 - reach as i32
    }

    fn train(&mut self, situation: &Situation, orders: &mut Orders) {
        let rules = &situation.memory.rules;
        let trainers: Vec<(u32, StructureKind)> = situation
            .my_structures()
            .filter(|structure| situation.idle_trainer(structure.id))
            .map(|structure| (structure.id, structure.kind))
            .collect();
        for (id, kind) in trainers {
            if !self.chance("train_pct") {
                continue;
            }
            let options: Vec<UnitKind> = rules.structures[kind]
                .trains
                .iter()
                .flatten()
                .copied()
                .filter(|unit| rules.units[*unit].doctrine.is_none())
                .collect();
            if let Some(unit) = self.rng.pick(&options).copied() {
                orders.train(situation, id, unit);
            }
        }
    }

    fn build(&mut self, situation: &mut Situation, orders: &mut Orders) {
        if !self.chance("build_pct") {
            return;
        }
        let reach = situation.memory.rules.network.build_range / CELL as u32;
        for _ in 0..BUILD_TRIES {
            let anchors = situation.anchors().to_vec();
            let (Some(kind), Some(anchor)) = (self.rng.pick(&BUILDABLE).copied(), self.rng.pick(&anchors).copied())
            else {
                return;
            };
            let center = Point::new(anchor.x + self.offset(reach) * CELL, anchor.y + self.offset(reach) * CELL);
            if situation.can_build(kind, center) {
                orders.build(situation, kind, center);
                return;
            }
        }
    }

    fn wander(&mut self, situation: &Situation, orders: &mut Orders, unit: &UnitView, armed: bool, friends: &[u32]) {
        let memory = situation.memory;
        let destination = memory.clamp(
            Point::new(unit.x + self.offset(WANDER_CELLS) * CELL, unit.y + self.offset(WANDER_CELLS) * CELL),
            cells(EDGE_CELLS),
        );
        let choices: &[Wander] = if armed { &ARMED_WANDERS } else { &UNARMED_WANDERS };
        let Some(choice) = self.rng.pick(choices).copied() else {
            return;
        };
        match choice {
            Wander::Move => orders.move_to(&[unit.id], destination),
            Wander::AttackMove => orders.attack_move(&[unit.id], destination),
            Wander::Patrol => orders.patrol(&[unit.id], destination),
            Wander::Hold => orders.hold(&[unit.id]),
            Wander::Stop => orders.stop(&[unit.id]),
            Wander::Follow => {
                let others: Vec<u32> = friends.iter().copied().filter(|id| *id != unit.id).collect();
                match self.rng.pick(&others).copied() {
                    Some(leader) => orders.follow(&[unit.id], leader),
                    None => orders.move_to(&[unit.id], destination),
                }
            }
        }
    }

    fn command_units(&mut self, situation: &Situation, orders: &mut Orders) {
        let rules = &situation.memory.rules;
        let targets: Vec<u32> = situation.enemy_units().map(|unit| unit.id).collect();
        let units: Vec<&UnitView> = situation.my_units().collect();
        let friends: Vec<u32> = units.iter().map(|unit| unit.id).collect();
        for unit in units {
            let armed = rules.units[unit.kind].weapon().is_some();
            if armed && self.rng.chance_pct(STANCE_PCT) {
                let mode = if self.rng.chance_pct(50) { Stance::Auto } else { Stance::Passive };
                orders.stance(&[unit.id], mode);
            }
            if armed && !targets.is_empty() && self.chance("attack_pct") {
                if let Some(target) = self.rng.pick(&targets).copied() {
                    orders.attack(&[unit.id], target);
                }
                continue;
            }
            if self.chance("move_pct") {
                self.wander(situation, orders, unit, armed, &friends);
            }
        }
    }
}

impl Policy for RandomBot {
    fn start(&mut self, memory: &MapMemory) {
        self.rng = Rng::derive(self.params.get("seed") as u64, Stream::Bot, u64::from(memory.me));
    }

    fn decide(&mut self, situation: &mut Situation, orders: &mut Orders) {
        self.train(situation, orders);
        self.build(situation, orders);
        self.command_units(situation, orders);
    }
}
