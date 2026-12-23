import { Color, type DirectionalLight, type Fog, type HemisphereLight, type Scene as World } from "three";
import type { Scene } from "../scene.js";
import type { Aerosol } from "./aerosol.js";
import type { Flashes } from "./flashes.js";
import { groundAt, hash, type Heights } from "./heights.js";
import type { Ribbons } from "./ribbons.js";
import type { SkyUniforms } from "./sky.js";
import type { Glows } from "./sprites.js";

const GATHER_SECONDS = 4;
const CLEAR_SECONDS = 3;
const BEAT_SECONDS = 1.15;
const REACH = 34;
const CEILING = 44;
const GLOOM_HORIZON = new Color(0x39424f);
const GLOOM_ZENITH = new Color(0x0e131c);
const GLOOM_SUN = new Color(0x9db4e6);
const BOLT = [0.72, 0.82, 1] as const;
const ARC = [0.55, 0.72, 1] as const;

// 磁暴此刻有多重：开始前几秒天色就暗下来，结束后几秒散去。
export function stormLevel(scene: Scene, seconds: number): number {
    let level = 0;
    for (const { start_ms, end_ms } of scene.storms) {
        const gather = (seconds - start_ms / 1000 + GATHER_SECONDS) / GATHER_SECONDS;
        const clear = (end_ms / 1000 + CLEAR_SECONDS - seconds) / CLEAR_SECONDS;
        level = Math.max(level, Math.min(gather, clear, 1));
    }
    return level * level * (3 - 2 * level);
}

// Why: 磁暴里连线断开、视野缩小（规则第 10 节），天色、闪电和建筑上的电弧让人一眼看出是磁暴。明暗和闪电只由显示时刻算出，跳转后画面一致。
export class Storm {
    level = 0;
    private flash = 0;
    private seconds = 0;
    private readonly sunColor: Color;
    private readonly horizon: Color;
    private readonly zenith: Color;
    private readonly sunPower: number;
    private readonly skyPower: number;

    constructor(private readonly world: World, private readonly sun: DirectionalLight, private readonly dome: HemisphereLight, private readonly sky: SkyUniforms, private readonly air: Aerosol) {
        this.sunColor = sun.color.clone();
        this.sunPower = sun.intensity;
        this.skyPower = dome.intensity;
        this.horizon = sky.skyHorizon.value.clone();
        this.zenith = sky.skyZenith.value.clone();
    }

    update(scene: Scene, seconds: number): void {
        const level = stormLevel(scene, seconds);
        const beat = Math.floor(seconds / BEAT_SECONDS);
        const flash = level * this.pulse(beat, seconds);
        if (level === 0 && this.level === 0) return;
        this.level = level;
        this.flash = flash;
        this.seconds = seconds;
        this.sun.color.copy(this.sunColor).lerp(GLOOM_SUN, 0.8 * level);
        this.sun.intensity = this.sunPower * (1 - 0.74 * level + 0.95 * flash);
        this.dome.intensity = this.skyPower * (1 - 0.34 * level + 1.5 * flash);
        this.world.environmentIntensity = 1 - 0.55 * level + flash;
        this.sky.skyGloom.value = 0.92 * level;
        this.sky.skyHorizon.value.copy(this.horizon).lerp(GLOOM_HORIZON, 0.86 * level).lerp(GLOOM_SUN, 0.3 * flash);
        this.sky.skyZenith.value.copy(this.zenith).lerp(GLOOM_ZENITH, 0.9 * level).lerp(GLOOM_SUN, 0.22 * flash);
        (this.world.fog as Fog).color.copy(this.sky.skyHorizon.value);
        this.air.daylight.sunTone.value.copy(this.sun.color).multiplyScalar(this.sun.intensity / Math.PI);
        this.air.daylight.skyTone.value.copy(this.dome.color).multiplyScalar(this.dome.intensity / Math.PI);
    }

    // 每一拍里可能有一道闪电，亮一下、暗一下、再亮一下。
    private pulse(beat: number, seconds: number): number {
        if (hash(beat, 911) > 0.62) return 0;
        const t = seconds - beat * BEAT_SECONDS - 0.7 * hash(beat, 913);
        if (t < 0 || t > 0.42) return 0;
        return Math.max(Math.exp(-t * 26), t > 0.12 ? 0.72 * Math.exp(-(t - 0.12) * 14) : 0);
    }

    bolts(heights: Heights, focusX: number, focusZ: number, glow: Ribbons, glows: Glows, lights: Flashes): void {
        if (this.flash < 0.03) return;
        const beat = Math.floor(this.seconds / BEAT_SECONDS);
        // Why: 落点按地图上的方格取，镜头平移时闪电不跟着跑。
        const x = (Math.round(focusX / REACH) + hash(beat, 921) * 1.7 - 0.85) * REACH;
        const z = (Math.round(focusZ / REACH) + hash(beat, 923) * 1.5 - 1.05) * REACH;
        const ground = groundAt(heights, Math.min(Math.max(x, 0), heights.side), Math.min(Math.max(z, 0), heights.side));
        this.channel(glow, beat, x + (hash(beat, 925) - 0.5) * 16, CEILING, z - 6 * hash(beat, 927), x, ground, z, 13, 0.24, this.flash);
        for (let k = 0; k < 3; k += 1) {
            const u = 0.3 + 0.2 * k;
            const y = CEILING + (ground - CEILING) * u;
            this.channel(glow, beat * 7 + k, x + 2 * hash(beat, 930 + k), y, z, x + (hash(beat, 940 + k) - 0.5) * 17, y - 11 - 6 * hash(beat, 950 + k), z + 3, 6, 0.1, this.flash * 0.6);
        }
        glows.add(x, ground + 0.4, z, 5, BOLT, 1.7 * this.flash);
        lights.add(x, ground + 2, z, 26 * this.flash, BOLT);
    }

    private channel(glow: Ribbons, seed: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, steps: number, width: number, strength: number): void {
        let px = ax;
        let py = ay;
        let pz = az;
        const wild = 0.085 * Math.abs(ay - by);
        const bend = (knot: number, salt: number): number => (knot % steps === 0 ? 0 : (hash(seed * 31 + knot, salt) - 0.5) * wild);
        // 大弯里再套三段小折，近看才像闪电，不像折线图。
        const sway = (k: number, salt: number): number => {
            const knot = Math.floor(k / 3);
            const u = k / 3 - knot;
            return bend(knot, salt) * (1 - u) + bend(knot + 1, salt) * u + (u === 0 ? 0 : (hash(seed * 97 + k, salt) - 0.5) * 0.34 * wild);
        };
        for (let k = 1; k <= 3 * steps; k += 1) {
            const t = k / (3 * steps);
            const nx = ax + (bx - ax) * t + sway(k, 961);
            const nz = az + (bz - az) * t + sway(k, 967);
            const ny = ay + (by - ay) * t;
            glow.add(px, py, pz, nx, ny, nz, width * (1.2 - 0.5 * t), 1.6, BOLT, Math.min(1, 1.4 * strength));
            glow.add(px, py, pz, nx, ny, nz, width * 5, 4, BOLT, 0.17 * strength);
            px = nx;
            py = ny;
            pz = nz;
        }
    }

    // 有电的塔顶噼啪跳动的电弧。
    arcs(id: number, x: number, y: number, z: number, reach: number, glow: Ribbons, glows: Glows): void {
        if (this.level < 0.2) return;
        const step = Math.floor(this.seconds * 13);
        for (let k = 0; k < 2; k += 1) {
            const seed = id * 17 + step * 3 + k;
            if (hash(seed, 971) > 0.42 * this.level) continue;
            const angle = hash(seed, 973) * Math.PI * 2;
            const r = reach * (0.5 + 0.7 * hash(seed, 977));
            let px = x;
            let py = y;
            let pz = z;
            for (let j = 1; j <= 5; j += 1) {
                const t = j / 5;
                const nx = x + r * t * Math.cos(angle) + (hash(seed + j, 981) - 0.5) * 0.4 * reach;
                const nz = z + r * t * Math.sin(angle) + (hash(seed + j, 983) - 0.5) * 0.4 * reach;
                const ny = y - reach * 1.3 * t * t + (hash(seed + j, 987) - 0.5) * 0.3 * reach;
                glow.add(px, py, pz, nx, ny, nz, 0.035, 1.2, ARC, 0.95);
                glow.add(px, py, pz, nx, ny, nz, 0.2, 2.4, ARC, 0.16);
                px = nx;
                py = ny;
                pz = nz;
            }
            glows.add(x, y, z, 0.7 * reach, ARC, 0.7);
        }
    }
}
