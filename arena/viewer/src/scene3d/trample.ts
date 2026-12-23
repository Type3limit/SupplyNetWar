import { DataTexture, FloatType, LinearFilter, RedFormat, type Vector3, Vector4 } from "three";
import { findIndex } from "../frame.js";
import { visibleUnit, type View } from "../renderer.js";
import { onDeck } from "./deck.js";
import { grassHeight, groundAt, SAMPLES_PER_CELL, type Heights } from "./heights.js";
import { ease } from "./motion.js";

const SIDE = 256;
const DENSITY = 8;
const SPAN = SIDE / DENSITY;
const HALF = SPAN / 2;
const SAMPLES = SPAN * SAMPLES_PER_CELL + 1;
const RELEASE = 0.72;

export class Trampling {
    private readonly pixels = new Uint8Array(SIDE * SIDE * 4);
    private readonly weights = new Float32Array(SIDE * SIDE);
    readonly map = new DataTexture(this.pixels, SIDE, SIDE);
    readonly rect = new Vector4(0, 0, 1 / SPAN, 0);
    private written = false;
    private dirty = false;
    private readonly heights = new Float32Array(SAMPLES * SAMPLES);
    readonly bed = new DataTexture(this.heights, SAMPLES, SAMPLES, RedFormat, FloatType);
    private terrain: Heights | undefined;
    private row = -Infinity;
    private col = -Infinity;

    constructor() {
        this.map.minFilter = this.map.magFilter = LinearFilter;
        this.map.needsUpdate = true;
    }

    begin(terrain: Heights, x: number, z: number, distance: number, enabled: boolean): void {
        // 采样点固定在世界坐标上，移动镜头时相邻的茎秆不会交替受力。
        this.rect.w = enabled ? ease((74 - distance) / 34) : 0;
        this.written = false;
        if (!this.rect.w) return;
        if (this.dirty) this.pixels.fill(0);
        const col = Math.round((x - HALF) * SAMPLES_PER_CELL);
        const row = Math.round((z - HALF) * SAMPLES_PER_CELL);
        if (terrain === this.terrain && col === this.col && row === this.row) return;
        this.terrain = terrain;
        this.col = col;
        this.row = row;
        this.rect.x = col / SAMPLES_PER_CELL;
        this.rect.y = row / SAMPLES_PER_CELL;
        const { samples, stride } = terrain;
        const left = Math.max(0, -col);
        const right = Math.min(SAMPLES, stride - col);
        this.heights.fill(0);
        if (right > left) {
            for (let j = Math.max(0, -row); j < Math.min(SAMPLES, stride - row); j++) {
                const start = (j + row) * stride + col;
                this.heights.set(samples.subarray(start + left, start + right), j * SAMPLES + left);
            }
        }
        this.bed.needsUpdate = true;
    }

    commit(): void {
        if (!this.rect.w) return;
        if (this.written || this.dirty) this.map.needsUpdate = true;
        this.dirty = this.written;
    }

    sweep(view: View, heights: Heights, i: number, radius: number, angle: number): void {
        if (!this.rect.w) return;
        const { scene, perspective, next, units } = view;
        const cell = scene.map.cell;
        let x = units.x[i]! / cell;
        let z = units.y[i]! / cell;
        const speed = scene.rules.units[scene.unit_kinds[next.units.kind[i]!]!]?.speed ?? 0;
        const margin = radius + speed / cell * RELEASE;
        if (x < this.rect.x - margin || x > this.rect.x + SPAN + margin ||
            z < this.rect.y - margin || z > this.rect.y + SPAN + margin) return;
        if (!visibleUnit(next.units, i, scene, perspective) || (onDeck(heights.bridges, x, z) ?? -1) >= 0) return;
        const id = next.units.id[i]!;
        let age = 0;
        let tick = view.tick;
        const hz = scene.ticksPerSecond;
        const vx = Math.cos(angle);
        const vz = Math.sin(angle);
        this.stroke(x, z, x, z, radius, vx, vz, 1, 1, 0.23);
        while (tick > 0 && age < RELEASE) {
            const u = view.frame(--tick)?.units;
            if (!u) break;
            const j = u.id[i] === id ? i : findIndex(u.id, u.rows, id);
            if (j < 0 || !visibleUnit(u, j, scene, perspective)) break;
            const t = (view.time - tick) / hz;
            if (tick % 2 && t < RELEASE) continue;
            const px = u.x[j]! / cell;
            const pz = u.y[j]! / cell;
            const dx = x - px;
            const dz = z - pz;
            const length = Math.hypot(dx, dz);
            if (length > 0.16 + speed * (t - age) * 1.15 / cell) break;
            if (length > 0.012) {
                if ((onDeck(heights.bridges, px, pz) ?? -1) >= 0) break;
                const mid = (age + t) * 0.5;
                const coverage = ease(Math.min((t - age) * hz * 0.5, (length - 0.012) / 0.078));
                const decay = coverage * Math.exp(-4.16 * mid) * ease((RELEASE - mid) / 0.23);
                const swing = Math.min(1, Math.cos(10.7 * mid) + 0.389 * Math.sin(10.7 * mid));
                this.stroke(px, pz, x, z, radius, dx / length, dz / length, decay, swing, 0);
            }
            x = px;
            z = pz;
            age = t;
        }
    }

    brush(terrain: Heights, point: Vector3, heading: number, weight: number): void {
        if (!this.rect.w) return;
        const { x, y, z } = point;
        const height = grassHeight(terrain, x, z);
        if (height <= 0 || (onDeck(terrain.bridges, x, z) ?? -1) >= 0) return;
        const depth = groundAt(terrain, x, z) + height - y;
        const pressure = weight * ease(depth / 0.105);
        if (pressure < 0.005) return;
        this.stroke(x, z, x, z, 0.35, Math.sin(heading), -Math.cos(heading), pressure, 1, 0);
    }

    press(x0: number, z0: number, x1: number, z1: number, radius: number, strength: number): void {
        if (!this.rect.w || strength < 0.008) return;
        const dx = x1 - x0;
        const dz = z1 - z0;
        const inv = 1 / Math.max(0.01, Math.hypot(dx, dz));
        this.stroke(x0, z0, x1, z1, radius, dx * inv, dz * inv, Math.min(1, strength), 0.91, 0.94);
    }

    private stroke(ax: number, az: number, bx: number, bz: number, radius: number, vx: number, vz: number,
        load: number, swing: number, flatten: number): void {
        const x = (ax - this.rect.x) * DENSITY - 0.5;
        const z = (az - this.rect.y) * DENSITY - 0.5;
        const dx = (bx - ax) * DENSITY;
        const dz = (bz - az) * DENSITY;
        const r = radius * DENSITY;
        const left = Math.max(0, Math.ceil(x + Math.min(dx, 0) - r));
        const right = Math.min(SIDE - 1, Math.floor(x + Math.max(dx, 0) + r));
        const top = Math.max(0, Math.ceil(z + Math.min(dz, 0) - r));
        const bottom = Math.min(SIDE - 1, Math.floor(z + Math.max(dz, 0) + r));
        if (right < left || bottom < top) return;
        const scale = 1 / Math.max(0.0001, dx * dx + dz * dz);
        const data = this.pixels;
        const bias = 0.44 + 0.35 * flatten;
        this.written = true;
        for (let j = top; j <= bottom; j++) {
            let k = (j * SIDE + left) * 4;
            for (let i = left; i <= right; i++, k += 4) {
                const t = Math.min(1, Math.max(0, ((i - x) * dx + (j - z) * dz) * scale));
                const u = (i - x - t * dx) / r;
                const v = (j - z - t * dz) / r;
                const f = 1 - u * u - v * v;
                if (f <= 0) continue;
                const force = Math.round(255 * load * f * f * (3 - 2 * f));
                if (!force) continue;
                const nx = vx * bias + u;
                const nz = vz * bias + v;
                const amount = swing / Math.sqrt(0.065 + nx * nx + nz * nz);
                // 不同肢体或相邻步兵同时经过时，方向按载荷加权，弯折幅度受峰值约束。
                const old = data[k + 2]!;
                const peak = Math.max(old, force);
                const add = force * force;
                const sum = (old ? this.weights[k >> 2]! : 0) + add;
                this.weights[k >> 2] = sum;
                const influence = add / sum;
                const keep = old ? (1 - influence) * peak / old : 0;
                const take = 0.5 * influence * peak;
                data[k] = Math.round(keep * data[k]! + take * (1 + amount * nx));
                data[k + 1] = Math.round(keep * data[k + 1]! + take * (1 + amount * nz));
                data[k + 2] = peak;
                data[k + 3] = Math.max(data[k + 3]!, force * flatten);
            }
        }
    }
}
