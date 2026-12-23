use serde_json::{Map, Value};
use snw_protocol::{Command, CommandsMsg, Limits, Mark, Op, Reason, Say};

use crate::tick::{Slot, Submission};
use crate::world::MAX_ENTITY_ID;

const REPLY_FIELDS: [&str; 6] = ["type", "tick", "commands", "say", "memo", "marks"];
const SAY_FIELDS: [&str; 6] = ["signal", "x", "y", "id", "amount", "text"];
const MARK_FIELDS: [&str; 3] = ["x", "y", "label"];

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Reply {
    pub submission: Submission,
    pub memo: Option<String>,
    pub marks: Option<Vec<Mark>>,
}

#[derive(Clone, Copy, Debug)]
pub struct ReplyLimits<'a> {
    pub limits: &'a Limits,
    pub extent: i32,
}

impl Reply {
    fn void() -> Reply {
        Reply { submission: Submission::Void, memo: None, marks: None }
    }

    pub fn parse(line: &str, tick: u32, bounds: ReplyLimits) -> Reply {
        if line.len() > bounds.limits.max_line_bytes as usize {
            return Reply::void();
        }
        let Ok(Value::Object(message)) = serde_json::from_str::<Value>(line) else {
            return Reply::void();
        };
        if message.keys().any(|key| !REPLY_FIELDS.contains(&key.as_str()))
            || message.get("type").and_then(Value::as_str) != Some("commands")
            || message.get("tick").and_then(Value::as_u64) != Some(u64::from(tick))
        {
            return Reply::void();
        }
        let Some(Value::Array(commands)) = message.get("commands") else {
            return Reply::void();
        };
        let say = message.get("say").and_then(parse_say).filter(|say| say_fits(say, bounds));
        Reply {
            submission: Submission::Commands { slots: commands.iter().map(parse_command).collect(), say },
            memo: message.get("memo").and_then(Value::as_str).map(str::to_owned).filter(|memo| memo_fits(memo, bounds)),
            marks: message.get("marks").and_then(parse_marks).filter(|marks| marks_fit(marks, bounds)),
        }
    }

    pub fn from_message(message: CommandsMsg, tick: u32, bounds: ReplyLimits) -> Reply {
        if message.tick != tick {
            return Reply::void();
        }
        let say = message.say.filter(|say| say_fits(say, bounds));
        Reply {
            submission: Submission::from_commands(&message.commands, say),
            memo: message.memo.filter(|memo| memo_fits(memo, bounds)),
            marks: message.marks.filter(|marks| marks_fit(marks, bounds)),
        }
    }
}

struct Fields {
    required: &'static [&'static str],
    optional: &'static [&'static str],
}

const QUEUE: &[&str] = &["queue"];

fn op_fields(op: Op) -> Fields {
    let (required, optional): (&'static [&'static str], &'static [&'static str]) = match op {
        Op::Build => (&["op", "type", "x", "y"], &[]),
        Op::Scrap | Op::Overdrive | Op::Deploy => (&["op", "id"], &[]),
        Op::Train => (&["op", "at", "type"], &[]),
        Op::Move | Op::AttackMove | Op::Patrol => (&["op", "ids", "x", "y"], QUEUE),
        Op::Attack | Op::Follow | Op::Clear | Op::Garrison | Op::Capture | Op::Hack => {
            (&["op", "ids", "target"], QUEUE)
        }
        Op::Hold => (&["op", "ids"], QUEUE),
        Op::Stop => (&["op", "ids"], &[]),
        Op::Stance => (&["op", "ids", "mode"], &[]),
        Op::Cable => (&["op", "a", "b"], &[]),
        Op::Research => (&["op", "doctrine"], &[]),
        Op::Radar => (&["op", "x", "y", "decoy"], &[]),
        Op::Upgrade => (&["op", "at", "branch"], &[]),
        Op::Repair => (&["op", "at", "target"], &[]),
        Op::Give => (&["op", "to", "amount"], &[]),
        Op::Launch => (&["op", "at", "x", "y"], &[]),
    };
    Fields { required, optional }
}

fn parse_command(value: &Value) -> Slot {
    let malformed = |op: Option<&str>, reason: Reason| Slot::Malformed { op: op.map(str::to_owned), reason };
    let Value::Object(fields) = value else {
        return malformed(None, Reason::BadFormat);
    };
    let Some(name) = fields.get("op").and_then(Value::as_str) else {
        return malformed(None, Reason::BadFormat);
    };
    let Some(op) = Op::from_name(name) else {
        return malformed(Some(name), Reason::UnknownOp);
    };
    let expected = op_fields(op);
    let complete = expected.required.iter().all(|key| fields.contains_key(*key));
    let known =
        fields.keys().all(|key| expected.required.contains(&key.as_str()) || expected.optional.contains(&key.as_str()));
    if !complete || !known {
        return malformed(Some(name), Reason::BadFormat);
    }
    match serde_json::from_value::<Command>(value.clone()) {
        Ok(command) => Slot::Command(command),
        Err(_) => malformed(Some(name), Reason::BadFormat),
    }
}

fn has_known_fields(fields: &Map<String, Value>, known: &[&str]) -> bool {
    fields.keys().all(|key| known.contains(&key.as_str()))
}

fn parse_say(value: &Value) -> Option<Say> {
    let Value::Object(fields) = value else {
        return None;
    };
    if !has_known_fields(fields, &SAY_FIELDS) {
        return None;
    }
    serde_json::from_value(value.clone()).ok()
}

fn parse_marks(value: &Value) -> Option<Vec<Mark>> {
    let Value::Array(items) = value else {
        return None;
    };
    let well_formed =
        items.iter().all(|item| matches!(item, Value::Object(fields) if has_known_fields(fields, &MARK_FIELDS)));
    if !well_formed {
        return None;
    }
    serde_json::from_value(value.clone()).ok()
}

fn on_map(x: Option<i32>, y: Option<i32>, extent: i32) -> bool {
    x.is_none_or(|x| (0..=extent).contains(&x)) && y.is_none_or(|y| (0..=extent).contains(&y))
}

fn say_fits(say: &Say, bounds: ReplyLimits) -> bool {
    on_map(say.x, say.y, bounds.extent)
        && say.id.is_none_or(|id| (1..=MAX_ENTITY_ID).contains(&id))
        && say.amount.is_none_or(|amount| amount >= 1)
        && say.text.as_ref().is_none_or(|text| text.len() <= bounds.limits.say_bytes as usize)
}

fn memo_fits(memo: &str, bounds: ReplyLimits) -> bool {
    memo.len() <= bounds.limits.memo_bytes as usize
}

fn marks_fit(marks: &[Mark], bounds: ReplyLimits) -> bool {
    marks.len() <= bounds.limits.max_marks as usize
        && marks.iter().all(|mark| {
            on_map(Some(mark.x), Some(mark.y), bounds.extent)
                && mark.label.as_ref().is_none_or(|label| label.len() <= bounds.limits.mark_label_bytes as usize)
        })
}
