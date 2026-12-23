use serde::{Deserialize, Serialize};
use snw_protocol::{Command, Reason, Say};

use crate::events;
use crate::phases::{combat, economy, movement, orders, outcome, power, progress, supply, validate, vision};
use crate::world::World;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Slot {
    Command(Command),
    Malformed { op: Option<String>, reason: Reason },
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Submission {
    #[default]
    Silent,
    Void,
    Commands {
        slots: Vec<Slot>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        say: Option<Say>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Phase {
    Orders,
    Combat,
    Movement,
    Progress,
    Power,
    Economy,
    Outcome,
    Vision,
    Events,
}

impl Phase {
    pub const ALL: [Phase; 9] = [
        Phase::Orders,
        Phase::Combat,
        Phase::Movement,
        Phase::Progress,
        Phase::Power,
        Phase::Economy,
        Phase::Outcome,
        Phase::Vision,
        Phase::Events,
    ];
}

impl Submission {
    pub fn from_commands(commands: &[Command], say: Option<Say>) -> Submission {
        Submission::Commands { slots: commands.iter().cloned().map(Slot::Command).collect(), say }
    }
}

impl World {
    pub fn decision_due(&self) -> bool {
        !self.is_over() && self.is_decision_tick(self.tick)
    }

    pub fn decision_number(&self) -> u32 {
        (self.tick - 1) / self.rules.game.decision_ticks + 1
    }

    pub fn run_decision(&mut self, submissions: &[Submission]) {
        self.step(submissions);
        while !self.is_over() && !self.is_decision_tick(self.tick) {
            self.step(&[]);
        }
    }

    pub fn step(&mut self, submissions: &[Submission]) {
        self.step_observed(submissions, |_| {});
    }

    // Why: 测速在阶段之间取时间；阶段顺序只写在这一处。
    pub fn step_observed(&mut self, submissions: &[Submission], mut finished: impl FnMut(Phase)) {
        if self.is_over() {
            return;
        }
        if self.is_decision_tick(self.tick) {
            assert_eq!(submissions.len(), self.players.len(), "决策 tick 每个选手都要有一份提交");
            validate::run(self, submissions);
            orders::run(self);
            finished(Phase::Orders);
        }
        combat::run(self);
        finished(Phase::Combat);
        movement::run(self);
        finished(Phase::Movement);
        progress::run(self);
        finished(Phase::Progress);
        power::recompute(self);
        crate::mechanisms::tactics::advance(self);
        crate::mechanisms::strike::charge(self);
        crate::mechanisms::facility::advance(self);
        finished(Phase::Power);
        if self.is_second_tick() {
            supply::run(self);
            economy::run(self);
            crate::mechanisms::tactics::score(self);
            if self.rules.features.strategy {
                crate::mechanisms::strategy::score(self);
            }
            finished(Phase::Economy);
        }
        outcome::run(self);
        finished(Phase::Outcome);
        vision::run(self);
        finished(Phase::Vision);
        events::route(self);
        finished(Phase::Events);
        if !self.is_over() {
            self.tick += 1;
        }
    }
}
