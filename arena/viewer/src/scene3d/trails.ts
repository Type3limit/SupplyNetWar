import { Matrix4 } from "three";
import { findIndex } from "../frame.js";
import { visibleTo, type View } from "../renderer.js";
import { PRINT, type Decals } from "./decals.js";
import { chassisScale } from "./vehicles.js";
import type { Pool } from "./actors.js";
import type { Puffs } from "./sprites.js";
import { groundAt, hash, submerged, type Heights } from "./heights.js";

const CONTACT: Readonly<Record<string, readonly [number, number, number]>> = {
    truck: [0.42, 0.16, PRINT.tire],
    raider: [0.4, 0.15, PRINT.tire],
    heavy: [0.62, 0.42, PRINT.belt],
    pioneer: [0.55, 0.36, PRINT.belt],
    siege: [0.55, 0.36, PRINT.belt],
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
        if (i < 0 || !visibleTo(u.seen[i]!, u.owner[i]!, scene, perspective)) break;
        if (tick % 4 !== 0) continue;
        const tx = u.x[i]! / cell;
        const tz = u.y[i]! / cell;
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

const VAPOR = [0.84, 0.881, 0.92] as const;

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
        if (old && index >= 0 && visibleTo(old.seen[index]!, old.owner[index]!, scene, perspective)) {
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
            if (i < 0 || !visibleTo(u.seen[i]!, u.owner[i]!, scene, perspective)) break;
            const a = Math.atan2(u.dir_y[i]!, u.dir_x[i]!);
            const t = (time - tick) / 14;
            const d = rear + 0.54 * (1 - (1 - t) ** 3);
            const x = u.x[i]! / scene.map.cell - d * Math.cos(a) + 0.29 * size * Math.sin(a);
            const z = u.y[i]! / scene.map.cell - d * Math.sin(a) - 0.29 * size * Math.cos(a);
            const seed = hash(id, tick);
            const h = 0.205 * size + t * t * (0.31 + 0.24 * seed);
            const alpha = (0.18 + 0.16 * seed) * Math.min(1, 7 * t) * (1 - t);
            this.puffs.add(x + 0.22 * t, groundAt(heights, x, z) + h, z - 0.25 * t, 0.081 + 0.33 * t, VAPOR, alpha, seed, t, 0, h);
        }
    }
}
