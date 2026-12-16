import { findIndex } from "../frame.js";
import { visibleTo, type View } from "../renderer.js";
import { Encounters, idleCycle } from "./encounters.js";
import { groundAt, hash, LEVEL, type Heights } from "./heights.js";
import { Heading } from "./motion.js";
import type { Fall } from "./ragdoll.js";
import { Gesture, phaseAt, shoulderWidth, stature, stepRate } from "./stride.js";

const CAPACITY = 64;
const WINDOW = 13;
const clamp = (x: number, limit: number): number => Math.max(-limit, Math.min(limit, x));
const ease = (x: number): number => {
    const t = Math.min(Math.max(0, x), 1);
    return t * t * (3 - 2 * t);
};
const pulse = (t: number, attack: number, release: number, end: number): number =>
    ease(t / attack) * ease((end - t) / (end - release));

export class Impulses {
    private count = 0;
    readonly bodies: Fall[] = [];
    private readonly activity = new Map<number, number>();
    private readonly nearby = new Map<number, { id: number; x: number; z: number; strength: number }>();
    companion: Fall | null = null;
    attend = 0;
    glance = 0;
    private readonly positions = new Float32Array(CAPACITY * 4);
    private readonly targets = new Uint32Array(CAPACITY);
    private readonly bearings = new Float32Array(CAPACITY);
    flinch = 0;
    duck = 0;
    prone = 0;
    side = 0;
    push = 0;

    reset(): void {
        this.count = 0;
        this.bodies.length = 0;
        this.activity.clear();
        this.nearby.clear();
    }

    action(id: number, seconds: number): void {
        const amount = pulse(seconds, 0.103, 0.72, 1.13);
        if (amount > (this.activity.get(id) ?? 0)) this.activity.set(id, amount);
    }

    alert(id: number): number {
        return this.activity.get(id) ?? 0;
    }

    notice(id: number, other: number, x: number, z: number, seconds: number): void {
        const strength = pulse(seconds - 0.114 - 0.124 * hash(id, 237), 0.319, 1.053, 1.626);
        if (strength > (this.nearby.get(id)?.strength ?? 0)) this.nearby.set(id, { id: other, x, z, strength });
    }

    add(x: number, z: number, age: number, force: number, target: number, bearing: number): void {
        if (age < 0 || age > 1.66) return;
        const i = this.count++ % CAPACITY;
        this.positions[4 * i] = x;
        this.positions[4 * i + 1] = z;
        this.positions[4 * i + 2] = age;
        this.positions[4 * i + 3] = force;
        this.targets[i] = target;
        this.bearings[i] = bearing;
    }

    helper(other: number): number {
        for (const [id, friend] of this.nearby) {
            if (friend.id === other && friend.strength > 0.16) return id;
        }
        return 0;
    }

    sample(id: number, x: number, z: number, heading: number): void {
        this.flinch = this.duck = this.prone = this.side = this.push = 0;
        this.attend = this.glance = 0;
        this.companion = null;
        const friend = this.nearby.get(id);
        if (friend) {
            for (const body of this.bodies) {
                if (body.id === friend.id) this.companion = body;
            }
            const body = this.companion;
            const dx = friend.x - x + (body ? (body.center.x - friend.x) * body.contact : 0);
            const dz = friend.z - z + (body ? (body.center.z - friend.z) * body.contact : 0);
            const distance = Math.hypot(dx, dz);
            const angle = heading - Math.atan2(dz, dx);
            const strength = friend.strength * ease((4.52 - distance) / 1.8) * ease(distance / 0.391);
            this.glance = Math.sin(angle) * (1.34 - 0.31 * Math.cos(angle)) * strength;
            this.attend = strength * ease((2.75 - distance) / 1.2);
        }
        const delay = 0.043 + 0.192 * hash(id, 798);
        let weightSum = 0;
        const hold = 0.32 + 0.56 * hash(id, 429);
        const caution = 0.72 + 0.48 * hash(id, 124);
        const descent = 0.351 + 0.103 * hash(id, 385);
        const c = Math.cos(heading);
        const s = Math.sin(heading);
        for (let i = 0; i < Math.min(this.count, CAPACITY); i++) {
            const direct = this.targets[i] === id;
            const dx = x - this.positions[i * 4]!;
            const dz = z - this.positions[i * 4 + 1]!;
            const force = this.positions[i * 4 + 3]!;
            const r2 = dx * dx + dz * dz;
            const reach = 1.6 + 8.6 * force;
            if (!direct && r2 > reach * reach) continue;
            const r = Math.sqrt(r2);
            const t = this.positions[i * 4 + 2]! - (direct ? 0 : delay + 0.009 * r);
            if (t < 0) continue;
            const weight = direct ? 0.94 : force * ease(1 - r / reach);
            this.duck = Math.max(this.duck, weight * pulse(t, 0.32, hold, hold + 0.532));
            if (weight * caution > 0.306) {
                const depth = ease((weight * caution - 0.306) * 1.61);
                const stay = Math.max(hold, descent + 0.083);
                this.prone = Math.max(this.prone, depth * pulse(t - 0.028, descent, stay, stay + 0.592));
            }
            const hit = weight * pulse(t, 0.118, 0.137, 0.463);
            if (hit <= 0) continue;
            this.flinch = Math.max(this.flinch, hit);
            const scale = hit * hit;
            const bearing = this.bearings[i]! - heading;
            this.side += scale * (direct ? Math.sin(bearing) : (dz * c - dx * s) / Math.max(0.72, r));
            this.push += scale * (direct ? Math.cos(bearing) : (dx * c + dz * s) / Math.max(0.72, r));
            weightSum += scale;
        }
        const factor = this.flinch / Math.max(weightSum, 0.001);
        this.side *= factor;
        this.push *= factor;
    }
}

export class InfantryMotion {
    readonly gesture = new Gesture();
    readonly contacts = new Encounters();
    private readonly speed = new Float64Array(WINDOW);
    private readonly pathX = new Float64Array(WINDOW + 1);
    private readonly pathZ = new Float64Array(WINDOW + 1);
    private samples = 0;
    private readonly facing = new Heading();
    rate = 0;
    heading = 0;
    gait = 0;
    stride = 0;
    private turn = 0;
    private ahead = 0;
    private start = 0;
    private stop = 0;
    private moving = 0;
    private exertion = 0;

    private motion(view: View, i: number, pace: number): void {
        const { next, scene, tick, perspective, alpha } = view;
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
        for (let k = 0; k < WINDOW; k++) {
            const older = tick > k ? view.frame(tick - 1 - k)?.units : undefined;
            const j = older ? findIndex(older.id, older.rows, id) : -1;
            if (!older || j < 0 || !visibleTo(older.seen[j]!, older.owner[j]!, scene, perspective)) {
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

    update(view: View, i: number, heights: Heights, impulses: Impulses, shot: number, pace: number, rate: number): void {
        const { scene, units } = view;
        const cell = scene.map.cell;
        const id = view.next.units.id[i]!;
        const seconds = view.time / scene.ticksPerSecond;
        const x = units.x[i]! / cell;
        const z = units.y[i]! / cell;
        this.motion(view, i, pace);
        const { contacts } = this;
        contacts.sample(view, i, this.heading);
        impulses.sample(id, x, z, this.heading);
        const { gait, start, stop, turn, gesture: g } = this;
        const still = 1 - this.moving;
        const ground = groundAt(heights, x, z);
        const water = this.immersion(view, heights, x, z, ground);
        const seed = hash(id, 371);
        this.rate = stepRate(id, rate);
        this.stride = phaseAt(id, seconds, this.rate);
        const cycle = idleCycle(id, seconds);
        const beat = Math.floor(cycle);
        const t = cycle - beat;
        const choice = hash(id, beat + 936);
        const radio = id % 6 < 2;
        const hurt = 1 - view.next.units.hp[i]! / Math.max(1, view.next.units.hp_max[i]!);
        const fatigue = 0.67 * this.exertion + 0.33 * hurt;
        const breath = Math.sin(seconds * (4.1 + seed) + id * 0.721);
        const ready = Math.max(impulses.alert(id), pulse(shot, 0.103, 0.72, 1.13));
        const recoil = pulse(shot, 0.046, 0.052, 0.212);
        const attend = still * impulses.attend * (1 - ready * 0.49) * (1 - water);
        const rest = still * (1 - ready) * (1 - impulses.duck) * (1 - attend) * (1 - water);
        const gesture = pulse(t - 0.15, 0.064, 0.16, 0.213);
        const pause = pulse(t - 0.06, 0.131, 0.63, 0.803);
        const caution = hash(id, 399);
        const posture = pause * (0.41 + 0.59 * caution);
        const danger = Math.min(1, impulses.duck * (0.72 + 0.48 * hash(id, 124)));
        const watch = Math.max(ready * (0.42 + 0.58 * ease(caution * 1.58)), danger, 0.63 * stop);
        g.update(id, seconds, gait, ready, impulses.flinch);
        const free = rest * (1 - 0.72 * contacts.close) * (1 - 0.84 * contacts.answer);
        const recovery = rest > 0 && hash(id, 470) < 0.81 ? this.recovery(view, id, pace) : 0;
        const unwind = recovery * free * ease((0.86 - gait) * 3.2);
        const habit = hash(id, 472);
        const glanceBack = habit > 0.86 ? unwind * (hash(id, 473) > 0.5 ? 1 : -1) : 0;
        const strap = habit > 0.57 && habit <= 0.86 ? unwind : 0;
        g.recover = habit <= 0.57 ? unwind : 0;
        const idle = free * (1 - unwind);
        g.wave = choice < 0.31 ? gesture * idle * contacts.company : 0;
        g.signal = ease((t - 0.226) * 17.7) * (1 - ease((t - 0.288) * 14));
        g.listen = radio && choice > 0.53 ? gesture * idle : 0;
        g.adjust = Math.max(strap, choice > 0.31 && choice <= 0.53 ? gesture * idle : 0);
        g.pull = Math.max(strap ** 3, pulse(t - 0.202, 0.034, 0.065, 0.104) * g.adjust);
        g.winded = Math.min(1, g.recover + (!radio && choice > 0.73 ? pulse(t - 0.122, 0.076, 0.24, 0.31) * idle : 0));
        g.check = attend * (1 - impulses.duck) * ease(1.26 - Math.abs(impulses.glance) * 0.62);
        g.reachSide = -impulses.glance;
        const restKnee = choice > 0.39 && choice < 0.69 ? pause : 0;
        const brace = ease(0.29 + 0.65 * posture + 0.41 * hash(id, 482));
        g.prone = still * (1 - water) * (caution > 0.697 ? impulses.prone : 0);
        g.crouch = still * Math.max(attend, restKnee * (1 - ready), watch * brace * (caution > 0.26 ? 1 : 0.27), ease(danger));
        g.crouch *= (1 - g.prone) * (1 - 0.88 * water);
        this.gait *= 1 - g.prone * 0.86 - g.crouch * 0.57;
        const reflex = ease((danger - 0.19) * 1.64) * ease(hash(id, 142) * 1.46);
        g.guard = reflex * (1 - g.prone) * (1 - 0.37 * ready);
        const alert = (1 - ready * 0.87) * (1 - attend) * (1 - danger);
        const avoid = contacts.avoid * (1 - g.prone) * (0.61 + 0.39 * seed);
        g.look += alert * 0.83 * contacts.glance;
        const attention = alert * (1 - 0.48 * gait) * (1 - 0.87 * g.listen);
        g.look *= 1 - 0.77 * attention * Math.max(contacts.answer, g.wave);
        g.look += 0.94 * attention * contacts.face;
        g.follow += 0.36 * attention * contacts.face + 0.51 * avoid;
        g.nod -= attention * (0.272 * contacts.nod + 0.051 * contacts.answer);
        g.lean -= 0.061 * attention * contacts.nod;
        g.balance -= 0.253 * avoid;
        g.brace += 0.047 * contacts.close;
        g.draw += 0.043 * contacts.close;
        g.lower -= 0.21 * alert * contacts.close + 0.26 * g.guard;
        g.breath += (0.61 * fatigue + 0.89 * g.recover) * breath;
        g.lean -= 0.17 * g.recover + 0.093 * g.pull;
        g.nod -= 0.279 * g.adjust + 0.116 * g.recover;
        g.look += 0.23 * g.adjust + 1.12 * glanceBack;
        g.follow += 0.41 * glanceBack;
        g.brace += 0.053 * g.recover + 0.024 * g.pull;
        g.lower -= 0.25 * g.adjust + 0.18 * g.recover;
        g.lean -= 0.24 * g.winded + 0.113 * gait * seed + 0.083 * fatigue + 0.057 * contacts.close;
        g.nod -= 0.31 * g.winded + 0.094 * g.guard;
        g.balance += 0.091 * g.winded + 0.064 * hurt * Math.sin(this.stride);
        const look = impulses.glance * (1 - ready) * (1 - 0.48 * gait);
        g.look = g.look * (1 - attend) + 0.72 * look;
        g.follow += 0.49 * look;
        g.nod -= 0.37 * attend;
        g.lean -= 0.42 * g.check;
        g.lower -= 0.18 * g.check;
        g.step = (0.91 + 0.156 * hash(id, 727)) * (1 - 0.19 * Math.abs(turn));
        g.lean += -0.19 * start + 0.093 * stop - 0.25 * danger + 0.069 * recoil + 0.17 * impulses.push;
        g.balance += 0.212 * impulses.side - 0.216 * turn * gait + 0.074 * g.listen;
        g.follow += 0.239 * turn + 0.32 * this.ahead + 0.26 * impulses.side + 0.125 * g.wave;
        g.look += 0.156 * turn + 0.624 * this.ahead - 0.315 * g.listen - impulses.side * 0.48;
        g.nod += -0.11 * start - 0.14 * g.listen - 0.21 * danger + 0.063 * recoil;
        g.load += -0.081 * stop + 0.034 * start + 0.053 * impulses.push - 0.086 * g.prone;
        g.lower += -0.21 * (g.listen + g.wave) - 0.34 * impulses.flinch + 0.107 * recoil;
        g.brace += 0.057 * stop + 0.067 * danger + 0.019 * hash(id, 531);
        g.reach = 0.049 * recoil;
        const c = Math.cos(this.heading);
        const s = Math.sin(this.heading);
        const width = shoulderWidth(id);
        g.heights = heights;
        g.centerX = x;
        g.centerZ = z;
        g.dx = c * width;
        g.dz = s * width;
        g.rise = stature(id);
        g.ground = ground;
        this.plant(view, width, c, s, pace);
        const slope = clamp((groundAt(heights, x + 0.172 * c, z + 0.172 * s) - groundAt(heights, x - 0.172 * c, z - 0.172 * s)) / 0.344, 0.51);
        g.slope = Math.atan(slope);
        const rise = ease(Math.abs(g.slope) * 2.72);
        g.clearance = Math.max(water, rise, 0.61 * contacts.close);
        const freeArm = (1 - ready) * (1 - danger) * (1 - g.check) * (1 - g.prone);
        g.swing = Math.sin(this.stride - 0.31);
        const balance = (1 - 0.65 * ready) * (1 - 0.73 * danger) * (1 - g.check);
        g.wade = water * this.gait * balance * (0.55 + 0.45 * hash(id, 193));
        g.lean += 0.12 * water;
        const runner = ease((hash(id, 416) - 0.41) * 4.78);
        g.sprint = runner * ease((this.gait - 0.42) * 1.78) * (1 - water) * freeArm;
        g.lower -= g.sprint * (0.312 - 0.087 * g.swing);
        g.follow += 0.149 * g.sprint * g.swing;
        g.balance += 0.085 * g.wade * g.swing;
        g.lean -= g.sprint * 0.057;
        g.lean -= 0.27 * g.slope;
        this.stepOver(impulses.bodies, x, z, c, s);
        if (impulses.companion && attend > 0) this.checkOn(impulses.companion, attend, danger, ready, c, s);
        this.support(g, seed);
        this.pivot(g);
        g.lower += 0.26 * water;
        g.look = clamp(g.look, 1.31);
        g.nod = clamp(g.nod, 0.66);
        g.follow = clamp(g.follow, 0.91);
        g.lean = clamp(g.lean, 0.89);
    }

    private immersion(view: View, heights: Heights, x: number, z: number, ground: number): number {
        if (ground >= 0.16 || ground <= LEVEL.river) return ground < LEVEL.water ? 1 : 0;
        const current = ease((LEVEL.water - ground + 0.176) / 0.34);
        if (this.samples < 5 || this.gait < 0.02) return current;
        const a = 1 - view.alpha;
        const dx = x - (this.pathX[3]! + (this.pathX[4]! - this.pathX[3]!) * a) / view.scene.map.cell;
        const dz = z - (this.pathZ[3]! + (this.pathZ[4]! - this.pathZ[3]!) * a) / view.scene.map.cell;
        const scale = 0.216 / Math.max(0.78, Math.hypot(dx, dz));
        let wet = current * 4;
        for (let i = 1; i <= 3; i++) {
            const tx = dx * scale * i;
            const tz = dz * scale * i;
            const ahead = groundAt(heights, x + tx, z + tz);
            const behind = groundAt(heights, x - tx, z - tz);
            wet += (4 - i) * (ease((LEVEL.water - ahead + 0.176) / 0.34) + ease((LEVEL.water - behind + 0.176) / 0.34));
        }
        return wet / 16;
    }

    private recovery(view: View, id: number, pace: number): number {
        if (!pace || this.gait > 0.86) return 0;
        const { scene, tick, perspective, alpha } = view;
        const span = Math.round(scene.ticksPerSecond);
        const delay = 4 + Math.floor(8 * hash(id, 471));
        let effort = this.speed[delay]! * alpha;
        for (let k = delay + 1; k < WINDOW; k++) effort += this.speed[k]!;
        if (this.samples <= WINDOW) return 0;
        let x = this.pathX[WINDOW]!;
        let z = this.pathZ[WINDOW]!;
        const norm = scene.ticksPerSecond / pace;
        for (let k = WINDOW; k <= delay + span && k < tick; k++) {
            const u = view.frame(tick - k - 1)?.units;
            const i = u ? findIndex(u.id, u.rows, id) : -1;
            if (!u || i < 0 || !visibleTo(u.seen[i]!, u.owner[i]!, scene, perspective)) break;
            const dx = x - u.x[i]!;
            const dz = z - u.y[i]!;
            const speed = Math.hypot(dx, dz) * norm;
            if (speed < 1.37) effort += Math.min(1, speed) * (k === delay + span ? 1 - alpha : 1);
            x = u.x[i]!;
            z = u.y[i]!;
        }
        return ease((effort / span - 0.22 - 0.18 * hash(id, 475)) * 2.04);
    }

    private support(g: Gesture, seed: number): void {
        if (g.prone < 0.09 || g.touch || !g.heights || g.ground < LEVEL.water) return;
        g.palmDown = ease((g.prone - 0.09) / 0.72);
        const reach = 0.324 + 0.057 * seed + 0.039 * g.prone;
        const side = 0.191 + 0.055 * (1 - seed);
        const x = g.centerX + reach * g.dx + side * g.dz;
        const z = g.centerZ + reach * g.dz - side * g.dx;
        const floor = groundAt(g.heights, x, z);
        const y = g.obstacle?.supportAt(x, z, floor) ?? floor;
        g.target.set(x, y + 0.041, z);
        g.nod += 0.118 * g.palmDown;
        g.balance -= 0.054 * g.palmDown;
    }

    private pivot(g: Gesture): void {
        const stance = (1 - ease(this.gait * 2.72)) * (1 - g.prone) * (1 - g.touch);
        if (stance <= 0) return;
        for (let i = 0; i < this.facing.count; i++) {
            const angle = this.facing.angle[i]!;
            const t = this.facing.phase[i]!;
            if (Math.abs(angle) < 0.026) continue;
            const parts = Math.abs(angle) > 1.73 ? 2 : 1;
            const step = Math.floor(t * parts);
            const u = (t * parts - step) * 2;
            const first = (step + ease(u)) / parts - ease(t);
            const last = (step + ease(u - 1)) / parts - ease(t);
            const move = angle * stance;
            const lead = angle > 0;
            g.leftPivot += (lead ? last : first) * move;
            g.rightPivot += (lead ? first : last) * move;
            const lift = stance * ease((Math.abs(angle) - 0.08) * 2.13) * Math.sin(Math.PI * u) ** 2;
            if ((u < 1) === lead) g.rightLift = Math.max(g.rightLift, lift);
            else g.leftLift = Math.max(g.leftLift, lift);
        }
        const transfer = g.leftLift - g.rightLift;
        g.leftLift = Math.max(0, transfer);
        g.rightLift = Math.max(0, -transfer);
        g.balance += 0.093 * transfer;
        g.brace += 0.021 * Math.abs(transfer);
        g.lean -= 0.036 * Math.abs(transfer);
    }

    private plant(view: View, width: number, c: number, s: number, pace: number): void {
        const g = this.gesture;
        if (this.gait < 0.11) return;
        const a = this.pathX;
        const b = this.pathZ;
        const cell = view.scene.map.cell;
        if (this.samples >= 5) {
            const t = 1 - view.alpha;
            const dx = g.centerX - (a[3]! + (a[4]! - a[3]!) * t) / cell;
            const dz = g.centerZ - (b[3]! + (b[4]! - b[3]!) * t) / cell;
            const run = 3 * pace / (cell * view.scene.ticksPerSecond);
            const inv = 1 / Math.max(0.91 * run, Math.hypot(dx, dz), 0.001);
            const blend = ease((this.gait - 0.11) / 0.4);
            g.forward = 1 + ((dx * c + dz * s) * inv - 1) * blend;
            g.lateral = (dz * c - dx * s) * inv * blend;
        }
        const step = Math.round(this.stride / Math.PI);
        const phase = this.stride - step * Math.PI;
        if (Math.abs(phase) >= 1.54) return;
        const ticks = view.scene.ticksPerSecond / (2 * Math.PI * this.rate);
        const lead = Math.max(0.66, -phase) * ticks;
        const age = Math.max(0, 1 - view.alpha + phase * ticks + lead);
        const k = Math.floor(age);
        if (k + 2 >= this.samples) return;
        const t = age - k;
        const x = a[k]! + (a[k + 1]! - a[k]!) * t;
        const z = b[k]! + (b[k + 1]! - b[k]!) * t;
        const vx = x - a[k + 1]! - (a[k + 2]! - a[k + 1]!) * t;
        const vz = z - b[k + 1]! - (b[k + 2]! - b[k + 1]!) * t;
        const dx = ((x + vx * lead) / cell - g.centerX) / width;
        const dz = ((z + vz * lead) / cell - g.centerZ) / width;
        const side = step % 2 ? -1 : 1;
        const across = (dz * c - dx * s) * side;
        g.stance = side * ease((1.54 - Math.abs(phase)) / 1.04) * ease((this.gait - 0.11) / 0.68);
        g.plantX = clamp(dx * c + dz * s, 0.273);
        g.plantZ = side * Math.min(0.129, Math.max(-0.049, across));
    }

    grip(): number {
        return ease((0.225 - this.exertion) / 0.11) * ease((0.618 - Math.abs(this.turn)) / 0.223) * ease((0.16 - this.moving) / 0.113);
    }

    private checkOn(body: Fall, attend: number, danger: number, ready: number, c: number, s: number): void {
        const g = this.gesture;
        const weight = attend * body.contact * (1 - danger) * (1 - g.prone);
        body.nearSide(g.centerX, g.centerZ, g.target);
        const dx = g.target.x - g.centerX;
        const dz = g.target.z - g.centerZ;
        const front = dx * c + dz * s;
        const side = dz * c - dx * s;
        const distance = Math.hypot(front, side);
        const focus = weight * ease((1.98 - distance) / 0.82) * ease((front + 0.58) / 0.75);
        const turn = clamp(Math.atan2(-side, front), 1.46);
        g.look += (turn * 0.54 - g.look) * focus;
        g.nod += (-0.56 - g.nod) * focus;
        g.follow += (0.69 * turn - g.follow) * focus;
        const reach = focus * (1 - ready) * ease((0.978 - distance) / 0.338);
        const bend = focus * (1 - 0.72 * ready);
        const stable = ease((0.36 - this.exertion) / 0.22) * ease((0.82 - Math.abs(this.turn)) / 0.34) * ease((0.286 - this.moving) / 0.196);
        const available = stable * ease(1 - ready * 4.2) * ease((front / Math.max(0.001, distance) + 0.68) * 2);
        const contact = ease((reach - 0.036) * 1.79) * available;
        const effort = body.hoist;
        g.touch = contact;
        g.follow += (clamp(turn - 0.246, 0.94) - g.follow) * contact;
        g.balance += 0.08 * contact;
        g.nod -= 0.063 * contact;
        g.brace += 0.042 * contact;
        g.draw += 0.046 * contact;
        g.crouch = Math.max(g.crouch, bend, contact);
        g.check = Math.max(g.check, 0.43 * bend, contact);
        g.lean += (-0.57 - g.lean) * bend;
        g.lean += (-0.67 + effort * 1.27 - g.lean) * contact;
        g.lower -= 0.217 * bend;
        g.load += Math.min(0.144, front * 0.26) * reach;
        g.load += (clamp((distance - 0.37) * 0.61, 0.147) - g.load - 0.26 * effort) * contact;
    }

    private stepOver(bodies: Fall[], x: number, z: number, c: number, s: number): void {
        const g = this.gesture;
        let nearest = 1.59 ** 2;
        for (const fall of bodies) {
            const r2 = (x - fall.center.x) ** 2 + (z - fall.center.z) ** 2;
            if (r2 >= nearest) continue;
            g.obstacle = fall;
            nearest = r2;
        }
        if (!g.obstacle) return;
        const q = g.obstacle.center;
        const dx = q.x - x;
        const dz = q.z - z;
        const distance = Math.sqrt(nearest);
        const cross = ease((1.59 - distance) / 0.93) * g.obstacle.contact;
        const front = ease(0.68 + (dx * c + dz * s) * 0.74);
        g.clearance = Math.max(g.clearance, 1.54 * cross);
        g.nod -= 0.326 * cross * front;
        g.look -= 0.54 * (dz * c - dx * s) * cross;
        g.lower += 0.194 * cross * this.gait;
        g.balance -= 0.149 * (dz * c - dx * s) * cross * this.gait;
    }
}
