use std::fmt;

use serde::{Deserialize, Serialize};
use snw_protocol::{EndReason, Mark, RankEntry, Rules};

use crate::setup::{MatchSetup, SetupError};
use crate::tick::Submission;
use crate::world::{Outcome, World};

pub const CHECKSUM_PERIOD: u32 = 10;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplayHeader {
    pub rules_version: String,
    pub protocol_version: String,
    pub generator_version: String,
    pub setup: MatchSetup,
    pub entrants: Vec<String>,
    pub rules: Rules,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplayTick {
    pub tick: u32,
    pub submissions: Vec<Submission>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timeouts: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub memos: Vec<(u32, String)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub marks: Vec<(u32, Vec<Mark>)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checksum: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplayResult {
    pub reason: EndReason,
    pub tick: u32,
    pub winner_team: Option<u32>,
    pub ranking: Vec<RankEntry>,
}

impl From<&Outcome> for ReplayResult {
    fn from(outcome: &Outcome) -> ReplayResult {
        ReplayResult {
            reason: outcome.reason,
            tick: outcome.tick,
            winner_team: outcome.winner_team,
            ranking: outcome.ranking.clone(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ReplayLine {
    Header(Box<ReplayHeader>),
    Tick(ReplayTick),
    Result(ReplayResult),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReplayError {
    Setup(SetupError),
    Order { expected: u32, found: u32 },
    Players { tick: u32, expected: usize, found: usize },
    Checksum { tick: u32, recorded: String, computed: String },
    Result { recorded: Box<ReplayResult>, computed: Option<Box<ReplayResult>> },
}

impl fmt::Display for ReplayError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ReplayError::Setup(error) => write!(f, "回放的开局无法重建：{error}"),
            ReplayError::Order { expected, found } => write!(f, "回放应是 tick {expected}，读到 tick {found}"),
            ReplayError::Players { tick, expected, found } => {
                write!(f, "tick {tick} 应有 {expected} 份提交，读到 {found} 份")
            }
            ReplayError::Checksum { tick, recorded, computed } => {
                write!(f, "tick {tick} 的局面校验值不一致：回放里是 {recorded}，重算得到 {computed}")
            }
            ReplayError::Result { recorded, computed } => {
                write!(f, "对局结果不一致：回放里是 {recorded:?}，重算得到 {computed:?}")
            }
        }
    }
}

impl std::error::Error for ReplayError {}

pub fn format_checksum(value: u64) -> String {
    format!("{value:016x}")
}

pub fn should_checksum(decision: u32, over: bool) -> bool {
    over || decision.is_multiple_of(CHECKSUM_PERIOD)
}

pub struct Resimulation {
    pub world: World,
    pub checked: u32,
}

impl Resimulation {
    pub fn start(header: &ReplayHeader) -> Result<Resimulation, ReplayError> {
        let world = World::new(header.rules.clone(), &header.setup).map_err(ReplayError::Setup)?;
        Ok(Resimulation { world, checked: 0 })
    }

    pub fn apply(&mut self, line: &ReplayTick) -> Result<(), ReplayError> {
        let expected = self.world.tick;
        if line.tick != expected {
            return Err(ReplayError::Order { expected, found: line.tick });
        }
        if line.submissions.len() != self.world.players.len() {
            return Err(ReplayError::Players {
                tick: line.tick,
                expected: self.world.players.len(),
                found: line.submissions.len(),
            });
        }
        self.world.run_decision(&line.submissions);
        if let Some(recorded) = &line.checksum {
            let computed = format_checksum(self.world.checksum());
            if *recorded != computed {
                return Err(ReplayError::Checksum { tick: line.tick, recorded: recorded.clone(), computed });
            }
            self.checked += 1;
        }
        Ok(())
    }

    pub fn finish(&self, recorded: &ReplayResult) -> Result<(), ReplayError> {
        let computed = self.world.outcome.as_ref().map(ReplayResult::from);
        if computed.as_ref() == Some(recorded) {
            return Ok(());
        }
        Err(ReplayError::Result { recorded: Box::new(recorded.clone()), computed: computed.map(Box::new) })
    }
}
