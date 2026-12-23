use std::collections::BTreeMap;
use std::fmt;

use serde::{Deserialize, Serialize};
use snw_geometry::grid::{BitGrid, CELL, Grid, Point};
use snw_geometry::passability::{Mover, Passability, river_weight};
use snw_geometry::route::Router;
use snw_geometry::sight::Sightlines;
use snw_geometry::spatial::SpatialHash;
use snw_mapgen::{GENERATOR_VERSION, GeneratedMap, MapError, NATURAL_VERSION, generate};
use snw_protocol::rng::{Rng, Stream};
use snw_protocol::{Rules, StructureKind, Terrain};

use crate::mechanisms::storm;
use crate::phases::{power, vision};
use crate::world::{BUCKET, IdPool, Index, MapInfo, Ore, Player, Scratch, Team, World, mover};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MatchSetup {
    #[serde(with = "seed_text")]
    pub seed: u64,
    pub teams: Vec<Vec<usize>>,
    pub spawn_rotation: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SetupError {
    Unsupported(Vec<&'static str>),
    Teams(String),
    Map(MapError),
    Scenario(String),
}

impl fmt::Display for SetupError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SetupError::Unsupported(features) => {
                write!(f, "引擎还没有实现这些机制：{}；请把规则文件 features 里的这几项改成 false", features.join("、"))
            }
            SetupError::Teams(problem) => write!(f, "分队不合法：{problem}"),
            SetupError::Map(error) => write!(f, "{error}"),
            SetupError::Scenario(problem) => write!(f, "场景不合法：{problem}"),
        }
    }
}

impl std::error::Error for SetupError {}

pub(crate) fn check_features(rules: &Rules) -> Result<(), SetupError> {
    let features = rules.features;
    let switches = [("cable", features.cable), ("doctrine", features.doctrine)];
    let enabled: Vec<&'static str> = switches.iter().filter(|(_, on)| *on).map(|(name, _)| *name).collect();
    if enabled.is_empty() { Ok(()) } else { Err(SetupError::Unsupported(enabled)) }
}

pub(crate) fn check_teams(rules: &Rules, teams: &[Vec<usize>]) -> Result<usize, SetupError> {
    let entrants: usize = teams.iter().map(Vec::len).sum();
    let players = entrants as u32;
    if teams.len() < 2 || teams.iter().any(Vec::is_empty) {
        return Err(SetupError::Teams("至少两队，每队至少一人".into()));
    }
    if players < rules.game.min_players || players > rules.game.max_players {
        return Err(SetupError::Teams(format!(
            "选手数 {players} 不在 {} 到 {} 之间",
            rules.game.min_players, rules.game.max_players
        )));
    }
    let mut seen = vec![false; entrants];
    for entrant in teams.iter().flatten() {
        if *entrant >= entrants || seen[*entrant] {
            return Err(SetupError::Teams(format!("参赛方编号 {entrant} 重复或越界")));
        }
        seen[*entrant] = true;
    }
    Ok(entrants)
}

struct Seat {
    player: u32,
    team: u32,
    entrant: usize,
    spawn: Point,
}

fn assign_seats(setup: &MatchSetup, map: &GeneratedMap) -> Result<Vec<Seat>, SetupError> {
    let entrants: usize = setup.teams.iter().map(Vec::len).sum();
    let mut numbering = Rng::derive(setup.seed, Stream::Numbering, 0);
    let mut player_ids: Vec<u32> = (1..=entrants as u32).collect();
    numbering.shuffle(&mut player_ids);
    let mut team_ids: Vec<u32> = (1..=setup.teams.len() as u32).collect();
    numbering.shuffle(&mut team_ids);
    let team_count = setup.teams.len();
    let mut seats = Vec::with_capacity(entrants);
    for (team_index, members) in setup.teams.iter().enumerate() {
        let group = (team_index + setup.spawn_rotation as usize) % team_count;
        let spawns = &map.spawn_groups[group];
        if spawns.len() != members.len() {
            return Err(SetupError::Teams("出生位轮换只能在人数相同的队伍之间进行".into()));
        }
        for (entrant, spawn) in members.iter().zip(spawns) {
            seats.push(Seat {
                player: player_ids[*entrant],
                team: team_ids[team_index],
                entrant: *entrant,
                spawn: *spawn,
            });
        }
    }
    seats.sort_by_key(|seat| seat.player);
    Ok(seats)
}

pub(crate) fn new_player(rules: &Rules, id: u32, team: u32, entrant: usize, side: usize) -> Player {
    Player {
        id,
        team,
        entrant,
        energy: rules.game.start_energy,
        income: 0,
        brownout: false,
        core_alive: true,
        eliminated: false,
        doctrine: None,
        pulse: None,
        repair_ready_ms: 0,
        route_credit: rules.movement.route_credit_cap as i32,
        rejected: Vec::new(),
        events: Vec::new(),
        damage: BTreeMap::new(),
        inbox: Vec::new(),
        terrain_sent: BitGrid::new(side),
    }
}

pub(crate) fn new_team(id: u32, players: &[Player], grid: Grid) -> Team {
    let side = grid.side as usize;
    Team {
        id,
        members: players.iter().filter(|player| player.team == id).map(|player| player.id).collect(),
        vp: 0,
        vp_fraction: 0,
        eliminated_tick: None,
        worth_at_elimination: 0,
        visible: BitGrid::new(side),
        explored: BitGrid::new(side),
        explored_tick: vec![u32::MAX; grid.cells()],
        memory: BTreeMap::new(),
    }
}

pub(crate) struct Layout {
    pub seed: u64,
    pub map: MapInfo,
    pub grid: Grid,
    pub terrain: Vec<Terrain>,
    pub high: Vec<bool>,
    pub ores: Vec<Ore>,
    pub hubs: Vec<Point>,
    pub hub_worth: Vec<u32>,
    pub vp_goal: u32,
    pub max_time_ms: u32,
}

impl World {
    pub fn new(rules: Rules, setup: &MatchSetup) -> Result<World, SetupError> {
        check_features(&rules)?;
        check_teams(&rules, &setup.teams)?;
        let team_sizes: Vec<u32> = setup.teams.iter().map(|members| members.len() as u32).collect();
        let map = generate(&rules, setup.seed, &team_sizes).map_err(SetupError::Map)?;
        let seats = assign_seats(setup, &map)?;
        let grid = map.grid();
        let players: Vec<Player> = seats
            .iter()
            .map(|seat| new_player(&rules, seat.player, seat.team, seat.entrant, grid.side as usize))
            .collect();
        let teams = (1..=setup.teams.len() as u32).map(|team| new_team(team, &players, grid)).collect();
        let ore_half = rules.structures[StructureKind::Extractor].half_extent();
        let ores = map
            .ores
            .iter()
            .map(|ore| Ore {
                center: ore.center,
                half: ore_half,
                reserve: ore.reserve,
                high: block_height(grid, &map.high, ore.center, ore_half) == Some(true),
                seen_by: 0,
            })
            .collect();
        let hub_worth = hub_worth(&rules, grid, &map.high, &map.hubs);
        let kind = if map.style.is_open(&rules) { "open" } else { "choke" };
        let layout = Layout {
            seed: setup.seed,
            map: MapInfo {
                label: map.style.label(&rules),
                kind: rules.map.natural_terrain.then(|| kind.into()),
                retries: map.retries,
                generator_version: if rules.map.natural_terrain {
                    NATURAL_VERSION
                } else if rules.map.paired_duel && players.len() == 2 {
                    GENERATOR_VERSION
                } else {
                    "2.1"
                },
                ramp_cells: map.ramp_cells.clone(),
                ford_cells: map.ford_cells.clone(),
            },
            grid,
            terrain: map.terrain.clone(),
            high: map.high.clone(),
            ores,
            hubs: map.hubs.clone(),
            vp_goal: rules.vp_goal(hub_worth.iter().sum(), setup.teams.len() as u32).unwrap_or(u32::MAX),
            hub_worth,
            max_time_ms: rules.max_time_ms_for(seats.len() as u32).unwrap_or(u32::MAX),
        };
        let mut world = World::assemble(rules, layout, players, teams);
        for seat in &seats {
            let id = world.ids.draw();
            let core = world.new_structure(id, StructureKind::Core, seat.player, seat.spawn);
            world.insert_structure(core);
        }
        let bridges = map.bridges.iter().map(|at| (StructureKind::Bridge, *at));
        for (kind, at) in bridges.chain(map.facilities.iter().copied()) {
            let id = world.ids.draw();
            let landmark = world.new_structure(id, kind, 0, at);
            world.insert_structure(landmark);
        }
        crate::mechanisms::garrison::populate(&mut world);
        world.finish_setup();
        Ok(world)
    }

    pub(crate) fn assemble(rules: Rules, layout: Layout, players: Vec<Player>, teams: Vec<Team>) -> World {
        let grid = layout.grid;
        let radii = rules.unit_radii();
        let pass = empty_passability(&rules, grid, &layout.terrain);
        let lines = rules.vision.rock_blocks.then(|| sightlines(&rules, grid, &layout.terrain, &layout.high));
        let extent = grid.extent();
        let mut high = BitGrid::new(grid.side as usize);
        for (cell, raised) in layout.high.iter().enumerate() {
            if *raised {
                high.set(cell);
            }
        }
        World {
            map: layout.map,
            seed: layout.seed,
            grid,
            terrain: layout.terrain,
            high,
            ores: layout.ores,
            hubs: layout.hubs,
            hub_worth: layout.hub_worth,
            final_hub: None,
            wrecks: Vec::new(),
            strikes: Vec::new(),
            vp_goal: layout.vp_goal,
            max_time_ms: layout.max_time_ms,
            storms: storm::schedule(&rules, layout.seed),
            tick: 1,
            players,
            teams,
            structures: Vec::new(),
            units: Vec::new(),
            outcome: None,
            pass,
            lines,
            views: BTreeMap::new(),
            router: Router::new(grid),
            ids: IdPool::new(Rng::derive(layout.seed, Stream::EntityId, 0)),
            components: Vec::new(),
            grid_dirty: true,
            index: Index {
                units: SpatialHash::new(extent, BUCKET),
                structures: SpatialHash::new(extent, BUCKET),
                structures_dirty: true,
                entries: Vec::new(),
            },
            scratch: Scratch::default(),
            largest_radius: radii.last().copied().unwrap_or(0) as i32,
            largest_half: rules.largest_structure_half(),
            largest_vision: rules.largest_vision() as i32,
            rules,
        }
    }

    pub(crate) fn finish_setup(&mut self) {
        self.final_hub = crate::mechanisms::strategy::fair_hub(self);
        self.reveal_start();
        power::recompute(self);
        vision::refresh(self, 1);
        vision::prepare_decision(self, 1);
        self.mark_terrain_sent();
    }

    fn reveal_start(&mut self) {
        let reach = self.rules.map.init_reveal_radius * CELL as u32;
        let hub_half = self.rules.structures[StructureKind::Hubstation].half_extent();
        let grid = self.grid;
        let cores: Vec<(u32, Point)> = self
            .structures
            .iter()
            .filter(|structure| structure.kind == StructureKind::Core)
            .map(|structure| (structure.team, structure.pos))
            .collect();
        for (team, core) in cores {
            vision::stamp_disc(&mut self.teams[team as usize - 1].explored, grid, core, reach);
        }
        let hub_cells: Vec<usize> = self
            .hubs
            .iter()
            .flat_map(|hub| crate::world::footprint(*hub, hub_half).cells().map(move |(i, j)| grid.index(i, j)))
            .collect();
        for team in &mut self.teams {
            for cell in &hub_cells {
                team.explored.set(*cell);
            }
            for cell in 0..grid.cells() {
                if team.explored.get(cell) {
                    team.explored_tick[cell] = 0;
                }
            }
        }
    }

    fn mark_terrain_sent(&mut self) {
        for player in &mut self.players {
            player.terrain_sent.copy_from(&self.teams[player.team as usize - 1].explored);
        }
    }
}

pub(crate) mod seed_text {
    use serde::{Deserialize, Deserializer, Serializer, de};

    pub fn serialize<S: Serializer>(seed: &u64, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&format!("{seed:016x}"))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
        let text = String::deserialize(deserializer)?;
        u64::from_str_radix(&text, 16).map_err(|_| de::Error::custom(format!("种子 {text} 不是十六进制整数")))
    }
}

pub(crate) fn empty_passability(rules: &Rules, grid: Grid, terrain: &[Terrain]) -> Passability {
    let walls: Vec<bool> = terrain.iter().map(|terrain| *terrain == Terrain::Wall).collect();
    let rivers: Vec<bool> = terrain.iter().map(|terrain| *terrain == Terrain::River).collect();
    let mut movers: Vec<Mover> = rules.units.kinds().map(|kind| mover(&rules.units[kind])).collect();
    movers.sort_unstable();
    movers.dedup();
    Passability::new(grid, &walls, &movers).with_rivers(&rivers, river_weight(rules.movement.river_speed_pct))
}

// Why: 规则 5.8：离地图中心最近的 map.hubs_extra 座是中央枢纽，台地上的是台地枢纽。
pub(crate) fn hub_worth(rules: &Rules, grid: Grid, high: &[bool], hubs: &[Point]) -> Vec<u32> {
    let Some(worth) = rules.economy.hub_worth else { return vec![100; hubs.len()] };
    let middle = Point::new(grid.extent() / 2, grid.extent() / 2);
    let mut nearest: Vec<Point> = hubs.to_vec();
    nearest.sort_unstable_by_key(|hub| (hub.d2(middle), hub.y, hub.x));
    nearest.truncate(rules.map.hubs_extra as usize);
    hubs.iter()
        .map(|hub| {
            let (i, j) = hub.cell();
            if nearest.contains(hub) {
                worth.center_pct
            } else if high[grid.index(i, j)] {
                worth.high_pct
            } else {
                100
            }
        })
        .collect()
}

// Why: 规则 14.1：台地边上的断崖不挡视线，高地才看得下去；其余岩壁都挡。
fn sightlines(rules: &Rules, grid: Grid, terrain: &[Terrain], high: &[bool]) -> Sightlines {
    let reach = rules.map.cliff_width as i32;
    let cliff = |cell: usize| {
        let (i, j) = grid.cell(cell);
        (j - reach..=j + reach).any(|y| (i - reach..=i + reach).any(|x| grid.contains(x, y) && high[grid.index(x, y)]))
    };
    let opaque: Vec<bool> =
        terrain.iter().enumerate().map(|(cell, terrain)| *terrain == Terrain::Wall && !cliff(cell)).collect();
    Sightlines::new(grid, &opaque)
}

// Why: 规则 2.4：占地不能一部分高一部分低；高低不一致时返回 None。
pub(crate) fn block_height(grid: Grid, high: &[bool], center: Point, half: i32) -> Option<bool> {
    let rect = crate::world::footprint(center, half);
    let at = |(i, j): (i32, i32)| grid.contains(i, j) && high[grid.index(i, j)];
    let first = at((rect.i0, rect.j0));
    rect.cells().all(|cell| at(cell) == first).then_some(first)
}
