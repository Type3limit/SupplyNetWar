import { Matrix4, type BufferGeometry, type InstancedMesh } from "three";
import { meadowMaterial } from "./foliage.js";
import type { GroundUniforms } from "./ground.js";
import { groundAt, hash, noise, type Heights } from "./heights.js";
import { linear, shade, type Rgb } from "./kit.js";
import { meadow, Stems, type Clump } from "./meadow.js";
import type { Rural } from "./rural.js";

const WHEAT = linear(0xb49658);
const STUBBLE = linear(0x96733c);
const GREEN = linear(0x76873c);

function ear(m: Stems, x: number, y: number, lean: number, size: number, detail: boolean, grain: Rgb): void {
    const r = size * (detail ? 0.012 : 0.017);
    const bottom = [x, y, 0];
    const tip = [x + lean, y + 0.097 * size, 0];
    m.paint(grain).quad(bottom, [x + lean * 0.32, y + 0.034 * size, -r],
        tip, [x + lean * 0.49, y + 0.049 * size, r]);
    if (!detail) return;
    const mid = x + 0.44 * lean;
    m.paint(shade(grain, 0.84)).quad(bottom, [mid - r, y + 0.045 * size, 0],
        tip, [mid + r, y + 0.043 * size, 0]);
    m.paint(shade(grain, 1.14));
    m.triangle([mid, y + 0.041 * size, -r], [mid + 0.003, y + 0.044 * size, -0.003],
        [x + 1.15 * lean, y + 0.133 * size, -0.031]);
    m.triangle([mid, y + 0.05 * size, r], [mid - 0.003, y + 0.056 * size, 0.004],
        [x + 1.23 * lean, y + 0.122 * size, 0.027]);
}

export function cropGeometry(winter: boolean, detail: boolean): BufferGeometry {
    const m = new Stems();
    for (let i = 0; i < 42; i++) {
        const x = (i % 3 - 1) * 0.373 + (hash(i, 267) - 0.5) * 0.178;
        const z = (Math.floor(i / 3) + hash(i, 128)) / 13 - 0.545;
        const h = 0.336 + hash(i, 92) * 0.189;
        const lean = 0.019 + 0.063 * hash(i, 647);
        const tone = 0.49 + 0.39 * hash(i, 428);
        m.at(x, 0, z, i * 2.39996);
        m.paint([tone, tone, tone * 0.87]);
        const width = detail ? 0.0064 : 0.015;
        const end = winter ? h : h - 0.052;
        if (detail) {
            m.quad([0, -0.036, -width], [0, -0.036, width], [lean, end, 0.004], [lean, end, -0.004]);
        } else {
            m.triangle([0, -0.036, -width], [0, -0.036, width], [lean, end, 0]);
        }
        if (!winter) {
            const lift = 0.83 + hash(i, 643) * 0.49;
            ear(m, lean, end - 0.007, lean * 0.69, 0.72 + 0.47 * hash(i, 161), detail, [lift, lift, lift * 1.14]);
            const reach = 0.093 + 0.081 * hash(i, 55);
            const half = detail ? 0.011 : 0.019;
            for (let side = 1; side >= (detail ? -1 : 1); side -= 2) {
                const height = h * (0.54 + 0.13 * side);
                m.at(lean * 0.27, h * 0.2, 0, side * 1.15);
                m.paint(shade([tone * 0.76, tone, tone * 0.76], 0.93 + 0.19 * side));
                const a = [reach * 0.46, height * 0.73, -half];
                const b = [reach * 0.46, height * 0.73, half];
                m.triangle([0, 0, 0], a, b);
                m.paint([tone, tone * 1.07, tone * 0.82]).triangle(a, [reach, height * (0.68 + 0.39 * hash(i, 883)), 0], b);
                m.pop();
            }
        }
        m.pop();
        m.anchor(x, z);
    }
    return m.build();
}

export const CROP_REACH = 56;

export function crops(heights: Heights, rural: Rural, uniforms: GroundUniforms): InstancedMesh {
    const winter = uniforms.winter.value;
    const clumps: Clump[] = [];
    const { side } = heights;
    const { mask } = rural;
    for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
            const first = j * side * 16 + i * 8;
            const at = [4, side * 8, side * 8 + 4].reduce((best, step) => mask[first + step + 1]! > mask[best + 1]! ? first + step : best, first);
            const kind = mask[at + 2]!;
            if (mask[at + 1]! < 60 || kind < 63) continue;
            const x = i + 0.53 + 0.16 * hash(i, j);
            const z = j + 0.53 + 0.16 * hash(j, i);
            const height = groundAt(heights, x, z);
            const variation = noise(x * 0.57, z * 0.57) * 0.34 + 0.18 * hash(i, j + 7);
            const border = mask[at + 1]! / 255;
            const t = (kind > 206 ? 1.08 : kind > 145 ? 0.33 : 0.79) * (0.91 + variation) * Math.max(border, 0.75);
            const matrix = new Matrix4().makeRotationY(-mask[at + 3]! * Math.PI / 255);
            matrix.elements[5] = winter ? t * 0.34 : t;
            if (heights.growth) heights.growth[j * side + i] = Math.min(255, 133 * matrix.elements[5]);
            matrix.setPosition(x, height - 0.025, z);
            const tone = winter ? STUBBLE : kind > 206 ? WHEAT : kind > 145 ? STUBBLE : GREEN;
            clumps.push({ matrix, color: shade(tone, 0.91 + variation * 0.82) });
        }
    }
    return meadow(cropGeometry(winter, true), meadowMaterial(uniforms, CROP_REACH, true), clumps);
}
