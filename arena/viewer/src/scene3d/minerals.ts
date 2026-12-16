import { type BufferGeometry, DynamicDrawUsage, InstancedMesh, Matrix4, MeshPhongMaterial, Quaternion, Vector3 } from "three";
import { visibleTo, type View } from "../renderer.js";
import type { Scene } from "../scene.js";
import { groundShader, type GroundUniforms } from "./ground.js";
import { groundAt, hash, type Heights } from "./heights.js";
import { Builder, linear, shade } from "./kit.js";

const CRYSTAL_CHANCE = 0.42;

function crystalGeometry(): BufferGeometry {
    const cluster = new Builder();
    const granite = linear(0x4e504f);
    const colors = [linear(0x30828b), linear(0x49a994), linear(0x27647a)];
    cluster.paint(granite).prism(0, -0.17, 0, 0.62, 0.36, 0.44, 7, 0.17);
    for (let k = 0; k < 14; k++) {
        const angle = k * 2.39996;
        const r = 0.33 + 0.28 * hash(k, 29);
        const size = 0.097 + hash(k, 27) * 0.186;
        cluster.at(Math.cos(angle) * r, 0, Math.sin(angle) * r, -angle).tilt(-0.46 * hash(k, 56));
        cluster.paint(shade(granite, 0.39 + hash(k, 36))).prism(0, -size, 0, 1.52 * size, 0.74 * size, 2.33 * size, 5, angle);
        cluster.pop().pop();
    }
    for (let i = 0; i < 9; i++) {
        const a = i * 2.39996;
        const r = i === 0 ? 0.051 : 0.22 + 0.029 * i;
        const h = i === 0 ? 1.17 : 0.32 + (1 - i / 11) * (0.41 + hash(i, 28) * 0.39);
        const w = 0.043 + 0.11 * h;
        const color = colors[i % colors.length]!;
        cluster.at(Math.cos(a) * r, 0.085, Math.sin(a) * r, -a).tilt(-0.127 - hash(i, 46) * i * 0.089);
        for (let j = 0; j < 6; j++) {
            const face = (k: number, top: boolean): number[] => {
                const theta = k * Math.PI / 3;
                const x = Math.cos(theta);
                const z = Math.sin(theta);
                const y = top ? h - w * (0.59 + x * 0.36 - z * 0.18) : -0.125;
                const radius = top ? w * 0.91 : w * 1.21;
                return [x * radius, y, z * radius * 0.89];
            };
            const b = face(j, true);
            const c = face(j + 1, true);
            const value = 0.29 + hash(i, j * 17) * 1.01;
            cluster.paint(shade(color, value)).quad(face(j, false), b, c, face(j + 1, false));
            cluster.paint(shade(color, value * 1.46)).triangle(b, [w * 0.18, h + w * 0.51, 0], c);
        }
        cluster.pop().pop();
    }
    return cluster.build();
}

const MINERAL_SURFACE = `
#include <color_fragment>
vec2 cut = vec2(vGround.x * 0.39 + vGround.y * 0.25, vTip * 0.23 + vGround.x * 0.15 - vGround.y * 0.22);
vec4 bands = texture2D(grainMap, cut);
vec4 dust = texture2D(grainMap, cut * 3.17);
float streak = abs(0.5 - (bands.r * 0.74 + dust.g * 0.26));
float vein = (1.0 - smoothstep(0.005, 0.027, streak)) * smoothstep(0.39, 0.62, bands.g);
float clear = smoothstep(0.3, 0.81, bands.b * 0.59 + dust.r * 0.41);
float gem = step(1.6 * vColor.r, vColor.g);
float tip = gem * smoothstep(0.13, 1.0, vTip + 0.24 * (bands.b - 0.5));
float incidence = abs(dot(normalize(vNormal), normalize(vViewPosition)));
float rim = pow(1.0 - min(incidence, 1.0), 3.0);
diffuseColor.rgb *= 0.31 + 0.52 * bands.b + 0.68 * dust.b + 0.28 * clear;
diffuseColor.rgb += vec3(0.13, 0.12, 0.097) * vein * (1.0 - gem);
float transmit = tip * (0.12 + 0.37 * clear + 0.84 * vein + 0.29 * rim);
totalEmissiveRadiance = vec3(0.029, 0.38, 0.426) * transmit + vec3(0.17, 0.28, 0.30) * gem * rim;
totalEmissiveRadiance += vec3(0.093, 0.27, 0.39) * tip * tip * (0.39 + clear);
`;

export interface Crystals {
    mesh: InstancedMesh;
    ore: Uint16Array;
    base: Matrix4[];
    edge: Matrix4[];
    shown: Float32Array;
    mined: Uint8Array;
    sites: Set<number>;
    perspective: number;
    tick: number;
}

export function crystalField(scene: Scene, heights: Heights, uniforms: GroundUniforms): Crystals {
    const side = heights.side;
    const cell = scene.map.cell;
    const spots: { ore: number; matrix: Matrix4; edge: Matrix4 }[] = [];
    const oreCode = scene.map.terrain_names.indexOf("ore");
    scene.map.ores.forEach((info, ore) => {
        const reach = Math.max(info.half / cell, 1);
        const ci = info.x / cell;
        const cj = info.y / cell;
        for (let j = Math.floor(cj - reach); j < Math.ceil(cj + reach); j += 1) {
            for (let i = Math.floor(ci - reach); i < Math.ceil(ci + reach); i += 1) {
                if (i < 0 || j < 0 || i >= side || j >= side || scene.terrain[j * side + i] !== oreCode || hash(i * 3 + 1, j * 5 + 2) > CRYSTAL_CHANCE) {
                    continue;
                }
                const x = i + 0.2 + 0.6 * hash(i, j * 7);
                const z = j + 0.2 + 0.6 * hash(i * 11, j);
                const size = 0.75 + 0.6 * hash(i * 13, j * 17);
                const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), hash(i * 5, j * 3) * Math.PI * 2);
                const matrix = new Matrix4().compose(new Vector3(x, groundAt(heights, x, z) - 0.05, z), turn, new Vector3(size, size, size));
                const extent = 2.19 / Math.max(Math.abs(x - ci), Math.abs(z - cj), 0.001);
                const ex = ci + (x - ci) * extent;
                const ez = cj + (z - cj) * extent;
                const edge = matrix.clone().scale(new Vector3(0.47, 0.59, 0.47)).setPosition(ex, groundAt(heights, ex, ez) - 0.047, ez);
                spots.push({ ore, matrix, edge });
            }
        }
    });
    const material = new MeshPhongMaterial({ vertexColors: true, specular: 0x86c3c7, shininess: 77 });
    material.onBeforeCompile = shader => {
        groundShader(shader, uniforms, { decals: false, detail: false });
        shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying float vTip;")
            .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTip = position.y;");
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vTip;")
            .replace("#include <color_fragment>", MINERAL_SURFACE)
            .replace("#include <specularmap_fragment>", "#include <specularmap_fragment>\nspecularStrength *= 0.068 + 0.39 * gem;");
    };
    material.customProgramCacheKey = () => "snw-minerals";
    const mesh = new InstancedMesh(crystalGeometry(), material, Math.max(spots.length, 1));
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.count = spots.length;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    spots.forEach((spot, index) => mesh.setMatrixAt(index, spot.matrix));
    return {
        mesh, ore: Uint16Array.from(spots.map(spot => spot.ore)), base: spots.map(spot => spot.matrix), edge: spots.map(spot => spot.edge),
        shown: new Float32Array(scene.map.ores.length).fill(1), mined: new Uint8Array(scene.map.ores.length), sites: new Set<number>(),
        perspective: -1, tick: -1,
    };
}

const scaled = new Matrix4();
const mineralScale = new Vector3();

// Why: 晶体按剩余储量占开局储量的比例缩小；只在比例变化时重写矩阵。
export function updateCrystals(crystals: Crystals, view: View): void {
    const { scene, perspective, tick } = view;
    if (crystals.perspective === perspective && crystals.tick === tick) return;
    crystals.perspective = perspective;
    crystals.tick = tick;
    const { sites, mined } = crystals;
    const { structures, ores } = view.next;
    const extractor = scene.structure_kinds.indexOf("extractor");
    sites.clear();
    for (let i = 0; i < structures.rows; i++) {
        if (structures.kind[i] !== extractor || !visibleTo(structures.seen[i]!, structures.owner[i]!, scene, perspective)) continue;
        sites.add(structures.x[i]! * scene.extent + structures.y[i]!);
    }
    let changed = false;
    scene.map.ores.forEach((info, ore) => {
        const active = sites.has(info.x * scene.extent + info.y) ? 1 : 0;
        if (active !== mined[ore]) {
            mined[ore] = active;
            changed = true;
        }
        const visible = perspective === 0 || (ores.seen[ore]! & (1 << (perspective - 1))) !== 0;
        const left = visible ? ores.reserve[ore] ?? info.reserve : info.reserve;
        const fraction = info.reserve > 0 ? Math.min(left / info.reserve, 1) : 1;
        const shown = fraction <= 0 ? 0 : Math.fround(0.35 + 0.65 * fraction);
        if (shown !== crystals.shown[ore]) {
            crystals.shown[ore] = shown;
            changed = true;
        }
    });
    if (!changed) {
        return;
    }
    crystals.mesh.count = 0;
    crystals.base.forEach((matrix, index) => {
        const ore = crystals.ore[index]!;
        const shown = crystals.shown[ore]!;
        if (shown <= 0) return;
        scaled.copy(mined[ore] ? crystals.edge[index]! : matrix).scale(mineralScale.setScalar(shown));
        crystals.mesh.setMatrixAt(crystals.mesh.count++, scaled);
    });
    crystals.mesh.instanceMatrix.needsUpdate = true;
}
