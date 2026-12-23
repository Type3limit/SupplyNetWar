use std::collections::BTreeMap;
use std::mem::size_of;

use snw_geometry::grid::BitGrid;
use snw_geometry::route::Router;
use snw_geometry::spatial::SpatialHash;
use snw_protocol::StructureView;

use crate::setup::empty_passability;
use crate::world::{BUCKET, Component, IdPool, Index, Ore, Outcome, Player, Scratch, Structure, Team, Unit, World};

#[derive(Clone, Debug, PartialEq, Eq)]
struct PackedBits(Vec<(u64, u32)>);

impl PackedBits {
    fn pack(grid: &BitGrid) -> PackedBits {
        let mut runs: Vec<(u64, u32)> = Vec::new();
        for word in grid.words() {
            match runs.last_mut() {
                Some((value, count)) if value == word => *count += 1,
                _ => runs.push((*word, 1)),
            }
        }
        PackedBits(runs)
    }

    fn unpack(&self, side: usize) -> BitGrid {
        let mut grid = BitGrid::new(side);
        let mut words = grid.words_mut().iter_mut();
        for (value, count) in &self.0 {
            for word in words.by_ref().take(*count as usize) {
                *word = *value;
            }
        }
        grid
    }
}

#[derive(Clone, Debug)]
struct TeamPart {
    id: u32,
    members: Vec<u32>,
    vp: u32,
    vp_fraction: u32,
    eliminated_tick: Option<u32>,
    worth_at_elimination: u32,
    visible: PackedBits,
    explored: PackedBits,
    memory: BTreeMap<u32, StructureView>,
}

#[derive(Clone, Debug)]
pub struct Snapshot {
    tick: u32,
    players: Vec<Player>,
    teams: Vec<TeamPart>,
    structures: Vec<Structure>,
    units: Vec<Unit>,
    ores: Vec<Ore>,
    wrecks: Vec<crate::mechanisms::tactics::Wreck>,
    strikes: Vec<crate::mechanisms::strike::Strike>,
    outcome: Option<Outcome>,
    ids: IdPool,
    components: Vec<Component>,
    grid_dirty: bool,
}

impl Snapshot {
    pub fn tick(&self) -> u32 {
        self.tick
    }

    pub fn bytes(&self) -> usize {
        let units: usize = self
            .units
            .iter()
            .map(|unit| {
                size_of::<Unit>()
                    + 4 * (unit.nav.cells.len() + unit.abandoned.len())
                    + size_of_val(unit.nav.lead.as_slice())
                    + 16 * (unit.queue.len() + unit.presses.len())
            })
            .sum();
        let teams: usize = self
            .teams
            .iter()
            .map(|team| {
                size_of::<TeamPart>()
                    + 16 * (team.visible.0.len() + team.explored.0.len())
                    + team.memory.len() * (8 + size_of::<StructureView>())
            })
            .sum();
        units
            + teams
            + self.structures.len() * size_of::<Structure>()
            + self.players.len() * size_of::<Player>()
            + self.ores.len() * size_of::<Ore>()
            + std::mem::size_of_val(self.wrecks.as_slice())
            + std::mem::size_of_val(self.strikes.as_slice())
            + self.ids.bytes()
    }
}

// Why: 解构不写 `..`，World 新增字段时这里编译不过，必须决定它进不进快照（《引擎实现说明》8.4）。
impl World {
    pub fn snapshot(&self) -> Snapshot {
        let World {
            rules: _,
            seed: _,
            map: _,
            grid: _,
            terrain: _,
            high: _,
            ores,
            hubs: _,
            hub_worth: _,
            final_hub: _,
            wrecks,
            strikes,
            vp_goal: _,
            max_time_ms: _,
            storms: _,
            tick,
            players,
            teams,
            structures,
            units,
            outcome,
            pass: _,
            lines: _,
            views: _,
            router: _,
            ids,
            components,
            grid_dirty,
            index: _,
            scratch: _,
            largest_radius: _,
            largest_half: _,
            largest_vision: _,
        } = self;
        Snapshot {
            tick: *tick,
            players: players.iter().map(player_part).collect(),
            teams: teams.iter().map(team_part).collect(),
            structures: structures.clone(),
            units: units.clone(),
            ores: ores.clone(),
            wrecks: wrecks.clone(),
            strikes: strikes.clone(),
            outcome: outcome.clone(),
            ids: ids.clone(),
            components: components.clone(),
            grid_dirty: *grid_dirty,
        }
    }

    pub fn restore(&mut self, snapshot: &Snapshot) {
        let side = self.grid.side as usize;
        let cells = self.grid.cells();
        self.tick = snapshot.tick;
        self.teams = snapshot
            .teams
            .iter()
            .map(|team| {
                let explored = team.explored.unpack(side);
                Team {
                    id: team.id,
                    members: team.members.clone(),
                    vp: team.vp,
                    vp_fraction: team.vp_fraction,
                    eliminated_tick: team.eliminated_tick,
                    worth_at_elimination: team.worth_at_elimination,
                    visible: team.visible.unpack(side),
                    explored_tick: (0..cells).map(|cell| if explored.get(cell) { 0 } else { u32::MAX }).collect(),
                    explored,
                    memory: team.memory.clone(),
                }
            })
            .collect();
        self.players = snapshot
            .players
            .iter()
            .map(|player| Player {
                terrain_sent: self.teams[player.team as usize - 1].explored.clone(),
                ..player.clone()
            })
            .collect();
        self.units = snapshot.units.clone();
        self.ores = snapshot.ores.clone();
        self.wrecks = snapshot.wrecks.clone();
        self.strikes = snapshot.strikes.clone();
        self.outcome = snapshot.outcome.clone();
        self.ids = snapshot.ids.clone();
        self.components = snapshot.components.clone();
        self.grid_dirty = snapshot.grid_dirty;
        self.pass = empty_passability(&self.rules, self.grid, &self.terrain);
        for structure in &snapshot.structures {
            self.mark_ground(structure, true);
        }
        self.structures = snapshot.structures.clone();
        self.pass.clear_newly_blocked();
        self.router = Router::new(self.grid);
        let extent = self.grid.extent();
        self.index = Index {
            units: SpatialHash::new(extent, BUCKET),
            structures: SpatialHash::new(extent, BUCKET),
            structures_dirty: true,
            entries: Vec::new(),
        };
        self.scratch = Scratch::default();
    }

    pub fn discard_deliveries(&mut self) {
        for player in &mut self.players {
            player.events.clear();
            player.damage.clear();
            player.inbox.clear();
        }
    }
}

fn player_part(player: &Player) -> Player {
    let Player {
        id,
        team,
        entrant,
        energy,
        income,
        brownout,
        core_alive,
        eliminated,
        doctrine,
        pulse,
        repair_ready_ms,
        route_credit,
        rejected: _,
        events: _,
        damage: _,
        inbox: _,
        terrain_sent: _,
    } = player;
    Player {
        id: *id,
        team: *team,
        entrant: *entrant,
        energy: *energy,
        income: *income,
        brownout: *brownout,
        core_alive: *core_alive,
        eliminated: *eliminated,
        doctrine: *doctrine,
        pulse: *pulse,
        repair_ready_ms: *repair_ready_ms,
        route_credit: *route_credit,
        rejected: Vec::new(),
        events: Vec::new(),
        damage: BTreeMap::new(),
        inbox: Vec::new(),
        terrain_sent: BitGrid::new(0),
    }
}

fn team_part(team: &Team) -> TeamPart {
    let Team {
        id,
        members,
        vp,
        vp_fraction,
        eliminated_tick,
        worth_at_elimination,
        visible,
        explored,
        explored_tick: _,
        memory,
    } = team;
    TeamPart {
        id: *id,
        members: members.clone(),
        vp: *vp,
        vp_fraction: *vp_fraction,
        eliminated_tick: *eliminated_tick,
        worth_at_elimination: *worth_at_elimination,
        visible: PackedBits::pack(visible),
        explored: PackedBits::pack(explored),
        memory: memory.clone(),
    }
}
