import type { WebGLProgramParametersWithUniforms } from "three";
import { GROUND_COMMON_END } from "./ground.js";
import { LEVEL } from "./heights.js";
import { SKY_GLSL, type SkyUniforms } from "./sky.js";

// Why: 波面用几层漂移的格点噪声求坡度，频率高到一个像素装不下就淡出；电影视角的屏幕空间倒影也用这一份，倒影和水面的波纹对得上。
const WAVE_GLSL = `
vec2 waveHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.xx + q.yz) * q.zy) * 2.0 - 1.0;
}
vec2 rippleSlope(vec2 p) {
    vec2 i = floor(p);
    vec2 f = p - i;
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(waveHash(i), waveHash(i + vec2(1.0, 0.0)), u.x), mix(waveHash(i + vec2(0.0, 1.0)), waveHash(i + 1.0), u.x), u.y);
}
vec3 waterNormal(vec2 p, float size) {
    vec2 bend = rippleSlope(p * 0.37 - vec2(0.11, 0.07) * time) * 0.6;
    vec2 q = p + bend;
    vec2 slope = 0.085 * rippleSlope(q * vec2(1.1, 1.7) + vec2(0.31, -0.22) * time)
        + 0.105 * clamp(1.0 - size * 2.2, 0.0, 1.0) * rippleSlope(q.yx * vec2(3.9, 2.6) + vec2(-0.52, 0.44) * time)
        + 0.095 * clamp(1.0 - size * 4.6, 0.0, 1.0) * rippleSlope(q * vec2(6.1, 8.3) + vec2(0.83, 0.71) * time)
        + 0.070 * clamp(1.0 - size * 9.5, 0.0, 1.0) * rippleSlope(q.yx * vec2(16.7, 13.1) - vec2(1.27, 1.43) * time);
    return normalize(vec3(-slope.x, 1.0, -slope.y));
}`;

// Why: 河心的浮冰是裂开的冰板：每个格子里随机放一个中心，离最近两个中心的距离差就是离裂缝有多远；后两个数是这块冰在不在、积雪多厚。
// 疏密按冰板自己的中心取，一整块冰要么在要么不在，不会被疏密的边界切开。
const FLOE_GLSL = `
vec3 floe(vec2 p, float scale, float share) {
    vec2 cell = floor(p);
    vec2 owner = cell;
    float first = 9.0;
    float second = 9.0;
    for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
            vec2 near = cell + vec2(i, j);
            float d = length(near + 0.5 + 0.46 * waveHash(near) - p);
            if (d < first) {
                second = first;
                first = d;
                owner = near;
            } else second = min(second, d);
        }
    }
    vec2 at = (owner + 0.5) / scale;
    vec4 land = textureLod(biomeMap, biomeUv(at), 0.0);
    float crowd = smoothstep(0.40, 0.66, textureLod(grainMap, at.yx * 0.0171 + 0.37, 0.0).r + 0.4 * land.a) * (1.0 - land.b);
    vec2 luck = 0.5 + 0.5 * waveHash(owner + 71.0);
    return vec3(second - first, step(luck.x, share * crowd), luck.y);
}`;

// Why: 从高处看，水的颜色大半来自水深：浅处透出河床，深处发黑，只有掠射时才映出天空；岸边和山影里的倒影是崖壁和树，比天空暗。
// 直射光和天光都乘着同一个水色，两者的比值只剩下这里晒不晒得到太阳。
export function waterShader(shader: WebGLProgramParametersWithUniforms, sky: SkyUniforms): void {
    Object.assign(shader.uniforms, sky);
    shader.fragmentShader = shader.fragmentShader
        .replace(GROUND_COMMON_END, `${SKY_GLSL}\n${WAVE_GLSL}\n${FLOE_GLSL}\nfloat iceSheet = 0.0;\nfloat bankShade = 1.0;`)
        .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
{
    vec4 bed = texture2D(biomeMap, biomeUv(vGround));
    vec4 flow = texture2D(grainMap, vGround * vec2(0.051, 0.083) + vec2(0.011, -0.007) * time);
    vec4 fleck = texture2D(grainMap, vGround * 0.31 + 0.12 * flow.rg + vec2(-0.013, 0.017) * time);
    float shore = smoothstep(0.03, 0.54, bed.a);
    bankShade = mix(1.0, 0.46, smoothstep(0.02, 0.4, bed.a));
    diffuseColor.rgb *= 0.78 + 0.44 * flow.r;
    float foam = smoothstep(0.60, 0.74, fleck.g * 0.62 + fleck.b * 0.38) * shore * shore;
    // Why: 浅滩上的水纹取两层漂移噪声相等的地方，画出来是一条条连着的细线，随水流慢慢变形。
    float across = texture2D(grainMap, vGround * 0.047 + vec2(0.009, 0.013) * time).g - texture2D(grainMap, vGround.yx * 0.053 - vec2(0.012, 0.007) * time).g;
    float riffle = (1.0 - smoothstep(0.0, 0.09, abs(across))) * bed.b * groundFade(3.0);
    diffuseColor = mix(diffuseColor, vec4(0.42, 0.45, 0.42, 0.9), max(foam * 0.6, riffle * 0.24));
    if (winter) {
        vec4 drift = texture2D(grainMap, vGround.yx * 0.0171 + 0.37);
        vec4 frost = texture2D(grainMap, vGround * 0.113);
        vec4 rime = texture2D(grainMap, vGround * 0.41);
        float footprint = groundFootprint();
        float ragged = 0.15 * (frost.g - 0.5) + 0.12 * (rime.r - 0.5);
        // Why: 河在基地附近按格子截断，尽头是一条直边；三面是岸的水不流动，先结成整片的裸冰，直边就看不出来。
        float still = smoothstep(0.65, 0.80, textureLod(biomeMap, biomeUv(vGround), 3.0).a);
        float field = bed.a + 0.3 * (frost.r + drift.g - 1.0) + ragged - 0.5 * bed.b;
        float shelf = smoothstep(0.17, 0.232 + footprint, field + 0.5 * still);
        vec3 slab = floe(vGround * 0.72 + 0.6 * ragged, 0.72, 0.62);
        vec3 chip = floe(vGround * 1.9 + 0.9 * ragged, 1.9, 0.46);
        float plate = slab.y * smoothstep(0.05, 0.10 + footprint, slab.x);
        float brash = chip.y * smoothstep(0.10, 0.17 + 2.0 * footprint, chip.x);
        iceSheet = max(shelf, max(plate, brash) * (1.0 - 0.5 * smoothstep(0.16, 0.5, footprint)));
        float rim = max(smoothstep(0.15, 0.2, field) * (1.0 - smoothstep(0.215, 0.33, field)), plate * (1.0 - smoothstep(0.08, 0.2, slab.x)));
        float snowy = mix(mix(chip.z, slab.z, plate), 0.7 * frost.b + 0.4 * rime.g - 0.06 + 0.5 * (field - 0.2), shelf);
        vec3 glaze = mix(vec3(0.17, 0.24, 0.28), vec3(0.53, 0.58, 0.64), smoothstep(0.2, 0.62, snowy + 0.5 * ragged));
        glaze *= 1.0 - 0.45 * still * (1.0 - smoothstep(0.015, 0.045 + footprint, slab.x));
        diffuseColor = mix(diffuseColor, vec4(mix(glaze, vec3(0.60, 0.65, 0.70), rim * 0.8), 0.97), iceSheet);
    }
}`,
        )
        .replace(
            "#include <normal_fragment_maps>",
            `#include <normal_fragment_maps>
vec3 waterUp = normalize(mix(waterNormal(vGround, groundFootprint()), vec3(0.0, 1.0, 0.0), 0.86 * iceSheet));
normal = normalize((viewMatrix * vec4(waterUp, 0.0)).xyz);`,
        )
        .replace(
            "#include <opaque_fragment>",
            `{
vec3 waterEye = normalize(cameraPosition - vec3(vGround.x, ${LEVEL.water.toFixed(2)}, vGround.y));
float facing = 1.0 - clamp(dot(waterEye, waterUp), 0.0, 1.0);
float mirror = (0.075 + 0.86 * pow(facing, 2.9)) * (1.0 - 0.72 * iceSheet);
vec3 mirrored = reflect(-waterEye, waterUp);
mirrored.y = abs(mirrored.y);
float sunlit = clamp(reflectedLight.directDiffuse.g / max(reflectedLight.indirectDiffuse.g * 1.6, 1e-5), 0.0, 1.0);
vec3 sky = skyColor(mirrored, time, 0.24) * bankShade * mix(0.42, 1.0, sunlit);
outgoingLight = mix(outgoingLight, sky * cloudShade(vGround), mirror);
diffuseColor.a = max(diffuseColor.a, mirror);
}
#include <opaque_fragment>`,
        );
}

export const REFLECTION_GLSL = `
uniform mat4 eyeToWorld;
uniform vec2 viewSpan;
uniform float time;
uniform sampler2D grainMap;
${WAVE_GLSL}
vec2 fromEye(vec3 p) {
    return 0.5 - p.xy / (2.0 * p.z * viewSpan);
}
vec3 reflectBank(vec3 color, float depth) {
    if (depth > 114.0 || focus > 93.0) return color;
    vec3 start = vec3((2.0 * vUv - 1.0) * viewSpan, -1.0) * depth;
    vec3 surface = (eyeToWorld * vec4(start, 1.0)).xyz;
    float error = abs(surface.y - (${LEVEL.water.toFixed(3)}));
    float tol = clamp(abs(eyeToWorld[3].y) * 0.0016, 0.002, 0.016);
    if (error > tol) return color;
    vec3 incident = normalize(start);
    vec3 up = vec3(0.0, 1.0, 0.0) * mat3(eyeToWorld);
    float grazing = 1.0 + dot(incident, up);
    if (grazing < 0.23) return color;
    vec3 wave = waterNormal(surface.xz, depth / focal) * mat3(eyeToWorld);
    vec3 ray = reflect(incident, normalize(mix(up, wave, 0.39)));
    float above = dot(ray, up);
    if (above <= 0.02) return color;
    float last = 0.0;
    float reach = 0.12 + depth * 0.005;
    for (int j = 0; j < 14; ++j) {
        vec3 p = start + ray * reach;
        vec2 uv = fromEye(p);
        vec2 margin = min(uv, 1.0 - uv);
        if (p.z >= -clipPlanes.x || min(margin.x, margin.y) < 0.0) break;
        float delta = -p.z - depthAt(uv);
        if (delta > 0.0) {
            for (int k = 0; k < 4; k++) {
                float mid = 0.5 * (last + reach);
                vec3 point = start + mid * ray;
                if (-point.z > depthAt(fromEye(point))) reach = mid;
                else last = mid;
            }
            p = start + ray * reach;
            uv = fromEye(p);
            float gap = -p.z - depthAt(uv);
            float confidence = 1.0 - smoothstep(0.055, 0.42 + 0.063 * reach, abs(gap));
            confidence *= smoothstep(0.0, 0.037, min(margin.x, margin.y));
            confidence *= smoothstep(0.027, 0.23, reach * above);
            confidence *= 1.0 - smoothstep(32.0, 110.0, depth + reach);
            vec2 offset = pixel * clamp(focal * (0.00041 + reach * 0.000093), 0.76, 4.7);
            vec3 reflected = 0.25 * (
                sceneAt(uv + offset * vec2(0.91, 0.44)) +
                sceneAt(uv + offset * vec2(-0.91, -0.44)) +
                sceneAt(uv + offset * vec2(-0.44, 0.91)) +
                sceneAt(uv + offset * vec2(0.44, -0.91)));
            reflected = min(reflected, vec3(2.3)) * vec3(0.81, 0.87, 0.85);
            float crest = max(max(color.r, color.g), color.b);
            float strength = smoothstep(0.23, 0.95, grazing) * (1.0 - smoothstep(0.73, 1.6, crest));
            return mix(color, reflected, confidence * strength * 0.71);
        }
        last = reach;
        reach = 1.41 * reach + 0.058;
    }
    return color;
}`;
