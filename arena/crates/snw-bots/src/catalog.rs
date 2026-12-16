use std::fmt::Write as _;

use crate::kernel::Level;
use crate::params::{ParamError, ParamSpec, Params};
use crate::styles::{balanced, expand, hold, raid, rush};
use crate::{Bot, dummy, farmer, random, rusher};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Ladder { tier: u32 },
    Benchmark { code: &'static str, constraint: &'static str },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BotInfo {
    pub name: &'static str,
    pub title: &'static str,
    pub role: Role,
    pub style: &'static str,
    pub purpose: &'static str,
    pub behavior: &'static str,
    pub weakness: &'static str,
    pub counter: &'static str,
    pub params: &'static [ParamSpec],
}

impl BotInfo {
    pub fn tier(&self) -> Option<u32> {
        match self.role {
            Role::Ladder { tier } => Some(tier),
            Role::Benchmark { .. } => None,
        }
    }
}

#[derive(Clone, Copy)]
pub struct BotEntry {
    pub info: BotInfo,
    pub levels: &'static [Level],
    build: fn(Params, Level) -> Box<dyn Bot>,
}

const PLAIN: &[Level] = &[];
const SIMPLE: &[Level] = &[Level::Simple];
const BOTH: &[Level] = &[Level::Full, Level::Simple];

fn dummy(params: Params, _: Level) -> Box<dyn Bot> {
    dummy::Dummy::boxed(params)
}

fn random(params: Params, _: Level) -> Box<dyn Bot> {
    random::RandomBot::boxed(params)
}

fn farmer(params: Params, _: Level) -> Box<dyn Bot> {
    farmer::Farmer::boxed(params)
}

fn rusher(params: Params, _: Level) -> Box<dyn Bot> {
    rusher::Rusher::boxed(params)
}

const CATALOG: [BotEntry; 10] = [
    BotEntry { info: dummy::INFO, levels: PLAIN, build: dummy },
    BotEntry { info: random::INFO, levels: PLAIN, build: random },
    BotEntry { info: farmer::INFO, levels: PLAIN, build: farmer },
    BotEntry { info: rusher::INFO, levels: PLAIN, build: rusher },
    BotEntry { info: hold::TURTLE, levels: SIMPLE, build: hold::turtle },
    BotEntry { info: expand::INFO, levels: SIMPLE, build: expand::build },
    BotEntry { info: balanced::INFO, levels: BOTH, build: balanced::build },
    BotEntry { info: rush::INFO, levels: BOTH, build: rush::build },
    BotEntry { info: hold::INFO, levels: BOTH, build: hold::build },
    BotEntry { info: raid::INFO, levels: BOTH, build: raid::build },
];

pub fn catalog() -> &'static [BotEntry] {
    &CATALOG
}

pub fn find(name: &str) -> Option<&'static BotEntry> {
    CATALOG.iter().find(|entry| entry.info.name == name)
}

impl BotEntry {
    pub fn create(&self, overrides: &[(String, i64)]) -> Result<Box<dyn Bot>, ParamError> {
        self.create_at(overrides, None)
    }

    pub fn create_at(&self, overrides: &[(String, i64)], level: Option<Level>) -> Result<Box<dyn Bot>, ParamError> {
        let level = match level {
            None => self.levels.first().copied().unwrap_or(Level::Simple),
            Some(level) if self.levels.contains(&level) => level,
            Some(level) => return Err(ParamError::Level { bot: self.info.name, level: level.name() }),
        };
        Ok((self.build)(Params::new(self.info.params, overrides)?, level))
    }

    pub fn info_text(&self) -> String {
        let info = &self.info;
        let mut text = String::new();
        match info.role {
            Role::Ladder { tier } => {
                let _ = writeln!(text, "{}（{}，难度 {}）", info.name, info.title, tier);
                let _ = writeln!(text, "打法：{}", info.style);
                let _ = writeln!(text, "用它练什么：{}", info.purpose);
            }
            Role::Benchmark { code, constraint } => {
                let _ = writeln!(text, "{}（{}，流派基准 {}）", info.name, info.title, code);
                let _ = writeln!(text, "一句话描述：{}", info.style);
                let _ = writeln!(text, "用途：{}", info.purpose);
                let _ = writeln!(text, "行为约束：{constraint}");
            }
        }
        let _ = writeln!(text, "思路：{}", info.behavior);
        match self.levels {
            [] => {}
            [only] => {
                let _ = writeln!(text, "内核：{}", level_title(*only));
            }
            [first, rest @ ..] => {
                let others: Vec<String> = rest.iter().map(|level| format!("@{}", level.name())).collect();
                let _ = writeln!(text, "内核：{}，名字后加 {} 换内核", level_title(*first), others.join("、"));
            }
        }
        if info.params.is_empty() {
            let _ = writeln!(text, "参数：无");
        } else {
            let _ = writeln!(text, "参数（用 --param 名字=整数 覆盖）：");
            for spec in info.params {
                let _ = writeln!(
                    text,
                    "  {}：默认 {}，取值 {} 到 {}。{}",
                    spec.name, spec.default, spec.min, spec.max, spec.help
                );
            }
        }
        let _ = writeln!(text, "已知弱点：{}", info.weakness);
        let _ = writeln!(text, "验证弱点的打法：{}", info.counter);
        text
    }
}

fn level_title(level: Level) -> &'static str {
    match level {
        Level::Simple => "简化内核（没有集火、残血后撤和边打边退）",
        Level::Full => "完整内核",
    }
}
