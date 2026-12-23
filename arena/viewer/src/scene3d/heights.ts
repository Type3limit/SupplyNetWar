import type { Scene } from "../scene.js";
import { onDeck, type Crossing } from "./deck.js";
import { massif, nodeAt, type Massif } from "./massif.js";
import { mouths, type Mouth } from "./mouths.js";

// Why: 数值取自《引擎实现说明》8.9 的地面高度，单位是格。
export const LEVEL = {
    low: 0,
    high: 3,
    river: -0.9,
    ford: -0.5,
    water: -0.35,
} as const;

// 山顶低于这个高度，镜头避让时只看它以下的地形。
export const SUMMIT = 11.5;
const SHOULDER = 8;

export const GROUND = { low: 0, high: 1, ramp: 2, ford: 3, river: 4, cliff: 5, rock: 6 } as const;

const REFERENCE_REACH = 12;
// Why: 每格中心的高度不变，格子之间按各自的核函数加权混合：能走的平地核最尖，交界处的坡只占边界两侧很窄的一条，四周同高的格子整格是平的；河谷和浅滩的核较宽，河岸是缓坡；坡道的核最宽，坡面连续。阶梯状排列的岩壁和河谷混合后轮廓变成斜线和圆角（《引擎实现说明》8.9）。
const SHARPNESS = [5, 5, 1.2, 2, 1.7, 1.6, 5];
const CLIFF_RELIEF = 0.75;
const BED_RELIEF = 0.06;
const LAYER = 1.5;
const SCREE = 1.2;
const FAR = 0xffff;

export const SAMPLES_PER_CELL = 4;

export interface Heights {
    side: number;
    kinds: Uint8Array;
    cells: Float32Array;
    reference: Float32Array;
    stride: number;
    samples: Float32Array;
    bridges: readonly Crossing[];
    growth: Uint8Array | null;
    massif: Massif;
    mouths: Mouth[];
}

export function hash(i: number, j: number): number {
    let h = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j + 0x3c6ef372, 0x165667b1);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t: number): number {
    return t * t * (3 - 2 * t);
}

export function noise(x: number, y: number): number {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const u = smooth(x - i);
    const v = smooth(y - j);
    const a = hash(i, j);
    const b = hash(i + 1, j);
    const c = hash(i, j + 1);
    const d = hash(i + 1, j + 1);
    return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

function eachNeighbor(side: number, cell: number, visit: (near: number) => void): void {
    const i = cell % side;
    const j = (cell - i) / side;
    for (let nj = Math.max(j - 1, 0); nj <= Math.min(j + 1, side - 1); nj += 1) {
        for (let ni = Math.max(i - 1, 0); ni <= Math.min(i + 1, side - 1); ni += 1) {
            if (ni !== i || nj !== j) {
                visit(nj * side + ni);
            }
        }
    }
}

function rampSteps(side: number, ramp: Uint8Array, source: (cell: number) => boolean): Uint16Array {
    const steps = new Uint16Array(side * side).fill(FAR);
    let frontier: number[] = [];
    for (let cell = 0; cell < side * side; cell += 1) {
        if (source(cell)) {
            steps[cell] = 0;
            frontier.push(cell);
        }
    }
    while (frontier.length > 0) {
        const next: number[] = [];
        for (const cell of frontier) {
            eachNeighbor(side, cell, (near) => {
                if (ramp[near] === 1 && steps[near] === FAR) {
                    steps[near] = steps[cell]! + 1;
                    next.push(near);
                }
            });
        }
        frontier = next;
    }
    return steps;
}

export function classify(scene: Scene): Uint8Array {
    const side = scene.map.side;
    const wall = scene.map.terrain_names.indexOf("wall");
    const river = scene.map.terrain_names.indexOf("river");
    const { high, cliff, ramp, ford } = scene.relief;
    const kinds = new Uint8Array(side * side);
    for (let cell = 0; cell < side * side; cell += 1) {
        const terrain = scene.terrain[cell];
        if (terrain === wall) {
            kinds[cell] = cliff[cell] === 1 ? GROUND.cliff : GROUND.rock;
        } else if (terrain === river) {
            kinds[cell] = GROUND.river;
        } else if (ford[cell] === 1) {
            kinds[cell] = GROUND.ford;
        } else if (ramp[cell] === 1) {
            kinds[cell] = GROUND.ramp;
        } else {
            kinds[cell] = high[cell] === 1 ? GROUND.high : GROUND.low;
        }
    }
    return kinds;
}

export function walkable(kind: number): boolean {
    return kind !== GROUND.river && kind !== GROUND.cliff && kind !== GROUND.rock;
}

// Why: 台地的边沿朝外塌下去一截，草从台面一直长到崖边，只有几处拱起一段石梁；整圈都高出台面就成了城墙。
function rim(side: number, kinds: Uint8Array, cell: number): number {
    const i = cell % side;
    const j = (cell - i) / side;
    let brink = false;
    eachNeighbor(side, cell, (near) => {
        brink ||= kinds[near] === GROUND.low || kinds[near] === GROUND.ford || kinds[near] === GROUND.river;
    });
    return (brink ? -0.7 : 0) + 1.7 * Math.max(0, noise(i / 6.5 + 11, j / 6.5 - 3) - 0.05) + 0.12 * noise(i / 1.9, j / 1.9 + 5);
}

// Why: 坡道格按只经过坡道格走到两头的步数在低地和台地之间插值，从低地一侧走上台地时高度一格一格地升（《引擎实现说明》8.9）。
function cellHeights(side: number, kinds: Uint8Array, ramp: Uint8Array): Float32Array {
    const towardLow = rampSteps(side, ramp, (cell) => kinds[cell] === GROUND.low || kinds[cell] === GROUND.ford);
    const towardHigh = rampSteps(side, ramp, (cell) => kinds[cell] === GROUND.high);
    const heights = new Float32Array(side * side);
    for (let cell = 0; cell < side * side; cell += 1) {
        switch (kinds[cell]) {
            case GROUND.high:
                heights[cell] = LEVEL.high;
                break;
            case GROUND.ford:
                heights[cell] = LEVEL.ford;
                break;
            case GROUND.river:
                heights[cell] = LEVEL.river;
                break;
            case GROUND.cliff:
                heights[cell] = LEVEL.high + rim(side, kinds, cell);
                break;
            case GROUND.ramp: {
                const a = towardLow[cell]!;
                const b = towardHigh[cell]!;
                heights[cell] = b === FAR ? LEVEL.low : a === FAR ? LEVEL.high : (LEVEL.high * a) / (a + b);
                break;
            }
            default:
                heights[cell] = LEVEL.low;
        }
    }
    return heights;
}

export function referenceHeights(side: number, cells: Float32Array): Float32Array {
    const stride = side + 1;
    const prefix = new Float64Array(stride * stride);
    for (let j = 0; j < side; j += 1) {
        for (let i = 0; i < side; i += 1) {
            prefix[(j + 1) * stride + i + 1] = cells[j * side + i]! + prefix[j * stride + i + 1]! + prefix[(j + 1) * stride + i]! - prefix[j * stride + i]!;
        }
    }
    const window = (2 * REFERENCE_REACH + 1) ** 2;
    const reference = new Float32Array(side * side);
    for (let j = 0; j < side; j += 1) {
        const top = Math.max(j - REFERENCE_REACH, 0);
        const bottom = Math.min(j + REFERENCE_REACH + 1, side);
        for (let i = 0; i < side; i += 1) {
            const left = Math.max(i - REFERENCE_REACH, 0);
            const right = Math.min(i + REFERENCE_REACH + 1, side);
            const sum = prefix[bottom * stride + right]! - prefix[top * stride + right]! - prefix[bottom * stride + left]! + prefix[top * stride + left]!;
            reference[j * side + i] = sum / window;
        }
    }
    return reference;
}

function ridged(x: number, y: number): number {
    const a = 1 - Math.abs(noise(x, y));
    const b = 1 - Math.abs(noise(x * 2.1 + 13, y * 2.1 - 7));
    const c = 1 - Math.abs(noise(x * 4.3 - 29, y * 4.3 + 3));
    return (a * a + 0.5 * b * b + 0.25 * c * c) / 1.75;
}

// Why: 岩壁按岩壁占比加上脊状噪声的起伏，越靠岩壁中间越嶙峋；河谷的河床加一层很浅的起伏，浅滩能走，不加。起伏只由世界坐标决定，相邻格子共用的边上取值相同，网格没有裂缝。
function relief(x: number, y: number, wall: number, wet: number): number {
    const rock = wall > 0 ? wall * wall * CLIFF_RELIEF * (ridged(x / 1.9, y / 1.9) - 0.35 + 0.35 * noise(x / 0.7 + 41, y / 0.7 - 17)) : 0;
    const bed = wet > 0 ? wet * BED_RELIEF * noise(x / 0.9 - 5, y / 0.9 + 23) : 0;
    return rock + bed;
}

export interface Blend {
    height: number;
    wall: number;
    wet: number;
}

// Why: 一点受中心离它不到 1 格（按 x、y 分别算）的至多四个格子影响，权重是两个方向的帐篷函数各自按格子的尖锐度取幂再相乘。
export function blendAt(side: number, kinds: Uint8Array, cells: Float32Array, x: number, y: number, visit: (cell: number, weight: number) => void): Blend {
    let sum = 0;
    let total = 0;
    let walls = 0;
    let wets = 0;
    const i0 = Math.max(Math.floor(x - 0.5), 0);
    const j0 = Math.max(Math.floor(y - 0.5), 0);
    for (let j = j0; j <= Math.min(j0 + 1, side - 1); j += 1) {
        const ty = 1 - Math.abs(y - (j + 0.5));
        if (ty <= 0) {
            continue;
        }
        for (let i = i0; i <= Math.min(i0 + 1, side - 1); i += 1) {
            const tx = 1 - Math.abs(x - (i + 0.5));
            if (tx <= 0) {
                continue;
            }
            const cell = j * side + i;
            const kind = kinds[cell]!;
            const sharpness = SHARPNESS[kind]!;
            const weight = Math.pow(tx * ty, sharpness);
            visit(cell, weight);
            sum += weight * cells[cell]!;
            total += weight;
            walls += kind === GROUND.cliff ? weight : 0;
            wets += kind === GROUND.river ? weight : 0;
        }
    }
    return { height: sum / total, wall: walls / total, wet: wets / total };
}

function ignore(): void {
    return;
}

function uniformCell(side: number, kinds: Uint8Array, cells: Float32Array, cell: number): boolean {
    const kind = kinds[cell]!;
    if (!walkable(kind) || kind === GROUND.ford) {
        return false;
    }
    let same = true;
    eachNeighbor(side, cell, (near) => {
        same &&= cells[near] === cells[cell] && walkable(kinds[near]!) && kinds[near] !== GROUND.ford;
    });
    return same;
}

// Why: 河道斜穿方格时在交界处用径向权重放缓岸坡。保留格心和纯平地采样，拾取、涉水和渲染共用同一高度场。
function bankHeight(side: number, kinds: Uint8Array, x: number, z: number, original: number): number {
    if (x % 1 === 0.5 && z % 1 === 0.5) return original;
    let sum = 0;
    let wet = 0;
    let depth = 0;
    for (let j = Math.max(0, Math.floor(z - 1)); j <= Math.min(side - 1, Math.floor(z + 1)); j += 1) {
        for (let i = Math.max(0, Math.floor(x - 1)); i <= Math.min(side - 1, Math.floor(x + 1)); i += 1) {
            const falloff = 1 - ((i + 0.5 - x) ** 2 + (j + 0.5 - z) ** 2) / 2.25;
            if (falloff <= 0) continue;
            const weight = falloff ** 2;
            const kind = kinds[j * side + i];
            sum += weight;
            if (kind === GROUND.low) continue;
            if (kind !== GROUND.ford && kind !== GROUND.river) return original;
            wet += weight;
            depth += weight * (kind === GROUND.river ? LEVEL.river : LEVEL.ford);
        }
    }
    if (wet === 0 || wet === sum) return original;
    const level = wet / sum;
    const eroded = level + 0.14 * noise(x * 0.92, z * 0.92) + 0.06 * noise(z * 2.5, x * 2.5);
    const t = smooth(Math.max(0, Math.min(1, (eroded - 0.10) / 0.8)));
    const shaped = (depth / wet) * t;
    return 0.12 * original + 0.88 * shaped;
}

// Why: 斜向岩壁的轮廓沿相邻格的径向权重过渡。保留格心，避免沿边界反复出现等宽的竖槽。
function escarpment(side: number, kinds: Uint8Array, cells: Float32Array, x: number, z: number, original: number): number {
    if (x % 1 === 0.5 && z % 1 === 0.5) return original;
    let wall = 0;
    let peak = 0;
    let land = 0;
    let base = 0;
    for (let j = Math.max(0, Math.floor(z) - 1); j <= Math.min(side - 1, Math.floor(z) + 1); j += 1) {
        for (let i = Math.max(0, Math.floor(x) - 1); i <= Math.min(side - 1, Math.floor(x) + 1); i += 1) {
            const falloff = 1 - ((i + 0.5 - x) ** 2 + (j + 0.5 - z) ** 2) / 1.96;
            if (falloff <= 0) continue;
            const w = falloff * falloff;
            const k = j * side + i;
            if (kinds[k] === GROUND.cliff) {
                wall += w;
                peak += w * cells[k]!;
            } else {
                land += w;
                base += w * cells[k]!;
            }
        }
    }
    if (wall === 0 || land === 0) return original;
    const f = wall / (wall + land);
    const cut = 0.115 * noise(x * 0.86, z * 0.86) + 0.049 * noise(x * 2.8, z * 2.8);
    const blend = smooth(Math.max(0, Math.min(1, (f - 0.27 + cut) * 2.3)));
    const lip = 0.18 * noise(x * 1.23 - 9, z * 1.23 + 7) + 0.16 * (ridged(x * 2, z * 2) - 0.55);
    const y = base / land * (1 - blend) + (peak / wall + lip) * blend;
    return original * 0.15 + y * 0.85;
}

function surfaceSamples(side: number, kinds: Uint8Array, cells: Float32Array): Float32Array {
    const stride = side * SAMPLES_PER_CELL + 1;
    const samples = new Float32Array(stride * stride);
    const done = new Uint8Array(stride * stride);
    for (let cell = 0; cell < side * side; cell += 1) {
        if (!uniformCell(side, kinds, cells, cell)) {
            continue;
        }
        const i = cell % side;
        const j = (cell - i) / side;
        for (let sj = j * SAMPLES_PER_CELL; sj <= (j + 1) * SAMPLES_PER_CELL; sj += 1) {
            for (let si = i * SAMPLES_PER_CELL; si <= (i + 1) * SAMPLES_PER_CELL; si += 1) {
                samples[sj * stride + si] = cells[cell]!;
                done[sj * stride + si] = 1;
            }
        }
    }
    for (let sj = 0; sj < stride; sj += 1) {
        for (let si = 0; si < stride; si += 1) {
            const at = sj * stride + si;
            if (done[at] === 1) {
                continue;
            }
            const x = si / SAMPLES_PER_CELL;
            const y = sj / SAMPLES_PER_CELL;
            const blend = blendAt(side, kinds, cells, x, y, ignore);
            const raw = blend.height + relief(x, y, blend.wall, blend.wet);
            if (blend.wall > 0) samples[at] = escarpment(side, kinds, cells, x, y, raw);
            else if (blend.height <= 0) samples[at] = bankHeight(side, kinds, x, y, raw);
            else samples[at] = raw;
        }
    }
    return samples;
}

// Why: 岩层软硬相间，坡面一截陡、一截平地交替；平台上存得住雪和草，陡处露出岩石。山脚往外摊成碎石坡，不是从平地上直着立起来。
function bedded(rise: number, x: number, z: number): number {
    const layer = (rise + 0.12 * x - 0.07 * z + 0.9 * noise(x / 9 + 2, z / 9) + 0.3 * noise(x / 2.3, z / 2.3 - 8)) / LAYER;
    const part = layer - Math.floor(layer);
    const step = smooth(Math.max(0, Math.min(1, (part - 0.42) / 0.5))) - part;
    const firm = Math.min(1, Math.max(0, (rise - 0.7) / 1.1)) * (0.52 + 0.4 * noise(x / 13 - 6, z / 13 + 3));
    const foot = rise < SCREE ? rise * rise / (2 * SCREE) : rise - SCREE / 2;
    return foot + step * LAYER * firm;
}

// 山在 (x, z) 处的高度；这里没有山时返回负无穷。
export function mountainAt(side: number, { height, inside }: Massif, x: number, z: number): number {
    const a = nodeAt(side, x, z);
    const b = nodeAt(side, x + 0.25, z + 0.25);
    if (!inside[a] && !inside[b]) return -Infinity;
    const level = bedded((height[a]! + height[b]!) / 2, x, z);
    return level < SHOULDER ? level : SUMMIT - (SUMMIT - SHOULDER) * Math.exp((SHOULDER - level) / (SUMMIT - SHOULDER));
}

function raise(side: number, kinds: Uint8Array, cells: Float32Array, samples: Float32Array): Massif {
    const stride = side * SAMPLES_PER_CELL + 1;
    // Why: 台地的断崖也算进山的占地，山挨着台地时一直长到崖上，中间没有沟；单独的台地只有两格宽的断崖，长出来的山低于断崖，不起作用。
    const solid = kinds.map(kind => (kind === GROUND.rock || kind === GROUND.cliff ? 1 : 0));
    const found = massif(side, solid, (x, z) => (x < 0 || z < 0 || x > side || z > side ? 0 : samples[(z * stride + x) * SAMPLES_PER_CELL]!));
    for (let sj = 0; sj < stride; sj += 1) {
        for (let si = 0; si < stride; si += 1) {
            const at = sj * stride + si;
            samples[at] = Math.max(samples[at]!, mountainAt(side, found, si / SAMPLES_PER_CELL, sj / SAMPLES_PER_CELL));
        }
    }
    for (let cell = 0; cell < side * side; cell += 1) {
        if (kinds[cell] !== GROUND.rock) continue;
        const i = cell % side;
        const j = (cell - i) / side;
        cells[cell] = samples[(j + 0.5) * SAMPLES_PER_CELL * stride + (i + 0.5) * SAMPLES_PER_CELL]!;
    }
    return found;
}

const cache = new WeakMap<Scene, Heights>();

export function heightsOf(scene: Scene): Heights {
    const cached = cache.get(scene);
    if (cached !== undefined) {
        return cached;
    }
    const side = scene.map.side;
    const kinds = classify(scene);
    const cells = cellHeights(side, kinds, scene.relief.ramp);
    // Why: 岩壁的格子先当成平地，山体再长在上面；留出来的山脚和四周的平地连成一片。
    const samples = surfaceSamples(side, kinds.map(kind => (kind === GROUND.rock ? GROUND.low : kind)), cells);
    const found = raise(side, kinds, cells, samples);
    const heights = {
        side,
        kinds,
        cells,
        reference: referenceHeights(side, cells),
        stride: side * SAMPLES_PER_CELL + 1,
        samples,
        bridges: [],
        growth: null,
        massif: found,
        mouths: mouths(side, kinds),
    };
    cache.set(scene, heights);
    return heights;
}

// Why: 采样点之间按网格的三角形插值，和画出来的地面一致：每个采样方块沿左上到右下的对角线分成两个三角形。
export function bedAt(heights: Heights, x: number, y: number): number {
    const { side, stride, samples } = heights;
    const fx = Math.min(Math.max(x, 0), side) * SAMPLES_PER_CELL;
    const fy = Math.min(Math.max(y, 0), side) * SAMPLES_PER_CELL;
    const i = Math.min(Math.floor(fx), stride - 2);
    const j = Math.min(Math.floor(fy), stride - 2);
    const u = fx - i;
    const v = fy - j;
    const a = samples[j * stride + i]!;
    const b = samples[j * stride + i + 1]!;
    const c = samples[(j + 1) * stride + i]!;
    const d = samples[(j + 1) * stride + i + 1]!;
    return u >= v ? a + (b - a) * u + (d - b) * v : a + (c - a) * v + (d - c) * u;
}

export function groundAt(heights: Heights, x: number, z: number): number {
    const bed = bedAt(heights, x, z);
    const deck = onDeck(heights.bridges, x, z);
    return deck === undefined ? bed : Math.max(deck, bed);
}

export function grassHeight(heights: Heights, x: number, z: number): number {
    const { side, growth } = heights;
    if (!growth || x < 0.5 || z < 0.5 || x >= side - 0.5 || z >= side - 0.5) return 0;
    const i = Math.floor(x - 0.5);
    const j = Math.floor(z - 0.5);
    const k = j * side + i;
    const u = x - i - 0.5;
    const v = z - j - 0.5;
    const a = growth[k]! * (1 - u) + growth[k + 1]! * u;
    const b = growth[k + side]! * (1 - u) + growth[k + side + 1]! * u;
    return (a * (1 - v) + b * v) / 255;
}

export function submerged(heights: Heights, x: number, z: number): boolean {
    const kind = heights.kinds[Math.floor(z) * heights.side + Math.floor(x)];
    if (kind !== GROUND.river && kind !== GROUND.ford) return false;
    const deck = onDeck(heights.bridges, x, z);
    return deck === undefined || deck < LEVEL.water;
}

export function referenceAt(heights: Heights, x: number, y: number): number {
    const { side, reference } = heights;
    const fx = Math.min(Math.max(x - 0.5, 0), side - 1);
    const fy = Math.min(Math.max(y - 0.5, 0), side - 1);
    const i = Math.min(Math.floor(fx), side - 2);
    const j = Math.min(Math.floor(fy), side - 2);
    const u = fx - i;
    const v = fy - j;
    const top = reference[j * side + i]! * (1 - u) + reference[j * side + i + 1]! * u;
    const bottom = reference[(j + 1) * side + i]! * (1 - u) + reference[(j + 1) * side + i + 1]! * u;
    return top * (1 - v) + bottom * v;
}
