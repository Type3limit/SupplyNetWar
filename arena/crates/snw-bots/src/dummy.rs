use crate::Bot;
use crate::catalog::{BotInfo, Role};
use crate::driver::{Driver, Policy};
use crate::memory::MapMemory;
use crate::orders::Orders;
use crate::params::Params;
use crate::situation::Situation;

pub const INFO: BotInfo = BotInfo {
    name: "t00_dummy",
    title: "木桩",
    role: Role::Ladder { tier: 0 },
    style: "什么都不做",
    purpose: "确认脚本能跑完一局并拿下核心",
    behavior: "每个决策 tick 回一条空指令。核心会自动开火，这是规则自带的。",
    weakness: "不建造、不训练、不移动，只有核心自动开火。",
    counter: "训练几个步兵走到核心的射程外集结，凑够人数后一起压上去打核心。",
    params: &[],
};

pub struct Dummy;

impl Dummy {
    pub fn boxed(_params: Params) -> Box<dyn Bot> {
        Driver::boxed(Dummy)
    }
}

impl Policy for Dummy {
    fn start(&mut self, _memory: &MapMemory) {}

    fn decide(&mut self, _situation: &mut Situation, _orders: &mut Orders) {}
}
