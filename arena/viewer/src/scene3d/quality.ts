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
    high: { shadowMap: 4096, maxRatio: 2, decalSize: 2048, bloom: true, grass: true, detail: true },
    medium: { shadowMap: 1024, maxRatio: 1.5, decalSize: 2048, bloom: true, grass: true, detail: true },
    low: { shadowMap: 0, maxRatio: 1, decalSize: 1024, bloom: false, grass: false, detail: false },
};

const WARMUP_MS = 2000;
const WINDOW_MS = 2000;
const SLOW_FRAMES = 1.2;
const GAP_MS = 1000;
const FRAME_MS = 1000 / 60;
const LONGEST_FRAME_MS = 1000 / 48;
const REFRESH_FRAMES = 30;
const MIN_PIXELS = 1600 * 900;
const SCALES = [1, 0.88, 0.76, 0.66, 0.57];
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
    private drawn = 0;
    private elapsed = 0;
    private frames = 0;
    private late = 0;
    private stable = 0;
    private level = 0;
    private refresh = LONGEST_FRAME_MS;
    private smooth = 0;
    private run = 0;

    constructor(quality: Quality) {
        this.automatic = quality === "auto";
        this.tier = quality === "auto" ? "high" : quality;
    }

    get settings(): TierSettings {
        return TIERS[this.tier];
    }

    // Why: 刷新率不到 60 Hz 的屏幕上每帧本来就隔得久，照 60 Hz 判断会一直降下去，画面变糊却不会变快。
    private get frame(): number {
        return Math.max(FRAME_MS, this.refresh);
    }

    // 屏幕的刷新间隔取各段连续 30 帧平均值里最短的。
    private measure(interval: number): void {
        this.run += interval;
        this.smooth += 1;
        if (this.smooth < REFRESH_FRAMES) return;
        this.refresh = Math.min(this.refresh, this.run / REFRESH_FRAMES);
        this.run = this.smooth = 0;
    }

    // 暂停、跳转和视口改变时的重绘间隔不反映连续播放的负载。
    resolution(now: number, pixels: number, continuous: boolean): number {
        if (!this.automatic || this.tier === "low" || pixels <= MIN_PIXELS) return 1;
        const interval = now - this.drawn;
        this.drawn = continuous ? now : 0;
        if (!continuous || this.started === undefined || now - this.started < WARMUP_MS || interval > 160) {
            this.elapsed = this.frames = this.late = this.stable = 0;
        } else {
            this.elapsed += Math.min(2 * this.frame, interval);
            this.frames++;
            if (interval > this.frame * 1.1) this.late++;
            if (this.elapsed >= 720) this.adjustResolution();
        }
        return this.level === 0 ? 1 : Math.max(SCALES[this.level]!, Math.sqrt(MIN_PIXELS / pixels));
    }

    private adjustResolution(): void {
        const average = this.elapsed / this.frames;
        const late = this.late / this.frames;
        const busy = average > this.frame * 1.035 || (average > this.frame * 0.84 && late > 0.17);
        if (busy) {
            const drop = average > this.frame * 1.25 || late > 0.44 ? 2 : 1;
            this.level = Math.min(SCALES.length - 1, this.level + drop);
            this.stable = 0;
        } else if (this.level > 0 && late < 0.04) {
            this.stable += this.elapsed;
            if (this.stable > (average < 12.8 ? 3400 : 13500)) {
                this.level--;
                this.stable = 0;
            }
        } else {
            this.stable = 0;
        }
        this.elapsed = this.frames = this.late = 0;
    }

    sample(now: number): boolean {
        const last = this.last;
        this.last = now;
        this.started ??= now;
        if (last !== undefined) this.measure(now - last);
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
        const slow = sorted[sorted.length >> 1]! > this.frame * SLOW_FRAMES;
        this.intervals.length = 0;
        if (slow) {
            this.tier = LOWER[this.tier];
        }
        return slow;
    }
}
