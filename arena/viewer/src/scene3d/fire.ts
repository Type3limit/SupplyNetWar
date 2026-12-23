import type { PerspectiveCamera } from "three";
import type { Cinders } from "./cinders.js";
import type { Flashes } from "./flashes.js";
import { groundAt, hash, LEVEL, type Heights } from "./heights.js";
import type { Flames, Glows, Puffs } from "./sprites.js";

const FIRE = [1, 0.41, 0.112] as const;
const SPARK = [1, 0.74, 0.37] as const;
const SOOT = [0.185, 0.176, 0.17] as const;
const GRIT = [0.45, 0.371, 0.28] as const;
const VAPOR = [0.77, 0.83, 0.89] as const;
const ASH = [0.44, 0.42, 0.41] as const;
const TAU = Math.PI * 2;
const saturate = (x: number): number => Math.min(1, Math.max(0, x));

export class FireEffects {
    constructor(
        private readonly cinders: Cinders,
        private readonly smoke: Puffs,
        private readonly flames: Flames,
        private readonly fires: Flames,
        private readonly glows: Glows,
        private readonly lights: Flashes,
    ) {}

    earth(seed: number, x: number, y: number, z: number, t: number, heavy: boolean, pale: boolean): void {
        if (t < 0 || t > 0.53) return;
        const size = heavy ? 1.18 : 0.79;
        const life = t / 0.53;
        const color = pale ? VAPOR : GRIT;
        for (let k = 0; k < 5; k++) {
            const a = hash(seed, k + 38) * TAU;
            const u = hash(seed, k + 51);
            const d = (0.065 + u * 0.55) * size * Math.sqrt(life);
            const h = (0.024 + (0.18 + 0.66 * u) * (1 - Math.exp(-7 * t))) * size;
            const width = (0.041 + 0.234 * life + 0.047 * u) * size;
            const dx = x + Math.cos(a) * d + 0.29 * t;
            const dz = z + Math.sin(a) * d - 0.37 * t;
            this.smoke.add(dx, y + h, dz, width, color, 0.91 * (1 - life), u, life * 1.21, 0, h);
            const up = 0.61 + 3.51 * hash(seed, k + 13);
            const lift = t * (up - 7.3 * t);
            if (lift < 0) continue;
            const vx = size * Math.cos(a) * 1.26;
            const vz = size * Math.sin(a) * 1.26;
            this.cinders.add(x + t * vx, y + lift, z + t * vz, vx * 0.028, 0.028 * (up - 14.6 * t), vz * 0.028, 0.012, 0, 1 - life, u);
        }
    }

    contact(seed: number, x: number, y: number, z: number, t: number, heavy: boolean, wet: boolean, ground: number): void {
        const size = heavy ? 0.97 : 0.46;
        const time = t / (heavy ? 0.64 : 0.43);
        if (time >= 1) return;
        const turn = hash(seed, 5) * TAU;
        const speed = size * (1.1 + hash(seed, 16) * 1.5);
        const light = Math.exp(-time * 12);
        const energy = Math.pow(1 - time, 1.52);
        const lift = size * (0.09 + 1.05 * t);
        this.smoke.add(x + 0.45 * t, y + lift, z - 0.64 * t, size * (0.22 + 0.61 * Math.sqrt(time)), wet ? VAPOR : ASH, energy * 0.63, hash(seed, 15), time, light * 2.3, y + lift - ground);
        if (!wet && time < 0.55) {
            this.flames.add(x, y + lift * 0.52, z, size * (0.56 + time * 0.46), 1.25 * Math.pow(1 - time / 0.55, 1.6), hash(seed, 74), time * 2, y - ground + lift * 0.52);
            if (time < 0.29) this.lights.add(x, y - 0.25, z, size * light * 0.85, FIRE);
        }
        const n = heavy ? 15 : 7;
        for (let i = 0; i < n; i++) {
            const angle = turn + 2.4 * i;
            const scale = hash(seed, 127 + i);
            const v = speed * (0.72 + 2.4 * hash(seed, 360 + i));
            const dx = Math.cos(angle) * v;
            const dz = Math.sin(angle) * v;
            const vy = (scale - 0.14) * 4.7;
            const h = y + t * (vy - 9.1 * t);
            if (h < ground) continue;
            const trail = 0.01 + scale * 0.022;
            if (wet) {
                this.smoke.add(x + dx * t, h, z + dz * t, 0.04 + 0.08 * time, VAPOR, energy * 0.83, scale, time, 0, h - ground);
            } else {
                this.cinders.add(x + dx * t, h, z + dz * t, dx * trail, (vy - 18.2 * t) * trail, dz * trail, size * (0.006 + scale * 0.01), i % 3 === 0 ? 0 : energy, energy * 1.35, scale);
            }
        }
    }

    flash(seed: number, x: number, y: number, z: number, angle: number, heavy: boolean, t: number, lift: number): void {
        const salt = hash(seed, 749);
        const fade = 1 - t / ((heavy ? 0.095 : 0.058) * (0.74 + 0.56 * salt));
        if (fade <= 0) return;
        const size = (heavy ? 0.474 : 0.17) * (0.68 + 0.61 * hash(seed, 771));
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const reach = size * (0.69 + salt * 0.71) * (1.17 - 0.56 * fade);
        const heat = Math.sqrt(fade);
        this.cinders.add(x + c * reach, y, z + s * reach, c * reach, 0, s * reach, size * 0.16, 1.32, 1.57 * heat, salt);
        if (heavy) this.flames.add(x + c * reach, y, z + s * reach, size * 0.69, fade, salt, t * 5.2, lift);
        const twist = hash(seed, 772) * TAU;
        const rays = heavy ? 7 : 3;
        for (let i = 0; i < rays; i++) {
            const a = twist + i * TAU / rays;
            const r = size * (0.143 + 0.36 * hash(seed, 804 + i));
            const d = reach * (0.37 + 0.72 * hash(seed, 799 + i));
            const dx = c * d + r * Math.cos(a) * s;
            const dz = s * d - r * Math.cos(a) * c;
            const dy = r * Math.sin(a);
            this.cinders.add(x + dx, y + dy, z + dz, dx, dy, dz, size * 0.053, 1.24 * heat, 0.81 * fade, salt);
        }
    }

    exhaust(seed: number, x: number, y: number, z: number, angle: number, heavy: boolean, t: number, lift: number): void {
        const size = (heavy ? 0.67 : 0.24) * (0.77 + 0.42 * hash(seed, 749));
        const u = t / (heavy ? 0.71 : 0.44);
        if (u >= 1) return;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const drift = (1 - Math.exp(-8.7 * t)) * size;
        const reach = 0.61 + 0.59 * hash(seed, 723);
        const wind = t * u;
        const count = heavy ? 5 : 3;
        for (let k = 0; k < count; k++) {
            const salt = hash(seed, k + 761);
            const fraction = k / (count - 1);
            const d = drift * (0.26 + reach * fraction);
            const side = drift * (salt - 0.5) * (0.46 + u);
            const h = size * (0.064 + u * (0.43 + salt * 0.59)) + 0.041 * Math.sin(9.2 * u + k) * u;
            const dx = x + d * c - side * s + wind * 0.54;
            const dz = z + d * s + side * c - wind * 0.72;
            const r = size * (0.21 + 0.16 * fraction + 0.71 * Math.sqrt(u));
            const light = Math.max(0, 1.24 - u * 6.7);
            const alpha = (heavy ? 0.52 : 0.31) * (1 - u) * saturate(12 * u);
            this.smoke.add(dx, y + h, dz, r, salt < 0.44 ? ASH : VAPOR, alpha, salt, u * 1.43, light, lift + h);
        }
    }

    damage(seed: number, x: number, y: number, z: number, size: number, lift: number, severity: number, seconds: number): void {
        const heat = saturate((severity - 0.44) * 2.15);
        const count = 7;
        for (let k = 0; k < count; k++) {
            const u = (seconds * 0.64 + (k + hash(seed, 540 + k)) / count) % 1;
            const fraction = u * u;
            const dx = 1.21 * fraction + 0.14 * Math.sin(6.4 * u + k);
            const dz = -1.58 * fraction + 0.21 * Math.cos(7.5 * u + k);
            const h = size * (0.18 + u * 2.07);
            const strength = severity * (1 - u) * saturate(u * 7);
            this.smoke.add(x + dx * size, y + h, z + dz * size, size * (0.27 + 0.77 * u), k % 3 ? SOOT : ASH, strength * 0.86, hash(seed, 552 + k), 2.1 * u, heat * (1 - u) * 0.79, lift + h);
        }
        if (heat <= 0) return;
        const flicker = 0.86 + 0.14 * Math.sin(17 * seconds + seed);
        this.fires.add(x, y + size * 0.28, z, size * flicker, heat * 0.94, hash(seed, 94), 2.17 * seconds, lift + size * 0.28);
        this.lights.add(x, y - 0.25, z, size * heat * flicker, FIRE);
    }

    burst(seed: number, x: number, y: number, z: number, size: number, t: number, wet: boolean, heights: Heights, pixels: number): void {
        if (t < 0 || t > 1.67) return;
        const reach = Math.min(size, 3.6);
        const floor = Math.max(groundAt(heights, x, z), LEVEL.water);
        const detail = pixels > 92;
        if (t < 0.21) {
            const flash = (1 - t / 0.21) ** 3;
            this.glows.add(x, y + 0.19, z, reach * (1.19 + t * 3.4), SPARK, 1.56 * flash);
        }
        if (wet) {
            this.splash(seed, x, floor, z, reach, t);
            return;
        }
        if (detail && t < 1.14) this.spray(seed, x, y, z, reach, t, heights);
        if (t < 1.28) this.streamers(seed, x, y, z, reach, t, floor, detail);
        if (size < 1.25) return;
        const n = detail && size >= 2.5 ? 3 : 2;
        for (let i = 0; i < n; i++) {
            const delay = (0.17 + 0.14 * i) * (0.69 + 0.61 * hash(seed, 61 + i));
            const age = t - delay;
            if (age < 0 || age >= 0.91) continue;
            const phase = age / 0.91;
            const a = hash(seed, 60) * TAU + i * 2.4;
            const r = reach * (0.44 + 0.41 * hash(seed, 70 + i) + phase * 0.31);
            const dx = x + Math.cos(a) * r + phase * 0.24;
            const dz = z + Math.sin(a) * r - phase * 0.32;
            const h = y + reach * (-0.085 + phase * (0.83 + 0.61 * hash(seed, 90 + i)));
            const radius = reach * (0.21 + 0.61 * Math.sqrt(phase)) * (0.87 + 0.27 * hash(seed, 91 + i));
            const heat = saturate(phase * 8) * (1 - phase) ** 1.2;
            this.flames.add(dx, h, dz, radius * 1.14, 1.15 * heat, hash(seed, 50 + i), phase * 2.7, h - floor);
            this.smoke.add(dx, h + radius * 0.49, dz, radius * 1.22, SOOT, 0.81 * Math.sin(phase * Math.PI), hash(seed, 80 + i), phase * 1.5, heat * 1.51, h - floor + radius * 0.49);
            if (i === 0) this.lights.add(dx, h - 0.34, dz, heat * reach * 1.35, FIRE);
        }
    }

    eject(seed: number, x: number, floor: number, z: number, size: number, time: number, pale: boolean, detail: boolean): void {
        const count = detail ? 14 : 8;
        const reach = Math.sqrt(Math.min(size, 3.07));
        const ground = pale ? VAPOR : GRIT;
        for (let k = 0; k < count; k++) {
            const salt = hash(seed, 1730 + k);
            const t = time - salt * 0.086;
            if (t <= 0 || t > 1.31) continue;
            const a = k * 2.39996 + hash(seed, 1752) * TAU + 0.66 * salt;
            const steep = k % 3 !== 0;
            const speed = reach * (steep ? 1.01 + salt * 1.47 : 2.03 + salt * 1.58);
            const height = reach * (steep ? 2.15 + 2.58 * hash(seed, 1790 + k) : 0.43 + salt * 0.63);
            const d = speed * (1 - Math.exp(-5.2 * t));
            const peak = height * (1 - Math.exp(-5.87 * t)) - (steep ? 4.6 : 2.3) * t * t;
            const drift = t * t * 1.14;
            const cx = Math.cos(a);
            const cz = Math.sin(a);
            const fade = saturate(t * 19.0) * saturate(1.19 - t) ** 1.4;
            const n = detail ? 9 : 6;
            for (let j = 0; j < n; j++) {
                const u = (j + 1) / n;
                const noise = hash(seed, 1861 + k * n + j);
                const curl = (0.027 + 0.11 * t) * Math.sin(11.6 * u + t * 8.4 + salt * 12.6);
                const vx = x + d * cx * u + cz * curl + 0.58 * drift;
                const vz = z + d * cz * u - cx * curl - 0.79 * drift;
                const h = peak * u + t * (0.36 + 0.31 * noise);
                if (h < -0.052) continue;
                const radius = reach * (0.065 + 0.32 * (1 - u) + 0.46 * t) * (0.67 + 0.61 * noise);
                const mist = !steep || (pale && j >= n - 2 && k % 2 === 0);
                const color = mist ? ground : k % 2 ? SOOT : ASH;
                this.smoke.add(vx, floor + h, vz, radius, color, fade * (0.68 + 0.32 * noise),
                    noise, t * 1.26, saturate(1 - t * 4.2) * (1 - u), h);
            }
        }
    }

    private streamers(seed: number, x: number, y: number, z: number, size: number, t: number, floor: number, detail: boolean): void {
        const count = (detail ? 4 : 3) + Math.floor(hash(seed, 87) * 3);
        for (let k = 0; k < count; k++) {
            const life = t - hash(seed, k + 20) * 0.113;
            if (life <= 0) continue;
            const angle = k * 2.39996 + TAU * hash(seed, 0) + 0.65 * hash(seed, k + 41);
            const height = 0.49 + hash(seed, k + 81) * 1.35;
            const reach = 1.07 + (2.68 - height) * hash(seed, k + 121);
            const dx = Math.cos(angle) * reach * size;
            const dz = Math.sin(angle) * reach * size;
            const up = Math.sqrt(size) * (3.61 + 4.92 * height);
            const samples = detail ? 15 : 9;
            const duration = 0.31 + 0.42 * hash(seed, k + 322);
            const flying = Math.min(duration, life);
            const swirl = hash(seed, k + 147);
            const hot = 0.09 + 1.41 * swirl ** 2;
            for (let j = 0; j < samples; j++) {
                const birth = flying * ((j + 1) / samples) ** 1.26;
                const age = life - birth;
                if (age > 0.78) continue;
                const p = age / 0.78;
                const salt = hash(seed, 160 + 15 * k + j);
                const d = 1 - Math.exp(-birth * 3);
                const curl = 0.093 * size * Math.sin(birth * 13 + p * 4.5 + 6.28 * swirl);
                const h = y + birth * (up - 14.3 * birth) + size * (p * 0.61 + salt * 0.09);
                if (h <= floor) continue;
                const px = x + dx * d + curl + p * p * 0.83;
                const pz = z + dz * d + (salt - 0.5) * size * 0.18 - 1.11 * p * p;
                const r = size * (0.074 + 0.37 * p + (1.0 - d) * 0.197) * (0.63 + 0.77 * salt + 0.24 * swirl);
                const fade = (1 - p) * (1 - 0.45 * d);
                this.smoke.add(px, h, pz, r, k % 3 === 1 ? GRIT : SOOT, 0.93 * fade, salt, p * 2, hot * (1 - 0.67 * d) * Math.max(0, 1 - p * 5.8), h - floor);
            }
            if (life > duration) continue;
            const d = 1 - Math.exp(-life * 3);
            const h = y + life * (up - 14.3 * life);
            if (h <= floor) continue;
            const fade = Math.max(0, 1 - life / duration);
            const px = x + dx * d;
            const pz = z + dz * d;
            this.cinders.add(px, h, pz, dx * (1 - d) * 0.122, (up - 28.6 * life) * 0.041, dz * (1 - d) * 0.122, 0.019 * size, 1.31 * fade, fade * 3.2, swirl);
            if (swirl > 0.56) this.flames.add(px, h, pz, size * (0.053 + 0.095 * swirl), 1.03 * fade, swirl, life * 3, h - floor);
            this.glows.add(px, h, pz, size * (0.094 + 0.065 * swirl), SPARK, fade * hot);
        }
    }

    private spray(seed: number, x: number, y: number, z: number, size: number, t: number, heights: Heights): void {
        const total = 31 + Math.floor(size * 22);
        const root = Math.sqrt(size);
        for (let i = 0; i < total; i++) {
            const age = t - 0.22 * hash(seed, 1061 + i);
            if (age <= 0) continue;
            const glow = i % 5 > 1;
            const salt = hash(seed, 830 + i);
            const scale = salt * (glow ? 0.007 : 0.024) + 0.004;
            const a = hash(seed, 340 + i) * TAU;
            const speed = (3.61 + hash(seed, 460 + i) * 12.4) * root;
            const vx = Math.cos(a) * speed;
            const vz = Math.sin(a) * speed;
            const up = (1.87 + hash(seed, 582 + i) * 8.84) * root;
            const d = (1 - Math.exp(-1.77 * age)) / 1.77;
            const px = x + vx * d;
            const pz = z + vz * d;
            const h = y + age * (up - 15.1 * age);
            if (h < groundAt(heights, px, pz)) continue;
            const fade = saturate((1.13 - t) * 3) * (glow ? saturate(1.34 - age * (1.1 + hash(seed, 709 + i))) : 0.96);
            const tail = (glow ? 0.022 : 0.0039) * (1.6 - salt);
            const side = tail * (1 - 1.77 * d);
            this.cinders.add(px, h, pz, vx * side, (up - 30.2 * age) * tail, vz * side, scale * root, glow ? fade * 0.83 : 0, fade, salt);
        }
    }

    private splash(seed: number, x: number, y: number, z: number, size: number, time: number): void {
        if (time > 1.1) return;
        for (let i = 0; i < 38; i++) {
            const u = hash(seed, i + 21);
            const t = time - u * 0.13;
            if (t < 0) continue;
            const angle = i * 2.4;
            const radius = size * (0.21 + 3.14 * t) * (0.4 + hash(seed, i + 61));
            const h = t * (4.47 + u * 9.81 - t * 16.1);
            if (h < 0) continue;
            this.smoke.add(x + radius * Math.cos(angle), y + h, z + radius * Math.sin(angle), size * (0.066 + hash(seed, i + 115) * 0.17 + t * 0.19), VAPOR, 0.86 * (1 - t), u, 1.4 * t, 0, h);
        }
    }
}

export function inFrame(camera: PerspectiveCamera, x: number, y: number, z: number, radius: number): boolean {
    const m = camera.matrixWorldInverse.elements;
    const f = camera.projectionMatrix.elements;
    const d = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
    if (d < -radius) return false;
    const dx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const dy = m[1] * x + m[5] * y + m[9] * z + m[13];
    return Math.abs(dx) < (d + radius) / f[0] + radius && Math.abs(dy) < (d + radius) / f[5] + radius;
}
