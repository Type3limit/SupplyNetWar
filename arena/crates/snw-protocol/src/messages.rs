use serde::de::{self, Deserializer};
use serde::ser::{SerializeTuple, Serializer};
use serde::{Deserialize, Serialize};

use crate::ids::{
    ChannelOp, Doctrine, EndReason, EntityKind, Heat, Op, Power, Reason, Signal, Stance, Status, StructureKind,
    Terrain, UnitKind,
};
use crate::rules::Rules;

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EngineMessageRef<'a> {
    Init(&'a InitMsg),
    State(&'a StateMsg),
    End(&'a EndMsg),
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EngineMessage {
    Init(Box<InitMsg>),
    State(Box<StateMsg>),
    End(EndMsg),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ScriptMessage {
    Ready,
    Commands(CommandsMsg),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Point {
        Point { x, y }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InitMsg {
    pub protocol_version: String,
    pub match_id: String,
    pub you: u32,
    pub team: u32,
    pub players: Vec<PlayerTeam>,
    pub map: InitMap,
    pub cores: Vec<CoreInfo>,
    pub storms: Vec<StormSpan>,
    pub vp_goal: u32,
    pub max_time_ms: u32,
    pub rules: Rules,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerTeam {
    pub id: u32,
    pub team: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InitMap {
    pub size: u32,
    pub terrain: Vec<TerrainRun>,
    pub high: Vec<HighRun>,
    pub hubs: Vec<Point>,
    // 和 hubs 一一对应的分值，普通枢纽是 100；没有分值规则时不写。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hub_worth: Vec<u32>,
    // 开阔图是 open，隘口图是 choke（规则 2.8）；没有自然地形的规则不分这两种，不写。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CoreInfo {
    pub id: u32,
    pub player: u32,
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StormSpan {
    pub start_ms: u32,
    pub end_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerrainRun {
    pub i: u32,
    pub j: u32,
    pub cells: Vec<Terrain>,
}

impl Serialize for TerrainRun {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let text: String = self.cells.iter().map(|cell| cell.symbol()).collect();
        let mut tuple = serializer.serialize_tuple(3)?;
        tuple.serialize_element(&self.i)?;
        tuple.serialize_element(&self.j)?;
        tuple.serialize_element(&text)?;
        tuple.end()
    }
}

impl<'de> Deserialize<'de> for TerrainRun {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let (i, j, text) = <(u32, u32, String)>::deserialize(deserializer)?;
        let cells = text
            .chars()
            .map(|symbol| {
                Terrain::from_symbol(symbol).ok_or_else(|| de::Error::custom(format!("未知的地形字符 {symbol}")))
            })
            .collect::<Result<Vec<_>, _>>()?;
        if cells.is_empty() {
            return Err(de::Error::custom("地形分段不能为空"));
        }
        Ok(TerrainRun { i, j, cells })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HighRun {
    pub i: u32,
    pub j: u32,
    pub count: u32,
}

impl Serialize for HighRun {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        (self.i, self.j, self.count).serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for HighRun {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let (i, j, count) = <(u32, u32, u32)>::deserialize(deserializer)?;
        if count == 0 {
            return Err(de::Error::custom("高地分段不能为空"));
        }
        Ok(HighRun { i, j, count })
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StateMsg {
    pub tick: u32,
    pub time_ms: u32,
    pub storm: StormStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<FieldView>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub occupations: Vec<OccupationView>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub wrecks: Vec<WreckView>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strikes: Vec<StrikeView>,
    pub me: Me,
    pub allies: Vec<Ally>,
    pub teams: Vec<TeamStatus>,
    pub players: Vec<PlayerStatus>,
    pub structures: Vec<StructureView>,
    pub units: Vec<UnitView>,
    pub cables: Vec<CableView>,
    pub ores: Vec<OreView>,
    pub terrain_new: Vec<TerrainRun>,
    pub high_new: Vec<HighRun>,
    pub events: Vec<Event>,
    pub inbox: Vec<InboxMsg>,
    pub rejected: Vec<Rejection>,
    pub time: TimeInfo,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StormStatus {
    pub active: bool,
    pub next_change_ms: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OccupationView {
    pub at: Point,
    pub team: u32,
    pub held_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WreckView {
    pub id: u32,
    pub at: Point,
    pub energy: u32,
    pub rations: u32,
    pub remaining_ms: u32,
    pub recovered_ms: u32,
}

// 桥面盖住的格子：左下角的格子和宽高，车辆从这里过河。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeckView {
    pub i: u32,
    pub j: u32,
    pub w: u32,
    pub h: u32,
}

// 飞行中的导弹，所有人都看得见落点。编号和耐久只在导弹打得下来的规则里有。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StrikeView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u32>,
    pub by: u32,
    pub x: i32,
    pub y: i32,
    pub lands_in_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hp: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reward_pct: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub decisive: bool,
    pub zone: Option<Point>,
    pub starts_in_ms: u32,
    pub remaining_ms: u32,
    pub controller: Option<u32>,
    pub scan: Option<Point>,
    pub decoy: Option<Point>,
    pub contacts: Vec<Point>,
    pub signal_cd_ms: u32,
    pub repair_cd_ms: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Me {
    pub id: u32,
    pub team: u32,
    pub energy: u32,
    pub income: u32,
    pub upkeep_due: u32,
    pub next_upkeep_ms: u32,
    pub brownout: bool,
    pub doctrine: Option<Doctrine>,
    pub research: Option<ResearchView>,
    pub pop: u32,
    pub pop_cap: u32,
    pub cables: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResearchView {
    pub doctrine: Doctrine,
    pub done: u32,
    pub total: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ally {
    pub id: u32,
    pub energy: u32,
    pub brownout: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TeamStatus {
    pub id: u32,
    pub vp: u32,
    pub eliminated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerStatus {
    pub id: u32,
    pub team: u32,
    pub core_alive: bool,
    pub doctrine: Option<Doctrine>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StructureView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upgrade: Option<crate::Upgrade>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emergency_seconds: Option<u32>,
    pub id: u32,
    #[serde(rename = "type")]
    pub kind: StructureKind,
    pub owner: u32,
    pub team: u32,
    pub x: i32,
    pub y: i32,
    pub hp: u32,
    pub max_hp: u32,
    pub built: bool,
    pub power: Power,
    pub status: Status,
    pub heat: Heat,
    pub visible: bool,
    pub seen_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comp: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<Progress>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attack_cd: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "nullable")]
    pub target: Option<Option<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub charge: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_charge: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stock: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arming: Option<Progress>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deck: Option<DeckView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claim: Option<ClaimView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timers: Option<Timers>,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "nullable")]
    pub training: Option<Option<TrainingView>>,
}

// 中立设施现在归哪个选手，哪支队伍正在占、占了多久；0 表示没有。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClaimView {
    pub holder: u32,
    pub claimant: u32,
    pub held_ms: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Progress {
    pub done: u32,
    pub total: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Timers {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reboot: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overdrive: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overheat: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paralysis: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub immunity: Option<u32>,
}

impl Timers {
    pub fn is_empty(&self) -> bool {
        *self == Timers::default()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrainingView {
    #[serde(rename = "type")]
    pub kind: UnitKind,
    pub done: u32,
    pub total: u32,
    pub waiting: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnitView {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub concealed: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub flanked: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub suppressed: bool,
    pub id: u32,
    #[serde(rename = "type")]
    pub kind: UnitKind,
    pub owner: u32,
    pub team: u32,
    pub x: i32,
    pub y: i32,
    pub vx: i32,
    pub vy: i32,
    pub hp: u32,
    pub max_hp: u32,
    pub starved: bool,
    pub channel: Option<ChannelView>,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "nullable")]
    pub order: Option<Option<OrderView>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue: Option<Vec<OrderView>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attack_cd: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stance: Option<Stance>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rations: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_rations: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cargo: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_cargo: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum OrderView {
    Move {
        x: i32,
        y: i32,
    },
    AttackMove {
        x: i32,
        y: i32,
    },
    Patrol {
        x: i32,
        y: i32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_x: Option<i32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_y: Option<i32>,
    },
    Attack {
        target: u32,
    },
    Follow {
        target: u32,
    },
    Hold,
    Garrison {
        target: u32,
    },
    Clear {
        target: u32,
    },
    Sheltered {
        target: u32,
    },
    Capture {
        target: u32,
    },
    Hack {
        target: u32,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelView {
    pub op: ChannelOp,
    pub target: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CableView {
    pub id: u32,
    pub owner: u32,
    pub team: u32,
    pub a: u32,
    pub b: u32,
    pub ax: i32,
    pub ay: i32,
    pub bx: i32,
    pub by: i32,
    pub built: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<Progress>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OreView {
    pub x: i32,
    pub y: i32,
    pub reserve: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EntityType {
    Structure(StructureKind),
    Unit(UnitKind),
    Cable,
}

impl EntityType {
    pub const fn name(self) -> &'static str {
        match self {
            EntityType::Structure(kind) => kind.name(),
            EntityType::Unit(kind) => kind.name(),
            EntityType::Cable => "cable",
        }
    }
}

impl Serialize for EntityType {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.name())
    }
}

impl<'de> Deserialize<'de> for EntityType {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
        if let Some(kind) = StructureKind::from_name(&text) {
            return Ok(EntityType::Structure(kind));
        }
        if let Some(kind) = UnitKind::from_name(&text) {
            return Ok(EntityType::Unit(kind));
        }
        if text == "cable" {
            return Ok(EntityType::Cable);
        }
        Err(de::Error::custom(format!("未知的实体类型 {text}")))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Bearing {
    N,
    Ne,
    E,
    Se,
    S,
    Sw,
    W,
    Nw,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HitSource {
    Weapon,
    Missile,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DamageHit {
    pub kind: EntityKind,
    pub entity_type: EntityType,
    pub x: i32,
    pub y: i32,
    pub hp: u32,
    pub source: HitSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<Bearing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attacker: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    Completed {
        tick: u32,
        id: u32,
    },
    Trained {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        paid: Option<u32>,
        tick: u32,
        id: u32,
        at: u32,
    },
    Destroyed {
        tick: u32,
        id: u32,
        kind: EntityKind,
        entity_type: EntityType,
        owner: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        x: Option<i32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        y: Option<i32>,
    },
    Captured {
        tick: u32,
        id: u32,
        from: u32,
        to: u32,
        x: i32,
        y: i32,
    },
    PowerChanged {
        tick: u32,
        id: u32,
        power: Power,
    },
    Hacked {
        tick: u32,
        id: u32,
        by_player: u32,
    },
    ChannelBroken {
        tick: u32,
        id: u32,
        op: ChannelOp,
    },
    StormStart {
        tick: u32,
    },
    StormEnd {
        tick: u32,
    },
    DoctrineKnown {
        tick: u32,
        player: u32,
        doctrine: Doctrine,
    },
    CableFound {
        tick: u32,
        id: u32,
    },
    Brownout {
        tick: u32,
        active: bool,
    },
    CoreLost {
        tick: u32,
        player: u32,
    },
    TeamEliminated {
        tick: u32,
        team: u32,
    },
    ResearchDone {
        tick: u32,
        doctrine: Doctrine,
    },
    Flanked {
        tick: u32,
        id: u32,
    },
    Launched {
        tick: u32,
        id: u32,
        by: u32,
        x: i32,
        y: i32,
    },
    Struck {
        tick: u32,
        by: u32,
        x: i32,
        y: i32,
    },
    Intercepted {
        tick: u32,
        id: u32,
        by: u32,
        x: i32,
        y: i32,
    },
    Claimed {
        tick: u32,
        id: u32,
        by: u32,
        x: i32,
        y: i32,
    },
    Damaged {
        tick: u32,
        id: u32,
        amount: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hit: Option<DamageHit>,
    },
}

impl Event {
    pub const fn tick(&self) -> u32 {
        match *self {
            Event::Completed { tick, .. }
            | Event::Trained { tick, .. }
            | Event::Destroyed { tick, .. }
            | Event::Captured { tick, .. }
            | Event::PowerChanged { tick, .. }
            | Event::Hacked { tick, .. }
            | Event::ChannelBroken { tick, .. }
            | Event::StormStart { tick }
            | Event::StormEnd { tick }
            | Event::DoctrineKnown { tick, .. }
            | Event::CableFound { tick, .. }
            | Event::Brownout { tick, .. }
            | Event::CoreLost { tick, .. }
            | Event::TeamEliminated { tick, .. }
            | Event::ResearchDone { tick, .. }
            | Event::Flanked { tick, .. }
            | Event::Launched { tick, .. }
            | Event::Struck { tick, .. }
            | Event::Intercepted { tick, .. }
            | Event::Claimed { tick, .. }
            | Event::Damaged { tick, .. } => tick,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InboxMsg {
    pub from: u32,
    pub sent_tick: u32,
    pub signal: Signal,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl InboxMsg {
    pub fn new(from: u32, sent_tick: u32, say: Say) -> InboxMsg {
        InboxMsg {
            from,
            sent_tick,
            signal: say.signal,
            x: say.x,
            y: say.y,
            id: say.id,
            amount: say.amount,
            text: say.text,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Say {
    pub signal: Signal,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rejection {
    pub index: i64,
    pub op: Option<String>,
    pub reason: Reason,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimeInfo {
    pub reserve_ms: u32,
    pub last_ms: u32,
    pub timeouts: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EndMsg {
    pub reason: EndReason,
    pub tick: u32,
    pub time_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "nullable")]
    pub winner_team: Option<Option<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ranking: Option<Vec<RankEntry>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub map_generator_version: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RankEntry {
    pub team: u32,
    pub rank: u32,
    pub vp: u32,
    pub net_worth: u32,
    pub eliminated_ms: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommandsMsg {
    pub tick: u32,
    pub commands: Vec<Command>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub say: Option<Say>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memo: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marks: Option<Vec<Mark>>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Command {
    Build {
        #[serde(rename = "type")]
        kind: StructureKind,
        x: i64,
        y: i64,
    },
    Scrap {
        id: i64,
    },
    Train {
        at: i64,
        #[serde(rename = "type")]
        kind: UnitKind,
    },
    Move {
        ids: Vec<i64>,
        x: i64,
        y: i64,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    AttackMove {
        ids: Vec<i64>,
        x: i64,
        y: i64,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    Patrol {
        ids: Vec<i64>,
        x: i64,
        y: i64,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    Attack {
        ids: Vec<i64>,
        target: i64,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    Follow {
        ids: Vec<i64>,
        target: i64,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    Hold {
        ids: Vec<i64>,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    Stop {
        ids: Vec<i64>,
    },
    Stance {
        ids: Vec<i64>,
        mode: Stance,
    },
    Garrison {
        ids: Vec<i64>,
        target: i64,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    Clear {
        ids: Vec<i64>,
        target: i64,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    Capture {
        ids: Vec<i64>,
        target: i64,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    Hack {
        ids: Vec<i64>,
        target: i64,
        #[serde(default, skip_serializing_if = "is_false")]
        queue: bool,
    },
    Deploy {
        id: i64,
    },
    Overdrive {
        id: i64,
    },
    Cable {
        a: i64,
        b: i64,
    },
    Research {
        doctrine: Doctrine,
    },
    Radar {
        x: i64,
        y: i64,
        decoy: bool,
    },
    Upgrade {
        at: i64,
        branch: crate::Upgrade,
    },
    Repair {
        at: i64,
        target: i64,
    },
    Give {
        to: i64,
        amount: i64,
    },
    Launch {
        at: i64,
        x: i64,
        y: i64,
    },
}

impl Command {
    pub const fn op(&self) -> Op {
        match self {
            Command::Build { .. } => Op::Build,
            Command::Scrap { .. } => Op::Scrap,
            Command::Train { .. } => Op::Train,
            Command::Move { .. } => Op::Move,
            Command::AttackMove { .. } => Op::AttackMove,
            Command::Patrol { .. } => Op::Patrol,
            Command::Attack { .. } => Op::Attack,
            Command::Follow { .. } => Op::Follow,
            Command::Hold { .. } => Op::Hold,
            Command::Stop { .. } => Op::Stop,
            Command::Stance { .. } => Op::Stance,
            Command::Garrison { .. } => Op::Garrison,
            Command::Clear { .. } => Op::Clear,
            Command::Capture { .. } => Op::Capture,
            Command::Hack { .. } => Op::Hack,
            Command::Deploy { .. } => Op::Deploy,
            Command::Overdrive { .. } => Op::Overdrive,
            Command::Cable { .. } => Op::Cable,
            Command::Research { .. } => Op::Research,
            Command::Give { .. } => Op::Give,
            Command::Radar { .. } => Op::Radar,
            Command::Upgrade { .. } => Op::Upgrade,
            Command::Repair { .. } => Op::Repair,
            Command::Launch { .. } => Op::Launch,
        }
    }

    pub fn ids(&self) -> Option<&[i64]> {
        match self {
            Command::Move { ids, .. }
            | Command::AttackMove { ids, .. }
            | Command::Patrol { ids, .. }
            | Command::Attack { ids, .. }
            | Command::Follow { ids, .. }
            | Command::Hold { ids, .. }
            | Command::Stop { ids }
            | Command::Stance { ids, .. }
            | Command::Garrison { ids, .. }
            | Command::Clear { ids, .. }
            | Command::Capture { ids, .. }
            | Command::Hack { ids, .. } => Some(ids),
            _ => None,
        }
    }

    pub const fn queued(&self) -> bool {
        match self {
            Command::Move { queue, .. }
            | Command::AttackMove { queue, .. }
            | Command::Patrol { queue, .. }
            | Command::Attack { queue, .. }
            | Command::Follow { queue, .. }
            | Command::Hold { queue, .. }
            | Command::Garrison { queue, .. }
            | Command::Clear { queue, .. }
            | Command::Capture { queue, .. }
            | Command::Hack { queue, .. } => *queue,
            _ => false,
        }
    }

    pub fn structural_problem(&self) -> Option<Reason> {
        if let Some(ids) = self.ids() {
            let mut sorted = ids.to_vec();
            sorted.sort_unstable();
            sorted.dedup();
            if ids.is_empty() || sorted.len() != ids.len() {
                return Some(Reason::BadFormat);
            }
        }
        match self {
            Command::Build { x, y, .. }
                if x.rem_euclid(i64::from(crate::rules::COORDS_PER_CELL)) != 0
                    || y.rem_euclid(i64::from(crate::rules::COORDS_PER_CELL)) != 0 =>
            {
                Some(Reason::BadFormat)
            }
            Command::Give { amount, .. } if *amount < 1 => Some(Reason::BadFormat),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mark {
    pub x: i32,
    pub y: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

mod nullable {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer, T: Serialize>(value: &Option<Option<T>>, serializer: S) -> Result<S::Ok, S::Error> {
        match value {
            Some(inner) => inner.serialize(serializer),
            None => serializer.serialize_none(),
        }
    }

    pub fn deserialize<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
        deserializer: D,
    ) -> Result<Option<Option<T>>, D::Error> {
        Option::<T>::deserialize(deserializer).map(Some)
    }
}
