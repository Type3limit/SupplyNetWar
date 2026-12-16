import { Euler, Matrix4 } from "three";
import { findIndex } from "../frame.js";
import { visibleTo, type View } from "../renderer.js";
import { chassisScale } from "./vehicles.js";
import type { Impulses } from "./behavior.js";
import { groundAt, hash, type Heights } from "./heights.js";

const clamp = (t: number): number => Math.min(1, Math.max(-1, t));
const RESPONSE = 3;
const HORIZON = 4 * RESPONSE + 1;

function contact(heights: Heights, x: number, y: number, z: number): number {
    const delta = groundAt(heights, x, z) - y;
    return Math.min(0.31, Math.max(-0.31, delta));
}

const TURN_STEP = 5;

export function vehicleResponse(id: number, wheeled: boolean): number {
    return (wheeled ? 6.56 : 7.1) + hash(id, 271) * 1.07;
}

// Why: 拥挤时相邻方向可能连续反转。身体只追随固定时刻间的短转角，采样相位随个体错开。
export class Heading {
    readonly angle = new Float64Array(3);
    readonly phase = new Float64Array(3);
    count = 0;
    value = 0;
    rate = 0;
    private previous = 0;
    private anchor = 0;
    private alpha = 0;
    private duration = 0;
    private oldest = 0;
    private latest = 0;

    reset(angle: number, tick: number, id: number, alpha: number, duration: number): void {
        this.count = 0;
        this.anchor = (tick + id) % TURN_STEP;
        this.previous = this.value = this.oldest = angle;
        this.rate = this.latest = 0;
        this.alpha = alpha;
        this.duration = duration;
    }

    add(angle: number, age: number): void {
        this.oldest = angle;
        this.latest = age;
        if (age <= this.anchor) {
            this.previous = this.value = angle;
        } else if (age === this.anchor + TURN_STEP) {
            this.turn(angle);
        }
    }

    finish(): number {
        if (this.latest > this.anchor) this.turn(this.oldest);
        return this.value;
    }

    private turn(angle: number): void {
        const delta = this.previous - angle;
        const turn = delta > Math.PI ? delta - Math.PI * 2 : delta < -Math.PI ? delta + Math.PI * 2 : delta;
        const t = Math.min(1, (this.anchor + this.alpha) / this.duration);
        if (t < 1 && turn !== 0) {
            this.phase[this.count] = t;
            this.angle[this.count++] = turn;
        }
        this.value -= turn * (1 - t * t * (3 - 2 * t));
        this.rate += turn * 6 * t * (1 - t);
        this.anchor += TURN_STEP;
        this.previous = angle;
    }
}

export class Pivot {
    readonly matrix = new Matrix4();
    private readonly part = new Matrix4();
    private readonly rotation = new Euler(0, 0, 0, "YXZ");

    place(x: number, y: number, z: number, yaw: number, roll: number, pitch: number, twist: number, lift: number): void {
        this.matrix.makeRotationFromEuler(this.rotation.set(roll, yaw + twist, pitch)).multiply(this.part.makeRotationY(-yaw));
        const v = this.matrix.elements;
        this.matrix.setPosition(
            x - (v[0] * x + v[4] * y + v[8] * z),
            y + lift - (v[1] * x + v[5] * y + v[9] * z),
            z - (v[2] * x + v[6] * y + v[10] * z),
        );
    }

    apply(target: Float32Array, at: number): void {
        this.part.fromArray(target, at).premultiply(this.matrix).toArray(target, at);
    }
}

export class Travel {
    private readonly dx = new Float64Array(HORIZON);
    private readonly dz = new Float64Array(HORIZON);
    private readonly base = new Pivot();
    private readonly body = new Pivot();
    private readonly facing = new Heading();
    private heights: Heights | null = null;
    private scale = 0;
    private size = 1;
    private alpha = 0;
    private spring = 0;
    steering = 0;
    reverse = 0;

    gait = 0;
    acceleration = 0;
    turnRate = 0;
    pitch = 0;
    roll = 0;
    bounce = 0;
    flex = 0;
    heading = 0;

    sample(view: View, index: number, speed: number, wheeled: boolean): void {
        const id = view.next.units.id[index]!;
        const latest = view.next.units;
        this.facing.reset(Math.atan2(latest.dir_y[index]!, latest.dir_x[index]!), view.tick, id, view.alpha, vehicleResponse(id, wheeled));
        const scale = speed > 0 ? view.scene.ticksPerSecond / speed : 0;
        let x = view.next.units.x[index]!;
        let z = view.next.units.y[index]!;
        this.scale = speed / (view.scene.ticksPerSecond * view.scene.map.cell);
        this.alpha = view.alpha;
        for (let n = 0; n < HORIZON; n++) {
            const old = n < view.tick ? view.frame(view.tick - 1 - n)?.units : undefined;
            const k = old ? findIndex(old.id, old.rows, id) : -1;
            if (!old || k < 0 || !visibleTo(old.seen[k]!, old.owner[k]!, view.scene, view.perspective)) {
                this.dx.fill(0, n);
                this.dz.fill(0, n);
                break;
            }
            this.dx[n] = (x - old.x[k]!) * scale;
            this.dz[n] = (z - old.y[k]!) * scale;
            x = old.x[k]!;
            z = old.y[k]!;
            this.facing.add(Math.atan2(old.dir_y[k]!, old.dir_x[k]!), n + 1);
        }
        this.heading = this.facing.finish();
        const r = RESPONSE;
        const a = view.alpha;
        const dx = this.mean(this.dx, 0, a);
        const dz = this.mean(this.dz, 0, a);
        const lastX = this.mean(this.dx, r, a);
        const lastZ = this.mean(this.dz, r, a);
        const now = Math.hypot(dx, dz);
        const before = Math.hypot(lastX, lastZ);
        const earlier = Math.hypot(this.mean(this.dx, r * 2, a), this.mean(this.dz, r * 2, a));
        const oldest = Math.hypot(this.mean(this.dx, r * 3, a), this.mean(this.dz, r * 3, a));
        this.gait = Math.min(1, 0.76 * now + 0.24 * before);
        this.acceleration = clamp(now - before - 0.41 * (before - earlier) + 0.13 * (earlier - oldest));
        this.turnRate = clamp(lastX * dz - lastZ * dx);
        const kind = view.scene.unit_kinds[latest.kind[index]!]!;
        this.size = chassisScale(view.scene, kind);
        const capacity = view.scene.rules.units[kind]?.cargo;
        const cargo = capacity ? Math.min(1, latest.cargo[index]! / capacity) : 0;
        const load = wheeled ? 1 - cargo * 0.26 : 0.62;
        const phase = hash(id, 51) * 6.28;
        const time = view.time / view.scene.ticksPerSecond;
        const idle = Math.sin(time * (17 + 4 * hash(id, 173)) + phase) * 0.0018;
        const bend = clamp(0.27 * this.facing.rate + 0.58 * this.turnRate);
        const turnBack = this.mean(this.dx, 2 * r, a) * lastZ - this.mean(this.dz, 2 * r, a) * lastX;
        const rebound = before - earlier - 0.43 * (earlier - oldest);
        this.spring = load * (0.85 + hash(id, 920) * 0.24);
        const forward = dx * Math.cos(this.heading) + dz * Math.sin(this.heading);
        this.reverse = wheeled ? Math.min(1, Math.max(0, -4 * forward)) : 0;
        const sign = 1 - 2 * this.reverse;
        this.steering = wheeled ? -0.54 * bend * sign : 0;
        this.bounce = this.spring * (idle - 0.016 * Math.abs(bend) - 0.019 * Math.abs(this.acceleration) + 0.012 * Math.abs(rebound));
        this.pitch = this.spring * (0.083 * this.acceleration * sign + 0.44 * idle);
        this.roll = this.spring * (0.116 * bend - 0.032 * turnBack);
        this.flex = 0.45 * this.acceleration - 0.154 * this.gait - 0.15 * rebound + idle * 4;
    }

    react(impulses: Impulses, id: number, x: number, z: number): void {
        impulses.sample(id, x, z, this.heading);
        this.pitch -= this.spring * impulses.push * 0.068;
        this.roll += this.spring * impulses.side * 0.092;
        this.bounce += this.spring * (impulses.flinch * 0.042 - impulses.duck * 0.019);
        this.flex -= impulses.push * 0.235;
    }

    private terrain(heights: Heights, x: number, z: number, c: number, s: number, length: number, width: number): void {
        if (this.scale === 0 || this.gait <= 0 && this.acceleration === 0) return;
        let last = 0;
        let velocity = 0;
        let heave = 0;
        let pitch = 0;
        let roll = 0;
        let prevPitch = 0;
        let prevRoll = 0;
        // Why: 卷积路面高差与衰减响应，悬架在暂停和任意跳转后能复现。
        for (let i = 0; i < 9; i++) {
            const front = groundAt(heights, x + c * length, z - s * length);
            const back = groundAt(heights, x - c * length, z + s * length);
            const side = groundAt(heights, x + s * width, z + c * width);
            const h = (front + back) / 2;
            const longitudinal = (front - back) / (2 * length);
            const lateral = (h - side) / width;
            const dy = h - last;
            if (i > 0) {
                const t = i - 1;
                const weight = Math.exp(-0.48 * t) * Math.sin(0.78 * t + 0.43);
                pitch += weight * (longitudinal - prevPitch);
                roll += weight * (lateral - prevRoll);
                if (i > 1) heave += weight * (velocity - dy);
            }
            velocity = dy;
            last = h;
            prevPitch = longitudinal;
            prevRoll = lateral;
            x -= this.scale * (this.dx[i]! * this.alpha + this.dx[i + 1]! * (1 - this.alpha));
            z -= this.scale * (this.dz[i]! * this.alpha + this.dz[i + 1]! * (1 - this.alpha));
        }
        this.bounce += this.spring * 0.054 * clamp(heave * 13);
        this.pitch += this.spring * 0.074 * clamp(pitch * 6);
        this.roll += this.spring * 0.063 * clamp(roll * 4);
        this.flex -= this.spring * 0.25 * clamp((heave - pitch) * 8);
    }

    private mean(deltas: Float64Array, start: number, alpha: number): number {
        return (alpha * deltas[start]! + deltas[start + 1]! + deltas[start + 2]! + (1 - alpha) * deltas[start + RESPONSE]!) / RESPONSE;
    }

    place(heights: Heights, kind: string, x: number, y: number, z: number, yaw: number): void {
        const scale = this.size;
        const length = scale * (kind === "raider" ? 0.46 : kind === "heavy" ? 0.76 : 0.64);
        const width = scale * (kind === "raider" ? 0.4 : kind === "truck" ? 0.42 : 0.55);
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        this.heights = heights;
        this.terrain(heights, x, z, c, s, length, width);
        const fl = contact(heights, x + length * c - width * s, y, z - length * s - width * c);
        const fr = contact(heights, x + length * c + width * s, y, z - length * s + width * c);
        const bl = contact(heights, x - length * c - width * s, y, z + length * s - width * c);
        const br = contact(heights, x - length * c + width * s, y, z + length * s + width * c);
        const pitch = Math.atan((fl + fr - bl - br) / (4 * length));
        const roll = Math.atan((fl + bl - fr - br) / (4 * width));
        const lift = (fl + fr + bl + br) * 0.25;
        this.base.place(x, y, z, yaw, roll, pitch, 0, lift);
        this.body.place(x, y + this.bounce + 0.36 * scale, z, yaw, this.roll, this.pitch, 0, 0);
        this.body.matrix.premultiply(this.base.matrix);
    }

    wheel(m: Float32Array, i: number, pivot: readonly [number, number, number]): void {
        const [x, radius, z] = pivot;
        if (!z || !this.heights) return;
        const wx = m[i]! * x + m[i + 4]! * radius + m[i + 8]! * z + m[i + 12]!;
        const wy = m[i + 1]! * x + m[i + 5]! * radius + m[i + 9]! * z + m[i + 13]!;
        const wz = m[i + 2]! * x + m[i + 6]! * radius + m[i + 10]! * z + m[i + 14]!;
        m[i + 13] = m[i + 13]! + groundAt(this.heights, wx, wz) + radius - wy;
    }

    apply(matrices: Float32Array, at: number, chassis: boolean): void {
        (chassis ? this.base : this.body).apply(matrices, at);
    }
}
