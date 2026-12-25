import { findIndex } from "../frame.js";
import { visibleUnit, type View } from "../renderer.js";
import type { Scene } from "../scene.js";
import type { Frame } from "../schema.js";
import { groundAt, hash, type Heights } from "./heights.js";
import { ease, Heading, pulse } from "./motion.js";
import { ANKLE, Gesture, shoulderWidth, stepTime } from "./stride.js";

export const WINDOW = 13;

export function incline(heights: Heights, x: number, z: number, c: number, s: number): number {
    const rise = groundAt(heights, x + 0.172 * c, z + 0.172 * s) - groundAt(heights, x - 0.172 * c, z - 0.172 * s);
    return Math.atan(Math.min(0.51, Math.max(-0.51, rise / 0.344)));
}

export class Footwork {
    readonly gesture = new Gesture();
    protected readonly speed = new Float64Array(WINDOW);
    protected readonly pathX = new Float64Array(WINDOW + 1);
    protected readonly pathZ = new Float64Array(WINDOW + 1);
    protected samples = 0;
    protected readonly facing = new Heading();
    rate = 0;
    heading = 0;
    gait = 0;
    stride = 0;
    protected turn = 0;
    protected ahead = 0;
    protected start = 0;
    protected stop = 0;
    protected braking = 0;
    protected counterbalance = 0;
    private readonly reversal = new Float64Array(WINDOW);
    protected moving = 0;
    protected exertion = 0;

    protected trace(view: View, next: Frame, alpha: number, i: number, pace: number): void {
        const { scene, perspective } = view;
        const { tick } = next;
        const id = next.units.id[i]!;
        const direction = Math.atan2(next.units.dir_y[i]!, next.units.dir_x[i]!);
        this.facing.reset(direction, tick, id, alpha, 6.97 + 1.3 * hash(id, 137));
        let lookX = Math.cos(direction) * alpha;
        let lookZ = Math.sin(direction) * alpha;
        let x = next.units.x[i]!;
        let z = next.units.y[i]!;
        this.pathX[0] = x;
        this.pathZ[0] = z;
        this.samples = 1;
        const scale = scene.ticksPerSecond / Math.max(pace, 1);
        let lastX = 0;
        let lastZ = 0;
        this.braking = this.counterbalance = 0;
        this.reversal.fill(0);
        for (let k = 0; k < WINDOW; k++) {
            const older = tick > k ? view.frame(tick - 1 - k)?.units : undefined;
            const j = older ? findIndex(older.id, older.rows, id) : -1;
            if (!older || j < 0 || !visibleUnit(older, j, scene, perspective)) {
                this.speed.fill(0, k);
                break;
            }
            const dx = x - older.x[j]!;
            const dz = z - older.y[j]!;
            x = older.x[j]!;
            z = older.y[j]!;
            this.pathX[this.samples] = x;
            this.pathZ[this.samples++] = z;
            this.speed[k] = Math.min(1, Math.hypot(dx, dz) * scale);
            const opposition = -(dx * lastX + dz * lastZ) * scale * scale;
            if (opposition > 0.44) {
                const force = ease((opposition - 0.44) * 2.5);
                const age = (k - 1 + alpha) / scene.ticksPerSecond;
                this.reversal[k - 1] = force;
                this.braking = Math.max(this.braking, force * pulse(age, 0.106, 0.15, 0.371));
                const lag = 0.026 + 0.047 * hash(id, 523);
                this.counterbalance = Math.max(this.counterbalance, force * pulse(age - lag, 0.134, 0.182, 0.434));
            }
            lastX = dx;
            lastZ = dz;
            const angle = Math.atan2(older.dir_y[j]!, older.dir_x[j]!);
            this.facing.add(angle, k + 1);
            if (k < 3) {
                const weight = k < 2 ? 1 : 1 - alpha;
                lookX += Math.cos(angle) * weight;
                lookZ += Math.sin(angle) * weight;
            }
        }
        this.heading = this.facing.finish();
        this.turn = Math.tanh(-this.facing.rate * 0.29);
        this.ahead = (Math.sin(this.heading) * lookX - Math.cos(this.heading) * lookZ) / 3;
        const a = this.speed;
        const now = (a[0]! * alpha + a[1]! + a[2]! + a[3]! * (1 - alpha)) / 3;
        const prior = (a[3]! * alpha + a[4]! + a[5]! + a[6]! * (1 - alpha)) / 3;
        const earlier = (a[6]! * alpha + a[7]! + a[8]! + a[9]! * (1 - alpha)) / 3;
        this.start = Math.max(0, now - prior);
        this.stop = Math.max(0, prior - now, 0.63 * (earlier - now));
        this.gait = Math.min(1, 0.87 * now + 0.33 * prior);
        this.moving = ease(0.52 * now + 0.39 * prior + 0.19 * earlier);
        this.exertion = 0.39 * earlier + 0.35 * prior + 0.26 * now;
    }

    // 折返时先在重心附近着地，避免摆动脚从身前直接移到身后。
    private landingSpeed(path: Float64Array, k: number, t: number): number {
        const last = path[k + 1]! - path[k + 2]!;
        const now = path[k]! - path[k + 1]!;
        const brake = 0.34 * this.reversal[k]!;
        const coast = 0.34 * this.reversal[k + 1]!;
        const start = coast ? last + coast * (path[k + 2]! - path[k + 3]! - last) : last;
        const end = now + brake * (last - now);
        return end + (start - end) * t;
    }

    protected plant(scene: Scene, id: number, alpha: number, time: number, width: number, c: number, s: number, pace: number): void {
        const g = this.gesture;
        g.stance = g.plantX = g.plantZ = g.plantTurn = g.release = g.anklePitch = 0;
        if (this.gait < 0.11) return;
        const a = this.pathX;
        const b = this.pathZ;
        const cell = scene.map.cell;
        if (this.samples >= 5) {
            const t = 1 - alpha;
            const dx = g.centerX - (a[3]! + (a[4]! - a[3]!) * t) / cell;
            const dz = g.centerZ - (b[3]! + (b[4]! - b[3]!) * t) / cell;
            const run = 3 * pace / (cell * scene.ticksPerSecond);
            const inv = 1 / Math.max(0.91 * run, Math.hypot(dx, dz), 0.001);
            const blend = ease((this.gait - 0.11) / 0.4);
            g.forward = 1 + ((dx * c + dz * s) * inv - 1) * blend;
            g.lateral = (dz * c - dx * s) * inv * blend;
        }
        const step = Math.round(this.stride / Math.PI);
        const phase = this.stride - step * Math.PI;
        if (Math.abs(phase) >= 1.54) return;
        const ticks = scene.ticksPerSecond / (2 * Math.PI * this.rate);
        const elapsed = time - stepTime(id, step, this.rate) * scene.ticksPerSecond;
        const lead = Math.max(0.6 * ticks, -elapsed);
        const planted = Math.max(0, elapsed + lead);
        const age = 1 - alpha + planted;
        const k = Math.floor(age);
        if (k + 2 >= this.samples) return;
        const t = age - k;
        const x = a[k]! + (a[k + 1]! - a[k]!) * t;
        const z = b[k]! + (b[k + 1]! - b[k]!) * t;
        const speed = Math.max(1, pace / scene.ticksPerSecond);
        const vx = this.landingSpeed(a, k, t);
        const vz = this.landingSpeed(b, k, t);
        const norm = Math.max(speed, Math.hypot(vx, vz));
        const advance = lead * speed / norm;
        const dx = ((x + vx * advance) / cell - g.centerX) / width;
        const dz = ((z + vz * advance) / cell - g.centerZ) / width;
        // 转身时保持落脚瞬间的朝向，避免身体转动带着支撑脚绕圈。
        g.plantTurn = -this.facing.turnSince(planted);
        const cos = Math.cos(g.plantTurn);
        const sin = Math.sin(g.plantTurn);
        const lateral = (vz * (c * cos - s * sin) - vx * (s * cos + c * sin)) / norm;
        const side = step % 2 ? -1 : 1;
        const spread = 0.071 + 0.04 * ease((Math.abs(lateral) - 0.08) * 2.4);
        const across = (dz * c - dx * s) * side + spread * cos - 0.071;
        g.stance = side * ease((1.54 - Math.abs(phase)) / 1.04) * ease((this.gait - 0.11) / 0.68);
        g.plantZ = side * Math.min(0.26, Math.max(-0.236, across));
        const reach = Math.sqrt(0.338 ** 2 - g.plantZ ** 2);
        const limit = Math.min(0.282, reach);
        const target = dx * c + dz * s - side * spread * sin;
        g.plantX = Math.min(limit, Math.max(-limit, target));
        // 超出腿长时先绕鞋尖或鞋跟卸力，再抬脚，避免平移已踩实的靴底。
        const excess = Math.max(Math.abs(target) - limit, Math.abs(across) - (across > 0 ? 0.236 : 0.26));
        if (excess <= -0.019) return;
        const along = target * cos + side * across * sin;
        g.release = ease((excess + 0.019) / 0.154);
        g.anklePitch = g.release * (0.98 * ease(0.5 + 4 * along) - 0.61);
    }
}

interface Print {
    x: number;
    z: number;
    forwardX: number;
    forwardZ: number;
    pressure: number;
}

export class Footprints extends Footwork {
    private records = new WeakMap<Frame, Map<number, Print | null>>();
    private perspective = -1;

    at(view: View, heights: Heights, frame: Frame, index: number, step: number, rate: number, alpha: number): Print | null {
        if (this.perspective !== view.perspective) {
            this.records = new WeakMap();
            this.perspective = view.perspective;
        }
        const id = frame.units.id[index]!;
        let entries = this.records.get(frame);
        const cached = entries?.get(id);
        if (cached !== undefined) return cached;
        if (!entries) {
            entries = new Map();
            this.records.set(frame, entries);
        }
        const mark = this.solve(view, heights, frame, index, step, rate, alpha);
        entries.set(id, mark);
        return mark;
    }

    private solve(view: View, heights: Heights, frame: Frame, i: number, step: number, rate: number, alpha: number): Print | null {
        const { scene } = view;
        const id = frame.units.id[i]!;
        const pace = scene.rules.units[scene.unit_kinds[frame.units.kind[i]!]!]?.speed ?? 0;
        this.trace(view, frame, alpha, i, pace);
        if (this.samples < 3 || this.gait < 0.38) return null;
        const width = shoulderWidth(id);
        const c = Math.cos(this.heading);
        const s = Math.sin(this.heading);
        const g = this.gesture;
        g.centerX = (this.pathX[0]! * alpha + this.pathX[1]! * (1 - alpha)) / scene.map.cell;
        g.centerZ = (this.pathZ[0]! * alpha + this.pathZ[1]! * (1 - alpha)) / scene.map.cell;
        this.stride = step * Math.PI;
        this.rate = rate;
        this.plant(scene, id, alpha, frame.tick - 1 + alpha, width, c, s, pace);
        if (g.stance === 0 || g.release * Math.abs(g.stance) > 0.32) return null;
        const side = step % 2 ? -1 : 1;
        const pressure = Math.abs(g.stance);
        const forwardX = Math.cos(this.heading + pressure * g.plantTurn);
        const forwardZ = Math.sin(this.heading + pressure * g.plantTurn);
        const pitch = incline(heights, g.centerX, g.centerZ, c, s) + pressure * g.anklePitch;
        const sole = 0.035 * Math.cos(pitch) + ANKLE * Math.sin(pitch);
        const x = g.plantX * pressure + side * 0.085 * (1 - this.gait) * (1 - pressure);
        const z = g.plantZ * pressure + side * 0.071;
        return {
            x: g.centerX + (c * x - s * z + sole * forwardX) * width,
            z: g.centerZ + (s * x + c * z + sole * forwardZ) * width,
            forwardX, forwardZ, pressure,
        };
    }
}
