import { courseAt } from "../course.js";
import { findIndex } from "../frame.js";
import { eachRecent, visibleTo, type View } from "../renderer.js";
import { CODES, type Frame } from "../schema.js";
import { groundAt, hash, SAMPLES_PER_CELL, type Heights } from "./heights.js";
import { PAD_LEVEL } from "./landmarks.js";
import { ease, Pivot } from "./motion.js";

const BLOCK = 4;
const REACH = 3;
const CLEARANCE = 4.6;
const CLIMB_TICKS = 46;
const LEAVE_TICKS = 30;
const PAD_REACH = 9;
// 离高建筑还有几格开始爬升，从塔顶上方多高处飞过；塌掉的塔过这么多 tick 才降回来。
const DETOUR = 8;
const HEADROOM = 1.5;
const SETTLE_TICKS = 44;
const STEP = 4;
const TILT = 0.38;

function filtered(source: Float32Array, width: number, reach: number, mean: boolean): Float32Array {
    let from = source;
    for (const stride of [1, width]) {
        const to = new Float32Array(from.length);
        for (let k = 0; k < from.length; k += 1) {
            const at = stride === 1 ? k % width : Math.floor(k / width);
            let sum = 0;
            let most = -Infinity;
            for (let d = -reach; d <= reach; d += 1) {
                const value = from[k + stride * (Math.min(Math.max(at + d, 0), width - 1) - at)]!;
                sum += value;
                most = Math.max(most, value);
            }
            to[k] = mean ? sum / (2 * reach + 1) : most;
        }
        from = to;
    }
    return from;
}

// Why: 直升机不受地形阻挡（规则 5.6），画面上得从山顶上面飞过去。航高取附近最高的地面再抹平，离山还有十几格就开始爬升，不会贴着岩壁突然抬高。
export class Airspace {
    private readonly levels: Float32Array;
    private readonly width: number;

    // tall 给出每种建筑的造型有多高。
    constructor(private readonly heights: Heights, private readonly tall: (kind: string) => number) {
        const { side, stride, samples } = heights;
        this.width = Math.ceil(side / BLOCK);
        const block = BLOCK * SAMPLES_PER_CELL;
        const peaks = new Float32Array(this.width * this.width).fill(-Infinity);
        for (let j = 0; j < stride - 1; j += 1) {
            const row = Math.floor(j / block) * this.width;
            for (let i = 0; i < stride - 1; i += 1) {
                const at = row + Math.floor(i / block);
                peaks[at] = Math.max(peaks[at]!, samples[j * stride + i]!);
            }
        }
        this.levels = filtered(filtered(filtered(peaks, this.width, REACH, false), this.width, 1, true), this.width, 1, true);
    }

    // Why: 中继塔、枢纽站都比航高还高，照直飞就从钢架里穿过去。靠近时提前爬升，从塔顶上方越过。
    over(view: View, frame: Frame, x: number, z: number): number {
        const base = this.at(x, z);
        const { scene } = view;
        const { cell } = scene.map;
        const s = frame.structures;
        let lift = 0;
        const clear = (sx: number, sy: number, half: number, kind: string, share: number): void => {
            const away = Math.max(Math.abs(x - sx / cell), Math.abs(z - sy / cell)) - half;
            if (away >= DETOUR) return;
            const top = groundAt(this.heights, sx / cell, sy / cell) + this.tall(kind) + HEADROOM;
            lift = Math.max(lift, (top - base) * (1 - ease((away - 1) / (DETOUR - 1))) * share);
        };
        for (let i = 0; i < s.rows; i += 1) {
            if (!visibleTo(s.seen[i]!, s.owner[i]!, scene, view.perspective)) continue;
            const built = (s.state[i]! & CODES.structure_state.built) !== 0;
            clear(s.x[i]!, s.y[i]!, s.half[i]! / cell, scene.structure_kinds[s.kind[i]!]!, built ? 1 : ease(s.progress[i]! / 1000));
        }
        if (frame === view.next) {
            eachRecent(view, SETTLE_TICKS, ({ events }, age) => {
                for (let i = 0; i < events.rows; i += 1) {
                    if (events.what[i] !== CODES.what.vanished || events.class[i] !== CODES.class.structure || events.value[i] !== 1) continue;
                    const kind = scene.structure_kinds[events.kind[i]!]!;
                    clear(events.x[i]!, events.y[i]!, (scene.rules.structures[kind]?.size ?? 4) / 2, kind, 1 - ease(age / SETTLE_TICKS));
                }
            });
        }
        return base + lift;
    }

    at(x: number, z: number): number {
        const last = this.width - 1;
        const u = Math.min(Math.max(x / BLOCK - 0.5, 0), last);
        const v = Math.min(Math.max(z / BLOCK - 0.5, 0), last);
        const i = Math.min(Math.floor(u), last - 1);
        const j = Math.min(Math.floor(v), last - 1);
        const row = (k: number): number => this.levels[k]! + (this.levels[k + 1]! - this.levels[k]!) * (u - i);
        const low = row(j * this.width + i);
        return Math.max(0, low + (row((j + 1) * this.width + i) - low) * (v - j)) + CLEARANCE;
    }
}

// Why: 编队里两架挨得比旋翼还近，按编号错开高度，桨叶就不会打在一起。
export function layer(id: number): number {
    return 1.7 * hash(id, 83);
}

function clamp(value: number, limit: number): number {
    return Math.min(Math.max(value, -limit), limit);
}

// Why: 姿态只由显示时刻前后的行车路线算出，不保存状态，暂停和跳转后画面相同：前飞压低机头，侧飞和拐弯朝那一侧倾斜，悬停时缓缓起伏。
export class Flight {
    readonly pivot = new Pivot();
    x = 0;
    y = 0;
    z = 0;

    // 几个 tick 之前或之后在哪里；那时不在场就当成停在 row 此刻的位置。
    private spot(view: View, shift: number, id: number, row: number, out: [number, number]): void {
        let weight = 1 - view.alpha;
        out[0] = 0;
        out[1] = 0;
        for (const tick of [view.tick - 1 + shift, view.tick + shift]) {
            const units = view.frame(tick)?.units;
            const index = units === undefined ? -1 : findIndex(units.id, units.rows, id);
            const course = index < 0 ? undefined : courseAt(view, tick);
            out[0] += weight * (course === undefined ? view.units.x[row]! : course.x[index]!);
            out[1] += weight * (course === undefined ? view.units.y[row]! : course.y[index]!);
            weight = 1 - weight;
        }
    }

    private readonly before: [number, number] = [0, 0];
    private readonly after: [number, number] = [0, 0];

    place(view: View, index: number, airspace: Airspace, bearing: number, speed: number): void {
        const { scene, units } = view;
        const { cell } = scene.map;
        const id = view.next.units.id[index]!;
        const x = units.x[index]!;
        const y = units.y[index]!;
        this.spot(view, -STEP, id, index, this.before);
        this.spot(view, STEP, id, index, this.after);
        const [ax, ay] = this.before;
        const [bx, by] = this.after;
        const pace = Math.max(speed / scene.ticksPerSecond, 1);
        const vx = (bx - ax) / (2 * STEP * pace);
        const vy = (by - ay) / (2 * STEP * pace);
        const gx = (ax + bx - 2 * x) / (STEP * pace);
        const gy = (ay + by - 2 * y) / (STEP * pace);
        const c = Math.cos(bearing);
        const s = Math.sin(bearing);
        const seconds = view.time / scene.ticksPerSecond;
        const phase = hash(id, 71) * Math.PI * 2;
        const pitch = clamp(-0.17 * (vx * c + vy * s) - 0.42 * (gx * c + gy * s), TILT) + 0.017 * Math.sin(1.9 * seconds + phase);
        const roll = clamp(0.17 * (vy * c - vx * s) + 0.46 * (gy * c - gx * s), TILT) + 0.022 * Math.sin(1.43 * seconds + 2 * phase);
        this.x = x / cell;
        this.z = y / cell;
        const height = airspace.over(view, view.next, this.x, this.z) + layer(id) + 0.1 * Math.sin(1.27 * seconds + phase) + 0.05 * Math.sin(2.83 * seconds + phase);
        const climb = this.leave(view, id);
        this.y = PAD_LEVEL + (height - PAD_LEVEL) * climb;
        this.pivot.place(this.x, this.y + 0.9, this.z, -bearing, roll * climb, pitch * climb, 0, 0);
    }

    // Why: 模拟里新造好的直升机直接出现在机场旁边。画面上让它先停在起降坪上，再升起来飞过去接上模拟里的位置。返回爬升到了航高的几成。
    private leave(view: View, id: number): number {
        const present = (tick: number): boolean => {
            const units = view.frame(tick)?.units;
            return units === undefined || findIndex(units.id, units.rows, id) >= 0;
        };
        if (present(view.tick - CLIMB_TICKS)) return 1;
        let absent = CLIMB_TICKS;
        let known = 0;
        while (absent - known > 1) {
            const middle = (absent + known) >> 1;
            if (present(view.tick - middle)) known = middle;
            else absent = middle;
        }
        const born = view.frame(view.tick - known)!;
        const row = findIndex(born.units.id, born.units.rows, id);
        const age = known + view.alpha;
        const pads = born.structures;
        const { scene } = view;
        const { cell } = scene.map;
        const airfield = scene.structure_kinds.indexOf("airfield");
        let best = PAD_REACH * cell;
        let dx = 0;
        let dz = 0;
        for (let k = 0; k < pads.rows; k += 1) {
            if (pads.kind[k] !== airfield || pads.owner[k] !== born.units.owner[row]) continue;
            const distance = Math.hypot(pads.x[k]! - born.units.x[row]!, pads.y[k]! - born.units.y[row]!);
            if (distance >= best) continue;
            best = distance;
            dx = (pads.x[k]! - born.units.x[row]!) / cell;
            dz = (pads.y[k]! - born.units.y[row]!) / cell;
        }
        const left = 1 - ease(age / LEAVE_TICKS);
        this.x += dx * left;
        this.z += dz * left;
        return ease(age / CLIMB_TICKS);
    }
}
