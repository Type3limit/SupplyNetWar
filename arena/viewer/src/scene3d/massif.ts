import { hash, noise } from "./heights.js";

// 节点每半格一个；高度、距离和面积的单位都是格。
const SPACING = 0.5;
const DIAGONAL = SPACING * Math.SQRT2;
const FOOTHILL = 0.42;
const FOOT_WAVE = 8;
const STEEPEST = 1.7;
const ROUNDS = 60;
const UPLIFT = 0.5;
const EROSION = 0.3;
const GULLY = 1;
const APRON_SLOPE = 0.3;
const NORTH_LOW = 1.4;
const NORTH_RISE = 0.66;
// Why: 占地伸到地图边上的山照着镜像往外再长一截，山就不会在地图边上被齐齐切断。
const MARGIN = 14;

export interface Massif {
    height: Float32Array;
    inside: Uint8Array;
}

// 节点的编号：x、z 从 -MARGIN 格起，每半格一个。
export function nodeAt(side: number, x: number, z: number): number {
    return Math.floor((z + MARGIN) / SPACING) * width(side) + Math.floor((x + MARGIN) / SPACING);
}

export function width(side: number): number {
    return (side + 2 * MARGIN) * 2 + 1;
}

function mirrored(i: number, side: number): number {
    return i < 0 ? -1 - i : i >= side ? 2 * side - 1 - i : i;
}

function ease(t: number): number {
    const u = Math.min(Math.max(t, 0), 1);
    return u * u * (3 - 2 * u);
}

// 到占地边缘的距离，两遍倒角距离。
function depths(side: number, solid: Uint8Array): Float32Array {
    const n = width(side);
    const depth = new Float32Array(n * n);
    const row = (j: number): number => mirrored((j >> 1) - MARGIN, side) * side;
    for (let j = 1; j < n - 1; j += 1) {
        const above = row(j - 1);
        const below = row(j);
        for (let i = 1; i < n - 1; i += 1) {
            const left = mirrored(((i - 1) >> 1) - MARGIN, side);
            const right = mirrored((i >> 1) - MARGIN, side);
            depth[j * n + i] = solid[above + left]! & solid[above + right]! & solid[below + left]! & solid[below + right]! ? side : 0;
        }
    }
    const steps = [[1, SPACING], [n, SPACING], [n + 1, DIAGONAL], [n - 1, DIAGONAL], [n + 2, SPACING * Math.sqrt(5)], [n - 2, SPACING * Math.sqrt(5)],
        [2 * n + 1, SPACING * Math.sqrt(5)], [2 * n - 1, SPACING * Math.sqrt(5)]] as const;
    for (const way of [1, -1]) {
        for (let k = way > 0 ? 0 : depth.length - 1; k >= 0 && k < depth.length; k += way) {
            if (depth[k] === 0) continue;
            for (const [offset, length] of steps) depth[k] = Math.min(depth[k]!, (depth[k - way * offset] ?? 0) + length);
        }
    }
    return depth;
}

// 所在的最大内切圆的半径：同一座山里各处共用一个尺度。
function breadths(n: number, depth: Float32Array): Float32Array {
    const breadth = depth.slice();
    for (const way of [1, -1, 1, -1]) {
        for (let k = way > 0 ? 0 : breadth.length - 1; k >= 0 && k < breadth.length; k += way) {
            if (depth[k] === 0) continue;
            for (const offset of [1, n, n + 1, n - 1]) breadth[k] = Math.max(breadth[k]!, breadth[k - way * offset]! - 0.045);
        }
    }
    return breadth;
}

// Why: 岩壁的占地常常是一个个圆盘，照着占地堆高只会得到一圈圆墙加一个平顶。连在一起的占地当成一整座山：按噪声在边上留出高低不平的山脚，再一边抬升、一边让流水侵蚀，长出主脊、支脊和沟谷，山的轮廓就和占地的形状无关。
// Why: 镜头总从南往北看，山的北坡放缓，山脊再高也挡不住背后的部队。
// ground 是占地外面的地面高度：山从低地长起来，挨着台地的一面从台地的高度接上去。
export function massif(side: number, solid: Uint8Array, ground: (x: number, z: number) => number): Massif {
    const n = width(side);
    const depth = depths(side, solid);
    const breadth = breadths(n, depth);
    const height = new Float32Array(n * n);
    const uplift = new Float32Array(n * n);
    const hardness = new Float32Array(n * n);
    const limit = new Float32Array(n * n);
    const nodes: number[] = [];
    for (let k = 0; k < depth.length; k += 1) {
        const x = (k % n) * SPACING - MARGIN;
        const z = Math.floor(k / n) * SPACING - MARGIN;
        if (depth[k] === 0) {
            height[k] = ground(x, z);
            limit[k] = height[k]! + NORTH_LOW;
            continue;
        }
        limit[k] = limit[k - n]! + NORTH_RISE * SPACING;
        const wander = noise(x / FOOT_WAVE + 31, z / FOOT_WAVE - 17) + 0.45 * noise(x / 3.1 - 7, z / 3.1 + 12);
        // Why: 占地的中线上，离边缘的距离不再变化；那里不留山脚，几块岩壁靠窄处相连时也有一道山梁接着。
        const slope = depth[k]! < 1.5 ? 1 : Math.hypot(depth[k + 2]! - depth[k - 2]!, depth[k + 2 * n]! - depth[k - 2 * n]!) / (4 * SPACING);
        const foot = FOOTHILL * breadth[k]! * ease(0.5 + 0.62 * wander) * ease((slope - 0.25) / 0.6);
        const risen = ease((depth[k]! - foot) / 1.6);
        if (risen < 0.02) continue;
        uplift[k] = risen * (0.62 + 0.38 * noise(x / 6.3 + 4, z / 6.3 + 9));
        hardness[k] = 1 + 0.25 * noise(x / 2.7 + 3, z / 2.7 - 5);
        height[k] = 0.3 * uplift[k]! * hash(k, 77);
        nodes.push(k);
    }
    const around = [1, -1, n, -n, n + 1, n - 1, 1 - n, -n - 1];
    const outlet = new Int32Array(n * n);
    const first = new Int32Array(n * n);
    const sibling = new Int32Array(n * n);
    const basin = new Float32Array(n * n);
    const order = new Int32Array(nodes.length);
    for (let round = 0; round < ROUNDS; round += 1) {
        let filled = 0;
        for (const k of nodes) first[k] = -1;
        for (const k of nodes) {
            let steepest = 0;
            let to = -1;
            for (let a = 0; a < around.length; a += 1) {
                const near = k + around[a]!;
                const fall = (height[k]! - height[near]!) / (a < 4 ? SPACING : DIAGONAL) * (0.86 + 0.28 * hash(k + near, 5));
                if (fall > steepest) {
                    steepest = fall;
                    to = near;
                }
            }
            outlet[k] = to;
            basin[k] = SPACING * SPACING;
            if (to < 0 || uplift[to] === 0) {
                order[filled] = k;
                filled += 1;
            } else {
                sibling[k] = first[to]!;
                first[to] = k;
            }
        }
        for (let at = 0; at < filled; at += 1) {
            for (let k = first[order[at]!]!; k >= 0; k = sibling[k]!) {
                order[filled] = k;
                filled += 1;
            }
        }
        for (let at = filled - 1; at >= 0; at -= 1) {
            const k = order[at]!;
            const to = outlet[k]!;
            if (to >= 0) basin[to] += basin[k]!;
        }
        for (let at = 0; at < filled; at += 1) {
            const k = order[at]!;
            const to = outlet[k]!;
            let level = height[k]! + UPLIFT * uplift[k]!;
            if (to >= 0) {
                const run = Math.abs(to - k) === 1 || Math.abs(to - k) === n ? SPACING : DIAGONAL;
                const cut = EROSION * UPLIFT * hardness[k]! * Math.sqrt(Math.max(0, basin[k]! - GULLY)) / run;
                level = Math.min((level + cut * height[to]!) / (1 + cut), height[to]! + STEEPEST * run);
            }
            height[k] = Math.min(level, limit[k]!);
        }
    }
    // Why: 山脚和沟谷同样走不过去，越往里越要高出平地，不能看着像一块空地。
    for (let k = 0; k < depth.length; k += 1) if (depth[k]! > 1) height[k] = Math.max(height[k]!, APRON_SLOPE * (depth[k]! - 1));
    return { height, inside: Uint8Array.from(depth, value => (value > 0 ? 1 : 0)) };
}
