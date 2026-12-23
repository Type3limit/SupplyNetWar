use serde::{Deserialize, Serialize};
use snw_geometry::grid::{CELL, Grid, Point};
use snw_geometry::slide::touches_blocked;
use snw_protocol::{Rules, Stance, StormSpan, StructureKind, Terrain, UnitKind};

use crate::setup::{
    Layout, SetupError, block_height, check_features, check_teams, hub_worth, new_player, new_team, seed_text,
};
use crate::world::{MAX_ENTITY_ID, MapInfo, Ore, Player, World, footprint, mover};

pub const SCENARIO_LABEL: &str = "scenario";
const HIGH_PLAIN: char = '^';

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scenario {
    #[serde(with = "seed_text")]
    pub seed: u64,
    pub rows: Vec<String>,
    #[serde(default)]
    pub ores: Vec<ScenarioOre>,
    #[serde(default)]
    pub hubs: Vec<ScenarioPoint>,
    pub players: Vec<ScenarioPlayer>,
    #[serde(default)]
    pub structures: Vec<ScenarioStructure>,
    #[serde(default)]
    pub units: Vec<ScenarioUnit>,
    #[serde(default)]
    pub vp_goal: Option<u32>,
    #[serde(default)]
    pub max_time_ms: Option<u32>,
    #[serde(default)]
    pub storms: Option<Vec<StormSpan>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScenarioPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScenarioOre {
    pub x: i32,
    pub y: i32,
    pub reserve: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScenarioPlayer {
    pub team: u32,
    #[serde(default)]
    pub energy: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScenarioStructure {
    #[serde(default)]
    pub id: Option<u32>,
    pub owner: u32,
    pub kind: StructureKind,
    pub x: i32,
    pub y: i32,
    #[serde(default = "built_by_default")]
    pub built: bool,
    #[serde(default)]
    pub hp: Option<u32>,
    #[serde(default)]
    pub progress_ms: u32,
    #[serde(default)]
    pub charge: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScenarioUnit {
    #[serde(default)]
    pub id: Option<u32>,
    pub owner: u32,
    pub kind: UnitKind,
    pub x: i32,
    pub y: i32,
    #[serde(default)]
    pub hp: Option<u32>,
    #[serde(default)]
    pub rations: Option<u32>,
    #[serde(default)]
    pub cargo: u32,
    #[serde(default)]
    pub stance: Option<Stance>,
}

const fn built_by_default() -> bool {
    true
}

fn invalid(problem: String) -> SetupError {
    SetupError::Scenario(problem)
}

struct Rows {
    grid: Grid,
    terrain: Vec<Terrain>,
    high: Vec<bool>,
}

fn read_rows(rows: &[String]) -> Result<Rows, SetupError> {
    let side = rows.len();
    if side == 0 {
        return Err(invalid("rows 不能为空".into()));
    }
    let mut terrain = Vec::with_capacity(side * side);
    let mut high = Vec::with_capacity(side * side);
    for (j, row) in rows.iter().enumerate() {
        let cells: Vec<char> = row.chars().collect();
        if cells.len() != side {
            return Err(invalid(format!("第 {j} 行有 {} 格，地图必须是 {side}×{side} 的正方形", cells.len())));
        }
        for symbol in cells {
            high.push(symbol == HIGH_PLAIN);
            if symbol == HIGH_PLAIN {
                terrain.push(Terrain::Plain);
                continue;
            }
            match Terrain::from_symbol(symbol) {
                Some(Terrain::Ore | Terrain::Hub) => {
                    return Err(invalid(format!("第 {j} 行写了 {symbol}；矿脉和枢纽用 ores 和 hubs 列出")));
                }
                Some(cell) => terrain.push(cell),
                None => return Err(invalid(format!("第 {j} 行有不认识的地形符号 {symbol}"))),
            }
        }
    }
    Ok(Rows { grid: Grid::new(side as i32), terrain, high })
}

fn paint_block(rows: &mut Rows, center: Point, half: i32, kind: Terrain) -> Result<bool, SetupError> {
    let grid = rows.grid;
    let rect = footprint(center, half);
    let aligned = center.x % CELL == 0 && center.y % CELL == 0;
    if !aligned || !grid.contains(rect.i0, rect.j0) || !grid.contains(rect.i1, rect.j1) {
        return Err(invalid(format!("{} 的中心 ({}, {}) 不在格点上或伸出地图", kind.name(), center.x, center.y)));
    }
    let Some(height) = block_height(grid, &rows.high, center, half) else {
        return Err(invalid(format!("{} 的中心 ({}, {}) 盖住的格子高度不一致", kind.name(), center.x, center.y)));
    };
    for (i, j) in rect.cells() {
        let cell = grid.index(i, j);
        if rows.terrain[cell] != Terrain::Plain {
            return Err(invalid(format!("{} 的中心 ({}, {}) 盖住了非平地的格子", kind.name(), center.x, center.y)));
        }
        rows.terrain[cell] = kind;
    }
    Ok(height)
}

fn team_lists(rules: &Rules, players: &[ScenarioPlayer]) -> Result<Vec<Vec<usize>>, SetupError> {
    let count = players.iter().map(|player| player.team).max().unwrap_or(0) as usize;
    let mut teams = vec![Vec::new(); count];
    for (entrant, player) in players.iter().enumerate() {
        if player.team == 0 {
            return Err(invalid("队伍编号从 1 开始".into()));
        }
        teams[player.team as usize - 1].push(entrant);
    }
    check_teams(rules, &teams)?;
    Ok(teams)
}

// Why: a scenario without hubs would otherwise get a goal of 0 and end on its first tick.
fn default_vp_goal(rules: &Rules, hub_pct: u32, teams: u32) -> u32 {
    match hub_pct {
        0 => u32::MAX,
        _ => rules.vp_goal(hub_pct, teams).unwrap_or(u32::MAX),
    }
}

fn check_owner(world: &World, owner: u32) -> Result<(), SetupError> {
    if owner == 0 || owner as usize > world.players.len() {
        return Err(invalid(format!("没有选手 {owner}")));
    }
    Ok(())
}

// Why: 场景可以写明磁暴时间表，机制检验和训练场景要在确定的时刻起磁暴；不写时按种子抽取（规则 10.1）。
fn scenario_storms(rules: &Rules, storms: &[StormSpan]) -> Result<Vec<StormSpan>, SetupError> {
    if !rules.features.storm {
        return Err(invalid("写了磁暴时间表，但规则没有打开磁暴".into()));
    }
    let step = rules.game.tick_ms;
    let mut previous_end = 0;
    for (index, span) in storms.iter().enumerate() {
        let aligned = span.start_ms.is_multiple_of(step) && span.end_ms.is_multiple_of(step);
        if !aligned || span.start_ms >= span.end_ms || span.start_ms < previous_end {
            return Err(invalid(format!(
                "磁暴 {}：开始和结束要是 {step} 毫秒的倍数，开始早于结束，并且不早于上一次的结束",
                index + 1
            )));
        }
        previous_end = span.end_ms;
    }
    Ok(storms.to_vec())
}

impl World {
    pub fn from_scenario(rules: Rules, scenario: &Scenario) -> Result<World, SetupError> {
        check_features(&rules)?;
        let teams = team_lists(&rules, &scenario.players)?;
        let mut rows = read_rows(&scenario.rows)?;
        let grid = rows.grid;
        let ore_half = rules.structures[StructureKind::Extractor].half_extent();
        let hub_half = rules.structures[StructureKind::Hubstation].half_extent();
        let mut ores = Vec::with_capacity(scenario.ores.len());
        for ore in &scenario.ores {
            let center = Point::new(ore.x, ore.y);
            let high = paint_block(&mut rows, center, ore_half, Terrain::Ore)?;
            ores.push(Ore { center, half: ore_half, reserve: ore.reserve, high, seen_by: 0 });
        }
        let hubs: Vec<Point> = scenario.hubs.iter().map(|hub| Point::new(hub.x, hub.y)).collect();
        for hub in &hubs {
            paint_block(&mut rows, *hub, hub_half, Terrain::Hub)?;
        }
        let players: Vec<Player> = scenario
            .players
            .iter()
            .enumerate()
            .map(|(entrant, player)| {
                let mut built = new_player(&rules, entrant as u32 + 1, player.team, entrant, grid.side as usize);
                built.energy = player.energy.unwrap_or(rules.game.start_energy);
                built
            })
            .collect();
        let team_records = (1..=teams.len() as u32).map(|team| new_team(team, &players, grid)).collect();
        let hub_worth = hub_worth(&rules, grid, &rows.high, &hubs);
        let layout = Layout {
            seed: scenario.seed,
            map: MapInfo {
                label: SCENARIO_LABEL.into(),
                retries: 0,
                kind: None,
                generator_version: SCENARIO_LABEL,
                ramp_cells: Vec::new(),
                ford_cells: Vec::new(),
            },
            grid,
            terrain: rows.terrain,
            high: rows.high,
            ores,
            vp_goal: scenario
                .vp_goal
                .unwrap_or_else(|| default_vp_goal(&rules, hub_worth.iter().sum(), teams.len() as u32)),
            max_time_ms: scenario
                .max_time_ms
                .unwrap_or_else(|| rules.max_time_ms_for(players.len() as u32).unwrap_or(u32::MAX)),
            hubs,
            hub_worth,
        };
        let mut world = World::assemble(rules, layout, players, team_records);
        if let Some(storms) = &scenario.storms {
            world.storms = scenario_storms(&world.rules, storms)?;
        }
        world.reserve_scenario_ids(scenario)?;
        for entry in &scenario.structures {
            world.place_scenario_structure(entry)?;
        }
        for entry in &scenario.units {
            world.place_scenario_unit(entry)?;
        }
        world.check_scenario_cores()?;
        world.finish_setup();
        Ok(world)
    }

    fn reserve_scenario_ids(&mut self, scenario: &Scenario) -> Result<(), SetupError> {
        let structures = scenario.structures.iter().filter_map(|entry| entry.id);
        let units = scenario.units.iter().filter_map(|entry| entry.id);
        for id in structures.chain(units) {
            if id == 0 || id > MAX_ENTITY_ID || !self.ids.reserve(id) {
                return Err(invalid(format!("编号 {id} 重复或越界")));
            }
        }
        Ok(())
    }

    fn place_scenario_structure(&mut self, entry: &ScenarioStructure) -> Result<(), SetupError> {
        if entry.kind.is_landmark() && (entry.built || !entry.kind.is_fieldwork()) {
            if entry.owner != 0 || !entry.built || self.rules.structures[entry.kind].size == 0 {
                return Err(invalid("地图障碍物必须为中立成品".into()));
            }
        } else {
            check_owner(self, entry.owner)?;
        }
        let center = Point::new(entry.x, entry.y);
        let spec = &self.rules.structures[entry.kind];
        let rect = footprint(center, spec.half_extent());
        let grid = self.grid;
        let aligned = center.x % CELL == 0 && center.y % CELL == 0;
        let inside = aligned && grid.contains(rect.i0, rect.j0) && grid.contains(rect.i1, rect.j1);
        let on_ground = |(i, j)| self.terrain[grid.index(i, j)] == spec.terrain && !self.pass.is_blocked(i, j);
        let fits = inside
            && self.footprint_height(rect).is_some()
            && match spec.terrain {
                Terrain::River => self.deck(rect).is_some(),
                Terrain::Ore => rect.cells().all(on_ground) && self.ores.iter().any(|ore| ore.center == center),
                Terrain::Hub => rect.cells().all(on_ground) && self.hubs.contains(&center),
                _ => rect.cells().all(on_ground),
            };
        if !fits {
            return Err(invalid(format!("{} 放不到 ({}, {})", entry.kind.name(), entry.x, entry.y)));
        }
        let max_hp = self.structure_max_hp(entry.kind, entry.owner);
        let site_hp = (max_hp * self.rules.network.site_hp_pct / 100).max(1);
        let hp = entry.hp.unwrap_or(if entry.built { max_hp } else { site_hp });
        let charge_limit = spec.storage().map_or(0, |storage| storage.max);
        let build_ms = spec.build_ms.unwrap_or(0);
        let progress_fits = if entry.built { entry.progress_ms == 0 } else { entry.progress_ms < build_ms };
        if hp == 0 || hp > max_hp || entry.charge > charge_limit || !progress_fits {
            return Err(invalid(format!(
                "{} ({}, {}) 的生命值、电量或进度超出范围",
                entry.kind.name(),
                entry.x,
                entry.y
            )));
        }
        let id = entry.id.unwrap_or_else(|| self.ids.draw());
        let structure = crate::world::Structure {
            built: entry.built,
            hp,
            progress_ms: entry.progress_ms,
            charge: entry.charge,
            ..self.new_structure(id, entry.kind, entry.owner, center)
        };
        self.insert_structure(structure);
        Ok(())
    }

    fn place_scenario_unit(&mut self, entry: &ScenarioUnit) -> Result<(), SetupError> {
        check_owner(self, entry.owner)?;
        let center = Point::new(entry.x, entry.y);
        let spec = &self.rules.units[entry.kind];
        let radius = spec.radius as i32;
        let extent = self.grid.extent();
        let inside = (radius..=extent - radius).contains(&center.x) && (radius..=extent - radius).contains(&center.y);
        if !inside || touches_blocked(&self.pass, self.pass.class_of(mover(spec)), center) {
            return Err(invalid(format!("{} 放不到 ({}, {})", entry.kind.name(), entry.x, entry.y)));
        }
        let max_rations = self.max_rations(entry.kind, entry.owner).unwrap_or(0);
        let hp = entry.hp.unwrap_or(spec.hp);
        let rations = entry.rations.unwrap_or(max_rations);
        let cargo_limit = spec.cargo.unwrap_or(0);
        if hp == 0 || hp > spec.hp || rations > max_rations || entry.cargo > cargo_limit {
            return Err(invalid(format!(
                "{} ({}, {}) 的生命值、口粮或货量超出范围",
                entry.kind.name(),
                entry.x,
                entry.y
            )));
        }
        let id = entry.id.unwrap_or_else(|| self.ids.draw());
        let unit = crate::world::Unit {
            hp,
            rations,
            cargo: entry.cargo,
            stance: entry.stance.unwrap_or(Stance::Auto),
            ..self.new_unit(id, entry.kind, entry.owner, center)
        };
        self.insert_unit(unit);
        Ok(())
    }

    fn check_scenario_cores(&mut self) -> Result<(), SetupError> {
        for index in 0..self.players.len() {
            let id = self.players[index].id;
            let has_core = self
                .structures
                .iter()
                .any(|structure| structure.owner == id && structure.kind == StructureKind::Core && structure.built);
            self.players[index].core_alive = has_core;
        }
        let coreless =
            self.teams.iter().find(|team| team.members.iter().all(|member| !self.player(*member).core_alive));
        match coreless {
            Some(team) => Err(invalid(format!("队伍 {} 没有核心，开局就会被淘汰", team.id))),
            None => Ok(()),
        }
    }
}
