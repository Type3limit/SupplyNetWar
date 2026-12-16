import { Matrix4, Quaternion, Vector3 } from "three";
import type { Fall } from "./ragdoll.js";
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

export function phaseAt(id: number, seconds: number, rate: number): number {
    return seconds * rate * TAU + (id % 65521) * 2.39996;
}

function ease(t: number): number {
    const u = Math.min(1, Math.max(t, 0));
    return u * u * (3 - 2 * u);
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
    exhale = 0;
    obstacle: Fall | null = null;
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
        return ((this.obstacle?.supportAt(x, z, y) ?? y) - this.ground) / this.rise;
    }
    slope = 0;
    reach = 0;
    step = 1;
    forward = 1;
    lateral = 0;
    stance = 0;
    plantX = 0;
    plantZ = 0;
    leftPivot = 0;
    rightPivot = 0;
    leftLift = 0;
    rightLift = 0;

    update(id: number, time: number, gait: number, activity: number, startle: number): void {
        this.crouch = this.prone = this.wave = this.listen = this.check = this.reach = 0;
        this.guard = this.reachSide = this.signal = this.clearance = this.winded = 0;
        this.swing = this.sprint = this.wade = this.touch = 0;
        this.recover = this.adjust = this.pull = this.palmDown = 0;
        this.heights = null;
        this.obstacle = null;
        this.slope = 0;
        this.step = 1;
        this.forward = 1;
        this.lateral = this.stance = this.plantX = this.plantZ = 0;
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
            const { crouch, prone, lead, step } = motion;
            const back = side !== lead;
            const heel = back ? crouch : 0;
            const kneelX = shift * motion.touch + (back ? -0.255 : 0.18);
            const travel = -stride * gait * step;
            foot.x = (foot.x + stride * gait) * step + travel * motion.forward * (0.53 + 0.47 * ease(motion.forward));
            const lateral = side * travel * motion.lateral;
            foot.z = side * Math.max(-0.044, Math.min(0.135, lateral));
            const plant = Math.max(0, side * motion.stance) * (1 - crouch) * (1 - prone);
            const offset = motion.plantX - foot.x;
            foot.x += plant * offset / Math.sqrt(1 + 121 * offset * offset * (1 - plant));
            foot.z += (motion.plantZ - foot.z) * plant;
            foot.y += motion.clearance * fold * (0.072 - 0.039 * w);
            foot.x += (kneelX - foot.x) * crouch;
            foot.x += (shift - 0.397 + side * 0.031 - foot.x) * prone;
            foot.pitch += (-1.23 * heel - 0.42 * prone) + motion.slope * (1 - lift);
            foot.y += 0.065 * heel + 0.043 * prone;
            const turn = side < 0 ? motion.leftPivot : motion.rightPivot;
            const raise = side < 0 ? motion.leftLift : motion.rightLift;
            const forward = Math.cos(turn);
            const right = Math.sin(turn);
            if (turn !== 0 || raise > 0) {
                const z = 0.071 * side + foot.z;
                const x = foot.x;
                foot.x = x * forward - z * right;
                foot.z = z * forward + x * right - 0.071 * side;
                foot.pitch -= 0.24 * raise * (1 - heel);
                foot.yaw = -turn;
            }
            if (motion.heights) {
                const c = Math.cos(foot.pitch);
                const s = Math.sin(foot.pitch);
                const tz = right / 0.071;
                const backEdge = ANKLE * s - 0.054 * c;
                const toe = ANKLE * s + 0.123 * c;
                const track = side + foot.z / 0.071;
                const behind = motion.floor(foot.x + backEdge * forward, track + tz * backEdge) + 0.054 * s;
                const ahead = motion.floor(foot.x + toe * forward, track + tz * toe) - 0.123 * s;
                const bottom = Math.max(behind, ahead) + ANKLE * c;
                const free = Math.max(0, foot.y + (bottom - ANKLE) * (1 - lift) * (1 - heel - prone) - bottom);
                foot.y = bottom + free * ease((gait + prone) * 5) + raise * (0.074 - 0.032 * heel);
            }
        }
        return foot.y + Math.sqrt(Math.max(0, REACH * REACH - (foot.x - shift) ** 2 - foot.z * foot.z));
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

    touch(world: Matrix4, g: Gesture): void {
        const goal = this.joint.copy(g.target).applyMatrix4(world.invert());
        this.hand.lerp(goal, g.touch);
        this.pole.lerp(this.joint.set(-0.35, 0.06, -1), g.touch);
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
        const loose = Math.max(g.sprint, g.wade);
        if (g.wave + g.listen + g.guard + g.check + g.winded + g.adjust + loose <= 0) return;
        const swing = g.swing;
        hand.lerp(this.joint.set(x + 0.052 - 0.226 * swing, y - 0.273 - 0.052 * swing + 0.074 * swing * swing, -0.196 - 0.032 * swing), g.sprint);
        hand.lerp(this.joint.set(x + 0.15 - 0.079 * swing, y - 0.098 - 0.041 * swing, -0.468), g.wade);
        hand.lerp(this.joint.set(x + 0.106 + 0.18 * g.signal, y + 0.248 - 0.189 * g.signal, -0.254 - 0.101 * g.signal), g.wave);
        hand.lerp(this.joint.set(x + 0.018, y + 0.108, -0.125), g.listen);
        hand.lerp(this.joint.set(x + 0.123 - 0.047 * g.pull, y + 0.013 - 0.122 * g.pull, -0.102), g.adjust);
        hand.lerp(this.joint.set(x + 0.174, y - 0.312, -0.13), g.winded);
        hand.lerp(this.joint.set(x + 0.285, y - 0.257, -0.113 + g.reachSide * 0.143), g.check);
        hand.lerp(this.joint.set(x + 0.11, y + 0.178, -0.074), g.guard);
        const lift = Math.min(1, g.listen + g.guard + g.wave);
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
        let hip = Math.min(height + support, left, right);
        this.left.solve(hip, shift);
        this.right.solve(hip, shift);
        if (gesture?.heights && hip < 0.43) {
            const a = this.left.shin;
            const b = this.right.shin;
            const gap = Math.max(gesture.floor(a.x, -1 + a.z / 0.071) - a.y, gesture.floor(b.x, 1 + b.z / 0.071) - b.y) + 0.064;
            if (gap > 0.001) {
                hip = Math.min(left, right, hip + Math.min(0.118, gap * 1.59));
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
