import {
    AdditiveBlending,
    BufferAttribute,
    BufferGeometry,
    Float32BufferAttribute,
    InstancedBufferAttribute,
    InstancedMesh,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
    MeshPhongMaterial,
    Quaternion,
    Vector3,
    type Material,
} from "three";
import type { Scene } from "../scene.js";
import { boulders, scattered, type Rocks } from "./cliffs.js";
import { crops } from "./crops.js";
import { meadow, tuftGeometry, herbs, rushes as reedGeometry, type Clump } from "./meadow.js";
import { outerHeight } from "./environment.js";
import type { Stand } from "./flora.js";
import { meadowMaterial } from "./foliage.js";
import type { Surface } from "./surface.js";
import { groundShader, type GroundUniforms } from "./ground.js";
import { bedAt, blendAt, GROUND, groundAt, hash, heightsOf, LEVEL, noise, SAMPLES_PER_CELL, walkable, type Heights } from "./heights.js";
import { Builder, linear, type Rgb } from "./kit.js";
import { APRON } from "./mouths.js";
import type { SkyUniforms } from "./sky.js";
import { waterShader } from "./water.js";

const BOULDER_CHANCE = 0.1;
const FOOT_BOULDER_CHANCE = 0.57;
const TUFT_CHANCE = 0.68;
const TOR = LEVEL.high + 0.35;
const OUTER_BANK_REACH = 40;

const TUFT_TONE: Record<number, Rgb> = {
    [GROUND.low]: linear(0x76844a),
    [GROUND.high]: linear(0xb29c5d),
};

const SOIL_KINDS = 8;
const SOIL = { grass: 0, meadow: 1, dirt: 2, gravel: 3, bed: 4, rock: 5, ore: 6, slab: 7 } as const;
const SOIL_OF_GROUND = [SOIL.grass, SOIL.meadow, SOIL.dirt, SOIL.gravel, SOIL.bed, SOIL.rock, SOIL.rock];
const OCCLUSION_DIRECTIONS = 8;
const OCCLUSION_DISTANCES = [0.5, 1.2, 2.5, 5];

function soilOfCells(scene: Scene, heights: Heights): Uint8Array {
    const ore = scene.map.terrain_names.indexOf("ore");
    const hub = scene.map.terrain_names.indexOf("hub");
    const soils = new Uint8Array(heights.side * heights.side);
    for (let cell = 0; cell < soils.length; cell += 1) {
        const kind = heights.kinds[cell]!;
        const terrain = scene.terrain[cell];
        // Why: 台地的草一直长到崖边，断崖陡的地方由地面材质露出岩石；整圈涂成岩石，看着就是一道石墙。
        const sod = kind === GROUND.cliff && heights.cells[cell]! < TOR;
        soils[cell] = walkable(kind) && terrain === hub ? SOIL.slab : walkable(kind) && terrain === ore ? SOIL.ore : sod ? SOIL.meadow : SOIL_OF_GROUND[kind]!;
    }
    return soils;
}

// Why: 环境光遮蔽按地面高度场算：从一点向八个方向看，各方向上被地面挡住的仰角越大，这一点照到的天空光越少；在格子角点上算好，再按位置插值给顶点。
function occlusionField(heights: Heights): Float32Array {
    const { side, stride, samples } = heights;
    const step = SAMPLES_PER_CELL;
    const width = side + 1;
    const open = new Float64Array(width * width);
    const slope = new Float64Array(width * width);
    const column = new Int32Array(width);
    const fraction = new Float64Array(width);
    for (let k = 0; k < OCCLUSION_DIRECTIONS; k += 1) {
        const angle = (k * 2 * Math.PI) / OCCLUSION_DIRECTIONS;
        slope.fill(0);
        for (const distance of OCCLUSION_DISTANCES) {
            const dx = Math.cos(angle) * distance;
            const dz = Math.sin(angle) * distance;
            for (let x = 0; x <= side; x += 1) {
                const fx = Math.min(Math.max(x + dx, 0), side) * step;
                column[x] = Math.min(Math.floor(fx), stride - 2);
                fraction[x] = fx - column[x]!;
            }
            for (let z = 0; z <= side; z += 1) {
                const fz = Math.min(Math.max(z + dz, 0), side) * step;
                const j = Math.min(Math.floor(fz), stride - 2);
                const v = fz - j;
                const row = j * stride;
                const base = z * step * stride;
                for (let x = 0; x <= side; x += 1) {
                    const i = row + column[x]!;
                    const u = fraction[x]!;
                    const a = samples[i]!;
                    const b = samples[i + 1]!;
                    const c = samples[i + stride]!;
                    const d = samples[i + stride + 1]!;
                    const y = u >= v ? a + (b - a) * u + (d - b) * v : a + (c - a) * v + (d - c) * u;
                    const at = z * width + x;
                    slope[at] = Math.max(slope[at]!, (y - samples[base + x * step]!) / distance);
                }
            }
        }
        for (let i = 0; i < open.length; i += 1) {
            const s = slope[i]!;
            open[i] += 1 - s / Math.sqrt(1 + s * s);
        }
    }
    return Float32Array.from(open, value => value / OCCLUSION_DIRECTIONS);
}

function occlusionAt(field: Float32Array, side: number, x: number, z: number): number {
    const stride = side + 1;
    const i = Math.min(Math.floor(x), side - 1);
    const j = Math.min(Math.floor(z), side - 1);
    const u = x - i;
    const v = z - j;
    const top = field[j * stride + i]! * (1 - u) + field[j * stride + i + 1]! * u;
    const bottom = field[(j + 1) * stride + i]! * (1 - u) + field[(j + 1) * stride + i + 1]! * u;
    return top * (1 - v) + bottom * v;
}

export interface SoilBuffers {
    soilA: number[];
    soilB: number[];
    shade: number[];
}

export function pushSoil(buffers: SoilBuffers, weights: Float32Array, shade: number): void {
    let total = 0;
    for (let k = 0; k < SOIL_KINDS; k += 1) {
        total += weights[k]!;
    }
    for (let k = 0; k < SOIL_KINDS; k += 1) {
        (k < 4 ? buffers.soilA : buffers.soilB).push(Math.round((weights[k]! / Math.max(total, 1e-6)) * 255));
    }
    buffers.shade.push(Math.round(Math.min(Math.max(shade, 0), 1) * 255));
}

export function soilGeometry(positions: Float32Array, index: Uint32Array, buffers: SoilBuffers): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setAttribute("soilA", new BufferAttribute(Uint8Array.from(buffers.soilA), 4, true));
    geometry.setAttribute("soilB", new BufferAttribute(Uint8Array.from(buffers.soilB), 4, true));
    geometry.setAttribute("shade", new BufferAttribute(Uint8Array.from(buffers.shade), 1, true));
    geometry.setIndex(new BufferAttribute(index, 1));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
}

// Why: 丘陵沿原网格三角形插值，是否细分由原始地形决定。
export function terrainMesh(scene: Scene, heights: Heights, material: Material): Mesh {
    const { side, stride, samples } = heights;
    const step = SAMPLES_PER_CELL;
    const soils = soilOfCells(scene, heights);
    const baseline = heightsOf(scene).samples;
    const occlusion = occlusionField(heights);
    const vertexOf = new Int32Array(stride * stride).fill(-1);
    const positions: number[] = [];
    const buffers: SoilBuffers = { soilA: [], soilB: [], shade: [] };
    const weights = new Float32Array(SOIL_KINDS);
    const rock = heights.kinds.map(kind => (kind === GROUND.rock ? 1 : 0));
    const vertex = (si: number, sj: number): number => {
        const at = sj * stride + si;
        if (vertexOf[at]! >= 0) {
            return vertexOf[at]!;
        }
        const x = si / step;
        const z = sj / step;
        weights.fill(0);
        const bare = Math.min(1, Math.max(0, (baseline[at]! - 0.12) * 2.2));
        blendAt(side, heights.kinds, heights.cells, x, z, (cell, weight) => {
            weights[soils[cell]!] += rock[cell] === 1 ? weight * bare : weight;
            weights[SOIL.grass] += rock[cell] === 1 ? weight * (1 - bare) : 0;
        });
        pushSoil(buffers, weights, occlusionAt(occlusion, side, x, z));
        positions.push(x, samples[at]!, z);
        vertexOf[at] = positions.length / 3 - 1;
        return vertexOf[at]!;
    };
    const index: number[] = [];
    const square = (a: number, b: number, c: number, d: number): void => {
        index.push(a, d, b, a, c, d);
    };
    for (let cell = 0; cell < side * side; cell += 1) {
        const i = cell % side;
        const j = (cell - i) / side;
        const si0 = i * step;
        const sj0 = j * step;
        const first = baseline[sj0 * stride + si0]!;
        let level = true;
        for (let sj = sj0; sj <= sj0 + step && level; sj += 1) {
            for (let si = si0; si <= si0 + step; si += 1) {
                if (Math.abs(baseline[sj * stride + si]! - first) > 1e-5) {
                    level = false;
                    break;
                }
            }
        }
        if (level) {
            square(vertex(si0, sj0), vertex(si0 + step, sj0), vertex(si0, sj0 + step), vertex(si0 + step, sj0 + step));
            continue;
        }
        for (let sj = sj0; sj < sj0 + step; sj += 1) {
            for (let si = si0; si < si0 + step; si += 1) {
                square(vertex(si, sj), vertex(si + 1, sj), vertex(si, sj + 1), vertex(si + 1, sj + 1));
            }
        }
    }
    const geometry = soilGeometry(new Float32Array(positions), Uint32Array.from(index), buffers);
    const mesh = new Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    return mesh;
}

function wetCell(heights: Heights, cell: number): boolean {
    const kind = heights.kinds[cell];
    return kind === GROUND.river || kind === GROUND.ford;
}

// Why: 水面每格一块，铺满河谷、浅滩和它们周围一圈格子，岸边的地面高出水面的地方把水挡住，水边就是地面和水面的交线；按水深给颜色和透明度，浅处的水浅、看得见底；地面贴图也画在水面上，单位涉水的波纹浮在水上（《引擎实现说明》8.9）。
export function waterMesh(heights: Heights, surface: Surface, uniforms: GroundUniforms, sky: SkyUniforms): Mesh {
    const side = heights.side;
    const beyond = new Map<number, number>();
    const positions: number[] = [];
    const colors: number[] = [];
    const deep = linear(uniforms.winter.value ? 0x1b2f38 : 0x1d3a38);
    const shallow = linear(uniforms.winter.value ? 0x4a5f66 : 0x5b6c50);
    const bed = (x: number, z: number): number => {
        if (x >= 0 && z >= 0 && x <= side && z <= side) return bedAt(heights, x, z);
        const key = (z + APRON) * (side + 2 * APRON + 1) + x;
        const known = beyond.get(key) ?? outerHeight(heights, x, z);
        beyond.set(key, known);
        return known;
    };
    const corner = (ci: number, cj: number): void => {
        const depth = Math.max(LEVEL.water - bed(ci, cj), 0);
        const t = Math.min(depth / 0.55, 1);
        positions.push(ci, LEVEL.water, cj);
        colors.push(shallow[0] + (deep[0] - shallow[0]) * t, shallow[1] + (deep[1] - shallow[1]) * t, shallow[2] + (deep[2] - shallow[2]) * t, 0.3 + 0.66 * Math.sqrt(t));
    };
    const square = (i: number, j: number): void => {
        for (const [ci, cj] of [
            [i, j],
            [i, j + 1],
            [i + 1, j + 1],
            [i, j],
            [i + 1, j + 1],
            [i + 1, j],
        ] as const) {
            corner(ci, cj);
        }
    };
    for (let cell = 0; cell < side * side; cell += 1) {
        const i = cell % side;
        const j = (cell - i) / side;
        let near = false;
        for (let nj = Math.max(j - 1, 0); nj <= Math.min(j + 1, side - 1) && !near; nj += 1) {
            for (let ni = Math.max(i - 1, 0); ni <= Math.min(i + 1, side - 1); ni += 1) {
                near ||= wetCell(heights, nj * side + ni);
            }
        }
        if (near) square(i, j);
    }
    outside(side, APRON, (i, j) => {
        if (surface.distanceToWater(i, j) < 2.5) square(i, j);
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 4));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const material = new MeshPhongMaterial({ vertexColors: true, transparent: true, depthWrite: true, specular: 0x8f887f, shininess: 128 });
    material.onBeforeCompile = (shader) => {
        groundShader(shader, uniforms, { decals: true, detail: false });
        waterShader(shader, sky);
    };
    material.customProgramCacheKey = () => "snw-water";
    const mesh = new Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    return mesh;
}

// 图外 reach 格以内的每一格。
function outside(side: number, reach: number, visit: (i: number, j: number) => void): void {
    for (let j = -reach; j < side + reach; j += 1) {
        for (let i = -reach; i < side + reach; i += 1) {
            if (i < 0 || j < 0 || i >= side || j >= side) visit(i, j);
        }
    }
}

export interface Props {
    rocks: Stand[];
    tufts: InstancedMesh;
    herbs: InstancedMesh;
    reeds: InstancedMesh;
    crops: InstancedMesh;
}

export function groundProps(scene: Scene, heights: Heights, uniforms: GroundUniforms, rockMaterial: Material, surface: Surface, stones: Rocks["stones"]): Props {
    const side = heights.side;
    const ore = scene.map.terrain_names.indexOf("ore");
    const hub = scene.map.terrain_names.indexOf("hub");
    const rocks: Matrix4[] = [];
    const tufts: Clump[] = [];
    const winter = uniforms.winter.value;
    const fringe: Clump[] = [];
    const reeds: Clump[] = [];
    for (let cell = 0; cell < side * side; cell += 1) {
        const i = cell % side;
        const j = (cell - i) / side;
        const kind = heights.kinds[cell]!;
        const x = i + 0.2 + 0.6 * hash(i * 7 + 3, j * 13 + 5);
        const z = j + 0.2 + 0.6 * hash(i * 17 + 11, j * 3 + 1);
        const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), hash(i * 5 + 2, j * 11 + 9) * Math.PI * 2);
        const wall = surface.rock[cell] === 0;
        const foot = wall && [cell - 1, cell + 1, cell - side, cell + side].some(near => surface.rock[near] === 1);
        if (wall && kind === GROUND.rock && hash(i * 19 + 4, j * 23 + 6) < (foot ? FOOT_BOULDER_CHANCE * (1 + 1.4 * noise(i / 6, j / 6)) : BOULDER_CHANCE)) {
            // Why: 大石头少、碎块多，东倒西歪地半埋在土里；一般大小、平平地摆着，像一排踏脚石。
            const size = 0.2 + 0.95 * Math.pow(hash(i * 29, j * 31), 2.6);
            const lean = new Quaternion().setFromAxisAngle(new Vector3(hash(i + 7, j) - 0.5, 0, hash(i, j + 7) - 0.5).normalize(), 0.75 * hash(i * 3, j * 5));
            rocks.push(new Matrix4().compose(new Vector3(x, groundAt(heights, x, z) - 0.3 * size, z), lean.multiply(turn), new Vector3(size, size * (0.6 + 0.8 * hash(i * 37, j * 41)), size * (0.79 + 0.63 * hash(i, j + 121)))));
            continue;
        }
        const bank = surface.shore[cell]! < 2.5;
        if (bank && surface.rural.reserved[cell]) continue;
        const path = surface.distanceToRoad(x, z);
        if (bank || surface.rock[cell]! < 2 || (path < 1.9 && hash(i, j) > 0.75)) {
            const talus = !wall && surface.rock[cell]! < 1.5;
            const gravel = bank || talus ? 3 : 1;
            for (let p = 0; p < gravel; p += 1) {
                const px = i + hash(cell, p + 473);
                const pz = j + hash(cell, p + 144);
                const base = groundAt(heights, px, pz);
                if (base < LEVEL.water - 0.17 || base > 0.7 || wall) continue;
                const radius = 0.048 + Math.pow(hash(cell, p + 218), 2.8) * (bank ? 0.29 : talus ? 0.37 : 0.10);
                const shape = new Vector3(radius * 1.22, radius * (0.55 + hash(cell, 161)), radius);
                rocks.push(new Matrix4().compose(new Vector3(px, base - 0.06 * radius, pz), turn, shape));
            }
        }
        const ledge = kind === GROUND.cliff && heights.cells[cell]! > LEVEL.high - 0.3 && heights.cells[cell]! < TOR;
        const plain = (kind === GROUND.low || kind === GROUND.high || ledge || (kind === GROUND.rock && !wall)) && scene.terrain[cell] !== ore && scene.terrain[cell] !== hub;
        const rushes = bank && noise(x * 0.65, z * 0.65) > -0.1 && kind !== GROUND.ford && groundAt(heights, x, z) > LEVEL.water - 0.1;
        const grove = noise(x * 0.35, z * 0.35);
        if ((!plain && !rushes) || path < 1.32 || (!rushes && hash(i * 43 + 8, j * 47 + 2) > TUFT_CHANCE + grove * 0.56)) continue;
        const mask = (Math.floor(x * 2) + Math.floor(z * 2) * side * 2) * 4;
        const field = surface.rural.mask[mask + 1]! > 127;
        if (field || (winter && !rushes && hash(i, j + 583) > 0.23 + 0.25 * grove)) continue;
        const base = winter ? [0.26, 0.174, 0.093] as const : TUFT_TONE[rushes || ledge || kind === GROUND.high ? GROUND.high : GROUND.low]!;
        const size = Math.max(0.45, 0.82 + grove * 0.53 + 0.63 * hash(i * 53, j * 59));
        const lift = 0.74 + 0.54 * hash(i * 61, j * 67);
        const pos = new Vector3(x, groundAt(heights, x, z) - 0.018, z);
        const scale = new Vector3(size, rushes ? size * 1.52 : size * 0.83, size);
        if (winter) scale.y *= 0.66;
        tufts.push({ matrix: new Matrix4().compose(pos, turn, scale), color: [base[0] * lift, base[1] * lift, base[2] * lift] });
        if (rushes) {
            scale.set(size * 0.96, 0.59 + 0.55 * hash(cell, 735), size * 0.96);
            if (heights.growth) heights.growth[cell] = 187 * scale.y;
            reeds.push({ matrix: new Matrix4().compose(pos, turn, scale), color: [lift, lift * 0.89, lift * 0.74] });
        } else if (!winter && hash(cell, 156) < 0.115 + grove * 0.19 + (surface.rock[cell]! < 3 ? 0.24 : 0)) {
            scale.set(size, 0.57 + 0.88 * hash(cell, 234), size);
            fringe.push({ matrix: new Matrix4().compose(pos, turn, scale), color: [lift * 1.09, lift, lift * 0.97] });
        }
    }
    // Why: 图外的河岸也长芦苇、散着石头，岸线的样子不在图边上突然变掉。
    outside(side, OUTER_BANK_REACH, (i, j) => {
        if (surface.distanceToWater(i, j) > 1.8) return;
        for (let p = 0; p < 4; p += 1) {
            const x = i + hash(i * 7 + p, j * 13 + 473);
            const z = j + hash(i * 11 + 144, j * 5 + p);
            const base = outerHeight(heights, x, z);
            if (base < LEVEL.water - 0.1 || base > 0.7) continue;
            const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), hash(i + p, j * 11 + 9) * Math.PI * 2);
            if (p < 3) {
                const radius = 0.048 + Math.pow(hash(i * 3 + p, j * 7 + 218), 2.8) * 0.29;
                rocks.push(new Matrix4().compose(new Vector3(x, base - 0.06 * radius, z), turn, new Vector3(radius * 1.22, radius * (0.55 + hash(i, j + 161)), radius)));
            } else if (noise(x * 0.65, z * 0.65) > -0.1) {
                const size = 0.96 * Math.max(0.45, 0.82 + noise(x * 0.35, z * 0.35) * 0.53 + 0.63 * hash(i * 53, j * 59));
                const lift = 0.74 + 0.54 * hash(i * 61, j * 67);
                reeds.push({ matrix: new Matrix4().compose(new Vector3(x, base - 0.018, z), turn, new Vector3(size, 0.59 + 0.55 * hash(i, j + 735), size)), color: [lift, lift * 0.89, lift * 0.74] });
            }
        }
    });
    return {
        rocks: boulders(stones, rockMaterial, scattered(stones.length, rocks)),
        crops: crops(heights, surface.rural, uniforms),
        tufts: meadow(tuftGeometry(true), meadowMaterial(uniforms, 108, false), tufts),
        herbs: meadow(herbs(), meadowMaterial(uniforms, 47, false), fringe),
        reeds: meadow(reedGeometry(true), meadowMaterial(uniforms, 92, false), reeds),
    };
}

function beaconMaterial(uniforms: GroundUniforms): MeshBasicMaterial {
    const material = new MeshBasicMaterial({ transparent: true, blending: AdditiveBlending, depthWrite: false });
    material.onBeforeCompile = shader => {
        groundShader(shader, uniforms, { decals: false, detail: false });
        shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vBeacon;")
            .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBeacon = position;");
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vBeacon;")
            .replace("#include <color_fragment>", `#include <color_fragment>
float up = vBeacon.y / 9.0;
float pulse = 1.0 - smoothstep(0.0, 0.06, abs(fract(up - time * 0.35) - 0.5));
float beam = 1.0 - smoothstep(0.01, 0.44, length(vBeacon.xz));
diffuseColor.a *= (1.0 - smoothstep(0.02, 0.99, up)) * (0.09 + 0.20 * pulse + 0.32 * beam);
diffuseColor.rgb *= 1.25 + 0.52 * beam;`);
    };
    material.customProgramCacheKey = () => "snw-hub-light";
    return material;
}

export function hubBeams(scene: Scene, heights: Heights, uniforms: GroundUniforms): InstancedMesh {
    const beam = new Builder().paint([1, 1, 1])
        .prism(0, 0, 0, 0.42, 0.62, 9, 16, 0)
        .prism(0, 0, 0, 0.13, 0.045, 9, 8, 0).build();
    const beams = new InstancedMesh(beam, beaconMaterial(uniforms), Math.max(scene.map.hubs.length, 1));
    beams.instanceColor = new InstancedBufferAttribute(new Float32Array(Math.max(scene.map.hubs.length, 1) * 3).fill(1), 3);
    beams.count = scene.map.hubs.length;
    beams.frustumCulled = false;
    beams.renderOrder = 2;
    scene.map.hubs.forEach((hub, index) => {
        const x = hub.x / scene.map.cell;
        const z = hub.y / scene.map.cell;
        beams.setMatrixAt(index, new Matrix4().makeTranslation(x, groundAt(heights, x, z) + 0.54, z));
    });
    return beams;
}
