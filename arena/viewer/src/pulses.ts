import { findIndex } from "./frame.js";
import { visibleTo, type View } from "./renderer.js";
import type { Scene } from "./scene.js";
import { CODES, type Frame } from "./schema.js";

export const SETTLE_TICKS = 20;
const PULSE_CELLS_PER_TICK = 1.2;
const MAX_ROUTE = 64;

// Why: 每秒结算时每座工作中的在网采集站沿去核心的下一跳送出一个光点，光点的位置只由显示时刻和送出的时刻决定（《引擎实现说明》8.6）；两个渲染器共用，各自把一跳上的位置换成自己的坐标。
export class Pulses {
    private readonly grid: number;
    private readonly extractor: number;
    private readonly oreAt = new Map<string, number>();
    private readonly hops: number[] = [];
    private readonly lengths: number[] = [];

    constructor(private readonly scene: Scene) {
        this.grid = scene.power_names.indexOf("grid");
        this.extractor = scene.structure_kinds.indexOf("extractor");
        scene.map.ores.forEach((ore, index) => this.oreAt.set(`${ore.x},${ore.y}`, index));
    }

    each(view: View, visit: (from: number, to: number, t: number) => void): void {
        const scene = this.scene;
        const s = view.next.structures;
        const ores = view.next.ores;
        const speed = PULSE_CELLS_PER_TICK * scene.map.cell;
        for (let index = 0; index < s.rows; index += 1) {
            const working = (s.state[index]! & CODES.structure_state.working) !== 0;
            if (s.kind[index] !== this.extractor || !working || s.power[index] !== this.grid || s.toward[index] === 0) {
                continue;
            }
            const ore = this.oreAt.get(`${s.x[index]},${s.y[index]}`);
            if ((ore !== undefined && ores.reserve[ore] === 0) || !visibleTo(s.seen[index]!, s.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const total = this.route(s, index);
            const newest = Math.floor((view.time + 1) / SETTLE_TICKS);
            const oldest = Math.ceil((view.time + 1 - total / speed) / SETTLE_TICKS);
            for (let pulse = Math.max(oldest, 1); pulse <= newest; pulse += 1) {
                this.locate((view.time - (pulse * SETTLE_TICKS - 1)) * speed, visit);
            }
        }
    }

    private route(s: Frame["structures"], start: number): number {
        this.hops.length = 0;
        this.lengths.length = 0;
        this.hops.push(start);
        let total = 0;
        let at = start;
        for (let step = 0; step < MAX_ROUTE && s.toward[at] !== 0; step += 1) {
            const next = findIndex(s.id, s.rows, s.toward[at]!);
            if (next < 0) {
                break;
            }
            const length = Math.hypot(s.x[next]! - s.x[at]!, s.y[next]! - s.y[at]!);
            this.hops.push(next);
            this.lengths.push(length);
            total += length;
            at = next;
        }
        return total;
    }

    private locate(travelled: number, visit: (from: number, to: number, t: number) => void): void {
        if (travelled < 0) {
            return;
        }
        let left = travelled;
        for (let hop = 0; hop < this.lengths.length; hop += 1) {
            const length = this.lengths[hop]!;
            if (left <= length) {
                visit(this.hops[hop]!, this.hops[hop + 1]!, length === 0 ? 0 : left / length);
                return;
            }
            left -= length;
        }
    }
}
