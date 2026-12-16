#![deny(clippy::float_arithmetic, clippy::disallowed_types, clippy::disallowed_methods)]

pub mod ids;
pub mod messages;
pub mod rng;
pub mod rules;

pub use ids::*;
pub use messages::*;
pub use rules::{
    COORDS_PER_CELL, Features, Limits, MAX_TEAMS, MAX_UNIT_RADIUS, PROTOCOL_VERSION, Rules, RulesError, Storage,
    StructureSpec, UnitSpec, Weapon,
};
