use std::fmt;
use std::io::{self, Write};
use std::thread;
use std::time::{Duration, Instant};

use snw_bots::{Bot, Conduct};
use snw_core::replay::{ReplayHeader, ReplayLine, ReplayResult, ReplayTick, format_checksum, should_checksum};
use snw_core::{MatchSetup, Outcome, Reply, ReplyLimits, SetupError, Submission, World};
use snw_protocol::{
    EngineMessageRef, EntityType, Event, Mark, PROTOCOL_VERSION, Power, Rules, ScriptMessage, StateMsg, StructureKind,
    TimeInfo, UnitKind,
};

use crate::process::{LineEvent, ScriptProcess};

const POLL_INTERVAL: Duration = Duration::from_micros(500);
const CPU_WALL_FACTOR: u64 = 3;

pub enum Agent {
    Builtin(Box<dyn Bot>),
    Script(ScriptProcess),
}

pub struct Entrant {
    pub name: String,
    pub agent: Agent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Timing {
    Wall,
    Cpu,
    Unlimited,
}

#[derive(Clone, Debug)]
pub struct RunOptions {
    pub timing: Timing,
    pub match_id: String,
}

#[derive(Debug)]
pub enum RunError {
    Setup(SetupError),
    Io(io::Error),
}

impl fmt::Display for RunError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            RunError::Setup(error) => write!(f, "{error}"),
            RunError::Io(error) => write!(f, "写回放失败：{error}"),
        }
    }
}

impl std::error::Error for RunError {}

impl From<io::Error> for RunError {
    fn from(error: io::Error) -> RunError {
        RunError::Io(error)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SeatReport {
    pub player: u32,
    pub team: u32,
    pub entrant: usize,
    pub name: String,
    pub commands: u32,
    pub rejected: u32,
    pub timeouts: u32,
    pub crashed: bool,
    pub stderr: Vec<u8>,
    pub thinking: Thinking,
    pub conduct: Vec<Conduct>,
    pub activity: Activity,
    pub home: (i32, i32),
}

// Why: 《数值调优标准》U2、U3 按兵种统计训练花费，S5 数大面积断电；这些只能从每个选手收到的 state 里数。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Activity {
    pub trained: [u32; UnitKind::ALL.len()],
    pub unit_spend: [u32; UnitKind::ALL.len()],
    pub lost_units: [u32; UnitKind::ALL.len()],
    pub lost_structures: [u32; StructureKind::ALL.len()],
    pub outages: u32,
}

const OUTAGE_STRUCTURES: usize = 3;

impl Activity {
    fn record(&mut self, state: &StateMsg, rules: &Rules) {
        let me = state.me.id;
        let mut dark: Vec<u32> = Vec::new();
        for event in &state.events {
            match event {
                Event::Trained { id, paid, .. } => {
                    if let Some(unit) = state.units.iter().find(|unit| unit.id == *id) {
                        self.trained[unit.kind as usize] += 1;
                        self.unit_spend[unit.kind as usize] += paid.unwrap_or(rules.units[unit.kind].cost);
                    }
                }
                Event::Destroyed { owner, entity_type: EntityType::Unit(kind), .. } if *owner == me => {
                    self.lost_units[*kind as usize] += 1;
                }
                Event::Destroyed { owner, entity_type: EntityType::Structure(kind), .. } if *owner == me => {
                    self.lost_structures[*kind as usize] += 1;
                }
                Event::PowerChanged { tick, id, power: Power::Unpowered }
                    if state.structures.iter().any(|structure| structure.id == *id && structure.owner == me) =>
                {
                    dark.push(*tick);
                }
                _ => {}
            }
        }
        dark.sort_unstable();
        self.outages += dark.chunk_by(|a, b| a == b).filter(|same| same.len() >= OUTAGE_STRUCTURES).count() as u32;
    }

    pub fn merge(&mut self, other: &Activity) {
        for (total, cost) in self.unit_spend.iter_mut().zip(other.unit_spend) {
            *total += cost;
        }
        for (total, count) in self.trained.iter_mut().zip(other.trained) {
            *total += count;
        }
        for (total, count) in self.lost_units.iter_mut().zip(other.lost_units) {
            *total += count;
        }
        for (total, count) in self.lost_structures.iter_mut().zip(other.lost_structures) {
            *total += count;
        }
        self.outages += other.outages;
    }

    pub fn unit_value(rules: &Rules, counts: &[u32; UnitKind::ALL.len()]) -> u32 {
        UnitKind::ALL.iter().map(|kind| counts[*kind as usize] * rules.units[*kind].cost).sum()
    }

    pub fn structure_value(&self, rules: &Rules) -> u32 {
        StructureKind::ALL
            .iter()
            .map(|kind| self.lost_structures[*kind as usize] * rules.structures[*kind].cost.unwrap_or(0))
            .sum()
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Thinking {
    pub decisions: u32,
    pub total_ns: u64,
    pub longest_ns: u64,
}

impl Thinking {
    fn record(&mut self, elapsed_ns: u64) {
        self.decisions += 1;
        self.total_ns += elapsed_ns;
        self.longest_ns = self.longest_ns.max(elapsed_ns);
    }

    pub fn merge(&mut self, other: Thinking) {
        self.decisions += other.decisions;
        self.total_ns += other.total_ns;
        self.longest_ns = self.longest_ns.max(other.longest_ns);
    }

    pub fn average_ns(&self) -> u64 {
        self.total_ns / u64::from(self.decisions.max(1))
    }
}

#[derive(Clone, Debug)]
pub struct MatchReport {
    pub outcome: Outcome,
    pub seats: Vec<SeatReport>,
    pub map_label: String,
    pub map_retries: u32,
    pub extent: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Status {
    Active,
    Late,
    Gone,
    Finished,
}

struct Started {
    wall: Instant,
    cpu: Option<u64>,
}

struct Seat {
    player: u32,
    entrant: usize,
    name: String,
    agent: Option<Agent>,
    status: Status,
    reserve_us: u64,
    last_ms: u32,
    timeouts: u32,
    commands: u32,
    rejected: u32,
    started: Option<Started>,
    stderr: Vec<u8>,
    thinking: Thinking,
    conduct: Vec<Conduct>,
    activity: Activity,
    home: (i32, i32),
}

impl Seat {
    fn script(&mut self) -> Option<&mut ScriptProcess> {
        match self.agent.as_mut() {
            Some(Agent::Script(process)) => Some(process),
            _ => None,
        }
    }

    fn send(&mut self, line: &str) {
        let delivered = self.script().map(|process| process.send(line).is_ok());
        if delivered == Some(false) {
            self.status = Status::Gone;
        }
    }

    fn start_clock(&mut self) {
        let cpu = self.script().and_then(|process| process.cpu_micros());
        self.started = Some(Started { wall: Instant::now(), cpu });
    }

    fn elapsed_us(&mut self, timing: Timing) -> (u64, u64) {
        let Some(started) = self.started.as_ref() else {
            return (0, 0);
        };
        let wall = started.wall.elapsed().as_micros() as u64;
        let start_cpu = started.cpu;
        let cpu = match (timing, start_cpu) {
            (Timing::Cpu, Some(before)) => {
                self.script().and_then(|process| process.cpu_micros()).map(|now| now.saturating_sub(before))
            }
            _ => None,
        };
        (cpu.unwrap_or(wall), wall)
    }

    fn time_info(&self) -> TimeInfo {
        TimeInfo { reserve_ms: (self.reserve_us / 1000) as u32, last_ms: self.last_ms, timeouts: self.timeouts }
    }

    fn finish(&mut self, grace: Duration) {
        match self.agent.take() {
            Some(Agent::Script(process)) => self.stderr = process.finish(grace),
            Some(Agent::Builtin(bot)) => self.conduct = bot.conduct(),
            None => {}
        }
        if self.status != Status::Gone {
            self.status = Status::Finished;
        }
    }
}

struct Collected {
    replies: Vec<Option<Reply>>,
    timed_out: Vec<u32>,
}

pub struct Runner<'a> {
    world: World,
    setup: MatchSetup,
    seats: Vec<Seat>,
    options: RunOptions,
    replay: Option<&'a mut dyn Write>,
}

fn home_of(world: &World, player: u32) -> (i32, i32) {
    world
        .structures
        .iter()
        .find(|structure| structure.owner == player && structure.kind == StructureKind::Core)
        .map_or((0, 0), |core| (core.pos.x, core.pos.y))
}

impl<'a> Runner<'a> {
    pub fn new(
        rules: Rules,
        setup: &MatchSetup,
        entrants: Vec<Entrant>,
        options: RunOptions,
        replay: Option<&'a mut dyn Write>,
    ) -> Result<Runner<'a>, RunError> {
        let world = World::new(rules, setup).map_err(RunError::Setup)?;
        let reserve_us = u64::from(world.rules.limits.reserve_ms) * 1000;
        let mut seats: Vec<Seat> = entrants
            .into_iter()
            .enumerate()
            .map(|(entrant, Entrant { name, agent })| Seat {
                player: world.player_of_entrant(entrant),
                home: home_of(&world, world.player_of_entrant(entrant)),
                entrant,
                name,
                agent: Some(agent),
                status: Status::Active,
                reserve_us,
                last_ms: 0,
                timeouts: 0,
                commands: 0,
                rejected: 0,
                started: None,
                stderr: Vec::new(),
                thinking: Thinking::default(),
                conduct: Vec::new(),
                activity: Activity::default(),
            })
            .collect();
        seats.sort_by_key(|seat| seat.player);
        Ok(Runner { world, setup: setup.clone(), seats, options, replay })
    }

    pub fn last_tick(&self) -> u32 {
        self.world.last_tick()
    }

    pub fn run(mut self) -> Result<MatchReport, RunError> {
        self.write_header()?;
        self.start_scripts();
        while !self.world.is_over() {
            self.play_decision()?;
        }
        let outcome = self.world.outcome.clone().ok_or_else(|| io::Error::other("对局没有结果"))?;
        self.write_line(&ReplayLine::Result(ReplayResult::from(&outcome)))?;
        let grace = Duration::from_millis(u64::from(self.world.rules.limits.exit_ms));
        for index in 0..self.seats.len() {
            self.send_end(index, grace);
        }
        Ok(self.report(outcome))
    }

    fn report(self, outcome: Outcome) -> MatchReport {
        let seats = self
            .seats
            .into_iter()
            .map(|seat| SeatReport {
                player: seat.player,
                team: self.world.player(seat.player).team,
                entrant: seat.entrant,
                name: seat.name,
                commands: seat.commands,
                rejected: seat.rejected,
                timeouts: seat.timeouts,
                crashed: seat.status == Status::Gone,
                stderr: seat.stderr,
                thinking: seat.thinking,
                conduct: seat.conduct,
                activity: seat.activity,
                home: seat.home,
            })
            .collect();
        MatchReport {
            outcome,
            seats,
            map_label: self.world.map.label.clone(),
            map_retries: self.world.map.retries,
            extent: self.world.grid.extent(),
        }
    }

    fn write_line(&mut self, line: &ReplayLine) -> io::Result<()> {
        if let Some(out) = self.replay.as_mut() {
            serde_json::to_writer(&mut **out, line).map_err(io::Error::other)?;
            out.write_all(b"\n")?;
        }
        Ok(())
    }

    fn write_header(&mut self) -> io::Result<()> {
        let mut entrants: Vec<(usize, String)> =
            self.seats.iter().map(|seat| (self.world.player(seat.player).entrant, seat.name.clone())).collect();
        entrants.sort();
        let header = ReplayHeader {
            rules_version: self.world.rules.rules_version.clone(),
            protocol_version: PROTOCOL_VERSION.into(),
            generator_version: self.world.map.generator_version.into(),
            setup: self.setup.clone(),
            entrants: entrants.into_iter().map(|(_, name)| name).collect(),
            rules: self.world.rules.clone(),
        };
        self.write_line(&ReplayLine::Header(Box::new(header)))
    }

    fn start_scripts(&mut self) {
        let match_id = self.options.match_id.clone();
        for seat in &mut self.seats {
            let init = self.world.init_view(seat.player, &match_id);
            match seat.agent.as_mut() {
                Some(Agent::Builtin(bot)) => bot.on_init(&init),
                Some(Agent::Script(_)) => {
                    let line = serde_json::to_string(&EngineMessageRef::Init(&init)).unwrap_or_default();
                    seat.send(&line);
                    seat.start_clock();
                }
                None => {}
            }
        }
        let limit_us = u64::from(self.world.rules.limits.init_ms) * 1000;
        let timing = self.options.timing;
        let mut pending: Vec<usize> = (0..self.seats.len())
            .filter(|index| self.seats[*index].started.is_some() && self.seats[*index].status == Status::Active)
            .collect();
        while !pending.is_empty() {
            pending.retain(|index| {
                let seat = &mut self.seats[*index];
                let event = seat.script().and_then(|process| process.try_line());
                if let Some(event) = event {
                    let ready = matches!(&event, LineEvent::Line(text)
                        if matches!(serde_json::from_str::<ScriptMessage>(text), Ok(ScriptMessage::Ready)));
                    if !ready {
                        seat.status = Status::Gone;
                    }
                    seat.started = None;
                    return false;
                }
                let (used, wall) = seat.elapsed_us(timing);
                if exceeded(timing, used, wall, limit_us) {
                    seat.status = Status::Gone;
                    seat.started = None;
                    return false;
                }
                true
            });
            if !pending.is_empty() {
                thread::sleep(POLL_INTERVAL);
            }
        }
    }

    fn play_decision(&mut self) -> Result<(), RunError> {
        let tick = self.world.tick;
        let decision = self.world.decision_number();
        self.resume_late_seats();
        let limits = self.world.rules.limits.clone();
        let bounds = ReplyLimits { limits: &limits, extent: self.world.grid.extent() };
        let mut collected = Collected { replies: (0..self.seats.len()).map(|_| None).collect(), timed_out: Vec::new() };
        let mut pending = Vec::new();
        let mut builtin_states = Vec::new();
        for index in 0..self.seats.len() {
            let seat = &self.seats[index];
            let player = seat.player;
            if self.world.player(player).eliminated {
                continue;
            }
            if seat.status == Status::Late {
                collected.timed_out.push(player);
                continue;
            }
            if seat.status != Status::Active {
                continue;
            }
            let delivery = self.world.take_delivery(player);
            let state = self.world.state_view(player, delivery, seat.time_info());
            let seat = &mut self.seats[index];
            seat.activity.record(&state, &self.world.rules);
            match seat.agent.as_ref() {
                Some(Agent::Script(_)) => {
                    let line = serde_json::to_string(&EngineMessageRef::State(&state)).unwrap_or_default();
                    seat.send(&line);
                    if seat.status == Status::Active {
                        seat.start_clock();
                        pending.push(index);
                    }
                }
                Some(Agent::Builtin(_)) => builtin_states.push((index, state)),
                None => {}
            }
        }
        for (index, state) in builtin_states {
            let seat = &mut self.seats[index];
            if let Some(Agent::Builtin(bot)) = seat.agent.as_mut() {
                let started = Instant::now();
                let message = bot.on_state(&state);
                seat.thinking.record(started.elapsed().as_nanos() as u64);
                collected.replies[index] = Some(Reply::from_message(message, tick, bounds));
            }
        }
        self.collect_scripts(&mut pending, tick, bounds, &mut collected);
        self.advance(tick, decision, collected)
    }

    fn resume_late_seats(&mut self) {
        for seat in self.seats.iter_mut().filter(|seat| seat.status == Status::Late) {
            match seat.script().and_then(|process| process.try_line()) {
                Some(LineEvent::Closed) => seat.status = Status::Gone,
                Some(_) => seat.status = Status::Active,
                None => {}
            }
        }
    }

    fn collect_scripts(&mut self, pending: &mut Vec<usize>, tick: u32, bounds: ReplyLimits, collected: &mut Collected) {
        let timing = self.options.timing;
        let decision_us = u64::from(bounds.limits.decision_ms) * 1000;
        while !pending.is_empty() {
            pending.retain(|index| {
                let seat = &mut self.seats[*index];
                let event = seat.script().and_then(|process| process.try_line());
                let (used, wall) = seat.elapsed_us(timing);
                if let Some(event) = event {
                    seat.started = None;
                    seat.thinking.record(used * 1000);
                    seat.last_ms = (used / 1000) as u32;
                    seat.reserve_us = seat.reserve_us.saturating_sub(used.saturating_sub(decision_us));
                    collected.replies[*index] = match event {
                        LineEvent::Line(text) => Some(Reply::parse(&text, tick, bounds)),
                        LineEvent::Oversize | LineEvent::NotText => {
                            Some(Reply { submission: Submission::Void, ..Reply::default() })
                        }
                        LineEvent::Closed => {
                            seat.status = Status::Gone;
                            None
                        }
                    };
                    return false;
                }
                if exceeded(timing, used, wall, decision_us + seat.reserve_us) {
                    seat.started = None;
                    seat.reserve_us = 0;
                    seat.status = Status::Late;
                    collected.timed_out.push(seat.player);
                    return false;
                }
                true
            });
            if !pending.is_empty() {
                thread::sleep(POLL_INTERVAL);
            }
        }
    }

    fn advance(&mut self, tick: u32, decision: u32, collected: Collected) -> Result<(), RunError> {
        let mut submissions = vec![Submission::Silent; self.world.players.len()];
        let mut memos: Vec<(u32, String)> = Vec::new();
        let mut marks: Vec<(u32, Vec<Mark>)> = Vec::new();
        for (index, reply) in collected.replies.into_iter().enumerate() {
            let Some(reply) = reply else {
                continue;
            };
            let player = self.seats[index].player;
            if let Submission::Commands { slots, .. } = &reply.submission {
                self.seats[index].commands += slots.len() as u32;
            }
            if let Some(memo) = reply.memo {
                memos.push((player, memo));
            }
            if let Some(list) = reply.marks {
                marks.push((player, list));
            }
            submissions[player as usize - 1] = reply.submission;
        }
        for player in &collected.timed_out {
            if let Some(seat) = self.seats.iter_mut().find(|seat| seat.player == *player) {
                seat.timeouts += 1;
            }
        }
        self.world.run_decision(&submissions);
        for seat in &mut self.seats {
            seat.rejected += self.world.player(seat.player).rejections().len() as u32;
        }
        let over = self.world.is_over();
        let checksum = should_checksum(decision, over).then(|| format_checksum(self.world.checksum()));
        let mut timeouts = collected.timed_out;
        timeouts.sort_unstable();
        self.write_line(&ReplayLine::Tick(ReplayTick { tick, submissions, timeouts, memos, marks, checksum }))?;
        if !over {
            let grace = Duration::from_millis(u64::from(self.world.rules.limits.exit_ms));
            for index in 0..self.seats.len() {
                if self.world.player(self.seats[index].player).eliminated {
                    self.send_end(index, grace);
                }
            }
        }
        Ok(())
    }

    fn send_end(&mut self, index: usize, grace: Duration) {
        let seat = &mut self.seats[index];
        if seat.status == Status::Finished || seat.agent.is_none() {
            return;
        }
        if let Some(end) = self.world.end_view(seat.player)
            && seat.status != Status::Gone
        {
            let line = serde_json::to_string(&EngineMessageRef::End(&end)).unwrap_or_default();
            seat.send(&line);
        }
        seat.finish(grace);
    }
}

fn exceeded(timing: Timing, used_us: u64, wall_us: u64, limit_us: u64) -> bool {
    match timing {
        Timing::Unlimited => false,
        Timing::Wall => wall_us > limit_us,
        Timing::Cpu => used_us > limit_us || wall_us > limit_us.saturating_mul(CPU_WALL_FACTOR),
    }
}
