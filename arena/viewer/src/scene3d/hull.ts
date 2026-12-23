import { MeshStandardMaterial, type WebGLProgramParametersWithUniforms } from "three";
import { GROUND_COMMON_END, GUST_GLSL, groundShader, type GroundUniforms } from "./ground.js";
import { STRAIGHT } from "./kit.js";
import { FACADE_GLSL, facadeUniforms, type Scans } from "./scans.js";

const HULL_GLSL = `
#ifdef SNW_FACADES
${FACADE_GLSL}
#endif
varying vec3 vFinish;
varying vec3 vLocal;
varying vec3 vLocalNormal;
varying float vAbove;
varying vec3 vLayer;
vec2 panelUV(vec3 p, vec3 n) {
    vec3 a = abs(n);
    return a.x > a.y && a.x > a.z ? p.zy : (a.y > a.z ? p.xz : p.xy);
}
vec3 plate(vec2 p, float grain, out float wear) {
    vec2 size = vec2(1.24, 0.76);
    vec2 tile = p / size + vec2(0.285, 0.28);
    tile.x += mod(floor(tile.y), 2.0) * 0.5;
    vec2 edge = (0.5 - abs(fract(tile) - 0.5)) * size;
    float line = min(edge.x, edge.y);
    float pixel = max(fwidth(p.x), fwidth(p.y));
    float visible = 1.0 - smoothstep(0.02, 0.075, pixel);
    float seam = 1.0 - smoothstep(0.001, 0.005 + pixel, line);
    float lip = smoothstep(0.005, 0.012, line) * (1.0 - smoothstep(0.013, 0.02 + pixel, line));
    float rivet = length(edge - vec2(0.048, 0.041));
    float head = 1.0 - smoothstep(0.005, 0.013 + pixel, rivet);
    float border = 1.0 - smoothstep(0.01, 0.021 + pixel, rivet);
    wear = visible * (lip * (0.16 + 0.68 * grain) + 0.50 * head);
    float drift = groundHash(floor(tile)) - 0.5;
    float tone = 1.0 + 0.13 * drift + visible * (0.62 * head - 0.39 * border - 0.59 * seam);
    return vec3(tone, tone + 0.013 * drift, tone + 0.027 * drift);
}`;

const COATING = `
#include <color_fragment>
// Why: 挡住镜头的建筑要淡掉。有多重采样时按覆盖率淡，4 个采样点只有五档浓淡，中间的靠抖动补足，看上去是半透明；没有时只能逐个像素开关。
if (vFinish.z < 0.0) {
    float speck = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
#ifdef ALPHA_TO_COVERAGE
    diffuseColor.a = 1.0 + vFinish.z + 0.25 * (speck - 0.5);
#else
    if (-vFinish.z > speck) discard;
#endif
}
float soil = 1.0 - smoothstep(0.0, 0.52, vAbove);
float metal = vFinish.x;
float glass = 1.0 - smoothstep(0.1, 0.22, vFinish.y);
float wear = 0.0;
float grime = 0.5;
float relief = 0.0;
float frost = 0.0;
#ifndef SNW_SIMPLE
    vec2 surface = panelUV(vLocal, vLocalNormal);
    vec2 bend = vec2(0.0);
    vec4 scale = texture2D(grainMap, surface * 0.17 + 0.314);
    vec4 fleck = texture2D(grainMap, surface * 0.57 + 0.762);
    float drips = texture2D(grainMap, vec2(surface.x * 0.78, surface.y * 0.066) + 0.23).g;
    float plating = smoothstep(0.24, 0.54, metal) * (1.0 - glass);
    float stone = (1.0 - smoothstep(0.0, 0.15, metal)) * smoothstep(0.78, 0.9, vFinish.y);
    grime = scale.r * 0.45 + fleck.g * 0.29 + drips * 0.26;
    vec3 panel = plate(surface, scale.b, wear);
    wear *= plating;
    float dents = smoothstep(0.58, 0.81, scale.b * 0.65 + fleck.b * 0.35);
    float streaks = (1.0 - smoothstep(0.15, 0.5, drips)) * (1.0 - abs(vLocalNormal.y));
    vec3 paint = diffuseColor.rgb;
    float luma = dot(paint, vec3(0.213, 0.715, 0.072));
    paint = mix(paint, vec3(luma * 0.84), 0.36);
    paint *= mix(vec3(1.0), panel, plating);
    paint *= 0.51 + 0.74 * grime + 0.21 * fleck.b;
    paint *= 1.0 - 0.30 * streaks - stone * (0.05 + 0.55 * dents);
    float pitting = smoothstep(0.59, 0.81, 0.59 * scale.a + 0.31 * fleck.r + 0.18 * drips);
    float rust = smoothstep(0.58, 0.86, metal) * (0.29 + 0.54 * streaks) * pitting;
    paint = mix(paint, vec3(0.134, 0.056, 0.017) * (0.7 + fleck.b), rust);
    paint = mix(paint, vec3(0.40, 0.40, 0.36), wear * 0.43 + dents * plating * 0.14);
    paint *= 1.0 - 0.18 * streaks * smoothstep(0.48, 0.67, scale.r);
#ifdef SNW_FACADES
    // Why: 漆面、裸钢和混凝土各取一层扫描面材，比例放大到俯视时也看得出划痕、焊缝和模板印。
    Facade skin = facade(stone > 0.5 ? CONCRETE : metal > 0.68 ? STEEL : COAT, surface * (stone > 0.5 ? 0.42 : 0.57) + 0.37 * vLayer.y);
    float clad = (1.0 - glass) * max(stone, smoothstep(0.08, 0.26, metal));
    paint *= mix(vec3(1.0), skin.tint, clad);
    bend = skin.bend * clad;
    wear = max(wear, clad * smoothstep(1.7, 2.6, skin.tint.g) * 0.7);
#endif
    if (vFinish.z > 0.0) {
        vec4 textile = texture2D(grainMap, surface * 1.82 + 0.49);
        float pattern = smoothstep(0.45, 0.55, scale.g * 0.21 + fleck.r * 0.42 + textile.r * 0.37);
        float threads = smoothstep(0.53, 0.59, fleck.g * 0.62 + textile.g * 0.38);
        paint *= mix(vec3(1.0), mix(vec3(0.48, 0.54, 0.46), vec3(1.57, 1.42, 1.2), pattern) + threads * vec3(0.63, 0.37, 0.18), vFinish.z);
        paint *= 0.68 + 0.62 * textile.b;
    }
    // Why: 残骸和废墟不整体压黑：漆皮成片烧脱，露出烟灰、锈和灰白的底材，没烧透的地方还认得出原来的材质。
    if (vLayer.z > 0.0) {
        float blaze = vLayer.z * smoothstep(0.31, 0.56, 0.43 * scale.g + 0.31 * fleck.r + 0.26 * drips);
        float ash = smoothstep(0.42, 0.71, 0.56 * scale.b + 0.44 * fleck.g);
        vec3 crust = mix(vec3(0.027, 0.023, 0.021), vec3(0.103, 0.095, 0.088), ash);
        crust = mix(crust, vec3(0.142, 0.057, 0.021), smoothstep(0.12, 0.4, metal) * smoothstep(0.51, 0.69, 0.6 * scale.a + 0.4 * fleck.b));
        paint = mix(paint * (1.0 - 0.34 * vLayer.z), crust * (0.62 + 0.76 * fleck.b), blaze * 0.88);
        metal *= 1.0 - 0.76 * vLayer.z;
    }
    diffuseColor.rgb = mix(paint, vec3(0.008, 0.021, 0.038) + scale.r * vec3(0.009, 0.019, 0.023), glass);
    soil *= clamp(1.28 - 1.05 * scale.g + 0.39 * fleck.b, 0.0, 1.0);
    relief = (scale.b + fleck.b * 0.85 + 1.5 * wear) * (1.0 - glass) * (1.0 + 1.45 * stone);
    if (winter && vLayer.x > 0.01) {
        float cloth = smoothstep(0.09, 0.4, vFinish.z);
        float dust = 0.42 * scale.g + 0.34 * fleck.r + 0.24 * fleck.b;
        float lod = smoothstep(0.2, 0.98, vLocalNormal.y);
        float broad = smoothstep(1.11, 2.7, vLocal.y);
        float mantle = lod * (0.35 + 0.56 * broad + 0.48 * cloth);
        float flakes = smoothstep(0.54, 0.71, dust + 0.18 * lod + 0.27 * broad + cloth * 0.13 * (vLayer.y - 0.47));
        float hem = (1.0 - smoothstep(0.07, 0.24, vLocal.y)) * smoothstep(0.49, 0.7, dust) * (1.0 - metal);
        frost = vLayer.x * (1.0 - glass) * (mantle * flakes + 0.22 * hem);
        relief += 0.46 * frost;
    }
#else
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.058, 0.05, 0.044), 0.71 * vLayer.z);
    metal *= 1.0 - 0.76 * vLayer.z;
#endif
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.084, 0.065, 0.039) * (0.40 + grime * 0.82), soil * (winter ? 0.44 : 0.61));
if (winter) {
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.48, 0.535, 0.626) * (0.75 + grime * 0.44), frost);
    metal *= 1.0 - frost;
}
`;

function hullShader(shader: WebGLProgramParametersWithUniforms): void {
    shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
${GUST_GLSL}
attribute vec3 finish;
attribute vec3 gear;
attribute vec2 run;
attribute float burnt;
uniform float time;
uniform float focusUnit;
uniform float range;
varying vec3 vFinish;
varying vec3 vLocal;
varying vec3 vLocalNormal;
varying float vAbove;
varying vec3 vLayer;
vec2 gearTurn() {
    float roll = (gear.z > 0.0 ? run.y : run.x) / abs(gear.z);
    return vec2(cos(roll), -sin(roll));
}`)
        .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
if (gear.z != 0.0 && abs(gear.z) < ${STRAIGHT.toFixed(1)}) {
    vec2 turn = gearTurn();
    objectNormal.xy = mat2(turn.x, turn.y, -turn.y, turn.x) * objectNormal.xy;
}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
if (abs(gear.z) >= ${STRAIGHT.toFixed(1)}) {
    transformed.xy += gear.xy * (gear.z > 0.0 ? run.y : run.x);
} else if (gear.z != 0.0) {
    vec2 turn = gearTurn();
    transformed.xy = gear.xy + mat2(turn.x, turn.y, -turn.y, turn.x) * (transformed.xy - gear.xy);
}
if (finish.z >= 2.0) {
    float u = finish.z - 2.0;
    vec2 base = vec2(0.0);
#ifdef USE_INSTANCING
    base = instanceMatrix[3].xz;
#endif
    float phase = dot(base, vec2(0.79, 0.63));
    float wave = u * 9.2 - time * 6.8 + position.y * 1.86 + phase + 0.78 * sin(phase + time * 1.735);
    vec3 gust = gustAt(base + position.xz);
    transformed.xz += gust.xy * (u * 0.29);
    transformed.y += gust.z * u * (0.073 + 0.082 * cos(wave));
    float bend = (sin(wave) + 0.47 * sin(1.87 * wave - 0.8 * time)) * u * 0.086;
    transformed += vec3(0.78 * bend, 0.037 * u * sin(wave - 0.57), 0.63 * bend);
}`)
        .replace("#include <project_vertex>", `#include <project_vertex>
vFinish = vec3(finish.xy, finish.z >= 2.0 ? 0.17 : finish.z);
vLocal = position;
vLocalNormal = normal;
vLayer = vec3(0.0, 0.0, burnt);
#ifdef USE_INSTANCING_COLOR
    float brightness = dot(instanceColor.rgb, vec3(0.21, 0.72, 0.07));
    float mark = step(0.79, color.r) * step(0.79, color.g) * step(0.79, color.b);
    vLayer.x = (1.0 - mark) * (1.0 - burnt) * smoothstep(0.28, 0.74, brightness);
    vLayer.y = clamp(0.46 + instanceColor.b - instanceColor.r, 0.0, 1.0);
#endif
#ifdef USE_INSTANCING
    vAbove = (mat3(instanceMatrix) * transformed).y;
    if (finish.z < 0.0) {
        vFinish.z = 0.0;
        if (focusUnit > 0.0) {
            vec3 center = (modelViewMatrix * instanceMatrix[3]).xyz;
            float depth = range + center.z;
            float front = smoothstep(-0.65, -0.15, depth - finish.z);
            float edge = length(center.xy) + finish.z;
            vFinish.z = -front * focusUnit * (1.0 - smoothstep(0.58, 1.11, edge));
            if (vFinish.z < -0.9999) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }
    }
#else
    vAbove = transformed.y;
#endif`);
    shader.fragmentShader = shader.fragmentShader
        .replace(GROUND_COMMON_END, HULL_GLSL)
        .replace("#include <color_fragment>", COATING)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp(vFinish.y + 0.27 * (grime - 0.5) + soil * 0.32 - wear * 0.2 + frost * 0.37 + vLayer.z * 0.34, 0.05, 1.0);")
        .replace("#include <metalnessmap_fragment>", "float metalnessFactor = clamp((metal + 0.28 * wear) * (1.0 - soil), 0.0, 1.0);")
        .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
vec3 sheen = reflectedLight.directSpecular;
float crest = max(max(sheen.r, sheen.g), sheen.b);
reflectedLight.directSpecular = sheen / (1.0 + 0.51 * crest);
#ifndef SNW_SIMPLE
    if (glass > 0.01) {
        vec3 front = normalize(vViewPosition);
        vec3 ray = reflect(-front, normal) * mat3(viewMatrix);
        float sky = smoothstep(-0.09, 0.21, ray.y + 0.19 * (scale.r - 0.5));
        float sun = max(dot(ray, sunWorld), 0.0);
        vec3 reflection = mix(vec3(0.019, 0.022, 0.011), vec3(0.25, 0.39, 0.48), sky);
        reflection += sky * vec3(1.07, 0.78, 0.49) * (pow(sun, 12.0) + 1.75 * pow(sun, 192.0));
        float grazing = 1.0 - clamp(dot(front, normal), 0.0, 1.0);
        reflectedLight.indirectSpecular += reflection * (0.205 + 0.7 * grazing * grazing) * glass * (1.0 - soil);
    }
#endif`)
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
#ifndef SNW_SIMPLE
    vec3 a = dFdx(-vViewPosition);
    vec3 b = dFdy(-vViewPosition);
    vec3 u = cross(b, normal);
    vec3 v = cross(normal, a);
    float det = dot(a, u);
    vec3 slope = (dFdx(relief) * u + dFdy(relief) * v) * 0.0035 * sign(det) / max(1e-8, abs(det));
    normal = normalize(normal - slope * inversesqrt(1.0 + 28.0 * dot(slope, slope)));
#ifdef SNW_FACADES
    normal = facadeNormal(normal, -vViewPosition, surface, bend);
#endif
#endif`);
}

export function hullMaterial(uniforms: GroundUniforms, facades: Scans | undefined, simple: boolean): MeshStandardMaterial {
    const material = new MeshStandardMaterial({ vertexColors: true, envMapIntensity: 0.61, alphaToCoverage: !simple });
    const clad = simple ? undefined : facades;
    material.defines = simple ? { SNW_SIMPLE: "" } : clad ? { SNW_FACADES: "" } : {};
    material.onBeforeCompile = shader => {
        groundShader(shader, uniforms, { decals: false, detail: false });
        if (clad) Object.assign(shader.uniforms, facadeUniforms(clad));
        hullShader(shader);
    };
    material.customProgramCacheKey = () => (simple ? "snw-hull-simple" : clad ? "snw-hull-clad" : "snw-hull");
    return material;
}
