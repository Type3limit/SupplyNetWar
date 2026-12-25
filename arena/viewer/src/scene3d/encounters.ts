import { isSoldier } from "../scene.js";
import { findIndex } from "../frame.js";
import { visibleUnit, type View } from "../renderer.js";
import type { Frame } from "../schema.js";
import { ease, pulse } from "./motion.js";
import { hash } from "./heights.js";

const RANGE = 4.6;
const ROW = 4096;
const HISTORY = 4;
const RESPONSE = [0, 0.17, 0.38, 0.32, 0.13, 0];

export function idleCycle(id: number, seconds: number): number {
    return seconds / (5.7 + hash(id, 371) * 4.3) + 13 * hash(id, 856);
}

function busy(view: View, frame: Frame, id: number): boolean {
    for (let k = 0; k < 22 && k <= frame.tick; k++) {
        const old = k === 0 ? frame : view.frame(frame.tick - k);
        if (!old || old.shots.shooter.includes(id)) return true;
    }
    return false;
}

interface Reaction {
    lookX: number;
    lookZ: number;
    leanX: number;
    leanZ: number;
    close: number;
    company: number;
    nearX: number;
    nearZ: number;
    faceX: number;
    faceZ: number;
    heard: number;
    nod: number;
}

class NeighborGrid {
    private readonly buckets = new Map<number, number>();
    private readonly links: number[] = [];
    private readonly vx: number[] = [];
    private readonly vz: number[] = [];
    private readonly responses: Reaction[] = [];
    private readonly speakers: number[] = [];
    private readonly phases: number[] = [];
    private frame: Frame | undefined;
    private perspective = -1;

    index(view: View, frame: Frame): void {
        const { scene, perspective } = view;
        if (this.frame === frame && this.perspective === perspective) return;
        this.frame = frame;
        this.perspective = perspective;
        this.buckets.clear();
        this.speakers.length = 0;
        const u = frame.units;
        const cell = scene.map.cell;
        const prev = frame.tick >= HISTORY ? view.frame(frame.tick - HISTORY)?.units : undefined;
        const scale = scene.ticksPerSecond / (cell * HISTORY);
        let j = 0;
        for (let i = 0; i < u.rows; i++) {
            if (!visibleUnit(u, i, scene, perspective)) continue;
            const x = u.x[i]!;
            const z = u.y[i]!;
            const key = Math.floor(x / (cell * RANGE)) + ROW * Math.floor(z / (cell * RANGE));
            this.links[i] = this.buckets.get(key) ?? -1;
            this.buckets.set(key, i);
            const entry = this.responses[i] ??= {
                lookX: 0, lookZ: 0, leanX: 0, leanZ: 0, close: 0, company: 0, nearX: 0, nearZ: 0,
                faceX: 0, faceZ: 0, heard: 0, nod: 0,
            };
            entry.faceX = entry.faceZ = entry.heard = entry.nod = 0;
            entry.close = -1;
            this.vx[i] = this.vz[i] = 0;
            if (!prev) continue;
            const id = u.id[i]!;
            while (j < prev.rows && prev.id[j]! < id) j++;
            if (prev.id[j] !== id || !visibleUnit(prev, j, scene, perspective)) continue;
            this.vx[i] = (x - prev.x[j]!) * scale;
            this.vz[i] = (z - prev.y[j]!) * scale;
            if (!isSoldier(scene.unit_kinds[u.kind[i]!]) || Math.abs(this.vx[i]!) + Math.abs(this.vz[i]!) > 1.12) continue;
            const cycle = idleCycle(id, frame.tick / scene.ticksPerSecond);
            const t = cycle - Math.floor(cycle);
            if (t <= 0.11 || t >= 0.423 || hash(id, Math.floor(cycle) + 936) >= 0.31) continue;
            if (busy(view, frame, id)) continue;
            this.speakers.push(i);
            this.phases[i] = t;
        }
        for (const i of this.speakers) this.signal(view, frame, i);
    }

    closest(view: View, frame: Frame, i: number): number {
        const { scene } = view;
        const { units: u } = frame;
        const cell = scene.map.cell;
        const x = u.x[i]! / cell;
        const z = u.y[i]! / cell;
        const bin = Math.floor(x / RANGE) + ROW * Math.floor(z / RANGE);
        const team = scene.teamOf.get(u.owner[i]!);
        let best = RANGE * RANGE;
        let other = -1;
        for (let row = bin - ROW; row <= bin + ROW; row += ROW) {
            for (let key = row - 1; key <= row + 1; key++) {
                for (let j = this.buckets.get(key) ?? -1; j >= 0; j = this.links[j]!) {
                    if (j === i || !isSoldier(scene.unit_kinds[u.kind[j]!]) || scene.teamOf.get(u.owner[j]!) !== team) continue;
                    const r2 = (u.x[j]! / cell - x) ** 2 + (u.y[j]! / cell - z) ** 2;
                    if (r2 < 0.04 || r2 >= best) continue;
                    other = j;
                    best = r2;
                }
            }
        }
        return other;
    }

    private signal(view: View, frame: Frame, i: number): void {
        const other = this.closest(view, frame, i);
        if (other === -1) return;
        const u = frame.units;
        const cell = view.scene.map.cell;
        const x = u.x[i]! / cell;
        const z = u.y[i]! / cell;
        const distance = Math.hypot(u.x[other]! / cell - x, u.y[other]! / cell - z);
        const dx = (u.x[other]! / cell - x) / distance;
        const dz = (u.y[other]! / cell - z) / distance;
        const t = this.phases[i]!;
        const weight = ease((RANGE - distance) / 2.4);
        const sender = this.responses[i]!;
        const receiver = this.responses[other]!;
        const address = weight * ease((t - 0.11) * 16) * ease((0.35 - t) * 15);
        sender.faceX += address * dx;
        sender.faceZ += address * dz;
        const lag = 0.19 + 0.04 * hash(u.id[other]!, 612);
        const answer = weight * ease((t - lag) * 16) * ease((0.423 - t) * 14);
        receiver.faceX -= answer * dx;
        receiver.faceZ -= answer * dz;
        receiver.heard = Math.max(receiver.heard, answer);
        const nod = (t - lag - 0.061) * 20;
        receiver.nod = Math.max(receiver.nod, answer * ease(2 * nod) * ease(2 - 2 * nod));
    }

    sample(view: View, frame: Frame, i: number): Reaction {
        this.index(view, frame);
        const out = this.responses[i]!;
        if (out.close >= 0) return out;
        const { scene } = view;
        const u = frame.units;
        const cell = scene.map.cell;
        const x = u.x[i]! / cell;
        const z = u.y[i]! / cell;
        const bin = Math.floor(x / RANGE) + ROW * Math.floor(z / RANGE);
        const team = scene.teamOf.get(u.owner[i]!);
        out.lookX = out.lookZ = out.leanX = out.leanZ = out.close = out.company = out.nearX = out.nearZ = 0;
        for (let r = bin - ROW; r <= bin + ROW; r += ROW) {
            for (let key = r - 1; key <= r + 1; key++) {
                for (let j = this.buckets.get(key) ?? -1; j >= 0; j = this.links[j]!) {
                    if (i === j) continue;
                    const dx = u.x[j]! / cell - x;
                    const dz = u.y[j]! / cell - z;
                    const r2 = dx * dx + dz * dz;
                    if (r2 > RANGE * RANGE || r2 < 0.0001) continue;
                    const distance = Math.sqrt(r2);
                    const weight = ease((RANGE - distance) / 2.4);
                    if (scene.teamOf.get(u.owner[j]!) === team) {
                        out.company = Math.max(out.company, weight);
                        const crowd = ease((2.47 - distance) / 1.68) / distance;
                        out.nearX += dx * crowd;
                        out.nearZ += dz * crowd;
                    }
                    const vx = this.vx[j]! - this.vx[i]!;
                    const vz = this.vz[j]! - this.vz[i]!;
                    const speed2 = vx * vx + vz * vz;
                    if (speed2 < 0.09) continue;
                    const vehicle = !isSoldier(scene.unit_kinds[u.kind[j]!]);
                    const rel = ease((Math.sqrt(speed2) - 0.3) / 4.2);
                    const approaching = -(vx * dx + vz * dz) / speed2;
                    const t = Math.min(0.27, Math.max(0, approaching));
                    const pass = Math.hypot(dx + vx * t, dz + vz * t);
                    const near = ease(((vehicle ? 3.57 : 2.78) - pass) / 1.76);
                    const strength = near * weight * rel;
                    const look = weight * rel * (vehicle ? 1.1 : 0.56) / distance;
                    out.lookX += look * dx;
                    out.lookZ += look * dz;
                    out.leanX += dx * strength / distance;
                    out.leanZ += dz * strength / distance;
                    out.close += strength;
                }
            }
        }
        return out;
    }
}

interface Pair {
    from: number;
    to: number;
}

interface Cue {
    call: number;
    reply: number;
    nod: number;
    sweep: number;
    calls: number;
    x: number;
    z: number;
    weight: number;
}

export class Signals {
    private readonly grid = new NeighborGrid();
    private history = new WeakMap<Frame, Pair[]>();
    private perspective = -1;
    private readonly current = new Map<number, Cue>();
    face = 0;
    call = 0;
    reply = 0;
    sweep = 0;
    nod = 0;

    reset(): void {
        this.current.clear();
    }

    private pairs(view: View, frame: Frame): Pair[] {
        const { scene, perspective } = view;
        if (perspective !== this.perspective) {
            this.history = new WeakMap();
            this.perspective = perspective;
        }
        const stored = this.history.get(frame);
        if (stored) return stored;
        const pairs: Pair[] = [];
        this.grid.index(view, frame);
        const u = frame.units;
        for (let i = 0; i < u.rows; i++) {
            if (!isSoldier(scene.unit_kinds[u.kind[i]!]) || hash(u.id[i]!, 907) <= 0.72) continue;
            if (!visibleUnit(u, i, scene, perspective)) continue;
            const other = this.grid.closest(view, frame, i);
            if (other >= 0) pairs.push({ from: i, to: other });
        }
        this.history.set(frame, pairs);
        return pairs;
    }

    warn(view: View, frame: Frame, x: number, z: number, age: number, radius: number, force: number, target: number): void {
        const u = frame.units;
        const { cell } = view.scene.map;
        for (const { from, to } of this.pairs(view, frame)) {
            const id = u.id[from]!;
            const other = u.id[to]!;
            if (target === id) continue;
            const distance = Math.hypot(u.x[from]! / cell - x, u.y[from]! / cell - z);
            if (distance >= radius) continue;
            const start = 0.163 + 0.192 * hash(id, 798) + 0.009 * distance + 0.21 * hash(id, 808);
            const t = age - start;
            if (t < 0 || t > 1.09) continue;
            const dx = (u.x[to]! - u.x[from]!) / cell;
            const dz = (u.y[to]! - u.y[from]!) / cell;
            const span = Math.hypot(dx, dz);
            const weight = force * ease((radius - distance) / (0.76 * radius)) * ease((RANGE - span) / 2.57) * ease(span / 0.49);
            const call = weight * pulse(t, 0.22, 0.58, 0.914);
            const lag = t - 0.174 - 0.137 * hash(other, 510);
            const answer = weight * pulse(lag, 0.181, 0.444, 0.764);
            const nod = answer * ease((lag - 0.136) / 0.135) * ease((0.487 - lag) / 0.18);
            this.offer(id, dx / span, dz / span, call, ease((t - 0.207) / 0.358), 0, 0);
            this.offer(other, -dx / span, -dz / span, 0, 0, answer, nod);
        }
    }

    private offer(id: number, x: number, z: number, call: number, sweep: number, reply: number, nod: number): void {
        const weight = (call + reply) ** 3;
        if (!weight) return;
        let cue = this.current.get(id);
        if (!cue) {
            cue = { call: 0, reply: 0, nod: 0, sweep: 0, calls: 0, x: 0, z: 0, weight: 0 };
            this.current.set(id, cue);
        }
        cue.call = Math.max(cue.call, call);
        cue.reply = Math.max(cue.reply, reply);
        cue.nod = Math.max(cue.nod, nod);
        cue.sweep += sweep * weight;
        if (call) cue.calls += weight;
        cue.x += x * weight;
        cue.z += z * weight;
        cue.weight += weight;
    }

    sample(id: number, heading: number): void {
        this.face = this.call = this.reply = this.sweep = this.nod = 0;
        const cue = this.current.get(id);
        if (!cue) return;
        const side = cue.x * Math.sin(heading) - cue.z * Math.cos(heading);
        this.face = Math.tanh(1.35 * side / cue.weight);
        this.call = cue.call;
        this.sweep = cue.calls ? cue.sweep / cue.calls : 0;
        this.reply = cue.reply;
        this.nod = cue.nod;
    }
}

export class Encounters {
    private readonly grids = Array.from({ length: RESPONSE.length - 1 }, () => new NeighborGrid());
    glance = 0;
    avoid = 0;
    close = 0;
    company = 0;
    front = 0;
    side = 0;
    face = 0;
    answer = 0;
    nod = 0;

    sample(view: View, i: number, heading: number): void {
        const { scene, perspective, alpha } = view;
        const id = view.next.units.id[i]!;
        const c = Math.cos(heading);
        const s = Math.sin(heading);
        this.glance = this.avoid = this.close = this.company = 0;
        this.face = this.answer = this.nod = this.front = this.side = 0;
        for (let k = 0; k < this.grids.length && k <= view.tick; k++) {
            const frame = k === 0 ? view.next : view.frame(view.tick - k);
            if (!frame) break;
            const u = frame.units;
            const j = u.id[i] === id ? i : findIndex(u.id, u.rows, id);
            if (j < 0 || !visibleUnit(u, j, scene, perspective)) break;
            const grid = this.grids[frame.tick % this.grids.length]!;
            const a = grid.sample(view, frame, j);
            const weight = RESPONSE[k + 1]! * alpha + RESPONSE[k]! * (1 - alpha);
            this.glance += Math.tanh(a.lookX * s - a.lookZ * c) * weight;
            this.avoid += Math.tanh((a.leanZ * c - a.leanX * s) * 1.13) * weight;
            this.close += Math.tanh(0.83 * a.close) * weight;
            this.company += a.company * weight;
            this.front += Math.tanh(a.nearX * c + a.nearZ * s) * weight;
            this.side += Math.tanh(a.nearZ * c - a.nearX * s) * weight;
            this.face += Math.tanh(1.65 * (a.faceX * s - a.faceZ * c)) * weight;
            this.answer += a.heard * weight;
            this.nod += a.nod * weight;
        }
    }
}
