import { MathUtils } from "three";
import { courseAt, wrap } from "../course.js";
import { findIndex } from "../frame.js";
import { visibleTo, type View } from "../renderer.js";
import type { Pose, Tints } from "./actors.js";
import { groundAt, hash, type Heights } from "./heights.js";
import type { Rgb } from "./kit.js";
import { Pivot } from "./motion.js";

function blend(a: Rgb, b: Rgb, t: number): Rgb {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const PLUNGE = 12.5;

export class Crash {
    private readonly tilt = new Pivot();
    slide = 0;
    ground = 0;

    // Why: 被打下来的直升机拖着烟打转，桥塌时桥上的车跟着往下掉，落到地面以后才和别的残骸一样。turns 是一路上转几圈。返回落地以后过了多少秒，还在空中时是负数。
    plunge(view: View, tick: number, id: number, heights: Heights, pose: Pose, height: number, turns: number, seconds: number): number {
        const duration = Math.sqrt((2 * height) / PLUNGE);
        const t = MathUtils.clamp(seconds / duration, 0, 1);
        const i = this.seen(view, tick - 1, id);
        const j = this.seen(view, tick - 5, id);
        const last = courseAt(view, tick - 1);
        const earlier = courseAt(view, tick - 5);
        if (turns > 0 && last && earlier && i >= 0 && j >= 0) {
            const carry = (view.scene.ticksPerSecond / (4 * view.scene.map.cell)) * 0.62 * duration * t * (1 - 0.5 * t);
            pose.x += carry * (last.x[i]! - earlier.x[j]!);
            pose.z += carry * (last.y[i]! - earlier.y[j]!);
        }
        this.ground = groundAt(heights, pose.x, pose.z);
        if (seconds >= duration) return seconds - duration;
        const side = hash(id, 77) < 0.5 ? -1 : 1;
        const sway = Math.sin(Math.PI * t);
        const heading = last && i >= 0 ? last.angle[i]! : 0;
        pose.yaw = -heading + side * turns * Math.PI * 2 * t * t;
        pose.y = this.ground + height * (1 - t * t);
        this.tilt.place(pose.x, pose.y + 0.5, pose.z, pose.yaw, side * 0.55 * sway, -0.3 * sway, 0, 0);
        pose.pivot = this.tilt;
        this.slide = 0;
        return seconds - duration;
    }

    sample(view: View, tick: number, id: number, kind: string, heights: Heights, pose: Pose, seconds: number, sink: number): void {
        const { scene } = view;
        const wheeled = kind === "truck" || kind === "raider";
        const i = this.seen(view, tick - 1, id);
        const j = this.seen(view, tick - 2, id);
        const last = courseAt(view, tick - 1);
        const earlier = courseAt(view, tick - 2);
        const heading = last && i >= 0 ? last.angle[i]! : 0;
        const known = last && earlier && i >= 0 && j >= 0;
        const rate = scene.ticksPerSecond / scene.map.cell;
        const vx = known ? (last.x[i]! - earlier.x[j]!) * rate : 0;
        const vz = known ? (last.y[i]! - earlier.y[j]!) * rate : 0;
        const swerve = known ? wrap(heading - earlier.angle[j]!) : 0;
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
        const turn = side * (0.14 + 0.16 * slide) - swerve * 0.64;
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

    private seen(view: View, tick: number, id: number): number {
        const units = view.frame(tick)?.units;
        const i = units ? findIndex(units.id, units.rows, id) : -1;
        return units && i >= 0 && visibleTo(units.seen[i]!, units.owner[i]!, view.scene, view.perspective) ? i : -1;
    }

    colors(out: Tints, white: Rgb, team: Rgb, charred: Tints, seconds: number): void {
        const burn = MathUtils.smoothstep(seconds, 0, 0.59);
        out.body = blend(white, charred.body, burn);
        out.team = blend(team, charred.team, burn * 0.7);
        out.light = charred.light;
        out.burn = burn;
    }
}
