import { reliefOf, type Relief } from "./relief.js";
import { checkCodes, checkLayout, CODES, FORMAT, type Layout } from "./schema.js";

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
}

export interface RulesData {
    engineering?: { build_range: number; clear_range: number; fort_capacity: number; fort_damage_pct: number; station_range: number; station_capacity: number; unload_rate: number };
    features?: { strategy?: boolean };
    strategy?: { period_ms: number; notice_ms: number; window_ms: number; radius: number; reserve_range: number; vp_per_second: number };
    units: Record<string, KindSpec>;
    structures: Record<string, KindSpec>;
    network: { link_range: number; build_range: number };
    economy: { core_income: number; extractor_income: number; hub_vp: number };
    supply: { range: number; regen: number; decay: number; truck_range: number; truck_give: number; truck_load: number };
    combat: { acquire_extra: number };
    map: { cliff_width: number; garrison_capacity?: number; evacuate_hp_pct?: number; garrison_range_bonus?: number };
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
        hubs: Point[];
        houses?: Point[];
    };
    players: PlayerInfo[];
    teams: TeamInfo[];
    unit_kinds: string[];
    structure_kinds: string[];
    power_names: string[];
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

export function objectiveAt(scene: Scene, time: number): { at: Point; active: boolean; seconds: number; radius: number; rate: number } | undefined {
    const rules = scene.rules.strategy;
    if (!scene.rules.features?.strategy || !rules || scene.map.hubs.length === 0) return undefined;
    const now = Math.floor(time) * scene.tick_ms;
    const phase = now % rules.period_ms;
    const round = Math.floor(now / rules.period_ms);
    const active = round > 0 && phase < rules.window_ms;
    const left = (active ? rules.window_ms : rules.period_ms) - phase;
    if (!active && (left > rules.notice_ms || now + left >= scene.max_time_ms)) return undefined;
    const center = scene.extent / 2;
    const distance = (p: Point) => (p.x - center) ** 2 + (p.y - center) ** 2;
    const order = scene.map.hubs.slice().sort((a, b) => distance(a) - distance(b) || a.y - b.y || a.x - b.x);
    const at = order[(active ? round - 1 : round) % order.length]!;
    return { at, active, seconds: Math.ceil(left / 1000), radius: rules.radius, rate: rules.vp_per_second };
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
