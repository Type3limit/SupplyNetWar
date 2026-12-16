import { AdditiveBlending, CustomBlending, NormalBlending, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Vector2, type Object3D, type Texture } from "three";
import { Quads } from "./quads.js";
import { SOFT_DEPTH, type Aerosol } from "./aerosol.js";
import { SUN } from "./ground.js";

export const BADGE = { disc: 0, square: 1, bar: 2, ring: 3 } as const;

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
    gl_FragColor = vec4(vTone.rgb * (0.62 * fade * fade * fade + 2.07 * core + 0.56 * star) * vTone.a, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

// Why: 烟团和火团的纹理由噪声按粒子的种子和年龄算出，不用贴图；同一种子同一年龄画出来一样，跳转和暂停时不变（《引擎实现说明》8.5）。
const SPRITE_NOISE = `
${SOFT_DEPTH}
varying float vRadius;
uniform sampler2D eddies;
vec3 plume(vec2 local, vec2 phase) {
    vec2 p = local * 0.23 + phase.x * vec2(9.3, 2.7);
    vec2 wind = vec2(0.013, -0.09) * phase.y;
    vec3 a = texture2D(eddies, p + wind).rgb;
    vec3 b = texture2D(eddies, p.yx * vec2(1.82, -1.82) + a.rg * 0.14 + wind.yx * 0.62).rgb;
    vec3 c = texture2D(eddies, p * 3.2 - b.rg * 0.15 + wind * 1.94).rgb;
    return vec3(dot(a, vec3(0.60, 0.26, 0.14)), b.r * 0.73 + b.g * 0.27, c.r * 0.56 + c.g * 0.44);
}`;

const GRAIN_VERTEX = `
varying float vRadius;
uniform float gain;
attribute vec2 corner;
attribute vec4 center;
attribute vec4 tone;
attribute vec4 grain;
varying vec2 vLocal;
varying vec4 vTone;
varying vec4 vGrain;
${SRGB_TO_LINEAR}
void main() {
    vec4 clip = projectionMatrix * viewMatrix * vec4(center.xyz, 1.0);
    clip.xy += corner * center.w * vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
    gl_Position = clip;
    vLocal = corner;
    vTone = vec4(srgbToLinear(tone.rgb) * gain, tone.a);
    vRadius = center.w;
    vGrain = vec4(grain.xyz, grain.w + corner.y * viewMatrix[1][1]);
}`;

// Why: 烟团的边缘按噪声起伏，上半部受光、下半部偏暗，看起来是一团有体积的烟，不是圆片。
const PUFF_FRAGMENT = `
uniform vec3 sunWorld;
varying vec2 vLocal;
varying vec4 vTone;
varying vec4 vGrain;
${SPRITE_NOISE}
void main() {
    float r = length(vLocal);
    if (r >= 1.0) discard;
    float gap = clearanceAtPixel() / vRadius;
    if (gap < -0.45) discard;
    vec2 coord = vLocal;
    coord += 0.11 * sin(coord.yx * 3.7 + vec2(vGrain.y * 2.07, vGrain.x * 8.5));
    vec3 cloud = plume(coord, vGrain.xy);
    float turbulence = dot(cloud - 0.5, vec3(0.91, 0.65, 0.33));
    float body = 1.0 - smoothstep(0.16, 0.93, r - turbulence);
    float alpha = vTone.a * body * (1.0 - smoothstep(0.78, 1.0, r)) * smoothstep(0.0, 0.31, vGrain.w);
    alpha *= smoothstep(-0.46 * (1.0 - r * r), 0.28, gap);
    if (alpha < 0.004) discard;
    vec2 sun = (mat3(viewMatrix) * sunWorld).xy;
    float toward = dot(sun, vLocal);
    float back = clamp(0.28 + toward * 0.72 + turbulence * 1.64, 0.0, 1.0);
    float edge = (1.0 - body) * smoothstep(0.30, 0.71, cloud.y);
    vec3 lit = vTone.rgb * (0.27 + back * 1.37 + 0.49 * edge);
    lit += vec3(0.157, 0.148, 0.123) * smoothstep(0.13, 0.6, toward) * (1.0 - body * 0.8);
    lit += vec3(0.011, 0.015, 0.019) * (1.0 - back);
    float fire = vGrain.z * max(0.0, 0.47 - 0.62 * vLocal.y + 0.72 * (cloud.z - 0.45));
    lit += vec3(0.83, 0.153, 0.021) * fire * fire;
    gl_FragColor = vec4(lit, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

// Why: 火团是一团翻滚的噪声：越靠中心越热，热度按白、黄、橙、暗红的顺序取色；按预乘透明度混合，几团火重叠时是一团浓密的火球，亮度不会累加到过曝，亮的部分进泛光。
const FLAME_FRAGMENT = `
varying vec2 vLocal;
varying vec4 vTone;
varying vec4 vGrain;
${SPRITE_NOISE}
void main() {
    vec2 p = vLocal;
    float rim = length(p);
    if (rim >= 1.0) discard;
    float gap = clearanceAtPixel() / vRadius;
    if (gap < -0.23) discard;
    p.x += 0.095 * sin(2.1 * p.y + vGrain.y * 3.69 + 17.33 * vGrain.x) + 0.09 * p.y;
    p.x *= 1.36 + p.y * 0.55;
    p.y += 0.17;
    vec3 field = plume(p * vec2(1.44, 0.97), vGrain.xy);
    float curl = dot(field - 0.5, vec3(0.90, 0.61, 0.33));
    float turbulence = 0.77 * curl + 0.54 * (field.x - 0.5);
    p.y += 0.15 * (field.y - 0.31);
    float thickness = 0.77 - length(p) + turbulence;
    float body = smoothstep(0.01, 0.33, thickness) * (1.0 - smoothstep(0.72, 1.0, rim));
    float heat = clamp((thickness * 0.76 + 0.37 * (field.z - 0.41) + 0.24 * curl) * (0.75 + 0.60 * vTone.a), 0.0, 1.0);
    vec3 color = mix(vec3(0.17, 0.011, 0.002), vec3(0.95, 0.083, 0.002), smoothstep(0.0, 0.37, heat));
    color = mix(color, vec3(1.62, 0.39, 0.019), smoothstep(0.31, 0.72, heat));
    color = mix(color, vec3(3.12, 1.43, 0.37), smoothstep(0.71, 1.0, heat));
    float alpha = body * min(1.0, 1.27 * vTone.a) * smoothstep(0.0, 0.22, vGrain.w);
    alpha *= smoothstep(-0.24 * (1.0 - rim), 0.08, gap);
    if (alpha < 0.005) discard;
    gl_FragColor = vec4(color * vTone.rgb * alpha, alpha);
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

// Why: 爆炸后的烟按世界尺寸画，普通混合压暗背后的画面，画在火光之前、被地形挡住时看不见；种子和年龄决定烟团的纹理。
export class Puffs {
    private readonly quads: Quads<typeof GRAIN_LAYOUT>;
    readonly eddies: { value: Texture | null } = { value: null };

    constructor(parent: Aerosol) {
        const material = new ShaderMaterial({
            vertexShader: GRAIN_VERTEX,
            fragmentShader: PUFF_FRAGMENT,
            uniforms: { gain: { value: 1 }, eddies: this.eddies, ...parent.softDepth, sunWorld: { value: SUN } },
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

// Why: 爆炸和燃烧的火团按世界尺寸画，画在烟之后；heat 决定颜色从暗红到白热，年龄让火团翻滚。
export class Flames {
    private readonly quads: Quads<typeof GRAIN_LAYOUT>;
    readonly eddies: { value: Texture | null } = { value: null };

    constructor(parent: Aerosol, gain: number) {
        const material = new ShaderMaterial({
            vertexShader: GRAIN_VERTEX,
            fragmentShader: FLAME_FRAGMENT,
            uniforms: { gain: { value: gain }, eddies: this.eddies, ...parent.softDepth },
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
