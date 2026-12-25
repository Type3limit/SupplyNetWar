import { isSoldier } from "../scene.js";
import { pointVisible, visibleUnit, type View } from "../renderer.js";
import type { Scene } from "../scene.js";
import { CODES, type Frame } from "../schema.js";
import { findIndex } from "../frame.js";
import { Signals } from "./encounters.js";
import { hash } from "./heights.js";
import { ease, pulse } from "./motion.js";
import type { Fall } from "./ragdoll.js";

export const REST_TICKS = 104;
export const SHOT_FLIGHT_TICKS = 2;
export const ARC_FLIGHT_TICKS = 4;
export const ARCS = new Set(["siege", "battery"]);

const RESPONSE_SECONDS = 1.66;

function exposureRadius(force: number): number {
    return 3.5 + 15.6 * force;
}

export class Impulses {
    private count = 0;
    readonly bodies: Fall[] = [];
    private readonly activity = new Map<number, { level: number; effort: number }>();
    private readonly nearby = new Map<number, { x: number; z: number; weight: number; strength: number }>();
    private readonly assistance = new Map<number, { body: Fall; weight: number }>();
    companion: Fall | null = null;
    contact = 0;
    attend = 0;
    glance = 0;
    readonly signals = new Signals();
    private readonly history: (Frame["units"] | undefined)[] = [];
    private view: View | null = null;
    private readonly positions: number[] = [];
    private readonly targets: number[] = [];
    private readonly bearings: number[] = [];
    flinch = 0;
    duck = 0;
    prone = 0;
    side = 0;
    push = 0;
    heave = 0;
    catchX = 0;
    catchZ = 0;
    catchLift = 0;
    settle = 0;
    glanceAfter = 0;
    shelter = 0;
    shield = 0;
    turnAway = 0;
    lookBack = 0;

    reset(): void {
        this.count = 0;
        this.view = null;
        this.history.length = 0;
        this.signals.reset();
        this.bodies.length = 0;
        this.activity.clear();
        this.nearby.clear();
        this.assistance.clear();
    }

    action(id: number, seconds: number): void {
        const amount = pulse(seconds, 0.103, 0.72, 1.13);
        const effort = pulse(seconds - 0.14, 0.33, 1.15, 1.73);
        if (amount + effort <= 0) return;
        const record = this.activity.get(id);
        if (!record) this.activity.set(id, { level: amount, effort });
        else {
            record.level = Math.max(record.level, amount);
            record.effort += effort;
        }
    }

    alert(id: number): number {
        return this.activity.get(id)?.level ?? 0;
    }

    strain(id: number): number {
        return ease(((this.activity.get(id)?.effort ?? 0) - 0.62) / 3.1);
    }

    notice(id: number, x: number, z: number, seconds: number): void {
        const strength = pulse(seconds - 0.114 - 0.124 * hash(id, 237), 0.319, 1.053, 1.626);
        if (!strength) return;
        const weight = strength ** 3;
        const friend = this.nearby.get(id);
        if (!friend) {
            this.nearby.set(id, { x, z, weight, strength });
            return;
        }
        friend.weight += weight;
        friend.x += (x - friend.x) * weight / friend.weight;
        friend.z += (z - friend.z) * weight / friend.weight;
        friend.strength = Math.max(friend.strength, strength);
    }

    add(view: View, x: number, z: number, age: number, force: number, target: number, bearing: number): void {
        if (age < 0 || age >= RESPONSE_SECONDS) return;
        const i = this.count++;
        this.positions[4 * i] = x;
        this.positions[4 * i + 1] = z;
        this.positions[4 * i + 2] = age;
        this.positions[4 * i + 3] = force;
        this.targets[i] = target;
        this.bearings[i] = bearing;
        this.view = view;
        const frame = view.frame(Math.round(view.time - age * view.scene.ticksPerSecond));
        this.history[i] = frame?.units;
        if (force > 0.86 && frame) {
            const tail = ease((RESPONSE_SECONDS - age) / 0.166);
            this.signals.warn(view, frame, x, z, age, exposureRadius(force), force * tail, target);
        }
    }

    offer(id: number, body: Fall, weight: number): boolean {
        if (this.assistance.has(id)) return false;
        this.assistance.set(id, { body, weight });
        return true;
    }

    sample(id: number, x: number, z: number, heading: number, frequency: number): void {
        this.flinch = this.duck = this.prone = this.side = this.push = this.heave = 0;
        this.catchX = this.catchZ = this.catchLift = this.settle = this.glanceAfter = 0;
        this.shelter = this.shield = this.turnAway = this.lookBack = 0;
        this.attend = this.glance = 0;
        const support = this.assistance.get(id);
        this.companion = support?.body ?? null;
        this.contact = support?.weight ?? 0;
        const friend = this.nearby.get(id);
        if (friend) {
            const dx = friend.x - x;
            const dz = friend.z - z;
            const distance = Math.hypot(dx, dz);
            const angle = heading - Math.atan2(dz, dx);
            const strength = friend.strength * ease((4.52 - distance) / 1.8) * ease(distance / 0.391);
            this.glance = Math.sin(angle) * (1.34 - 0.31 * Math.cos(angle)) * strength;
            this.attend = strength * ease((2.75 - distance) / 1.2);
        }
        if (support) {
            const dx = support.body.center.x - x;
            const dz = support.body.center.z - z;
            const turn = (dx * Math.sin(heading) - dz * Math.cos(heading)) / Math.sqrt(dx * dx + dz * dz + 0.045);
            this.glance += (turn - this.glance) * support.weight;
            this.attend = Math.max(this.attend, support.weight);
        }
        const delay = 0.043 + 0.192 * hash(id, 798);
        let weightSum = 0;
        const hold = 0.32 + 0.56 * hash(id, 429);
        const caution = 0.72 + 0.48 * hash(id, 124);
        const descent = 0.351 + 0.103 * hash(id, 385);
        const reaction = 0.156 + 0.085 * hash(id, 342);
        const release = Math.max(hold * 0.74, reaction + 0.105);
        let catchWeight = 0;
        const response = hash(id, 907);
        const delayArm = 0.12 + 0.21 * hash(id, 808);
        const view = this.view;
        const c = Math.cos(heading);
        const s = Math.sin(heading);
        for (let i = 0; i < this.count; i++) {
            const direct = this.targets[i] === id;
            let dx = x - this.positions[i * 4]!;
            let dz = z - this.positions[i * 4 + 1]!;
            const force = this.positions[i * 4 + 3]!;
            const age = this.positions[i * 4 + 2]!;
            const reach = 1.6 + 8.6 * force;
            const radius = force >= 0.6 ? exposureRadius(force) : reach;
            if (!direct && view) {
                if (dx * dx + dz * dz > (radius + 12 * age + 1) ** 2) continue;
                const u = this.history[i];
                const j = u ? findIndex(u.id, u.rows, id) : -1;
                if (!u || j < 0 || !visibleUnit(u, j, view.scene, view.perspective)) continue;
                dx = u.x[j]! / view.scene.map.cell - this.positions[i * 4]!;
                dz = u.y[j]! / view.scene.map.cell - this.positions[i * 4 + 1]!;
            }
            const r2 = dx * dx + dz * dz;
            if (!direct && r2 > radius * radius) continue;
            const r = Math.sqrt(r2);
            const bearing = this.bearings[i]! - heading;
            const across = direct ? Math.sin(bearing) : (dz * c - dx * s) / Math.max(0.72, r);
            const along = direct ? Math.cos(bearing) : (dx * c + dz * s) / Math.max(0.72, r);
            if (frequency > 0) {
                const phase = frequency * Math.max(0, age - (direct ? 0 : r * 0.009));
                const weight = direct ? 0.29 + 0.81 * force : force * ease(1 - r / reach);
                const decay = weight * Math.exp(-0.371 * phase);
                const sway = decay * Math.sin(phase);
                this.push += sway * along;
                this.side += sway * across;
                this.heave += decay * Math.sin(1.35 * phase);
                continue;
            }
            const t = age - (direct ? 0 : delay + 0.009 * r);
            if (t < 0) continue;
            const tail = ease((RESPONSE_SECONDS - age) / 0.166);
            if (force >= 0.6 && !direct) {
                const exposure = tail * ease((radius - r) / (0.76 * radius)) * (0.68 + 0.32 * force);
                const across = (dz * c - dx * s) / Math.max(0.82, r);
                const wind = exposure * pulse(t, 0.19, 0.24 + 0.43 * caution, 0.98 + 0.42 * caution);
                const turn = wind * across;
                this.turnAway -= turn;
                this.shelter = Math.max(this.shelter, wind * (0.61 + 0.53 * caution));
                if (response < 0.41) this.shield = Math.max(this.shield, exposure * pulse(t, 0.16, 0.35, 0.83));
                this.lookBack += across * exposure * pulse(t - 0.22 - delayArm, 0.231, 0.47, 0.991);
            }
            if (!direct && r2 > reach * reach) continue;
            const weight = tail * (direct ? 0.94 : force * ease(1 - r / reach));
            this.duck = Math.max(this.duck, weight * pulse(t, 0.32, hold, hold + 0.532));
            if (weight * caution > 0.306) {
                const depth = ease((weight * caution - 0.306) * 1.61);
                const stay = Math.max(hold, descent + 0.083);
                this.prone = Math.max(this.prone, depth * pulse(t - 0.028, descent, stay, stay + 0.592));
            }
            if (weight > 0.19) {
                const loss = ease((weight - 0.19) * 1.68);
                const set = ease((t - 0.048) / reaction);
                const recover = ease((t - release) / (reaction * 1.38));
                const step = loss * (set - recover);
                this.catchX += step * along;
                this.catchZ += step * across;
                this.catchLift = Math.max(this.catchLift, loss * 4 * (set * (1 - set) + recover * (1 - recover)));
                catchWeight += step;
                this.settle = Math.max(this.settle, loss * pulse(t - reaction, 0.113, 0.139, 0.472));
                this.glanceAfter += across * loss * pulse(t - hold, 0.186, 0.353, 0.745);
            }
            const hit = weight * pulse(t, 0.118, 0.137, 0.463);
            if (hit <= 0) continue;
            this.flinch = Math.max(this.flinch, hit);
            const scale = hit * hit;
            this.side += scale * across;
            this.push += scale * along;
            weightSum += scale;
        }
        if (frequency > 0) {
            this.push = Math.tanh(1.58 * this.push);
            this.side = Math.tanh(1.58 * this.side);
            this.heave = Math.tanh(1.68 * this.heave);
            return;
        }
        const factor = this.flinch / Math.max(weightSum, 0.001);
        this.side *= factor;
        this.push *= factor;
        this.catchX /= Math.max(1, catchWeight);
        this.catchZ /= Math.max(1, catchWeight);
        this.glanceAfter = Math.tanh(this.glanceAfter);
        this.turnAway = Math.tanh(this.turnAway);
        this.shelter = Math.min(1, this.shelter);
        this.lookBack = Math.tanh(this.lookBack);
    }
}

function flightOf(scene: Scene, structure: boolean, kind: number): number {
    const kinds = structure ? scene.structure_kinds : scene.unit_kinds;
    return ARCS.has(kinds[kind] ?? "") ? ARC_FLIGHT_TICKS : SHOT_FLIGHT_TICKS;
}

// Why: 被打死的单位留到最后一发弹丸落地再爆炸，弹道和爆炸的先后对得上。
export function killFlight(scene: Scene, frame: Frame, id: number): number {
    const shots = frame.shots;
    let flight = 0;
    for (let index = 0; index < shots.rows; index += 1) {
        if (shots.target[index] === id) {
            flight = Math.max(flight, flightOf(scene, shots.class[index] === CODES.class.structure, shots.kind[index]!));
        }
    }
    return flight;
}

function witness(frame: Frame, row: number, view: View): number {
    const { events, units } = frame;
    const { scene, perspective } = view;
    const team = scene.teamOf.get(events.owner[row]!);
    let best = 0;
    let distance = (4.52 * scene.map.cell) ** 2;
    for (let i = 0; i < units.rows; i++) {
        if (!isSoldier(scene.unit_kinds[units.kind[i]!])) continue;
        const owner = units.owner[i]!;
        if (scene.teamOf.get(owner) !== team || !visibleUnit(units, i, scene, perspective)) continue;
        const r2 = (events.x[row]! - units.x[i]!) ** 2 + (events.y[row]! - units.y[i]!) ** 2;
        if (r2 >= distance) continue;
        distance = r2;
        best = units.id[i]!;
    }
    return best;
}

export function collectReactions(impulses: Impulses, frame: Frame, view: View, age: number): void {
    const { scene } = view;
    const { cell } = scene.map;
    const { events, shots } = frame;
    for (let i = 0; i < events.rows; i++) {
        if (events.what[i] !== CODES.what.vanished || !pointVisible(view, events.x[i]!, events.y[i]!)) continue;
        const after = (age - killFlight(scene, frame, events.id[i]!)) / scene.ticksPerSecond;
        const small = events.class[i] === CODES.class.unit && isSoldier(scene.unit_kinds[events.kind[i]!]);
        const building = events.class[i] === CODES.class.structure;
        const tree = building && scene.structure_kinds[events.kind[i]!] === "tree";
        const force = tree ? 0.28 : small ? 0.43 : building && events.value[i] === 0 ? 0.64 : 1;
        impulses.add(view, events.x[i]! / cell, events.y[i]! / cell, after, force, events.id[i]!, 0);
        if (small && after > 0.1 && after < 1.9) {
            const observer = witness(frame, i, view);
            if (observer) impulses.notice(observer, events.x[i]! / cell, events.y[i]! / cell, after);
        }
    }
    for (let i = 0; i < shots.rows; i++) {
        if (pointVisible(view, shots.from_x[i]!, shots.from_y[i]!)) impulses.action(shots.shooter[i]!, age / scene.ticksPerSecond);
        if (!pointVisible(view, shots.to_x[i]!, shots.to_y[i]!)) continue;
        const structure = shots.class[i] === CODES.class.structure;
        // 防空车的炮弹打在天上，落点附近的人不会被震到。
        if (!structure && scene.rules.units[scene.unit_kinds[shots.kind[i]!]!]?.air_only) continue;
        const flight = flightOf(scene, structure, shots.kind[i]!);
        const after = (age - flight) / scene.ticksPerSecond;
        const large = flight === ARC_FLIGHT_TICKS;
        const incoming = pointVisible(view, shots.from_x[i]!, shots.from_y[i]!)
            ? Math.atan2(shots.to_y[i]! - shots.from_y[i]!, shots.to_x[i]! - shots.from_x[i]!) : 0;
        impulses.add(view, shots.to_x[i]! / cell, shots.to_y[i]! / cell, after, large ? 0.91 : structure ? 0.44 : 0.24, shots.target[i]!, incoming);
    }
}
