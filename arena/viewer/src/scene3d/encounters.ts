import { findIndex } from "../frame.js";
import { visibleTo, type View } from "../renderer.js";
import type { Frame } from "../schema.js";
import { hash } from "./heights.js";

const RANGE = 4.6;
const ROW = 4096;
const HISTORY = 4;
const RESPONSE = [0, 0.17, 0.38, 0.32, 0.13, 0];

function ease(t: number): number {
    const x = Math.max(0, Math.min(t, 1));
    return x * x * (3 - 2 * x);
}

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

    private index(view: View, frame: Frame): void {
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
            if (!visibleTo(u.seen[i]!, u.owner[i]!, scene, perspective)) continue;
            const x = u.x[i]!;
            const z = u.y[i]!;
            const key = Math.floor(x / (cell * RANGE)) + ROW * Math.floor(z / (cell * RANGE));
            this.links[i] = this.buckets.get(key) ?? -1;
            this.buckets.set(key, i);
            const entry = this.responses[i] ??= {
                lookX: 0, lookZ: 0, leanX: 0, leanZ: 0, close: 0, company: 0,
                faceX: 0, faceZ: 0, heard: 0, nod: 0,
            };
            entry.faceX = entry.faceZ = entry.heard = entry.nod = 0;
            entry.close = -1;
            this.vx[i] = this.vz[i] = 0;
            if (!prev) continue;
            const id = u.id[i]!;
            while (j < prev.rows && prev.id[j]! < id) j++;
            if (prev.id[j] !== id || !visibleTo(prev.seen[j]!, prev.owner[j]!, scene, perspective)) continue;
            this.vx[i] = (x - prev.x[j]!) * scale;
            this.vz[i] = (z - prev.y[j]!) * scale;
            if (scene.unit_kinds[u.kind[i]!] !== "infantry" || Math.abs(this.vx[i]!) + Math.abs(this.vz[i]!) > 1.12) continue;
            const cycle = idleCycle(id, frame.tick / scene.ticksPerSecond);
            const t = cycle - Math.floor(cycle);
            if (t <= 0.11 || t >= 0.423 || hash(id, Math.floor(cycle) + 936) >= 0.31) continue;
            if (busy(view, frame, id)) continue;
            this.speakers.push(i);
            this.phases[i] = t;
        }
        for (const i of this.speakers) this.signal(view, frame, i);
    }

    private signal(view: View, frame: Frame, i: number): void {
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
                    if (j === i || scene.unit_kinds[u.kind[j]!] !== "infantry" || scene.teamOf.get(u.owner[j]!) !== team) continue;
                    const r2 = (u.x[j]! / cell - x) ** 2 + (u.y[j]! / cell - z) ** 2;
                    if (r2 < 0.04 || r2 >= best) continue;
                    other = j;
                    best = r2;
                }
            }
        }
        if (other === -1) return;
        const distance = Math.sqrt(best);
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
        out.lookX = out.lookZ = out.leanX = out.leanZ = out.close = out.company = 0;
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
                    if (scene.teamOf.get(u.owner[j]!) === team) out.company = Math.max(out.company, weight);
                    const vx = this.vx[j]! - this.vx[i]!;
                    const vz = this.vz[j]! - this.vz[i]!;
                    const speed2 = vx * vx + vz * vz;
                    if (speed2 < 0.09) continue;
                    const vehicle = scene.unit_kinds[u.kind[j]!] !== "infantry";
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

export class Encounters {
    private readonly grids = Array.from({ length: RESPONSE.length - 1 }, () => new NeighborGrid());
    glance = 0;
    avoid = 0;
    close = 0;
    company = 0;
    face = 0;
    answer = 0;
    nod = 0;

    sample(view: View, i: number, heading: number): void {
        const { scene, perspective, alpha } = view;
        const id = view.next.units.id[i]!;
        const c = Math.cos(heading);
        const s = Math.sin(heading);
        this.glance = this.avoid = this.close = this.company = 0;
        this.face = this.answer = this.nod = 0;
        for (let k = 0; k < this.grids.length && k <= view.tick; k++) {
            const frame = k === 0 ? view.next : view.frame(view.tick - k);
            if (!frame) break;
            const u = frame.units;
            const j = u.id[i] === id ? i : findIndex(u.id, u.rows, id);
            if (j < 0 || !visibleTo(u.seen[j]!, u.owner[j]!, scene, perspective)) break;
            const grid = this.grids[frame.tick % this.grids.length]!;
            const a = grid.sample(view, frame, j);
            const weight = RESPONSE[k + 1]! * alpha + RESPONSE[k]! * (1 - alpha);
            this.glance += Math.tanh(a.lookX * s - a.lookZ * c) * weight;
            this.avoid += Math.tanh((a.leanZ * c - a.leanX * s) * 1.13) * weight;
            this.close += Math.tanh(0.83 * a.close) * weight;
            this.company += a.company * weight;
            this.face += Math.tanh(1.65 * (a.faceX * s - a.faceZ * c)) * weight;
            this.answer += a.heard * weight;
            this.nod += a.nod * weight;
        }
    }
}
