import { isSoldier } from "../scene.js";
import { Vector3 } from "three";
import { findIndex } from "../frame.js";
import { emptyMotion, interpolateUnits } from "../interpolate.js";
import { eachRecent, pointVisible, visibleUnit, type View } from "../renderer.js";
import { CODES, type Frame } from "../schema.js";
import { Figure, pose, type Pose } from "./actors.js";
import { Impulses, InfantryMotion } from "./behavior.js";
import { groundAt, hash, submerged, type Heights } from "./heights.js";
import { ARCS, ARC_FLIGHT_TICKS, collectReactions, killFlight, REST_TICKS } from "./impacts.js";
import { ease, pulse } from "./motion.js";
import type { Model } from "./parts.js";
import { Fall } from "./ragdoll.js";
import { seasonOf } from "./surface.js";
import { cadence, shoulderWidth, stature, swayOf } from "./stride.js";

const CAPACITY = 64;
const RELEASE_END = 1.94;

class Handhold {
    private readonly weights = [0];
    private duration = 0;
    private velocity = 0;
    private released = false;

    constructor(readonly id: number, readonly x: number, readonly z: number, readonly start: number,
        readonly delay: number, readonly release: number) {}

    reach(view: View, i: number): number {
        const t = (view.time - this.start) / view.scene.ticksPerSecond - this.delay;
        const distance = Math.hypot(view.units.x[i]! - this.x, view.units.y[i]! - this.z) / view.scene.map.cell;
        return ease((0.84 - distance) / 0.77) * pulse(t, 0.39, this.release, RELEASE_END);
    }

    get next(): number {
        return this.start + this.weights.length;
    }

    get free(): boolean {
        return this.released && this.weights[this.weights.length - 1] === 0;
    }

    advance(contact: number, hz: number): void {
        const last = this.weights[this.weights.length - 1]!;
        this.duration = contact > 0 ? this.duration + 1 / hz : 0;
        const t = this.weights.length / hz - this.delay;
        if (t >= RELEASE_END || (!contact && (last > 0 || t > 0.94))) this.released = true;
        const lift = contact * pulse(t - 0.417, 0.38, this.release - 0.28, this.release + 0.25);
        const goal = this.released ? 0 : lift * ease((this.duration - 0.077) / 0.21);
        this.velocity = Math.max(this.velocity - 8.6 / (0.17 * hz), Math.min(3.8, (goal - last) * hz));
        this.weights.push(Math.max(0, last + this.velocity / hz));
    }

    at(time: number): number {
        const n = time - this.start;
        const i = Math.floor(n);
        const a = this.weights[i] ?? 0;
        return a + ((this.weights[i + 1] ?? 0) - a) * (n - i);
    }
}

export class Downed {
    private readonly holds = new WeakMap<Fall, Handhold | null>();
    private readonly recent = new Map<number, { tick: number; impact: number; until: number; body: Fall }>();
    private perspective = -1;
    private readonly motion = new InfantryMotion();
    private readonly impulses = new Impulses();
    private units = emptyMotion();
    private readonly partner = new Figure();
    private readonly stance = pose();
    private readonly hand = new Vector3();

    at(view: View, frame: Frame, row: number, heights: Heights, model: Model): Fall {
        if (this.perspective !== view.perspective) {
            this.recent.clear();
            this.perspective = view.perspective;
        }
        const id = frame.events.id[row]!;
        let stored = this.recent.get(id);
        if (stored?.tick !== frame.tick) {
            const impact = frame.tick + killFlight(view.scene, frame, id);
            const body = this.begin(view, frame, row, heights, model);
            if (this.recent.size >= CAPACITY) this.recent.delete(this.recent.keys().next().value!);
            stored = { tick: frame.tick, impact, until: frame.tick - 1, body };
            this.recent.set(id, stored);
        }
        while (stored.until < view.tick) {
            const next = view.frame(++stored.until);
            if (next && (next.shots.rows || next.events.rows)) this.shocks(view, next, stored.body, stored.impact);
        }
        return stored.body;
    }

    private shocks(view: View, frame: Frame, body: Fall, impact: number): void {
        const { scene } = view;
        const { shots, events } = frame;
        const { cell } = scene.map;
        const hz = scene.ticksPerSecond;
        const at = view.perspective ? { ...view, next: frame } : view;
        for (let i = 0; i < events.rows; i++) {
            if (events.what[i] !== CODES.what.vanished) continue;
            const structure = events.class[i] === CODES.class.structure;
            const kind = (structure ? scene.structure_kinds : scene.unit_kinds)[events.kind[i]!]!;
            if (isSoldier(kind) || kind === "tree" || (structure && !events.value[i])) continue;
            if (!pointVisible(at, events.x[i]!, events.y[i]!)) continue;
            const time = (frame.tick + killFlight(scene, frame, events.id[i]!) - impact) / hz;
            body.disturb(time, events.x[i]! / cell, events.y[i]! / cell, structure ? 7.4 : 5.1);
        }
        for (let i = 0; i < shots.rows; i++) {
            const structure = shots.class[i] === CODES.class.structure;
            const kind = (structure ? scene.structure_kinds : scene.unit_kinds)[shots.kind[i]!]!;
            if (!ARCS.has(kind) || !pointVisible(at, shots.to_x[i]!, shots.to_y[i]!)) continue;
            const time = (frame.tick + ARC_FLIGHT_TICKS - impact) / hz;
            body.disturb(time, shots.to_x[i]! / cell, shots.to_y[i]! / cell, 3.86);
        }
    }

    place(view: View, frame: Frame, row: number, heights: Heights, model: Model, impulses: Impulses, elapsed: number, sink: number): Fall {
        const body = this.at(view, frame, row, heights, model);
        body.sample(elapsed, sink);
        if (body.contact > 0) {
            impulses.bodies.push(body);
            this.assist(view, body, impulses, heights, elapsed);
        }
        return body;
    }

    private helper(view: View, body: Fall, past: Frame["units"], at: number, start: number, bodies: Fall[]): number {
        const { scene, perspective } = view;
        const { cell } = scene.map;
        const team = scene.teamOf.get(body.owner);
        const anchor = this.hand;
        body.centerAt(at, anchor);
        let best = 1.19 ** 2;
        let other = -1;
        for (let j = 0; j < past.rows; j++) {
            if (!isSoldier(scene.unit_kinds[past.kind[j]!]) || scene.teamOf.get(past.owner[j]!) !== team) continue;
            if (!visibleUnit(past, j, scene, perspective)) continue;
            const dx = anchor.x - past.x[j]! / cell;
            const dz = anchor.z - past.y[j]! / cell;
            const distance = dx * dx + dz * dz;
            if (distance > best) continue;
            const occupied = bodies.some(other => {
                const prior = this.holds.get(other);
                return prior && prior.id === past.id[j] && start < prior.start + (prior.delay + RELEASE_END) * scene.ticksPerSecond;
            });
            if (occupied) continue;
            const facing = Math.atan2(past.dir_y[j]!, past.dir_x[j]!);
            const side = facing - Math.atan2(dz, dx);
            const score = distance + 0.36 * (1 - Math.cos(side - 0.38));
            if (score >= best) continue;
            best = score;
            other = j;
        }
        return other;
    }

    private hold(view: View, body: Fall, start: number, at: number, bodies: Fall[]): Handhold | null {
        const prior = this.holds.get(body);
        if (prior !== undefined) return prior;
        const past = view.frame(start)?.units;
        if (!past) return null;
        const j = this.helper(view, body, past, at, start, bodies);
        const id = past.id[j];
        const hold = id === undefined ? null : new Handhold(id, past.x[j]!, past.y[j]!, start,
            0.19 * hash(body.id, 823), 1.03 + 0.33 * hash(id, 294));
        this.holds.set(body, hold);
        return hold;
    }

    private assist(view: View, body: Fall, impulses: Impulses, heights: Heights, elapsed: number): void {
        const { scene, next, perspective } = view;
        const hz = scene.ticksPerSecond;
        const impact = Math.round(view.time - elapsed * hz);
        const start = impact + Math.ceil((body.landed + 0.11) * hz);
        if (view.time <= start || submerged(heights, body.landing.x, body.landing.z)) return;
        const hold = this.hold(view, body, start, (start - impact) / hz, impulses.bodies);
        if (!hold || view.time > start + 2.41 * hz) return;
        const i = findIndex(next.units.id, next.units.rows, hold.id);
        if (i >= 0 && visibleUnit(next.units, i, scene, perspective)) {
            const weight = hold.reach(view, i);
            if (weight && !impulses.offer(hold.id, body, weight)) return;
        }
        // 双人动作按回放时钟求解，连续播放和跳转都从同一个接触点开始。
        const nextTick = hold.next;
        while (!hold.free && hold.next <= view.tick) {
            hold.advance(this.contact(view, body, hold, heights, impact), hz);
        }
        if (nextTick !== hold.next) body.sample(elapsed, 0);
        const lift = hold.at(view.time);
        if (lift <= 0) return;
        const x = hold.x / scene.map.cell;
        const z = hold.z / scene.map.cell;
        body.nearSide(x, z, this.hand);
        body.support(this.hand, x, z, lift);
    }

    private contact(current: View, body: Fall, hold: Handhold, heights: Heights, impact: number): number {
        const { scene, perspective } = current;
        const tick = hold.next;
        const next = current.frame(tick);
        if (!next) return 0;
        const id = hold.id;
        const i = findIndex(next.units.id, next.units.rows, id);
        if (i < 0 || !visibleUnit(next.units, i, scene, perspective)) return 0;
        const previous = current.frame(tick - 1);
        this.units = interpolateUnits(previous, next, 1, this.units);
        const view = { ...current, tick, time: tick, next, previous, units: this.units, alpha: 1 };
        const weight = hold.reach(view, i);
        if (weight < 0.74) return 0;
        const impulses = this.impulses;
        const where = this.stance;
        where.width = shoulderWidth(id);
        body.sample((tick - impact) / scene.ticksPerSecond, 0);
        this.before(where, view, i, heights, body, weight);
        const g = this.motion.gesture;
        if (g.touch < 0.84 || this.motion.grip() < 0.8) return 0;
        this.partner.place(where);
        this.partner.palm(this.hand);
        const pressure = ease((0.051 - this.hand.distanceTo(g.target)) / 0.031);
        return pressure * (1 - 0.27 * impulses.alert(id)) * (0.84 + 0.16 * hash(id, 796));
    }

    private begin(view: View, frame: Frame, row: number, heights: Heights, model: Model): Fall {
        const { scene, perspective } = view;
        const cell = scene.map.cell;
        const { events, shots } = frame;
        const id = events.id[row]!;
        const x = events.x[row]! / cell;
        const z = events.y[row]! / cell;
        const start = pose();
        start.x = x;
        start.z = z;
        start.y = groundAt(heights, x, z);
        start.width = shoulderWidth(id);
        start.rise = stature(id);
        const tick = frame.tick - 1;
        const next = view.frame(tick);
        const previous = view.frame(tick - 1);
        const u = next?.units;
        const old = previous?.units;
        const index = u ? findIndex(u.id, u.rows, id) : -1;
        let prior: Vector3[] | null = null;
        const alpha = 2 / 3;
        const span = (1 - alpha) / scene.ticksPerSecond;
        if (next && u && index >= 0 && visibleUnit(u, index, scene, perspective)) {
            const j = old ? findIndex(old.id, old.rows, id) : -1;
            if (old && j >= 0 && visibleUnit(old, j, scene, perspective)) {
                this.units = interpolateUnits(previous, next, alpha, this.units);
                this.before(start, { ...view, tick, time: tick - 1 + alpha, next, previous, units: this.units, alpha }, index, heights, null, 0);
                prior = Fall.jointsAt(model, start);
            }
            this.units = interpolateUnits(previous, next, 1, this.units);
            this.before(start, { ...view, tick, time: tick, next, previous, units: this.units, alpha: 1 }, index, heights, null, 0);
        }
        let force = 0.27;
        let angle = hash(id, 492) * 6.283;
        const at = { ...view, next: frame };
        for (let i = 0; i < shots.rows; i++) {
            if (shots.target[i] !== id || !pointVisible(at, shots.from_x[i]!, shots.from_y[i]!)) continue;
            const structure = shots.class[i] === CODES.class.structure;
            const kind = (structure ? scene.structure_kinds : scene.unit_kinds)[shots.kind[i]!]!;
            const strength = ARCS.has(kind) ? 1.34 : structure || kind === "heavy" || kind === "destroyer" ? 0.84 : 0.32;
            if (strength < force) continue;
            force = strength;
            angle = Math.atan2(z - shots.from_y[i]! / cell, x - shots.from_x[i]! / cell);
        }
        const delay = killFlight(scene, frame, id) / scene.ticksPerSecond;
        const lifetime = REST_TICKS / scene.ticksPerSecond;
        return new Fall(model, start, heights, id, events.owner[row]!, { prior, span, delay, lifetime }, angle, force, seasonOf(scene.setup.seed) === "winter");
    }

    private before(start: Pose, view: View, index: number, heights: Heights, body: Fall | null, weight: number): void {
        const id = view.next.units.id[index]!;
        const speed = view.scene.rules.units[view.scene.unit_kinds[view.next.units.kind[index]!]!]?.speed ?? 0;
        const rate = cadence(speed / view.scene.map.cell, start.width);
        let shot = Infinity;
        this.impulses.reset();
        eachRecent(view, 38, (frame, age) => {
            collectReactions(this.impulses, frame, view, age);
            for (let i = 0; i < frame.shots.rows; i++) {
                if (frame.shots.shooter[i] === id) shot = age / view.scene.ticksPerSecond;
            }
        });
        if (body) {
            this.impulses.bodies.push(body);
            this.impulses.offer(id, body, weight);
        }
        this.motion.update(view, index, heights, this.impulses, shot, speed, rate);
        start.x = this.motion.gesture.centerX;
        start.z = this.motion.gesture.centerZ;
        start.y = this.motion.gesture.ground;
        start.yaw = -this.motion.heading;
        start.gesture = this.motion.gesture;
        start.gait = this.motion.gait;
        start.stride = this.motion.stride;
        const seconds = view.time / view.scene.ticksPerSecond;
        start.sway = swayOf(id, seconds);
    }
}
