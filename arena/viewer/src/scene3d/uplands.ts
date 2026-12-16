import type { Scene } from "../scene.js";
import { GROUND, noise, referenceHeights, SAMPLES_PER_CELL, type Heights } from "./heights.js";
import type { Surface } from "./surface.js";

function curve(value: number): number {
    const t = Math.max(0, Math.min(1, value));
    return t * t * (3 - 2 * t);
}

function slopes(source: Float32Array, width: number, rise: number): void {
    for (const d of [1, -1]) {
        let k = d > 0 ? 0 : source.length - 1;
        for (let j = 0; j < width; j++) {
            for (let i = 0; i < width; i++, k += d) {
                let h = source[k]!;
                if (i) h = Math.min(h, source[k - d]! + rise);
                if (j) {
                    h = Math.min(h, source[k - width * d]! + rise);
                    if (i) h = Math.min(h, source[k - width * d - d]! + 1.414 * rise);
                    if (i + 1 < width) h = Math.min(h, source[k - width * d + d]! + 1.414 * rise);
                }
                source[k] = h;
            }
        }
    }
}

function contours(scene: Scene, heights: Heights, surface: Surface): Float32Array {
    const { side, kinds } = heights;
    const n = side + 1;
    const hills = new Float32Array(n * n);
    const peaks = new Float32Array(n * n);
    const plain = scene.map.terrain_names.indexOf("plain");
    for (let z = 1; z < side; z++) {
        for (let x = 1; x < side; x++) {
            const k = z * side + x;
            const at = z * n + x;
            const kind = kinds[k]!;
            if (kinds[k - 1] !== kind || kinds[k - side] !== kind || kinds[k - side - 1] !== kind) continue;
            if (kind === GROUND.rock) {
                const fold = 1 - Math.abs(noise(0.17 * x - 0.06 * z, 0.09 * z + 0.12 * x));
                peaks[at] = 1.2 + 1.45 * fold * fold;
                continue;
            }
            if (kind !== GROUND.low || scene.terrain[k] !== plain || scene.terrain[k - 1] !== plain
                || scene.terrain[k - side] !== plain || scene.terrain[k - side - 1] !== plain) continue;
            const u = x * 0.83 + z * 0.55 + 4.2 * noise(x / 17, z / 24);
            const v = z * 0.83 - x * 0.55 + 5.7 * noise(x / 28 + 92, z / 31);
            const massif = 0.52 + 0.48 * noise(u / 41, v / 28);
            const crest = 1 - Math.abs(noise(u / 26 + 15, v / 19 + 8));
            const slope = 0.24 * noise(u / 13, v / 9) + 0.081 * noise(x / 4.9, z / 5.7);
            const valley = curve((surface.shore[k]! - 2) / 13);
            const hill = 0.12 + 1.38 * massif * massif + 0.86 * crest ** 2 * massif + slope;
            hills[at] = Math.max(0, hill) * valley;
        }
    }
    for (const p of [...scene.map.hubs, ...scene.map.ores]) {
        const x = p.x / scene.map.cell;
        const z = p.y / scene.map.cell;
        for (let j = Math.max(0, Math.ceil(z - 5)); j <= Math.min(side, z + 5); j++) {
            for (let i = Math.max(0, Math.ceil(x - 5)); i <= Math.min(side, x + 5); i++) hills[j * n + i] = 0;
        }
    }
    for (const b of surface.bridges) {
        const r = Math.ceil(Math.hypot(b.half, b.width) + 2);
        for (let j = Math.max(0, Math.floor(b.z - r)); j <= Math.min(side, b.z + r); j++) {
            for (let i = Math.max(0, Math.floor(b.x - r)); i <= Math.min(side, b.x + r); i++) {
                const along = (i - b.x) * b.dx + (j - b.z) * b.dz;
                const across = (j - b.z) * b.dx - (i - b.x) * b.dz;
                if (Math.abs(along) < b.half + 1.5 && Math.abs(across) < b.width + 1.5) hills[j * n + i] = 0;
            }
        }
    }
    slopes(hills, n, 0.115);
    slopes(peaks, n, 0.64);
    for (let i = 0; i < hills.length; i++) hills[i] += peaks[i]!;
    return hills;
}

// Why: 一个格子内沿地形网格同一条对角线分段线性插值，让足迹、轮胎和拾取共用网格表面。
export function uplands(scene: Scene, base: Heights, surface: Surface): Heights {
    const offset = contours(scene, base, surface);
    const { side, stride } = base;
    const n = side + 1;
    const samples = base.samples.slice();
    const centers = base.cells.slice();
    const step = SAMPLES_PER_CELL;
    for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
            const k = j * n + i;
            const a = offset[k]!;
            const b = offset[k + 1]!;
            const c = offset[k + n]!;
            const d = offset[k + n + 1]!;
            if (a + b + c + d === 0) continue;
            centers[j * side + i] += (a + d) * 0.5;
            for (let v = 0; v < step; v++) {
                const row = (j * step + v) * stride + i * step;
                for (let u = 0; u < step; u++) {
                    const delta = u >= v ? (b - a) * u + (d - b) * v : (c - a) * v + (d - c) * u;
                    samples[row + u] += a + delta / step;
                }
            }
        }
    }
    return { ...base, samples, reference: referenceHeights(side, centers), bridges: surface.bridges };
}
