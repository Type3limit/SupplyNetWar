import type { Pose } from "./actors.js";
import { groundAt, hash, LEVEL, submerged, type Heights } from "./heights.js";
import { Pivot } from "./motion.js";

const GRAVITY = 25;
const MAX_FLIGHT = 2.64;
const CACHE_SIZE = 96;

interface Arc {
    t: number;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    spin: number;
    rate: number;
}

function floor(heights: Heights, x: number, z: number): number {
    const y = groundAt(heights, x, z);
    return y < LEVEL.water && submerged(heights, x, z) ? LEVEL.water : y;
}

function gap(heights: Heights, arc: Arc, time: number, radius: number): number {
    return arc.y - radius + time * (arc.vy - GRAVITY * time * 0.5) - floor(heights, arc.x + arc.vx * time, arc.z + arc.vz * time);
}

function contact(heights: Heights, a: Arc, radius: number): number {
    const dt = 1 / Math.max(35, Math.hypot(a.vx, a.vz) * 6);
    for (let t = dt; t + a.t < MAX_FLIGHT; t += dt) {
        if (gap(heights, a, t, radius) > 0) continue;
        let low = t - dt;
        let high = t;
        for (let j = 0; j < 7; j++) {
            const mid = 0.5 * (low + high);
            if (gap(heights, a, mid, radius) > 0) low = mid;
            else high = mid;
        }
        return high;
    }
    return MAX_FLIGHT - a.t;
}

export class Shard {
    readonly width: number;
    readonly height: number;
    readonly water: boolean;
    private readonly arcs: Arc[] = [];
    private readonly heading: number;
    private readonly radius: number;
    readonly landing: Arc;
    readonly end: Arc;

    constructor(private readonly heights: Heights, seed: number, k: number, x: number, y: number, z: number, size: number) {
        const angle = this.heading = hash(seed, 40 + k) * Math.PI * 2;
        const speed = Math.sqrt(size) * (1.54 + 4.56 * hash(seed, 80 + k));
        const up = 3.64 + 5.91 * hash(seed, 120 + k);
        this.width = Math.min(4.3, size) * 0.088 * (0.47 + hash(seed, 200 + k));
        this.height = this.width * (0.41 + hash(seed, 220 + k));
        this.radius = this.width * 0.17 + this.height * 0.15;
        let a: Arc = { t: 0, x, y: Math.max(y, floor(heights, x, z) + this.radius), z, vx: speed * Math.cos(angle), vy: up,
            vz: speed * Math.sin(angle), spin: 0, rate: (hash(seed, 160 + k) - 0.5) * 33 };
        this.arcs.push(a);
        const elasticity = 0.19 + 0.24 * hash(seed, 262 + k);
        let water = false;
        for (let b = 0; b < 7; b++) {
            const dt = contact(heights, a, this.radius);
            const px = a.x + a.vx * dt;
            const pz = a.z + a.vz * dt;
            const py = floor(heights, px, pz);
            const nx = (py - floor(heights, px + 0.064, pz)) / 0.064;
            const nz = (py - floor(heights, px, pz + 0.064)) / 0.064;
            const vy = a.vy - GRAVITY * dt;
            const inward = Math.min(0, (a.vx * nx + vy + a.vz * nz) / (nx * nx + nz * nz + 1));
            const kick = inward * (0.62 + elasticity);
            a = { x: px, y: py + this.radius, z: pz, t: a.t + dt, vx: 0.62 * a.vx - kick * nx, vy: 0.62 * vy - kick,
                vz: 0.62 * a.vz - kick * nz, spin: a.spin + a.rate * dt, rate: a.rate * 0.56 };
            this.arcs.push(a);
            water = py === LEVEL.water && submerged(heights, px, pz);
            if (water || a.t >= MAX_FLIGHT || Math.abs(inward) < 1.53 && Math.hypot(a.vx, a.vz) < 1.7) break;
        }
        if (!water) {
            const dx = a.vx / 9;
            const dz = a.vz / 9;
            const next = floor(heights, a.x + dx, a.z + dz);
            const slope = Math.abs(next - a.y + this.radius) / Math.max(0.001, Math.hypot(dx, dz));
            if (next === LEVEL.water || slope > 0.94) a.vx = a.vz = 0;
        }
        this.water = water;
        this.landing = this.arcs[1]!;
        this.end = a;
    }

    sample(pose: Pose, pivot: Pivot, seconds: number, sink: number): void {
        let i = this.arcs.length - 1;
        while (i > 0 && seconds < this.arcs[i]!.t) i--;
        const a = this.arcs[i]!;
        const t = Math.max(0, seconds - a.t);
        const rest = a === this.end;
        const d = rest ? this.water ? 0 : (1 - Math.exp(-9 * t)) / 9 : t;
        const x = pose.x = a.x + a.vx * d;
        const z = pose.z = a.z + a.vz * d;
        const h = floor(this.heights, x, z);
        const y = rest && this.water ? a.y - t * 1.86 :
            Math.max(h + this.radius, rest ? h : a.y + (a.vy - GRAVITY * t * 0.5) * t);
        pose.y = y - sink * this.width;
        const spin = a.spin + a.rate * d;
        pose.yaw = this.heading + spin * 0.56;
        pose.width = this.width;
        pose.rise = this.height;
        pivot.place(x, pose.y, z, pose.yaw, spin * 0.37, spin, 0, 0);
        pose.pivot = pivot;
    }
}

interface Burst {
    heights: Heights;
    x: number;
    y: number;
    z: number;
    size: number;
    shards: Shard[];
}

export class Debris {
    private readonly cache = new Map<number, Burst>();
    readonly pivot = new Pivot();

    at(heights: Heights, seed: number, x: number, y: number, z: number, size: number, count: number): Shard[] {
        const previous = this.cache.get(seed);
        if (previous && previous.heights === heights && previous.x === x && previous.y === y && previous.z === z &&
            previous.size === size && previous.shards.length === count) return previous.shards;
        const shards = Array.from({ length: count }, (_, k) => new Shard(heights, seed, k, x, y, z, size));
        if (this.cache.size >= CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(seed, { heights, x, y, z, size, shards });
        return shards;
    }
}
