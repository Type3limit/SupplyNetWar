import { reliefOf, type Relief } from "./relief.js";
import { checkCodes, checkLayout, CODES, FORMAT, type Frame, type Layout } from "./schema.js";

export interface Point {
    x: number;
    y: number;
}

export interface OreInfo extends Point {
    half: number;
    reserve: number;
}

export interface PlayerInfo {
    id: number;
    team: number;
    entrant: number;
    name: string | null;
}

export interface TeamInfo {
    id: number;
    members: number[];
}

export interface KindSpec {
    radius?: number;
    size?: number;
    hp: number;
    cost?: number;
    attack?: number;
    cooldown_ms?: number;
    range?: number;
    min_range?: number;
    vision?: number;
    speed?: number;
    rations?: number;
    cargo?: number;
    upkeep?: number;
    armor?: number;
    structure_damage_pct?: number;
    charge_max?: number;
    charge_rate?: number;
    trains?: string[];
    doctrine?: string;
    mobility?: "foot" | "vehicle" | "air";
    anti_air?: boolean;
    air_only?: boolean;
}

export interface RulesData {
    tactics?: { relay_bonus: number; train_pct: number; cost_pct: number; cooldown_pct: number; impact_pct: number; reboot_pct: number; occupy_ms: number; occupy_radius: number; occupy_pct: number; recover_ms: number; recover_radius: number; watch_radius: number; detect_radius: number; stock_bonus: number; station_bonus: number; fort_slots: number; cover_damage_pct: number; yield_pct: number; reserve_pct: number; island_pct: number };
    engineering?: { build_range: number; wall_support_range?: number; clear_range: number; fort_capacity: number; fort_damage_pct: number; station_range: number; station_capacity: number; unload_rate: number };
    features?: { strategy?: boolean };
    strike?: { charge_ms: number; cost: number; flight_ms: number; radius: number; damage: number; intercept?: { hp: number; window_ms: number } };
    facilities?: { range: number; claim_ms: number; plant_income: number; radar_vision: number };
    overdrive?: { output_pct: { hubstation?: number } };
    strategy?: { period_ms: number; notice_ms: number; window_ms: number; radius: number; reserve_range: number; vp_per_second: number };
    units: Record<string, KindSpec>;
    structures: Record<string, KindSpec>;
    network: { link_range: number; build_range: number };
    economy: { core_income: number; extractor_income: number; hub_vp: number; hub_worth?: { late_ms: number; late_pct: number } };
    supply: { range: number; regen: number; decay: number; truck_range: number; truck_give: number; truck_load: number };
    combat: { acquire_extra: number; suppress?: { radius: number; pct: number }; core_loss?: { hp: number; window_ms: number } };
    map: { cliff_width: number; garrison_capacity?: number; evacuate_hp_pct?: number; garrison_range_bonus?: number; bridges?: { deck_width: number } };
}

export interface SceneData {
    format: number;
    setup: { seed: string };
    rules: RulesData;
    result: { reason: string; tick: number; winner_team: number | null } | null;
    map: {
        label: string;
        side: number;
        cell: number;
        words_per_row: number;
        terrain: string;
        high: string;
        ramp_cells: number[];
        ford_cells: number[];
        terrain_names: string[];
        ores: OreInfo[];
        hubs: (Point & { worth: number })[];
        houses?: Point[];
        trees?: Point[];
        bridges: (Point & { deck: number })[];
        facilities: (Point & { kind: string })[];
    };
    storms: { start_ms: number; end_ms: number }[];
    players: PlayerInfo[];
    teams: TeamInfo[];
    unit_kinds: string[];
    structure_kinds: string[];
    power_names: string[];
    upgrade_names: string[];
    tick_ms: number;
    decision_ticks: number;
    last_tick: number;
    keyframe_ticks: number;
    vp_goal: number;
    max_time_ms: number;
    layout: Layout;
    codes: unknown;
}

export interface Scene extends SceneData {
    terrain: Uint8Array;
    relief: Relief;
    extent: number;
    ticksPerSecond: number;
    teamOf: Map<number, number>;
}

// 枢纽此刻的产分百分比：中央的高、台地上的低，到了后期都加成。
export function hubWorth(scene: Scene, tick: number, x: number, y: number): number {
    const base = scene.map.hubs.find((hub) => hub.x === x && hub.y === y)?.worth ?? 100;
    const late = scene.rules.economy.hub_worth;
    return late !== undefined && tick * scene.tick_ms >= late.late_ms ? Math.floor(base * late.late_pct / 100) : base;
}

export function hubRate(scene: Scene, frame: Frame, index: number): number {
    const s = frame.structures;
    if ((s.state[index]! & CODES.structure_state.working) === 0) return 0;
    const t = scene.rules.tactics;
    const branch = scene.upgrade_names?.[s.upgrade?.[index]! - 1];
    const base = scene.rules.economy.hub_vp * hubWorth(scene, frame.tick, s.x[index]!, s.y[index]!) / 100;
    if (scene.power_names[s.power[index]!] === "grid") {
        const active = (s.state[index]! & CODES.structure_state.overdrive) !== 0;
        const output = active ? scene.rules.overdrive?.output_pct.hubstation ?? 100 : 100;
        if (!t) return Math.floor(base * output / 100);
        return base * (branch === "yield" ? Math.floor(output * t.yield_pct / 100) : output) / 100;
    }
    if (!t || !s.emergency_seconds[index] || scene.power_names[s.power[index]!] !== "island") return 0;
    return base * (branch === "reserve" ? t.reserve_pct : t.island_pct) / 100;
}

export function objectiveAt(scene: Scene, frame: Frame | undefined) {
    const row = frame?.objectives;
    const rules = scene.rules.strategy;
    if (!rules || !row?.rows) return undefined;
    const active = row.starts_in_ms[0] === 0;
    const left = active ? row.remaining_ms[0]! : row.starts_in_ms[0]!;
    return {
        at: { x: row.x[0]!, y: row.y[0]! }, active, seconds: Math.ceil(left / 1000),
        radius: rules.radius, rate: rules.vp_per_second * row.reward_pct[0]! / 100,
        decisive: row.decisive[0] === 1, controller: row.controller[0]!,
    };
}

// 正在进行的磁暴，或者 notice 秒以内要来的那一次。
export function stormAt(scene: Scene, tick: number, notice: number): { active: boolean; seconds: number } | undefined {
    const now = tick * scene.tick_ms;
    const storm = scene.storms.find((span) => now < span.end_ms);
    if (storm === undefined || now < storm.start_ms - notice * 1000) return undefined;
    const active = now >= storm.start_ms;
    return { active, seconds: Math.ceil(((active ? storm.end_ms : storm.start_ms) - now) / 1000) };
}

export function parseScene(text: string): Scene {
    const data = JSON.parse(text) as SceneData;
    if (data.format !== FORMAT) {
        throw new Error(`场景格式 ${data.format}，播放器支持 ${FORMAT}`);
    }
    checkLayout(data.layout);
    checkCodes(data.codes, CODES, "codes");
    const terrain = new Uint8Array(data.map.terrain.length);
    for (let index = 0; index < terrain.length; index += 1) {
        terrain[index] = data.map.terrain.charCodeAt(index) - 48;
    }
    const relief = reliefOf({
        side: data.map.side,
        terrain,
        heights: data.map.high,
        wall: data.map.terrain_names.indexOf("wall"),
        river: data.map.terrain_names.indexOf("river"),
        cliffWidth: data.rules.map.cliff_width,
        rampCells: data.map.ramp_cells,
        fordCells: data.map.ford_cells,
    });
    return {
        ...data,
        terrain,
        relief,
        extent: data.map.side * data.map.cell,
        ticksPerSecond: 1000 / data.tick_ms,
        teamOf: new Map(data.players.map((player) => [player.id, player.team])),
    };
}

// Why: 平面画法按格子上色；浅滩、坡道、断崖压过底下的地形，高地上的平地换成高地的颜色，矿脉和枢纽保持原色。
export function paletteKey(scene: Scene, cell: number): string {
    const relief = scene.relief;
    const name = scene.map.terrain_names[scene.terrain[cell]!] ?? "plain";
    if (relief.ford[cell] === 1) {
        return "ford";
    }
    if (relief.ramp[cell] === 1) {
        return "ramp";
    }
    if (relief.cliff[cell] === 1) {
        return "cliff";
    }
    return name === "plain" && relief.high[cell] === 1 ? "high" : name;
}

export function terrainCode(scene: Scene, name: string): number {
    return scene.map.terrain_names.indexOf(name);
}

export function isSoldier(kind: string | undefined): boolean {
    return kind === "infantry" || kind === "assault";
}
