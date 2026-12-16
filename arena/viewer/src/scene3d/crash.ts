import { MathUtils } from "three";
import { findIndex } from "../frame.js";
import { visibleTo, type View } from "../renderer.js";
import type { Pose, Tints } from "./actors.js";
import { groundAt, hash, type Heights } from "./heights.js";
import type { Rgb } from "./kit.js";
import { Heading, Pivot, vehicleResponse } from "./motion.js";

function blend(a: Rgb, b: Rgb, t: number): Rgb {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export class Crash {
    private readonly tilt = new Pivot();
    private readonly facing = new Heading();
    slide = 0;
    ground = 0;

    sample(view: View, tick: number, id: number, kind: string, heights: Heights, pose: Pose, seconds: number, sink: number): void {
        const { scene, perspective } = view;
        const wheeled = kind === "truck" || kind === "raider";
        const period = vehicleResponse(id, wheeled);
        let vx = 0;
        let vz = 0;
        let previousX = 0;
        let previousZ = 0;
        this.facing.reset(0, tick - 1, id, 1, period);
        for (let n = 1; n <= 14; n++) {
            const units = view.frame(tick - n)?.units;
            const i = units ? findIndex(units.id, units.rows, id) : -1;
            if (!units || i < 0 || !visibleTo(units.seen[i]!, units.owner[i]!, scene, perspective)) break;
            const angle = Math.atan2(units.dir_y[i]!, units.dir_x[i]!);
            if (n === 1) {
                this.facing.reset(angle, tick - 1, id, 1, period);
                previousX = units.x[i]!;
                previousZ = units.y[i]!;
                continue;
            }
            this.facing.add(angle, n - 1);
            if (n === 2) {
                vx = (previousX - units.x[i]!) / scene.map.cell * scene.ticksPerSecond;
                vz = (previousZ - units.y[i]!) / scene.map.cell * scene.ticksPerSecond;
            }
        }
        const heading = this.facing.finish();
        const mass = wheeled ? 1 : 0.62;
        const t = Math.max(0, seconds);
        const duration = (0.32 + 0.24 * hash(id, 63)) * mass;
        const progress = Math.min(1, t / duration);
        const factor = (1 - (1 - progress) ** 3) * duration / 3;
        const speed = Math.hypot(vx, vz);
        const slide = factor * Math.min(speed, 10);
        const dx = slide * vx / Math.max(0.001, speed);
        const dz = slide * vz / Math.max(0.001, speed);
        const side = hash(id, 77) * 2 - 1;
        const settle = MathUtils.smoothstep(t, 0.03, 0.47);
        const turn = side * (0.14 + 0.16 * slide) - this.facing.rate * 0.092;
        pose.yaw = -heading + turn * (1 - (1 - progress) ** 2);
        const c = Math.cos(pose.yaw);
        const s = Math.sin(pose.yaw);
        pose.x += dx;
        pose.z += dz;
        const { x, z } = pose;
        const ground = this.ground = groundAt(heights, x, z);
        const forward = groundAt(heights, x + c * 0.53, z - s * 0.53);
        const rear = groundAt(heights, x - c * 0.53, z + s * 0.53);
        const left = groundAt(heights, x - s * 0.42, z - c * 0.42);
        const right = groundAt(heights, x + s * 0.42, z + c * 0.42);
        const pitch = MathUtils.clamp(Math.atan((forward - rear) / 1.06), -0.45, 0.45);
        const roll = MathUtils.clamp(Math.atan((left - right) / 0.84), -0.42, 0.42);
        const impact = Math.sin(t * 18.2) * Math.exp(-5.75 * t) * mass;
        const arc = Math.max(0, t * (1.81 * mass - 6.79 * t));
        const bounce = Math.max(0, (t - 0.267) * (0.56 - 5.2 * (t - 0.267))) * mass;
        const lift = MathUtils.clamp((forward + rear + left + right) * 0.25 - ground, -0.078, 0.23);
        pose.y = ground + lift + arc + bounce - 0.098 * settle - sink;
        pose.travel = slide;
        pose.rise = 1 - 0.142 * settle;
        this.tilt.place(x, pose.y + 0.28, z, pose.yaw, roll + side * (0.132 * settle + 0.256 * impact),
            pitch - 0.19 * impact - 0.086 * settle, 0, 0);
        pose.pivot = this.tilt;
        this.slide = slide;
    }

    colors(out: Tints, white: Rgb, team: Rgb, charred: Tints, seconds: number): void {
        const burn = MathUtils.smoothstep(seconds, 0, 0.59);
        out.body = blend(white, charred.body, burn);
        out.team = blend(team, charred.team, burn);
        out.light = charred.light;
    }
}
