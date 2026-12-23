import type { Vector3 } from "three";
import type { Flashes } from "./flashes.js";
import { hash } from "./heights.js";
import type { Flames, Glows, Puffs } from "./sprites.js";

type Shade = readonly [number, number, number];

type Ground = (x: number, z: number) => number;

const EXHAUST: Shade = [0.74, 0.73, 0.71];
const SOOT: Shade = [0.25, 0.235, 0.22];
const DUST: Shade = [0.52, 0.45, 0.36];
const FIRE: Shade = [1, 0.62, 0.27];
const TAU = Math.PI * 2;

// 飞行分三段：竖直升空、飞越、俯冲。数字是飞行进度和那时离地的格数。
const LIFTOFF = { until: 0.3, height: 36 } as const;
const SUMMIT = { at: 0.55, height: 58 } as const;
const PITCHOVER = 0.13;
const TRAIL_SECONDS = 3.4;
const TRAIL_STEP = 0.075;
export const CLOUD_SECONDS = 7.4;
// 被打掉的导弹碎成几块，最慢的一块多少秒落地，烟再过多久散完。
const FRAGMENTS = 10;
const FALL_SECONDS = 2.9;
const SMOKE_SECONDS = 1.7;
const SMOKE_STEP = 0.04;
export const SHATTER_SECONDS = FALL_SECONDS + SMOKE_SECONDS;

function hermite(a: number, slopeA: number, b: number, slopeB: number, span: number, t: number): number {
    const u = t * t;
    const v = u * t;
    return (2 * v - 3 * u + 1) * a + (v - 2 * u + t) * span * slopeA + (3 * u - 2 * v) * b + (v - u) * span * slopeB;
}

// Why: 弹道只由飞行进度算出：先慢慢升空，再转向目标，最后近乎垂直地砸下来；镜头不管停在发射井还是目标都看得到完整的一段。
export function trajectory(out: Vector3, from: Vector3, to: Vector3, progress: number): void {
    const p = Math.min(1, Math.max(0, progress));
    const rise = (2 * LIFTOFF.height) / LIFTOFF.until;
    let height: number;
    if (p < LIFTOFF.until) height = from.y + LIFTOFF.height * (p / LIFTOFF.until) ** 2;
    else if (p < SUMMIT.at) height = hermite(from.y + LIFTOFF.height, rise, SUMMIT.height, 0, SUMMIT.at - LIFTOFF.until, (p - LIFTOFF.until) / (SUMMIT.at - LIFTOFF.until));
    else height = SUMMIT.height + (to.y - SUMMIT.height) * ((p - SUMMIT.at) / (1 - SUMMIT.at)) ** 1.8;
    const u = Math.max(0, (p - PITCHOVER) / (1 - PITCHOVER));
    const share = 0.86 * u * u * (3 - 2 * u) + 0.14 * u;
    out.set(from.x + (to.x - from.x) * share, height, from.z + (to.z - from.z) * share);
}

export class Missiles {
    constructor(private readonly puffs: Puffs, private readonly flames: Flames, private readonly glows: Glows, private readonly lights: Flashes) {}

    // 尾焰和一路留下的白烟；at(秒) 给出那么多秒之前导弹尾部的位置。
    plume(seed: number, seconds: number, flight: number, tail: Vector3, at: (back: number) => Vector3): void {
        const flicker = 0.86 + 0.14 * Math.sin(seconds * 71);
        this.glows.add(tail.x, tail.y, tail.z, 1.5 * flicker, FIRE, 1.35);
        this.flames.add(tail.x, tail.y - 0.2, tail.z, 0.62 * flicker, 1.2, hash(seed, 3), (seconds * 3.1) % 1, 4);
        this.lights.add(tail.x, tail.y - 1, tail.z, 4.6 * flicker, FIRE);
        // Why: 烟团按固定的时间格子冒出来，之后留在原地，暂停和倒退时不会跳。
        const first = seconds % TRAIL_STEP;
        for (let back = first; back < Math.min(TRAIL_SECONDS, seconds); back += TRAIL_STEP) {
            const born = Math.round((seconds - back) / TRAIL_STEP);
            const salt = hash(seed + born, 11);
            const p = back / TRAIL_SECONDS;
            const spot = at(back);
            const spread = 0.16 + 1.1 * p;
            const angle = salt * TAU;
            const heat = Math.max(0, 1 - back * 5) * 1.5;
            const thin = seconds - back > flight * SUMMIT.at ? 0.72 : 1;
            this.puffs.add(spot.x + spread * 0.5 * Math.cos(angle) + 0.5 * back, spot.y + 0.35 * back, spot.z + spread * 0.5 * Math.sin(angle) - 0.62 * back,
                0.34 + 1.15 * Math.sqrt(p), EXHAUST, 0.72 * thin * (1 - p) ** 1.3 * Math.min(1, back * 14), salt, p * 2, heat, 3);
        }
    }

    // 点火时从井口往四周涌开的烟。
    ignition(seed: number, x: number, y: number, z: number, seconds: number): void {
        if (seconds > 6.2) return;
        const thrust = Math.min(1, seconds * 3) * Math.max(0, 1 - seconds / 2.6);
        if (thrust > 0) {
            this.lights.add(x, y + 0.6, z, 6.5 * thrust, FIRE);
            this.flames.add(x, y + 0.45, z, 1.15 * thrust, 1.25 * thrust, hash(seed, 21), (seconds * 2.7) % 1, 0.7);
        }
        for (let k = 0; k < 46; k += 1) {
            const age = seconds - 2.3 * hash(seed, 60 + k) ** 1.4;
            if (age <= 0) continue;
            const p = age / 3.8;
            if (p >= 1) continue;
            const angle = k * 2.39996 + hash(seed, 8);
            const reach = (0.9 + 4.6 * (1 - Math.exp(-2.1 * age))) * (0.6 + 0.6 * hash(seed, 120 + k));
            const lift = 0.35 + (0.4 + 1.5 * hash(seed, 180 + k)) * age ** 0.8;
            const width = 0.55 + 1.9 * Math.sqrt(p);
            this.puffs.add(x + reach * Math.cos(angle) + 0.45 * age, y + lift, z + reach * Math.sin(angle) - 0.6 * age, width, EXHAUST,
                0.82 * (1 - p) * Math.min(1, age * 5), hash(seed, 240 + k), p * 2, 1.4 * Math.max(0, 1 - age * 1.6), lift);
        }
    }

    // Why: 导弹常在画面上方很高的地方被打掉，只在半空炸开的话观众看不到；碎片拖着烟落回原来的落点附近，才看得出这一枚没有砸下来。碎片和烟的位置都只由炸开后的时间算出。
    shatter(seed: number, from: Vector3, to: Vector3, seconds: number, ground: Ground): void {
        const flash = Math.max(0, 1 - seconds / 0.5);
        if (flash > 0) {
            this.glows.add(from.x, from.y, from.z, 6 * (0.5 + seconds), FIRE, 2.4 * flash * flash);
            this.lights.add(from.x, from.y, from.z, 30 * flash, FIRE);
            this.lights.add(to.x, to.y + 7, to.z, 12 * flash, FIRE);
            this.flames.add(from.x, from.y, from.z, 2.4 * (0.4 + seconds), 1.4 * flash, hash(seed, 900), seconds, 9);
        }
        const age = seconds / 3.8;
        for (let k = 0; k < 26 && age < 1; k += 1) {
            const tilt = 1 - (2 * (k + 0.5)) / 26;
            const angle = k * 2.39996 + hash(seed, 901);
            const reach = 3.4 * (1 - Math.exp(-3.4 * seconds)) * (0.45 + 0.6 * hash(seed, 910 + k));
            const flat = reach * Math.sqrt(1 - tilt * tilt);
            this.puffs.add(from.x + flat * Math.cos(angle) + 0.5 * seconds, from.y + reach * tilt - 0.2 * seconds, from.z + flat * Math.sin(angle) - 0.6 * seconds,
                0.8 + 1.3 * Math.sqrt(age), SOOT, 0.85 * (1 - age) ** 1.2, hash(seed, 940 + k), age * 2, 2.6 * Math.max(0, 1 - seconds * 2.2), 9);
        }
        for (let k = 0; k < FRAGMENTS; k += 1) {
            const end = FALL_SECONDS - 1.2 * hash(seed, 970 + k);
            const angle = k * 2.39996 + hash(seed, 990 + k);
            const reach = 1.2 + 6.4 * hash(seed, 1010 + k);
            const x = to.x + reach * Math.cos(angle);
            const z = to.z + reach * Math.sin(angle);
            const floor = ground(x, z);
            const size = 0.6 + 0.7 * hash(seed, 1030 + k);
            const at = (t: number): readonly [number, number, number] => {
                const u = t / end;
                return [from.x + (x - from.x) * u * (1.5 - 0.5 * u), from.y + (floor - from.y) * u ** 1.6, from.z + (z - from.z) * u * (1.5 - 0.5 * u)];
            };
            if (seconds < end) {
                const [hx, hy, hz] = at(seconds);
                this.glows.add(hx, hy, hz, 0.42 * size, FIRE, 1.25);
                this.flames.add(hx, hy, hz, 0.42 * size, 1.15, hash(seed, 1050 + k), (seconds * 2.9) % 1, hy - floor);
            }
            // Why: 烟团按固定的时间格子留在经过的地方，暂停和倒退时不会跳。
            for (let born = Math.floor(Math.min(seconds, end) / SMOKE_STEP) * SMOKE_STEP; born > 0 && seconds - born < SMOKE_SECONDS; born -= SMOKE_STEP) {
                const p = (seconds - born) / SMOKE_SECONDS;
                const [px, py, pz] = at(born);
                const salt = hash(seed + k, 1070 + Math.round(born / SMOKE_STEP));
                this.puffs.add(px + 0.4 * p, py + 0.5 * p, pz - 0.5 * p, (0.28 + 0.8 * Math.sqrt(p)) * size, k % 3 === 0 ? EXHAUST : SOOT, 0.5 * (1 - p) ** 1.3, salt, p * 2, 1.7 * Math.max(0, 1 - 7 * p), py - floor);
            }
            const after = (seconds - end) / 0.9;
            if (after <= 0 || after >= 1) continue;
            this.glows.add(x, floor + 0.2, z, 0.9 * size, FIRE, 1.2 * Math.max(0, 1 - 4 * after));
            for (let j = 0; j < 5; j += 1) {
                const turn = j * 1.2566 + hash(seed, 1200 + k);
                const spread = size * (0.25 + 0.9 * Math.sqrt(after));
                this.puffs.add(x + spread * Math.cos(turn), floor + 0.2 + 0.5 * after, z + spread * Math.sin(turn), (0.35 + 0.5 * after) * size, DUST, 0.7 * (1 - after), hash(seed, 1220 + 5 * k + j), after * 2, 0.8 * Math.max(0, 1 - 5 * after), 0.2 + 0.5 * after);
            }
        }
    }

    // 命中以后贴地推开的一圈尘土和往上翻滚的蘑菇云。
    cloud(seed: number, x: number, y: number, z: number, seconds: number): void {
        if (seconds < 0 || seconds >= CLOUD_SECONDS) return;
        const flash = Math.max(0, 1 - seconds / 0.45);
        if (flash > 0) {
            this.glows.add(x, y + 2, z, 9 * (0.6 + seconds), FIRE, 2.2 * flash * flash);
            this.lights.add(x, y + 4, z, 40 * flash, FIRE);
        }
        const surge = seconds / 2.7;
        if (surge < 1) {
            const reach = 2 + 9.5 * (1 - (1 - surge) ** 2.2);
            for (let k = 0; k < 40; k += 1) {
                const angle = (k * TAU) / 40 + 0.13 * hash(seed, 300 + k);
                const r = reach * (0.84 + 0.24 * hash(seed, 340 + k));
                const width = (0.8 + 1.7 * surge) * (0.7 + 0.5 * hash(seed, 380 + k));
                const lift = width * 0.32 + 0.9 * surge * hash(seed, 420 + k);
                this.puffs.add(x + r * Math.cos(angle), y + lift, z + r * Math.sin(angle), width, DUST, 0.8 * (1 - surge) ** 1.2, hash(seed, 460 + k), surge * 2, 0.9 * Math.max(0, 1 - 4 * surge), lift);
            }
        }
        const fade = Math.min(1, (CLOUD_SECONDS - seconds) / 2.6);
        const height = 8.4 * (1 - Math.exp(-0.85 * seconds));
        const heat = Math.max(0, 1 - seconds / 2.1);
        const drift = 0.32 * seconds * seconds / (1 + 0.24 * seconds);
        for (let k = 0; k < 24; k += 1) {
            const u = (k + 0.5) / 24;
            const wobble = hash(seed, 500 + k) * TAU + seconds * 0.7;
            const r = (0.95 - 0.5 * u) * (0.55 + 0.35 * hash(seed, 530 + k)) * (1 + 0.12 * seconds);
            const lift = height * u;
            const width = (1.45 - 0.55 * u) * (0.8 + 0.4 * hash(seed, 560 + k)) * Math.min(1.35, 0.6 + 0.3 * seconds);
            this.puffs.add(x + r * Math.cos(wobble) + drift * u, y + lift, z + r * Math.sin(wobble) - 1.3 * drift * u, width, SOOT, 0.86 * fade * Math.min(1, seconds * 5), hash(seed, 590 + k), 0.35 * seconds, 2.1 * heat * (1 - 0.5 * u), lift + 0.6);
        }
        const wide = 1.1 + 2.9 * (1 - Math.exp(-0.95 * seconds));
        for (let k = 0; k < 30; k += 1) {
            const angle = k * 2.39996;
            const ring = Math.sqrt((k + 0.5) / 30);
            const roll = seconds * 1.5 + ring * 3;
            const r = wide * ring;
            const lift = height + 1.5 * (1 - ring * ring) + 0.35 * Math.sin(roll + angle);
            const width = (1.5 + 0.35 * seconds) * (0.62 + 0.4 * hash(seed, 640 + k)) * Math.min(1, 0.4 + seconds);
            this.puffs.add(x + r * Math.cos(angle) + drift, y + lift, z + r * Math.sin(angle) - 1.3 * drift, width, SOOT, 0.88 * fade * Math.min(1, seconds * 5), hash(seed, 680 + k), 0.4 * seconds, 2.4 * heat * (1 - 0.4 * ring), lift + 1);
        }
        if (heat > 0) this.flames.add(x + drift, y + height, z - 1.3 * drift, 2.6 * Math.min(1, 0.4 + seconds), 1.25 * heat, hash(seed, 720), Math.min(0.95, seconds * 0.45), height + 2);
    }
}
