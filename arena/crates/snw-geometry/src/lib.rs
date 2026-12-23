#![deny(clippy::float_arithmetic, clippy::disallowed_types, clippy::disallowed_methods)]

pub mod body;
pub mod deck;
pub mod fixed;
pub mod grid;
pub mod line;
pub mod passability;
pub mod perimeter;
pub mod route;
pub mod sight;
pub mod slide;
pub mod spatial;
pub mod steer;

pub use body::Body;
pub use fixed::{isqrt, scale_away_from_zero, scale_toward_zero};
pub use grid::{BitGrid, CELL, Grid, Point};
pub use passability::Passability;
