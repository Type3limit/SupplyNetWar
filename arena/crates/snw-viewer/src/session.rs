use serde_json::json;
use snw_core::replay::{ReplayHeader, ReplayLine, ReplayResult, ReplayTick, format_checksum};
use snw_core::{Snapshot, World};
use snw_protocol::Mark;

use crate::frame::{Frame, Scratch, Sight, describe, flag};
use crate::layout::{EventRow, NoteRow, ShotRow};
use crate::scene::scene;
use crate::timeline::Timeline;
use crate::track::Tracker;

pub const KEYFRAME_TICKS: u32 = 200;
pub const DEFAULT_BUDGET_BYTES: usize = 256 << 20;

#[derive(Clone, Debug)]
pub struct Replay {
    pub header: ReplayHeader,
    pub ticks: Vec<ReplayTick>,
    pub result: Option<ReplayResult>,
}

impl Replay {
    pub fn parse(text: &str) -> Result<Replay, String> {
        let mut lines = text.lines().enumerate().filter(|(_, line)| !line.trim().is_empty());
        let read = |(number, line): (usize, &str)| {
            serde_json::from_str::<ReplayLine>(line).map_err(|error| format!("回放第 {} 行：{error}", number + 1))
        };
        let header = match lines.next().map(read).transpose()? {
            Some(ReplayLine::Header(header)) => *header,
            _ => return Err("回放的第一行应是开局信息".into()),
        };
        let decision_ticks = header.rules.game.decision_ticks;
        let players = header.entrants.len();
        let (mut ticks, mut result) = (Vec::new(), None);
        for entry in lines {
            match read(entry)? {
                ReplayLine::Tick(line) => {
                    let expected = 1 + ticks.len() as u32 * decision_ticks;
                    if line.tick != expected {
                        return Err(format!("回放应是 tick {expected}，读到 tick {}", line.tick));
                    }
                    if line.submissions.len() != players {
                        return Err(format!(
                            "tick {} 应有 {players} 份提交，读到 {} 份",
                            line.tick,
                            line.submissions.len()
                        ));
                    }
                    ticks.push(line);
                }
                ReplayLine::Result(line) => result = Some(line),
                ReplayLine::Header(_) => return Err("回放里有第二个开局信息".into()),
            }
        }
        Ok(Replay { header, ticks, result })
    }

    fn line(&self, tick: u32) -> Option<&ReplayTick> {
        let decision_ticks = self.header.rules.game.decision_ticks;
        self.ticks.get(((tick - 1) / decision_ticks) as usize).filter(|line| line.tick == tick)
    }

    fn last_tick(&self) -> u32 {
        let decision_ticks = self.header.rules.game.decision_ticks;
        match &self.result {
            Some(result) => result.tick,
            None => self.ticks.last().map_or(0, |line| line.tick + decision_ticks - 1),
        }
    }
}

#[derive(Clone, Debug)]
struct Cursor {
    world: World,
    tracker: Tracker,
    frame: u32,
    events: Vec<EventRow>,
    shots: Vec<ShotRow>,
}

impl Cursor {
    fn advance(&mut self, replay: &Replay) -> bool {
        let world = &mut self.world;
        if world.is_over() {
            return false;
        }
        let tick = world.tick;
        if world.is_decision_tick(tick) {
            let Some(line) = replay.line(tick) else {
                return false;
            };
            world.step(&line.submissions);
        } else {
            world.step(&[]);
        }
        world.discard_deliveries();
        self.frame = tick;
        self.tracker.observe(world, &mut self.events, &mut self.shots);
        true
    }
}

struct Keyframe {
    frame: u32,
    snapshot: Snapshot,
    tracker: Tracker,
    events: Vec<EventRow>,
    shots: Vec<ShotRow>,
    bytes: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ScoutState {
    Running,
    Done,
    Failed(String),
}

pub struct Session {
    replay: Replay,
    last_tick: u32,
    keyframes: Vec<Keyframe>,
    keyframe_bytes: usize,
    budget_bytes: usize,
    stride: u32,
    scout: Cursor,
    scout_state: ScoutState,
    verified: u32,
    timeline: Timeline,
    live: Cursor,
    perspective: u32,
    stream: u32,
    first: bool,
    done: bool,
    explored_sent: Vec<u64>,
    scratch: Scratch,
    frame: Frame,
}

impl Session {
    pub fn open(text: &str) -> Result<Session, String> {
        let replay = Replay::parse(text)?;
        let world = World::new(replay.header.rules.clone(), &replay.header.setup)
            .map_err(|error| format!("回放的开局无法重建：{error}"))?;
        let tracker = Tracker::new(&world);
        let timeline = Timeline::new(&world);
        let cursor = Cursor { world, tracker, frame: 0, events: Vec::new(), shots: Vec::new() };
        let mut session = Session {
            last_tick: replay.last_tick(),
            replay,
            keyframes: Vec::new(),
            keyframe_bytes: 0,
            budget_bytes: DEFAULT_BUDGET_BYTES,
            stride: 1,
            scout: cursor.clone(),
            scout_state: ScoutState::Running,
            verified: 0,
            timeline,
            live: cursor,
            perspective: 0,
            stream: 0,
            first: true,
            done: false,
            explored_sent: Vec::new(),
            scratch: Scratch::default(),
            frame: Frame::default(),
        };
        session.keep_keyframe();
        Ok(session)
    }

    pub fn scene(&self) -> String {
        scene(&self.replay, &self.scout.world, self.last_tick)
    }

    pub fn last_tick(&self) -> u32 {
        self.last_tick
    }

    pub fn scouted(&self) -> u32 {
        self.scout.frame
    }

    pub fn scout_state(&self) -> &ScoutState {
        &self.scout_state
    }

    pub fn keyframes(&self) -> (usize, usize) {
        (self.keyframes.len(), self.keyframe_bytes)
    }

    pub fn set_budget(&mut self, bytes: usize) {
        self.budget_bytes = bytes;
        self.thin_keyframes();
    }

    fn keep_keyframe(&mut self) {
        let snapshot = self.scout.world.snapshot();
        let bytes = snapshot.bytes();
        self.keyframes.push(Keyframe {
            frame: self.scout.frame,
            snapshot,
            tracker: self.scout.tracker.clone(),
            events: self.scout.events.clone(),
            shots: self.scout.shots.clone(),
            bytes,
        });
        self.keyframe_bytes += bytes;
        self.thin_keyframes();
    }

    // Why: 快照总量超过上限时从开局往后隔一个删一个，间隔翻倍（《引擎实现说明》8.4）。
    fn thin_keyframes(&mut self) {
        while self.keyframe_bytes > self.budget_bytes && self.keyframes.len() > 2 {
            let mut index = 0;
            self.keyframes.retain(|_| {
                index += 1;
                index % 2 == 1
            });
            self.stride *= 2;
            self.keyframe_bytes = self.keyframes.iter().map(|keyframe| keyframe.bytes).sum();
        }
    }

    pub fn scout(&mut self, budget_ticks: u32) -> &ScoutState {
        for _ in 0..budget_ticks {
            if self.scout_state != ScoutState::Running {
                break;
            }
            if !self.scout.advance(&self.replay) {
                self.finish_scout();
                break;
            }
            let tick = self.scout.frame;
            let world = &self.scout.world;
            let window_closed = world.is_over() || world.is_decision_tick(world.tick);
            if window_closed {
                let decision = tick - (tick - 1) % world.rules.game.decision_ticks;
                if let Some(recorded) = self.replay.line(decision).and_then(|line| line.checksum.as_ref()) {
                    let computed = format_checksum(world.checksum());
                    if *recorded != computed {
                        self.scout_state = ScoutState::Failed(format!(
                            "tick {decision} 的局面校验值不一致：回放里是 {recorded}，重算得到 {computed}"
                        ));
                        break;
                    }
                    self.verified += 1;
                }
            }
            for (player, marks) in self.replay.line(tick).iter().flat_map(|line| &line.marks) {
                self.timeline.highlights.intend(tick, world, *player, marks);
            }
            self.timeline.record(tick, world, &self.scout.events, &self.scout.shots);
            if !world.is_over() && tick.is_multiple_of(KEYFRAME_TICKS * self.stride) {
                self.keep_keyframe();
            }
        }
        &self.scout_state
    }

    fn finish_scout(&mut self) {
        self.timeline.finish();
        let computed = self.scout.world.outcome.as_ref().map(ReplayResult::from);
        self.scout_state = match &self.replay.result {
            Some(recorded) if computed.as_ref() != Some(recorded) => {
                ScoutState::Failed(format!("对局结果不一致：回放里是 {recorded:?}，重算得到 {computed:?}"))
            }
            _ => ScoutState::Done,
        };
    }

    pub fn timeline(&self, samples_from: usize, feed_from: usize, hotspots_from: usize) -> String {
        let (state, error) = match &self.scout_state {
            ScoutState::Running => ("running", None),
            ScoutState::Done => ("done", None),
            ScoutState::Failed(message) => ("failed", Some(message.as_str())),
        };
        let from = samples_from.min(self.timeline.samples.len());
        let feed_from = feed_from.min(self.timeline.feed.len());
        let highlights = &self.timeline.highlights;
        let hotspots_from = hotspots_from.min(highlights.hotspots.len());
        json!({
            "state": state,
            "error": error,
            "scouted": self.scout.frame,
            "verified": self.verified,
            "keyframes": self.keyframes.len(),
            "keyframe_bytes": self.keyframe_bytes,
            "samples_from": from,
            "samples": &self.timeline.samples[from..],
            "markers": &self.timeline.markers,
            "feed_from": feed_from,
            "feed": &self.timeline.feed[feed_from..],
            "hotspots_from": hotspots_from,
            "hotspots": &highlights.hotspots[hotspots_from..],
            "highlights": &highlights.list,
        })
        .to_string()
    }

    pub fn seek(&mut self, target: u32, perspective: u32) -> bool {
        let target = target.min(self.last_tick);
        if target > self.scout.frame && self.scout_state == ScoutState::Running {
            return false;
        }
        let Some(keyframe) = self.keyframes.iter().rev().find(|keyframe| keyframe.frame <= target) else {
            return false;
        };
        self.live.world.restore(&keyframe.snapshot);
        self.live.tracker.clone_from(&keyframe.tracker);
        self.live.frame = keyframe.frame;
        self.live.events.clone_from(&keyframe.events);
        self.live.shots.clone_from(&keyframe.shots);
        while self.live.frame < target && self.live.advance(&self.replay) {}
        self.perspective = if perspective as usize <= self.live.world.teams.len() { perspective } else { 0 };
        self.stream += 1;
        self.first = true;
        self.done = false;
        self.explored_sent.clear();
        true
    }

    pub fn produce(&mut self, out: &mut Vec<u8>, max_frames: u32) -> u32 {
        let mut count = 0;
        while count < max_frames && !self.done {
            self.emit(out);
            count += 1;
            if !self.live.advance(&self.replay) {
                self.done = true;
            }
        }
        count
    }

    fn emit(&mut self, out: &mut Vec<u8>) {
        let first = std::mem::replace(&mut self.first, false);
        let mut frame = std::mem::take(&mut self.frame);
        frame.tick = self.live.frame;
        frame.stream = self.stream;
        frame.flags = (if first { flag::START } else { 0 }) | (if self.live.world.is_over() { flag::OVER } else { 0 });
        let sight =
            Sight { perspective: self.perspective, explored_sent: &mut self.explored_sent, force_explored: first };
        describe(&mut self.live.world, &self.live.tracker, &mut self.scratch, sight, &mut frame);
        frame.events.clone_from(&self.live.events);
        frame.shots.clone_from(&self.live.shots);
        frame.notes = self
            .notes(self.live.frame, first)
            .map(|text| text.bytes().map(|byte| NoteRow { byte }).collect())
            .unwrap_or_default();
        frame.encode(out);
        self.frame = frame;
    }

    fn notes(&self, frame: u32, full: bool) -> Option<String> {
        let decision_ticks = self.replay.header.rules.game.decision_ticks;
        if full {
            let upto = if frame == 0 { 0 } else { ((frame - 1) / decision_ticks + 1) as usize };
            let mut memos: Vec<(u32, &str)> = Vec::new();
            let mut marks: Vec<(u32, &[Mark])> = Vec::new();
            for line in self.replay.ticks.iter().take(upto) {
                for (player, memo) in &line.memos {
                    memos.retain(|(other, _)| other != player);
                    memos.push((*player, memo));
                }
                for (player, list) in &line.marks {
                    marks.retain(|(other, _)| other != player);
                    marks.push((*player, list));
                }
            }
            memos.sort_by_key(|(player, _)| *player);
            marks.sort_by_key(|(player, _)| *player);
            return Some(json!({ "full": true, "memos": memos, "marks": marks }).to_string());
        }
        let line = self.replay.line(frame.max(1)).filter(|line| line.tick == frame)?;
        if line.memos.is_empty() && line.marks.is_empty() {
            return None;
        }
        Some(json!({ "full": false, "memos": line.memos, "marks": line.marks }).to_string())
    }
}
