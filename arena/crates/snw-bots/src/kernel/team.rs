use snw_protocol::{Point, Say, Signal};

use crate::orders::Orders;
use crate::situation::Situation;

const CALL_GAP_MS: u32 = 10_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Call {
    pub from: u32,
    pub signal: Signal,
    pub at: Point,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Team {
    last_call_ms: Option<u32>,
}

impl Team {
    // Why: 队友每个决策 tick 都会读到信号，同一件事隔一段时间说一次就够了，免得把队友的收件箱刷满。
    pub fn call(&mut self, situation: &Situation, orders: &mut Orders, signal: Signal, at: Point) {
        let now = situation.state.time_ms;
        if situation.memory.mates.len() < 2 || self.last_call_ms.is_some_and(|last| now < last + CALL_GAP_MS) {
            return;
        }
        self.last_call_ms = Some(now);
        orders.say(Say { signal, x: Some(at.x), y: Some(at.y), id: None, amount: None, text: None });
    }

    pub fn heard(situation: &Situation) -> Vec<Call> {
        situation
            .state
            .inbox
            .iter()
            .filter_map(|message| {
                Some(Call { from: message.from, signal: message.signal, at: Point::new(message.x?, message.y?) })
            })
            .collect()
    }
}
