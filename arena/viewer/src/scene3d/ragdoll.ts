import { Matrix4, Quaternion, Vector3 } from "three";
import { onDeck } from "./deck.js";
import { Figure, type Pose } from "./actors.js";
import { groundAt, hash, LEVEL, submerged, type Heights } from "./heights.js";
import type { Model, Piece } from "./parts.js";
import { ANKLE, ARMS, HIP, LEG, NECK, SHOULDER } from "./stride.js";

const HZ = 56;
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

interface Shock {
    step: number;
    x: number;
    z: number;
    radius: number;
}

interface Scuff {
    time: number;
    x0: number;
    z0: number;
    x1: number;
    z1: number;
    width: number;
    pressure: number;
}

interface Approach {
    prior: Vector3[] | null;
    span: number;
    delay: number;
    lifetime: number;
}

export class Fall {
    private readonly original = FROM.map(() => new Matrix4());
    private readonly joints = FROM.map(() => new Matrix4());
    private track = new Float32Array((2 * HZ + 1) * STRIDE);
    private readonly limit: number;
    private readonly simulation: Vector3[];
    private readonly previous: Vector3[];
    private readonly floor = new Float64Array(RADIUS.length);
    private readonly lengths: number[];
    private readonly start: Vector3[];
    private computed = 0;
    private still = 0;
    private readonly shocks: Shock[] = [];
    private cursor = 0;
    private readonly impact = new Float64Array(RADIUS.length);
    private readonly drag = new Uint16Array(RADIUS.length);
    readonly scuffs: Scuff[] = [];
    visibleScuffs = 0;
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
    readonly velocity = new Vector3();
    hoist = 0;
    landed = 0;
    contact = 0;

    private readonly delay: number;

    static jointsAt(model: Model, pose: Pose): Vector3[] {
        return poseAt(model, pose, FROM.map(() => new Matrix4()));
    }

    constructor(model: Model, pose: Pose, private readonly heights: Heights, readonly id: number, readonly owner: number, approach: Approach, impact: number, force: number, private readonly snow: boolean) {
        this.delay = approach.delay;
        this.limit = Math.ceil(approach.lifetime * HZ);
        this.start = poseAt(model, pose, this.original);
        this.rest = basis(this.start).transpose();
        this.points = this.start.map(p => p.clone());
        const ground = pose.y;
        const points = this.simulation = this.start.map(p => p.clone());
        this.lengths = rules.map(({ a, b }) => points[a]!.distanceTo(points[b]!));
        this.previous = this.start.map(p => p.clone());
        this.carry(approach);
        const prev = this.previous;
        const impulse = 0.68 + force * (0.77 + 0.97 * hash(id, 437));
        const drift = 1.13 * (hash(id, 36) - 0.5);
        const c = Math.cos(impact + drift);
        const s = Math.sin(impact + drift);
        const spin = 3.61 * (hash(id, 458) - 0.5);
        const lift = 0.136 + force * 0.73 * hash(id, 847);
        const base = points[0]!;
        for (const [i, p] of points.entries()) {
            p.toArray(this.track, i * 3);
            const k = Math.max(0, Math.min(1, p.y - ground));
            const part = impulse * (0.22 + 1.42 * k);
            const splay = MOBILITY[i]! * 0.447;
            const sx = part * c - (p.z - base.z) * spin + (hash(id, i + 637) - 0.5) * splay;
            const sz = part * s + (p.x - base.x) * spin + (hash(id, i + 717) - 0.5) * splay;
            prev[i]!.x -= sx / HZ;
            prev[i]!.z -= sz / HZ;
            prev[i]!.y -= (lift + splay * (hash(id, i + 82) - 0.4)) / HZ;
        }
    }

    private carry({ prior, span, delay }: Approach): void {
        if (!prior) return;
        const { simulation: points, previous, heights } = this;
        const travel = delay / (1 + 18 * delay);
        for (let i = 0; i < points.length; i++) {
            const p = points[i]!;
            const v = previous[i]!.sub(prior[i]!).multiplyScalar(1 / span);
            v.multiplyScalar(1 / Math.sqrt(1 + v.lengthSq() / 121));
            p.addScaledVector(v, travel);
            this.floor[i] = groundAt(heights, p.x, p.z) + RADIUS[i]!;
        }
        if (delay > 0) this.constrain();
        for (let i = 0; i < points.length; i++) {
            const v = previous[i]!;
            v.multiplyScalar(-0.47 / HZ).add(points[i]!);
        }
    }

    private constrain(): void {
        for (let k = 0; k < 5; k++) {
            satisfy(this.simulation, this.lengths, this.offset);
            for (let j = 0; j < this.simulation.length; j++) {
                const p = this.simulation[j]!;
                if (p.y < this.floor[j]!) p.y = this.floor[j]!;
            }
        }
    }

    private scrape(step: number, j: number, p: Vector3): void {
        if (j !== 0 && j !== 7 && (j < 8 || j > 11) && j !== 14 && j !== 15) return;
        const last = this.drag[j]!;
        if (!last) {
            this.drag[j] = step;
            return;
        }
        const base = last * STRIDE + j * 3;
        const x0 = this.track[base]!;
        const z0 = this.track[base + 2]!;
        const distance = Math.hypot(p.x - x0, p.z - z0);
        const width = RADIUS[j]! * (j === 7 ? 2.94 : 1.84);
        if (distance < width * 0.24) return;
        this.drag[j] = step;
        const pressure = Math.min(1, distance * HZ / (step - last) * 0.44 + 0.38);
        this.scuffs.push({ time: step / HZ, x0, z0, x1: p.x, z1: p.z, width, pressure });
    }

    private collide(step: number, j: number, p: Vector3, q: Vector3, ground: number): void {
        const { heights } = this;
        const wet = ground - RADIUS[j]! < LEVEL.water && submerged(heights, p.x, p.z);
        const deck = !wet && (onDeck(heights.bridges, p.x, p.z) ?? -1) >= 0;
        const vx = (p.x - q.x) * HZ;
        const vz = (p.z - q.z) * HZ;
        const vy = this.impact[j]!;
        const r = RADIUS[j]!;
        const nx = (groundAt(heights, p.x - r, p.z) - groundAt(heights, p.x + r, p.z)) / (2 * r);
        const nz = (groundAt(heights, p.x, p.z - r) - groundAt(heights, p.x, p.z + r)) / (2 * r);
        const inv = 1 / Math.sqrt(1 + nx * nx + nz * nz);
        const normal = Math.max(0, -(vx * nx + vy + vz * nz) * inv);
        const tx = vx + nx * normal * inv;
        const ty = vy + normal * inv;
        const tz = vz + nz * normal * inv;
        const tangent = Math.max(0.001, Math.hypot(tx, ty, tz));
        const drag = deck ? 0.54 : this.snow ? 0.33 : 0.67;
        const slide = wet ? 0.36 : Math.max(0, 0.953 - drag * normal / tangent);
        const bounce = wet ? 0 : Math.max(0, normal - 0.55) * inv * 0.094;
        p.y = Math.max(p.y, ground);
        if (wet || deck) this.drag[j] = 0;
        else this.scrape(step, j, p);
        q.x = p.x - (tx * slide + nx * bounce) / HZ;
        q.z = p.z - (tz * slide + nz * bounce) / HZ;
        q.y = p.y - (ty * slide + bounce) / HZ;
        if (!this.landed && (j === 0 || j === 1 || j === 7)) {
            this.landed = step / HZ;
            this.landing.copy(p);
            this.velocity.set(tx, -normal, tz);
        }
    }

    disturb(seconds: number, x: number, z: number, radius: number): void {
        if (seconds < 0.035) return;
        const origin = this.start[0]!;
        const d2 = (x - origin.x) ** 2 + (z - origin.z) ** 2;
        if (d2 > (radius + 3.1) ** 2) return;
        const step = Math.ceil((seconds + 0.039 + 0.013 * Math.sqrt(d2)) * HZ);
        if (step > this.limit || step <= this.computed) return;
        let i = this.shocks.length;
        while (i > this.cursor && this.shocks[i - 1]!.step > step) i--;
        this.shocks.splice(i, 0, { step, x, z, radius });
    }

    private jolt({ x, z, radius }: Shock): void {
        const center = this.simulation[0]!;
        const d = Math.hypot(center.x - x, center.z - z);
        if (d >= radius || submerged(this.heights, center.x, center.z)) return;
        if (this.still >= 9) {
            for (let j = 0; j < this.simulation.length; j++) this.previous[j]!.copy(this.simulation[j]!);
        }
        this.still = 0;
        const turn = hash(this.id, 481) - 0.5;
        for (let j = 0; j < this.simulation.length; j++) {
            const p = this.simulation[j]!;
            const q = this.previous[j]!;
            const dx = p.x - x;
            const dz = p.z - z;
            const r = Math.hypot(dx, dz);
            const scale = Math.max(0, 1 - r / radius) ** 2;
            const mobility = 0.73 + 0.45 * MOBILITY[j]!;
            const force = scale * mobility * (this.snow ? 1.08 : 1) / HZ;
            const side = turn * (1.6 + MOBILITY[j]!);
            const radial = 2.88 / Math.max(0.41, r);
            q.x -= force * (radial * dx - side * (p.z - center.z));
            q.z -= force * (radial * dz + side * (p.x - center.x));
            q.y -= force * (1.52 + 1.46 * hash(this.id, 249 + j));
        }
    }

    private advance(until: number): void {
        const { simulation: points, previous: prev, heights, floor, offset: delta } = this;
        while (this.computed < until) {
            if (this.still >= 9 && (this.shocks[this.cursor]?.step ?? Infinity) > until) break;
            const step = ++this.computed;
            if (step * STRIDE === this.track.length) {
                const track = new Float32Array((this.limit + 1) * STRIDE);
                track.set(this.track);
                this.track = track;
            }
            while (this.shocks[this.cursor]?.step === step) this.jolt(this.shocks[this.cursor++]!);
            if (this.still >= 9) {
                this.track.copyWithin(step * STRIDE, (step - 1) * STRIDE, step * STRIDE);
                continue;
            }
            for (let j = 0; j < points.length; j++) {
                const p = points[j]!;
                const q = prev[j]!;
                const wet = p.y < LEVEL.water && submerged(heights, p.x, p.z);
                delta.subVectors(p, q).multiplyScalar(wet ? 0.788 : 0.989);
                this.impact[j] = delta.y * HZ - GRAVITY / HZ * (wet ? 0.38 : 1);
                q.copy(p);
                p.add(delta);
                p.y -= GRAVITY / (HZ * HZ) * (wet ? 0.38 : 1);
                floor[j] = groundAt(heights, p.x, p.z) + RADIUS[j]!;
            }
            this.constrain();
            let stopped = this.landed > 0;
            for (let j = 0; j < points.length; j++) {
                const p = points[j]!;
                const q = prev[j]!;
                const ground = groundAt(heights, p.x, p.z) + RADIUS[j]!;
                if (p.y < ground + 0.002) this.collide(step, j, p, q, ground);
                else this.drag[j] = 0;
                const index = step * STRIDE + j * 3;
                if (stopped && delta.fromArray(this.track, index - STRIDE).distanceToSquared(p) > 0.00067 ** 2) stopped = false;
                p.toArray(this.track, index);
            }
            this.still = stopped ? this.still + 1 : 0;
        }
    }

    sample(seconds: number, sink: number): void {
        const requested = Math.max(0, Math.min(this.limit, seconds * HZ));
        this.advance(Math.min(this.limit, Math.floor(requested) + 1));
        const t = Math.min(requested, this.computed);
        const step = Math.min(this.computed - 1, Math.floor(t));
        this.visibleScuffs = this.scuffs.length;
        while (this.visibleScuffs && this.scuffs[this.visibleScuffs - 1]!.time > seconds) this.visibleScuffs--;
        const blend = t - step;
        const approach = seconds < 0 && this.delay > 0
            ? Math.min(1, -seconds / this.delay) / (1 + 18 * Math.max(0, seconds + this.delay)) : 0;
        const p = this.points;
        for (let i = 0; i < p.length; i++) {
            const at = step * STRIDE + i * 3;
            p[i]!.fromArray(this.track, at).lerp(this.offset.fromArray(this.track, at + STRIDE), blend);
            if (approach) p[i]!.lerp(this.start[i]!, approach);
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

    centerAt(seconds: number, out: Vector3): void {
        const step = Math.min(this.computed, Math.floor(seconds * HZ));
        out.fromArray(this.track, step * STRIDE);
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
            const range = i < 8 ? 0.342 : 0.231;
            const reach = r + range;
            const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
            if (d2 >= reach * reach) continue;
            const w = Math.min(1, (reach - Math.sqrt(d2)) / range);
            height = Math.max(height, Math.min(0.314, p.y + r - base) * w * w * (3 - 2 * w));
        }
        return base + height * this.contact;
    }

    write(matrices: Float32Array, at: number, piece: Piece): void {
        this.joints[bone(piece)]!.toArray(matrices, at);
    }
}
