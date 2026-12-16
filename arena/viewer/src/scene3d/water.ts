import type { WebGLProgramParametersWithUniforms } from "three";
import { GROUND_COMMON_END } from "./ground.js";
import { LEVEL } from "./heights.js";
import { SKY_GLSL, type SkyUniforms } from "./sky.js";

const WAVE_GLSL = `
vec2 waveSlope(vec2 p, vec2 direction, float frequency, float amplitude, float speed, float size) {
    return direction * (amplitude * frequency * clamp(1.0 - size * frequency * 0.5, 0.0, 1.0) * cos(dot(p, direction) * frequency + time * speed));
}
vec3 waterNormal(vec2 p, float size) {
    vec2 slope = waveSlope(p, vec2(0.8, 0.6), 2.1, 0.035, 1.3, size)
        + waveSlope(p, vec2(-0.6, 0.8), 3.3, 0.025, 1.9, size)
        + waveSlope(p, vec2(0.2, -0.98), 5.7, 0.015, 2.6, size)
        + waveSlope(p, vec2(-0.92, -0.39), 8.9, 0.009, 3.4, size);
    vec2 gust = texture2D(grainMap, vec2(p.x * 0.064, p.y * 0.153) + vec2(0.025, -0.018) * time).gb;
    vec2 fine = texture2D(grainMap, vec2(p.x * 0.032, p.y * 0.076) + vec2(-0.026, 0.012) * time).rg;
    slope = 0.48 * slope + (gust - 0.5) * 0.32 + (fine - 0.5) * 0.45;
    return normalize(vec3(-slope.x, 1.0, -slope.y));
}`;

export function waterShader(shader: WebGLProgramParametersWithUniforms, sky: SkyUniforms): void {
    Object.assign(shader.uniforms, sky);
    shader.fragmentShader = shader.fragmentShader
        .replace(GROUND_COMMON_END, `${SKY_GLSL}\n${WAVE_GLSL}`)
        .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
{
    vec4 bed = texture2D(biomeMap, vGround / side);
    vec4 flow = texture2D(grainMap, vGround * 0.069 + vec2(0.006, -0.004) * time);
    float shallow = max(1.0 - clamp((vColor.a - 0.55) / 0.33, 0.0, 1.0), bed.b);
    float shore = smoothstep(0.03, 0.54, bed.a + 0.28 * (flow.g - 0.5));
    float pattern = flow.g * 0.5 + 0.27 * flow.b + 0.23 * flow.a;
    float foam = smoothstep(0.48, 0.78, pattern) * max(shore, shallow * 0.33);
    diffuseColor.rgb *= (0.70 + 0.65 * flow.r) * (1.0 - shore * 0.45);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.61, 0.69, 0.65), foam * 0.65);
    diffuseColor.a = mix(diffuseColor.a, 0.91, foam);
    if (winter) {
        vec4 frost = texture2D(grainMap, vGround * 0.154);
        float ice = smoothstep(0.11, 0.43, bed.a + 0.61 * (frost.r - 0.48) + 0.33 * (frost.g - 0.5)) * (1.0 - 0.85 * shallow);
        vec3 blue = diffuseColor.rgb * vec3(0.66, 0.79, 1.13);
        diffuseColor.rgb = mix(blue, vec3(0.475, 0.585, 0.739) * (0.68 + 0.64 * frost.b), ice);
        diffuseColor.a = mix(diffuseColor.a, 0.98, ice);
    }
}`,
        )
        .replace(
            "#include <normal_fragment_maps>",
            `#include <normal_fragment_maps>
vec3 waterUp = waterNormal(vGround, groundFootprint());
normal = normalize((viewMatrix * vec4(waterUp, 0.0)).xyz);`,
        )
        .replace(
            "#include <opaque_fragment>",
            `{
vec3 waterEye = normalize(cameraPosition - vec3(vGround.x, ${LEVEL.water.toFixed(2)}, vGround.y));
float facing = 1.0 - clamp(dot(waterEye, waterUp), 0.0, 1.0);
float mirror = 0.135 + 0.625 * pow(facing, 2.13);
vec4 drift = texture2D(grainMap, vGround * 0.024 - time * vec2(0.005, 0.002));
vec3 sky = skyColor(reflect(-waterEye, waterUp), time, 0.58);
float sparkle = smoothstep(0.69, 0.935, drift.b * 0.64 + drift.a * 0.36 + 0.55 * (waterUp.z - 0.10));
outgoingLight = mix(outgoingLight, sky * vec3(0.85, 0.82, 0.67) * cloudShade(vGround), mirror);
outgoingLight += vec3(1.4, 1.25, 0.92) * sparkle * smoothstep(0.45, 0.68, drift.r);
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
