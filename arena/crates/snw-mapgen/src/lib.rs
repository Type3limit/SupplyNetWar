#![deny(clippy::float_arithmetic, clippy::disallowed_types, clippy::disallowed_methods)]

mod draft;
pub mod fairness;
mod lattice;
mod links;
mod plateau;
mod spawns;

use std::fmt;

use snw_geometry::grid::{CELL, Grid, Point};
use snw_protocol::rng::{Rng, Stream};
use snw_protocol::{Rules, Terrain};

use crate::draft::Draft;
pub use crate::lattice::Lattice;
pub use crate::plateau::Plateau;

pub const GENERATOR_VERSION: &str = "2.2";

const MAX_ATTEMPTS: u64 = 4000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ore {
    pub center: Point,
    pub reserve: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MapStyle {
    pub wall_pct: u32,
    pub rivers: u32,
    pub hub_spread_pct: u32,
    pub rich: bool,
}

impl MapStyle {
    pub fn label(&self, rules: &Rules) -> String {
        let map = &rules.map;
        let open = self.wall_pct * 2 < map.wall_pct_min + map.wall_pct_max;
        let central = self.hub_spread_pct * 2 < map.hub_spread_pct_min + map.hub_spread_pct_max;
        let openness = if open { "open" } else { "choke" };
        let ores = if self.rich { "rich" } else { "poor" };
        let hubs = if central { "central" } else { "spread" };
        format!("{openness}-{ores}-{hubs}")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GeneratedMap {
    pub side: u32,
    pub terrain: Vec<Terrain>,
    pub high: Vec<bool>,
    pub ores: Vec<Ore>,
    pub hubs: Vec<Point>,
    pub spawn_groups: Vec<Vec<Point>>,
    pub plateaus: Vec<Plateau>,
    pub fords: Vec<Vec<Lattice>>,
    // Why: 地形规则只认岩壁、河谷和高度；坡道格和浅滩格只供播放器把上台地、过河的路画出来，从格子上推断会把河道交汇处和斜向河岸误认成浅滩。
    pub ramp_cells: Vec<usize>,
    pub ford_cells: Vec<usize>,
    pub style: MapStyle,
    pub retries: u32,
}

impl GeneratedMap {
    pub fn grid(&self) -> Grid {
        Grid::new(self.side as i32)
    }

    pub fn rows(&self) -> Vec<String> {
        let side = self.side as usize;
        let symbol = |(cell, terrain): (usize, &Terrain)| match terrain {
            Terrain::Plain if self.high[cell] => '^',
            _ => terrain.symbol(),
        };
        (0..side)
            .map(|row| {
                self.terrain[row * side..(row + 1) * side]
                    .iter()
                    .enumerate()
                    .map(|(i, t)| symbol((row * side + i, t)))
                    .collect()
            })
            .collect()
    }

    pub fn cores(&self) -> Vec<Point> {
        self.spawn_groups.iter().flatten().copied().collect()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MapError {
    PlayerCount(u32),
    EmptyTeam,
    Exhausted(u64),
}

impl fmt::Display for MapError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            MapError::PlayerCount(players) => write!(f, "rules.json 没有 {players} 人的地图边长"),
            MapError::EmptyTeam => write!(f, "至少要有两队，每队至少一人"),
            MapError::Exhausted(attempts) => write!(f, "试了 {attempts} 个派生种子，仍然生成不出符合保证的地图"),
        }
    }
}

impl std::error::Error for MapError {}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Rejection {
    Spawns,
    Enclosed,
    HomeOres,
    Hubs,
    Plateaus,
    OuterOres,
    Guarantees,
    Fairness(fairness::Metric),
}

pub fn rejections(rules: &Rules, seed: u64, team_sizes: &[u32], attempts: u64) -> Vec<(Rejection, u32)> {
    let players: u32 = team_sizes.iter().sum();
    let Some(side) = rules.side_for(players) else {
        return Vec::new();
    };
    let mut counts: Vec<(Rejection, u32)> = Vec::new();
    for attempt in 0..attempts {
        let mut rng = Rng::derive(seed, Stream::Map, attempt);
        if let Err(rejection) = attempt_map(rules, Grid::new(side as i32), team_sizes, &mut rng) {
            match counts.iter_mut().find(|(seen, _)| *seen == rejection) {
                Some((_, count)) => *count += 1,
                None => counts.push((rejection, 1)),
            }
        }
    }
    counts.sort();
    counts
}

pub fn generate(rules: &Rules, seed: u64, team_sizes: &[u32]) -> Result<GeneratedMap, MapError> {
    if team_sizes.len() < 2 || team_sizes.contains(&0) {
        return Err(MapError::EmptyTeam);
    }
    let players: u32 = team_sizes.iter().sum();
    let side = rules.side_for(players).ok_or(MapError::PlayerCount(players))?;
    for attempt in 0..MAX_ATTEMPTS {
        let mut rng = Rng::derive(seed, Stream::Map, attempt);
        if let Ok(mut map) = attempt_map(rules, Grid::new(side as i32), team_sizes, &mut rng) {
            map.retries = attempt as u32;
            return Ok(map);
        }
    }
    Err(MapError::Exhausted(MAX_ATTEMPTS))
}

fn plain_cells(terrain: &[Terrain], cells: &[usize]) -> Vec<usize> {
    let mut kept: Vec<usize> = cells.iter().copied().filter(|cell| terrain[*cell] == Terrain::Plain).collect();
    kept.sort_unstable();
    kept.dedup();
    kept
}

fn to_point(lattice: Lattice) -> Point {
    Point::new(lattice.0 * CELL, lattice.1 * CELL)
}

fn attempt_map(rules: &Rules, grid: Grid, team_sizes: &[u32], rng: &mut Rng) -> Result<GeneratedMap, Rejection> {
    let map_rules = &rules.map;
    let style = MapStyle {
        wall_pct: rng.range(map_rules.wall_pct_min, map_rules.wall_pct_max),
        rivers: rng.range(map_rules.river_count_min, map_rules.river_count_max),
        hub_spread_pct: rng.range(map_rules.hub_spread_pct_min, map_rules.hub_spread_pct_max),
        rich: rng.chance_pct(50),
    };
    let spawn_groups = spawns::place(rules, grid, team_sizes, rng).ok_or(Rejection::Spawns)?;
    let mut draft = Draft::new(rules, grid, spawn_groups.iter().flatten().copied().collect());
    draft.draw_walls(rng, style.wall_pct);
    draft.draw_rivers(rng, style.rivers);
    draft.fill_unreachable().ok_or(Rejection::Enclosed)?;
    draft.build_passability();
    fairness::check_homes(&draft, &spawn_groups).map_err(Rejection::Fairness)?;
    draft.measure_paths().ok_or(Rejection::Enclosed)?;
    draft.place_home_ores(rng).ok_or(Rejection::HomeOres)?;
    draft.place_central_hubs().ok_or(Rejection::Hubs)?;
    draft.place_high_hubs(rng, style.hub_spread_pct).ok_or(Rejection::Plateaus)?;
    draft.place_low_hubs(rng, style.hub_spread_pct).ok_or(Rejection::Hubs)?;
    draft.place_outer_ores(rng, style.rich).ok_or(Rejection::OuterOres)?;
    draft.verify_guarantees().ok_or(Rejection::Guarantees)?;
    fairness::check_resources(&draft, &spawn_groups).map_err(Rejection::Fairness)?;
    let mut ores: Vec<Ore> =
        draft.ores.iter().map(|(center, reserve)| Ore { center: to_point(*center), reserve: *reserve }).collect();
    ores.sort_by_key(|ore| (ore.center.y, ore.center.x));
    let mut hubs: Vec<Point> = draft.hubs.iter().map(|hub| to_point(*hub)).collect();
    hubs.sort_by_key(|hub| (hub.y, hub.x));
    let spawn_groups =
        spawn_groups.iter().map(|members| members.iter().map(|core| to_point(*core)).collect()).collect();
    let ramp_cells = plain_cells(&draft.terrain, &draft.ramp_cells);
    let ford_cells = plain_cells(&draft.terrain, &draft.ford_cells);
    Ok(GeneratedMap {
        side: grid.side as u32,
        terrain: draft.terrain,
        high: draft.high,
        plateaus: draft.plateaus,
        fords: draft.fords,
        ramp_cells,
        ford_cells,
        ores,
        hubs,
        spawn_groups,
        style,
        retries: 0,
    })
}
