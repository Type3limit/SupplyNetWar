import { AdditiveBlending, CustomBlending, NormalBlending, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Vector2, type Object3D } from "three";
import { Quads } from "./quads.js";
import { SOFT_DEPTH, type Aerosol } from "./aerosol.js";
import type { Atlas } from "./scans.js";
import { VOLUME_GLSL, volumeUniforms } from "./volumes.js";

export const BADGE = { disc: 0, square: 1, bar: 2, ring: 3, rank: 4, pincer: 5, pinned: 6 } as const;

const BADGE_VERTEX = `
uniform vec2 viewport;
attribute vec2 corner;
attribute vec3 center;
attribute vec4 extent;
attribute vec4 tone;
attribute vec2 shape;
varying vec2 vLocal;
varying vec2 vHalf;
varying vec4 vTone;
varying vec2 vShape;
varying float vOutline;
void main() {
    vec4 clip = projectionMatrix * viewMatrix * vec4(center, 1.0);
    vec2 reach = extent.xy * 0.5 + 1.0;
    clip.xy += (corner * reach + vec2(0.0, extent.z)) / (viewport * 0.5) * clip.w;
    gl_Position = clip;
    vLocal = corner * reach;
    vHalf = extent.xy * 0.5;
    vTone = tone;
    vShape = shape;
    vOutline = extent.w;
}`;

const BADGE_FRAGMENT = `
varying vec2 vLocal;
varying vec2 vHalf;
varying vec4 vTone;
varying vec2 vShape;
varying float vOutline;
const vec4 INK = vec4(0.04, 0.05, 0.06, 0.88);
float inside(float d) {
    return 1.0 - smoothstep(-0.5, 0.5, d);
}
void main() {
    int kind = int(vShape.x + 0.5);
    vec4 color = vTone;
    float alpha = 1.0;
    if (kind == 0) {
        float d = length(vLocal) - vHalf.x;
        color = mix(INK, vTone, inside(d + vOutline));
        alpha = inside(d);
    } else if (kind == 1) {
        vec2 q = abs(vLocal) - vHalf + 1.5;
        float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 1.5;
        color = mix(INK, vTone, inside(d + vOutline));
        alpha = inside(d);
    } else if (kind == 2) {
        vec2 q = abs(vLocal) - vHalf;
        float t = (vLocal.x + vHalf.x) / (2.0 * vHalf.x);
        color = t <= vShape.y ? vTone : INK;
        alpha = inside(max(q.x, q.y));
    } else if (kind == 4) {
        // 军衔：一到三道人字杠。
        float d = 99.0;
        for (int i = 0; i < 3; i++) {
            if (float(i) >= vShape.y) break;
            float level = (float(i) - 0.5 * (vShape.y - 1.0)) * 4.4;
            d = min(d, max(abs(vLocal.y - level - 1.9 + 0.62 * abs(vLocal.x)) - 1.05, abs(vLocal.x) - vHalf.x));
        }
        color = mix(INK, vTone, inside(d));
        alpha = inside(d - 1.4);
    } else if (kind == 5) {
        // 夹击：两个箭头从两边指向中间。
        float x = abs(vLocal.x);
        float d = max(0.78 * (abs(vLocal.y) - 0.8 * (x - 1.4)), x - vHalf.x);
        color = mix(INK, vTone, inside(d));
        alpha = inside(d - 1.4);
    } else if (kind == 6) {
        // 压制：朝下的箭头。
        float d = max(0.8 * (abs(vLocal.x) - 0.75 * (vLocal.y + vHalf.y)), vLocal.y - vHalf.y);
        color = mix(INK, vTone, inside(d));
        alpha = inside(d - 1.4);
    } else {
        float r = length(vLocal);
        float band = abs(r - vHalf.x + vOutline) - vOutline;
        float turn = fract(atan(vLocal.x, vLocal.y) / 6.2831853);
        color = turn <= vShape.y ? vTone : INK;
        alpha = inside(band);
    }
    gl_FragColor = vec4(color.rgb, color.a * alpha);
    if (gl_FragColor.a < 0.01) discard;
}`;

// Why: 颜色按 sRGB 传入，在着色器里换成线性值再乘亮度增益；输出经过 Three.js 的色调映射和颜色空间转换，和自带材质一起进泛光（《引擎实现说明》8.9）。
export const SRGB_TO_LINEAR = `
vec3 srgbToLinear(vec3 c) {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}`;

const GLOW_VERTEX = `
uniform float gain;
attribute vec2 corner;
attribute vec4 center;
attribute vec4 tone;
varying vec2 vLocal;
varying vec4 vTone;
${SRGB_TO_LINEAR}
void main() {
    vec4 clip = projectionMatrix * viewMatrix * vec4(center.xyz, 1.0);
    clip.xy += corner * center.w * vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
    gl_Position = clip;
    vLocal = corner;
    vTone = vec4(srgbToLinear(tone.rgb) * gain, tone.a);
}`;

const GLOW_FRAGMENT = `
varying vec2 vLocal;
varying vec4 vTone;
void main() {
    float r = length(vLocal);
    float fade = max(1.0 - r, 0.0);
    float core = 1.0 - smoothstep(0.0, 0.27, r);
    float star = (1.0 - smoothstep(0.0, 0.022 + 0.03 * fade, abs(vLocal.y))) * fade;
    gl_FragColor = vec4(vTone.rgb * (0.62 * fade * fade * fade + 2.07 * core + 0.205 * star) * vTone.a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

// Why: 烟团绕自身中心按种子转一个角度、左右翻转，同一套序列帧叠在一起看不出重复；太阳和天顶的方向跟着转进贴图里。
const PUFF_VERTEX = `
uniform vec3 sunWorld;
attribute vec2 corner;
attribute vec4 center;
attribute vec4 tone;
attribute vec4 grain;
varying vec2 vLocal;
varying vec2 vAtlas;
varying vec3 vSun;
varying vec3 vUp;
varying vec4 vTone;
varying vec4 vGrain;
varying float vRadius;
${SRGB_TO_LINEAR}
void main() {
    vec4 clip = projectionMatrix * viewMatrix * vec4(center.xyz, 1.0);
    clip.xy += corner * center.w * vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
    gl_Position = clip;
    float turn = grain.x * 43.0 + grain.y * (fract(grain.x * 13.7) - 0.5) * 0.7;
    float flip = fract(grain.x * 7.31) < 0.5 ? -1.0 : 1.0;
    mat2 spin = mat2(cos(turn) * flip, -sin(turn), sin(turn) * flip, cos(turn));
    vec3 sun = mat3(viewMatrix) * sunWorld;
    vec3 up = viewMatrix[1].xyz;
    vLocal = corner;
    vAtlas = spin * corner;
    vSun = vec3(spin * sun.xy, sun.z);
    vUp = vec3(spin * up.xy, up.z);
    vTone = vec4(srgbToLinear(tone.rgb), tone.a);
    vRadius = center.w;
    vGrain = vec4(grain.xyz, grain.w + corner.y * viewMatrix[1][1]);
}`;

const PUFF_FRAGMENT = `
${SOFT_DEPTH}
${VOLUME_GLSL}
varying vec2 vLocal;
varying vec2 vAtlas;
varying vec3 vSun;
varying vec3 vUp;
varying vec4 vTone;
varying vec4 vGrain;
varying float vRadius;
void main() {
    float r = length(vAtlas);
    if (r >= 1.0) discard;
    float gap = clearanceAtPixel() / vRadius;
    if (gap < -0.45) discard;
    volumeAt(vAtlas, 62.99 * vGrain.y / (vGrain.y + 1.1));
    float alpha = volumeSide.a * (1.0 - smoothstep(0.86, 1.0, r)) * smoothstep(0.0, 0.31, vGrain.w);
    alpha = clamp(alpha * vTone.a * (0.72 + 0.62 * alpha), 0.0, 1.0) * smoothstep(-0.46 * (1.0 - r * r), 0.28, gap);
    if (alpha < 0.004) discard;
    vec3 lit = vTone.rgb * volumeShade(vSun, vUp);
    // Why: 火光从烟团里面透出来，褶皱里亮、受光的外壳暗，不是整团染成橙色。
    float fire = vGrain.z * max(0.0, 0.6 - 0.55 * vLocal.y) * (0.22 + 1.1 * smoothstep(0.62, 0.18, volumeHeart.r));
    lit += vec3(0.95, 0.27, 0.045) * fire * fire;
    gl_FragColor = vec4(lit, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

// Why: 地上烧的火用循环的火舌序列，底边落在地面；爆炸里翻滚的火团取爆炸序列开头还亮着的那一段，绕中心转个角度。
const FLAME_VERTEX = `
attribute vec2 corner;
attribute vec4 center;
attribute vec4 tone;
attribute vec4 grain;
varying vec2 vAtlas;
varying vec4 vTone;
varying vec4 vGrain;
varying float vRadius;
void main() {
    vec4 eye = viewMatrix * vec4(center.xyz, 1.0);
    float flip = fract(grain.x * 7.31) < 0.5 ? -1.0 : 1.0;
#ifdef TONGUES
    vRadius = center.w * 1.9;
    eye.xy += (corner + vec2(0.0, 0.8)) * vRadius - vec2(0.0, center.w * 0.62);
    vAtlas = corner * vec2(flip, 1.0);
#else
    float turn = grain.x * 43.0;
    vRadius = center.w * 1.15;
    eye.xy += corner * vRadius;
    vAtlas = mat2(cos(turn) * flip, -sin(turn), sin(turn) * flip, cos(turn)) * corner;
#endif
    gl_Position = projectionMatrix * eye;
    vTone = tone;
    vGrain = vec4(grain.xyz, grain.w + corner.y * viewMatrix[1][1]);
}`;

const FLAME_FRAGMENT = `
${SOFT_DEPTH}
${VOLUME_GLSL}
varying vec2 vAtlas;
varying vec4 vTone;
varying vec4 vGrain;
varying float vRadius;
void main() {
    float strength = min(vTone.a, 1.3);
    float gap = clearanceAtPixel() / vRadius;
#ifdef TONGUES
    if (gap < -0.9) discard;
    volumeAt(vAtlas, mod(vGrain.y * 17.0 + vGrain.x * 640.0, 64.0));
    float body = smoothstep(-0.9, -0.4, gap);
#else
    float r = length(vAtlas);
    if (r >= 1.0 || gap < -0.23) discard;
    volumeAt(vAtlas * 0.5 + vec2(0.0, -0.14), 3.0 + 9.0 * min(vGrain.y, 2.7));
    float body = (1.0 - smoothstep(0.72, 1.0, r)) * smoothstep(0.0, 0.22, vGrain.w) * smoothstep(-0.24 * (1.0 - r), 0.08, gap);
#endif
    float heat = volumeHeart.g * 1.42 * (0.45 + 0.55 * strength) - 0.34 * (1.0 - min(strength, 1.0));
    float alpha = volumeSide.a * body * smoothstep(0.0, 0.22, strength) * smoothstep(0.0, 0.16, heat);
    if (alpha < 0.005) discard;
    gl_FragColor = vec4(volumeGlow(heat) * gain * alpha, alpha * 0.82);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

const BADGE_LAYOUT = { center: 3, extent: 4, tone: 4, shape: 2 } as const;
const GLOW_LAYOUT = { center: 4, tone: 4 } as const;
const GRAIN_LAYOUT = { center: 4, tone: 4, grain: 4 } as const;

// Why: 血条、标记和进度环按像素定大小，始终朝向镜头、画在最上层（《引擎实现说明》8.9 的头顶标记）。
export class Badges {
    private readonly quads: Quads<typeof BADGE_LAYOUT>;
    private readonly viewport = new Vector2(1, 1);

    constructor(parent: Object3D) {
        const material = new ShaderMaterial({
            vertexShader: BADGE_VERTEX,
            fragmentShader: BADGE_FRAGMENT,
            uniforms: { viewport: { value: this.viewport } },
            transparent: true,
            depthTest: false,
            depthWrite: false,
            blending: NormalBlending,
        });
        this.quads = new Quads(BADGE_LAYOUT, material, parent, 512);
        this.quads.mesh.renderOrder = 10;
    }

    resize(width: number, height: number): void {
        this.viewport.set(width, height);
    }

    reset(): void {
        this.quads.reset();
    }

    add(x: number, y: number, z: number, width: number, height: number, lift: number, outline: number, color: readonly [number, number, number, number], kind: number, fraction: number): void {
        const slot = this.quads.slot();
        this.quads.put("center", slot, x, y, z);
        this.quads.put("extent", slot, width, height, lift, outline);
        this.quads.put("tone", slot, color[0], color[1], color[2], color[3]);
        this.quads.put("shape", slot, kind, fraction);
    }

    commit(): void {
        this.quads.mesh.renderOrder = 10;
        this.quads.commit();
    }

    dispose(): void {
        this.quads.dispose();
    }
}

// Why: 火光、爆炸和电缆上的光点按世界尺寸画，离镜头远就小，叠加混合，被地形挡住时看不见；亮度增益让中心亮过泛光的阈值。
export class Glows {
    private readonly quads: Quads<typeof GLOW_LAYOUT>;

    constructor(parent: Object3D, gain: number) {
        const material = new ShaderMaterial({
            vertexShader: GLOW_VERTEX,
            fragmentShader: GLOW_FRAGMENT,
            uniforms: { gain: { value: gain } },
            transparent: true,
            depthWrite: false,
            blending: AdditiveBlending,
        });
        this.quads = new Quads(GLOW_LAYOUT, material, parent, 512);
    }

    reset(): void {
        this.quads.reset();
    }

    add(x: number, y: number, z: number, radius: number, color: readonly [number, number, number], strength: number): void {
        const slot = this.quads.slot();
        this.quads.put("center", slot, x, y, z, radius);
        this.quads.put("tone", slot, color[0], color[1], color[2], strength);
    }

    commit(): void {
        this.quads.mesh.renderOrder = 6;
        this.quads.commit();
    }

    dispose(): void {
        this.quads.dispose();
    }
}

// Why: 爆炸后的烟按世界尺寸画，普通混合压暗背后的画面，画在火光之前、被地形挡住时看不见；种子和年龄决定取哪一帧、转多少角度。
export class Puffs {
    private readonly quads: Quads<typeof GRAIN_LAYOUT>;

    constructor(parent: Aerosol, atlas: Atlas) {
        const material = new ShaderMaterial({
            vertexShader: PUFF_VERTEX,
            fragmentShader: PUFF_FRAGMENT,
            uniforms: { ...parent.softDepth, ...parent.daylight, ...volumeUniforms(atlas) },
            transparent: true,
            depthWrite: false,
            blending: NormalBlending,
        });
        this.quads = new Quads(GRAIN_LAYOUT, material, parent, 256);
    }

    reset(): void {
        this.quads.reset();
    }

    add(x: number, y: number, z: number, radius: number, color: readonly [number, number, number], alpha: number, seed: number, age: number, light: number, lift: number): void {
        const slot = this.quads.slot();
        this.quads.put("center", slot, x, y, z, radius);
        this.quads.put("tone", slot, color[0], color[1], color[2], alpha);
        this.quads.put("grain", slot, seed, age, light, lift / radius);
    }

    commit(): void {
        this.quads.mesh.renderOrder = 5;
        this.quads.commit();
    }

    dispose(): void {
        this.quads.dispose();
    }
}

// Why: 火按世界尺寸画，画在烟之后；按预乘透明度混合，几团火重叠时是一团浓密的火，亮度不会累加到过曝。
export class Flames {
    private readonly quads: Quads<typeof GRAIN_LAYOUT>;

    constructor(parent: Aerosol, atlas: Atlas, gain: number, tongues: boolean) {
        const material = new ShaderMaterial({
            defines: tongues ? { TONGUES: "" } : {},
            vertexShader: FLAME_VERTEX,
            fragmentShader: "uniform float gain;" + FLAME_FRAGMENT,
            uniforms: { gain: { value: gain }, ...parent.softDepth, ...parent.daylight, ...volumeUniforms(atlas) },
            transparent: true,
            depthWrite: false,
            blending: CustomBlending,
            blendSrc: OneFactor,
            blendDst: OneMinusSrcAlphaFactor,
        });
        this.quads = new Quads(GRAIN_LAYOUT, material, parent, 256);
    }

    reset(): void {
        this.quads.reset();
    }

    add(x: number, y: number, z: number, radius: number, heat: number, seed: number, age: number, lift: number): void {
        const slot = this.quads.slot();
        this.quads.put("center", slot, x, y, z, radius);
        this.quads.put("tone", slot, 1, 1, 1, heat);
        this.quads.put("grain", slot, seed, age, 0, lift / radius);
    }

    commit(): void {
        this.quads.mesh.renderOrder = 6;
        this.quads.commit();
    }

    dispose(): void {
        this.quads.dispose();
    }
}
