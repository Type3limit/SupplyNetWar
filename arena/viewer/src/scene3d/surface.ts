import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RedFormat, RepeatWrapping, RGBAFormat } from "three";
import { uplands } from "./uplands.js";
import { woodland, type Planting } from "./woods.js";
import { Screening } from "./screening.js";
import { crossings } from "./crossings.js";
import type { Crossing } from "./deck.js";
import { villages, parcels, type Rural } from "./rural.js";
import type { Scene } from "../scene.js";
import { GROUND, hash, noise, walkable, type Heights } from "./heights.js";

const ROAD_SCALE = 4;
const SHOULDER = 3;
const GRAIN_SIZE = 512;

function filtered(map: DataTexture): DataTexture {
    map.minFilter = LinearMipmapLinearFilter;
    map.magFilter = LinearFilter;
    map.generateMipmaps = true;
    map.needsUpdate = true;
    return map;
}

function byte(value: number): number {
    return Math.max(0, Math.min(255, Math.round(value * 255)));
}

// Why: 四个通道保存不同尺度的连续噪声，所有材质共用一份带 mipmap 的纹理，远景无需逐像素重算高频噪声。
export function grainTexture(): DataTexture {
    const n = GRAIN_SIZE;
    const data = new Uint8Array(n * n * 4);
    const levels: Float32Array[] = [];
    for (let period = 64; period >= 1; period /= 2) {
        const side = n / period;
        const lattice = Float32Array.from({ length: side * side }, (_, k) => hash(k, side + 13));
        const layer = new Float32Array(n * n);
        for (let y = 0; y < n; y += 1) {
            const j = Math.floor(y / period);
            const a = j * side;
            const b = ((j + 1) % side) * side;
            const v = y / period - j;
            const t = v * v * (3 - 2 * v);
            for (let x = 0; x < n; x += 1) {
                const i = Math.floor(x / period);
                const next = (i + 1) % side;
                const u = x / period - i;
                const s = u * u * (3 - 2 * u);
                const left = lattice[a + i]! * (1 - t) + lattice[b + i]! * t;
                const right = lattice[a + next]! * (1 - t) + lattice[b + next]! * t;
                layer[y * n + x] = left + (right - left) * s;
            }
        }
        levels.push(layer);
    }
    const [a, b, c, d, e, f, g] = levels;
    for (let i = 0; i < n * n; i += 1) {
        data[i * 4] = byte(a![i]! * 0.45 + b![i]! * 0.28 + c![i]! * 0.16 + d![i]! * 0.08 + e![i]! * 0.03);
        data[i * 4 + 1] = byte(c![i]! * 0.46 + d![i]! * 0.27 + e![i]! * 0.17 + f![i]! * 0.1);
        data[i * 4 + 2] = byte(0.6 * e![i]! + 0.25 * f![i]! + 0.15 * g![i]!);
        data[i * 4 + 3] = byte(g![i]!);
    }
    const map = filtered(new DataTexture(data, n, n, RGBAFormat));
    map.wrapS = map.wrapT = RepeatWrapping;
    return map;
}

// Why: 将地表草茎和碎石的明度、高度分别烘焙进两对通道，镜头拉远后由 mipmap 消除细节闪烁。
function litterTexture(): DataTexture {
    const n = GRAIN_SIZE;
    const mask = n - 1;
    const data = new Uint8Array(n * n * 4);
    const offset = (x: number, z: number): number => (((z & mask) * n + (x & mask)) << 2);
    for (let i = 0; i < n * n; i += 1) {
        const t = hash(i, 700);
        data[4 * i] = 37 + t * 92;
        data[4 * i + 1] = 36 + t * 35;
        data[4 * i + 2] = 66 + t * 96;
        data[4 * i + 3] = 39 + hash(i, 701) * 64;
    }
    for (let i = 0; i < 12500; i += 1) {
        const x = hash(i, 721) * n;
        const z = hash(i, 722) * n;
        const face = hash(i, 723) * Math.PI * 2;
        for (let blade = 0; blade < 4; blade += 1) {
            const k = i * 4 + blade;
            const angle = face + (hash(k, 724) - 0.5) * 2.7;
            const dx = Math.cos(angle);
            const dz = Math.sin(angle);
            const length = 3 + 10 * hash(k, 725);
            const tint = 0.3 + 0.7 * hash(k, 726);
            const lift = 0.2 + 0.8 * hash(k, 727);
            for (let j = 0; j <= length; j += 1) {
                const t = j / length;
                const px = Math.floor(x + dx * j + t * t * 2.7);
                const pz = Math.floor(z + dz * j);
                const id = offset(px, pz);
                const shade = offset(px + 1, pz - 1);
                const h = (0.3 + 0.68 * t) * lift * 255;
                if (data[id + 1]! >= h) continue;
                data[id] = 32 + (95 + 128 * t) * tint;
                data[id + 1] = h;
                if (data[shade + 1]! < h) data[shade] = data[shade]! * 0.64;
            }
        }
    }
    for (let i = 0; i < 4200; i += 1) {
        const x = Math.floor(hash(i, 752) * n);
        const z = Math.floor(hash(i, 753) * n);
        const r = 1.1 + 5.7 * hash(i, 754) ** 4;
        const d = Math.ceil(r);
        const skew = hash(i, 755) * 0.9 - 0.45;
        const tint = 48 + hash(i, 756) * 116;
        for (let v = -d; v <= d; v += 1) {
            for (let u = -d; u <= d; u += 1) {
                const id = offset(x + u, z + v);
                const dist = ((u + v * skew) ** 2 + 1.66 * v * v) / (r * r);
                if (dist > 1.38) continue;
                if (dist > 0.90 + hash(id, 757) * 0.22) {
                    data[id + 2] = data[id + 2]! * 0.65;
                    continue;
                }
                const up = Math.sqrt(1 - Math.min(1, dist));
                data[id + 2] = Math.min(255, tint + up * 52 + (v - u) * 26 / r);
                data[id + 3] = 82 + up * (83 + 11 * r);
            }
        }
    }
    const map = filtered(new DataTexture(data, n, n, RGBAFormat));
    map.wrapS = map.wrapT = RepeatWrapping;
    map.anisotropy = 4;
    return map;
}

function distanceField(side: number, kinds: Uint8Array, a: number, b: number): Float32Array {
    const field = Float32Array.from(kinds, k => k === a || k === b ? 0 : 16);
    for (const d of [1, -1]) {
        let i = d > 0 ? 0 : field.length - 1;
        for (let z = 0; z < side; z += 1) {
            for (let x = 0; x < side; x += 1, i += d) {
                let distance = field[i]!;
                if (x > 0) distance = Math.min(distance, field[i - d]! + 1);
                if (z > 0) {
                    const row = i - side * d;
                    distance = Math.min(distance, field[row]! + 1);
                    if (x > 0) distance = Math.min(distance, field[row - d]! + Math.SQRT2);
                    if (x < side - 1) distance = Math.min(distance, field[row + d]! + Math.SQRT2);
                }
                field[i] = distance;
            }
        }
    }
    return field;
}

function stamp(data: Uint8Array, width: number, x: number, z: number): void {
    const cx = x * ROAD_SCALE - 0.5;
    const cz = z * ROAD_SCALE - 0.5;
    const r = SHOULDER * ROAD_SCALE;
    const lastX = Math.min(Math.floor(cx + r), width - 1);
    const lastZ = Math.min(Math.floor(cz + r), width - 1);
    for (let j = Math.max(0, Math.ceil(cz - r)); j <= lastZ; j += 1) {
        for (let i = Math.max(0, Math.ceil(cx - r)); i <= lastX; i += 1) {
            const at = j * width + i;
            const distance = Math.sqrt((i - cx) ** 2 + (j - cz) ** 2) / r;
            data[at] = Math.min(data[at]!, byte(distance));
        }
    }
}

function track(data: Uint8Array, side: number, cells: number[]): void {
    const points = cells.map(k => [k % side + 0.5, Math.floor(k / side) + 0.5] as const);
    let x = points[0]![0];
    let z = points[0]![1];
    for (let i = 0; i < points.length; i += 1) {
        let px = 0;
        let pz = 0;
        for (let j = -3; j <= 3; j += 1) {
            const p = points[Math.min(Math.max(i + j, 0), points.length - 1)]!;
            px += p[0] * (4 - Math.abs(j)) / 16;
            pz += p[1] * (4 - Math.abs(j)) / 16;
        }
        for (let step = 1; step <= 5; step += 1) {
            stamp(data, side * ROAD_SCALE, x + (px - x) * step / 5, z + (pz - z) * step / 5);
        }
        x = px;
        z = pz;
    }
}

interface Edge {
    a: number;
    b: number;
    length: number;
}

// Why: 土路只从公开地形和中立资源点生成。由各点同时向外扩展，在相邻区域相遇处回溯，沿山脚和浅滩连接成林。
function tracks(scene: Scene, heights: Heights, waypoints: { x: number; z: number }[]): Uint8Array {
    const { side, kinds } = heights;
    const layer = new Uint8Array(side * side * ROAD_SCALE ** 2).fill(255);
    const nodes = [...scene.map.hubs, ...scene.map.ores, ...waypoints.map(p => ({ x: p.x * scene.map.cell, y: p.z * scene.map.cell }))];
    const region = new Int16Array(kinds.length).fill(-1);
    const parent = new Int32Array(kinds.length).fill(-1);
    const distance = new Float32Array(kinds.length).fill(Infinity);
    const price = new Float32Array(kinds.length);
    const buckets: number[][] = [];
    const edges = new Map<number, Edge>();
    const add = (k: number, cost: number): void => {
        distance[k] = cost;
        (buckets[cost] ??= []).push(k);
    };
    for (let k = 0; k < kinds.length; k += 1) {
        if (!walkable(kinds[k]!)) continue;
        const x = k % side;
        const z = Math.floor(k / side);
        price[k] = 10 + noise(x / 18, z / 18) * 3 + noise(x / 6, z / 6) * 1.4;
    }
    nodes.forEach((point, index) => {
        const k = Math.floor(point.y / scene.map.cell) * side + Math.floor(point.x / scene.map.cell);
        if (price[k] === 0 || region[k]! >= 0) return;
        region[k] = index;
        add(k, 0);
    });
    for (let cost = 0; cost < buckets.length; cost += 1) {
        const bucket = buckets[cost];
        if (bucket === undefined) continue;
        for (const k of bucket) {
            if (cost !== distance[k]) continue;
            const x = k % side;
            const z = Math.floor(k / side);
            for (let y = Math.max(0, z - 1); y <= Math.min(side - 1, z + 1); y += 1) {
                for (let i = Math.max(0, x - 1); i <= Math.min(side - 1, x + 1); i += 1) {
                    const n = y * side + i;
                    if (price[n] === 0 || n === k) continue;
                    const diagonal = x !== i && y !== z;
                    const next = cost + Math.round(price[n]! * (diagonal ? Math.SQRT2 : 1));
                    if (next >= distance[n]!) continue;
                    region[n] = region[k]!;
                    parent[n] = k;
                    add(n, next);
                }
            }
        }
    }
    for (let k = 0; k < kinds.length; k += 1) {
        const i = region[k]!;
        if (i < 0) continue;
        for (const n of [k + 1, k + side]) {
            if (n >= kinds.length || (n === k + 1 && n % side === 0)) continue;
            const j = region[n]!;
            if (j < 0 || i === j) continue;
            const key = Math.min(i, j) * nodes.length + Math.max(i, j);
            const length = distance[k]! + distance[n]!;
            if (length < (edges.get(key)?.length ?? Infinity)) edges.set(key, { a: k, b: n, length });
        }
    }
    const group = nodes.map((_, i) => i);
    const trace = (k: number): number[] => {
        const path: number[] = [];
        for (let at = k; at >= 0; at = parent[at]!) path.push(at);
        return path;
    };
    for (const { a, b } of [...edges.values()].sort((p, q) => p.length - q.length)) {
        const first = group[region[a]!]!;
        const second = group[region[b]!]!;
        if (first === second) continue;
        track(layer, side, [...trace(a).reverse(), ...trace(b)]);
        for (let i = 0; i < group.length; i += 1) {
            if (group[i] === second) group[i] = first;
        }
    }
    return layer;
}

export type Season = "autumn" | "winter";

export function seasonOf(seed: string): Season {
    const low = Number.parseInt(seed.slice(-8), 16);
    const high = Number.parseInt(seed.slice(0, -8), 16);
    return hash(low, high) < 0.5 ? "winter" : "autumn";
}

export class Surface {
    readonly season: Season;
    readonly terrain: DataTexture;
    readonly heights: Heights;
    readonly trees: Planting[];
    readonly bridges: Crossing[];
    readonly rural: Rural;
    readonly cover: DataTexture;
    readonly screening: Screening;
    readonly roads: DataTexture;
    readonly litter = litterTexture();
    readonly shore: Float32Array;
    readonly rock: Float32Array;

    constructor(scene: Scene, heights: Heights) {
        this.season = seasonOf(scene.setup.seed);
        const { side, kinds } = heights;
        this.shore = distanceField(side, kinds, GROUND.ford, GROUND.river);
        this.rock = distanceField(side, kinds, GROUND.rock, GROUND.cliff);
        const fields = new Uint8Array(kinds.length * 4);
        for (let k = 0; k < kinds.length; k += 1) {
            fields[4 * k] = byte(this.shore[k]! / 16);
            fields[4 * k + 1] = byte(this.rock[k]! / 16);
            fields[4 * k + 2] = kinds[k] === GROUND.ford ? 255 : 0;
            fields[4 * k + 3] = kinds[k] === GROUND.river || kinds[k] === GROUND.ford ? 0 : 255;
        }
        this.terrain = filtered(new DataTexture(fields, side, side, RGBAFormat));
        this.screening = new Screening(side);
        this.bridges = crossings(scene, heights);
        this.screening.rails(this.bridges);
        const towns = villages(scene, heights, this);
        const waypoints = towns.map(({ x, z }) => ({ x, z }));
        for (const b of this.bridges) {
            for (const s of [-b.half, b.half]) waypoints.push({ x: b.x + s * b.dx, z: b.z + s * b.dz });
        }
        this.roads = filtered(new DataTexture(tracks(scene, heights, waypoints), side * ROAD_SCALE, side * ROAD_SCALE, RedFormat));
        for (const b of this.bridges) {
            const length = b.half + 0.6;
            this.lane(b.x - b.dx * length, b.z - b.dz * length, b.x + b.dx * length, b.z + b.dz * length);
        }
        this.rural = parcels(scene, heights, this, towns);
        this.heights = uplands(scene, heights, this);
        this.trees = scene.rules.structures.tree ? [] : woodland(this.heights, this);
        this.cover = filtered(new DataTexture(this.rural.mask, side * 2, side * 2, RGBAFormat));
    }

    lane(x: number, z: number, endX: number, endZ: number): void {
        const image = this.roads.image;
        const steps = Math.max(1, Math.ceil(Math.hypot(endX - x, endZ - z) * ROAD_SCALE));
        for (let k = 0; k <= steps; k++) {
            stamp(image.data! as Uint8Array, image.width, x + (endX - x) * k / steps, z + (endZ - z) * k / steps);
        }
    }

    distanceToRoad(x: number, z: number): number {
        const layer = this.roads.image;
        const at = Math.floor(z * ROAD_SCALE) * layer.width + Math.floor(x * ROAD_SCALE);
        return (layer.data?.[at] ?? 255) * SHOULDER / 255;
    }

    dispose(): void {
        this.terrain.dispose();
        this.roads.dispose();
        this.cover.dispose();
        this.screening.texture.dispose();
        this.litter.dispose();
    }
}
