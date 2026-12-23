import { CustomBlending, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial } from "three";
import { SOFT_DEPTH, type Aerosol } from "./aerosol.js";
import { Quads } from "./quads.js";
import type { Atlas } from "./scans.js";
import { VOLUME_GLSL, volumeUniforms } from "./volumes.js";

const LAYOUT = { center: 4, life: 2 } as const;

// Why: 序列帧按俯角 40° 投影，落地点固定在格子中心下方半格；每帧按烟云大小缩放过，这里按同一条曲线把面片放大回来。
const VERTEX = `
uniform vec3 sunWorld;
attribute vec2 corner;
attribute vec4 center;
attribute vec2 life;
varying vec2 vLocal;
varying vec2 vLife;
varying vec3 vSun;
varying vec3 vUp;
varying float vRadius;
void main() {
    float s = 0.8 * pow(life.x, 0.6667);
    float flip = life.y < 0.5 ? -1.0 : 1.0;
    vRadius = center.w * (SPREAD_A + SPREAD_B * sqrt(s) + SPREAD_C * s);
    vec4 eye = viewMatrix * vec4(center.xyz, 1.0);
    eye.xy += (corner + vec2(0.0, 0.5)) * vRadius;
    gl_Position = projectionMatrix * eye;
    vLocal = corner * vec2(flip, 1.0);
    vLife = vec2(s, life.x);
    vSun = (mat3(viewMatrix) * sunWorld) * vec3(flip, 1.0, 1.0);
    vUp = vec3(0.0, viewMatrix[1][1], viewMatrix[1][2]);
}`;

const FRAGMENT = `
${SOFT_DEPTH}
${VOLUME_GLSL}
varying vec2 vLocal;
varying vec2 vLife;
varying vec3 vSun;
varying vec3 vUp;
varying float vRadius;
void main() {
    float gap = clearanceAtPixel() / vRadius;
    if (gap < -1.3) discard;
    volumeAt(vLocal, 62.99 * vLife.x);
    float alpha = volumeSide.a * (1.0 - smoothstep(0.55, 1.0, vLife.y)) * smoothstep(-1.3, -0.8, gap);
    if (alpha < 0.004) discard;
    vec3 soot = mix(vec3(0.030, 0.028, 0.027), vec3(0.15, 0.138, 0.125), smoothstep(0.1, 0.9, vLife.x));
    vec3 light = soot * volumeShade(vSun, vUp) + volumeGlow(volumeHeart.g * 1.14);
    gl_FragColor = vec4(light * alpha, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

export class Combustion {
    private readonly cells: Quads<typeof LAYOUT>;

    constructor(parent: Aerosol, atlas: Atlas) {
        const material = new ShaderMaterial({
            defines: { SPREAD_A: "1.0", SPREAD_B: "0.433", SPREAD_C: "0.563" },
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            uniforms: { ...parent.softDepth, ...parent.daylight, ...volumeUniforms(atlas) },
            transparent: true,
            depthWrite: false,
            blending: CustomBlending,
            blendSrc: OneFactor,
            blendDst: OneMinusSrcAlphaFactor,
        });
        this.cells = new Quads(LAYOUT, material, parent, 16);
        this.cells.mesh.renderOrder = 5.5;
    }

    add(x: number, ground: number, z: number, radius: number, progress: number, seed: number): void {
        const slot = this.cells.slot();
        this.cells.put("center", slot, x, ground, z, radius);
        this.cells.put("life", slot, progress, seed);
    }

    reset(): void {
        this.cells.reset();
    }

    commit(): void {
        this.cells.commit();
    }

    dispose(): void {
        this.cells.dispose();
    }
}
