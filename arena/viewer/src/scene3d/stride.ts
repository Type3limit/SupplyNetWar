import { Matrix4, Quaternion, Vector3 } from "three";
import type { Fall } from "./ragdoll.js";
import { ease } from "./motion.js";
import { hash, groundAt, type Heights } from "./heights.js";

export const shoulderWidth = (id: number): number => 0.921 + (id % 7) * 0.008;
export const stature = (id: number): number => 0.998 + (id % 13) * 0.006;
export const swayOf = (id: number, seconds: number): number => Math.sin(id * 3.813 + seconds * 1.64) * 0.65 + Math.sin(id * 1.241 + seconds * 0.57) * 0.35;
export const PALM = [0.295, 0.742, 0.03] as const;
export const HIP = 0.525;
export const ANKLE = 0.08;
export const LEG = (HIP - ANKLE) * 0.5;
export const NECK = [0.046, 0.882, 0] as const;
export const SHOULDER = [0.018, 0.793, 0] as const;
const REACH = 2 * LEG;

const STRIDE_HZ = 2.39;
const TAU = 2 * Math.PI;

export const ARMS = {
    left: { elbow: [0.132, 0.658, -0.169], wrist: [0.282, 0.73, 0.027] },
    right: { elbow: [0.075, 0.628, 0.169], wrist: [0.204, 0.73, 0.082] },
} as const;

export function cadence(speed: number, width: number): number {
    return Math.min(STRIDE_HZ * 1.085, Math.max(STRIDE_HZ * 0.8, speed / (width * 2.56)));
}

export function stepRate(id: number, rate: number): number {
    return rate * (0.95 + 0.103 * hash(id, 144));
}

function beat(id: number, step: number): number {
    const bias = (hash(id, 717) - 0.5) * (step % 2 ? -0.054 : 0.054);
    return step + bias + 0.074 * (hash(id, step + 1193) - 0.5);
}

function offset(id: number): number {
    return (id % 65521) * (2.39996 / Math.PI);
}

export function stepTime(id: number, step: number, rate: number): number {
    return (beat(id, step) - offset(id)) / (2 * rate);
}

// 插值在每次承重时保持相同角速度，落脚时刻可直接由步数反查。
export function phaseAt(id: number, seconds: number, rate: number): number {
    const time = seconds * rate * 2 + offset(id);
    const near = Math.round(time);
    const step = time < beat(id, near) ? near - 1 : near;
    const start = beat(id, step);
    const span = beat(id, step + 1) - start;
    const t = (time - start) / span;
    return Math.PI * (step + t + (span - 1) * t * (1 - t) * (1 - 2 * t));
}

export class Gesture {
    look = 0;
    nod = 0;
    follow = 0;
    balance = 0;
    lean = 0;
    load = 0;
    breath = 0;
    lower = 0;
    draw = 0;
    brace = 0;
    crouch = 0;
    prone = 0;
    lead = 1;
    wave = 0;
    listen = 0;
    check = 0;
    touch = 0;
    readonly target = new Vector3();
    guard = 0;
    counter = 0;
    urge = 0;
    sweep = 0;
    catchStep = 0;
    catchSide = 0;
    catchLift = 0;
    catchForward = 0;
    reachSide = 0;
    signal = 0;
    clearance = 0;
    winded = 0;
    recover = 0;
    adjust = 0;
    pull = 0;
    palmDown = 0;
    swing = 0;
    sprint = 0;
    wade = 0;
    sweepWater = 0;
    brush = 0;
    part = 0;
    exhale = 0;
    readonly obstacles: Fall[] = [];
    heights: Heights | null = null;
    ground = 0;
    centerX = 0;
    centerZ = 0;
    dx = 0;
    dz = 0;
    rise = 1;

    floor(distance: number, side: number): number {
        if (!this.heights) return 0;
        const x = this.centerX + distance * this.dx - side * 0.071 * this.dz;
        const z = this.centerZ + distance * this.dz + side * 0.071 * this.dx;
        const y = groundAt(this.heights, x, z);
        return (this.support(x, z, y) - this.ground) / this.rise;
    }

    support(x: number, z: number, base: number): number {
        let y = base;
        for (const body of this.obstacles) y = Math.max(y, body.supportAt(x, z, base));
        return y;
    }
    slope = 0;
    reach = 0;
    step = 1;
    forward = 1;
    lateral = 0;
    stance = 0;
    plantX = 0;
    plantZ = 0;
    plantTurn = 0;
    release = 0;
    anklePitch = 0;
    leftPivot = 0;
    rightPivot = 0;
    leftLift = 0;
    rightLift = 0;

    update(id: number, time: number, gait: number, activity: number, startle: number): void {
        this.crouch = this.prone = this.wave = this.listen = this.check = this.reach = 0;
        this.urge = this.sweep = 0;
        this.counter = this.catchStep = this.catchSide = this.catchLift = this.catchForward = 0;
        this.guard = this.reachSide = this.signal = this.clearance = this.winded = 0;
        this.swing = this.sprint = this.wade = this.sweepWater = this.touch = 0;
        this.recover = this.adjust = this.pull = this.palmDown = this.brush = this.part = 0;
        this.heights = null;
        this.obstacles.length = 0;
        this.slope = 0;
        this.step = 1;
        this.forward = 1;
        this.lateral = this.stance = this.plantX = this.plantZ = this.plantTurn = this.release = this.anklePitch = 0;
        this.leftPivot = this.rightPivot = this.leftLift = this.rightLift = 0;
        this.lead = hash(id, 38) > 0.5 ? 1 : -1;
        const seed = hash(id, 752);
        const cycle = time * (0.232 + hash(id, 791) * 0.153) + 19 * seed;
        const i = Math.floor(cycle);
        const u = cycle - i;
        const side = hash(id, i + 711) < 0.5 ? -1 : 1;
        const hold = 0.26 + 0.43 * hash(id, i + 515);
        const turn = ease(u * 7.5) * (1 - ease((u - hold) * 5.9));
        const rest = (1 - gait * 0.75) * (1 - activity);
        const weight = Math.sin(1.47 * cycle + 3.1 * seed);
        const breathing = time * (1.86 + 0.87 * hash(id, 591)) + TAU * seed;
        const breath = Math.sin(breathing);
        this.exhale = (breathing / TAU + 0.76) % 1;
        const settle = ease(1 - Math.abs(2.0 * u - 1.0)) * hash(id, i + 918);
        const tension = 0.61 * activity + 0.39 * startle;
        this.breath = (0.77 * breath + 0.23 * Math.sin(cycle * 5.1)) * (1 - 0.52 * gait);
        this.look = side * turn * (0.41 + 0.69 * hash(id, 181 + i)) * rest;
        const catchUp = ease((u - 0.054) * 5.3) * (1 - ease((u - hold - 0.038) * 4.6));
        this.follow = side * rest * catchUp * (0.111 + 0.077 * seed) - (1 - activity) * 0.027 * weight;
        this.balance = rest * (0.054 * weight - 0.019 * breath) + startle * (seed - 0.5) * 0.192;
        this.nod = rest * (0.19 * turn * (hash(id, 289 + i) - 0.67) - 0.062 * settle) - 0.13 * startle;
        this.lean = 0.045 * weight * rest - 0.053 * gait - 0.082 * tension;
        this.load = 0.042 * weight * rest + 0.031 * gait + 0.019 * tension;
        this.lower = -rest * (0.155 + 0.38 * settle + 0.17 * seed) - 0.32 * gait * (1 - 0.86 * activity);
        this.draw = 0.032 * settle * rest + 0.017 * gait + 0.029 * startle;
        this.brace = 0.096 * startle + 0.039 * tension + 0.014 * rest * settle;
    }
}

export class Joint {
    z = 0;
    roll = 0;
    x = 0;
    y = 0;
    pitch = 0;
    yaw = 0;
}

class Leg {
    readonly thigh = new Joint();
    readonly shin = new Joint();
    readonly foot = new Joint();

    plant(side: number, phase: number, swing: number, gait: number, shift: number, motion: Gesture | null): number {
        const { foot } = this;
        const cycle = side * phase;
        const w = side * swing;
        const rolling = Math.max(0, -w);
        const walk = 0.5 * (1 - gait);
        const up = Math.min(1, Math.max(0, (0.89 - cycle) * 0.83));
        const fold = up * up * (3 - 2 * up) * gait;
        const lift = fold + rolling * rolling * walk * gait;
        const stride = w * (0.432 - 0.16 * w * w);
        foot.yaw = 0;
        foot.x = 0.085 * side * (motion?.lead ?? 1) * (1 - gait) - stride * gait - 0.057 * fold;
        foot.z = 0;
        foot.y = ANKLE + lift * (0.258 + 0.119 * w);
        foot.pitch = -lift * (1.02 + 0.62 * w);
        if (motion) {
            const { lead, step } = motion;
            const rest = ease((0.95 - gait) / 0.45);
            const crouch = motion.crouch * rest;
            const prone = motion.prone * rest;
            const back = side !== lead;
            const heel = back ? crouch : 0;
            const kneelX = shift * motion.touch + (back ? -0.255 : 0.18);
            const travel = -stride * gait * step;
            foot.x = (foot.x + stride * gait) * step + travel * motion.forward * (0.53 + 0.47 * ease(motion.forward));
            const lateral = Math.max(-0.044, Math.min(0.135, side * travel * motion.lateral));
            const weight = motion.stance * (1 - crouch) * (1 - prone);
            const plant = Math.max(0, side * weight);
            // 双脚靠拢时把横向修正分给未承重的一侧。
            const gap = weight * motion.plantZ + (2 - Math.abs(weight)) * lateral;
            foot.z = side * lateral * (1 - plant) + plant * motion.plantZ - (side - weight) * Math.min(0, gap) * 0.5;
            const offset = motion.plantX - foot.x;
            foot.x += plant * offset / Math.sqrt(1 + 48 * offset * offset * (1 - plant));
            foot.y += motion.clearance * fold * (0.072 - 0.039 * w);
            foot.x += (kneelX - foot.x) * crouch;
            foot.x += (shift - 0.397 + side * 0.031 - foot.x) * prone;
            foot.pitch += (-1.23 * heel - 0.42 * prone) + motion.slope * (1 - lift);
            foot.y += 0.065 * heel + 0.043 * prone;
            const catchFoot = Math.max(0, side * motion.catchSide);
            foot.x += 0.143 * motion.catchForward * catchFoot;
            foot.z += side * 0.123 * motion.catchStep * catchFoot;
            const turn = side < 0 ? motion.leftPivot : motion.rightPivot;
            const raise = Math.max(side < 0 ? motion.leftLift : motion.rightLift, motion.catchLift * catchFoot);
            if (turn !== 0 || raise > 0) {
                const z = 0.071 * side + foot.z;
                const x = foot.x;
                const c = Math.cos(turn);
                const s = Math.sin(turn);
                foot.x = x * c - z * s;
                foot.z = z * c + x * s - 0.071 * side;
                foot.pitch -= 0.24 * raise * (1 - heel);
            }
            foot.yaw = -turn - plant * motion.plantTurn;
            const release = plant * motion.release;
            foot.pitch += plant * motion.anklePitch;
            if (motion.heights) {
                let bottom = this.sole(motion, side);
                const span = REACH * REACH - (foot.x - shift) ** 2 - foot.z * foot.z;
                const short = 0.373 * gait - bottom - Math.sqrt(Math.max(0, span));
                const retract = ease(short / 0.41);
                if (retract > 0) {
                    const scale = 1 - 0.72 * retract;
                    foot.x *= scale;
                    foot.z *= scale;
                    bottom = this.sole(motion, side);
                }
                if (bottom > 0.41) bottom = this.foothold(motion, side, bottom, shift);
                const free = Math.max(0, foot.y + (bottom - ANKLE) * (1 - lift) * (1 - heel - prone) - bottom);
                foot.y = bottom + free * ease((gait + prone) * 5) + raise * (0.074 - 0.032 * heel) + 0.045 * release * release;
                if (short > 0) {
                    const drop = Math.sqrt(Math.max(0, REACH * REACH - (foot.x - shift) ** 2 - foot.z * foot.z));
                    foot.y = Math.max(foot.y, 0.358 * gait - drop);
                }
            }
        }
        return foot.y + Math.sqrt(Math.max(0, REACH * REACH - (foot.x - shift) ** 2 - foot.z * foot.z));
    }

    private foothold(motion: Gesture, side: number, height: number, shift: number): number {
        const { foot } = this;
        const x = foot.x;
        const z = foot.z;
        const track = side + z / 0.071;
        const dx = motion.floor(x + 0.1065, track) - motion.floor(x - 0.1065, track);
        const dz = motion.floor(x, track + 1.5) - motion.floor(x, track - 1.5);
        const step = Math.min(0.31, (height - 0.41) * 0.64) / Math.max(0.13, Math.hypot(dx, dz));
        foot.z = side * Math.min(0.22, Math.max(-0.057, side * (z - dz * step)));
        const reach = Math.sqrt(0.39 ** 2 - foot.z ** 2);
        foot.x = shift + Math.max(-reach, Math.min(reach, x - dx * step - shift));
        const floor = this.sole(motion, side);
        if (floor <= height) return floor;
        foot.x = x;
        foot.z = z;
        return height;
    }

    private sole(motion: Gesture, side: number): number {
        const { foot } = this;
        const c = Math.cos(foot.pitch);
        const s = Math.sin(foot.pitch);
        const forward = Math.cos(foot.yaw);
        const tz = -Math.sin(foot.yaw) / 0.071;
        const heel = ANKLE * s - 0.054 * c;
        const toe = ANKLE * s + 0.123 * c;
        const mid = 0.035 * c + ANKLE * s;
        const track = side + foot.z / 0.071;
        const behind = motion.floor(foot.x + heel * forward, track + tz * heel) + 0.054 * s;
        const ahead = motion.floor(foot.x + toe * forward, track + tz * toe) - 0.123 * s;
        const sole = motion.floor(foot.x + mid * forward, track + tz * mid) - 0.035 * s;
        return Math.max(behind, ahead, sole) + ANKLE * c;
    }

    solve(hip: number, shift: number): void {
        const { thigh, shin, foot } = this;
        const drop = hip - foot.y;
        const reach = Math.sqrt(REACH * REACH - foot.z * foot.z);
        const tilt = foot.z ? -Math.asin(foot.z / REACH) : 0;
        const limit = Math.sqrt(Math.max(0, reach * reach - drop * drop));
        const dx = Math.min(limit, Math.max(-limit, foot.x - shift));
        foot.x = shift + dx;
        const angle = Math.atan2(dx, drop);
        const bend = Math.acos(Math.min(1, Math.hypot(dx, drop) / reach));
        thigh.x = shift;
        thigh.y = hip;
        thigh.pitch = angle + bend;
        thigh.roll = shin.roll = tilt;
        shin.x = shift + 0.5 * reach * Math.sin(thigh.pitch);
        shin.y = hip - 0.5 * reach * Math.cos(thigh.pitch);
        shin.z = foot.z * 0.5;
        shin.pitch = angle - bend;
    }
}

class Segment {
    readonly matrix = new Matrix4();
    private readonly axis: Vector3;
    private readonly rotation = new Quaternion();
    private readonly temp = new Vector3();
    readonly length: number;

    constructor(private readonly origin: Vector3, end: Vector3) {
        this.axis = new Vector3().subVectors(end, origin);
        this.length = this.axis.length();
        this.axis.normalize();
    }

    aim(from: Vector3, to: Vector3): void {
        const axis = this.temp.subVectors(to, from).normalize();
        this.rotation.setFromUnitVectors(this.axis, axis);
        this.matrix.makeRotationFromQuaternion(this.rotation);
        const move = this.temp.copy(this.origin).applyQuaternion(this.rotation);
        this.matrix.setPosition(move.subVectors(from, move));
    }
}

class Arm {
    readonly shoulder: Segment;
    readonly elbow: Segment;
    private readonly reach = new Vector3();
    private readonly clavicle = new Vector3();
    private readonly reachPoint = new Vector3();
    private readonly joint = new Vector3();
    private readonly hand = new Vector3();
    private readonly axis = new Vector3();
    private readonly pole = new Vector3();
    private readonly side: number;

    constructor(side: keyof typeof ARMS) {
        const { elbow, wrist } = ARMS[side];
        this.side = side === "left" ? -1 : 1;
        const start = new Vector3(SHOULDER[0], SHOULDER[1], 0.131 * this.side);
        const bend = new Vector3(...elbow);
        const grip = new Vector3(...wrist);
        this.shoulder = new Segment(start, bend);
        this.elbow = new Segment(bend, grip);
        this.reach.subVectors(grip, start);
    }

    solve(x: number, y: number, hands: Joint, c: number, s: number, motion: Gesture | null): void {
        const { reach, hand, pole, side } = this;
        const from = this.clavicle.set(x, y, 0.131 * side);
        hand.set(hands.x + c * reach.x - s * reach.y, hands.y + s * reach.x + c * reach.y, from.z + reach.z);
        pole.set(0.075, -1, side * 0.66);
        if (motion) this.release(motion, x, y);
        this.bend();
    }

    plant(world: Matrix4, target: Vector3, weight: number): void {
        const goal = this.joint.copy(target).applyMatrix4(world.invert());
        this.hand.lerp(goal, weight);
        this.pole.lerp(this.joint.set(-0.72, 0.21, -0.81), weight);
        const saved = this.reachPoint.copy(this.hand);
        this.bend();
        const palm = this.joint.set(...PALM).applyMatrix4(this.elbow.matrix);
        this.hand.addScaledVector(saved.sub(palm), weight);
        this.bend();
    }

    private bend(): void {
        const { hand, joint, axis, pole, clavicle: from } = this;
        const upper = this.shoulder.length;
        const lower = this.elbow.length;
        axis.subVectors(hand, from);
        const span = Math.min(upper + lower, Math.max(Math.abs(upper - lower) + 0.0001, axis.length()));
        axis.normalize();
        const along = (span * span + upper * upper - lower * lower) / (2 * span);
        const across = Math.sqrt(Math.max(0, upper * upper - along * along));
        pole.addScaledVector(axis, -pole.dot(axis)).normalize();
        joint.copy(from).addScaledVector(axis, along).addScaledVector(pole, across);
        hand.copy(from).addScaledVector(axis, span);
        this.shoulder.aim(from, joint);
        this.elbow.aim(joint, hand);
    }

    private release(g: Gesture, x: number, y: number): void {
        const { hand, pole } = this;
        const loose = Math.max(g.sprint, g.wade, g.counter, g.brush);
        if (g.wave + g.listen + g.guard + g.check + g.winded + g.adjust + g.urge + loose <= 0) return;
        const swing = g.swing;
        hand.lerp(this.joint.set(x + 0.052 - 0.226 * swing, y - 0.273 - 0.052 * swing + 0.074 * swing * swing, -0.196 - 0.032 * swing), g.sprint);
        if (g.wade > 0) {
            const sweep = g.sweepWater;
            hand.lerp(this.joint.set(x + 0.064 - 0.21 * sweep, y - 0.081 - 0.117 * sweep, -0.483 + 0.089 * sweep * sweep), g.wade);
        }
        if (g.brush > 0) {
            const forward = 0.354 - 0.347 * g.part;
            const reach = 0.213 + 0.208 * Math.sin(g.part * 2.05);
            hand.lerp(this.joint.set(x + forward, y - 0.146 - 0.083 * g.part, -reach), g.brush);
        }
        hand.lerp(this.joint.set(x + 0.106 + 0.18 * g.signal, y + 0.248 - 0.189 * g.signal, -0.254 - 0.101 * g.signal), g.wave);
        hand.lerp(this.joint.set(x + 0.018, y + 0.108, -0.125), g.listen);
        hand.lerp(this.joint.set(x + 0.123 - 0.047 * g.pull, y + 0.013 - 0.122 * g.pull, -0.102), g.adjust);
        hand.lerp(this.joint.set(x + 0.174, y - 0.312, -0.13), g.winded);
        hand.lerp(this.joint.set(x + 0.285, y - 0.257, -0.113 + g.reachSide * 0.143), g.check);
        hand.lerp(this.joint.set(x + 0.11, y + 0.178, -0.074), g.guard);
        hand.lerp(this.joint.set(x + 0.176 + 0.085 * g.catchForward, y + 0.04 - 0.165 * g.catchLift, -0.437), g.counter);
        hand.lerp(this.joint.set(x - 0.077 + 0.289 * g.sweep, y + 0.201 - 0.364 * g.sweep, -0.401), g.urge);
        const lift = Math.min(1, g.listen + g.guard + g.wave + g.urge * (1 - g.sweep));
        pole.set(0.075 + 0.96 * lift - loose * (1 - lift), -1 + 0.55 * lift + 0.41 * loose, -0.66 - 0.36 * lift - 0.24 * loose);
    }
}

export class Stride {
    readonly head = new Joint();
    readonly torso = new Joint();
    bank = 0;
    twist = 0;
    readonly hands = new Joint();
    readonly left = new Leg();
    readonly right = new Leg();
    readonly leftArm = new Arm("left");
    readonly rightArm = new Arm("right");

    update(stride: number, gait: number, sway: number, gesture: Gesture | null): void {
        const cycle = Math.cos(stride);
        const swing = Math.sin(stride);
        const dip = cycle * cycle;
        this.bank = (gesture?.balance ?? 0) + gait * (0.052 * cycle + 0.022 * swing);
        this.twist = (gesture?.follow ?? 0) - gait * (0.137 * swing - 0.035 * cycle);
        const shift = gesture?.load ?? 0;
        const breath = gesture?.breath ?? 0;
        const left = this.left.plant(-1, cycle, swing, gait, shift, gesture);
        const right = this.right.plant(1, cycle, swing, gait, shift, gesture);
        const base = HIP - 0.025 + (0.014 - dip * 0.052) * gait;
        const crouch = gesture?.crouch ?? 0;
        const prone = gesture?.prone ?? 0;
        const support = gesture?.heights ? Math.max(0, gesture.floor(shift, 0)) : 0;
        let height = base + 0.0085 * breath - (gesture?.brace ?? 0);
        height += (0.272 - height) * crouch;
        height += (0.151 - height) * prone;
        const ceiling = Math.min(left, right);
        const low = Math.min(0.44, height + support) + 0.38 * support;
        const step = gesture?.obstacles.length ? Math.min(0.13, Math.max(0, low - ceiling)) * gait : 0;
        if (step > 0) {
            this.left.foot.y += Math.max(0, ceiling + step - left);
            this.right.foot.y += Math.max(0, ceiling + step - right);
        }
        const minimum = Math.max(2 * this.left.foot.y - left, 2 * this.right.foot.y - right);
        let hip = Math.min(Math.max(height + support, minimum), ceiling + step);
        this.left.solve(hip, shift);
        this.right.solve(hip, shift);
        if (gesture?.heights && hip < 0.517) {
            const a = this.left.shin;
            const b = this.right.shin;
            const gap = Math.max(gesture.floor(a.x, -1 + a.z / 0.071) - a.y, gesture.floor(b.x, 1 + b.z / 0.071) - b.y) + 0.064;
            if (gap > 0.001) {
                hip = Math.min(ceiling + step, hip + ease((0.517 - hip) / 0.218) * Math.min(0.118, gap * 1.59));
                this.left.solve(hip, shift);
                this.right.solve(hip, shift);
            }
        }
        const torso = this.torso;
        torso.x = shift;
        torso.y = hip;
        torso.pitch = -0.034 + 0.019 * sway - gait * (0.089 + 0.048 * dip) + (gesture?.lean ?? 0) - 0.017 * breath;
        torso.pitch -= 0.17 * crouch;
        torso.pitch += (-1.407 - torso.pitch) * prone;
        const c = Math.cos(torso.pitch);
        const s = Math.sin(torso.pitch);
        const head = this.head;
        head.x = shift + NECK[0] * c - (NECK[1] - HIP) * s;
        head.y = hip + NECK[0] * s + (NECK[1] - HIP) * c;
        head.yaw = 0.16 * sway * (1 - 0.78 * gait) + (gesture?.look ?? 0);
        head.pitch = torso.pitch * 0.31 + sway * 0.037 + (gesture?.nod ?? 0) + gait * 0.033 * swing;
        head.pitch += (0.078 - head.pitch) * prone;
        const sx = shift + SHOULDER[0] * c - (SHOULDER[1] - HIP) * s;
        const sy = hip + SHOULDER[0] * s + (SHOULDER[1] - HIP) * c;
        const hands = this.hands;
        hands.pitch = 0.16 * torso.pitch + (gesture?.lower ?? 0) + 0.029 * breath + gait * swing * 0.127;
        hands.pitch += (0.061 - hands.pitch) * prone;
        if (gesture && gesture.touch > 0) {
            const lift = (gesture.target.y - gesture.ground) / gesture.rise;
            const limit = Math.min(0.38, Math.atan2(lift + 0.24 - sy, 0.48));
            hands.pitch += Math.max(0, limit - hands.pitch) * gesture.touch;
        }
        const clearance = ease((-hands.pitch + torso.pitch - 0.15) * 2.6);
        const pull = (gesture?.draw ?? 0) * (1 - clearance) - 0.042 * clearance + 0.014 * gait * cycle;
        const hc = Math.cos(hands.pitch);
        const hs = Math.sin(hands.pitch);
        hands.x = sx - pull * hc - (gesture?.reach ?? 0);
        hands.y = sy - pull * hs + 0.012 * breath + 0.015 * gait * swing;
        this.leftArm.solve(sx, sy, hands, hc, hs, gesture);
        this.rightArm.solve(sx, sy, hands, hc, hs, null);
    }
}
