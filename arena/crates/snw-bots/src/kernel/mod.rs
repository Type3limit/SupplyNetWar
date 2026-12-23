pub mod bridge;
pub(crate) mod flak;
pub mod intel;
pub mod ledger;
pub mod network;
pub(crate) mod overdrive;
pub mod plan;
pub mod power;
pub mod scout;
pub mod squad;
pub(crate) mod storm;
pub(crate) mod strategy;
pub(crate) mod strike;
pub mod team;
pub mod travel;

use std::collections::BTreeSet;

use snw_protocol::{Point, StateMsg, StructureKind, UnitKind, UnitView};

use crate::kernel::bridge::Crossing;
use crate::kernel::intel::Intel;
use crate::kernel::ledger::Ledger;
use crate::kernel::network::Network;
use crate::kernel::power::{GridMap, Node};
use crate::kernel::squad::{Battle, Plain, Skilled, Squad, Tactics};
use crate::kernel::team::Team;
use crate::kernel::travel::Travel;
use crate::orders::Orders;
use crate::situation::{Situation, site_of};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Simple,
    Full,
}

impl Level {
    pub const fn name(self) -> &'static str {
        match self {
            Level::Simple => "simple",
            Level::Full => "full",
        }
    }

    pub fn from_name(text: &str) -> Option<Level> {
        match text {
            "simple" => Some(Level::Simple),
            "full" => Some(Level::Full),
            _ => None,
        }
    }
}

const RETREAT_PCT: u32 = 30;

pub struct Kernel {
    pub level: Level,
    tactics: Box<dyn Tactics>,
    pub ledger: Ledger,
    pub network: Network,
    pub travel: Travel,
    pub team: Team,
    pub battle: Battle,
    pub intel: Intel,
    pub crossing: Crossing,
    pub own_grid: GridMap,
    pub enemy_grid: GridMap,
    own_key: Vec<(u32, bool, bool)>,
    enemy_key: Vec<(u32, bool)>,
}

fn value(situation: &Situation, kind: StructureKind) -> u32 {
    if kind == StructureKind::Core { 0 } else { situation.memory.rules.structures[kind].cost.unwrap_or(0) }
}

// Why: 只能在打得过的地方收拾的单位才算兵；补给车和前进车没有武器，防空车打不了地面，都单独管理。
pub fn armed(situation: &Situation, unit: &UnitView) -> bool {
    situation.memory.rules.units[unit.kind].weapon().is_some_and(|gun| gun.hits(false))
}

impl Kernel {
    pub fn new(level: Level) -> Kernel {
        let tactics: Box<dyn Tactics> = match level {
            Level::Simple => Box::new(Plain),
            Level::Full => Box::new(Skilled { retreat_pct: RETREAT_PCT }),
        };
        Kernel {
            level,
            tactics,
            ledger: Ledger::default(),
            network: Network::default(),
            travel: Travel::default(),
            team: Team::default(),
            battle: Battle::default(),
            intel: Intel::default(),
            crossing: Crossing::default(),
            own_grid: GridMap::default(),
            enemy_grid: GridMap::default(),
            own_key: Vec::new(),
            enemy_key: Vec::new(),
        }
    }

    pub fn observe(&mut self, situation: &Situation) {
        let memory = situation.memory;
        self.ledger.refund(&memory.rules, &situation.rejected);
        self.network.observe(situation);
        self.battle = Battle::observe(situation.state, &memory.rules, memory.team);
        self.intel.observe(situation);
        self.map_grids(situation);
    }

    fn map_grids(&mut self, situation: &Situation) {
        let memory = situation.memory;
        let team = memory.team;
        let linked = |a: Point, b: Point| memory.link_clear(a, b);
        let own: Vec<&snw_protocol::StructureView> = situation
            .state
            .structures
            .iter()
            .filter(|structure| structure.team == team && structure.built && structure.comp.is_some())
            .collect();
        let own_key: Vec<(u32, bool, bool)> = own
            .iter()
            .map(|structure| {
                (
                    structure.id,
                    structure.power == snw_protocol::Power::Grid,
                    structure.upgrade == Some(snw_protocol::Upgrade::Reach),
                )
            })
            .collect();
        if own_key != self.own_key {
            let nodes = own.iter().map(|structure| node(situation, structure)).collect();
            self.own_grid = GridMap::build(nodes, linked);
            self.own_key = own_key;
        }
        let enemy: Vec<&snw_protocol::StructureView> = situation
            .state
            .structures
            .iter()
            .filter(|structure| {
                structure.team != team
                    && !structure.kind.is_landmark()
                    && structure.built
                    && !structure.kind.is_fieldwork()
                    && structure.kind != StructureKind::Wall
            })
            .collect();
        let enemy_key: Vec<(u32, bool)> = enemy
            .iter()
            .map(|structure| (structure.id, structure.upgrade == Some(snw_protocol::Upgrade::Reach)))
            .collect();
        if enemy_key != self.enemy_key {
            let nodes = enemy.iter().map(|structure| node(situation, structure)).collect();
            self.enemy_grid = GridMap::build(nodes, linked);
            self.enemy_key = enemy_key;
        }
    }

    pub fn settle(&mut self, situation: &Situation, orders: &Orders) {
        self.ledger.charge(situation, orders.commands());
    }

    pub fn lead(&self, squad: &Squad, situation: &Situation, orders: &mut Orders) {
        squad.lead(&self.battle, self.tactics.as_ref(), situation, orders);
    }

    pub fn recruits<'s>(situation: &'s Situation, taken: &BTreeSet<u32>) -> Vec<&'s UnitView> {
        situation.my_units().filter(|unit| !taken.contains(&unit.id) && unit.kind != UnitKind::Pioneer).collect()
    }
}

fn node(situation: &Situation, structure: &snw_protocol::StructureView) -> Node {
    let at = site_of(structure);
    Node {
        id: structure.id,
        team: structure.team,
        kind: structure.kind,
        at,
        value: value(situation, structure.kind),
        reach: situation.memory.link_limit(structure.kind, at)
            + if structure.upgrade == Some(snw_protocol::Upgrade::Reach) {
                situation.memory.rules.tactics.map_or(0, |t| t.relay_bonus as i32)
            } else {
                0
            },
    }
}

// Why: 收维护费时余额不够就限电，施工、训练全部停摆；按到期前还能收进多少能量留出差额，其余才能花。
pub fn spendable(state: &StateMsg) -> u32 {
    let seconds = state.me.next_upkeep_ms.saturating_sub(state.time_ms) / 1000;
    let reserve = state.me.upkeep_due.saturating_sub(state.me.income * seconds);
    state.me.energy.saturating_sub(reserve)
}
