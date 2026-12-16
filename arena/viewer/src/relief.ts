export interface Relief {
    high: Uint8Array;
    cliff: Uint8Array;
    ramp: Uint8Array;
    ford: Uint8Array;
}

export interface ReliefInput {
    side: number;
    terrain: Uint8Array;
    heights: string;
    wall: number;
    river: number;
    cliffWidth: number;
    rampCells: readonly number[];
    fordCells: readonly number[];
}

const FAR = 255;
const RAMP_SPREAD = 2;

function distanceToHigh(high: Uint8Array, side: number, limit: number): Uint8Array {
    const distance = new Uint8Array(side * side).fill(FAR);
    high.forEach((value, cell) => {
        if (value === 1) {
            distance[cell] = 0;
        }
    });
    for (let step = 1; step <= limit; step += 1) {
        for (let cell = 0; cell < side * side; cell += 1) {
            if (distance[cell] !== step - 1) {
                continue;
            }
            const i = cell % side;
            const j = (cell - i) / side;
            for (let nj = Math.max(j - 1, 0); nj <= Math.min(j + 1, side - 1); nj += 1) {
                for (let ni = Math.max(i - 1, 0); ni <= Math.min(i + 1, side - 1); ni += 1) {
                    if (distance[nj * side + ni] === FAR) {
                        distance[nj * side + ni] = step;
                    }
                }
            }
        }
    }
    return distance;
}

function maskOf(cells: number, listed: readonly number[]): Uint8Array {
    const mask = new Uint8Array(cells);
    for (const cell of listed) {
        mask[cell] = 1;
    }
    return mask;
}

// Why: 生成器记下的坡道只是岩壁圈上两格深的缺口，单画缺口是一块孤立的斑；往两头能走的格子延伸两格，画面上才是一段连着台地和低地的路。
function spreadRamp(input: ReliefInput, gap: Uint8Array): Uint8Array {
    const { side, terrain, wall, river } = input;
    const ramp = gap.slice();
    let frontier = input.rampCells.slice();
    for (let step = 0; step < RAMP_SPREAD; step += 1) {
        const next: number[] = [];
        for (const cell of frontier) {
            const i = cell % side;
            const j = (cell - i) / side;
            for (let nj = Math.max(j - 1, 0); nj <= Math.min(j + 1, side - 1); nj += 1) {
                for (let ni = Math.max(i - 1, 0); ni <= Math.min(i + 1, side - 1); ni += 1) {
                    const near = nj * side + ni;
                    if (ramp[near] === 0 && terrain[near] !== wall && terrain[near] !== river) {
                        ramp[near] = 1;
                        next.push(near);
                    }
                }
            }
        }
        frontier = next;
    }
    return ramp;
}

// Why: 断崖是挨着高地的岩壁，按格子就认得出来；坡道和浅滩用地图生成器记下的格子，从格子上推断会把河道交汇处和斜向河岸误认成浅滩（《引擎实现说明》8.6）。
export function reliefOf(input: ReliefInput): Relief {
    const { side, terrain, heights, wall, cliffWidth } = input;
    const cells = side * side;
    const high = new Uint8Array(cells);
    for (let cell = 0; cell < cells; cell += 1) {
        high[cell] = heights.charCodeAt(cell) === 49 ? 1 : 0;
    }
    const distance = distanceToHigh(high, side, cliffWidth);
    const cliff = new Uint8Array(cells);
    for (let cell = 0; cell < cells; cell += 1) {
        cliff[cell] = terrain[cell] === wall && distance[cell]! <= cliffWidth ? 1 : 0;
    }
    return { high, cliff, ramp: spreadRamp(input, maskOf(cells, input.rampCells)), ford: maskOf(cells, input.fordCells) };
}
