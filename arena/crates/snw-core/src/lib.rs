#![deny(clippy::float_arithmetic, clippy::disallowed_types, clippy::disallowed_methods)]

pub mod checksum;
pub mod events;
pub mod mechanisms;
pub mod navigation;
pub mod phases;
pub mod placement;
pub mod replay;
pub mod reply;
pub mod scenario;
pub mod setup;
pub mod snapshot;
pub mod tick;
pub mod view;
pub mod world;

pub use reply::{Reply, ReplyLimits};
pub use scenario::{Scenario, ScenarioOre, ScenarioPlayer, ScenarioPoint, ScenarioStructure, ScenarioUnit};
pub use setup::{MatchSetup, SetupError};
pub use snapshot::Snapshot;
pub use tick::{Phase, Slot, Submission};
pub use view::Delivery;
pub use world::{MapInfo, Order, Outcome, Player, Structure, Team, Training, Unit, World};
