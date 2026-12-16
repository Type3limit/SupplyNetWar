import { MathUtils, Vector3 } from "three";
import { findIndex } from "../frame.js";
import { emptyMotion, interpolateUnits } from "../interpolate.js";
import { eachRecent, pointVisible, visibleTo, type View } from "../renderer.js";
import { CODES, type Frame } from "../schema.js";
import { Figure, pose, type Pose } from "./actors.js";
import { Impulses, InfantryMotion } from "./behavior.js";
import { groundAt, hash, type Heights } from "./heights.js";
import { ARCS, collectReactions } from "./impacts.js";
import type { Model } from "./parts.js";
import { Fall } from "./ragdoll.js";
import { cadence, shoulderWidth, stature, swayOf } from "./stride.js";

const CAPACITY = 64;

export class Downed {
    private readonly recent = new Map<number, { tick: number; body: Fall }>();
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
        const stored = this.recent.get(id);
        if (stored?.tick === frame.tick) return stored.body;
        const body = this.begin(view, frame, row, heights, model);
        if (this.recent.size >= CAPACITY) this.recent.delete(this.recent.keys().next().value!);
        this.recent.set(id, { tick: frame.tick, body });
        return body;
    }

    assist(view: View, body: Fall, impulses: Impulses, heights: Heights, elapsed: number): void {
        const lift = MathUtils.smoothstep(elapsed - body.landed, 0.24, 0.57) * (1 - MathUtils.smoothstep(elapsed, 1.15, 1.51));
        if (lift <= 0) return;
        const id = impulses.helper(body.id);
        if (!id || impulses.alert(id) > 0.63) return;
        const { scene, next, perspective } = view;
        const i = findIndex(next.units.id, next.units.rows, id);
        if (i < 0 || !visibleTo(next.units.seen[i]!, next.units.owner[i]!, scene, perspective)) return;
        const anchor = Math.round(view.time - elapsed * scene.ticksPerSecond);
        const past = view.frame(anchor + Math.floor((body.landed + 0.21) * scene.ticksPerSecond))?.units;
        const j = past ? findIndex(past.id, past.rows, id) : -1;
        if (!past || j < 0 || !visibleTo(past.seen[j]!, past.owner[j]!, scene, perspective)) return;
        const prior = Math.hypot(view.units.x[i]! - past.x[j]!, view.units.y[i]! - past.y[j]!) / scene.map.cell;
        const held = 1 - MathUtils.smoothstep(prior, 0.282, 0.437);
        if (held <= 0) return;
        const where = this.stance;
        const speed = scene.rules.units.infantry?.speed ?? 0;
        where.width = shoulderWidth(id);
        const rate = cadence(speed / scene.map.cell, where.width);
        this.motion.update(view, i, heights, impulses, Infinity, speed, rate);
        const g = this.motion.gesture;
        if (g.touch <= 0.54 || impulses.companion !== body) return;
        where.x = g.centerX;
        where.z = g.centerZ;
        where.y = g.ground;
        where.rise = g.rise;
        where.yaw = -this.motion.heading;
        where.gait = this.motion.gait;
        where.stride = this.motion.stride;
        where.sway = swayOf(id, view.time / scene.ticksPerSecond);
        where.gesture = g;
        this.partner.place(where);
        this.partner.palm(this.hand);
        const contact = 1 - MathUtils.smoothstep(this.hand.distanceTo(g.target), 0.036, 0.088);
        const grip = contact * this.motion.grip() * MathUtils.smoothstep(g.touch, 0.54, 0.96);
        if (grip > 0) body.support(g.target, where.x, where.z, grip * lift * held);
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
        let vx = 0;
        let vz = 0;
        if (next && u && index >= 0 && visibleTo(u.seen[index]!, u.owner[index]!, scene, perspective)) {
            this.units = interpolateUnits(previous, next, 1, this.units);
            this.before(start, { ...view, tick, time: tick, next, previous, units: this.units, alpha: 1 }, index, heights);
            const j = old ? findIndex(old.id, old.rows, id) : -1;
            if (old && j >= 0 && visibleTo(old.seen[j]!, old.owner[j]!, scene, perspective)) {
                vx = (u.x[index]! - old.x[j]!) / cell * scene.ticksPerSecond;
                vz = (u.y[index]! - old.y[j]!) / cell * scene.ticksPerSecond;
            }
        }
        let force = 0.27;
        let angle = hash(id, 492) * 6.283;
        const at = { ...view, next: frame };
        for (let i = 0; i < shots.rows; i++) {
            if (shots.target[i] !== id || !pointVisible(at, shots.from_x[i]!, shots.from_y[i]!)) continue;
            const structure = shots.class[i] === CODES.class.structure;
            const kind = (structure ? scene.structure_kinds : scene.unit_kinds)[shots.kind[i]!]!;
            const strength = ARCS.has(kind) ? 1.34 : structure || kind === "heavy" ? 0.84 : 0.32;
            if (strength < force) continue;
            force = strength;
            angle = Math.atan2(z - shots.from_y[i]! / cell, x - shots.from_x[i]! / cell);
        }
        return new Fall(model, start, heights, id, vx, vz, angle, force);
    }

    private before(start: Pose, view: View, index: number, heights: Heights): void {
        const id = view.next.units.id[index]!;
        const speed = view.scene.rules.units.infantry?.speed ?? 0;
        const rate = cadence(speed / view.scene.map.cell, start.width);
        let shot = Infinity;
        this.impulses.reset();
        eachRecent(view, 38, (frame, age) => {
            collectReactions(this.impulses, frame, view, age);
            for (let i = 0; i < frame.shots.rows; i++) {
                if (frame.shots.shooter[i] === id) shot = age / view.scene.ticksPerSecond;
            }
        });
        this.motion.update(view, index, heights, this.impulses, shot, speed, rate);
        start.yaw = -this.motion.heading;
        start.gesture = this.motion.gesture;
        start.gait = this.motion.gait;
        start.stride = this.motion.stride;
        const seconds = view.time / view.scene.ticksPerSecond;
        start.sway = swayOf(id, seconds);
    }
}
