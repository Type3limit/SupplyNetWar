use std::collections::BTreeSet;

use snw_protocol::{Command, CommandsMsg, Limits, Mark, Point, Say, Stance, StateMsg, StructureKind, UnitKind};

use crate::situation::Situation;

fn ids(units: &[u32]) -> Vec<i64> {
    units.iter().map(|id| i64::from(*id)).collect()
}

fn clip(text: &str, bytes: usize) -> String {
    let mut end = text.len().min(bytes);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Orders {
    commands: Vec<Command>,
    pub energy: u32,
    pub pop: u32,
    busy: Vec<u32>,
    steered: BTreeSet<u32>,
    memo: Option<String>,
    marks: Vec<Mark>,
    say: Option<Say>,
}

impl Orders {
    pub fn new(state: &StateMsg) -> Orders {
        Orders { energy: state.me.energy, pop: state.me.pop, ..Orders::default() }
    }

    pub fn commands(&self) -> &[Command] {
        &self.commands
    }

    pub fn say(&mut self, say: Say) {
        self.say = Some(say);
    }

    pub fn len(&self) -> usize {
        self.commands.len()
    }

    pub fn is_empty(&self) -> bool {
        self.commands.is_empty()
    }

    pub fn build(&mut self, situation: &mut Situation, kind: StructureKind, center: Point) -> bool {
        let cost = situation.memory.rules.structures[kind].cost.unwrap_or(u32::MAX);
        if self.energy < cost {
            return false;
        }
        self.energy -= cost;
        situation.reserve(kind, center);
        self.commands.push(Command::Build { kind, x: i64::from(center.x), y: i64::from(center.y) });
        true
    }

    pub fn upgrade(&mut self, at: u32, branch: snw_protocol::Upgrade, cost: u32) {
        self.energy -= cost;
        self.commands.push(Command::Upgrade { at: i64::from(at), branch });
    }

    pub fn train(&mut self, situation: &Situation, at: u32, kind: UnitKind) -> bool {
        let rules = &situation.memory.rules;
        let spec = &rules.units[kind];
        let branch = situation.my_structures().find(|s| s.id == at).and_then(|s| s.upgrade);
        let cost = rules.train_cost(kind, branch);
        if self.energy < cost || self.pop + spec.pop > rules.game.pop_cap || self.busy.contains(&at) {
            return false;
        }
        self.energy -= cost;
        self.pop += spec.pop;
        self.busy.push(at);
        self.commands.push(Command::Train { at: i64::from(at), kind });
        true
    }

    // Why: 一个单位一个决策 tick 只能有一条不排队的指令（《接口手册》5.1），重复的会被拒绝，所以先下的指令优先。
    fn steer(&mut self, units: &[u32], make: impl FnOnce(Vec<i64>) -> Command) {
        let fresh: Vec<u32> = units.iter().copied().filter(|id| !self.steered.contains(id)).collect();
        if fresh.is_empty() {
            return;
        }
        self.steered.extend(fresh.iter().copied());
        self.commands.push(make(ids(&fresh)));
    }

    pub fn steered(&self, unit: u32) -> bool {
        self.steered.contains(&unit)
    }

    pub fn move_to(&mut self, units: &[u32], to: Point) {
        self.steer(units, |ids| Command::Move { ids, x: i64::from(to.x), y: i64::from(to.y), queue: false });
    }

    pub fn attack_move(&mut self, units: &[u32], to: Point) {
        self.steer(units, |ids| Command::AttackMove { ids, x: i64::from(to.x), y: i64::from(to.y), queue: false });
    }

    pub fn patrol(&mut self, units: &[u32], to: Point) {
        self.steer(units, |ids| Command::Patrol { ids, x: i64::from(to.x), y: i64::from(to.y), queue: false });
    }

    pub fn attack(&mut self, units: &[u32], target: u32) {
        self.steer(units, |ids| Command::Attack { ids, target: i64::from(target), queue: false });
    }

    pub fn clear(&mut self, units: &[u32], target: u32) {
        self.steer(units, |ids| Command::Clear { ids, target: i64::from(target), queue: false });
    }

    pub fn garrison(&mut self, units: &[u32], target: u32) {
        self.steer(units, |ids| Command::Garrison { ids, target: i64::from(target), queue: false });
    }

    pub fn capture(&mut self, units: &[u32], target: u32) {
        self.steer(units, |ids| Command::Capture { ids, target: i64::from(target), queue: false });
    }

    pub fn follow(&mut self, units: &[u32], target: u32) {
        let others: Vec<u32> = units.iter().copied().filter(|id| *id != target).collect();
        self.steer(&others, |ids| Command::Follow { ids, target: i64::from(target), queue: false });
    }

    pub fn hold(&mut self, units: &[u32]) {
        self.steer(units, |ids| Command::Hold { ids, queue: false });
    }

    pub fn stop(&mut self, units: &[u32]) {
        self.steer(units, |ids| Command::Stop { ids });
    }

    pub fn stance(&mut self, units: &[u32], mode: Stance) {
        if !units.is_empty() {
            self.commands.push(Command::Stance { ids: ids(units), mode });
        }
    }

    pub fn route(&mut self, unit: u32, points: &[Point], max_queue: usize) {
        let Some((first, rest)) = points.split_first() else {
            return;
        };
        if self.steered.contains(&unit) {
            return;
        }
        self.move_to(&[unit], *first);
        for point in rest.iter().take(max_queue) {
            self.commands.push(Command::Move {
                ids: vec![i64::from(unit)],
                x: i64::from(point.x),
                y: i64::from(point.y),
                queue: true,
            });
        }
    }

    pub fn park(&mut self, unit: u32, at: Point) {
        if self.steered.contains(&unit) {
            return;
        }
        self.move_to(&[unit], at);
        self.commands.push(Command::Hold { ids: vec![i64::from(unit)], queue: true });
    }

    pub fn memo(&mut self, text: String) {
        self.memo = Some(text);
    }

    pub(crate) fn radar(&mut self, at: Point, decoy: bool, cost: u32) {
        self.energy -= cost;
        self.commands.push(Command::Radar { x: i64::from(at.x), y: i64::from(at.y), decoy });
    }

    pub(crate) fn repair(&mut self, at: u32, target: u32, cost: u32) {
        self.energy -= cost;
        self.commands.push(Command::Repair { at: i64::from(at), target: i64::from(target) });
    }

    pub(crate) fn launch(&mut self, at: u32, to: Point, cost: u32) {
        self.energy -= cost;
        self.commands.push(Command::Launch { at: i64::from(at), x: i64::from(to.x), y: i64::from(to.y) });
    }

    pub(crate) fn retain_order(&mut self, id: u32) {
        self.steered.insert(id);
    }

    pub(crate) fn overdrive(&mut self, id: u32) {
        self.commands.push(Command::Overdrive { id: i64::from(id) });
    }

    pub fn mark(&mut self, at: Point, label: &str) {
        self.marks.push(Mark { x: at.x, y: at.y, label: Some(label.to_owned()) });
    }

    pub fn finish(self, tick: u32, narrator: &mut Narrator, limits: &Limits) -> CommandsMsg {
        let (memo, marks) = narrator.tell(self.memo, self.marks, limits);
        CommandsMsg { tick, commands: self.commands, say: self.say, memo, marks }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Narrator {
    memo: Option<String>,
    marks: Vec<Mark>,
}

impl Narrator {
    // Why: 播放器一直显示最近一次的 memo 和标记，只在内容变了时才发，回放文件不会被重复的文字撑大。
    fn tell(&mut self, memo: Option<String>, marks: Vec<Mark>, limits: &Limits) -> (Option<String>, Option<Vec<Mark>>) {
        let memo = memo.map(|text| clip(&text, limits.memo_bytes as usize));
        let marks: Vec<Mark> = marks
            .into_iter()
            .take(limits.max_marks as usize)
            .map(|mark| Mark { label: mark.label.map(|label| clip(&label, limits.mark_label_bytes as usize)), ..mark })
            .collect();
        let memo = memo.filter(|text| self.memo.as_ref() != Some(text));
        if let Some(text) = &memo {
            self.memo = Some(text.clone());
        }
        let marks = (marks != self.marks).then(|| {
            self.marks = marks.clone();
            marks
        });
        (memo, marks)
    }
}
