import { eachRecent, type View } from "./renderer.js";
import type { Scene } from "./scene.js";
import { CODES, type Frame } from "./schema.js";

const OUTAGE_TICKS = 40;
const SPREAD_CELLS_PER_TICK = 2;

export interface Outage {
    x: number;
    y: number;
    count: number;
    age: number;
}

export interface Darkening {
    x: number;
    y: number;
    age: number;
}

export interface Power {
    unpowered: number;
    grid: number;
    litUntil: Map<number, number>;
    outages: Outage[];
    darkenings: Darkening[];
    cores: Map<number, [number, number]>;
}

export const OUTAGE = { ticks: OUTAGE_TICKS, spreadCellsPerTick: SPREAD_CELLS_PER_TICK } as const;

function findCores(view: View, scene: Scene, cores: Map<number, [number, number]>): void {
    const s = view.next.structures;
    const core = scene.structure_kinds.indexOf("core");
    for (let index = 0; index < s.rows; index += 1) {
        if (s.kind[index] === core) {
            cores.set(s.owner[index]!, [s.x[index]!, s.y[index]!]);
        }
    }
}

// Why: 断电的黑暗从同一 tick 被毁的本队建筑处按距离蔓延（《引擎实现说明》8.6）；每帧按显示时刻从最近的画面数据重算，不保存动画状态。
function findOutages(view: View, scene: Scene, power: Power): void {
    const spread = SPREAD_CELLS_PER_TICK * scene.map.cell;
    eachRecent(view, OUTAGE_TICKS, (frame, age) => {
        const events = frame.events;
        const groups = new Map<number, number[]>();
        for (let row = 0; row < events.rows; row += 1) {
            if (events.what[row] === CODES.what.power && events.class[row] === CODES.class.structure && events.value[row] === power.unpowered) {
                const team = scene.teamOf.get(events.owner[row]!) ?? 0;
                groups.set(team, [...(groups.get(team) ?? []), row]);
            }
        }
        for (const [team, rows] of groups) {
            let ox = rows.reduce((sum, row) => sum + events.x[row]!, 0) / rows.length;
            let oy = rows.reduce((sum, row) => sum + events.y[row]!, 0) / rows.length;
            for (let row = 0; row < events.rows; row += 1) {
                const lost = events.what[row] === CODES.what.vanished && events.class[row] === CODES.class.structure && events.value[row] === 1;
                if (lost && scene.teamOf.get(events.owner[row]!) === team) {
                    ox = events.x[row]!;
                    oy = events.y[row]!;
                    break;
                }
            }
            for (const row of rows) {
                const delay = Math.hypot(events.x[row]! - ox, events.y[row]! - oy) / spread;
                power.litUntil.set(events.id[row]!, frame.tick - 1 + delay);
                if (age >= delay) {
                    power.darkenings.push({ x: events.x[row]!, y: events.y[row]!, age: age - delay });
                }
            }
            power.outages.push({ x: ox, y: oy, count: rows.length, age });
        }
    });
}

export function powerOf(view: View, scene: Scene): Power {
    const power: Power = {
        unpowered: scene.power_names.indexOf("none"),
        grid: scene.power_names.indexOf("grid"),
        litUntil: new Map(),
        outages: [],
        darkenings: [],
        cores: new Map(),
    };
    findCores(view, scene, power.cores);
    findOutages(view, scene, power);
    return power;
}

export function isLit(view: View, power: Power, index: number): boolean {
    const s = view.next.structures;
    if ((s.state[index]! & CODES.structure_state.built) === 0) {
        return false;
    }
    return s.power[index] !== power.unpowered || (power.litUntil.get(s.id[index]!) ?? -Infinity) > view.time;
}

// Why: 没有瞄准点的有武器建筑朝向背离本队核心的方向，核心自己朝北（《引擎实现说明》8.9）；传入画面数据的建筑表，被毁建筑也能按毁前一刻的表算。
export function aimAngle(s: Frame["structures"], power: Power, index: number): number {
    const x = s.x[index]!;
    const y = s.y[index]!;
    if ((s.state[index]! & CODES.structure_state.aiming) !== 0 && (s.aim_x[index] !== x || s.aim_y[index] !== y)) {
        return Math.atan2(s.aim_y[index]! - y, s.aim_x[index]! - x);
    }
    const core = power.cores.get(s.owner[index]!);
    if (core === undefined || (core[0] === x && core[1] === y)) {
        return -Math.PI / 2;
    }
    return Math.atan2(y - core[1], x - core[0]);
}
