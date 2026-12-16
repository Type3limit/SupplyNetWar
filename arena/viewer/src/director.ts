import { clampCamera, type Camera } from "./camera.js";
import type { Hotspot } from "./messages.js";

// Why: 数值取自《引擎实现说明》8.7 的自动导播：看显示时刻前 2 秒到后 3 秒的热点，24 格以内归成一群，晚于显示时刻的每晚 1 秒打八折。
const BEFORE_SECONDS = 2;
const AFTER_SECONDS = 3;
const WINDOW_TICKS = 20;
const CLUSTER_CELLS = 24;
const LATE_DISCOUNT = 0.8;
const KEEP_FRACTION = 0.6;
const MARGIN_CELLS = 20;
const MIN_SPAN_CELLS = 48;
const QUIET_SECONDS = 4;
const EASE_SECONDS = 0.6;

export interface Cluster {
    x: number;
    y: number;
    score: number;
    radius: number;
}

export interface Stage {
    extent: number;
    cell: number;
    ticksPerSecond: number;
    aspect: number;
    cinematic: boolean;
}

function firstFrom(hotspots: readonly Hotspot[], tick: number): number {
    let low = 0;
    let high = hotspots.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (hotspots[middle]!.tick < tick) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    return low;
}

export function clusters(hotspots: readonly Hotspot[], time: number, stage: Stage): Cluster[] {
    const from = time - BEFORE_SECONDS * stage.ticksPerSecond - WINDOW_TICKS;
    const until = time + AFTER_SECONDS * stage.ticksPerSecond;
    const weighted: { x: number; y: number; score: number }[] = [];
    for (let index = firstFrom(hotspots, from); index < hotspots.length && hotspots[index]!.tick <= until; index += 1) {
        const hotspot = hotspots[index]!;
        const late = Math.max(0, (hotspot.tick + WINDOW_TICKS / 2 - time) / stage.ticksPerSecond);
        weighted.push({ x: hotspot.x, y: hotspot.y, score: hotspot.score * LATE_DISCOUNT ** late });
    }
    weighted.sort((a, b) => b.score - a.score);
    const reach = CLUSTER_CELLS * stage.cell;
    const groups: { x: number; y: number; score: number; members: { x: number; y: number }[] }[] = [];
    for (const hotspot of weighted) {
        const group = groups.find((candidate) => Math.hypot(candidate.x - hotspot.x, candidate.y - hotspot.y) <= reach);
        if (group === undefined) {
            groups.push({ x: hotspot.x, y: hotspot.y, score: hotspot.score, members: [hotspot] });
            continue;
        }
        const total = group.score + hotspot.score;
        group.x += ((hotspot.x - group.x) * hotspot.score) / total;
        group.y += ((hotspot.y - group.y) * hotspot.score) / total;
        group.score = total;
        group.members.push(hotspot);
    }
    return groups.map((group) => ({
        x: group.x,
        y: group.y,
        score: group.score,
        radius: Math.max(0, ...group.members.map((member) => Math.hypot(member.x - group.x, member.y - group.y))),
    }));
}

export class Director {
    enabled = false;
    following: Cluster | undefined;
    private quiet = 0;
    private lastTime: number | undefined;

    setEnabled(enabled: boolean): void {
        this.enabled = enabled;
        this.following = undefined;
        this.quiet = 0;
        this.lastTime = undefined;
    }

    private choose(found: readonly Cluster[], stage: Stage): Cluster | undefined {
        const best = found.reduce<Cluster | undefined>((top, cluster) => (top === undefined || cluster.score > top.score ? cluster : top), undefined);
        const previous = this.following;
        if (best === undefined || previous === undefined) {
            return best;
        }
        const current = found.find((cluster) => Math.hypot(cluster.x - previous.x, cluster.y - previous.y) <= CLUSTER_CELLS * stage.cell);
        return current !== undefined && current.score >= KEEP_FRACTION * best.score ? current : best;
    }

    step(camera: Camera, hotspots: readonly Hotspot[], time: number, seconds: number, stage: Stage): Camera {
        const chosen = this.choose(clusters(hotspots, time, stage), stage);
        const advanced = this.lastTime === undefined ? 0 : Math.max(time - this.lastTime, 0);
        this.lastTime = time;
        this.quiet = chosen === undefined ? this.quiet + advanced : 0;
        this.following = chosen ?? this.following;
        const wide = Math.max(1, stage.aspect);
        let goal: Camera;
        if (chosen !== undefined) {
            const span = Math.max(MIN_SPAN_CELLS * stage.cell, 2 * (chosen.radius + MARGIN_CELLS * stage.cell)) * wide;
            const detail = Math.max(31 * stage.cell, 2.6 * chosen.radius + 16 * stage.cell);
            goal = { x: chosen.x, y: chosen.y, span: stage.cinematic ? detail : span };
        } else if (!stage.cinematic && this.quiet >= QUIET_SECONDS * stage.ticksPerSecond) {
            goal = { x: stage.extent / 2, y: stage.extent / 2, span: stage.extent * wide * 1.04 };
        } else {
            return camera;
        }
        const k = 1 - Math.exp(-Math.max(seconds, 0) / EASE_SECONDS);
        const span = Math.exp(Math.log(camera.span) + (Math.log(goal.span) - Math.log(camera.span)) * k);
        return clampCamera({ x: camera.x + (goal.x - camera.x) * k, y: camera.y + (goal.y - camera.y) * k, span }, stage.extent, stage.cell, stage.cinematic);
    }
}
