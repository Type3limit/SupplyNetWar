import { BufferAttribute, BufferGeometry, Euler, Float32BufferAttribute, InstancedMesh, Matrix4, Quaternion, Vector3, type Material } from "three";
import type { Stand } from "./flora.js";
import { GROUND, groundAt, hash, noise, type Heights } from "./heights.js";

interface Carving {
    position: number[];
    normal: number[];
    uv?: number[];
    index: number[];
}

interface Boulder {
    near: Carving;
    far: Carving;
}

export interface Rocks {
    crags: Boulder[];
    stones: Boulder[];
}

const REACH = 1.4;
const SPACING = 0.98;
const NARROWEST = 1.6;

export async function loadRocks(): Promise<Rocks> {
    return await (await fetch(new URL("../models/rocks.json", import.meta.url))).json() as Rocks;
}

export function carve({ position, normal, uv, index }: Carving): BufferGeometry {
    const count = position.length / 3;
    const soilB = new Uint8Array(count * 4);
    for (let k = 1; k < soilB.length; k += 4) soilB[k] = 255;
    return new BufferGeometry().setAttribute("position", new Float32BufferAttribute(position, 3))
        .setAttribute("normal", new Float32BufferAttribute(normal, 3))
        .setAttribute("uv", new Float32BufferAttribute(uv ?? new Float32Array(count * 2), 2))
        .setAttribute("soilA", new BufferAttribute(new Uint8Array(count * 4), 4, true))
        .setAttribute("soilB", new BufferAttribute(soilB, 4, true))
        .setAttribute("shade", new BufferAttribute(new Uint8Array(count).fill(255), 1, true))
        .setIndex(index);
}

export function boulders(shapes: readonly Boulder[], material: Material, places: readonly Matrix4[][]): Stand[] {
    return shapes.map(({ near, far }, i) => {
        const found = places[i]!;
        const mesh = new InstancedMesh(carve(near), material, Math.max(found.length, 1));
        mesh.count = found.length;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        found.forEach((matrix, index) => mesh.setMatrixAt(index, matrix));
        return { mesh, distant: carve(far) };
    });
}

// Why: 高度场的陡壁只有两三个采样点宽，怎么贴图都像瓦楞；台地的断崖外面包一圈扫描岩块，岩块顶边和两侧弯进山体，看不到接缝。
export function ramparts(heights: Heights, shapes: number): Matrix4[][] {
    const { side, kinds } = heights;
    const places = Array.from({ length: shapes }, (): Matrix4[] => []);
    const taken = new Map<number, { x: number; z: number }>();
    const wall = (i: number, j: number): boolean => kinds[Math.min(Math.max(j, 0), side - 1) * side + Math.min(Math.max(i, 0), side - 1)] === GROUND.cliff;
    const probe = (x: number, z: number): { share: number; dx: number; dz: number } => {
        let solid = 0;
        let total = 0;
        let dx = 0;
        let dz = 0;
        for (let j = Math.floor(z) - 1; j <= Math.floor(z) + 1; j += 1) {
            for (let i = Math.floor(x) - 1; i <= Math.floor(x) + 1; i += 1) {
                const u = i + 0.5 - x;
                const v = j + 0.5 - z;
                const falloff = 1 - (u * u + v * v) / (REACH * REACH);
                if (falloff <= 0) continue;
                const weight = falloff * falloff;
                total += weight;
                if (wall(i, j)) solid += weight;
                else {
                    dx += weight * u;
                    dz += weight * v;
                }
            }
        }
        return { share: solid / total, dx, dz };
    };
    for (let cell = 0; cell < side * side; cell += 1) {
        const i = cell % side;
        const j = (cell - i) / side;
        if (!wall(i, j) || (wall(i - 1, j) && wall(i + 1, j) && wall(i, j - 1) && wall(i, j + 1))) continue;
        let x = i + 0.5;
        let z = j + 0.5;
        const first = probe(x, z);
        const length = Math.hypot(first.dx, first.dz);
        if (length < 1e-3) continue;
        const nx = first.dx / length;
        const nz = first.dz / length;
        for (let step = 0; step < 14 && probe(x, z).share > 0.46; step += 1) {
            x += nx * 0.1;
            z += nz * 0.1;
        }
        if (x < 0.5 || z < 0.5 || x > side - 0.5 || z > side - 0.5) continue;
        let crowded = false;
        for (let b = -2; b <= 2; b += 1) {
            for (let a = -2; a <= 2; a += 1) {
                const near = taken.get(cell + a + b * side);
                crowded ||= near !== undefined && Math.hypot(near.x - x, near.z - z) < SPACING;
            }
        }
        if (crowded) continue;
        const base = Math.min(groundAt(heights, x + nx * 0.9, z + nz * 0.9), groundAt(heights, x + nx * 0.4, z + nz * 0.4));
        // Why: 岩块的顶埋在崖边的草皮下面，从台面上看过去是草坡的边，不是一圈石头。
        const rise = groundAt(heights, x - nx * 0.8, z - nz * 0.8) - base - 0.2 - 0.4 * Math.max(0, noise(x / 5 - 3, z / 5 + 8));
        if (rise < 1.1) continue;
        taken.set(cell, { x, z });
        const layered = noise(x / 34 + 9, z / 34 - 4) > -0.05 ? 0 : 3;
        const pick = (layered + Math.floor(hash(cell, 933) * 3)) % shapes;
        const height = (rise + 0.16) / 0.93;
        // Why: 岩块只有朝外的一层壳，两侧和背后开口的边要埋在山体里；墙窄或者拐弯的地方，岩块一点点收窄收浅，直到埋得住。
        const buried = (across: number, back: number, up: number): boolean => groundAt(heights, x + nz * across - nx * back, z - nx * across - nz * back) > base + up * height;
        let wide = height * (1.1 + 0.36 * hash(cell, 934));
        let deep = height * (0.62 + 0.2 * hash(cell, 935));
        while (deep > NARROWEST && !buried(0, 0.2 + 0.62 * deep, 0.6)) deep *= 0.92;
        while (wide > NARROWEST && !(buried(0.32 * wide, 0.2 + 0.4 * deep, 0.6) && buried(-0.32 * wide, 0.2 + 0.4 * deep, 0.6))) wide *= 0.92;
        const scale = new Vector3(wide, height, deep);
        const turn = new Quaternion().setFromEuler(new Euler(0, Math.atan2(nx, nz) + 0.34 * (hash(cell, 936) - 0.5), 0.12 * (hash(cell, 937) - 0.5), "YXZ"));
        places[pick]!.push(new Matrix4().compose(new Vector3(x - nx * 0.03, base - 0.1, z - nz * 0.03), turn, scale));
    }
    return places;
}

export function scattered(count: number, matrices: readonly Matrix4[]): Matrix4[][] {
    const places = Array.from({ length: count }, (): Matrix4[] => []);
    matrices.forEach((matrix, i) => places[Math.floor(hash(i, 941) * count)]!.push(matrix));
    return places;
}
