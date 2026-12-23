import { BufferGeometry, Color, Float32BufferAttribute, InstancedBufferAttribute, InstancedMesh, MathUtils, Matrix4, Quaternion, Vector3, type MeshLambertMaterial } from "three";
import { outerHeight } from "./environment.js";
import { foliageMaterial } from "./foliage.js";
import { type GroundUniforms } from "./ground.js";
import { GROUND, groundAt, hash, noise, walkable, type Heights } from "./heights.js";
import { offStream } from "./mouths.js";
import { ATLAS_SIZE, loadAtlas, type Atlas } from "./scans.js";
import { screenedDepth } from "./screening.js";
import type { Season } from "./surface.js";
import type { Planting } from "./woods.js";

const TREE_HEIGHT = 2.65;
export const OUTER_FOREST_REACH = 72;
const OUTER_SPACING = 2.35;

type Row = readonly number[];

// Why: 扫描的树按枝叶簇压成面片，每行是中心、两条半轴、图集矩形和四角的树冠开阔度；远景只剩整棵树的几个剪影面。
export interface Shape {
    cards: readonly Row[];
    far?: readonly Row[];
    trunk?: { position: Row; normal: Row; open: Row; index: Row };
}

type Shapes = Record<string, Shape>;

export interface Flora {
    needles: Atlas;
    leaves: Atlas;
    shapes: { needles: Shapes; leaves: Shapes };
}

export interface Stand {
    mesh: InstancedMesh;
    distant: BufferGeometry;
}

export interface Forest {
    stands: Stand[];
    bushes: InstancedMesh[];
}

const TREES = [["needles", "spruce"], ["needles", "young"], ["needles", "tall"], ["leaves", "oak"], ["leaves", "ash"]] as const;
const BUSHES: Record<Season, readonly string[]> = {
    autumn: ["thicket", "bush", "brush", "heather"],
    winter: ["thicket", "brush", "heather"],
};

export async function loadFlora(season: Season): Promise<Flora> {
    const broad = season === "winter" ? "twigs" : "leaves";
    const [needles, leaves, response] = await Promise.all([loadAtlas("needles", ATLAS_SIZE), loadAtlas(broad, ATLAS_SIZE), fetch(new URL("../models/flora.json", import.meta.url))]);
    const shapes = await response.json() as Record<string, Shapes>;
    return { needles, leaves, shapes: { needles: shapes.needles!, leaves: shapes[broad]! } };
}

// Why: 树冠朝外的柔和法线和面片自身的朝向分开存，着色器按比例混合，叶簇既有体积又有枝叶的细碎明暗。
export function plant(shape: Shape, distant: boolean): BufferGeometry {
    const cards = distant ? shape.far! : shape.cards;
    const position: number[] = [];
    const normal: number[] = [];
    const facing: number[] = [];
    const sprig: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    const center = new Vector3();
    const heart = new Vector3();
    const across = new Vector3();
    const up = new Vector3();
    const front = new Vector3();
    const corner = new Vector3();
    for (const card of cards) heart.add(center.fromArray(card));
    heart.divideScalar(cards.length).y *= 0.72;
    for (const card of cards) {
        center.fromArray(card, 0);
        across.fromArray(card, 3);
        up.fromArray(card, 6);
        front.crossVectors(across, up).normalize();
        const [u0, v0, u1, v1, ...open] = card.slice(9) as [number, number, number, number, ...number[]];
        const base = position.length / 3;
        for (const [k, [a, b]] of ([[-1, 1], [1, 1], [1, -1], [-1, -1]] as const).entries()) {
            corner.copy(center).addScaledVector(across, a).addScaledVector(up, b);
            position.push(corner.x, corner.y, corner.z);
            corner.sub(heart).normalize();
            normal.push(corner.x, corner.y, corner.z);
            facing.push(front.x, front.y, front.z);
            sprig.push(...across.clone().normalize().toArray(), open[k]!);
            uv.push(a < 0 ? u0 : u1, b > 0 ? v0 : v1);
        }
        index.push(base + 3, base + 2, base + 1, base + 3, base + 1, base);
    }
    if (shape.trunk && !distant) {
        const { trunk } = shape;
        const base = position.length / 3;
        for (const [i, open] of trunk.open.entries()) {
            corner.fromArray(trunk.normal, i * 3);
            const turn = Math.atan2(corner.z, corner.x) / Math.PI;
            const y = trunk.position[i * 3 + 1]!;
            sprig.push(-Math.sin(turn * Math.PI), 0, Math.cos(turn * Math.PI), open);
            uv.push(0.942 + 0.054 * Math.abs(turn), 0.942 + 0.054 * Math.abs(1 - (Math.abs(y) * 1.9) % 2));
        }
        position.push(...trunk.position);
        normal.push(...trunk.normal);
        facing.push(...trunk.normal);
        index.push(...trunk.index.map(i => i + base));
    }
    return new BufferGeometry().setAttribute("position", new Float32BufferAttribute(position, 3))
        .setAttribute("normal", new Float32BufferAttribute(normal, 3))
        .setAttribute("facing", new Float32BufferAttribute(facing, 3))
        .setAttribute("sprig", new Float32BufferAttribute(sprig, 4))
        .setAttribute("uv", new Float32BufferAttribute(uv, 2))
        .setIndex(index);
}

export function species(broad: boolean, chance: number, size: number): number {
    if (broad) return chance < 0.63 ? 3 : 4;
    if (size < 0.54 || chance > 0.79) return 1;
    return chance < 0.52 ? 0 : 2;
}

// Why: 秋天的阔叶树从橄榄绿过渡到金黄，少数转成锈红；针叶树只有偏蓝和偏黄的差别。
export function foliageTint(target: Color, broad: boolean, tone: number, winter: boolean): Color {
    const shade = 0.83 + 0.39 * ((tone * 7.31) % 1);
    if (!broad || winter) return target.setRGB(0.88 + 0.36 * tone, 1.02 + 0.09 * tone, 1.38 - 0.55 * tone).multiplyScalar(shade);
    const gold = Math.min(1, Math.max(0, (tone - 0.24) / 0.34));
    const rust = Math.min(1, Math.max(0, (tone - 0.68) / 0.23));
    return target.setRGB(1.16 + 2.18 * gold + 0.34 * rust, 1.08 + 0.74 * gold - 0.81 * rust, 0.92 - 0.31 * gold).multiplyScalar(shade);
}

function density(x: number, z: number): number {
    return 0.6 * noise(x / 17 + 3, z / 17 - 11) + 0.4 * noise(x / 6.5 - 9, z / 6.5 + 2);
}

// Why: 镜头总从南边往北看，台地北缘和地图南边的高树会把背后的部队整队挡住；离能走的地面越近树越矮，紧挨着的地方只留灌木。
function headroom(gap: number, base: number): number {
    return (1.19 * gap + 0.5 - base) / 3.9;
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
        const x = i + 0.15 + 0.7 * hash(i * 11 + 2, j * 7 + 9);
        const z = j + 0.15 + 0.7 * hash(i * 5 + 13, j * 17 + 4);
        const y = groundAt(heights, x, z) - 0.1;
        // Why: 树长在山脚和沟里的缓坡上，往上越来越稀；山脊和陡坡露出岩石，看得出山的形状。
        const fall = Math.hypot(groundAt(heights, x + 0.7, z) - groundAt(heights, x - 0.7, z), groundAt(heights, x, z + 0.7) - groundAt(heights, x, z - 0.7)) / 1.4;
        const chance = 0.86 * MathUtils.smoothstep(density(i, j), -0.22, 0.2) * (1 - MathUtils.smoothstep(fall, 0.45, 0.95)) * (1 - MathUtils.smoothstep(y, 1.5, 5));
        if (hash(i * 3 + 7, j * 5 + 1) > chance) continue;
        let gap = 1;
        while (gap < 9 && j >= gap && !walkable(heights.kinds[cell - gap * side]!)) gap += 1;
        const size = Math.min(0.66 + 0.74 * hash(i * 23, j * 29), headroom(gap, y));
        if (size < 0.3) continue;
        found.push({ x, y, z, size, turn: hash(i * 31, j * 37) * Math.PI * 2, tone: hash(i * 41, j * 43), broad: hash(i * 47, j * 53) < 0.25 });
    }
    const steps = Math.ceil((side + 2 * OUTER_FOREST_REACH) / OUTER_SPACING);
    for (let b = 0; b < steps; b += 1) {
        for (let a = 0; a < steps; a += 1) {
            const x = -OUTER_FOREST_REACH + (a + 0.2 + 0.6 * hash(a * 3 + 1, b * 7 + 5)) * OUTER_SPACING;
            const z = -OUTER_FOREST_REACH + (b + 0.2 + 0.6 * hash(a * 13 + 2, b * 3 + 11)) * OUTER_SPACING;
            const away = Math.hypot(x - Math.min(Math.max(x, 0), side), z - Math.min(Math.max(z, 0), side));
            // Why: 林缘跟着噪声进退，有的地方逼到地图边上，有的地方退出去十几格留成草坡；沿着地图边齐齐地长，看得出方形的边界。
            const meadow = 4 + 17 * Math.max(0, noise(x / 27 + 5, z / 27 - 8) + 0.35 * noise(x / 9, z / 9) + 0.25);
            const threshold = 0.05 + 0.17 * noise(x / 35, z / 35) - away * 0.003 + 0.55 * Math.max(0, 1 - away / meadow);
            if (away < 1.5 || density(x, z) + 0.12 * (hash(a, b) - 0.5) < threshold) {
                continue;
            }
            const y = outerHeight(heights, x, z);
            const slope = Math.abs(outerHeight(heights, x + 1, z) - y) + Math.abs(outerHeight(heights, x, z + 1) - y);
            if (slope > 1.6 || offStream(heights.mouths, x, z) < 2.4) {
                continue;
            }
            const size = Math.min(0.87 + 0.93 * hash(a * 17, b * 19), z > side ? headroom(z - side, y) : Infinity);
            if (size < 0.3) continue;
            found.push({ x, y: y - 0.1, z, size, turn: hash(a * 23, b * 29) * Math.PI * 2, tone: hash(a * 31, b * 37), broad: hash(a * 41, b * 43) < 0.35 });
        }
    }
    return found;
}

function instanced(geometry: BufferGeometry, material: MeshLambertMaterial, uniforms: GroundUniforms, plants: Planting[], stretch: number): InstancedMesh {
    const mesh = new InstancedMesh(geometry, material, Math.max(plants.length, 1));
    mesh.count = plants.length;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(Math.max(plants.length, 1) * 3), 3);
    mesh.customDepthMaterial = screenedDepth(uniforms, false);
    const matrix = new Matrix4();
    const turn = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const tint = new Color();
    plants.forEach((plant, index) => {
        const scale = plant.size * stretch;
        matrix.compose(new Vector3(plant.x, plant.y, plant.z), turn.setFromAxisAngle(up, plant.turn), new Vector3(scale, scale * (0.9 + 0.25 * plant.tone), scale));
        mesh.setMatrixAt(index, matrix);
        mesh.setColorAt(index, foliageTint(tint, plant.broad, plant.tone, uniforms.winter.value));
    });
    return mesh;
}

export function forest(heights: Heights, uniforms: GroundUniforms, flora: Flora, groves: readonly Planting[], scrub: readonly Planting[]): Forest {
    const kinds = TREES.map((): Planting[] => []);
    for (const tree of plantings(heights).concat(groves)) kinds[species(tree.broad, (tree.turn * 1.71) % 1, tree.size)]!.push(tree);
    const materials = { needles: foliageMaterial("needles", uniforms, flora.needles), leaves: foliageMaterial("leaves", uniforms, flora.leaves) };
    const stands = TREES.map(([group, name], i) => {
        const shape = flora.shapes[group][name]!;
        return { mesh: instanced(plant(shape, false), materials[group], uniforms, kinds[i]!, TREE_HEIGHT / 2.2), distant: plant(shape, true) };
    });
    const names = BUSHES[uniforms.winter.value ? "winter" : "autumn"];
    const bushes = names.map((name, i) => instanced(plant(flora.shapes.leaves[name]!, false), materials.leaves, uniforms,
        scrub.filter(bush => Math.floor((bush.turn * 3.37) % 1 * names.length) === i), 1));
    return { stands, bushes };
}
