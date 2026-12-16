import { BufferGeometry, Color, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshLambertMaterial, Quaternion, Vector3 } from "three";
import { outerHeight } from "./environment.js";
import { foliageMaterial, leafCards } from "./foliage.js";
import { type GroundUniforms } from "./ground.js";
import { GROUND, groundAt, hash, noise, walkable, type Heights } from "./heights.js";
import { Builder, linear } from "./kit.js";
import { screenedDepth } from "./screening.js";
import type { Planting } from "./woods.js";

const TREE_HEIGHT = 2.65;
export const OUTER_FOREST_REACH = 72;
const OUTER_SPACING = 2.35;
const NEEDLE = linear(0x405642);
const LEAF = linear(0x6f773b);
const BARK = linear(0x564a3d);

export interface Forest {
    conifers: InstancedMesh;
    broadleaves: InstancedMesh;
}

export function crown(broad: boolean, distant: boolean): BufferGeometry {
    const builder = new Builder();
    builder.paint(BARK);
    if (!distant) {
        builder.loft(0, 0, [[-0.12, 0.17, 0.149, 0], [0.24, 0.066, 0.075, -0.024],
            [0.65, 0.052, 0.062, 0.004], [broad ? 1.65 : 2.37, 0.013, 0.015, broad ? 0.103 : 0.024]], 5);
    } else if (broad) {
        builder.triangle([-0.091, -0.16, 0], [0.091, -0.16, 0], [0, 1.36, 0]);
        builder.triangle([0, -0.16, -0.091], [0, -0.16, 0.091], [0, 1.36, 0]);
    }
    if (broad && !distant) {
        for (let i = 0; i < 5; i++) {
            const y = 0.57 + 0.14 * i;
            builder.at(0.075 * (y - 0.62), y, 0, i * 2.39996).beam([0, 0, 0], [0.058, 0.498 + 0.21 * hash(i, 8), 0.55], 0.065, 3).pop();
        }
    }
    const stem = builder.vertexCount;
    builder.paint(broad ? LEAF : NEEDLE);
    if (distant) {
        const base = broad ? 0.24 : 0.12;
        const w = broad ? 0.912 : 0.991;
        const t = broad ? 2.46 : 2.76;
        const cap = broad ? 1.88 : 1.6;
        for (let k = 0; k < 3; k++) {
            const h = base + 0.11 * k;
            builder.at(0, 0, 0, k * Math.PI * 2 / 3)
                .quad([-w, h, 0.81], [-w, t - 0.2, -0.269], [w, t, -0.269], [w, h + 0.23, 0.81]).pop();
        }
        builder.quad([-w, cap - 0.437, w], [-w, cap, -w], [w, cap + 0.341, -w], [w, cap - 0.132, w]);
        return leafCards(builder.build(), stem, true);
    }
    const count = broad ? 41 : 45;
    for (let i = 0; i < count; i += 1) {
        const t = (i + 0.5) / count;
        const c = i * 2.39996 + 0.52 * hash(i, 33);
        const turn = (hash(i, 18) - 0.5) * (broad ? 1.35 : 1.13);
        const size = 0.75 + 0.45 * hash(i, 17);
        if (broad) {
            const y = 0.944 + 1.12 * t + 0.19 * (hash(i, 903) - 0.5);
            const reach = (0.608 - 0.89 * (t - 0.38) ** 2) * size;
            const width = 0.43 * size;
            const w = width * Math.cos(turn);
            const h = width * Math.sin(turn);
            const tilt = 1.53 * (hash(i, 126) - 0.51) + 0.61 * t;
            const dy = Math.cos(tilt) * width;
            const dz = Math.sin(tilt) * width;
            const angle = 1.57 * (hash(i, 117) - 0.5);
            builder.at(0, y, 0, c).at(0, 0, reach, angle);
            builder.quad([-w, -dy - h, dz], [-w, dy - h, -dz], [w, dy + h, -dz], [w, -dy + h, dz]);
            builder.pop();
        } else {
            const y = 0.73 + 1.76 * t;
            const length = (0.15 + 0.77 * (1 - t)) * size;
            const width = length * 0.53;
            const w = width * Math.cos(turn);
            const h = width * Math.sin(turn);
            const drop = (0.33 + 0.39 * hash(i, 11)) * (1 - t) - 0.11;
            builder.at(0, y, 0, c);
            builder.quad([-w, -h, 0], [-w, -drop - h, length], [w, -drop + h, length], [w, h, 0]);
            if (i % 3 === 0) {
                const rise = 0.28 * length;
                builder.quad([0, -rise, 0], [0, -drop - rise, length], [0, -drop + rise, length], [0, rise, 0]);
            }
        }
        builder.pop();
    }
    return leafCards(builder.build(), stem, false);
}

function bareCrown(): BufferGeometry {
    const builder = new Builder();
    builder.paint(BARK);
    builder.loft(0, 0, [[-0.12, 0.145, 0.143, 0], [0.274, 0.077, 0.071, -0.024],
        [0.65, 0.057, 0.061, 0.004], [1.58, 0.019, 0.016, 0.08]], 6);
    const limbs = [];
    for (let i = 0; i < 10; i++) {
        const angle = i * 2.39996;
        const y = 0.436 + 0.116 * i;
        const x = 0.076 * (y - 0.62);
        const rise = 0.29 + 0.28 * hash(i, 511);
        const reach = 0.36 + hash(i, 703) * 0.21 - 0.22 * (i / 9) ** 2;
        builder.at(x, y, 0, angle)
            .beam([0, 0, 0], [0, rise, reach], 0.064 - 0.003 * i, 3).pop();
        limbs.push({ x, y: y + rise, reach, angle });
    }
    const stem = builder.vertexCount;
    for (const [i, limb] of limbs.entries()) {
        const { x, y, reach, angle } = limb;
        builder.at(x, y, 0, angle).at(0, 0, reach, 0);
        for (let j = 0; j < 3; j++) {
            const h = (0.44 + 0.29 * hash(i, j + 382)) * (1 + 0.04 * i);
            const w = h * (0.49 + 0.23 * hash(i, j + 289));
            const r = h * (0.86 - i * 0.058);
            const a = j * 2.094 + 0.31 * hash(i, j);
            const dx = w * Math.cos(a);
            const dz = w * Math.sin(a);
            const bend = (j - 1) * h * 0.46;
            builder.quad([-dx, -0.019, -dz], [bend - dx, h, r - dz], [bend + dx, h, r + dz], [dx, -0.019, dz]);
        }
        builder.pop().pop();
    }
    return leafCards(builder.build(), stem, false);
}

function density(x: number, z: number): number {
    return 0.6 * noise(x / 17 + 3, z / 17 - 11) + 0.4 * noise(x / 6.5 - 9, z / 6.5 + 2);
}

function plantings(heights: Heights): Planting[] {
    const side = heights.side;
    const found: Planting[] = [];
    for (let cell = 0; cell < side * side; cell += 1) {
        if (heights.kinds[cell] !== GROUND.rock) {
            continue;
        }
        const i = cell % side;
        const j = (cell - i) / side;
        let inner = true;
        for (let nj = Math.max(j - 1, 0); nj <= Math.min(j + 1, side - 1); nj += 1) {
            for (let ni = Math.max(i - 1, 0); ni <= Math.min(i + 1, side - 1); ni += 1) {
                const kind = heights.kinds[nj * side + ni]!;
                inner &&= !walkable(kind) && kind !== GROUND.cliff && kind !== GROUND.river;
            }
        }
        if (!inner || density(i, j) < -0.15 || hash(i * 3 + 7, j * 5 + 1) > 0.75) {
            continue;
        }
        const x = i + 0.15 + 0.7 * hash(i * 11 + 2, j * 7 + 9);
        const z = j + 0.15 + 0.7 * hash(i * 5 + 13, j * 17 + 4);
        found.push({ x, y: groundAt(heights, x, z) - 0.1, z, size: 0.66 + 0.74 * hash(i * 23, j * 29), turn: hash(i * 31, j * 37) * Math.PI * 2, tone: hash(i * 41, j * 43), broad: hash(i * 47, j * 53) < 0.25 });
    }
    const steps = Math.ceil((side + 2 * OUTER_FOREST_REACH) / OUTER_SPACING);
    for (let b = 0; b < steps; b += 1) {
        for (let a = 0; a < steps; a += 1) {
            const x = -OUTER_FOREST_REACH + (a + 0.2 + 0.6 * hash(a * 3 + 1, b * 7 + 5)) * OUTER_SPACING;
            const z = -OUTER_FOREST_REACH + (b + 0.2 + 0.6 * hash(a * 13 + 2, b * 3 + 11)) * OUTER_SPACING;
            const away = Math.hypot(x - Math.min(Math.max(x, 0), side), z - Math.min(Math.max(z, 0), side));
            if (away < 1.5 + 4.5 * hash(a, b) || density(x, z) < 0.08 + 0.17 * noise(x / 35, z / 35) - away * 0.003) {
                continue;
            }
            const y = outerHeight(heights, x, z);
            const slope = Math.abs(outerHeight(heights, x + 1, z) - y) + Math.abs(outerHeight(heights, x, z + 1) - y);
            if (y < 0.2 || slope > 1.6) {
                continue;
            }
            found.push({ x, y: y - 0.1, z, size: 0.87 + 0.93 * hash(a * 17, b * 19), turn: hash(a * 23, b * 29) * Math.PI * 2, tone: hash(a * 31, b * 37), broad: hash(a * 41, b * 43) < 0.35 });
        }
    }
    return found;
}

function instanced(geometry: BufferGeometry, material: MeshLambertMaterial, trees: Planting[]): InstancedMesh {
    const mesh = new InstancedMesh(geometry, material, Math.max(trees.length, 1));
    mesh.count = trees.length;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(Math.max(trees.length, 1) * 3), 3);
    const matrix = new Matrix4();
    const turn = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const tint = new Color();
    trees.forEach((tree, index) => {
        const scale = (tree.size * TREE_HEIGHT) / 2.2;
        matrix.compose(new Vector3(tree.x, tree.y, tree.z), turn.setFromAxisAngle(up, tree.turn), new Vector3(scale, scale * (0.9 + 0.25 * tree.tone), scale));
        mesh.setMatrixAt(index, matrix);
        const amber = tree.broad ? Math.max(0, tree.tone - 0.48) * 2.2 : 0;
        tint.setRGB(0.78 + 0.64 * tree.tone + 1.48 * amber, 0.82 + 0.64 * tree.tone, 1.12 - 0.51 * tree.tone);
        mesh.setColorAt(index, tint);
    });
    return mesh;
}

export function forest(heights: Heights, uniforms: GroundUniforms, groves: readonly Planting[]): Forest {
    const trees = plantings(heights).concat(groves);
    const result = {
        conifers: instanced(crown(false, false), foliageMaterial("fir", uniforms), trees.filter((tree) => !tree.broad)),
        broadleaves: instanced(uniforms.winter.value ? bareCrown() : crown(true, false), foliageMaterial("leaf", uniforms), trees.filter((tree) => tree.broad)),
    };
    result.conifers.customDepthMaterial = screenedDepth(uniforms, false);
    result.broadleaves.customDepthMaterial = screenedDepth(uniforms, false);
    return result;
}
