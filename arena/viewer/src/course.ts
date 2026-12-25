import { visibleTo, type View } from "./renderer.js";
import type { Frame } from "./schema.js";

const SETTLE_TICKS = 13;
const LEASH_CELLS = 0.6;
const TANGENT_FROM = 2;
const TANGENT_TICKS = 5;
const ASIDE_FROM = 0.9;
const ASIDE_TO = 1.5;
const ABOUT_ANGLE = 2.6;
const ABOUT_SIDE = 1;
const FULL_TURN = Math.PI * 2;

// 每种车起停和转向各用多少个 tick 过渡（显示时刻前后各这么多）。
const GLIDE: Readonly<Record<string, readonly [number, number]>> = {
    raider: [5, 6],
    scout: [5, 6],
    truck: [6, 7],
    sapper: [6, 7],
    pioneer: [7, 8],
    flak: [7, 8],
    heavy: [8, 9],
    siege: [8, 10],
    destroyer: [7, 9],
    gunship: [8, 9],
};

const GLIDE_TICKS = 9;
export const COURSE_TICKS = SETTLE_TICKS + GLIDE_TICKS;

export interface Course {
    x: Float64Array;
    y: Float64Array;
    angle: Float64Array;
}

export function wrap(angle: number): number {
    return angle - FULL_TURN * Math.round(angle / FULL_TURN);
}

// 从一个朝向转到另一个。Why: 掉头接近半圈时，往哪边转都差不多远；固定从同一侧转过去，来回掉头就是转过去再转回来，不会一直往一边转成原地打转。
function swing(from: number, to: number): number {
    const turn = wrap(to - from);
    if (Math.abs(turn) < ABOUT_ANGLE || Math.cos(from + turn / 2 - ABOUT_SIDE) >= 0) return turn;
    return turn - Math.sign(turn) * FULL_TURN;
}

export function drives(kind: string): boolean {
    return Object.hasOwn(GLIDE, kind);
}

type Level = (view: View, tick: number) => Course | undefined;

// 同一帧画面在不同视角下看到的单位不同，按视角分开缓存。
function cached(compute: Level, complete: (view: View, tick: number) => boolean): Level {
    const cache = new WeakMap<Frame, (Course | undefined)[]>();
    return (view, tick) => {
        const frame = view.frame(tick);
        if (frame === undefined) return undefined;
        let known = cache.get(frame);
        if (known === undefined) cache.set(frame, (known = []));
        const course = known[view.perspective] ?? compute(view, tick);
        if (complete(view, tick)) known[view.perspective] = course;
        return course;
    };
}

function blank(rows: number): Course {
    return { x: new Float64Array(rows), y: new Float64Array(rows), angle: new Float64Array(rows) };
}

const raw = cached(
    (view, tick) => {
        const u = view.frame(tick)!.units;
        const course = blank(u.rows);
        for (let row = 0; row < u.rows; row += 1) {
            course.x[row] = u.x[row]!;
            course.y[row] = u.y[row]!;
            course.angle[row] = Math.atan2(u.dir_y[row]!, u.dir_x[row]!);
        }
        return course;
    },
    () => true,
);

// 一辆车在某个 tick 前后各 reach 个 tick 的位置和朝向。朝向从中间往两头逐个接上最短转角，跨过正西方向时不跳变。
class Span {
    readonly x: Float64Array;
    readonly y: Float64Array;
    readonly angle: Float64Array;
    readonly size: number;
    private low: Int8Array = new Int8Array(0);
    private high: Int8Array = new Int8Array(0);

    constructor(private readonly reach: number, private readonly rows: number) {
        this.size = 2 * reach + 1;
        this.x = new Float64Array(rows * this.size);
        this.y = new Float64Array(rows * this.size);
        this.angle = new Float64Array(rows * this.size);
    }

    fill(view: View, tick: number, source: Level): void {
        const { x, y, angle, size, reach, rows } = this;
        const units = view.frame(tick)!.units;
        const now = source(view, tick)!;
        for (let row = 0; row < rows; row += 1) {
            const at = row * size + reach;
            x[at] = now.x[row]!;
            y[at] = now.y[row]!;
            angle[at] = now.angle[row]!;
        }
        this.low = new Int8Array(rows).fill(-reach);
        this.high = new Int8Array(rows).fill(reach);
        for (const side of [-1, 1]) {
            const edge = side < 0 ? this.low : this.high;
            const last = now.angle.slice();
            for (let k = 1; k <= reach; k += 1) {
                const other = view.frame(tick + side * k)?.units;
                const from = other && source(view, tick + side * k);
                let cursor = 0;
                for (let row = 0; row < rows; row += 1) {
                    if (Math.abs(edge[row]!) < k) continue;
                    const id = units.id[row]!;
                    if (other) while (cursor < other.rows && other.id[cursor]! < id) cursor += 1;
                    if (!other || !from || other.id[cursor] !== id || cursor >= other.rows
                        || !visibleTo(other.seen[cursor]!, other.owner[cursor]!, view.scene, view.perspective)) {
                        edge[row] = side * (k - 1);
                        continue;
                    }
                    const at = row * size + reach + side * k;
                    x[at] = from.x[cursor]!;
                    y[at] = from.y[cursor]!;
                    // Why: 往哪边转只能由这两个 tick 定。各个窗口选得不一样，车转到一半就会突然翻面。
                    const next = from.angle[cursor]!;
                    angle[at] = angle[at - side]! + (side > 0 ? swing(last[row]!, next) : -swing(next, last[row]!));
                    last[row] = next;
                }
            }
        }
    }

    // Why: 刚造好的车朝着默认方向等脚本下指令，几个 tick 后才开走；等的时候就朝着要开走的方向，免得在厂门口先掉个头。朝向没变、只被旁边的车挤动了一点，也还算在等。等得比半个窗口还久，前后窗口会选得不一样，就当它是停在那里。
    depart(row: number, slack: number): void {
        const { x, y, angle, size, reach } = this;
        if (this.low[row]! === -reach) return;
        const from = row * size + reach + this.low[row]!;
        const last = Math.min(row * size + reach + this.high[row]!, from + reach);
        const still = (at: number) => angle[at] === angle[from] && Math.hypot(x[at]! - x[from]!, y[at]! - y[from]!) <= slack;
        let moved = from;
        while (moved < last && still(moved)) moved += 1;
        angle.fill(angle[moved]!, from, moved);
    }

    // Why: 刚出现或即将消失的车缺一侧的画面，按匀速外推补上，路线在两端正好落在模拟里的位置，不会提前停下。模拟里刚造好的车头一个 tick 总是朝着默认方向，取下一个 tick 的朝向，出厂时就不会先甩一次头。
    extend(row: number): void {
        const { x, y, angle, size, reach } = this;
        const middle = row * size + reach;
        const low = middle + this.low[row]!;
        const high = middle + this.high[row]!;
        if (this.low[row]! > -reach && low < high) angle[low] = angle[low + 1]!;
        for (let at = high + 1; at <= middle + reach; at += 1) {
            const mirror = Math.max(low, 2 * high - at);
            x[at] = 2 * x[high]! - x[mirror]!;
            y[at] = 2 * y[high]! - y[mirror]!;
            angle[at] = angle[high]!;
        }
        for (let at = low - 1; at >= middle - reach; at -= 1) {
            const mirror = Math.min(high, 2 * low - at);
            x[at] = 2 * x[low]! - x[mirror]!;
            y[at] = 2 * y[low]! - y[mirror]!;
            angle[at] = angle[low]!;
        }
    }
}

const sorted = new Float64Array(2 * SETTLE_TICKS + 1);

function median(values: Float64Array, from: number): number {
    for (let i = 0; i < sorted.length; i += 1) {
        const value = values[from + i]!;
        let j = i;
        while (j > 0 && sorted[j - 1]! > value) {
            sorted[j] = sorted[j - 1]!;
            j -= 1;
        }
        sorted[j] = value;
    }
    return sorted[SETTLE_TICKS]!;
}

const offsets = new Float64Array(sorted.length);

// 窗口里多数时候的朝向。Why: 边打边退的车每隔几个 tick 就掉一次头，先求平均方向，再取各个 tick 相对它的中位数，多数时候朝哪边就朝哪边。
function facing(values: Float64Array, from: number): number {
    let x = 0;
    let y = 0;
    for (let i = 0; i < offsets.length; i += 1) {
        x += Math.cos(values[from + i]!);
        y += Math.sin(values[from + i]!);
    }
    const middle = Math.atan2(y, x);
    for (let i = 0; i < offsets.length; i += 1) offsets[i] = wrap(values[from + i]! - middle);
    return middle + median(offsets, 0);
}

function mean(values: Float64Array, middle: number, width: number): number {
    let sum = 0;
    for (let k = 1 - width; k < width; k += 1) sum += (width - Math.abs(k)) * values[middle + k]!;
    return sum / (width * width);
}

function middling(values: Float64Array, from: number): number {
    let sum = 0;
    for (let k = 0; k < TANGENT_TICKS; k += 1) sum += values[from + k]!;
    return sum / TANGENT_TICKS;
}

// Why: 模拟给出的朝向是想走的方向，被别的单位或地形挡住时和实际走的方向不同，车会横着滑。车开起来以后朝向取实际走的方向，差得超过直角算倒车；停着、只是被挤动或短促地横着闪开时用模拟给出的朝向。横着走时前进和倒车分不清，不淡出的话车头会来回翻面。
function heading(span: Span, middle: number, wanted: number, pace: number): number {
    const front = middle + TANGENT_FROM;
    const back = middle - TANGENT_FROM - TANGENT_TICKS + 1;
    const dx = middling(span.x, front) - middling(span.x, back);
    const dy = middling(span.y, front) - middling(span.y, back);
    const speed = Math.hypot(dx, dy) / Math.max(1, pace * (front - back));
    const t = Math.min(Math.max((speed - 0.25) / 0.3, 0), 1);
    if (t === 0) return wanted;
    let turn = wrap(Math.atan2(dy, dx) - wanted);
    if (Math.abs(turn) > Math.PI / 2) turn = wrap(turn + Math.PI);
    const along = Math.min(Math.max((ASIDE_TO - Math.abs(turn)) / (ASIDE_TO - ASIDE_FROM), 0), 1);
    return wanted + turn * along * t * t * (3 - 2 * t);
}

function ahead(ticks: number): (view: View, tick: number) => boolean {
    return (view, tick) => view.frame(tick + ticks) !== undefined;
}

// Why: 被挤开又弹回来的跳动占不到窗口的一半，中位数不受它影响；起步、停车和拐角是单调的，中位数正好等于原值。
const settled = cached((view, tick) => {
    const u = view.frame(tick)!.units;
    const span = new Span(SETTLE_TICKS, u.rows);
    span.fill(view, tick, raw);
    const { map, rules, ticksPerSecond, unit_kinds } = view.scene;
    const leash = LEASH_CELLS * map.cell;
    const course = blank(u.rows);
    for (let row = 0; row < u.rows; row += 1) {
        const kind = unit_kinds[u.kind[row]!] ?? "";
        if (!drives(kind)) continue;
        span.depart(row, leash);
        span.extend(row);
        const from = row * span.size;
        const middle = from + SETTLE_TICKS;
        const x = mean(span.x, middle, 3);
        const y = mean(span.y, middle, 3);
        const dx = median(span.x, from) - x;
        const dy = median(span.y, from) - y;
        const limit = Math.min(1, leash / Math.max(1, Math.hypot(dx, dy)));
        course.x[row] = x + dx * limit;
        course.y[row] = y + dy * limit;
        course.angle[row] = heading(span, middle, facing(span.angle, from), (rules.units[kind]?.speed ?? 0) / ticksPerSecond);
    }
    return course;
}, ahead(SETTLE_TICKS));

// Why: 车辆互相挤开时在模拟里每个 tick 都来回跳，起步、停车和掉头又都在一个 tick 内完成，照原样画出来像在冰上滑。行车路线由显示时刻前后的画面重算：先去掉来回的跳动，再按三角核平滑，起停和转向就有了过程；暂停和跳转后得到同一条路线（《引擎实现说明》8.1）。
export const courseAt = cached((view, tick) => {
    const u = view.frame(tick)!.units;
    const span = new Span(GLIDE_TICKS, u.rows);
    span.fill(view, tick, settled);
    const course = blank(u.rows);
    for (let row = 0; row < u.rows; row += 1) {
        const glide = GLIDE[view.scene.unit_kinds[u.kind[row]!] ?? ""];
        if (glide === undefined) continue;
        span.extend(row);
        const middle = row * span.size + GLIDE_TICKS;
        course.x[row] = mean(span.x, middle, glide[0]);
        course.y[row] = mean(span.y, middle, glide[0]);
        course.angle[row] = mean(span.angle, middle, glide[1]);
    }
    return course;
}, ahead(COURSE_TICKS));

// 把车辆的位置和朝向换成行车路线上的；步兵有自己的步态，保留两帧之间的插值。
export function follow(view: View): void {
    const { next, previous, units, tick, alpha, scene } = view;
    const now = courseAt(view, tick)!;
    const before = previous && courseAt(view, tick - 1);
    const old = previous?.units;
    const rows = next.units;
    let cursor = 0;
    for (let row = 0; row < rows.rows; row += 1) {
        if (!drives(scene.unit_kinds[rows.kind[row]!] ?? "")) continue;
        const id = rows.id[row]!;
        if (old) while (cursor < old.rows && old.id[cursor]! < id) cursor += 1;
        const x = now.x[row]!;
        const y = now.y[row]!;
        const angle = now.angle[row]!;
        const known = before && old && cursor < old.rows && old.id[cursor] === id;
        const back = known ? 1 - Math.min(alpha, 1) : 0;
        units.x[row] = known ? x + (before.x[cursor]! - x) * back : x;
        units.y[row] = known ? y + (before.y[cursor]! - y) * back : y;
        units.angle[row] = known ? angle + wrap(before.angle[cursor]! - angle) * back : angle;
    }
}
