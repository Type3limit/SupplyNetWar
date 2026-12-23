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

// Why: 晶体里的裂隙和絮状杂质沿折射方向错位取样，看上去在表面以下；本身的颜色压得很暗，亮处来自棱面反射的天空、地面和透过来的阳光，不是一块发光的色块。
const MINERAL_SURFACE = `
#include <color_fragment>
float gem = step(1.6 * vColor.r, vColor.g);
vec3 spot = vec3(vGround.x, vAir.x, vGround.y);
vec3 facet = inverseTransformDirection(normalize(vNormal), viewMatrix);
vec3 gaze = normalize(spot - cameraPosition);
vec3 inner = spot + refract(gaze, facet, 0.62) * 0.13;
vec4 skin = texture2D(grainMap, (spot.xz + spot.y * vec2(0.6, -0.8)) * 0.83);
vec4 core = texture2D(grainMap, (inner.xz + inner.y * vec2(0.6, -0.8)) * 0.51);
vec4 flaw = texture2D(grainMap, (inner.xz * 0.6 + inner.y * vec2(-0.5, 0.9)) * 1.24);
float tip = smoothstep(0.08, 1.05, vTip + 0.3 * (core.b - 0.5));
float milky = (1.0 - smoothstep(0.05, 0.75, vTip + 0.6 * (core.g - 0.5))) * smoothstep(0.3, 0.62, core.r);
float crack = (1.0 - smoothstep(0.006, 0.04, abs(flaw.r - 0.5))) * smoothstep(0.35, 0.65, flaw.g);
vec3 body = mix(vec3(0.010, 0.050, 0.060), vec3(0.026, 0.120, 0.122), smoothstep(0.28, 0.72, core.b)) * (0.55 + 2.1 * vColor.g);
body = mix(body, vec3(0.19, 0.235, 0.23), 0.6 * milky) + vec3(0.09, 0.15, 0.15) * crack;
diffuseColor.rgb = mix(diffuseColor.rgb * (0.42 + 0.95 * skin.b), body, gem);
float snowy = winter ? smoothstep(0.62, 0.98, facet.y + 1.5 * (skin.r - 0.52) + 0.5 * (skin.g - 0.5) - 0.12 * gem) : 0.0;
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.50, 0.545, 0.61) * (0.72 + 0.5 * skin.b), 0.9 * snowy);
float bounce = reflect(gaze, facet).y;
float fresnel = 0.05 + 0.95 * pow(1.0 - clamp(-dot(gaze, facet), 0.0, 1.0), 4.0);
vec3 around = mix(winter ? vec3(0.34, 0.37, 0.42) : vec3(0.10, 0.092, 0.05), winter ? vec3(0.52, 0.64, 0.82) : vec3(0.46, 0.55, 0.68), smoothstep(-0.2, 0.5, bounce));
float through = tip * (0.25 + 0.75 * core.g) * (0.42 + 0.58 * pow(max(dot(gaze, sunWorld), 0.0), 2.0));
gem *= 1.0 - snowy;
totalEmissiveRadiance = gem * (around * fresnel + vec3(0.016, 0.150, 0.158) * through);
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
    const material = new MeshPhongMaterial({ vertexColors: true, specular: 0xbfd6d8, shininess: 120 });
    material.onBeforeCompile = shader => {
        groundShader(shader, uniforms, { decals: false, detail: false });
        shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying float vTip;")
            .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTip = position.y;");
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vTip;")
            .replace("#include <color_fragment>", MINERAL_SURFACE)
            .replace("#include <specularmap_fragment>", "#include <specularmap_fragment>\nspecularStrength *= 0.05 + 0.75 * gem;");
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
