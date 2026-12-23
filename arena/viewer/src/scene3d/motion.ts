import { Euler, Matrix4 } from "three";
import { courseAt, wrap } from "../course.js";
import { findIndex } from "../frame.js";
import { visibleTo, type View } from "../renderer.js";
import { chassisScale } from "./vehicles.js";
import { onDeck } from "./deck.js";
import type { Impulses } from "./impacts.js";
import { groundAt, hash, noise, type Heights } from "./heights.js";

const clamp = (t: number): number => Math.min(1, Math.max(-1, t));
export const ease = (x: number): number => {
    const t = Math.min(Math.max(0, x), 1);
    return t * t * (3 - 2 * t);
};
export const pulse = (t: number, attack: number, release: number, end: number): number =>
    ease(t / attack) * ease((end - t) / (end - release));

// 小幅度时原样，越大越压住，不超过 most。
const limit = (value: number, most: number): number => most * Math.tanh(value / most);

function contact(heights: Heights, x: number, y: number, z: number): number {
    const delta = groundAt(heights, x, z) - y;
    return Math.min(0.31, Math.max(-0.31, delta));
}

const TURN_STEP = 5;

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

    turnSince(ticks: number): number {
        const span = ticks / this.duration;
        let result = 0;
        for (let i = 0; i < this.count; i++) {
            const phase = this.phase[i]!;
            if (phase >= 1 + span) continue;
            const start = Math.max(0, phase - span);
            const end = Math.min(1, phase);
            result += this.angle[i]! * (end * end * (3 - 2 * end) - start * start * (3 - 2 * start));
        }
        return result;
    }

    private turn(angle: number): void {
        const delta = this.previous - angle;
        const turn = delta > Math.PI ? delta - Math.PI * 2 : delta < -Math.PI ? delta + Math.PI * 2 : delta;
        const phase = (this.anchor + this.alpha) / this.duration;
        if (turn !== 0) {
            this.phase[this.count] = phase;
            this.angle[this.count++] = turn;
        }
        const t = Math.min(1, phase);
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

    shift(x: number, z: number): void {
        const v = this.matrix.elements;
        v[12] += x;
        v[14] += z;
    }

    apply(target: Float32Array, at: number): void {
        this.part.fromArray(target, at).premultiply(this.matrix).toArray(target, at);
    }
}

// Why: 车身当成架在悬架上的阻尼弹簧。响应按每次扰动过去了多久直接算出，不逐帧积分，暂停和跳转后姿态相同。
class Spring {
    private natural = 1;
    private decay = 1;
    private crest = 1;

    tune(frequency: number, damping: number): void {
        this.decay = damping * frequency;
        this.natural = frequency * Math.sqrt(1 - damping * damping);
        const peak = Math.acos(damping);
        this.crest = Math.sin(peak) * Math.exp(-damping * peak / Math.sqrt(1 - damping * damping));
    }

    // 突然受一次推力后的摆动，最大值为 1。
    swing(seconds: number): number {
        return Math.exp(-this.decay * seconds) * Math.sin(this.natural * seconds) / this.crest;
    }

    // 地面突然抬高一级后车身还差多少没跟上，从 1 摆回 0。
    lag(seconds: number): number {
        const angle = this.natural * seconds;
        return Math.exp(-this.decay * seconds) * (Math.cos(angle) - this.decay / this.natural * Math.sin(angle));
    }
}

interface Chassis {
    frequency: number;
    damping: number;
    dive: number;
    lean: number;
    rough: number;
    base: number;
}

const WHEELED: Chassis = { frequency: 11.5, damping: 0.27, dive: 0.2, lean: 0.24, rough: 0.05, base: 1.04 };
const TRACKED: Chassis = { frequency: 7.9, damping: 0.21, dive: 0.17, lean: 0.1, rough: 0.044, base: 1 };

const HISTORY = 42;
const BUMPS = 10;

// 画面上的地面是平滑的，这是压过碎石和车辙时的起伏，按世界坐标取，停下来就不晃。
function rough(x: number, z: number): number {
    return 0.64 * noise(x * 0.83, z * 0.83) + 0.36 * noise(x * 2.1 + 31, z * 2.1 + 7);
}

export class Travel {
    private readonly x = new Float64Array(HISTORY + 2);
    private readonly z = new Float64Array(HISTORY + 2);
    private readonly angle = new Float64Array(HISTORY + 2);
    private readonly spring = new Spring();
    private readonly whip = new Spring();
    private readonly kick = new Spring();
    private readonly base = new Pivot();
    private readonly body = new Pivot();
    private heights: Heights | null = null;
    private chassis = WHEELED;
    private rate = 20;
    private size = 1;
    private alpha = 0;
    private soft = 1;
    private frequency = 0;
    private shiftX = 0;
    private shiftZ = 0;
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

    // 最近一段行车路线，单位是格；更早的画面里没有这辆车时按匀速补上，不会凭空晃一下。
    private recall(view: View, index: number): void {
        const { scene, tick, perspective } = view;
        const { cell } = scene.map;
        const { x, z, angle } = this;
        const latest = courseAt(view, tick)!;
        const id = view.next.units.id[index]!;
        x[0] = latest.x[index]! / cell;
        z[0] = latest.y[index]! / cell;
        angle[0] = latest.angle[index]!;
        let known = 1;
        while (known < x.length) {
            const old = tick >= known ? view.frame(tick - known)?.units : undefined;
            const k = old ? findIndex(old.id, old.rows, id) : -1;
            if (!old || k < 0 || !visibleTo(old.seen[k]!, old.owner[k]!, scene, perspective)) break;
            const course = courseAt(view, tick - known)!;
            x[known] = course.x[k]! / cell;
            z[known] = course.y[k]! / cell;
            angle[known] = angle[known - 1]! + wrap(course.angle[k]! - angle[known - 1]!);
            known += 1;
        }
        const vx = known > 1 ? x[known - 1]! - x[known - 2]! : 0;
        const vz = known > 1 ? z[known - 1]! - z[known - 2]! : 0;
        for (let n = known; n < x.length; n += 1) {
            x[n] = x[n - 1]! + vx;
            z[n] = z[n - 1]! + vz;
            angle[n] = angle[n - 1]!;
        }
    }

    // ago 个 tick 以前的朝向和每 tick 的位移，在相邻两个 tick 之间连续。
    private facing(ago: number): number {
        return this.angle[ago + 1]! + (this.angle[ago]! - this.angle[ago + 1]!) * this.alpha;
    }

    private pace(values: Float64Array, ago: number): number {
        const now = values[ago]! - values[ago + 1]!;
        const before = values[ago + 1]! - values[ago + 2]!;
        return before + (now - before) * this.alpha;
    }

    sample(view: View, index: number, speed: number, wheeled: boolean): void {
        const { scene, alpha } = view;
        const units = view.next.units;
        const id = units.id[index]!;
        const kind = scene.unit_kinds[units.kind[index]!]!;
        this.rate = scene.ticksPerSecond;
        this.alpha = alpha;
        this.size = chassisScale(scene, kind);
        this.chassis = wheeled ? WHEELED : TRACKED;
        this.shiftX = this.shiftZ = 0;
        this.recall(view, index);
        const { x, z, angle, chassis, spring } = this;
        const capacity = scene.rules.units[kind]?.cargo;
        const cargo = capacity ? Math.min(1, units.cargo[index]! / capacity) : 0;
        this.soft = (0.88 + hash(id, 920) * 0.24) * (1 + 0.2 * cargo);
        this.frequency = chassis.frequency * (0.92 + 0.17 * hash(id, 742)) * (1 - 0.17 * cargo);
        spring.tune(this.frequency, chassis.damping);
        this.whip.tune(this.frequency * 0.83, 0.115);

        const full = Math.max(speed / (scene.ticksPerSecond * scene.map.cell), 1e-6);
        const heading = this.heading = this.facing(0);
        const vx = this.pace(x, 0);
        const vz = this.pace(z, 0);
        const forward = (vx * Math.cos(heading) + vz * Math.sin(heading)) / full;
        const past = this.facing(4);
        const earlier = (this.pace(x, 4) * Math.cos(past) + this.pace(z, 4) * Math.sin(past)) / full;
        this.gait = Math.min(1, Math.hypot(vx, vz) / full);
        this.acceleration = clamp(1.45 * (Math.abs(forward) - Math.abs(earlier)));
        this.reverse = wheeled ? Math.min(1, Math.max(0, -4 * forward)) : 0;
        const swerve = (heading - this.facing(3)) / 3;
        this.turnRate = clamp(5.2 * swerve * Math.min(1, 1.6 * this.gait));
        const curve = swerve / Math.max(Math.hypot(vx, vz), 0.3 * full);
        this.steering = wheeled ? -Math.min(0.62, Math.max(-0.62, Math.atan(chassis.base * this.size * curve))) * (1 - 2 * this.reverse) : 0;

        let dive = 0;
        let lean = 0;
        let whip = 0;
        for (let n = 0; n < HISTORY; n += 1) {
            const dx = x[n]! - 2 * x[n + 1]! + x[n + 2]!;
            const dz = z[n]! - 2 * z[n + 1]! + z[n + 2]!;
            if (dx === 0 && dz === 0) continue;
            const c = Math.cos(angle[n + 1]!);
            const s = Math.sin(angle[n + 1]!);
            const age = (alpha + n) / this.rate;
            const tail = 1 - ((alpha + n) / HISTORY) ** 4;
            const swing = spring.swing(age) * tail;
            dive += (dx * c + dz * s) * swing;
            lean += (dz * c - dx * s) * swing;
            whip += (dx * c + dz * s) * this.whip.swing(age) * tail;
        }
        const time = view.time / scene.ticksPerSecond;
        const idle = Math.sin(time * (33 + 7 * hash(id, 173)) + hash(id, 51) * 6.28) * (1 - 0.6 * this.gait);
        this.pitch = limit(this.soft * chassis.dive * dive / full, 0.115) + 0.0011 * idle;
        this.roll = -limit(this.soft * chassis.lean * lean / full, 0.12) + 0.0014 * idle;
        this.bounce = 0.0016 * idle - 0.09 * Math.abs(this.pitch) - 0.06 * Math.abs(this.roll);
        this.flex = 0.95 * whip / full + 0.1 * this.gait + 0.012 * idle;
    }

    react(impulses: Impulses, id: number, x: number, z: number): void {
        impulses.sample(id, x, z, this.heading, this.frequency * 1.45);
        this.pitch -= this.soft * impulses.push * 0.082;
        this.roll += this.soft * impulses.side * 0.107;
        this.bounce += this.soft * impulses.heave * 0.049;
        this.flex -= impulses.push * 0.28;
    }

    // Why: 自己开炮时车身被顶得往后一坐、炮口一侧翘起，再晃几下停住；bearing 是炮口相对车头的角度，向右为正。
    recoil(seconds: number, bearing: number, force: number): void {
        if (seconds < 0 || seconds > 2.2) return;
        this.kick.tune(this.frequency * 1.12, this.chassis.damping);
        const swing = force * this.kick.swing(seconds) * (1 - (seconds / 2.2) ** 4);
        this.pitch += swing * Math.cos(bearing);
        this.roll -= swing * Math.sin(bearing) * 0.8;
        this.flex += 2.6 * swing * Math.cos(bearing);
        const slide = force * 1.25 * ease(seconds / 0.06) * Math.exp(-seconds / 0.34);
        this.shiftX -= slide * Math.cos(this.heading + bearing);
        this.shiftZ -= slide * Math.sin(this.heading + bearing);
    }

    // Why: 车身跟着地面走时总要晚一点，过坡顶和坑洼会多晃一下。沿走过的路线取地面高差，和悬架响应卷积。
    private terrain(heights: Heights, c: number, s: number, length: number, width: number): void {
        const { x, z, alpha, chassis, spring, rate } = this;
        const relief = chassis.rough * this.size * ((onDeck(heights.bridges, x[0]!, z[0]!) ?? -1) >= 0 ? 0.15 : 1);
        const still = x[0] === x[BUMPS + 1] && z[0] === z[BUMPS + 1];
        let slope = 0;
        let lean = 0;
        let level = 0;
        let pitch = 0;
        let roll = 0;
        let heave = 0;
        for (let i = 0; i <= BUMPS; i += 1) {
            const px = x[i + 1]! + (x[i]! - x[i + 1]!) * alpha;
            const pz = z[i + 1]! + (z[i]! - z[i + 1]!) * alpha;
            const fx = px + c * length;
            const fz = pz - s * length;
            const bx = px - c * length;
            const bz = pz + s * length;
            const rx = px + s * width;
            const rz = pz + c * width;
            const bump = (rough(fx, fz) + rough(bx, bz)) * 0.5 * relief;
            const steep = (rough(fx, fz) - rough(bx, bz)) * 0.5 * relief / length;
            const cant = (bump - rough(rx, rz) * relief) / width;
            const front = groundAt(heights, fx, fz);
            const back = groundAt(heights, bx, bz);
            const ground = (front + back) * 0.5;
            const nextLevel = ground + bump;
            const nextSlope = (front - back) * 0.5 / length + steep;
            const nextLean = (ground - groundAt(heights, rx, rz)) / width + cant;
            if (i === 0) {
                pitch = steep;
                roll = cant;
                heave = bump;
            } else {
                const weight = spring.lag((i - 0.5) / rate);
                pitch -= (slope - nextSlope) * weight;
                roll -= (lean - nextLean) * weight;
                heave -= (level - nextLevel) * weight;
            }
            slope = nextSlope;
            lean = nextLean;
            level = nextLevel;
            if (still) break;
        }
        this.pitch += limit(pitch, 0.13);
        this.roll += limit(roll, 0.13);
        this.bounce += limit(heave, 0.07);
        this.flex -= limit(pitch, 0.2) * 1.4;
    }

    place(heights: Heights, kind: string, x: number, y: number, z: number, yaw: number): void {
        const scale = this.size;
        const length = scale * (kind === "raider" ? 0.5 : kind === "heavy" ? 0.76 : 0.64);
        const width = scale * (kind === "raider" ? 0.4 : kind === "truck" ? 0.42 : 0.55);
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        this.heights = heights;
        this.terrain(heights, c, s, length, width);
        const fl = contact(heights, x + length * c - width * s, y, z - length * s - width * c);
        const fr = contact(heights, x + length * c + width * s, y, z - length * s + width * c);
        const bl = contact(heights, x - length * c - width * s, y, z + length * s - width * c);
        const br = contact(heights, x - length * c + width * s, y, z + length * s + width * c);
        const pitch = Math.atan((fl + fr - bl - br) / (4 * length));
        const roll = Math.atan((fl + bl - fr - br) / (4 * width));
        const lift = (fl + fr + bl + br) * 0.25;
        this.base.place(x, y, z, yaw, roll, pitch, 0, lift);
        this.base.shift(this.shiftX, this.shiftZ);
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
