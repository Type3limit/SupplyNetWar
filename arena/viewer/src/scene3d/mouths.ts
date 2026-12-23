import { GROUND, noise } from "./heights.js";

// 河从地图边上流出去的地方：中点、流出的方向、河宽的一半，和朝图外的法线；从地图角上出去的法线是零。
export interface Mouth {
    x: number;
    z: number;
    dx: number;
    dz: number;
    half: number;
    nx: number;
    nz: number;
}

const INLAND = 12;
// 河在图外流到这么远，地面贴图用的水岸距离也算到这里。
export const APRON = 96;

// Why: 河在图外沿着图内的方向接着流；照最近的边格往外拉，斜着出去的河会在边上折一下，河宽也会突变。
export function mouths(side: number, kinds: Uint8Array): Mouth[] {
    const wet = (cell: number): boolean => kinds[cell] === GROUND.river || kinds[cell] === GROUND.ford;
    const onBorder = (cell: number): boolean => cell < side || cell >= side * (side - 1) || cell % side === 0 || cell % side === side - 1;
    const seen = new Uint8Array(kinds.length);
    const found: Mouth[] = [];
    for (let start = 0; start < kinds.length; start += 1) {
        if (seen[start] || !onBorder(start) || !wet(start)) continue;
        // 先收齐边上连成一段的河格，再往里走 INLAND 步，用最里面几步的中点定方向。
        let ring = [start];
        seen[start] = 1;
        for (let k = 0; k < ring.length; k += 1) {
            for (const near of around(side, ring[k]!)) {
                if (seen[near] || !onBorder(near) || !wet(near)) continue;
                seen[near] = 1;
                ring.push(near);
            }
        }
        const middle = centre(side, ring);
        const inland = new Set(ring);
        for (let step = 0; step < INLAND; step += 1) {
            const next: number[] = [];
            for (const cell of ring) {
                for (const near of around(side, cell)) {
                    if (inland.has(near) || !wet(near)) continue;
                    inland.add(near);
                    next.push(near);
                }
            }
            if (next.length === 0) break;
            ring = next;
        }
        const from = centre(side, ring);
        const length = Math.max(Math.hypot(middle.x - from.x, middle.z - from.z), 1);
        const edge = 1.2;
        const nx = middle.x < edge ? -1 : middle.x > side - edge ? 1 : 0;
        const nz = nx !== 0 ? 0 : middle.z < edge ? -1 : middle.z > side - edge ? 1 : 0;
        // Why: 贴着边流的河也要往外拐，至少和边成 30 度，不然图外的河道一直擦着地图边走。
        const outward = Math.max(((middle.x - from.x) * nx + (middle.z - from.z) * nz) / length, nx === nz ? 0 : 0.5);
        const along = nx === nz ? 1 : Math.sqrt(1 - outward * outward);
        const dx = nx === 0 ? Math.sign(middle.x - from.x) * (nz === 0 ? Math.abs(middle.x - from.x) / length : along) : nx * outward;
        const dz = nz === 0 ? Math.sign(middle.z - from.z) * (nx === 0 ? Math.abs(middle.z - from.z) / length : along) : nz * outward;
        found.push({ ...middle, dx, dz, nx, nz, half: Math.min(3.4, Math.max(1.3, inland.size / length / 2)) });
    }
    return found;
}

function around(side: number, cell: number): number[] {
    const i = cell % side;
    const near = [cell - side, cell + side];
    if (i > 0) near.push(cell - 1, cell - 1 - side, cell - 1 + side);
    if (i < side - 1) near.push(cell + 1, cell + 1 - side, cell + 1 + side);
    return near.filter(k => k >= 0 && k < side * side);
}

function centre(side: number, cells: readonly number[]): { x: number; z: number } {
    let x = 0;
    let z = 0;
    for (const cell of cells) {
        x += cell % side + 0.5;
        z += Math.floor(cell / side) + 0.5;
    }
    return { x: x / cells.length, z: z / cells.length };
}

// Why: 沿着河的方向退回到地图边上：图外最近几格的河岸照着边上那一段的剖面接着画，水面的宽窄和岸坡都对得上。
export function upstream(found: readonly Mouth[], side: number, x: number, z: number): { x: number; z: number } {
    const at = { x: Math.min(Math.max(x, 0), side), z: Math.min(Math.max(z, 0), side) };
    for (const { x: mx, z: mz, dx, dz, nx, nz, half } of found) {
        const out = nx !== 0 ? (x - at.x) * nx : (z - at.z) * nz;
        if (out <= 0) continue;
        const across = Math.abs((x - mx) * dz - (z - mz) * dx);
        const share = Math.min(1, Math.max(0, (half + 8 - across) / 5));
        if (nx !== 0) at.z = Math.min(Math.max(at.z - dz / (dx * nx) * out * share, 0), side);
        else at.x = Math.min(Math.max(at.x - dx / (dz * nz) * out * share, 0), side);
    }
    return at;
}

// 图外一点离最近的河道有多远（从水边算起，河里是负数）；河道出图以后左右摆动。
export function offStream(found: readonly Mouth[], x: number, z: number): number {
    let nearest = Infinity;
    for (const mouth of found) {
        const along = (x - mouth.x) * mouth.dx + (z - mouth.z) * mouth.dz;
        if (along < -6) continue;
        const free = Math.min(1, Math.max(0, along / 26));
        const sway = free * (9 * noise(along / 31 + mouth.x, mouth.z) + 2.5 * noise(along / 11, mouth.x + 4));
        const across = (x - mouth.x) * mouth.dz - (z - mouth.z) * mouth.dx + sway;
        nearest = Math.min(nearest, Math.abs(across) - mouth.half);
    }
    return nearest + 0.9 * noise(x / 6, z / 6);
}
