use snw_protocol::{Command, CommandsMsg, InitMsg, StateMsg};

use crate::memory::MapMemory;
use crate::orders::{Narrator, Orders};
use crate::situation::Situation;
use crate::{Bot, Conduct};

pub trait Policy: Send {
    fn start(&mut self, memory: &MapMemory);
    fn decide(&mut self, situation: &mut Situation, orders: &mut Orders);
    fn conduct(&self) -> Vec<Conduct> {
        Vec::new()
    }
}

pub struct Driver<P> {
    policy: P,
    memory: Option<MapMemory>,
    narrator: Narrator,
    sent: Vec<Command>,
}

impl<P: Policy + 'static> Driver<P> {
    pub fn boxed(policy: P) -> Box<dyn Bot> {
        Box::new(Driver { policy, memory: None, narrator: Narrator::default(), sent: Vec::new() })
    }
}

impl<P: Policy> Bot for Driver<P> {
    fn on_init(&mut self, init: &InitMsg) {
        let memory = MapMemory::from_init(init);
        self.policy.start(&memory);
        self.memory = Some(memory);
    }

    fn on_state(&mut self, state: &StateMsg) -> CommandsMsg {
        let Some(memory) = self.memory.as_mut() else {
            return CommandsMsg { tick: state.tick, ..CommandsMsg::default() };
        };
        memory.update(state);
        let rejected = state
            .rejected
            .iter()
            .filter_map(|rejection| {
                let command = usize::try_from(rejection.index).ok().and_then(|index| self.sent.get(index))?;
                Some((command.clone(), rejection.reason))
            })
            .collect();
        let mut situation = Situation::new(state, memory, rejected);
        let mut orders = Orders::new(state);
        self.policy.decide(&mut situation, &mut orders);
        let message = orders.finish(state.tick, &mut self.narrator, &memory.rules.limits);
        self.sent.clone_from(&message.commands);
        message
    }

    fn conduct(&self) -> Vec<Conduct> {
        self.policy.conduct()
    }
}
