import { Matrix4 } from "three";
import { courseAt } from "../course.js";
import { findIndex } from "../frame.js";
import { visibleUnit, type View } from "../renderer.js";
import { onDeck } from "./deck.js";
import { Footprints } from "./footwork.js";
import { stepTime } from "./stride.js";
import type { Ribbons } from "./ribbons.js";
import type { Wakes } from "./ripples.js";
import { PRINT, type Decals } from "./decals.js";
import { chassisScale } from "./vehicles.js";
import type { Pool } from "./actors.js";
import type { Fall } from "./ragdoll.js";
import type { Puffs } from "./sprites.js";
import { groundAt, hash, LEVEL, submerged, type Heights } from "./heights.js";

const CONTACT: Readonly<Record<string, readonly [number, number, number]>> = {
    truck: [0.42, 0.16, PRINT.tire],
    raider: [0.4, 0.165, PRINT.tire],
    heavy: [0.62, 0.42, PRINT.belt],
    pioneer: [0.55, 0.36, PRINT.belt],
    destroyer: [0.54, 0.32, PRINT.belt],
    siege: [0.55, 0.36, PRINT.belt],
    flak: [0.53, 0.34, PRINT.belt],
};

export function wheelMarks(view: View, heights: Heights, decals: Decals, winter: boolean, id: number, kindName: string, x: number, z: number, until: number): void {
    const { scene, perspective, time } = view;
    const contact = CONTACT[kindName];
    if (!contact) return;
    const scale = chassisScale(scene, kindName);
    const track = contact[0] * scale;
    const width = contact[1] * scale;
    const kind = contact[2];
    const { cell } = scene.map;
    const duration = winter && decals.pixel < 0.089 ? 148 : 56;
    const stride = perspective === 0 ? 4 : 1;
    let rx = 0;
    let rz = 0;
    let joined = false;
    for (let tick = Math.floor(until / stride) * stride; tick > time - duration && tick >= 0; tick -= stride) {
        const u = view.frame(tick)?.units;
        if (!u) break;
        const i = findIndex(u.id, u.rows, id);
        if (i < 0 || !visibleUnit(u, i, scene, perspective)) break;
        if (tick % 4 !== 0) continue;
        const course = courseAt(view, tick)!;
        const tx = course.x[i]! / cell;
        const tz = course.y[i]! / cell;
        const length = Math.hypot(tx - x, tz - z);
        if (length < 0.045) continue;
        const dx = (z - tz) * track / length;
        const dz = (tx - x) * track / length;
        const dry = !submerged(heights, tx, tz) && !submerged(heights, x, z) && !submerged(heights, 0.5 * (tx + x), 0.5 * (tz + z));
        if (dry) {
            const strength = (winter ? 0.75 : 0.49) * (1 - (time - tick) / duration);
            if (!joined || rx * dx + rz * dz < 0) {
                rx = dx;
                rz = dz;
            }
            decals.imprint(tx + dx, tz + dz, x + rx, z + rz, width, kind, strength);
            decals.imprint(tx - dx, tz - dz, x - rx, z - rz, width, kind, strength);
        }
        joined = dry;
        rx = dx;
        rz = dz;
        x = tx;
        z = tz;
    }
}

export function dragMarks(body: Fall, decals: Decals, winter: boolean, opacity: number): void {
    const strength = opacity * (winter ? 0.67 : 0.36);
    for (let i = 0; i < body.visibleScuffs; i++) {
        const s = body.scuffs[i]!;
        decals.imprint(s.x0, s.z0, s.x1, s.z1, s.width, PRINT.drag, strength * s.pressure);
    }
}

const VAPOR = [0.84, 0.881, 0.92] as const;
const SNOW_GRAIN = [0.93, 0.96, 1] as const;
const SOIL_GRAIN = [0.34, 0.27, 0.19] as const;
export const SPRAY = [0.82, 0.88, 0.9] as const;
export const POWDER = [0.84, 0.877, 0.937] as const;
export const DUST = [0.57, 0.535, 0.465] as const;
const GRAVITY = 9.8;

export class GroundEffects {
    private readonly footprints = new Footprints();

    constructor(private readonly decals: Decals, private readonly wakes: Wakes,
        private readonly lines: Ribbons, private readonly puffs: Puffs) {}

    steps(view: View, heights: Heights, id: number, stride: number, rate: number, until: number, winter: boolean): void {
        const { cell } = view.scene.map;
        const last = Math.floor(stride / Math.PI);
        const duration = winter && this.decals.pixel < 0.072 ? 6.9 : 0.81;
        const steps = Math.ceil(duration * 2 * rate) + 1;
        let checked = until + 1;
        for (let k = last; k > last - steps; k--) {
            const time = stepTime(id, k, rate) * view.scene.ticksPerSecond;
            const age = (view.time - time) / view.scene.ticksPerSecond;
            if (age >= duration || time < 1) break;
            const tick = Math.ceil(time);
            if (tick > until) continue;
            if (view.perspective !== 0) {
                for (let t = checked - 1; t > tick; t--) {
                    const sample = view.frame(t)?.units;
                    if (!sample) return;
                    const at = findIndex(sample.id, sample.rows, id);
                    if (at < 0 || !visibleUnit(sample, at, view.scene, view.perspective)) return;
                }
                checked = tick - 1;
            }
            const frame = view.frame(tick);
            const old = view.frame(tick - 1)?.units;
            if (!frame || !old) return;
            const u = frame.units;
            const i = findIndex(u.id, u.rows, id);
            const j = findIndex(old.id, old.rows, id);
            if (i < 0 || j < 0 || !visibleUnit(u, i, view.scene, view.perspective)
                || !visibleUnit(old, j, view.scene, view.perspective)) return;
            const dx = (u.x[i]! - old.x[j]!) / cell;
            const dz = (u.y[i]! - old.y[j]!) / cell;
            const distance = Math.hypot(dx, dz);
            if (distance < 0.086) continue;
            const print = this.footprints.at(view, heights, frame, i, k, rate, 1 + time - tick);
            if (!print) continue;
            const { x, z, forwardX, forwardZ, pressure } = print;
            const wet = submerged(heights, x, z);
            if (!wet && (onDeck(heights.bridges, x, z) ?? -1) >= 0) continue;
            if (wet && age < 0.81) {
                const hz = view.scene.ticksPerSecond;
                this.wakes.contact(heights, x, z, dx * hz, dz * hz, 0.17, age, id + k, this.decals.pixel < 0.035);
            }
            if (!wet && this.decals.pixel < 0.083) {
                const hx = 0.052 * forwardX;
                const hz = 0.052 * forwardZ;
                this.decals.imprint(x - hx, z - hz, x + hx, z + hz,
                    0.095, PRINT.boot, (winter ? 0.84 : 0.42) * pressure * (1 - age / duration));
            }
            if (age > 0.34) continue;
            const t = age / 0.34;
            const seed = hash(id, k);
            const force = pressure * Math.min(1, distance * 3.36);
            const y = wet ? LEVEL.water : groundAt(heights, x, z);
            const h = 0.032 + (wet ? 0.27 : 0.14) * Math.sqrt(t) * (0.64 + 0.64 * seed);
            const fade = force * (1 - t) * Math.min(1, t * 8);
            const trail = (wet ? 0.22 : -0.67) * force * t * (2 - t);
            const px = x + dx * trail + age * 0.26;
            const pz = z + dz * trail - age * 0.34;
            const color = wet ? SPRAY : winter ? POWDER : DUST;
            this.puffs.add(px, y + h, pz, 0.081 + 0.221 * t, color, (wet ? 0.64 : 0.43) * fade, seed, t, 0, h);
            if (wet || this.decals.pixel > 0.022 || force < 0.29) continue;
            this.scatter(heights, winter, id + k, x, y, z, -dx / distance, -dz / distance, age, force, 5);
        }
    }

    landing(heights: Heights, body: Fall, elapsed: number, winter: boolean): void {
        const { x, z } = body.landing;
        const age = elapsed - body.landed;
        if (!body.landed || age < 0 || age >= 0.95) return;
        const wet = submerged(heights, x, z);
        if (!wet && (onDeck(heights.bridges, x, z) ?? -1) >= 0) return;
        const { velocity: v, id } = body;
        const speed = Math.hypot(v.x, v.z);
        const force = Math.min(1, 0.28 + 0.205 * Math.abs(v.y) + 0.107 * speed);
        const scale = 1 / Math.max(1, speed);
        if (wet) {
            const boost = (speed + 3.7 * force) / Math.max(0.001, speed);
            const vx = speed < 0.001 ? 3.7 * force : v.x * boost;
            this.wakes.contact(heights, x, z, vx, v.z * boost, 0.48, age, id, this.decals.pixel < 0.035);
        }
        if (age >= 0.48) return;
        const t = age / 0.48;
        const y = wet ? LEVEL.water : groundAt(heights, x, z);
        const color = wet ? SPRAY : winter ? POWDER : DUST;
        const drift = 0.4 * force * t * (2 - t) * scale;
        for (let k = 0; k < 5; k++) {
            const a = hash(id, k) * 6.283;
            const r = 0.087 + force * 0.46 * Math.sqrt(t);
            const h = 0.038 + force * (0.12 + 0.24 * hash(id, k + 13)) * Math.sqrt(t);
            const alpha = 0.61 * force * (1 - t) * Math.min(1, 20 * t);
            this.puffs.add(x + r * Math.cos(a) + v.x * drift, y + h, z + r * Math.sin(a) + v.z * drift,
                0.163 + 0.311 * t, color, alpha, hash(id, k + 31), t * 1.36, 0, h);
        }
        if (!wet && this.decals.pixel < 0.033) {
            this.scatter(heights, winter, id, x, y, z, v.x * scale, v.z * scale, age, force, 16);
        }
    }

    private scatter(heights: Heights, winter: boolean, id: number, x: number, y: number, z: number,
        dx: number, dz: number, age: number, force: number, count: number): void {
        const color = winter ? SNOW_GRAIN : SOIL_GRAIN;
        for (let i = 0; i < count; i++) {
            const seed = hash(id, i + 175);
            const t = age - 0.053 * seed;
            if (t <= 0) continue;
            const up = (0.45 + hash(id, i + 641) * 1.19) * force;
            const h = 0.014 + t * (up - 0.5 * GRAVITY * t);
            if (h < -0.19) continue;
            const forward = (0.21 + 1.45 * hash(id, i + 502)) * force;
            const side = (seed - 0.5) * 2.18;
            const vx = dx * forward - dz * side;
            const vz = dz * forward + dx * side;
            const px = x + t * vx;
            const pz = z + t * vz;
            const clearance = y + h - Math.max(LEVEL.water, groundAt(heights, px, pz));
            if (clearance <= 0) continue;
            const tail = Math.max(0, t - 0.008 - 0.007 * seed);
            const alpha = Math.min(1, clearance * 31, t * 73) * force * 0.87;
            this.lines.add(x + tail * vx, y + 0.014 + tail * (up - 0.5 * GRAVITY * tail), z + tail * vz,
                px, y + h, pz, 0.009 + 0.011 * seed, 0.82, color, alpha);
        }
    }
}

export class Vapor {
    private readonly head = new Matrix4();

    constructor(private readonly puffs: Puffs) {}

    breath(pool: Pool, view: View, i: number, phase: number, gait: number): void {
        if (phase > 0.27) return;
        pool.headPose(this.head);
        const a = this.head.elements;
        const id = view.next.units.id[i]!;
        const { scene, tick, perspective } = view;
        let vx = 0;
        let vz = 0;
        const old = tick >= 3 ? view.frame(tick - 3)?.units : undefined;
        const index = old ? findIndex(old.id, old.rows, id) : -1;
        if (old && index >= 0 && visibleUnit(old, index, scene, perspective)) {
            const rate = scene.ticksPerSecond / ((view.alpha + 2) * scene.map.cell);
            vx = (view.units.x[i]! - old.x[index]!) * rate;
            vz = (view.units.y[i]! - old.y[index]!) * rate;
        }
        for (let k = 0; k < 3; k++) {
            const t = (phase - k * 0.044) / 0.182;
            if (t <= 0 || t >= 1) continue;
            const f = 0.171 + 0.206 * t;
            const seed = hash(id, k + 814);
            const drift = t * t;
            const x = a[12] + a[0] * f + a[4] * 0.904 + 0.127 * drift - vx * drift * 0.142;
            const y = a[13] + a[1] * f + a[5] * 0.904 + drift * (0.082 + 0.067 * seed);
            const z = a[14] + a[2] * f + a[6] * 0.904 - 0.103 * drift - vz * drift * 0.142;
            const alpha = 0.239 * Math.sin(t * Math.PI) * (1 - 0.33 * gait);
            this.puffs.add(x, y, z, 0.036 + 0.151 * t, VAPOR, alpha, seed, t, 0, 0.5);
        }
    }

    exhaust(view: View, heights: Heights, id: number, truck: boolean): void {
        const { scene, time, perspective } = view;
        const size = chassisScale(scene, truck ? "truck" : "raider");
        const rear = (truck ? 1.044 : 0.813) * size;
        const start = Math.floor((time + id % 3) / 3) * 3 - id % 3;
        for (let tick = start; tick >= 0 && tick > time - 14; tick -= 3) {
            const u = view.frame(tick)?.units;
            if (!u) break;
            const i = findIndex(u.id, u.rows, id);
            if (i < 0 || !visibleUnit(u, i, scene, perspective)) break;
            const course = courseAt(view, tick)!;
            const a = course.angle[i]!;
            const t = (time - tick) / 14;
            const d = rear + 0.54 * (1 - (1 - t) ** 3);
            const x = course.x[i]! / scene.map.cell - d * Math.cos(a) + 0.29 * size * Math.sin(a);
            const z = course.y[i]! / scene.map.cell - d * Math.sin(a) - 0.29 * size * Math.cos(a);
            const seed = hash(id, tick);
            const h = 0.205 * size + t * t * (0.31 + 0.24 * seed);
            const alpha = (0.18 + 0.16 * seed) * Math.min(1, 7 * t) * (1 - t);
            this.puffs.add(x + 0.22 * t, groundAt(heights, x, z) + h, z - 0.25 * t, 0.081 + 0.33 * t, VAPOR, alpha, seed, t, 0, h);
        }
    }
}
