import type { Matrix4 } from "three";
import { findIndex } from "../frame.js";
import { visibleUnit, type View } from "../renderer.js";
import type { Impulses } from "./impacts.js";
import { Encounters, idleCycle } from "./encounters.js";
import { grassHeight, groundAt, hash, LEVEL, type Heights } from "./heights.js";
import { ease, Pivot, pulse } from "./motion.js";
import { Footwork, incline, WINDOW } from "./footwork.js";
import type { Fall } from "./ragdoll.js";
import { type Gesture, phaseAt, shoulderWidth, stature, stepRate } from "./stride.js";

export { Impulses } from "./impacts.js";

const clamp = (x: number, limit: number): number => Math.max(-limit, Math.min(limit, x));

function impulse(t: number, frequency: number, damping: number): number {
    return Math.exp(-damping * t) * (Math.cos(frequency * t) + damping / frequency * Math.sin(frequency * t));
}

export class InfantryMotion extends Footwork {
    readonly contacts = new Encounters();
    private readonly harness = new Pivot();
    private lagX = 0;
    private lagZ = 0;
    private torsion = 0;
    private heave = 0;

    private inertia(hz: number, cell: number, alpha: number, c: number, s: number, seed: number, impulses: Impulses): void {
        const { pathX, pathZ, gesture: g } = this;
        let dx = 0;
        let dz = 0;
        const frequency = 12.1 + 2.7 * seed;
        const damping = 8.7;
        const span = 2 / hz;
        const normalization = span * (frequency ** 2 + damping ** 2);
        const max = 8.3 * cell / hz;
        // 对回放中的速度变化叠加阻尼振子的解析响应，暂停、跳转和倍速下均可直接求值。
        for (let i = 0; i < this.samples - 2; i++) {
            const ax = pathX[i]! - 2 * pathX[i + 1]! + pathX[i + 2]!;
            const az = pathZ[i]! - 2 * pathZ[i + 1]! + pathZ[i + 2]!;
            if (ax * ax + az * az < 9) continue;
            const t = (i + alpha) / hz;
            const after = impulse(t, frequency, damping);
            const before = t > span ? impulse(t - span, frequency, damping) : 1;
            const response = (after - before) / (normalization * Math.sqrt(1 + (ax * ax + az * az) / (max * max)));
            dx += ax * response;
            dz += az * response;
        }
        const scale = hz / cell;
        this.lagX = Math.tanh((dx * c + dz * s) * scale * 6 - 0.35 * impulses.push);
        this.lagZ = Math.tanh((dz * c - dx * s) * scale * 6 - 0.35 * impulses.side);
        this.torsion = Math.tanh(this.facing.turnSince(0.093 * hz));
        this.heave = Math.sin(2 * this.stride - 0.64) * this.gait;
        const stable = (1 - g.prone) * (1 - g.check);
        g.lean -= stable * 0.134 * this.lagX;
        g.balance += stable * 0.147 * this.lagZ;
        g.nod += stable * 0.057 * this.lagX;
        g.follow += stable * 0.091 * this.lagZ;
    }

    loadPose(radio: boolean): Matrix4 {
        const { lagX, lagZ, torsion, heave, gesture: g } = this;
        const weight = (radio ? 0.91 : 0.72) * (1 - 0.84 * g.prone);
        const roll = (0.094 * lagZ + 0.041 * g.swing * this.gait) * weight;
        const pitch = (0.119 * lagX + 0.048 * heave - 0.083 * g.pull) * weight;
        const twist = (0.164 * torsion + 0.061 * lagZ) * weight;
        const lift = (0.019 * heave - 0.011 * g.pull + 0.007 * g.breath) * weight;
        this.harness.place(-0.12, 0.79, 0, 0, roll, pitch, twist, lift);
        return this.harness.matrix;
    }

    update(view: View, i: number, heights: Heights, impulses: Impulses, shot: number, pace: number, rate: number): void {
        const { scene, units } = view;
        const cell = scene.map.cell;
        const id = view.next.units.id[i]!;
        const seconds = view.time / scene.ticksPerSecond;
        const x = units.x[i]! / cell;
        const z = units.y[i]! / cell;
        this.trace(view, view.next, view.alpha, i, pace);
        const { contacts } = this;
        contacts.sample(view, i, this.heading);
        impulses.sample(id, x, z, this.heading, 0);
        impulses.signals.sample(id, this.heading);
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
        const recoil = pulse(shot, 0.039 + 0.014 * seed, 0.057, 0.176 + 0.069 * hash(id, 587));
        const attend = still * Math.max(impulses.attend * (1 - ready * 0.49), impulses.contact) * (1 - water);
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
        const exertion = impulses.strain(id);
        const brace = ease(0.24 + 0.57 * posture + 0.38 * hash(id, 482) + 0.18 * exertion - 0.48 * contacts.front);
        const kneel = watch * brace * (0.23 + 0.77 * ease((caution - 0.18) / 0.47));
        g.prone = still * (1 - water) * (caution > 0.697 ? impulses.prone : 0);
        g.crouch = still * Math.max(attend, restKnee * (1 - ready), kneel, ease(danger));
        g.crouch *= (1 - g.prone) * (1 - 0.88 * water);
        const stagger = ease((Math.abs(impulses.catchZ) - 0.14) * 1.75) * ease((hash(id, 352) - 0.28) * 3.1);
        g.crouch *= 1 - 0.77 * stagger * (1 - g.check) * (1 - g.prone) * (1 - water);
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
        const anticipation = this.ahead * (1 - turn * turn) * (1 - 0.63 * danger);
        g.follow += 0.211 * turn + 0.235 * anticipation + 0.23 * impulses.side + 0.125 * g.wave;
        g.look += 0.178 * turn + 0.447 * anticipation - 0.315 * g.listen - impulses.side * 0.41;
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
        this.plant(view.scene, id, view.alpha, view.time, width, c, s, pace);
        g.slope = incline(heights, x, z, c, s);
        const rise = ease(Math.abs(g.slope) * 2.72);
        g.clearance = Math.max(water, rise, 0.61 * contacts.close);
        const freeArm = (1 - ready) * (1 - danger) * (1 - g.check) * (1 - g.prone);
        g.swing = Math.sin(this.stride - 0.31);
        const balance = (1 - 0.65 * ready) * (1 - 0.73 * danger) * (1 - g.check);
        if (water > 0) this.crossing(id, seconds, water, balance, ground);
        const runner = ease((hash(id, 416) - 0.41) * 4.78);
        g.sprint = runner * ease((this.gait - 0.42) * 1.78) * (1 - water) * freeArm;
        g.lower -= g.sprint * (0.312 - 0.087 * g.swing);
        g.follow += 0.149 * g.sprint * g.swing;
        g.lean -= g.sprint * 0.057;
        g.lean -= 0.27 * g.slope;
        this.inertia(scene.ticksPerSecond, cell, view.alpha, c, s, seed, impulses);
        const stabilize = turn * turn * (1 - g.prone) * (1 - g.check);
        g.follow += (0.12 * turn - g.follow) * 0.68 * stabilize;
        g.look += (0.19 * turn - g.look) * 0.57 * stabilize;
        const pressure = ready * still * (1 - water) * (1 - attend) * (1 - danger) * (1 - g.prone);
        if (pressure > 0) this.shift(id, seconds, pressure, exertion, recoil, breath);
        this.regain(id, impulses, ready, water);
        this.shelter(id, impulses, water, ready);
        this.stepOver(impulses.bodies, x, z, c, s);
        if (impulses.companion && attend > 0) this.checkOn(impulses.companion, still * (1 - water), danger, ready, impulses.contact, c, s, view);
        this.partGrass(heights, id, c, s, ready, danger);
        this.support(g, seed);
        this.pivot(g);
        g.lower += water * (0.19 + 0.18 * hash(id, 673));
        g.look = clamp(g.look, 1.31);
        g.nod = clamp(g.nod, 0.66);
        g.follow = clamp(g.follow, 0.91);
        g.lean = clamp(g.lean, 0.89);
    }

    private partGrass(heights: Heights, id: number, c: number, s: number, ready: number, danger: number): void {
        const g = this.gesture;
        if (this.gait < 0.14 || !heights.growth) return;
        const x = g.centerX + 0.23 * s;
        const z = g.centerZ - 0.23 * c;
        const front = grassHeight(heights, x + 0.49 * c, z + 0.49 * s);
        const center = grassHeight(heights, x, z);
        const back = grassHeight(heights, x - 0.42 * c, z - 0.42 * s);
        const height = Math.max(center, 0.82 * front, 0.71 * back);
        if (height < 0.167) return;
        const step = ease((this.gait - 0.14) / 0.61);
        const free = Math.max(0, 1 - Math.max(g.guard, g.check, g.touch, g.urge, g.prone, g.counter, danger, ready));
        const habit = hash(id, 515);
        const dense = ease((height - 0.167) / 0.318) * step;
        g.clearance = Math.max(g.clearance, dense * (0.44 + 0.47 * habit));
        g.nod -= 0.108 * dense * free;
        g.balance += 0.092 * dense * free * (1 - habit);
        const space = 1 - 0.8 * this.contacts.close * ease(-this.contacts.side * 2);
        const reach = ease((habit + 0.43 * center - 0.22) * 2.13);
        g.brush = dense * free * space * reach;
        g.part = ease(0.51 + 0.69 * (back - front) + 0.16 * Math.sin(0.5 * this.stride - 0.73));
        g.sprint *= 1 - g.brush;
        g.wade *= 1 - g.brush;
        g.follow += (0.149 - 0.32 * g.part) * g.brush;
        g.lean -= 0.072 * g.brush;
        g.draw += 0.046 * g.brush;
    }

    private crossing(id: number, seconds: number, water: number, free: number, ground: number): void {
        const { gesture: g, contacts, gait } = this;
        const depth = ease((LEVEL.water - ground + 0.04) / 0.53);
        const footing = ease(1.84 * Math.abs(g.slope));
        const cautious = hash(id, 127);
        const time = seconds / (1.91 + hash(id, 673)) + hash(id, 761) * 13;
        const u = time - Math.floor(time);
        const probe = pulse(u, 0.18, 0.28, 0.61);
        const check = pulse(u - 0.14, 0.19, 0.33, 0.52);
        const step = ease(gait * 1.72);
        const brace = Math.max(footing * 0.87, 0.57 * probe, Math.abs(this.turn) * 0.68);
        const space = 1 - 0.72 * ease(-contacts.side * 1.6) * contacts.close;
        const reach = ease((cautious + 0.37 * brace + 0.13 * depth - 0.43) * 2.68);
        g.wade = water * free * space * step * reach;
        g.sweepWater = 0.43 * Math.sin(time * 2 * Math.PI) + 0.57 * Math.sin(this.stride - 0.89);
        const weight = water * free;
        const peer = contacts.glance * (1 - check) * (0.31 + 0.59 * hash(id, 761));
        const drag = Math.cos(this.stride - 0.36) * gait * depth;
        g.look += weight * (peer - 0.15 * this.turn);
        g.nod -= weight * (0.34 * check + 0.14 * footing);
        g.follow += weight * (0.34 * peer + 0.17 * g.wade - 0.08 * drag);
        g.balance += weight * (0.072 * drag - 0.086 * this.turn) + 0.116 * g.wade * g.sweepWater;
        g.lean += water * (0.041 + 0.128 * depth + 0.056 * drag - 0.093 * check);
        g.draw += weight * (0.054 * (1 - reach) + 0.048 * contacts.close);
        g.lower += weight * depth * (0.31 * (1 - reach) + 0.067 * drag);
        g.brace += weight * (0.031 * footing - 0.034 * depth);
    }

    private shift(id: number, seconds: number, weight: number, exertion: number, recoil: number, breath: number): void {
        const { gesture: g, contacts } = this;
        const pace = 2.64 + 1.91 * hash(id, 821);
        const turn = seconds / pace + 7 * hash(id, 212);
        const count = Math.floor(turn);
        const t = turn - count;
        const side = hash(id, count + 971) > 0.5 ? 1 : -1;
        const easeOff = pulse(t, 0.197, 0.28, 0.53) * exertion;
        const glance = pulse(t - 0.077, 0.081, 0.164, 0.266) * exertion * contacts.company;
        const next = pulse(t - 0.149, 0.093, 0.176, 0.314) * exertion;
        const offset = 0.86 * contacts.side + 0.18 * g.lead + 0.49 * side * easeOff;
        const shrug = (0.046 * breath - 0.121 * easeOff) * exertion;
        const brace = 0.096 * easeOff + 0.093 * hash(id, 117) + 0.053 * contacts.front;
        const glanceSide = 0.83 * contacts.side + 0.32 * side;
        g.lean += (shrug - brace - 0.038 * recoil) * weight;
        g.brace += (0.047 * easeOff + 0.025 * exertion + 0.018 * offset * offset) * weight;
        g.load += (0.038 * easeOff + 0.03 * contacts.front - 0.041 * recoil) * weight;
        g.balance += 0.218 * offset * weight;
        g.follow += (0.143 * offset - 0.195 * glanceSide * next) * weight;
        g.look -= (0.87 * glanceSide * glance + 0.12 * offset) * weight;
        g.nod += (0.11 * glance - 0.17 * easeOff + 0.051 * breath) * weight;
        g.lower -= (0.094 * easeOff + 0.024 * breath) * weight;
        g.draw += 0.033 * Math.abs(offset) * weight;
    }

    private shelter(id: number, impulses: Impulses, water: number, ready: number): void {
        const g = this.gesture;
        const free = (1 - g.prone) * (1 - g.check) * (1 - water);
        const arms = free * (1 - g.listen) * (1 - g.wave) * (1 - g.adjust) * (1 - g.recover);
        const low = free * impulses.shelter * (0.26 + 0.74 * ease(hash(id, 427) * 1.68));
        const retreat = impulses.turnAway * free;
        const glance = free * impulses.lookBack * (1 - 0.55 * ready) * (1 - impulses.shield);
        const signal = impulses.signals;
        g.urge = arms * this.contacts.company * signal.call * (1 - g.guard);
        const reply = free * (1 - g.urge) * (1 - g.guard) * (1 - 0.44 * ready);
        const attention = Math.max(0.9 * g.urge, 0.73 * signal.reply * reply);
        g.nod -= 0.39 * signal.nod * reply;
        g.brace += 0.046 * signal.nod * reply;
        g.sweep = signal.sweep;
        g.guard = Math.max(g.guard, impulses.shield * arms);
        g.counter *= 1 - Math.max(g.guard, g.urge);
        g.sprint *= 1 - 0.54 * low;
        g.lean -= low * (0.236 + 0.162 * this.gait);
        g.brace += low * (0.062 + 0.034 * this.gait);
        g.balance += 0.133 * retreat - 0.09 * g.guard;
        g.nod -= 0.193 * low - 0.134 * g.urge;
        g.follow += 0.22 * retreat + 0.21 * glance;
        g.look += 0.43 * retreat + 0.73 * glance;
        g.follow += (0.36 * signal.face - g.follow) * attention * 0.76;
        g.look += (1.067 * signal.face - g.look) * attention;
        g.lower -= 0.39 * low + 0.19 * g.urge;
        g.draw += 0.046 * low;
    }

    private regain(id: number, impulses: Impulses, ready: number, water: number): void {
        const g = this.gesture;
        const available = (1 - g.check) * (1 - g.prone) * (1 - water);
        const loose = available * (1 - ready * 0.78) * (1 - g.listen) * (1 - g.wave);
        const reach = ease((hash(id, 352) - 0.28) * 3.1);
        const step = Math.hypot(impulses.catchX, impulses.catchZ);
        const brake = this.braking * this.gait * available;
        const slip = this.gait * Math.max(0.76 * this.counterbalance, 0.32 * this.lagZ ** 2 + 0.61 * this.turn ** 2);
        g.brace += brake * (0.081 + 0.044 * reach);
        g.draw += brake * 0.046;
        g.nod -= brake * 0.097;
        g.balance -= brake * 0.19 * this.turn;
        g.step *= 1 - 0.37 * brake;
        g.counter = loose * reach * Math.max(step, slip);
        g.guard *= 1 - 0.97 * g.counter;
        const anchored = available * ease(1 - this.gait * 3.3) * (1 - g.crouch) * (1 - Math.abs(this.turn));
        g.catchSide = Math.tanh(3.7 * (impulses.catchZ + 0.56 * g.lead * impulses.catchX));
        g.catchStep = anchored * step;
        g.catchLift = anchored * impulses.catchLift;
        g.catchForward = anchored * impulses.catchX;
        g.brace += 0.057 * impulses.settle * available;
        g.balance += (0.135 * impulses.catchZ - 0.124 * g.counter) * available;
        g.lean -= 0.15 * g.counter + 0.076 * available * impulses.settle;
        g.follow += 0.14 * g.counter + 0.17 * impulses.glanceAfter * loose;
        g.look += 0.83 * impulses.glanceAfter * loose;
        g.nod -= 0.16 * g.counter;
        g.lower -= 0.22 * g.counter;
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
            if (!u || i < 0 || !visibleUnit(u, i, scene, perspective)) break;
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
        const y = g.support(x, z, floor);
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
            if (t >= 1 || Math.abs(angle) < 0.026) continue;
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

    grip(): number {
        return ease((0.225 - this.exertion) / 0.11) * ease((0.618 - Math.abs(this.turn)) / 0.223) * ease((0.16 - this.moving) / 0.113);
    }

    private checkOn(body: Fall, still: number, danger: number, ready: number, assist: number, c: number, s: number, view: View): void {
        const g = this.gesture;
        const weight = still * assist * body.contact * (1 - ease((danger - 0.42) * 2.02)) * (1 - g.prone);
        body.nearSide(g.centerX, g.centerZ, g.target);
        const dx = g.target.x - g.centerX;
        const dz = g.target.z - g.centerZ;
        const front = dx * c + dz * s;
        const side = dz * c - dx * s;
        const distance = Math.hypot(front, side);
        const focus = weight * ease((1.98 - distance) / 0.82) * ease((front + 0.58) / 0.75);
        const turn = Math.atan2(-side, Math.max(0.136, front));
        g.look += (turn * 0.54 - g.look) * focus;
        g.nod += (-0.56 - g.nod) * focus;
        g.follow += (0.69 * turn - g.follow) * focus;
        const angle = Math.atan2(-side, Math.max(0.074, front));
        const reachable = ease((angle + 1.43) / 0.74) * ease((2.27 - angle) / 0.74);
        const { cell } = view.scene.map;
        const past = Math.min(2, this.samples - 1);
        const next = Math.min(past + 1, this.samples - 1);
        const px = this.pathX[past]! * view.alpha + this.pathX[next]! * (1 - view.alpha);
        const pz = this.pathZ[past]! * view.alpha + this.pathZ[next]! * (1 - view.alpha);
        const previous = Math.hypot(g.target.x - px / cell, g.target.z - pz / cell);
        const reach = focus * ease((0.97 - Math.max(distance, previous)) / 0.36) * reachable;
        const bend = focus * (1 - 0.72 * ready);
        const stable = ease((0.37 - this.exertion) / 0.24) * ease((0.89 - Math.abs(this.turn)) / 0.54) * ease((0.39 - this.moving) / 0.32);
        const available = ease((front + 0.21) * 4.48) * ease(distance / 0.18);
        const contact = Math.min(ease(reach * 1.26), assist, stable) * available * ease(1 - g.prone / 0.09);
        const effort = body.hoist;
        g.touch = contact;
        g.guard *= 1 - contact;
        g.urge *= 1 - contact;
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
        const watch = ready * ease(1.64 * focus);
        const glance = watch * (0.61 + ease(effort * 12) * 0.39);
        g.lower += (0.139 + 1.48 * g.reach - g.lower) * watch;
        g.nod += (0.128 + g.reach - g.nod) * glance;
        g.look -= (g.look + g.follow * 0.71) * glance;
        g.load += Math.min(0.144, front * 0.26) * reach * assist;
        g.load += (clamp((distance - 0.37) * 0.61, 0.147) - g.load - 0.26 * effort) * contact;
    }

    private stepOver(bodies: Fall[], x: number, z: number, c: number, s: number): void {
        const g = this.gesture;
        let lift = 0;
        let glance = 0;
        let nod = 0;
        let weight = 0;
        for (const fall of bodies) {
            const dx = fall.center.x - x;
            const dz = fall.center.z - z;
            const r2 = dx * dx + dz * dz;
            if (r2 >= 1.59 ** 2) continue;
            g.obstacles.push(fall);
            const cross = ease((1.59 - Math.sqrt(r2)) / 0.93) * fall.contact;
            const front = ease(0.68 + (dx * c + dz * s) * 0.74);
            lift = Math.max(lift, cross);
            nod = Math.max(nod, cross * front);
            glance += (dz * c - dx * s) * cross;
            weight += cross;
        }
        if (!weight) return;
        glance /= Math.max(1, weight);
        g.clearance = Math.max(g.clearance, 1.54 * lift);
        g.nod -= 0.326 * nod;
        g.look -= 0.54 * glance;
        g.lower += 0.194 * lift * this.gait;
        g.balance -= 0.149 * glance * this.gait;
    }
}
