use std::collections::BTreeMap;
use std::fmt;

use serde::de::{self, Deserializer};
use serde::ser::{SerializeMap, Serializer};
use serde::{Deserialize, Serialize};

use crate::ids::{Doctrine, Mobility, Ruleset, StructureKind, Terrain, UnitKind};

fn is_zero(value: &u32) -> bool {
    *value == 0
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TacticsRules {
    pub island_seconds: u32,
    pub island_pct: u32,
    pub occupy_ms: u32,
    pub occupy_radius: u32,
    pub occupy_pct: u32,
    pub recover_ms: u32,
    pub recover_radius: u32,
    pub wreck_ms: u32,
    pub recover_pct: u32,
    pub watch_radius: u32,
    pub cover_radius: u32,
    pub detect_radius: u32,
    pub bonus_ms: u32,
    pub bonus_pct: u32,
    pub accelerate_ms: u32,
    pub final_ms: u32,
    pub upgrade_cost: u32,
    pub relay_bonus: u32,
    pub relay_hp: u32,
    pub reboot_pct: u32,
    pub yield_pct: u32,
    pub reserve_seconds: u32,
    pub reserve_pct: u32,
    pub train_pct: u32,
    pub cost_pct: u32,
    pub cooldown_pct: u32,
    pub impact_pct: u32,
    pub fort_slots: u32,
    pub cover_damage_pct: u32,
    pub station_bonus: u32,
    pub stock_bonus: u32,
}
impl TacticsRules {
    fn valid(self, tick_ms: u32) -> bool {
        let r = self;
        let durations = [r.occupy_ms, r.recover_ms, r.wreck_ms, r.bonus_ms, r.accelerate_ms, r.final_ms];
        let rates = [
            r.island_pct,
            r.occupy_pct,
            r.recover_pct,
            r.reboot_pct,
            r.reserve_pct,
            r.cost_pct,
            r.cooldown_pct,
            r.cover_damage_pct,
        ];
        let sizes = [
            r.occupy_radius,
            r.recover_radius,
            r.watch_radius,
            r.cover_radius,
            r.detect_radius,
            r.relay_bonus,
            r.station_bonus,
            r.relay_hp,
            r.stock_bonus,
            r.upgrade_cost,
        ];
        durations.into_iter().all(|ms| ms > 0 && ms.is_multiple_of(tick_ms.max(1)))
            && rates.into_iter().all(|v| (1..=100).contains(&v))
            && [r.yield_pct, r.train_pct, r.impact_pct, r.bonus_pct].into_iter().all(|v| (100..=300).contains(&v))
            && sizes.into_iter().all(|v| (1..=60000).contains(&v))
            && (1..=8).contains(&r.fort_slots)
            && r.island_seconds > 0
            && r.reserve_seconds >= r.island_seconds
            && r.reserve_pct >= r.island_pct
            && r.wreck_ms > r.recover_ms
            && r.bonus_ms < r.accelerate_ms
            && r.accelerate_ms < r.final_ms
    }
}

impl Rules {
    pub fn train_cost(&self, kind: UnitKind, branch: Option<crate::Upgrade>) -> u32 {
        let cost = self.units[kind].cost;
        match (self.tactics, branch) {
            (Some(t), Some(crate::Upgrade::Economy)) => (u64::from(cost) * u64::from(t.cost_pct)).div_ceil(100) as u32,
            _ => cost,
        }
    }
    pub fn station_capacity(&self, branch: Option<crate::Upgrade>) -> u32 {
        let base = self.engineering.map_or(0, |e| e.station_capacity);
        match (self.tactics, branch) {
            (Some(t), Some(crate::Upgrade::Storage)) => base.saturating_add(t.stock_bonus),
            _ => base,
        }
    }
    pub fn fort_capacity(&self, branch: Option<crate::Upgrade>) -> u32 {
        let base = self.engineering.map_or(0, |e| e.fort_capacity);
        match (self.tactics, branch) {
            (Some(t), Some(crate::Upgrade::Capacity)) => base + t.fort_slots,
            _ => base,
        }
    }
}

pub const PROTOCOL_VERSION: &str = "2.0";
pub const COORDS_PER_CELL: i32 = 1000;
// Why: the engine keeps per-entity visibility as a 64-bit team mask, so a match can have at most 64 teams.
pub const MAX_TEAMS: u32 = 64;
// Why: wall sliding and passability look at most one ring of cells around a unit, which needs r ≤ 1 cell.
pub const MAX_UNIT_RADIUS: u32 = 1000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    pub rules_version: String,
    pub protocol_version: String,
    pub ruleset: Ruleset,
    pub note: String,
    pub features: Features,
    #[serde(rename = "match")]
    pub game: MatchRules,
    pub map: MapRules,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engineering: Option<EngineeringRules>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tactics: Option<TacticsRules>,
    pub economy: EconomyRules,
    pub network: NetworkRules,
    pub supply: SupplyRules,
    pub vision: VisionRules,
    pub movement: MovementRules,
    pub combat: CombatRules,
    pub structures: StructureTable,
    pub units: UnitTable,
    pub capture: CaptureRules,
    pub storm: StormRules,
    pub overdrive: OverdriveRules,
    pub cable: CableRules,
    pub doctrine: DoctrineRules,
    pub flank: FlankRules,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strategy: Option<StrategyRules>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strike: Option<StrikeRules>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub facilities: Option<FacilityRules>,
    pub limits: Limits,
}

// 中立设施：每人几座、步兵离多近算占、占多久易主，归谁以后给什么。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FacilityRules {
    pub plants_per_player: u32,
    pub radars_per_player: u32,
    pub range: u32,
    pub claim_ms: u32,
    pub plant_income: u32,
    pub radar_vision: u32,
}

// 发射井和它的导弹。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StrikeRules {
    pub charge_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_charge_ms: Option<u32>,
    pub cost: u32,
    pub flight_ms: u32,
    pub radius: u32,
    pub damage: u32,
    pub core_damage_pct: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_per_player: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intercept: Option<InterceptRules>,
}

// 导弹打得下来的规则：它有多少耐久，落地前多久开始挨打。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InterceptRules {
    pub hp: u32,
    pub window_ms: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Features {
    pub capture: bool,
    pub storm: bool,
    pub overdrive: bool,
    pub cable: bool,
    pub doctrine: bool,
    pub flank: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub strategy: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EngineeringRules {
    pub build_range: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wall_support_range: Option<u32>,
    pub clear_range: u32,
    pub clear_damage: u32,
    pub clear_cooldown_ms: u32,
    pub fort_capacity: u32,
    pub fort_damage_pct: u32,
    pub station_capacity: u32,
    pub station_range: u32,
    pub unload_rate: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StrategyRules {
    pub period_ms: u32,
    pub notice_ms: u32,
    pub window_ms: u32,
    pub radius: u32,
    pub vp_per_second: u32,
    pub reserve_range: u32,
    pub repair_cost: u32,
    pub repair_hp: u32,
    pub repair_stock: u32,
    pub repair_cooldown_ms: u32,
    pub signal_cost: u32,
    pub signal_cooldown_ms: u32,
    pub signal_ms: u32,
    pub scan_range: u32,
    pub contact_cell: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MatchRules {
    pub min_players: u32,
    pub max_players: u32,
    pub tick_ms: u32,
    pub decision_ticks: u32,
    #[serde(with = "count_map")]
    pub max_time_ms_by_players: BTreeMap<u32, u32>,
    pub start_energy: u32,
    pub upkeep_period_ms: u32,
    #[serde(with = "count_map")]
    pub vp_goal_factor_by_teams: BTreeMap<u32, u32>,
    pub pop_cap: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MapRules {
    #[serde(with = "count_map")]
    pub side_by_players: BTreeMap<u32, u32>,
    pub hubs_per_player: u32,
    pub hubs_extra: u32,
    pub home_clear_radius: u32,
    pub home_ore_count: u32,
    pub outer_ore_per_player: u32,
    pub ore_reserve_min: u32,
    pub ore_reserve_max: u32,
    pub init_reveal_radius: u32,
    pub teammate_spawn_min: u32,
    pub teammate_spawn_max: u32,
    pub fairness_tolerance_pct: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rival_hub_tolerance_pct: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub paired_duel: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub natural_terrain: bool,
    // 山多的图沿各队的分界线排山脉时，隘口的宽度；0 表示不排。
    #[serde(default, skip_serializing_if = "is_zero")]
    pub pass_width_min: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub pass_width_max: u32,
    pub wall_pct_min: u32,
    pub wall_pct_max: u32,
    pub river_count_min: u32,
    pub river_count_max: u32,
    pub ford_count_min: u32,
    pub ford_count_max: u32,
    pub hub_spread_pct_min: u32,
    pub hub_spread_pct_max: u32,
    pub high_hubs_per_player: u32,
    pub plateau_radius_min: u32,
    pub plateau_radius_max: u32,
    pub cliff_width: u32,
    pub ramp_count_min: u32,
    pub ramp_count_max: u32,
    pub ramp_width: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub trees_per_player: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub houses_per_player: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub garrison_capacity: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub evacuate_hp_pct: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub garrison_range_bonus: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bridges: Option<BridgeRules>,
}

// 每条河生成几座桥、桥面几格宽；浅滩的数目另算，浅滩炸不掉。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BridgeRules {
    pub per_river_min: u32,
    pub per_river_max: u32,
    pub deck_width: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EconomyRules {
    pub core_income: u32,
    pub extractor_income: u32,
    pub hub_vp: u32,
    pub give_efficiency_pct: u32,
    pub brownout_attack_pct: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hub_worth: Option<HubWorth>,
}

// 枢纽的分值：中央枢纽和台地枢纽各按百分比折算，其余是 100；到 late_ms 以后全部再乘 late_pct。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HubWorth {
    pub center_pct: u32,
    pub high_pct: u32,
    pub late_ms: u32,
    pub late_pct: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NetworkRules {
    pub link_range: u32,
    pub high_relay_link_range: u32,
    pub build_range: u32,
    pub reboot_ms: u32,
    pub site_hp_pct: u32,
    pub island_drain: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SupplyRules {
    pub range: u32,
    pub regen: u32,
    pub decay: u32,
    pub starved_speed_pct: u32,
    pub truck_range: u32,
    pub truck_give: u32,
    pub truck_load: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VisionRules {
    pub structure: u32,
    pub dark_structure: u32,
    pub site: u32,
    pub starved_unit: u32,
    pub high_ground_reveal_ms: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub rock_blocks: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MovementRules {
    pub arrive_radius: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub waypoint_radius: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub squeeze_range: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub walls_before_corners: bool,
    pub stuck_ms: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub queue_wait_ms: u32,
    pub follow_range: u32,
    pub max_queue: u32,
    pub river_speed_pct: u32,
    // Why: 加入寻路额度之前录的回放没有这两项，按 0 读入就是不限额，重放结果和录制时相同。
    #[serde(default)]
    pub route_credit_per_tick: u32,
    #[serde(default)]
    pub route_credit_cap: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CombatRules {
    pub min_damage: u32,
    pub acquire_extra: u32,
    pub high_ground_range_bonus: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub aim_while_reloading: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suppress: Option<SuppressRules>,
    // Why: 没有这一项时核心掉血不设上限，早先录的回放照旧重放。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub core_loss: Option<CoreLossRules>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SuppressRules {
    pub ms: u32,
    pub radius: u32,
    pub pct: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CoreLossRules {
    pub hp: u32,
    pub window_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CaptureRules {
    pub channel_ms: u32,
    pub range: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StormRules {
    pub count: u32,
    pub interval_min_ms: u32,
    pub interval_max_ms: u32,
    pub durations_ms: Vec<u32>,
    pub link_range: u32,
    pub vision_penalty: u32,
    pub vision_min: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OverdriveRules {
    pub active_ms: u32,
    pub overheat_ms: u32,
    pub output_pct: BTreeMap<StructureKind, u32>,
    pub relay_link_range: u32,
    pub overheat_relay_link_range: u32,
    pub overheat_damage_pct: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CableRules {
    pub cost: u32,
    pub build_ms: u32,
    pub upkeep: u32,
    pub max_range: u32,
    pub max_per_player: u32,
    pub detect_range: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DoctrineRules {
    pub research_cost: u32,
    pub research_ms: u32,
    pub mobile: MobileRules,
    pub fortress: FortressRules,
    pub infiltration: InfiltrationRules,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MobileRules {
    pub rations_pct: u32,
    pub truck_speed: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FortressRules {
    pub structure_hp_pct: u32,
    pub reboot_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InfiltrationRules {
    pub stealth_unit_range: u32,
    pub stealth_structure_range: u32,
    pub stealth_reveal_ms: u32,
    pub cable_detect_range: u32,
    pub hack_channel_ms: u32,
    pub hack_paralysis_ms: u32,
    pub hack_immunity_ms: u32,
    pub hack_range: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FlankRules {
    pub damage_pct: u32,
    pub window_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Limits {
    pub decision_ms: u32,
    pub reserve_ms: u32,
    pub init_ms: u32,
    pub exit_ms: u32,
    pub memory_mb: u32,
    pub max_line_bytes: u32,
    pub max_commands: u32,
    pub say_bytes: u32,
    pub memo_bytes: u32,
    pub max_marks: u32,
    pub mark_label_bytes: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StructureSpec {
    pub buildable: bool,
    pub terrain: Terrain,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doctrine: Option<Doctrine>,
    pub size: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_ms: Option<u32>,
    pub hp: u32,
    pub upkeep: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attack: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cooldown_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_range: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pierce: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub suppresses: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub indirect: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub anti_air: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trains: Option<Vec<UnitKind>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub charge_max: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub charge_rate: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UnitSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doctrine: Option<Doctrine>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mobility: Option<Mobility>,
    pub cost: u32,
    pub train_ms: u32,
    pub pop: u32,
    pub hp: u32,
    pub armor: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attack: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cooldown_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_range: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub structure_damage_pct: Option<u32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub indirect: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub anti_air: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub air_only: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub vehicle_only: bool,
    pub speed: u32,
    pub radius: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cargo: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rations: Option<u32>,
    pub upkeep: u32,
    pub vision: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Weapon {
    pub attack: u32,
    pub cooldown_ms: u32,
    pub range: u32,
    pub min_range: u32,
    pub structure_damage_pct: u32,
    pub pierce: bool,
    pub suppresses: bool,
    pub indirect: bool,
    pub anti_air: bool,
    pub air_only: bool,
    pub vehicle_only: bool,
}

impl Weapon {
    // 规则 7.10：打不打得着这样的目标，天上的或者地上的。
    pub fn hits(&self, air: bool) -> bool {
        if air { self.anti_air } else { !self.air_only }
    }

    pub fn can_target(&self, air: bool, vehicle: bool) -> bool {
        self.hits(air) && (!self.vehicle_only || vehicle)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Storage {
    pub max: u32,
    pub rate: u32,
}

impl StructureSpec {
    pub fn weapon(&self) -> Option<Weapon> {
        Some(Weapon {
            attack: self.attack?,
            cooldown_ms: self.cooldown_ms?,
            range: self.range?,
            min_range: self.min_range?,
            structure_damage_pct: 100,
            pierce: self.pierce,
            suppresses: self.suppresses,
            indirect: self.indirect,
            anti_air: self.anti_air,
            air_only: false,
            vehicle_only: false,
        })
    }

    pub fn storage(&self) -> Option<Storage> {
        Some(Storage { max: self.charge_max?, rate: self.charge_rate? })
    }

    pub fn can_train(&self, unit: UnitKind) -> bool {
        self.trains.as_ref().is_some_and(|units| units.contains(&unit))
    }

    pub fn is_trainer(&self) -> bool {
        self.trains.is_some()
    }

    pub fn half_extent(&self) -> i32 {
        self.size as i32 * COORDS_PER_CELL / 2
    }
}

impl UnitSpec {
    pub fn weapon(&self) -> Option<Weapon> {
        Some(Weapon {
            attack: self.attack?,
            cooldown_ms: self.cooldown_ms?,
            range: self.range?,
            min_range: self.min_range?,
            structure_damage_pct: self.structure_damage_pct?,
            pierce: false,
            suppresses: false,
            indirect: self.indirect,
            anti_air: self.anti_air,
            air_only: self.air_only,
            vehicle_only: self.vehicle_only,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StructureTable {
    entries: [StructureSpec; StructureKind::ALL.len()],
    present: [bool; StructureKind::ALL.len()],
}

impl StructureTable {
    pub fn kinds(&self) -> impl Iterator<Item = StructureKind> + '_ {
        StructureKind::ALL.iter().copied().filter(|kind| self.present[kind.index()])
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnitTable([UnitSpec; UnitKind::ALL.len()], [bool; UnitKind::ALL.len()]);

impl UnitTable {
    pub fn kinds(&self) -> impl Iterator<Item = UnitKind> + '_ {
        UnitKind::ALL.iter().copied().filter(|kind| self.1[kind.index()])
    }
}

impl std::ops::Index<StructureKind> for StructureTable {
    type Output = StructureSpec;

    fn index(&self, kind: StructureKind) -> &StructureSpec {
        &self.entries[kind.index()]
    }
}

impl std::ops::IndexMut<StructureKind> for StructureTable {
    fn index_mut(&mut self, kind: StructureKind) -> &mut StructureSpec {
        &mut self.entries[kind.index()]
    }
}

impl std::ops::Index<UnitKind> for UnitTable {
    type Output = UnitSpec;

    fn index(&self, kind: UnitKind) -> &UnitSpec {
        &self.0[kind.index()]
    }
}

impl std::ops::IndexMut<UnitKind> for UnitTable {
    fn index_mut(&mut self, kind: UnitKind) -> &mut UnitSpec {
        &mut self.0[kind.index()]
    }
}

impl Serialize for StructureTable {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.kinds().count()))?;
        for kind in self.kinds() {
            map.serialize_entry(&kind, &self[kind])?;
        }
        map.end()
    }
}

impl Serialize for UnitTable {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.kinds().count()))?;
        for kind in self.kinds() {
            map.serialize_entry(&kind, &self[kind])?;
        }
        map.end()
    }
}

impl<'de> Deserialize<'de> for StructureTable {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let mut entries = BTreeMap::<StructureKind, StructureSpec>::deserialize(deserializer)?;
        // 旧回放的规则表没有墙体，重放时保留原表和原有类型编号。
        let present = std::array::from_fn(|i| entries.contains_key(&StructureKind::ALL[i]));
        for &kind in &StructureKind::ALL[StructureKind::Wall.index()..] {
            entries.entry(kind).or_insert_with(placeholder_structure);
        }
        let mut missing = None;
        let table = std::array::from_fn(|index| {
            let kind = StructureKind::ALL[index];
            entries.remove(&kind).unwrap_or_else(|| {
                missing = Some(kind);
                placeholder_structure()
            })
        });
        match missing {
            Some(kind) => Err(de::Error::custom(format!("structures 缺少 {}", kind.name()))),
            None => Ok(StructureTable { entries: table, present }),
        }
    }
}

impl<'de> Deserialize<'de> for UnitTable {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let mut entries = BTreeMap::<UnitKind, UnitSpec>::deserialize(deserializer)?;
        let present = std::array::from_fn(|i| entries.contains_key(&UnitKind::ALL[i]));
        for &kind in &UnitKind::ALL[UnitKind::Scout.index()..] {
            entries.entry(kind).or_insert_with(placeholder_unit);
        }
        let mut missing = None;
        let table = std::array::from_fn(|index| {
            let kind = UnitKind::ALL[index];
            entries.remove(&kind).unwrap_or_else(|| {
                missing = Some(kind);
                placeholder_unit()
            })
        });
        match missing {
            Some(kind) => Err(de::Error::custom(format!("units 缺少 {}", kind.name()))),
            None => Ok(UnitTable(table, present)),
        }
    }
}

fn placeholder_structure() -> StructureSpec {
    StructureSpec {
        buildable: false,
        terrain: Terrain::Plain,
        doctrine: None,
        size: 0,
        cost: None,
        build_ms: None,
        hp: 0,
        upkeep: 0,
        attack: None,
        cooldown_ms: None,
        range: None,
        min_range: None,
        pierce: false,
        suppresses: false,
        indirect: false,
        anti_air: false,
        trains: None,
        charge_max: None,
        charge_rate: None,
    }
}

fn placeholder_unit() -> UnitSpec {
    UnitSpec {
        doctrine: None,
        mobility: None,
        cost: 0,
        train_ms: 0,
        pop: 0,
        hp: 0,
        armor: 0,
        attack: None,
        cooldown_ms: None,
        range: None,
        min_range: None,
        structure_damage_pct: None,
        indirect: false,
        anti_air: false,
        air_only: false,
        vehicle_only: false,
        speed: 0,
        radius: 0,
        cargo: None,
        rations: None,
        upkeep: 0,
        vision: 0,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RulesError(pub String);

impl fmt::Display for RulesError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "rules.json 不合法：{}", self.0)
    }
}

impl std::error::Error for RulesError {}

impl Rules {
    pub fn from_json(text: &str) -> Result<Rules, RulesError> {
        let rules: Rules = serde_json::from_str(text).map_err(|error| RulesError(error.to_string()))?;
        rules.validate()?;
        Ok(rules)
    }

    // Why: 完整规则就是规则文件里写的开关，打什么以规则文件为准；入门规则把它们全部关掉。
    pub fn with_ruleset(mut self, ruleset: Ruleset) -> Rules {
        self.ruleset = ruleset;
        if ruleset == Ruleset::Basic {
            self.features = Features::default();
        }
        self
    }

    pub fn field_rules(&self) -> Option<StrategyRules> {
        self.strategy.filter(|_| self.features.strategy)
    }

    pub fn side_for(&self, players: u32) -> Option<u32> {
        self.map.side_by_players.get(&players).copied()
    }

    pub fn max_time_ms_for(&self, players: u32) -> Option<u32> {
        self.game.max_time_ms_by_players.get(&players).copied()
    }

    pub fn hub_count(&self, players: u32) -> u32 {
        players * self.map.hubs_per_player + self.map.hubs_extra
    }

    // hub_pct 是全部枢纽的分值之和，一座普通枢纽是 100。
    pub fn vp_goal(&self, hub_pct: u32, teams: u32) -> Option<u32> {
        let factor = *self.game.vp_goal_factor_by_teams.get(&teams)?;
        Some(factor * hub_pct / 100 / teams)
    }

    pub fn ticks_per_second(&self) -> u32 {
        1000 / self.game.tick_ms
    }

    pub fn ticks_for(&self, ms: u32) -> u32 {
        ms / self.game.tick_ms
    }

    pub fn doctrine_available(&self, required: Option<Doctrine>, owned: Option<Doctrine>) -> bool {
        match required {
            None => true,
            Some(needed) => self.features.doctrine && owned == Some(needed),
        }
    }

    pub fn unit_radii(&self) -> Vec<u32> {
        let mut radii: Vec<u32> = self.units.kinds().map(|kind| self.units[kind].radius).collect();
        radii.sort_unstable();
        radii.dedup();
        radii
    }

    pub fn largest_structure_half(&self) -> i32 {
        StructureKind::ALL.iter().map(|kind| self.structures[*kind].half_extent()).max().unwrap_or(0)
    }

    pub fn largest_vision(&self) -> u32 {
        let fixed = [
            self.tactics.map_or(0, |r| r.watch_radius),
            self.vision.structure,
            self.vision.dark_structure,
            self.vision.site,
            self.vision.starved_unit,
        ];
        UnitKind::ALL.iter().map(|kind| self.units[*kind].vision).chain(fixed).max().unwrap_or(0)
    }

    pub fn validate(&self) -> Result<(), RulesError> {
        let mut problems = Vec::new();
        self.check_versions(&mut problems);
        self.check_match(&mut problems);
        self.check_map(&mut problems);
        self.check_durations(&mut problems);
        self.check_structures(&mut problems);
        self.check_units(&mut problems);
        self.check_storm(&mut problems);
        self.check_engineering(&mut problems);
        if self.tactics.is_some_and(|t| {
            !t.valid(self.game.tick_ms)
                || self.engineering.is_none_or(|e| t.cover_damage_pct >= e.fort_damage_pct)
                || !self.structures[StructureKind::Watchtower].buildable
        }) || (self.tactics.is_none() && self.structures[StructureKind::Watchtower].size != 0)
        {
            problems.push("tactics 参数或观察哨配置无效".into());
        }
        let map = &self.map;
        if map.trees_per_player > 128
            || map.houses_per_player > 24
            || map.garrison_range_bonus > 20000
            || (map.trees_per_player > 0 && self.structures[StructureKind::Tree].size != 2)
            || ((map.houses_per_player > 0 || map.garrison_capacity > 0)
                && (self.structures[StructureKind::House].size != 4
                    || !(1..=8).contains(&map.garrison_capacity)
                    || !(1..100).contains(&map.evacuate_hp_pct)))
        {
            problems.push("地图障碍物或驻守参数超出范围".into());
        }
        for kind in self.structures.kinds() {
            let spec = &self.structures[kind];
            if kind.is_landmark()
                && ((spec.buildable && !kind.is_fieldwork())
                    || spec.weapon().is_some()
                    || spec.is_trainer()
                    || spec.storage().is_some())
            {
                problems.push("中立障碍物不可建造、攻击、生产或储能".into());
            }
            if spec.trains.iter().flatten().any(|&unit| self.units[unit].hp == 0) {
                problems.push("生产列表包含未定义单位".into());
            }
        }
        if self.combat.suppress.is_some_and(|s| !(1..=100).contains(&s.pct) || s.radius > 20000) {
            problems.push("combat.suppress 的 pct 要在 1 到 100 之间，radius 不超过 20 格".into());
        }
        if self.combat.core_loss.is_some_and(|loss| loss.hp == 0 || loss.window_ms == 0) {
            problems.push("combat.core_loss 的 hp 和 window_ms 都要大于 0".into());
        }
        self.check_bridges(&mut problems);
        self.check_strike(&mut problems);
        self.check_facilities(&mut problems);
        if self.features.strategy && self.strategy.is_none() {
            problems.push("缺少 strategy 参数".into());
        }
        if let Some(s) = self.strategy {
            let times =
                [s.period_ms, s.window_ms, s.notice_ms, s.signal_ms, s.signal_cooldown_ms, s.repair_cooldown_ms];
            let distances = [s.radius, s.scan_range, s.reserve_range, s.contact_cell];
            if times.iter().any(|v| *v == 0 || !v.is_multiple_of(self.game.tick_ms.max(1)))
                || !s.period_ms.is_multiple_of(1000)
                || !s.window_ms.is_multiple_of(1000)
                || u64::from(s.window_ms) + u64::from(s.notice_ms) > u64::from(s.period_ms)
                || s.signal_ms > s.signal_cooldown_ms
                || distances.iter().any(|r| !(1..=1_000_000).contains(r))
                || [s.repair_hp, s.repair_cost, s.repair_stock, s.signal_cost, s.vp_per_second].contains(&0)
            {
                problems.push("strategy 的时间、距离或消耗不合法".into());
            }
        }
        if problems.is_empty() { Ok(()) } else { Err(RulesError(problems.join("；"))) }
    }

    fn check_versions(&self, problems: &mut Vec<String>) {
        if self.protocol_version != PROTOCOL_VERSION {
            problems.push(format!("protocol_version 是 {}，引擎实现的是 {PROTOCOL_VERSION}", self.protocol_version));
        }
    }

    fn check_match(&self, problems: &mut Vec<String>) {
        let game = &self.game;
        if game.min_players < 2 || game.max_players < game.min_players || game.max_players > MAX_TEAMS {
            problems.push(format!("match.min_players 和 match.max_players 要满足 2 ≤ 最少 ≤ 最多 ≤ {MAX_TEAMS}"));
        }
        if game.tick_ms == 0 || 1000 % game.tick_ms != 0 {
            problems.push("match.tick_ms 必须整除 1000".into());
        }
        if game.decision_ticks < 1 {
            problems.push("match.decision_ticks 必须不小于 1".into());
        }
        if game.upkeep_period_ms == 0 || !game.upkeep_period_ms.is_multiple_of(1000) {
            problems.push("match.upkeep_period_ms 必须是 1000 的正整数倍".into());
        }
        if game.pop_cap < 1 {
            problems.push("match.pop_cap 必须不小于 1".into());
        }
        for players in game.min_players..=game.max_players {
            match self.side_for(players) {
                Some(side) if (16..=4096).contains(&side) && side.is_multiple_of(2) => {}
                _ => problems
                    .push(format!("map.side_by_players 缺少 {players} 人的边长，或边长不是 16 到 4096 之间的偶数")),
            }
            match self.max_time_ms_for(players) {
                Some(ms) if ms > 0 && ms.is_multiple_of(1000) => {}
                _ => problems
                    .push(format!("match.max_time_ms_by_players 缺少 {players} 人的时间上限，或不是 1000 的正整数倍")),
            }
        }
        for teams in 2..=game.max_players {
            if !game.vp_goal_factor_by_teams.contains_key(&teams) {
                problems.push(format!("match.vp_goal_factor_by_teams 缺少 {teams} 队"));
            }
        }
    }

    fn check_map(&self, problems: &mut Vec<String>) {
        let map = &self.map;
        if map.ore_reserve_min > map.ore_reserve_max {
            problems.push("map.ore_reserve_min 大于 map.ore_reserve_max".into());
        }
        let ranges = [
            ("teammate_spawn", map.teammate_spawn_min, map.teammate_spawn_max),
            ("wall_pct", map.wall_pct_min, map.wall_pct_max),
            ("pass_width", map.pass_width_min, map.pass_width_max),
            ("river_count", map.river_count_min, map.river_count_max),
            ("hub_spread_pct", map.hub_spread_pct_min, map.hub_spread_pct_max),
            ("ford_count", map.ford_count_min, map.ford_count_max),
            ("plateau_radius", map.plateau_radius_min, map.plateau_radius_max),
            ("ramp_count", map.ramp_count_min, map.ramp_count_max),
        ];
        for (name, low, high) in ranges {
            if low > high {
                problems.push(format!("map.{name}_min 大于 map.{name}_max"));
            }
        }
        if map.wall_pct_max >= 100 || map.hub_spread_pct_max > 100 {
            problems.push("map.wall_pct_max 必须小于 100，map.hub_spread_pct_max 不能大于 100".into());
        }
        if map.ramp_count_min < 1 || map.ramp_count_max > 2 || map.cliff_width < 1 {
            problems.push("map.ramp_count 要在 1 到 2 之间，map.cliff_width 必须不小于 1".into());
        }
        if map.high_hubs_per_player > map.hubs_per_player {
            problems.push("map.high_hubs_per_player 不能大于 map.hubs_per_player".into());
        }
        let relay = self.structures[StructureKind::Relay].size;
        if !map.ramp_width.is_multiple_of(2) || map.ramp_width < relay {
            problems.push("map.ramp_width 必须是不小于中继塔边长的偶数".into());
        }
        if (map.plateau_radius_max + 2) * COORDS_PER_CELL as u32 > self.network.link_range {
            problems.push("(map.plateau_radius_max + 2) 格不能超过 network.link_range".into());
        }
        if self.network.high_relay_link_range < self.network.link_range {
            problems.push("network.high_relay_link_range 不能小于 network.link_range".into());
        }
        if !(1..=100).contains(&self.movement.river_speed_pct) {
            problems.push("movement.river_speed_pct 要在 1 到 100 之间".into());
        }
    }

    fn durations(&self) -> Vec<(String, u32)> {
        let mut list = vec![
            ("match.upkeep_period_ms".to_owned(), self.game.upkeep_period_ms),
            ("network.reboot_ms".to_owned(), self.network.reboot_ms),
            ("movement.stuck_ms".to_owned(), self.movement.stuck_ms),
            ("capture.channel_ms".to_owned(), self.capture.channel_ms),
            ("storm.interval_min_ms".to_owned(), self.storm.interval_min_ms),
            ("storm.interval_max_ms".to_owned(), self.storm.interval_max_ms),
            ("overdrive.active_ms".to_owned(), self.overdrive.active_ms),
            ("overdrive.overheat_ms".to_owned(), self.overdrive.overheat_ms),
            ("cable.build_ms".to_owned(), self.cable.build_ms),
            ("doctrine.research_ms".to_owned(), self.doctrine.research_ms),
            ("doctrine.fortress.reboot_ms".to_owned(), self.doctrine.fortress.reboot_ms),
            ("flank.window_ms".to_owned(), self.flank.window_ms),
            ("vision.high_ground_reveal_ms".to_owned(), self.vision.high_ground_reveal_ms),
        ];
        if let Some(suppress) = self.combat.suppress {
            list.push(("combat.suppress.ms".to_owned(), suppress.ms));
        }
        if let Some(loss) = self.combat.core_loss {
            list.push(("combat.core_loss.window_ms".to_owned(), loss.window_ms));
        }
        if let Some(strike) = self.strike {
            list.push(("strike.charge_ms".to_owned(), strike.charge_ms));
            list.extend(strike.initial_charge_ms.map(|ms| ("strike.initial_charge_ms".to_owned(), ms)));
            list.push(("strike.flight_ms".to_owned(), strike.flight_ms));
            list.extend(strike.intercept.map(|rules| ("strike.intercept.window_ms".to_owned(), rules.window_ms)));
        }
        if let Some(facilities) = self.facilities {
            list.push(("facilities.claim_ms".to_owned(), facilities.claim_ms));
        }
        if self.movement.queue_wait_ms > 0 {
            list.push(("movement.queue_wait_ms".to_owned(), self.movement.queue_wait_ms));
        }
        let infiltration = &self.doctrine.infiltration;
        for (name, value) in [
            ("stealth_reveal_ms", infiltration.stealth_reveal_ms),
            ("hack_channel_ms", infiltration.hack_channel_ms),
            ("hack_paralysis_ms", infiltration.hack_paralysis_ms),
            ("hack_immunity_ms", infiltration.hack_immunity_ms),
        ] {
            list.push((format!("doctrine.infiltration.{name}"), value));
        }
        for (index, value) in self.storm.durations_ms.iter().enumerate() {
            list.push((format!("storm.durations_ms[{index}]"), *value));
        }
        for kind in StructureKind::ALL {
            let spec = &self.structures[*kind];
            for (name, value) in [("build_ms", spec.build_ms), ("cooldown_ms", spec.cooldown_ms)] {
                if let Some(value) = value {
                    list.push((format!("structures.{}.{name}", kind.name()), value));
                }
            }
        }
        for kind in self.units.kinds() {
            let spec = &self.units[kind];
            list.push((format!("units.{}.train_ms", kind.name()), spec.train_ms));
            if let Some(value) = spec.cooldown_ms {
                list.push((format!("units.{}.cooldown_ms", kind.name()), value));
            }
        }
        list
    }

    fn check_durations(&self, problems: &mut Vec<String>) {
        let tick = self.game.tick_ms;
        if tick == 0 {
            return;
        }
        for (name, value) in self.durations() {
            if value == 0 || !value.is_multiple_of(tick) {
                problems.push(format!("{name} 必须是 match.tick_ms 的正整数倍"));
            }
        }
        for (name, speed) in self
            .units
            .kinds()
            .map(|kind| (format!("units.{}.speed", kind.name()), self.units[kind].speed))
            .chain([("doctrine.mobile.truck_speed".to_owned(), self.doctrine.mobile.truck_speed)])
        {
            if speed == 0 || !(u64::from(speed) * u64::from(tick)).is_multiple_of(1000) {
                problems.push(format!("{name} 乘以 match.tick_ms 必须是 1000 的正整数倍"));
            }
        }
    }

    fn check_structures(&self, problems: &mut Vec<String>) {
        for kind in self.structures.kinds() {
            let spec = &self.structures[kind];
            let name = kind.name();
            if spec.hp < 1 {
                problems.push(format!("structures.{name}.hp 必须不小于 1"));
            }
            if spec.size < 2 || !spec.size.is_multiple_of(2) {
                problems.push(format!("structures.{name}.size 必须是不小于 2 的偶数"));
            }
            if spec.buildable && (spec.cost.is_none() || spec.build_ms.is_none()) {
                problems.push(format!("structures.{name} 可建造，但缺少 cost 或 build_ms"));
            }
            let weapon_parts = [spec.attack, spec.cooldown_ms, spec.range, spec.min_range];
            check_weapon(&format!("structures.{name}"), &weapon_parts, spec.weapon(), problems);
            if spec.weapon().is_none() && (spec.pierce || spec.suppresses || spec.indirect || spec.anti_air) {
                problems.push(format!("structures.{name} 没有武器，不能有 pierce、suppresses、indirect 或 anti_air"));
            }
            if spec.suppresses && self.combat.suppress.is_none() {
                problems.push(format!("structures.{name} 有 suppresses，但缺少 combat.suppress"));
            }
            if spec.charge_max.is_some() != spec.charge_rate.is_some() {
                problems.push(format!("structures.{name} 的 charge_max 和 charge_rate 必须同时出现"));
            }
        }
    }

    fn check_units(&self, problems: &mut Vec<String>) {
        for kind in self.units.kinds() {
            let spec = &self.units[kind];
            let name = kind.name();
            if spec.hp < 1 || spec.pop < 1 {
                problems.push(format!("units.{name} 的 hp、pop 必须不小于 1"));
            }
            if spec.radius < 1 || spec.radius > MAX_UNIT_RADIUS {
                problems.push(format!("units.{name}.radius 必须在 1 到 {MAX_UNIT_RADIUS} 之间"));
            }
            let weapon_parts = [spec.attack, spec.cooldown_ms, spec.range, spec.min_range, spec.structure_damage_pct];
            check_weapon(&format!("units.{name}"), &weapon_parts, spec.weapon(), problems);
            if spec.weapon().is_none() && (spec.indirect || spec.anti_air) {
                problems.push(format!("units.{name} 没有武器，不能有 indirect 或 anti_air"));
            }
            if spec.air_only && !spec.anti_air {
                problems.push(format!("units.{name} 有 air_only，就必须有 anti_air"));
            }
            if spec.vehicle_only && (spec.weapon().is_none() || spec.anti_air || spec.air_only) {
                problems.push(format!("units.{name} 的 vehicle_only 仅适用于地面武器"));
            }
        }
    }

    fn check_bridges(&self, problems: &mut Vec<String>) {
        let spec = &self.structures[StructureKind::Bridge];
        let Some(bridges) = self.map.bridges else {
            if spec.size != 0 {
                problems.push("有 structures.bridge，但缺少 map.bridges".into());
            }
            return;
        };
        if bridges.per_river_min > bridges.per_river_max
            || !bridges.deck_width.is_multiple_of(2)
            || !(4..=spec.size).contains(&bridges.deck_width)
            || spec.terrain != Terrain::River
            || self.map.ford_count_min == 0
            || !self.map.natural_terrain
        {
            problems.push(
                "map.bridges 要求 natural_terrain、每条河至少一处浅滩，桥面宽是 4 到 structures.bridge.size 之间的偶数，桥的 terrain 是 river"
                    .into(),
            );
        }
    }

    fn check_strike(&self, problems: &mut Vec<String>) {
        if (self.structures[StructureKind::Silo].size != 0) != self.strike.is_some() {
            problems.push("structures.silo 和 strike 要同时出现".into());
        }
        if self.strike.is_some_and(|s| s.initial_charge_ms.is_some_and(|ms| ms >= s.charge_ms)) {
            problems.push("strike.initial_charge_ms 必须小于 strike.charge_ms".into());
        }
        if self.strike.is_some_and(|s| {
            s.damage == 0
                || !(1..=30000).contains(&s.radius)
                || !(1..=100).contains(&s.core_damage_pct)
                || s.max_per_player == Some(0)
                || s.intercept.is_some_and(|i| i.hp == 0 || i.window_ms > s.flight_ms)
        }) {
            problems.push(
                "strike 的 damage、max_per_player 和 intercept.hp 不能是 0，radius 不超过 30 格，core_damage_pct 在 1 到 100 之间，intercept.window_ms 不超过 flight_ms"
                    .into(),
            );
        }
    }

    fn check_facilities(&self, problems: &mut Vec<String>) {
        let described = self.structures.kinds().filter(|kind| kind.is_facility()).count();
        if described != if self.facilities.is_some() { 2 } else { 0 } {
            problems.push("structures.power_plant、structures.radar_station 和 facilities 要同时出现".into());
        }
        if self.facilities.is_some_and(|f| {
            f.plants_per_player > 4
                || f.radars_per_player > 4
                || !(1..=20000).contains(&f.range)
                || !(1..=100_000).contains(&f.radar_vision)
        }) {
            problems.push("facilities 每人至多各 4 座，range 不超过 20 格，radar_vision 不超过 100 格".into());
        }
        if self.economy.hub_worth.is_some() && self.tactics.is_none() {
            problems.push("economy.hub_worth 要和 tactics 一起用".into());
        }
    }

    fn check_engineering(&self, problems: &mut Vec<String>) {
        let Some(e) = self.engineering else {
            if self.structures.kinds().any(StructureKind::is_fieldwork) {
                problems.push("工事和补给站缺少 engineering 参数".into());
            }
            return;
        };
        if self.units[UnitKind::Sapper].hp == 0
            || self.units[UnitKind::Sapper].weapon().is_some()
            || !(1..=20000).contains(&e.build_range)
            || e.wall_support_range.is_some_and(|range| !(1..=20000).contains(&range))
            || !(1..=10000).contains(&e.clear_range)
            || e.clear_damage == 0
            || e.clear_cooldown_ms == 0
            || self.game.tick_ms == 0
            || !e.clear_cooldown_ms.is_multiple_of(self.game.tick_ms)
            || !(1..=8).contains(&e.fort_capacity)
            || !(1..100).contains(&e.fort_damage_pct)
            || !(1..100).contains(&self.map.evacuate_hp_pct)
            || !(1..=50000).contains(&e.station_range)
            || e.station_capacity == 0
            || e.unload_rate == 0
        {
            problems.push("工兵或野外建筑参数无效".into());
        }
        for kind in [StructureKind::Fort, StructureKind::SupplyStation]
            .into_iter()
            .chain(self.tactics.map(|_| StructureKind::Watchtower))
        {
            let spec = &self.structures[kind];
            if spec.size == 0
                || spec.terrain != Terrain::Plain
                || spec.weapon().is_some()
                || spec.is_trainer()
                || spec.storage().is_some()
            {
                problems.push(format!("{} 必须是平地上的非生产、非攻击建筑", kind.name()));
            }
        }
    }

    fn check_storm(&self, problems: &mut Vec<String>) {
        let storm = &self.storm;
        if storm.count as usize != storm.durations_ms.len() {
            problems.push("storm.count 和 storm.durations_ms 的项数不同".into());
        }
        if storm.interval_min_ms > storm.interval_max_ms {
            problems.push("storm.interval_min_ms 大于 storm.interval_max_ms".into());
        }
    }
}

fn check_weapon(prefix: &str, parts: &[Option<u32>], weapon: Option<Weapon>, problems: &mut Vec<String>) {
    let present = parts.iter().filter(|part| part.is_some()).count();
    if present != 0 && present != parts.len() {
        problems.push(format!("{prefix} 的武器属性不全"));
        return;
    }
    if let Some(weapon) = weapon
        && (weapon.range < 1 || weapon.min_range >= weapon.range)
    {
        problems.push(format!("{prefix} 的武器要求 range ≥ 1、min_range < range"));
    }
}

mod count_map {
    use std::collections::BTreeMap;

    use serde::Deserialize;
    use serde::de::{self, Deserializer};
    use serde::ser::{SerializeMap, Serializer};

    pub fn serialize<S: Serializer>(map: &BTreeMap<u32, u32>, serializer: S) -> Result<S::Ok, S::Error> {
        let mut entries = serializer.serialize_map(Some(map.len()))?;
        for (count, value) in map {
            entries.serialize_entry(&count.to_string(), value)?;
        }
        entries.end()
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<BTreeMap<u32, u32>, D::Error> {
        BTreeMap::<String, u32>::deserialize(deserializer)?
            .into_iter()
            .map(|(count, value)| {
                count
                    .parse::<u32>()
                    .map(|count| (count, value))
                    .map_err(|_| de::Error::custom(format!("键 {count} 不是整数")))
            })
            .collect()
    }
}
