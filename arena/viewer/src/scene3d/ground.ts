import { DataTexture, LinearFilter, RedFormat, UnsignedByteType, Vector3, Vector4, type Material, type Texture, type WebGLProgramParametersWithUniforms } from "three";

import { APRON } from "./mouths.js";
import { grainTexture, type Surface } from "./surface.js";

// Why: 镜头总从南往北看，太阳放在西边略偏南，山的南坡、房屋和车辆朝镜头的一面都有侧光。
export const SUN = new Vector3(-0.82, 0.5, 0.12).normalize();

const GUSTS = 4;

export const GUST_GLSL = `
uniform vec4 gusts[${GUSTS}];
uniform int gustCount;
vec3 gustAt(vec2 p) {
    vec3 impulse = vec3(0.0);
    for (int i = 0; i < ${GUSTS}; ++i) {
        if (i >= gustCount) break;
        vec4 wave = gusts[i];
        vec2 offset = p - wave.xy;
        float d = length(offset);
        float r = d / wave.z;
        float t = wave.w - r * 0.146;
        if (t < 0.0 || r > 3.31) continue;
        float force = smoothstep(0.0, 0.052, t) * (1.0 - smoothstep(0.04, 0.78, t));
        force *= 1.0 - smoothstep(0.38, 3.31, r);
        impulse.xy += offset * (force * cos(t * 8.7) / max(d, 0.01));
        impulse.z = max(impulse.z, force);
    }
    return impulse;
}`;

export interface GroundUniforms {
    winter: { value: boolean };
    gustCount: { value: number };
    gusts: { value: Vector4[] };
    sunWorld: { value: Vector3 };
    grainMap: { value: DataTexture };
    biomeMap: { value: DataTexture };
    roadMap: { value: DataTexture };
    coverMap: { value: DataTexture };
    clearMap: { value: DataTexture };
    focusUnit: { value: number };
    worksMap: { value: DataTexture };
    range: { value: number };
    cinematic: { value: boolean };
    fowMap: { value: DataTexture };
    fowOn: { value: number };
    side: { value: number };
    bedMap: { value: DataTexture | null };
    bendMap: { value: DataTexture | null };
    bendRect: { value: Vector4 };
    decalMap: { value: Texture | null };
    decalRect: { value: Vector4 };
    decalOn: { value: number };
    time: { value: number };
}

export function groundUniforms(side: number, surface: Surface, ground: DataTexture): GroundUniforms {
    const fog = new DataTexture(new Uint8Array(side * side).fill(255), side, side, RedFormat, UnsignedByteType);
    fog.magFilter = LinearFilter;
    fog.minFilter = LinearFilter;
    fog.needsUpdate = true;
    return {
        winter: { value: surface.season === "winter" },
        gustCount: { value: 0 },
        gusts: { value: Array.from({ length: GUSTS }, () => new Vector4()) },
        sunWorld: { value: SUN },
        grainMap: { value: grainTexture() },
        biomeMap: { value: surface.terrain },
        roadMap: { value: surface.roads },
        coverMap: { value: surface.cover },
        clearMap: { value: surface.screening.texture },
        focusUnit: surface.screening.focusUnit,
        worksMap: { value: ground },
        range: { value: 1 },
        cinematic: { value: false },
        fowMap: { value: fog },
        fowOn: { value: 0 },
        side: { value: side },
        bedMap: { value: null },
        bendMap: { value: null },
        bendRect: { value: new Vector4(0, 0, 0, 0) },
        decalMap: { value: null },
        decalRect: { value: new Vector4(0, 0, 1, 1) },
        decalOn: { value: 0 },
        time: { value: 0 },
    };
}

export function gust(uniforms: GroundUniforms, x: number, z: number, radius: number, seconds: number): void {
    const { gusts, gustCount } = uniforms;
    let slot = gustCount.value;
    for (let i = 0; i < gustCount.value; i++) {
        const v = gusts.value[i]!;
        if ((x - v.x) ** 2 + (z - v.y) ** 2 < 0.12 && Math.abs(v.w - seconds) < 0.05) {
            v.z = Math.max(radius, v.z);
            return;
        }
    }
    if (slot === GUSTS) {
        let priority = radius * (1.31 - seconds);
        for (let i = 0; i < GUSTS; i++) {
            const v = gusts.value[i]!;
            const score = v.z * (1.31 - v.w);
            if (score < priority) {
                slot = i;
                priority = score;
            }
        }
        if (slot === GUSTS) return;
    } else {
        gustCount.value++;
    }
    gusts.value[slot]!.set(x, z, radius, seconds);
}

export interface GroundOptions {
    decals: boolean | "deck";
    detail: boolean;
}

export const GROUND_COMMON_END = "// snw ground common end";

// Why: 云影按世界坐标和显示时刻随风移动，压暗太阳的直射光，所有用这套着色的地面、树木、建筑和单位都在同一片云影里。
const NOISE_GLSL = `
uniform vec3 sunWorld;
uniform sampler2D grainMap;
uniform sampler2D roadMap;
uniform sampler2D biomeMap;
uniform float range;
uniform bool cinematic;
uniform bool winter;
varying vec2 vAir;
vec2 biomeUv(vec2 p) {
    return (p + ${APRON.toFixed(1)}) / (side + ${(2 * APRON).toFixed(1)});
}
float groundHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}
float groundNoise(vec2 p) {
    return texture2D(grainMap, p * (1.0 / 32.0)).g;
}
float groundFootprint() {
    return max(fwidth(vGround.x), fwidth(vGround.y));
}
float groundFade(float frequency) {
    return clamp(1.0 - groundFootprint() * frequency * 0.5, 0.0, 1.0);
}
float cloudShade(vec2 p) {
    vec2 q = p * 0.0044 + vec2(time * 0.0011, -time * 0.0007);
    vec2 cover = texture2D(grainMap, q).rg;
    float cloud = smoothstep(0.50, 0.66, cover.x + 0.18 * (cover.y - 0.5));
    return 1.0 - 0.66 * cloud;
}`;

// Why: 迷雾和地面贴图按世界坐标取样，写进 Three.js 自带材质的着色器里，光照和阴影照常由自带材质算（《引擎实现说明》8.9）。
export function shadeGround(material: Material, uniforms: GroundUniforms, options: GroundOptions): void {
    material.onBeforeCompile = (shader) => groundShader(shader, uniforms, options);
    material.customProgramCacheKey = () => `snw-ground-${options.decals}-${options.detail}`;
}

// Why: 地面的颗粒按世界坐标的两层噪声调亮度，格子内部也有明暗，拉近时不是一块块的纯色；一个像素盖住的地面比噪声的波长还宽时这一层淡掉，拉远时不闪。
const DETAIL_FRAGMENT = `
#include <color_fragment>
diffuseColor.rgb *= 0.9 + 0.12 * mix(0.5, groundNoise(vGround * 1.7), groundFade(1.7)) + 0.08 * mix(0.5, groundNoise(vGround * 6.1 + 13.0), groundFade(6.1));`;

export function groundShader(shader: WebGLProgramParametersWithUniforms, uniforms: GroundUniforms, options: GroundOptions): void {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vGround;\nvarying vec2 vAir;").replace(
        "#include <project_vertex>",
        `#include <project_vertex>
vec4 groundPosition = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
groundPosition = instanceMatrix * groundPosition;
#endif
vec3 snwScenePoint = (modelMatrix * groundPosition).xyz;
vGround = snwScenePoint.xz;
vAir = vec2(snwScenePoint.y, -mvPosition.z);`,
    );
    const decal = options.decals
        ? `vec2 decalUv = (vGround - decalRect.xy) / decalRect.zw;
if (${options.decals === "deck" ? "abs(vFinish - 9.0) < 0.4 && vFace.y > 0.9 && " : ""}decalOn > 0.5 && decalUv.x >= 0.0 && decalUv.y >= 0.0 && decalUv.x <= 1.0 && decalUv.y <= 1.0) {
    vec4 decal = texture2D(decalMap, decalUv);
    gl_FragColor.rgb = gl_FragColor.rgb * (1.0 - decal.a) + decal.rgb;
}`
        : "";
    shader.fragmentShader = shader.fragmentShader
        .replace(
            "#include <common>",
            `#include <common>
varying vec2 vGround;
uniform sampler2D fowMap;
uniform float fowOn;
uniform float side;
uniform sampler2D decalMap;
uniform vec4 decalRect;
uniform float decalOn;
uniform float time;${NOISE_GLSL}
${GROUND_COMMON_END}`,
        )
        .replace("#include <fog_fragment>", `if (!cinematic) {
    #include <fog_fragment>
}`)
        .replace("#include <color_fragment>", options.detail ? DETAIL_FRAGMENT : "#include <color_fragment>")
        .replace(
            "#include <lights_fragment_end>",
            `#include <lights_fragment_end>
{
float cloud = cloudShade(vGround);
reflectedLight.directDiffuse *= cloud;
reflectedLight.directSpecular *= cloud;
}`,
        )
        .replace(
            "#include <opaque_fragment>",
            `#include <opaque_fragment>
{
float seen = mix(1.0, texture2D(fowMap, vGround / side).r, fowOn);
float outside = length(max(abs(vGround - side * 0.5) - side * 0.5, 0.0));
vec3 direction = normalize(vec3(vGround.x, vAir.x, vGround.y) - cameraPosition);
float mist = texture2D(grainMap, vGround * 0.0047 + time * vec2(0.00064, -0.0004)).r;
float valley = (0.35 + 1.3 * mist) * exp(-max(vAir.x, 0.0) * 0.16);
float toward = 0.5 + 0.5 * dot(normalize(direction.xz), normalize(sunWorld.xz));
float glare = pow(max(0.0, dot(direction, sunWorld)), 6.5);
vec3 scatter = winter ? mix(vec3(0.200, 0.268, 0.372), vec3(0.470, 0.455, 0.440), toward * toward) : mix(vec3(0.180, 0.222, 0.262), vec3(0.500, 0.385, 0.235), toward * toward);
scatter += (winter ? vec3(0.62, 0.47, 0.34) : vec3(0.80, 0.47, 0.20)) * glare;
float optical;
if (cinematic) {
    float depth = max(0.0, (vAir.y - 1.04 * range) / max(range, 18.0));
    optical = depth * (0.10 + 0.12 * valley) + 0.09 * smoothstep(0.94, 1.92, vAir.y / range) * valley;
    optical += smoothstep(39.0, 248.0, vAir.y) * 0.34;
    if (winter) optical *= 1.2;
} else {
    float depth = max(0.0, vAir.y / range - 0.93);
    optical = depth * (0.24 + 0.42 * valley) + smoothstep(4.0, 120.0, outside) * 0.5;
    scatter *= 0.82;
}
gl_FragColor.rgb = mix(scatter, gl_FragColor.rgb, exp(-optical));
float gray = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
gl_FragColor.rgb = mix(vec3(gray), gl_FragColor.rgb, clamp(seen * 1.6 - 0.6, 0.0, 1.0)) * (0.037 + 0.963 * seen);
${decal}
}`,
        );
}

