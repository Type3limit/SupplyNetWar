import { GROUND, groundAt, hash, noise, type Heights } from "./heights.js";
import type { Surface } from "./surface.js";

export interface Planting {
    x: number;
    y: number;
    z: number;
    size: number;
    turn: number;
    tone: number;
    broad: boolean;
}

function litter(mask: Uint8Array, width: number, x: number, z: number, scale: number): void {
    const radius = 2.1 + 1.75 * scale;
    for (let j = Math.max(0, Math.floor(z - radius)); j < Math.min(width, z + radius); j++) {
        for (let i = Math.max(0, Math.floor(x - radius)); i < Math.min(width, x + radius); i++) {
            const r = ((i + 0.5 - x) ** 2 + (j + 0.5 - z) ** 2) / (radius * radius);
            if (r >= 1) continue;
            const at = 4 * (i + j * width);
            mask[at] = Math.min(255, mask[at]! + 225 * (1 - r) ** 2);
        }
    }
}

// 引擎里的树脚下铺落叶。
export function forestFloor(trees: readonly { x: number; z: number }[], mask: Uint8Array, side: number): void {
    for (const { x, z } of trees) litter(mask, side * 2, x * 2, z * 2, 1);
}

export function woodland(heights: Heights, surface: Surface): Planting[] {
    const { side, kinds } = heights;
    const { rural, rock, shore } = surface;
    const trees: Planting[] = [];
    const width = side * 2;
    const roots = new Uint8Array(kinds.length);
    for (let j = 1; j < side - 1; j++) {
        for (let i = 1; i < side - 1; i++) {
            const k = j * side + i;
            if (kinds[k] !== GROUND.low || rural.reserved[k]) continue;
            const x = i + 0.14 + 0.72 * hash(k, 509);
            const z = j + 0.14 + 0.72 * hash(k, 284);
            const path = surface.distanceToRoad(x, z);
            if (path < 1.92) continue;
            const m = 4 * (Math.floor(2 * x) + Math.floor(2 * z) * width);
            if (rural.mask[m + 1]! > 52) continue;
            const hedge = Math.max(rural.mask[m - 7]!, rural.mask[m + 9]!, rural.mask[m - 8 * width + 1]!, rural.mask[m + 8 * width + 1]!) > 151;
            const wet = shore[k]! < 3.5;
            const hill = rock[k]! < 4;
            const u = (x + 5.2 * noise(x / 12, z / 14)) / 23;
            const v = (z + 6.3 * noise(z / 19, x / 14)) / 14;
            const forest = 0.66 * noise(u - 57, v + 9) + 0.29 * noise(x / 7, z / 7) + 0.18 * noise(x / 3.7, z / 3.2);
            const grove = forest + (hill ? 0.15 : 0) + (wet ? 0.21 : 0) + (hedge ? 0.23 : 0);
            const density = 0.014 + (hedge ? 0.095 : 0) + (wet ? 0.056 : 0) + 0.80 * Math.max(0, grove - 0.18);
            if (hash(k, 891) > density) continue;
            const small = roots[k - 1] || roots[k - side] || hash(k, 681) < 0.16;
            const broad = wet || hedge || hash(k, 923) + noise(x / 16, z / 18) * 0.51 > (hill ? 0.61 : 0.43);
            const size = small ? 0.19 + 0.32 * hash(k, 826) : 0.62 + 0.48 * hash(k, 888) + Math.max(0, forest) * 0.34;
            const tone = Math.min(1, Math.max(0, 0.42 + 0.39 * noise(x * 0.18, z * 0.12) + 0.49 * (hash(k, 731) - 0.4)));
            const y = groundAt(heights, x, z) - 0.085 * size;
            if (y < -0.23) continue;
            roots[k] = small ? 0 : 1;
            trees.push({ x, z, y, broad, tone, size, turn: hash(k, 139) * Math.PI * 2 });
            surface.screening.add(x, z, size * 0.62, y + size * 3.44, false);
            litter(rural.mask, width, x * 2, z * 2, size);
        }
    }
    return trees;
}

// Why: 灌木只长在林缘、田埂、水边和岩壁脚下，把树和空地接起来；路面和村镇地块留空。
export function undergrowth(heights: Heights, surface: Surface): Planting[] {
    const { side, kinds } = heights;
    const { rural, rock, shore } = surface;
    const scrub: Planting[] = [];
    const width = side * 2;
    for (let at = 0; at < side * side * 2; at++) {
        const k = at >> 1;
        const i = k % side;
        const j = (k - i) / side;
        if (i < 1 || j < 1 || i >= side - 1 || j >= side - 1 || rural.reserved[k] === 1) continue;
        const low = kinds[k] === GROUND.low;
        if (!low && kinds[k] !== GROUND.rock) continue;
        const x = i + hash(at, 613);
        const z = j + hash(at, 427);
        const m = 4 * (Math.floor(2 * x) + Math.floor(2 * z) * width);
        if (surface.distanceToRoad(x, z) < 1.37 || rural.mask[m + 1]! > 52) continue;
        const shade = rural.mask[m]! / 255;
        const hedge = Math.max(rural.mask[m - 7]!, rural.mask[m + 9]!, rural.mask[m - 8 * width + 1]!, rural.mask[m + 8 * width + 1]!) > 151;
        const patch = Math.max(0, noise(x / 9 + 41, z / 8 - 23) + 0.5 * noise(x / 3.1, z / 3.4) - 0.16);
        const cover = 0.014 + 0.21 * Math.min(shade, 0.7) + 0.42 * patch + (hedge ? 0.36 : 0) + (low ? (rock[k]! < 2.2 ? 0.19 : 0) : 0.11) + (shore[k]! < 2.6 ? 0.13 : 0);
        if (hash(at, 751) > cover) continue;
        const size = 0.52 + 0.61 * hash(at, 322);
        const y = groundAt(heights, x, z) - 0.05 * size;
        if (y < -0.18) continue;
        scrub.push({ x, z, y, broad: true, tone: hash(at, 908), size, turn: hash(at, 265) * Math.PI * 2 });
        surface.screening.add(x, z, size * 0.4, y + size, false);
    }
    return scrub;
}
