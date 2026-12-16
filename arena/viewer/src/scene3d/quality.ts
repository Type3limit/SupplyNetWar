import type { Quality } from "../renderer.js";

export type Tier = "high" | "medium" | "low";

export interface TierSettings {
    shadowMap: number;
    maxRatio: number;
    decalSize: number;
    bloom: boolean;
    grass: boolean;
    detail: boolean;
}

// Why: 数值取自《引擎实现说明》8.9 的画质分档。
export const TIERS: Record<Tier, TierSettings> = {
    high: { shadowMap: 2048, maxRatio: 2, decalSize: 2048, bloom: true, grass: true, detail: true },
    medium: { shadowMap: 1024, maxRatio: 1.5, decalSize: 2048, bloom: true, grass: true, detail: true },
    low: { shadowMap: 0, maxRatio: 1, decalSize: 1024, bloom: false, grass: false, detail: false },
};

const WARMUP_MS = 2000;
const WINDOW_MS = 2000;
const SLOW_INTERVAL_MS = 20;
const GAP_MS = 1000;
const LOWER: Record<Tier, Tier> = { high: "medium", medium: "low", low: "low" };

// Why: 自动模式只降不升，避免在两档之间来回切换；启用后的头 2 秒在编译着色器、取画面数据，不计入。
// Why: 取帧间隔的中位数，偶尔一帧编译着色器的卡顿不触发降档，没有显卡加速、每帧几百毫秒的机器也能降下来。
export class Governor {
    tier: Tier;
    private readonly automatic: boolean;
    private readonly intervals: number[] = [];
    private last: number | undefined;
    private started: number | undefined;
    private since = 0;

    constructor(quality: Quality) {
        this.automatic = quality === "auto";
        this.tier = quality === "auto" ? "high" : quality;
    }

    get settings(): TierSettings {
        return TIERS[this.tier];
    }

    sample(now: number): boolean {
        const last = this.last;
        this.last = now;
        this.started ??= now;
        if (!this.automatic || this.tier === "low" || last === undefined || now - this.started < WARMUP_MS) {
            return false;
        }
        const interval = now - last;
        if (interval > GAP_MS) {
            this.intervals.length = 0;
            return false;
        }
        if (this.intervals.length === 0) {
            this.since = last;
        }
        this.intervals.push(interval);
        if (now - this.since < WINDOW_MS) {
            return false;
        }
        const sorted = this.intervals.sort((a, b) => a - b);
        const slow = sorted[sorted.length >> 1]! > SLOW_INTERVAL_MS;
        this.intervals.length = 0;
        if (slow) {
            this.tier = LOWER[this.tier];
        }
        return slow;
    }
}
