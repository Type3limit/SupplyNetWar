import { isSoldier } from "../scene.js";
import { DataTexture, LinearFilter, MathUtils, MeshDepthMaterial, RedFormat, RGBADepthPacking, type PerspectiveCamera, type Vector3, type WebGLProgramParametersWithUniforms } from "three";
import { CODES } from "../schema.js";
import { eachRecent, pointVisible, unitRadius, visibleTo, visibleUnit, type View } from "../renderer.js";
import type { Crossing } from "./deck.js";
import { REST_TICKS } from "./impacts.js";
import type { GroundUniforms } from "./ground.js";

interface Obstacle {
    x: number;
    z: number;
    radius: number;
    top: number;
    pixel: number;
    rail: boolean;
}

const SPAN = 8;

export class Screening {
    readonly texture: DataTexture;
    readonly focusUnit = { value: 0 };
    private readonly data: Uint8Array;
    private readonly bins: Obstacle[][];
    private readonly width: number;
    private readonly marked: number[] = [];
    private readonly last: Uint8Array;
    private readonly touched: number[] = [];

    constructor(private readonly side: number) {
        this.width = Math.ceil(side / SPAN);
        this.bins = Array.from({ length: this.width ** 2 }, () => []);
        this.data = new Uint8Array(side * side);
        this.texture = new DataTexture(this.data, side, side, RedFormat);
        this.last = this.data.slice();
        this.texture.minFilter = this.texture.magFilter = LinearFilter;
        this.texture.needsUpdate = true;
    }

    rails(spans: readonly Crossing[]): void {
        for (const b of spans) {
            for (const sign of [-1, 1]) {
                for (let u = -b.half; u < b.half; u += 0.29) {
                    const v = b.width * sign;
                    this.add(b.x + u * b.dx - v * b.dz, b.z + u * b.dz + v * b.dx, 0.09, 0, true);
                }
            }
        }
    }

    add(x: number, z: number, radius: number, top: number, rail: boolean): void {
        if (x < 0 || z < 0 || x >= this.side || z >= this.side) return;
        const bin = Math.floor(x / SPAN) + this.width * Math.floor(z / SPAN);
        const pixel = Math.floor(x) + this.side * Math.floor(z);
        this.bins[bin]!.push({ x, z, radius, top, pixel, rail });
    }

    private reduce(item: Obstacle, distance: number, fade: number, opacity: number): void {
        if (distance >= fade) return;
        const value = Math.round(255 * opacity * (1 - MathUtils.smoothstep(distance, 0, fade)));
        if (value <= this.data[item.pixel]!) return;
        if (!this.data[item.pixel]) this.marked.push(item.pixel);
        this.data[item.pixel] = value;
    }

    private clear(x: number, z: number, radius: number, square: boolean, dxEye: number, dzEye: number, opacity: number): void {
        const reach = radius + 5.4;
        const endX = Math.min(this.width - 1, Math.floor((x + reach) / SPAN));
        const endZ = Math.min(this.width - 1, Math.floor((z + reach) / SPAN));
        for (let j = Math.max(0, Math.floor((z - reach) / SPAN)); j <= endZ; j++) {
            for (let i = Math.max(0, Math.floor((x - reach) / SPAN)); i <= endX; i++) {
                for (const item of this.bins[j * this.width + i]!) {
                    const dx = item.x - x;
                    const dz = item.z - z;
                    if (item.rail) {
                        const width = square ? radius - 0.98 : radius * 0.43;
                        const d = square ? Math.max(Math.abs(dx), Math.abs(dz)) : Math.sqrt(dx * dx + dz * dz);
                        this.reduce(item, d - width, 0.156, opacity);
                        continue;
                    }
                    const along = Math.max(0, Math.min(1.93, dx * dxEye + dz * dzEye));
                    const u = dx - along * dxEye;
                    const v = dz - along * dzEye;
                    const edge = (square ? Math.max(Math.abs(u), Math.abs(v)) : Math.sqrt(u * u + v * v)) - radius - item.radius;
                    this.reduce(item, edge, square ? 0.08 : 0.67, opacity);
                }
            }
        }
    }

    private sight(eye: Vector3, focus: Vector3): void {
        const x = eye.x - focus.x;
        const z = eye.z - focus.z;
        const r = Math.hypot(x, z);
        if (r < 1 || eye.y - focus.y > 84) return;
        const start = Math.min(0.68, 3.9 / r);
        const stop = Math.min(1, 10 / Math.max(eye.y - focus.y, 0.1));
        const left = Math.max(0, Math.floor((focus.x + Math.min(x * stop, 0) - 6) / SPAN));
        const right = Math.min(this.width - 1, Math.floor((focus.x + Math.max(x * stop, 0) + 6) / SPAN));
        const near = Math.max(0, Math.floor((focus.z + Math.min(z * stop, 0) - 6) / SPAN));
        const far = Math.min(this.width - 1, Math.floor((focus.z + Math.max(z * stop, 0) + 6) / SPAN));
        for (let j = near; j <= far; j++) {
            for (let i = left; i <= right; i++) {
                for (const item of this.bins[j * this.width + i]!) {
                    if (item.rail) continue;
                    const dx = item.x - focus.x;
                    const dz = item.z - focus.z;
                    const t = (x * dx + z * dz) / (r * r);
                    const edge = Math.max((start - t) * r, (t - 1) * r - item.radius);
                    const offset = Math.abs(dx * z - dz * x) / r;
                    const margin = Math.min(0.89, r * 0.036 * t);
                    const vertical = focus.y + t * (eye.y - focus.y) - item.top - margin;
                    this.reduce(item, Math.max(edge, offset - margin - item.radius * 0.81, vertical), 0.36, 1);
                }
            }
        }
    }

    update(view: View, camera: PerspectiveCamera, focus: Vector3, cinema: boolean): void {
        this.touched.length = 0;
        for (const k of this.marked) {
            this.touched.push(k);
            this.data[k] = 0;
        }
        this.marked.length = 0;
        const { scene, perspective, next } = view;
        const cell = scene.map.cell;
        const s = next.structures;
        // 桥自己的栏杆不避让桥。
        const bridge = scene.structure_kinds.indexOf("bridge");
        for (let i = 0; i < s.rows; i++) {
            if (s.kind[i] !== bridge && visibleTo(s.seen[i]!, s.owner[i]!, scene, perspective)) {
                this.clear(s.x[i]! / cell, s.y[i]! / cell, s.half[i]! / cell + 0.5, true, 0, 0, 1);
            }
        }
        const g = next.ghosts;
        for (let i = 0; i < g.rows; i++) {
            if (g.kind[i] === bridge) continue;
            const kind = scene.structure_kinds[g.kind[i]!]!;
            this.clear(g.x[i]! / cell, g.y[i]! / cell, (scene.rules.structures[kind]?.size ?? 4) / 2, true, 0, 0, 1);
        }
        const u = next.units;
        const eye = camera.position;
        const distance = Math.max(1, eye.distanceTo(focus));
        const near = cinema ? 1 - MathUtils.smoothstep(distance, 8, 17) : 0;
        let closest = Infinity;
        const dxEye = (eye.x - focus.x) / distance;
        const dzEye = (eye.z - focus.z) / distance;
        for (let i = 0; i < u.rows; i++) {
            if (!visibleUnit(u, i, scene, perspective)) continue;
            const radius = unitRadius(scene, u.kind[i]!) / cell;
            const x = view.units.x[i]! / cell;
            const z = view.units.y[i]! / cell;
            if (near) closest = Math.min(closest, (x - focus.x) ** 2 + (z - focus.z) ** 2);
            this.clear(x, z, radius + 0.37, false, dxEye, dzEye, 1);
        }
        this.focusUnit.value = near * (1 - MathUtils.smoothstep(closest, 1.12, 4.84));
        if (cinema) this.sight(camera.position, focus);
        if (next.tick > 0) eachRecent(view, 130, ({ events }, age) => {
            for (let i = 0; i < events.rows; i++) {
                if (events.what[i] !== CODES.what.vanished || !pointVisible(view, events.x[i]!, events.y[i]!)) continue;
                const type = events.kind[i]!;
                const structure = events.class[i] === CODES.class.structure;
                if (structure && type === bridge) continue;
                const unit = scene.unit_kinds[type]!;
                const radius = structure ? (scene.rules.structures[scene.structure_kinds[type]!]!.size ?? 4) / 2 + 0.5 : unitRadius(scene, type) / cell + 0.37;
                const end = !structure && isSoldier(unit) ? REST_TICKS : 130;
                if (age >= end) continue;
                const fade = MathUtils.smoothstep(age, end - 24, end);
                this.clear(events.x[i]! / cell, events.y[i]! / cell, radius, structure, dxEye, dzEye, 1 - fade);
            }
        });
        let changed = false;
        for (const k of this.marked) {
            if (this.data[k] !== this.last[k]) changed = true;
            this.last[k] = this.data[k]!;
        }
        for (const k of this.touched) {
            if (this.data[k] !== 0) continue;
            changed = true;
            this.last[k] = 0;
        }
        if (changed) this.texture.needsUpdate = true;
    }
}

export function screenShader(shader: WebGLProgramParametersWithUniforms, uniforms: GroundUniforms, mill: boolean): void {
    shader.uniforms.clearMap = uniforms.clearMap;
    shader.uniforms.sailTime = uniforms.time;
    const turn = mill ? `
mat2 sailRotation() {
    float phase = sailTime * 0.39 + dot(instanceMatrix[3].xz, vec2(0.79, 0.42));
    return mat2(cos(phase), sin(phase), -sin(phase), cos(phase));
}` : "";
    const pivot = mill ? `
if (finish.z == 8.0) transformed.xy = sailRotation() * (transformed.xy - vec2(0.0, 3.96)) + vec2(0.0, 3.96);` : "";
    if (mill) shader.vertexShader = shader.vertexShader.replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
if (finish.z == 8.0) objectNormal.xy = sailRotation() * objectNormal.xy;`);
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
uniform sampler2D clearMap;
uniform float sailTime;
varying float vHide;
${mill ? "attribute vec3 finish;" : ""}${turn}`).replace("#include <begin_vertex>", `#include <begin_vertex>
ivec2 row = ivec2(floor(instanceMatrix[3].xz));
vHide = all(greaterThanEqual(row, ivec2(0))) && all(lessThan(row, textureSize(clearMap, 0))) ? texelFetch(clearMap, row, 0).r : 0.0;
${pivot}`).replace("#include <project_vertex>", `#include <project_vertex>
if (vHide > 0.999) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vHide;")
        .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
if (vHide > 0.0 && fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) < vHide) discard;`);
}

export function screenedDepth(uniforms: GroundUniforms, mill: boolean): MeshDepthMaterial {
    const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
    depth.onBeforeCompile = shader => screenShader(shader, uniforms, mill);
    depth.customProgramCacheKey = () => "snw-screen-depth-" + mill;
    return depth;
}

export function railShader(shader: WebGLProgramParametersWithUniforms, uniforms: GroundUniforms): void {
    shader.uniforms.clearMap = uniforms.clearMap;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
attribute vec3 finish;
varying vec3 vRail;`).replace("#include <project_vertex>", `#include <project_vertex>
vRail = vec3((modelMatrix * vec4(position, 1.0)).xz, finish.x);`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
uniform sampler2D clearMap;
varying vec3 vRail;`).replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
if (vRail.z > 0.5) {
    float overlap = texture2D(clearMap, vRail.xy / vec2(textureSize(clearMap, 0))).r;
    if (0.66 * smoothstep(0.26, 0.71, overlap) > fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
}`);
}

export function railDepth(uniforms: GroundUniforms): MeshDepthMaterial {
    const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
    depth.onBeforeCompile = shader => railShader(shader, uniforms);
    depth.customProgramCacheKey = () => "snw-rail-depth";
    return depth;
}
