#![deny(clippy::float_arithmetic, clippy::disallowed_types, clippy::disallowed_methods)]

pub mod catalog;
pub mod driver;
mod dummy;
mod farmer;
pub mod geometry;
pub mod kernel;
pub mod memory;
pub mod orders;
pub mod params;
mod random;
mod rusher;
pub mod situation;
mod styles;

use snw_protocol::{CommandsMsg, InitMsg, StateMsg};

pub use catalog::{BotEntry, BotInfo, Role, catalog, find};
pub use kernel::Level;
pub use params::{ParamError, ParamSpec, Params};
pub use rusher::infantry_to_kill_core;
pub use styles::drill::build as drill;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct Conduct {
    pub rule: &'static str,
    pub kept: bool,
}

pub trait Bot: Send {
    fn on_init(&mut self, init: &InitMsg);
    fn on_state(&mut self, state: &StateMsg) -> CommandsMsg;
    // Why: 基准脚本要在对局结束时报告自己有没有越过《数值调优标准》第 4 节的行为约束，供批量对战统计。
    fn conduct(&self) -> Vec<Conduct> {
        Vec::new()
    }
}
