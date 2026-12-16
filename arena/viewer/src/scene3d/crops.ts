import { Matrix4, type InstancedMesh } from "three";
import { meadowMaterial } from "./foliage.js";
import type { GroundUniforms } from "./ground.js";
import { groundAt, hash, noise, type Heights } from "./heights.js";
import { Builder, linear, shade } from "./kit.js";
import { meadow, type Clump } from "./meadow.js";
import type { Rural } from "./rural.js";

const WHEAT = linear(0xb49658);
const STUBBLE = linear(0x96733c);
const GREEN = linear(0x76873c);

function stalks(winter: boolean): Builder {
    const m = new Builder();
    for (let i = 0; i < 42; i++) {
        const x = (i % 3 - 1) * 0.373 + (hash(i, 267) - 0.5) * 0.178;
        const z = (Math.floor(i / 3) + hash(i, 128)) / 13 - 0.545;
        const h = 0.336 + hash(i, 92) * 0.189;
        const angle = i * 2.39996;
        const dx = Math.sin(angle);
        const dz = Math.cos(angle);
        const u = x + 0.065 * dz;
        const v = z - 0.065 * dx;
        const tone = 0.52 + 0.36 * hash(i, 428);
        m.paint([tone, tone, tone]);
        m.triangle([x - 0.015 * dx, -0.069, z - 0.015 * dz], [x + 0.015 * dx, -0.069, z + 0.015 * dz], [u, h, v]);
        if (winter) continue;
        const lift = 0.93 + hash(i, 643) * 0.36;
        const head = 0.012 + 0.006 * hash(i, 161);
        m.paint([lift, lift, lift]);
        m.quad([u, h - 0.097, v], [u - head * dx, h - 0.06, v - head * dz],
            [u + dz * 0.014, h + 0.049, v - dx * 0.014], [u + head * dx, h - 0.021, v + head * dz]);
        m.paint([tone * 0.81, tone, tone * 0.69]);
        const bend = hash(i, 55) * 0.08;
        m.triangle([x, 0.047, z], [x + 0.045 * dz, h * 0.48, z - 0.045 * dx],
            [x + (0.099 + bend) * dx, h * 0.72, z + (0.099 + bend) * dz]);
    }
    return m;
}

export const CROP_REACH = 56;

export function crops(heights: Heights, rural: Rural, uniforms: GroundUniforms): InstancedMesh {
    const winter = uniforms.winter.value;
    const clumps: Clump[] = [];
    const { side } = heights;
    const { mask } = rural;
    for (let j = 0; j < side; j++) {
        for (let i = 0; i < side; i++) {
            const at = (j * 2 + 1) * side * 8 + (i * 2 + 1) * 4;
            const kind = mask[at + 2]!;
            if (mask[at + 1]! < 154 || kind < 63) continue;
            const x = i + 0.53 + 0.16 * hash(i, j);
            const z = j + 0.53 + 0.16 * hash(j, i);
            const height = groundAt(heights, x, z);
            const variation = noise(x * 0.57, z * 0.57) * 0.34 + 0.18 * hash(i, j + 7);
            const border = mask[at + 1]! / 255;
            const t = (kind > 206 ? 1.08 : kind > 145 ? 0.33 : 0.79) * (0.91 + variation) * border;
            const matrix = new Matrix4().makeRotationY(-mask[at + 3]! * Math.PI / 255);
            matrix.elements[5] = winter ? t * 0.34 : t;
            matrix.setPosition(x, height - 0.025, z);
            const tone = winter ? STUBBLE : kind > 206 ? WHEAT : kind > 145 ? STUBBLE : GREEN;
            clumps.push({ matrix, color: shade(tone, 0.91 + variation * 0.82) });
        }
    }
    const material = meadowMaterial(uniforms, CROP_REACH);
    material.customProgramCacheKey = () => "snw-crop";
    return meadow(stalks(winter).build(), material, clumps);
}
