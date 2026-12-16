import {
    AdditiveBlending,
    BufferAttribute,
    BufferGeometry,
    Float32BufferAttribute,
    IcosahedronGeometry,
    InstancedBufferAttribute,
    InstancedMesh,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
    MeshLambertMaterial,
    MeshPhongMaterial,
    Quaternion,
    Vector3,
    type Material,
} from "three";
import type { Scene } from "../scene.js";
import { crops } from "./crops.js";
import { meadow, tuftGeometry, herbs, rushes as reedGeometry, type Clump } from "./meadow.js";
import { meadowMaterial } from "./foliage.js";
import type { Surface } from "./surface.js";
import { groundShader, type GroundUniforms } from "./ground.js";
import { bedAt, blendAt, GROUND, groundAt, hash, heightsOf, LEVEL, noise, SAMPLES_PER_CELL, walkable, type Heights } from "./heights.js";
import { Builder, linear, type Rgb } from "./kit.js";
import type { SkyUniforms } from "./sky.js";
import { waterShader } from "./water.js";

const BOULDER_CHANCE = 0.1;
const FOOT_BOULDER_CHANCE = 0.57;
const TUFT_CHANCE = 0.68;

const TUFT_TONE: Record<number, Rgb> = {
    [GROUND.low]: linear(0x76844a),
    [GROUND.high]: linear(0xb29c5d),
};

const SOIL_KINDS = 8;
const SOIL = { grass: 0, meadow: 1, dirt: 2, gravel: 3, bed: 4, rock: 5, ore: 6, slab: 7 } as const;
const SOIL_OF_GROUND = [SOIL.grass, SOIL.meadow, SOIL.dirt, SOIL.gravel, SOIL.bed, SOIL.rock, SOIL.rock];
const OCCLUSION_DIRECTIONS = 8;
const OCCLUSION_DISTANCES = [0.5, 1.2, 2.5, 5];

function touchesWalkable(heights: Heights, cell: number): boolean {
    const side = heights.side;
    const i = cell % side;
    const j = (cell - i) / side;
    for (let nj = Math.max(j - 1, 0); nj <= Math.min(j + 1, side - 1); nj += 1) {
        for (let ni = Math.max(i - 1, 0); ni <= Math.min(i + 1, side - 1); ni += 1) {
            if (walkable(heights.kinds[nj * side + ni]!)) {
                return true;
            }
        }
    }
    return false;
}

function soilOfCells(scene: Scene, heights: Heights): Uint8Array {
    const ore = scene.map.terrain_names.indexOf("ore");
    const hub = scene.map.terrain_names.indexOf("hub");
    const soils = new Uint8Array(heights.side * heights.side);
    for (let cell = 0; cell < soils.length; cell += 1) {
        const kind = heights.kinds[cell]!;
        const terrain = scene.terrain[cell];
        soils[cell] = walkable(kind) && terrain === hub ? SOIL.slab : walkable(kind) && terrain === ore ? SOIL.ore : SOIL_OF_GROUND[kind]!;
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
    const vertex = (si: number, sj: number): number => {
        const at = sj * stride + si;
        if (vertexOf[at]! >= 0) {
            return vertexOf[at]!;
        }
        const x = si / step;
        const z = sj / step;
        weights.fill(0);
        blendAt(side, heights.kinds, heights.cells, x, z, (cell, weight) => {
            weights[soils[cell]!] += weight;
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
export function waterMesh(heights: Heights, uniforms: GroundUniforms, sky: SkyUniforms, reach: number): Mesh {
    const side = heights.side;
    const positions: number[] = [];
    const colors: number[] = [];
    const deep = linear(0x173f43);
    const shallow = linear(0x547669);
    const corner = (ci: number, cj: number): void => {
        const depth = Math.max(LEVEL.water - bedAt(heights, ci, cj), 0);
        const t = Math.min(depth / 0.55, 1);
        positions.push(ci, LEVEL.water, cj);
        colors.push(shallow[0] + (deep[0] - shallow[0]) * t, shallow[1] + (deep[1] - shallow[1]) * t, shallow[2] + (deep[2] - shallow[2]) * t, 0.39 + 0.48 * t);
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
        if (!near) {
            continue;
        }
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
    }
    const far = side + reach;
    for (const [x0, z0, x1, z1] of [
        [-reach, -reach, far, 0],
        [-reach, side, far, far],
        [-reach, 0, 0, side],
        [side, 0, far, side],
    ] as const) {
        for (const [x, z] of [
            [x0, z0],
            [x0, z1],
            [x1, z1],
            [x0, z0],
            [x1, z1],
            [x1, z0],
        ] as const) {
            positions.push(x, LEVEL.water, z);
            colors.push(deep[0], deep[1], deep[2], 0.88);
        }
    }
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

export interface Props {
    rocks: InstancedMesh;
    tufts: InstancedMesh;
    herbs: InstancedMesh;
    reeds: InstancedMesh;
    crops: InstancedMesh;
}

export function boulderGeometry(detail: number): BufferGeometry {
    const shape = new IcosahedronGeometry(1, detail);
    const position = shape.getAttribute("position");
    for (let k = 0; k < position.count; k += 1) {
        const x = position.getX(k);
        const y = position.getY(k);
        const z = position.getZ(k);
        const fault = noise(x * 3.4 + 3, z * 2.3 + y * 0.63);
        const edge = 0.96 + 0.16 * fault;
        const px = Math.sign(x) * Math.abs(x) ** 0.65 * edge;
        const pz = Math.sign(z) * Math.abs(z) ** 0.78 * edge;
        const py = Math.sign(y) * Math.abs(y) ** 0.5 * (0.48 + 0.11 * fault);
        position.setXYZ(k, px + 0.18 * py, py + 0.13 * x - 0.09 * z, pz * 0.78 - 0.1 * x);
    }
    shape.computeVertexNormals();
    const count = position.count;
    const soilA = new Uint8Array(count * 4);
    const soilB = new Uint8Array(count * 4);
    for (let k = 0; k < count; k += 1) {
        soilB[k * 4 + 1] = 255;
    }
    shape.setAttribute("soilA", new BufferAttribute(soilA, 4, true));
    shape.setAttribute("soilB", new BufferAttribute(soilB, 4, true));
    shape.setAttribute("shade", new BufferAttribute(new Uint8Array(count).fill(225), 1, true));
    return shape;
}

export function groundProps(scene: Scene, heights: Heights, uniforms: GroundUniforms, rockMaterial: Material, surface: Surface): Props {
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
        const wall = kind === GROUND.rock || kind === GROUND.cliff;
        const foot = wall && touchesWalkable(heights, cell);
        if (wall && hash(i * 19 + 4, j * 23 + 6) < (foot ? FOOT_BOULDER_CHANCE : BOULDER_CHANCE)) {
            const size = foot ? 0.32 + 0.60 * hash(i * 29, j * 31) : 0.45 + 0.65 * hash(i * 29, j * 31);
            rocks.push(new Matrix4().compose(new Vector3(x, groundAt(heights, x, z) - 0.15 * size, z), turn, new Vector3(size, size * (0.55 + 0.69 * hash(i * 37, j * 41)), size * (0.79 + 0.63 * hash(i, j + 121)))));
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
        const plain = (kind === GROUND.low || kind === GROUND.high) && scene.terrain[cell] !== ore && scene.terrain[cell] !== hub;
        const rushes = bank && noise(x * 0.65, z * 0.65) > -0.1 && kind !== GROUND.ford && groundAt(heights, x, z) > LEVEL.water - 0.1;
        const grove = noise(x * 0.35, z * 0.35);
        if ((!plain && !rushes) || path < 1.32 || (!rushes && hash(i * 43 + 8, j * 47 + 2) > TUFT_CHANCE + grove * 0.56)) continue;
        const mask = (Math.floor(x * 2) + Math.floor(z * 2) * side * 2) * 4;
        const field = surface.rural.mask[mask + 1]! > 127;
        if (field || (winter && !rushes && hash(i, j + 583) > 0.23 + 0.25 * grove)) continue;
        const base = winter ? [0.26, 0.174, 0.093] as const : rushes ? TUFT_TONE[GROUND.high]! : TUFT_TONE[kind]!;
        const size = Math.max(0.45, 0.82 + grove * 0.53 + 0.63 * hash(i * 53, j * 59));
        const lift = 0.74 + 0.54 * hash(i * 61, j * 67);
        const pos = new Vector3(x, groundAt(heights, x, z) - 0.018, z);
        const scale = new Vector3(size, rushes ? size * 1.52 : size * 0.83, size);
        if (winter) scale.y *= 0.66;
        tufts.push({ matrix: new Matrix4().compose(pos, turn, scale), color: [base[0] * lift, base[1] * lift, base[2] * lift] });
        if (rushes) {
            scale.set(size * 0.96, 0.59 + 0.55 * hash(cell, 735), size * 0.96);
            reeds.push({ matrix: new Matrix4().compose(pos, turn, scale), color: [lift, lift * 0.89, lift * 0.74] });
        } else if (!winter && hash(cell, 156) < 0.115 + grove * 0.19 + (surface.rock[cell]! < 3 ? 0.24 : 0)) {
            scale.set(size, 0.57 + 0.88 * hash(cell, 234), size);
            fringe.push({ matrix: new Matrix4().compose(pos, turn, scale), color: [lift * 1.09, lift, lift * 0.97] });
        }
    }
    const rockMesh = new InstancedMesh(boulderGeometry(1), rockMaterial, Math.max(rocks.length, 1));
    rockMesh.count = rocks.length;
    rockMesh.castShadow = true;
    rockMesh.receiveShadow = true;
    rockMesh.frustumCulled = false;
    rocks.forEach((matrix, index) => rockMesh.setMatrixAt(index, matrix));
    return {
        rocks: rockMesh,
        crops: crops(heights, surface.rural, uniforms),
        tufts: meadow(tuftGeometry(true), meadowMaterial(uniforms, 108), tufts),
        herbs: meadow(herbs(), meadowMaterial(uniforms, 47), fringe),
        reeds: meadow(reedGeometry(), meadowMaterial(uniforms, 92), reeds),
    };
}

export interface Hubs {
    platform: Mesh;
    beams: InstancedMesh;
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

function landingPad(builder: Builder, half: number): void {
    const concrete = linear(0x756e62);
    const steel = linear(0x47505b);
    const edge = linear(0x8b9292);
    const seam = linear(0x232930);
    const bronze = linear(0xbe8442);
    const light = linear(0xffdf97);
    const side = half * 2 - 0.12;
    builder.paint(seam).slab(0, -0.14, 0, side, 0.26, side, 0.1);
    for (let i = -1; i <= 1; i += 1) {
        for (let j = -1; j <= 1; j += 1) {
            builder.paint(concrete).slab(i * side / 3, 0.09, j * side / 3, side / 3 - 0.03, 0.075, side / 3 - 0.03, 0.03);
        }
    }
    const radius = half * 0.75;
    builder.paint(seam).prism(0, 0.14, 0, radius, radius * 0.97, 0.07, 32, 0);
    builder.paint(steel).prism(0, 0.20, 0, radius * 0.89, radius * 0.87, 0.06, 32, 0);
    builder.paint(bronze).prism(0, 0.25, 0, radius * 0.70, radius * 0.69, 0.03, 32, 0);
    builder.paint(seam).prism(0, 0.26, 0, radius * 0.64, radius * 0.63, 0.05, 32, 0);
    builder.paint(edge).prism(0, 0.29, 0, 0.85, 0.62, 0.20, 12, 0);
    builder.paint(light).prism(0, 0.48, 0, 0.47, 0.42, 0.08, 12, 0);
    for (let k = 0; k < 32; k += 1) {
        const major = k % 4 === 0;
        builder.at(0, 0, 0, k * Math.PI / 16);
        builder.paint(major ? light : bronze).block(0, 0.211, radius * 0.93, major ? 0.24 : 0.13, 0.028, 0.105);
        builder.paint(major ? bronze : steel).block(0, 0.308, radius * 0.50, 0.12, 0.024, 0.28);
        builder.pop();
    }
    for (let k = 0; k < 4; k += 1) {
        const foot = half - 0.46;
        builder.at(0, 0, 0, k * Math.PI / 2);
        builder.paint(steel).slab(foot, 0.16, foot, 0.72, 0.33, 0.72, 0.11);
        builder.paint(seam).prism(foot, 0.48, foot, 0.28, 0.20, 0.59, 8, 0);
        builder.paint(bronze).prism(foot, 0.64, foot, 0.27, 0.24, 0.15, 8, 0);
        builder.paint(light).prism(foot, 1.07, foot, 0.17, 0.14, 0.20, 8, 0);
        builder.paint(steel).prism(foot, 1.27, foot, 0.17, 0.12, 0.09, 8, 0);
        builder.paint(edge).slab(0, 0.15, half - 0.18, side * 0.65, 0.08, 0.22, 0.03);
        for (let j = -3; j <= 3; j += 1) {
            builder.paint(j % 2 === 0 ? seam : bronze).block(j * 0.33, 0.23, half - 0.18, 0.32, 0.016, 0.15);
        }
        builder.pop();
    }
}

export function hubProps(scene: Scene, heights: Heights, uniforms: GroundUniforms): Hubs {
    const cell = scene.map.cell;
    const half = (scene.rules.structures["hubstation"]?.size ?? 6) / 2;
    const builder = new Builder();
    for (const hub of scene.map.hubs) {
        const x = hub.x / cell;
        const z = hub.y / cell;
        builder.at(x, groundAt(heights, x, z), z, 0);
        landingPad(builder, half);
        builder.pop();
    }
    const platform = new Mesh(builder.build(), new MeshLambertMaterial({ vertexColors: true }));
    platform.receiveShadow = true;
    platform.castShadow = true;
    const beam = new Builder().paint([1, 1, 1])
        .prism(0, 0, 0, 0.42, 0.62, 9, 16, 0)
        .prism(0, 0, 0, 0.13, 0.045, 9, 8, 0).build();
    const beams = new InstancedMesh(beam, beaconMaterial(uniforms), Math.max(scene.map.hubs.length, 1));
    beams.instanceColor = new InstancedBufferAttribute(new Float32Array(Math.max(scene.map.hubs.length, 1) * 3).fill(1), 3);
    beams.count = scene.map.hubs.length;
    beams.frustumCulled = false;
    beams.renderOrder = 2;
    scene.map.hubs.forEach((hub, index) => {
        const x = hub.x / cell;
        const z = hub.y / cell;
        beams.setMatrixAt(index, new Matrix4().makeTranslation(x, groundAt(heights, x, z) + 0.54, z));
    });
    return { platform, beams };
}
