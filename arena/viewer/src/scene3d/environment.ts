import { Mesh, type Material } from "three";
import { GROUND, groundAt, LEVEL, mountainAt, noise, SAMPLES_PER_CELL, type Heights } from "./heights.js";
import { APRON, offStream, upstream, type Mouth } from "./mouths.js";
import { pushSoil, soilGeometry, type SoilBuffers } from "./terrain.js";

const OUTER_REACH = 120;
const NEAR_STEP = 2;
const SEAM = 1;
const FINE_REACH = 40;
const FINE_BAND = 14;
const RISE_FROM = 2;
const RISE_TO = 34;

function smoothstep(from: number, to: number, value: number): number {
    const t = Math.min(Math.max((value - from) / (to - from), 0), 1);
    return t * t * (3 - 2 * t);
}

function fbm(x: number, z: number): number {
    return (noise(x, z) + 0.5 * noise(x * 2.03 + 17, z * 2.03 - 5) + 0.25 * noise(x * 4.1 - 31, z * 4.1 + 11)) / 1.75;
}

function ridges(x: number, z: number, distance: number): number {
    const u = 0.8 * x + 0.6 * z + 21 * noise(x / 51, z / 64);
    const v = 0.8 * z - 0.6 * x + 18 * noise(x / 66 - 1, z / 58 + 20);
    const spine = 1 - Math.abs(noise(u / 78, v / 49));
    const spur = 1 - Math.abs(noise(x / 24 + u / 43, z / 37 + v / 52));
    const fold = 1 - Math.abs(noise(v / 13, u / 16));
    const mass = 21 + 13 * noise(x / 83, z / 92) + 24 * spine ** 2 + 11 * spur ** 2;
    const relief = 6 * fold ** 2 + 2.6 * noise(u / 5.6, v / 5.4);
    return mass + relief * (1 - smoothstep(145, 300, distance));
}

// Why: 地图外的远景从地图边缘的高度起步，离开地图后逐渐升成丘陵，把战场围成一片谷地；河流出去的地方留一条河道，两边的丘陵退开，河在宽谷里流，不是在石壁中间切一道沟。
export function outerHeight(heights: Heights, x: number, z: number): number {
    const side = heights.side;
    const cx = Math.min(Math.max(x, 0), side);
    const cz = Math.min(Math.max(z, 0), side);
    const distance = Math.hypot(x - cx, z - cz);
    if (distance >= 128) return ridges(x, z, distance);
    const off = offStream(heights.mouths, x, z);
    const foot = upstream(heights.mouths, side, x, z);
    const border = groundAt(heights, foot.x, foot.z);
    // Why: 边上高出平地的地方几格之内就落下去，不然山脊和断崖会照着边上的剖面往外拉成一道道直台阶；河床照着边上的剖面接着走一段。
    const bank = Math.max(border, 0) * (1 - smoothstep(0, 4, distance));
    const edge = border > 0 ? bank : border;
    const ridge = 1 - Math.abs(noise(x / 37 + 7, z / 37 - 3));
    const ramp = smoothstep(10, 110, distance);
    const spine = 1 - Math.abs(fbm(x / 62 + 3, z / 52 + 3));
    const crag = noise(x * 0.38, z * 0.38) + 0.67 * noise(x * 0.61, z * 0.61);
    const hills = 2 + Math.min(32, distance * 0.14) + 9 * fbm(x / 46, z / 46) + 7 * ridge * ridge + 2.3 * fbm(x / 9, z / 9) + ramp * (14 * spine * spine + 17 * fbm(x / 36, z / 49) + 2.65 * crag);
    const rise = smoothstep(RISE_FROM, RISE_TO, distance) * (0.06 + 0.94 * smoothstep(2, 30, off));
    const land = bank + (Math.max(hills, 0.8) - bank) * rise;
    const wet = (1 - smoothstep(-1.7, 1.3, off)) * (1 - smoothstep(APRON * 0.6, APRON, distance));
    const height = edge + (land + (LEVEL.river - land) * wet - edge) * smoothstep(0, 7, distance);
    if (distance < 13) return Math.max(height, mountainAt(side, heights.massif, x, z) * (1 - smoothstep(3, 13, distance)));
    return height + (ridges(x, z, distance) - height) * smoothstep(APRON, 128, distance);
}

// 河口和伸到边上的山，外面 FINE_REACH 格以内的网格加密一倍，河岸和山坡才不是锯齿。
function axis(side: number, streams: readonly { at: number; slope: number }[], rocky: (v: number) => boolean): number[] {
    const values: number[] = [];
    const fine = (v: number): boolean => (v > -FINE_REACH && v < 0) || (v > side && v < side + FINE_REACH)
        || rocky(Math.floor(Math.min(Math.max(v, 0), side - 1)))
        || streams.some(({ at, slope }) => v > at - FINE_BAND + Math.min(0, slope * FINE_REACH) && v < at + FINE_BAND + Math.max(0, slope * FINE_REACH));
    for (let v = -OUTER_REACH; v <= side + OUTER_REACH; v += NEAR_STEP) {
        values.push(v);
        if (fine(v + NEAR_STEP / 2)) values.push(v + NEAR_STEP / 2);
    }
    // Why: 俯视全图时宽屏两侧仍需有远山，外圈网格逐级变稀，近处接缝保持原分辨率。
    for (let dist = OUTER_REACH + NEAR_STEP; dist < side * 5; dist += NEAR_STEP + (dist - OUTER_REACH) * 0.048) {
        values.unshift(-dist);
        values.push(side + dist);
    }
    return values;
}

function sidePoints(from: readonly number[], to: readonly number[], steps: number): number[][] {
    const points: number[][] = [];
    for (let k = 0; k <= steps; k += 1) {
        points.push([from[0]! + ((to[0]! - from[0]!) * k) / steps, from[1]! + ((to[1]! - from[1]!) * k) / steps]);
    }
    return points;
}

// Why: 远景的地表低处是草地，高处渐渐变成干草甸，陡坡由地面材质自己画成岩石；天空光遮蔽按离地图的远近略微压暗，远处的山更沉。
function outerSoil(weights: Float32Array, height: number, x: number, z: number, mountain: number): void {
    const dry = smoothstep(7, 16, height + 3 * noise(x / 13, z / 13));
    weights.fill(0);
    const rock = Math.max(smoothstep(14, 34, height + 7 * noise(x * 0.19, z * 0.19)), Math.min(1, Math.max(0, (mountain - 0.12) * 2.2)));
    const bed = 1 - smoothstep(-0.42, -0.2, height);
    weights[0] = (1 - dry) * (1 - rock) * (1 - bed);
    weights[1] = dry * (1 - rock);
    weights[4] = bed;
    weights[5] = rock;
}

// Why: 远景是一张网格，内圈的格距和地图边缘对齐：地图边上的每个角点和边中点都连到网格的内圈，接缝处没有裂缝；网格内圈的点只取外圈网格边上的线性插值，两层之间也没有裂缝。
export function landscape(heights: Heights, material: Material): Mesh {
    const side = heights.side;
    const crossing = ({ dx, dz, nx, nz }: Mouth): number => (nx !== 0 ? dz / (dx * nx) : nz !== 0 ? dx / (dz * nz) : 0);
    const rock = (i: number, j: number): boolean => heights.kinds[j * side + i] === GROUND.rock;
    const xs = axis(side, heights.mouths.filter(({ nx }) => nx === 0).map(mouth => ({ at: mouth.x, slope: crossing(mouth) })), v => rock(v, 0) || rock(v, side - 1));
    const zs = axis(side, heights.mouths.filter(({ nz }) => nz === 0).map(mouth => ({ at: mouth.z, slope: crossing(mouth) })), v => rock(0, v) || rock(side - 1, v));
    const count = xs.length;
    const positions: number[] = [];
    const index: number[] = [];
    const vertex = new Uint32Array(count * zs.length);
    const hole = (value: number): boolean => value > -SEAM + 1e-6 && value < side + SEAM - 1e-6;
    for (let j = 0; j < zs.length; j += 1) {
        for (let i = 0; i < count; i += 1) {
            if (hole(xs[i]!) && hole(zs[j]!)) continue;
            vertex[j * count + i] = positions.length / 3;
            positions.push(xs[i]!, outerHeight(heights, xs[i]!, zs[j]!), zs[j]!);
        }
    }
    for (let j = 0; j + 1 < zs.length; j += 1) {
        for (let i = 0; i + 1 < count; i += 1) {
            const inside = hole((xs[i]! + xs[i + 1]!) / 2) && hole((zs[j]! + zs[j + 1]!) / 2);
            if (inside) {
                continue;
            }
            const a = j * count + i;
            index.push(vertex[a]!, vertex[a + count]!, vertex[a + count + 1]!, vertex[a]!, vertex[a + count + 1]!, vertex[a + 1]!);
        }
    }
    const gridAt = (x: number, z: number): number => {
        const i = xs.findIndex((value) => value >= x - 1e-6);
        const j = zs.findIndex((value) => value >= z - 1e-6);
        const i0 = Math.max(i - (Math.abs(xs[i]! - x) < 1e-6 ? 0 : 1), 0);
        const j0 = Math.max(j - (Math.abs(zs[j]! - z) < 1e-6 ? 0 : 1), 0);
        const i1 = Math.min(i0 + 1, count - 1);
        const j1 = Math.min(j0 + 1, zs.length - 1);
        const u = xs[i1]! === xs[i0]! ? 0 : (x - xs[i0]!) / (xs[i1]! - xs[i0]!);
        const v = zs[j1]! === zs[j0]! ? 0 : (z - zs[j0]!) / (zs[j1]! - zs[j0]!);
        const h = (ii: number, jj: number): number => positions[vertex[jj * count + ii]! * 3 + 1]!;
        return (h(i0, j0) * (1 - u) + h(i1, j0) * u) * (1 - v) + (h(i0, j1) * (1 - u) + h(i1, j1) * u) * v;
    };
    const o = SEAM;
    const sides = [
        [[0, 0], [side, 0], [-o, -o], [side + o, -o]],
        [[side, 0], [side, side], [side + o, -o], [side + o, side + o]],
        [[side, side], [0, side], [side + o, side + o], [-o, side + o]],
        [[0, side], [0, 0], [-o, side + o], [-o, -o]],
    ] as const;
    for (const [a, b, c, d] of sides) {
        const inner = sidePoints(a, b, side * SAMPLES_PER_CELL);
        const outer = sidePoints(c, d, (side + 2 * o) * 2);
        const first = positions.length / 3;
        inner.forEach(([x, z]) => positions.push(x!, groundAt(heights, x!, z!), z!));
        const second = positions.length / 3;
        outer.forEach(([x, z]) => positions.push(x!, gridAt(x!, z!), z!));
        let i = 0;
        let j = 0;
        while (i < inner.length - 1 || j < outer.length - 1) {
            const nextInner = i < inner.length - 1 ? (i + 1) / (inner.length - 1) : Infinity;
            const nextOuter = j < outer.length - 1 ? (j + 1) / (outer.length - 1) : Infinity;
            if (nextInner <= nextOuter) {
                index.push(first + i, first + i + 1, second + j);
                i += 1;
            } else {
                index.push(first + i, second + j + 1, second + j);
                j += 1;
            }
        }
    }
    const buffers: SoilBuffers = { soilA: [], soilB: [], shade: [] };
    const weights = new Float32Array(8);
    for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i]!;
        const z = positions[i + 2]!;
        const near = x > -13 && z > -13 && x < side + 13 && z < side + 13;
        outerSoil(weights, positions[i + 1]!, x, z, near ? mountainAt(side, heights.massif, x, z) : 0);
        pushSoil(buffers, weights, 1);
    }
    const geometry = soilGeometry(new Float32Array(positions), Uint32Array.from(index), buffers);
    const mesh = new Mesh(geometry, material);
    mesh.receiveShadow = true;
    return mesh;
}
