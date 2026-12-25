import { courseAt, wrap } from "../course.js";
import { findIndex } from "../frame.js";
import { aimAngle, type Power } from "../power.js";
import type { View } from "../renderer.js";
import type { Frame } from "../schema.js";
import { ease } from "./motion.js";

interface Gun {
    swing: number;
    hold: number;
    recoil: number;
    runout: number;
    jolt: number;
    rest: number;
    raise: number;
    reach: number;
}

// swing 是炮塔转动前后各平滑多少个 tick，0 表示炮固定在车身上；hold 是开火后继续盯着目标的 tick 数；recoil 是后坐的格数，runout 是复位的秒数，jolt 是车身被顶的力度；rest 到 raise 是炮管从收起到打 reach 格远时抬高的弧度。
const GUNS: Readonly<Record<string, Gun>> = {
    raider: { swing: 5, hold: 14, recoil: 0.06, runout: 0.2, jolt: 0.012, rest: 0, raise: 0, reach: 1 },
    heavy: { swing: 10, hold: 40, recoil: 0.24, runout: 0.55, jolt: 0.082, rest: 0, raise: 0.03, reach: 7 },
    destroyer: { swing: 8, hold: 52, recoil: 0.31, runout: 0.72, jolt: 0.09, rest: 0, raise: 0.025, reach: 22 },
    siege: { swing: 10, hold: 58, recoil: 0.46, runout: 0.95, jolt: 0.105, rest: -0.24, raise: 0.3, reach: 19 },
    sapper: { swing: 0, hold: 0, recoil: -0.12, runout: 0.35, jolt: -0.03, rest: 0, raise: 0, reach: 1 },
    // 防空车收炮时也斜指着天，开火时抬到目标那么高。
    flak: { swing: 4, hold: 16, recoil: 0.05, runout: 0.12, jolt: 0.016, rest: 0.5, raise: 0.5, reach: 1 },
    // 直升机的武器固定在机身上，开火时整架转过去对准。
    gunship: { swing: 9, hold: 34, recoil: 0.03, runout: 0.2, jolt: 0, rest: 0, raise: 0, reach: 1 },
    core: { swing: 5, hold: 6, recoil: 0.3, runout: 0.3, jolt: 0, rest: 0, raise: 0, reach: 1 },
    turret: { swing: 5, hold: 6, recoil: 0.26, runout: 0.32, jolt: 0, rest: 0, raise: 0, reach: 1 },
    // 速射堡每 4 个 tick 打一发，转动只能占一半，不然上一发出膛时炮口已经在往下一发偏。
    bunker: { swing: 2, hold: 4, recoil: 0.1, runout: 0.14, jolt: 0, rest: 0, raise: 0, reach: 1 },
    lance: { swing: 9, hold: 14, recoil: 0.3, runout: 0.6, jolt: 0, rest: 0, raise: 0, reach: 1 },
    battery: { swing: 10, hold: 16, recoil: 0.62, runout: 1, jolt: 0, rest: -0.1, raise: 0.36, reach: 26 },
};

// 瞄着天上的一发：目标在地图上的位置和炮管要抬高的弧度。
export interface Sight {
    x: number;
    y: number;
    lift: number;
}

const PAST_TICKS = 110;
const FUTURE_TICKS = 21;
const KICK_SECONDS = 0.055;
// 停火后转回原位用的 tick 数是 swing 的几倍。
const RETURN = 4;
// 开火以后离弹着点不到这么多格，就提前停止瞄准。
const CLOSE = 3;

// end 是停止瞄准这一发的 tick，用到时才算。
interface Round {
    at: number;
    x: number;
    y: number;
    lift: number | undefined;
    end: number | undefined;
}

export function swivels(kind: string): boolean {
    return (GUNS[kind]?.swing ?? 0) > 0;
}

// Why: 炮塔要在开火那一刻正好对准，所以按显示时刻前后的开火记录算出每个 tick 该指哪里，再对前后各 swing 个 tick 取加权平均：开火前 swing 个 tick 就开始指向目标，平均下来炮塔提前匀着转过去。暂停和跳转后指向相同（《引擎实现说明》8.9）。
export class Gunnery {
    private readonly rounds = new Map<number, Round[]>();
    private frame: Frame | null = null;
    private now = 0;
    private rate = 20;
    turn = 0;
    raise = 0;

    // sight 给出打向天上的那一发瞄着哪里，打地面的没有。
    collect(view: View, sight: (frame: Frame, row: number) => Sight | undefined): void {
        this.now = view.time;
        this.rate = view.scene.ticksPerSecond;
        if (this.frame === view.next) return;
        this.frame = view.next;
        this.rounds.clear();
        for (let k = FUTURE_TICKS; k >= -PAST_TICKS; k -= 1) {
            const frame = view.frame(view.tick + k);
            if (frame === undefined) continue;
            const { shots } = frame;
            for (let i = 0; i < shots.rows; i += 1) {
                const high = sight(frame, i);
                const round = { at: view.tick + k - 1, x: high?.x ?? shots.to_x[i]!, y: high?.y ?? shots.to_y[i]!, lift: high?.lift, end: undefined };
                const list = this.rounds.get(shots.shooter[i]!);
                if (list === undefined) this.rounds.set(shots.shooter[i]!, [round]);
                else list.push(round);
            }
        }
    }

    // 距离上一发过了多少秒；最近没有开火时是无穷大。
    since(id: number): number {
        const last = this.rounds.get(id)?.find((round) => round.at <= this.now);
        return last === undefined ? Infinity : (this.now - last.at) / this.rate;
    }

    // Why: 从弹着点跟前或头顶经过时，它的方位一个 tick 就能转过半圈，直升机会整架甩过去。所以靠得太近就不再盯着它。
    private release(view: View, id: number, gun: Gun, round: Round, power: Power | null): number {
        if (round.end !== undefined) return round.end;
        round.end = round.at + gun.hold;
        const near = CLOSE * view.scene.map.cell;
        for (let tick = round.at + gun.swing; power === null && tick < Math.min(round.end, view.tick + gun.swing); tick += 1) {
            const units = view.frame(tick)?.units;
            const row = units ? findIndex(units.id, units.rows, id) : -1;
            if (row < 0) continue;
            const course = courseAt(view, tick)!;
            if (Math.hypot(round.x - course.x[row]!, round.y - course.y[row]!) < near) round.end = tick;
        }
        return round.end;
    }

    // 算出炮口的方位 turn 和炮管比造型抬高的弧度 raise。x、y、facing 是炮此刻的位置和车头朝向；建筑传入 power，不开火时朝着它的瞄准点。
    aim(view: View, id: number, kind: string, x: number, y: number, facing: number, power: Power | null): void {
        const gun = GUNS[kind];
        const rounds = this.rounds.get(id);
        this.turn = facing;
        this.raise = gun?.rest ?? 0;
        if (gun === undefined || gun.swing === 0 || (rounds === undefined && power === null)) return;
        const base = power === null ? facing : 0;
        const reach = gun.reach * view.scene.map.cell;
        const back = RETURN * gun.swing;
        // 那个 tick 炮口指向 round 的方位，相对车头。
        const toward = (round: Round, tick: number): number | undefined => {
            if (power !== null) return Math.atan2(round.y - y, round.x - x);
            const units = view.frame(tick)?.units;
            const row = units ? findIndex(units.id, units.rows, id) : -1;
            if (row < 0) return undefined;
            const course = courseAt(view, tick)!;
            return Math.atan2(round.y - course.y[row]!, round.x - course.x[row]!) - course.angle[row]!;
        };
        let before = 0;
        let angle = 0;
        let weight = 0;
        let turn = 0;
        let raise = 0;
        for (let tick = Math.ceil(this.now - gun.swing); tick <= this.now + gun.swing; tick += 1) {
            const frame = view.frame(tick);
            const rows = power === null ? frame?.units : frame?.structures;
            const row = rows ? findIndex(rows.id, rows.rows, id) : -1;
            if (frame === undefined || rows === undefined || row < 0) continue;
            const idle = power === null ? 0 : aimAngle(frame.structures, power, row);
            const round = rounds?.find((round) => tick >= round.at - gun.swing);
            let wanted = idle;
            let exact = idle;
            let lift = gun.rest;
            const end = round === undefined ? 0 : this.release(view, id, gun, round, power);
            if (round !== undefined && tick < end + back) {
                const up = round.lift ?? gun.raise * Math.min(1, Math.hypot(round.x - x, round.y - y) / reach);
                if (tick <= end) {
                    wanted = toward(round, tick)!;
                    exact = this.now <= end ? Math.atan2(round.y - y, round.x - x) - base : toward(round, end) ?? wanted;
                    lift = up;
                } else {
                    // Why: 停火后从最后指着的方位慢慢转回去。方位取停止瞄准那个 tick 的，回转途中车身怎么拐都不会换边。
                    const left = 1 - ease((tick - end) / back);
                    wanted = idle + wrap((toward(round, end) ?? idle) - idle) * left;
                    exact = wanted;
                    lift = gun.rest + (up - gun.rest) * left;
                }
            }
            // Why: 往左转还是往右转按相邻两个 tick 的方位定，角度按此刻的位置算，边开边打时炮口也不偏；停止瞄准以后按停下那一刻的位置算。
            const step = weight === 0 ? 0 : wrap(wanted - before);
            before = wanted;
            angle += step + wrap(exact - angle - step);
            const share = 1 - Math.abs(tick - this.now) / gun.swing;
            weight += share;
            turn += share * angle;
            raise += share * lift;
        }
        if (weight <= 0) return;
        this.turn = base + turn / weight;
        this.raise = raise / weight;
    }

    // Why: 后坐很快，复位慢，看得出炮管的分量。
    kick(id: number, kind: string): number {
        const gun = GUNS[kind];
        const seconds = this.since(id);
        if (gun === undefined || seconds > KICK_SECONDS + gun.runout) return 0;
        return gun.recoil * (seconds < KICK_SECONDS ? ease(seconds / KICK_SECONDS) : 1 - ease((seconds - KICK_SECONDS) / gun.runout));
    }

    jolt(kind: string): number {
        return GUNS[kind]?.jolt ?? 0;
    }
}
