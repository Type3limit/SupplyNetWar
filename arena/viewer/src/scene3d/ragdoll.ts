import { Matrix4, Quaternion, Vector3 } from "three";
import { Figure, type Pose } from "./actors.js";
import { groundAt, hash, LEVEL, type Heights } from "./heights.js";
import type { Model, Piece } from "./parts.js";
import { ANKLE, ARMS, HIP, LEG, NECK, SHOULDER } from "./stride.js";

const HZ = 56;
const STEPS = 119;
const GRAVITY = 8.6;
const RADIUS = [0.126, 0.107, 0.077, 0.077, 0.077, 0.077, 0.095, 0.078,
    0.071, 0.071, 0.081, 0.081, 0.047, 0.047, 0.052, 0.052, 0.043, 0.043, 0.029];
const MOBILITY = [0.32, 0.38, 0.54, 0.54, 0.47, 0.47, 0.8, 0.49, 0.87, 0.87, 1.2, 1.2, 1.4, 1.4, 1, 1, 1.16, 1.16, 1.5];
const STRIDE = RADIUS.length * 3;
const TORSO = [0, 1, 2, 3, 4, 5, 7];

interface Link {
    a: number;
    b: number;
    min: number;
    max: number;
    left: number;
    right: number;
}

const rules: Link[] = [];
function constrain(a: number, b: number, min: number, max: number, stiffness: number): void {
    const m = MOBILITY[a]!;
    const n = MOBILITY[b]!;
    rules.push({ a, b, min, max, left: stiffness * m / (m + n), right: stiffness * n / (m + n) });
}

for (const i of TORSO) {
    for (const j of TORSO) {
        if (j > i) constrain(i, j, 0, 0, 0.97);
    }
}
constrain(1, 6, 0, 0, 1);
constrain(0, 6, 0.389, 0.467, 0.72);
constrain(7, 6, 0.237, 0.357, 0.6);
for (const i of [0, 1]) {
    constrain(4 + i, 8 + i, 0, 0, 1);
    constrain(8 + i, 10 + i, 0, 0, 1);
    constrain(10 + i, 12 + i, 0, 0, 1);
    constrain(8 + i, 12 + i, 0.231, 0.337, 0.69);
    constrain(4 + i, 10 + i, 0.22, 0.461, 0.84);
    constrain(1, 8 + i, 0.348, 0.594, 0.74);
    constrain(2 + i, 14 + i, 0, 0, 1);
    constrain(14 + i, 16 + i, 0, 0, 1);
    constrain(2 + i, 16 + i, 0.115, 0.396, 0.66);
    constrain(0, 14 + i, 0.178, 0.492, 0.59);
    constrain(1, 16 + i, 0.153, 0.483, 0.61);
}
constrain(8, 9, 0.13, 0.476, 0.92);
constrain(10, 11, 0.113, 0.719, 0.92);
constrain(14, 15, 0.248, 0.538, 0.6);
constrain(17, 18, 0, 0, 0.96);
constrain(16, 18, 0.125, 0.611, 0.36);
constrain(1, 18, 0.19, 0.79, 0.57);

function bone(piece: Piece): number {
    const i = piece.pivot[2] > 0 ? 1 : 0;
    switch (piece.motion) {
        case "torso": return 0;
        case "head": return 1;
        case "thigh": return 2 + i;
        case "shin": return 4 + i;
        case "foot": return 6 + i;
        case "shoulder": return 8 + i;
        case "elbow": return 10 + i;
        case "fingers": return 10;
        case "hands": return 12;
        default: throw new Error("无效的骨骼 " + piece.motion);
    }
}

const FROM = [0, 1, 4, 5, 8, 9, 10, 11, 2, 3, 14, 15, 17];
const TO = [1, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];

function basis(points: Vector3[]): Matrix4 {
    const up = new Vector3().subVectors(points[1]!, points[0]!).normalize();
    const side = new Vector3().subVectors(points[3]!, points[2]!).normalize();
    const ahead = new Vector3().crossVectors(up, side).normalize();
    return new Matrix4().makeBasis(ahead, up, side.crossVectors(ahead, up));
}

function poseAt(model: Model, pose: Pose, original: Matrix4[]): Vector3[] {
    const rig = new Figure();
    rig.place(pose);
    const array = new Float32Array(16);
    for (const piece of model.pieces) {
        if (piece.motion === "fingers") continue;
        rig.write(array, 0, piece, pose);
        original[bone(piece)]!.fromArray(array);
    }
    const at = (part: number, x: number, y: number, z: number): Vector3 =>
        new Vector3(x, y, z).applyMatrix4(original[part]!);
    const points = [
        at(0, 0, HIP, 0), at(0, ...NECK), at(0, SHOULDER[0], SHOULDER[1], -0.131), at(0, SHOULDER[0], SHOULDER[1], 0.131),
        at(2, 0, HIP, -0.071), at(3, 0, HIP, 0.071), at(1, 0.062, 0.957, 0), at(0, -0.129, 0.684, 0),
        at(4, 0, HIP - LEG, -0.071), at(5, 0, HIP - LEG, 0.071), at(6, 0, ANKLE, -0.071), at(7, 0, ANKLE, 0.071),
        at(6, 0.093, 0.044, -0.071), at(7, 0.093, 0.044, 0.071), at(10, ...ARMS.left.elbow), at(11, ...ARMS.right.elbow),
        at(10, ...ARMS.left.wrist), at(11, ...ARMS.right.wrist), at(12, 0.528, 0.797, 0.053),
    ];
    return points;
}

function satisfy(points: Vector3[], lengths: number[], delta: Vector3): void {
    for (let i = 0; i < rules.length; i++) {
        const { a, b, min, max, left, right } = rules[i]!;
        const p = points[a]!;
        const q = points[b]!;
        delta.subVectors(q, p);
        const d = Math.max(1e-6, delta.length());
        if (max && d >= min && d <= max) continue;
        const target = max ? d < min ? min : max : lengths[i]!;
        const correction = 1 - target / d;
        p.addScaledVector(delta, correction * left);
        q.addScaledVector(delta, -correction * right);
    }
}

export class Fall {
    private readonly original = FROM.map(() => new Matrix4());
    private readonly joints = FROM.map(() => new Matrix4());
    private readonly track = new Float32Array((STEPS + 1) * STRIDE);
    private readonly simulation: Vector3[];
    private readonly previous: Vector3[];
    private readonly floor = new Float64Array(RADIUS.length);
    private readonly lengths: number[];
    private readonly start: Vector3[];
    private computed = 0;
    private readonly points: Vector3[];
    private readonly rest: Matrix4;
    private readonly offset = new Vector3();
    private readonly direction = new Vector3();
    private readonly swing = new Quaternion();
    private readonly rotation = new Matrix4();
    private readonly basis = new Matrix4();
    private readonly right = new Vector3();
    private readonly up = new Vector3();
    private readonly forward = new Vector3();
    readonly center = new Vector3();
    readonly landing = new Vector3();
    hoist = 0;
    landed = 0;
    contact = 0;

    constructor(model: Model, pose: Pose, private readonly heights: Heights, readonly id: number, vx: number, vz: number, impact: number, force: number) {
        this.start = poseAt(model, pose, this.original);
        this.rest = basis(this.start).transpose();
        this.points = this.start.map(p => p.clone());
        const points = this.start;
        const ground = pose.y;
        this.simulation = points.map(p => p.clone());
        this.lengths = rules.map(({ a, b }) => points[a]!.distanceTo(points[b]!));
        this.previous = points.map(p => p.clone());
        const prev = this.previous;
        const impulse = 0.68 + force * (0.77 + 0.97 * hash(id, 437));
        const drift = 1.13 * (hash(id, 36) - 0.5);
        const c = Math.cos(impact + drift);
        const s = Math.sin(impact + drift);
        const spin = 3.61 * (hash(id, 458) - 0.5);
        const dx = vx * 0.38;
        const dz = vz * 0.38;
        const lift = 0.136 + force * 0.73 * hash(id, 847);
        const base = this.start[0]!;
        for (const [i, p] of points.entries()) {
            p.toArray(this.track, i * 3);
            const k = Math.max(0, Math.min(1, p.y - ground));
            const part = impulse * (0.22 + 1.42 * k);
            const splay = MOBILITY[i]! * 0.447;
            const sx = part * c - (p.z - base.z) * spin + (hash(id, i + 637) - 0.5) * splay;
            const sz = part * s + (p.x - base.x) * spin + (hash(id, i + 717) - 0.5) * splay;
            prev[i]!.x -= (sx + dx) / HZ;
            prev[i]!.z -= (sz + dz) / HZ;
            prev[i]!.y -= (lift + splay * (hash(id, i + 82) - 0.4)) / HZ;
        }
    }

    private advance(until: number): void {
        const { simulation: points, previous: prev, heights, floor, lengths, offset: delta } = this;
        while (this.computed < until) {
            const step = ++this.computed;
            for (let j = 0; j < points.length; j++) {
                const p = points[j]!;
                const q = prev[j]!;
                const wet = p.y < LEVEL.water;
                delta.subVectors(p, q).multiplyScalar(wet ? 0.788 : 0.989);
                q.copy(p);
                p.add(delta);
                p.y -= GRAVITY / (HZ * HZ) * (wet ? 0.38 : 1);
                floor[j] = groundAt(heights, p.x, p.z) + RADIUS[j]!;
            }
            for (let k = 0; k < 5; k++) {
                satisfy(points, lengths, delta);
                for (let j = 0; j < points.length; j++) {
                    const p = points[j]!;
                    if (p.y < floor[j]!) p.y = floor[j]!;
                }
            }
            for (let j = 0; j < points.length; j++) {
                const p = points[j]!;
                const q = prev[j]!;
                const ground = groundAt(heights, p.x, p.z) + RADIUS[j]!;
                if (p.y < ground + 0.002) {
                    const speed = Math.max(0, q.y - p.y);
                    const friction = 0.31 + 0.51 * Math.min(1, speed * HZ);
                    p.y = Math.max(p.y, ground);
                    q.x += friction * (p.x - q.x);
                    q.z += friction * (p.z - q.z);
                    q.y = p.y - 0.114 * speed;
                    if (!this.landed && (j === 0 || j === 1 || j === 7)) {
                        this.landed = step / HZ;
                        this.landing.copy(p);
                    }
                }
                p.toArray(this.track, step * STRIDE + j * 3);
            }
        }
    }

    sample(seconds: number, sink: number): void {
        const t = Math.max(0, Math.min(STEPS, seconds * HZ));
        const step = Math.min(STEPS - 1, Math.floor(t));
        this.advance(step + 1);
        const blend = t - step;
        const p = this.points;
        for (let i = 0; i < p.length; i++) {
            const at = step * STRIDE + i * 3;
            p[i]!.fromArray(this.track, at).lerp(this.offset.fromArray(this.track, at + STRIDE), blend);
            p[i]!.y -= sink;
        }
        this.center.copy(p[0]!);
        const t0 = this.landed ? Math.max(0, Math.min(1, (seconds - this.landed) / 0.218)) : 0;
        this.contact = t0 * t0 * (3 - 2 * t0) * Math.max(0, 1 - 3 * sink);
        this.hoist = 0;
        this.align();
    }

    support(target: Vector3, x: number, z: number, strength: number): void {
        const p = this.points;
        const dx = x - target.x;
        const dz = z - target.z;
        const pull = 0.074 * strength / Math.max(0.43, Math.hypot(dx, dz));
        const lift = 0.172 * strength;
        for (let j = 0; j < p.length; j++) {
            const q = p[j]!;
            const d2 = (q.x - target.x) ** 2 + (q.z - target.z) ** 2;
            const leverage = 1 / (1 + 9.8 * d2);
            q.x += dx * pull * leverage;
            q.z += dz * pull * leverage;
            q.y += lift * leverage;
        }
        for (let k = 0; k < 5; k++) {
            satisfy(p, this.lengths, this.offset);
            for (const [j, q] of p.entries()) {
                q.y = Math.max(q.y, groundAt(this.heights, q.x, q.z) + RADIUS[j]!);
            }
        }
        this.nearSide(x, z, this.offset);
        this.hoist = Math.max(0, this.offset.y - target.y);
        this.center.copy(p[0]!);
        this.align();
    }

    private align(): void {
        const p = this.points;
        const up = this.up.subVectors(p[1]!, p[0]!).normalize();
        const right = this.right.subVectors(p[3]!, p[2]!).normalize();
        const forward = this.forward.crossVectors(up, right).normalize();
        this.basis.makeBasis(forward, up, right.crossVectors(forward, up)).multiply(this.rest);
        for (let i = 0; i < this.joints.length; i++) {
            const a = FROM[i]!;
            const b = TO[i]!;
            const origin = this.start[a]!;
            const from = this.offset.subVectors(this.start[b]!, origin).transformDirection(this.basis);
            const to = this.direction.subVectors(p[b]!, p[a]!).normalize();
            this.swing.setFromUnitVectors(from, to);
            this.rotation.makeRotationFromQuaternion(this.swing).multiply(this.basis);
            const move = this.offset.copy(origin).applyMatrix4(this.rotation);
            this.rotation.setPosition(move.subVectors(p[a]!, move));
            this.joints[i]!.multiplyMatrices(this.rotation, this.original[i]!);
        }
    }

    nearSide(x: number, z: number, out: Vector3): void {
        let sum = 0;
        out.set(0, 0, 0);
        for (const i of TORSO) {
            const p = this.points[i]!;
            const weight = 1 / (0.046 + (p.x - x) ** 2 + (p.z - z) ** 2) ** 3;
            out.addScaledVector(p, weight);
            out.y += (RADIUS[i]! + 0.028) * weight;
            sum += weight;
        }
        out.multiplyScalar(1 / sum);
    }

    supportAt(x: number, z: number, base: number): number {
        let height = 0;
        for (let i = 0; i < 12; i++) {
            const p = this.points[i]!;
            const r = RADIUS[i]!;
            const reach = r + (i < 8 ? 0.218 : 0.149);
            const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
            if (d2 >= reach * reach) continue;
            const w = Math.min(1, 1.44 * (1 - d2 / (reach * reach)));
            height = Math.max(height, (p.y + r - base) * w * w * (3 - 2 * w));
        }
        return base + Math.min(0.314, height) * this.contact;
    }

    write(matrices: Float32Array, at: number, piece: Piece): void {
        this.joints[bone(piece)]!.toArray(matrices, at);
    }
}
