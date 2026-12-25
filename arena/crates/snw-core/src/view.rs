use snw_geometry::grid::BitGrid;
use snw_protocol::{
    Ally, ChannelView, CoreInfo, DeckView, EndMsg, EndReason, Event, Heat, HighRun, InboxMsg, InitMap, InitMsg, Me,
    OreView, PROTOCOL_VERSION, PlayerStatus, PlayerTeam, Point, Power, Progress, StateMsg, Status, StormStatus,
    StructureKind, StructureView, TeamStatus, TerrainRun, TimeInfo, Timers, TrainingView, UnitView,
};

use crate::mechanisms::{facility, storm};
use crate::world::{Structure, Unit, World, team_bit};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Delivery {
    pub events: Vec<Event>,
    pub inbox: Vec<InboxMsg>,
    pub terrain_new: Vec<TerrainRun>,
    pub high_new: Vec<HighRun>,
}

// Why: 《接口手册》4.3：按工地、熄灭、重启、过热、超载、孤岛、在网的顺序取第一个符合的。
fn status(structure: &Structure) -> Status {
    if !structure.built {
        Status::Building
    } else if structure.kind.is_fieldwork() || structure.kind.is_facility() {
        Status::Online
    } else if structure.power == Power::Unpowered {
        Status::Dark
    } else if structure.reboot_ms > 0 {
        Status::Rebooting
    } else if structure.overheat_ms > 0 {
        Status::Overheated
    } else if structure.overdrive_ms > 0 {
        Status::Overdrive
    } else if structure.power == Power::Island {
        Status::Island
    } else {
        Status::Online
    }
}

fn heat(structure: &Structure) -> Heat {
    if structure.overdrive_ms > 0 {
        Heat::Overdrive
    } else if structure.overheat_ms > 0 {
        Heat::Overheated
    } else {
        Heat::Cool
    }
}

fn timers(structure: &Structure) -> Timers {
    let running = |ms: u32| (ms > 0).then_some(ms);
    Timers {
        reboot: running(structure.reboot_ms),
        overdrive: running(structure.overdrive_ms),
        overheat: running(structure.overheat_ms),
        ..Timers::default()
    }
}

pub(crate) fn structure_view(world: &World, structure: &Structure, friendly: bool, seen_ms: u32) -> StructureView {
    let spec = &world.rules.structures[structure.kind];
    let details = friendly && structure.built;
    let storage = spec.storage().filter(|_| details);
    let armed = spec.weapon().is_some() && details;
    StructureView {
        id: structure.id,
        kind: structure.kind,
        owner: structure.owner,
        team: structure.team,
        x: structure.pos.x,
        y: structure.pos.y,
        hp: structure.hp,
        max_hp: world.max_hp(structure),
        upgrade: structure.upgrade,
        emergency_seconds: (details
            && structure.kind == snw_protocol::StructureKind::Hubstation
            && world.rules.tactics.is_some())
        .then_some(structure.emergency_seconds),
        built: structure.built,
        power: structure.power,
        status: status(structure),
        heat: heat(structure),
        visible: true,
        seen_ms,
        comp: structure.component.filter(|_| details).map(|label| label + 1),
        progress: (friendly && !structure.built)
            .then(|| Progress { done: structure.progress_ms, total: spec.build_ms.unwrap_or(0) }),
        attack_cd: armed.then_some(structure.attack_cd),
        target: armed.then_some(structure.assigned),
        charge: storage.map(|_| structure.charge),
        max_charge: storage.map(|storage| storage.max),
        stock: (details && structure.kind == snw_protocol::StructureKind::SupplyStation).then_some(structure.stock),
        // Why: 规则 5.10：充能进度对所有人公开。
        arming: world
            .rules
            .strike
            .filter(|_| structure.kind == StructureKind::Silo && structure.built)
            .map(|strike| Progress { done: structure.arm_ms, total: strike.charge_ms }),
        deck: (structure.kind == StructureKind::Bridge).then(|| world.deck(structure.footprint())).flatten().map(
            |deck| DeckView {
                i: deck.i0 as u32,
                j: deck.j0 as u32,
                w: (deck.i1 - deck.i0 + 1) as u32,
                h: (deck.j1 - deck.j0 + 1) as u32,
            },
        ),
        claim: structure.kind.is_facility().then(|| facility::view(structure)),
        timers: Some(timers(structure)).filter(|timers| details && !timers.is_empty()),
        training: (details && spec.is_trainer()).then(|| {
            structure.training.map(|training| TrainingView {
                kind: training.kind,
                done: training.done_ms,
                total: world.rules.units[training.kind].train_ms,
                waiting: training.waiting,
            })
        }),
    }
}

fn unit_view(world: &World, unit: &Unit, friendly: bool) -> UnitView {
    let spec = &world.rules.units[unit.kind];
    let armed = friendly && spec.weapon().is_some();
    let max_rations = world.max_rations(unit.kind, unit.owner).filter(|_| friendly);
    let max_cargo = spec.cargo.filter(|_| friendly);
    let per_second = (1000 / world.rules.game.tick_ms) as i32;
    UnitView {
        concealed: friendly && unit.concealed,
        flanked: unit.flanked,
        suppressed: unit.suppressed_ms > 0,
        id: unit.id,
        kind: unit.kind,
        owner: unit.owner,
        team: unit.team,
        x: unit.pos.x,
        y: unit.pos.y,
        vx: unit.step.0 * per_second,
        vy: unit.step.1 * per_second,
        hp: unit.hp,
        max_hp: spec.hp,
        starved: world.is_starved(unit),
        channel: unit.channel.map(|channel| ChannelView {
            op: channel.op,
            target: channel.target,
            done: friendly.then_some(channel.done_ms),
            total: friendly.then_some(world.rules.capture.channel_ms),
        }),
        order: friendly.then(|| unit.order.map(|order| order.view())),
        queue: friendly.then(|| unit.queue.iter().map(|order| order.view()).collect()),
        attack_cd: armed.then_some(unit.attack_cd),
        stance: armed.then_some(unit.stance),
        rations: max_rations.map(|_| unit.rations),
        max_rations,
        cargo: max_cargo.map(|_| unit.cargo),
        max_cargo,
    }
}

fn terrain_runs(world: &World, cells: &[(u32, usize)]) -> Vec<TerrainRun> {
    let mut runs: Vec<TerrainRun> = Vec::new();
    let mut previous: Option<(u32, usize)> = None;
    for (tick, cell) in cells {
        let (i, j) = world.grid.cell(*cell);
        let extends = previous.is_some_and(|(last_tick, last_cell)| {
            last_tick == *tick && last_cell + 1 == *cell && world.grid.cell(last_cell).1 == j
        });
        match runs.last_mut() {
            Some(run) if extends => run.cells.push(world.terrain[*cell]),
            _ => runs.push(TerrainRun { i: i as u32, j: j as u32, cells: vec![world.terrain[*cell]] }),
        }
        previous = Some((*tick, *cell));
    }
    runs
}

// Why: 《接口手册》4.7：高地分段只覆盖同一条消息里列出的地形格子，按同样的先后排列。
fn high_runs(world: &World, cells: &[(u32, usize)]) -> Vec<HighRun> {
    let mut runs: Vec<HighRun> = Vec::new();
    let mut previous: Option<(u32, usize)> = None;
    for (tick, cell) in cells.iter().filter(|(_, cell)| world.high.get(*cell)) {
        let (i, j) = world.grid.cell(*cell);
        let extends = previous.is_some_and(|(last_tick, last_cell)| {
            last_tick == *tick && last_cell + 1 == *cell && world.grid.cell(last_cell).1 == j
        });
        match runs.last_mut() {
            Some(run) if extends => run.count += 1,
            _ => runs.push(HighRun { i: i as u32, j: j as u32, count: 1 }),
        }
        previous = Some((*tick, *cell));
    }
    runs
}

fn explored_runs(world: &World, explored: &BitGrid, sent: &BitGrid, ticks: &[u32]) -> (Vec<TerrainRun>, Vec<HighRun>) {
    let mut cells = Vec::new();
    explored.for_each_new(sent, |cell| cells.push((ticks[cell], cell)));
    cells.sort_unstable();
    (terrain_runs(world, &cells), high_runs(world, &cells))
}

impl World {
    pub fn take_delivery(&mut self, player: u32) -> Delivery {
        let index = player as usize - 1;
        let team = self.players[index].team as usize - 1;
        let (terrain_new, high_new) = explored_runs(
            self,
            &self.teams[team].explored,
            &self.players[index].terrain_sent,
            &self.teams[team].explored_tick,
        );
        let (players, teams) = (&mut self.players, &self.teams);
        let player = &mut players[index];
        player.terrain_sent.copy_from(&teams[team].explored);
        let mut events = std::mem::take(&mut player.events);
        let damage = std::mem::take(&mut player.damage);
        events.extend(damage.into_iter().map(|(id, (amount, tick, hit))| Event::Damaged {
            tick,
            id,
            amount,
            hit: Some(hit),
        }));
        events.sort_by_key(Event::tick);
        Delivery { events, inbox: std::mem::take(&mut player.inbox), terrain_new, high_new }
    }

    pub fn init_view(&self, player: u32, match_id: &str) -> InitMsg {
        let me = self.player(player);
        let mut cores: Vec<CoreInfo> = self
            .structures
            .iter()
            .filter(|structure| structure.kind == StructureKind::Core && structure.team == me.team)
            .map(|core| CoreInfo { id: core.id, player: core.owner, x: core.pos.x, y: core.pos.y })
            .collect();
        cores.sort_by_key(|core| core.player);
        let empty = BitGrid::new(self.grid.side as usize);
        let (terrain, high) = explored_runs(self, &me.terrain_sent, &empty, &vec![0; self.grid.cells()]);
        InitMsg {
            protocol_version: PROTOCOL_VERSION.into(),
            match_id: match_id.into(),
            you: player,
            team: me.team,
            players: self.players.iter().map(|player| PlayerTeam { id: player.id, team: player.team }).collect(),
            map: InitMap {
                size: self.grid.side as u32,
                terrain,
                high,
                hubs: self.hubs.iter().map(|hub| Point::new(hub.x, hub.y)).collect(),
                hub_worth: self.rules.economy.hub_worth.map_or_else(Vec::new, |_| self.hub_worth.clone()),
                kind: self.map.kind.clone(),
            },
            cores,
            storms: self.storms.clone(),
            vp_goal: self.vp_goal,
            max_time_ms: self.max_time_ms,
            rules: self.rules.clone(),
        }
    }

    pub fn state_view(&self, player: u32, delivery: Delivery, time: TimeInfo) -> StateMsg {
        let me = self.player(player);
        let team = self.team(me.team);
        let bit = team_bit(me.team);
        let now = self.time_ms();
        let mut structures: Vec<StructureView> = self
            .structures
            .iter()
            .filter(|structure| structure.team == me.team)
            .map(|structure| structure_view(self, structure, true, now))
            .collect();
        structures
            .extend(team.memory.values().map(|view| StructureView { visible: view.seen_ms == now, ..view.clone() }));
        structures.sort_by_key(|view| view.id);
        let units = self
            .units
            .iter()
            .filter(|unit| unit.team == me.team || unit.seen_by & bit != 0)
            .map(|unit| unit_view(self, unit, unit.team == me.team))
            .collect();
        let ores = self
            .ores
            .iter()
            .filter(|ore| ore.seen_by & bit != 0)
            .map(|ore| OreView { x: ore.center.x, y: ore.center.y, reserve: ore.reserve })
            .collect();
        StateMsg {
            occupations: self.occupations(Some(me.team)),
            wrecks: self.visible_wrecks(Some(me.team)),
            strikes: crate::mechanisms::strike::views(self),
            tick: self.tick,
            time_ms: now,
            field: crate::mechanisms::strategy::view(self, player),
            storm: StormStatus {
                active: self.is_storm_tick(self.tick),
                next_change_ms: storm::next_change_ms(self, self.tick),
            },
            me: Me {
                id: player,
                team: me.team,
                energy: me.energy,
                income: me.income,
                upkeep_due: self.upkeep_due(player),
                next_upkeep_ms: self.next_upkeep_ms(),
                brownout: me.brownout,
                doctrine: me.doctrine,
                research: None,
                pop: self.pop(player),
                pop_cap: self.rules.game.pop_cap,
                cables: 0,
            },
            allies: team
                .members
                .iter()
                .filter(|member| **member != player)
                .map(|member| {
                    let ally = self.player(*member);
                    Ally { id: ally.id, energy: ally.energy, brownout: ally.brownout }
                })
                .collect(),
            teams: self
                .teams
                .iter()
                .map(|team| TeamStatus { id: team.id, vp: team.vp, eliminated: team.eliminated_tick.is_some() })
                .collect(),
            players: self
                .players
                .iter()
                .map(|other| PlayerStatus {
                    id: other.id,
                    team: other.team,
                    core_alive: other.core_alive,
                    doctrine: if other.team == me.team { other.doctrine } else { None },
                })
                .collect(),
            structures,
            units,
            cables: Vec::new(),
            ores,
            terrain_new: delivery.terrain_new,
            high_new: delivery.high_new,
            events: delivery.events,
            inbox: delivery.inbox,
            rejected: me.rejected.clone(),
            time,
        }
    }

    pub fn end_view(&self, player: u32) -> Option<EndMsg> {
        let tick_ms = self.rules.game.tick_ms;
        if let Some(outcome) = &self.outcome {
            return Some(EndMsg {
                reason: outcome.reason,
                tick: outcome.tick,
                time_ms: (outcome.tick - 1) * tick_ms,
                winner_team: Some(outcome.winner_team),
                ranking: Some(outcome.ranking.clone()),
                seed: Some(format!("{:016x}", self.seed)),
                map_generator_version: Some(self.map.generator_version.into()),
            });
        }
        let team = self.team(self.player(player).team);
        team.eliminated_tick.map(|tick| EndMsg {
            reason: EndReason::Eliminated,
            tick,
            time_ms: (tick - 1) * tick_ms,
            winner_team: None,
            ranking: None,
            seed: None,
            map_generator_version: None,
        })
    }
}
