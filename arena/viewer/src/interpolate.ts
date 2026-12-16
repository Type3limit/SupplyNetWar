import type { Frame } from "./schema.js";

export interface Motion {
    count: number;
    x: Float32Array;
    y: Float32Array;
    angle: Float32Array;
}

function shortestTurn(from: number, to: number): number {
    let delta = to - from;
    while (delta > Math.PI) {
        delta -= 2 * Math.PI;
    }
    while (delta < -Math.PI) {
        delta += 2 * Math.PI;
    }
    return delta;
}

export function emptyMotion(): Motion {
    return { count: 0, x: new Float32Array(0), y: new Float32Array(0), angle: new Float32Array(0) };
}

// Why: 第 T 份画面里的单位在显示时刻 (T-1, T] 之间画出；同时出现在第 T-1 份的按比例插值，只在第 T 份的直接取第 T 份的位置（《引擎实现说明》8.1）。
export function interpolateUnits(previous: Frame | undefined, next: Frame, alpha: number, motion: Motion): Motion {
    const units = next.units;
    const count = units.rows;
    const result = motion.x.length >= count ? motion : { count, x: new Float32Array(count * 2), y: new Float32Array(count * 2), angle: new Float32Array(count * 2) };
    result.count = count;
    const before = previous?.units;
    let cursor = 0;
    for (let index = 0; index < count; index += 1) {
        const id = units.id[index]!;
        const nextAngle = Math.atan2(units.dir_y[index]!, units.dir_x[index]!);
        if (before !== undefined) {
            while (cursor < before.rows && before.id[cursor]! < id) {
                cursor += 1;
            }
        }
        if (before !== undefined && cursor < before.rows && before.id[cursor] === id) {
            const fromAngle = Math.atan2(before.dir_y[cursor]!, before.dir_x[cursor]!);
            result.x[index] = before.x[cursor]! + (units.x[index]! - before.x[cursor]!) * alpha;
            result.y[index] = before.y[cursor]! + (units.y[index]! - before.y[cursor]!) * alpha;
            result.angle[index] = fromAngle + shortestTurn(fromAngle, nextAngle) * alpha;
        } else {
            result.x[index] = units.x[index]!;
            result.y[index] = units.y[index]!;
            result.angle[index] = nextAngle;
        }
    }
    return result;
}
