import { loadAtlas, type Atlas } from "./scans.js";

const SIZES = { blast: 2048, puff: 1536, flame: 1536 } as const;

export type Volumes = Record<keyof typeof SIZES, Atlas>;

// Why: 爆炸、烟团和火焰是离线流体模拟的 64 帧，不在浏览器里现算；每帧存右、左、上、前四个方向的受光、不透明度和火焰热度，太阳和镜头怎么转都能重新打光。
export async function loadVolumes(): Promise<Volumes> {
    const [blast, puff, flame] = await Promise.all([loadAtlas("blast", SIZES.blast), loadAtlas("puff", SIZES.puff), loadAtlas("flame", SIZES.flame)]);
    return { blast, puff, flame };
}

export function volumeUniforms(atlas: Atlas): { volumeLight: { value: Atlas["color"] }; volumeCore: { value: Atlas["relief"] } } {
    return { volumeLight: { value: atlas.color }, volumeCore: { value: atlas.relief } };
}

// Why: 相邻两帧按小数部分混合，慢放和暂停时也连续；没有存从下往上的受光，用左右之和减去上方估出来。
export const VOLUME_GLSL = `
uniform sampler2D volumeLight;
uniform sampler2D volumeCore;
uniform vec3 sunTone;
uniform vec3 skyTone;
vec4 volumeSide;
vec2 volumeHeart;
void volumeAt(vec2 local, float frame) {
    vec2 inset = clamp(vec2(0.5 + 0.5 * local.x, 0.5 - 0.5 * local.y), 0.01, 0.99);
    vec2 pair = mod(vec2(floor(frame), floor(frame) + 1.0), 64.0);
    vec2 a = (vec2(mod(pair.x, 8.0), floor(pair.x / 8.0)) + inset) / 8.0;
    vec2 b = (vec2(mod(pair.y, 8.0), floor(pair.y / 8.0)) + inset) / 8.0;
    volumeSide = mix(texture2D(volumeLight, a), texture2D(volumeLight, b), fract(frame));
    volumeHeart = mix(texture2D(volumeCore, a).rg, texture2D(volumeCore, b).rg, fract(frame));
}
float volumeFrom(vec3 d) {
    vec3 share = d * d;
    float under = max(volumeSide.r + volumeSide.g - volumeSide.b, 0.06);
    float through = 0.08 + 0.62 * (1.0 - volumeSide.a);
    return (d.x > 0.0 ? volumeSide.r : volumeSide.g) * share.x + (d.y > 0.0 ? volumeSide.b : under) * share.y + (d.z > 0.0 ? volumeHeart.r : through) * share.z;
}
vec3 volumeShade(vec3 sun, vec3 up) {
    return sunTone * volumeFrom(sun) + skyTone * (0.7 * volumeFrom(up) + 0.3 * volumeHeart.r);
}
vec3 volumeGlow(float heat) {
    vec3 light = vec3(0.30, 0.060, 0.008) * smoothstep(0.12, 0.36, heat);
    light = mix(light, vec3(1.55, 0.42, 0.038), smoothstep(0.26, 0.52, heat));
    light = mix(light, vec3(2.6, 0.88, 0.090), smoothstep(0.44, 0.80, heat));
    return mix(light, vec3(3.6, 1.62, 0.29), smoothstep(0.80, 1.20, heat));
}`;
