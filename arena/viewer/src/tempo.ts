import type { TimelineState } from "./timeline.js";

const WINDOW_TICKS = 20;
// 自动变速的几档倍速：没有战事时快进，行军、据点和零星交火快一点，打起来回到原速，主基地被攻破和导弹落地时放慢。
const IDLE = 6;
const BRISK = 2.5;
const FALL = 0.5;
// 每秒的开火和阵亡得分到这个数才算打起来，相当于双方七八个单位对射。
const BATTLE = 8;
const OPENING = 6;

// 比赛时刻（tick）和放到那一刻要用的真实秒数互相换算；rate 是那一刻每个真实秒放几个 tick。
export interface Tempo {
    name: string;
    seconds(tick: number): number;
    tick(seconds: number): number;
    rate(tick: number): number;
}

export function steady(speed: number, ticksPerSecond: number): Tempo {
    const rate = speed * ticksPerSecond;
    return { name: String(speed), seconds: (tick) => tick / rate, tick: (seconds) => seconds * rate, rate: () => rate };
}

// Why: 一局有七成时间没有交火，全按原速放很闷。快慢只取决于时间线，跳到哪里都是同一个速度，导播也能照着它排镜头。
export function varied(timeline: TimelineState, lastTick: number, ticksPerSecond: number): Tempo {
    const count = Math.ceil(lastTick / WINDOW_TICKS) + 1;
    const speeds = new Float64Array(count).fill(IDLE);
    const heat = new Float64Array(count + 1);
    const cap = (window: number, speed: number, before: number, after: number): void => {
        for (let k = Math.max(window - before, 0); k <= Math.min(window + after, count - 1); k += 1) speeds[k] = Math.min(speeds[k]!, speed);
    };
    cap(0, 1, 0, OPENING);
    for (const spot of timeline.hotspots) {
        const { kind, owner } = timeline.highlights[spot.highlight]!;
        const window = Math.floor(spot.tick / WINDOW_TICKS);
        if (kind === "fight") heat[window]! += spot.score;
        else if (kind === "launch" || kind === "strike") cap(window, 1, 1, 1);
        else if (kind === "plan" || kind === "ace") cap(window, BRISK, 0, 1);
        else if (kind === "zone" || (kind === "march" && owner !== 0)) cap(window, BRISK, 1, 1);
    }
    for (let k = 0; k < count; k += 1) {
        const around = ((heat[k - 1] ?? 0) + heat[k]! + heat[k + 1]!) / 3;
        if (around >= BATTLE) cap(k, 1, 2, 2);
        else if (heat[k]! > 0) cap(k, BRISK, 2, 1);
    }
    for (const marker of timeline.markers) {
        if (marker.kind === "core" || marker.kind === "strike") cap(Math.floor(marker.tick / WINDOW_TICKS), FALL, 1, 1);
    }
    const rates = speeds.map((speed, k) => ((speeds[k - 1] ?? speed) + 2 * speed + (speeds[k + 1] ?? speed)) * 0.25 * ticksPerSecond);
    const starts = new Float64Array(count);
    for (let k = 1; k < count; k += 1) starts[k] = starts[k - 1]! + WINDOW_TICKS / rates[k - 1]!;
    const windowAt = (tick: number): number => Math.min(Math.max(Math.floor(tick / WINDOW_TICKS), 0), count - 1);
    return {
        name: "auto",
        seconds(tick) {
            const k = windowAt(tick);
            return starts[k]! + (tick - k * WINDOW_TICKS) / rates[k]!;
        },
        tick(seconds) {
            let [low, high] = [0, count - 1];
            while (low < high) {
                const middle = (low + high + 1) >> 1;
                if (starts[middle]! <= seconds) low = middle;
                else high = middle - 1;
            }
            return low * WINDOW_TICKS + (seconds - starts[low]!) * rates[low]!;
        },
        rate: (tick) => rates[windowAt(tick)]!,
    };
}
