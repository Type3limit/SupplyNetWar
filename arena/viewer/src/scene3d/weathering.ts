import { MeshPhongMaterial, type WebGLProgramParametersWithUniforms } from "three";
import { groundShader, type GroundUniforms } from "./ground.js";
import { FACADE_GLSL, facadeUniforms, type Scans } from "./scans.js";
import { railShader, screenShader } from "./screening.js";

export const FINISH = { plaster: 0, tiles: 1, panel: 2, timber: 3, metal: 4, roof: 4.25, glass: 5, window: 5.25, masonry: 6, straw: 7, sails: 8, deck: 9, boards: 10 } as const;

const WEATHER = `
varying vec3 vLocal;
varying vec3 vFace;
varying float vFinish;
varying float vHouse;
vec2 facadeAt = vec2(0.0);
vec2 facadeBend = vec2(0.0);
#ifdef SNW_FACADES
${FACADE_GLSL}
#endif
float courses(float axis, float line) {
    float pixel = max(fwidth(axis), 0.006);
    return (1.0 - smoothstep(line - pixel, line + pixel, abs(fract(axis) - 0.5))) * (1.0 - smoothstep(0.22, 0.93, pixel));
}
vec3 weather(vec3 color, inout float specularStrength) {
    vec3 face = abs(vFace);
    vec2 uv = face.y > 0.8 ? vLocal.xz : vec2(face.x > face.z ? vLocal.z : vLocal.x, vLocal.y);
    vec2 seed = uv + 0.13 * vec2(vLocal.z, vLocal.x);
    seed += 0.004 * vGround + vec2(0.37, 0.92);
    vec4 stain = texture2D(grainMap, seed * 0.062);
    vec4 grit = texture2D(grainMap, seed * 0.38 + vec2(0.16, 0.61));
    float wet = (1.0 - smoothstep(-0.12, 0.61, vLocal.y + 0.24 * (stain.g - 0.5)));
    float scale = 0.40 + 0.36 * stain.r + 0.51 * grit.b + 0.315 * grit.g;
    float rough = 0.025;
    float sheen = 0.0;
    // Why: 有扫描面材时，砖缝、瓦楞和板缝都来自扫描；没有时退回按坐标画的纹路。
    float drawn = 1.0;
#ifdef SNW_FACADES
    float layer = -1.0;
    vec2 slope = face.y > 0.3 ? vec2(vLocal.x, length(vec2(vLocal.y, vLocal.z)) * sign(vLocal.z)) : uv;
    if (vFinish < 0.5) { layer = PLASTER; facadeAt = uv * 0.47; }
    else if (vFinish < 1.5) { layer = TILES; facadeAt = vec2(vLocal.x, -abs(slope.y)) * 1.05; }
    else if (vFinish < 2.5) { layer = CONCRETE; facadeAt = uv * 0.41; }
    else if (vFinish < 3.5 || vFinish > 9.5) { layer = PLANKS; facadeAt = (face.y > 0.8 ? uv : uv.yx) * 0.71; }
    else if (vFinish < 4.6) { layer = vFinish < 4.1 ? STEEL : COAT; facadeAt = uv * 0.53; }
    else if (abs(vFinish - 6.0) < 0.45) { layer = MASONRY; facadeAt = uv * 0.62; }
    else if (vFinish > 6.5 && vFinish < 7.5) { layer = THATCH; facadeAt = slope * 0.58; }
    else if (vFinish > 8.5) { layer = PLANKS; facadeAt = vLocal.zx * 0.36; }
    if (layer >= 0.0) {
        facadeAt += fract(vHouse * vec2(0.37, 0.71));
        Facade skin = facade(layer, facadeAt);
        color *= vFinish > 8.5 && vFinish < 9.5 ? skin.tint * vec3(0.52, 0.55, 0.60) : skin.tint;
        facadeBend = skin.bend;
        drawn = 0.0;
    }
#endif
    if (vFinish < 0.5 || abs(vFinish - 6.0) < 0.45) {
        bool wall = vFinish < 0.5;
        float height = uv.y * (wall ? 9.1 : 4.75);
        float width = uv.x * (wall ? 4.0 : 2.0) + floor(height + 0.5) * 0.5;
        float seam = max(courses(height, 0.047), courses(width, 0.023)) * (wall ? 1.0 : drawn);
        float brick = groundHash(floor(vec2(width, height) + 0.5));
        float exposed = wall ? smoothstep(0.535, 0.762, stain.g + wet * 0.23 + 0.34 * (grit.b - 0.5) - 0.09 * (1.0 - drawn)) : drawn;
        float variation = (brick - 0.5) * groundFade(5.0);
        scale *= mix(1.0, 0.96 + variation * 0.38 - 0.36 * seam, exposed);
        if (wall) color = mix(color, vec3(0.27, 0.126, 0.079), exposed * 0.79);
        scale *= 1.0 - wet * 0.48;
        rough = 0.019;
    } else if (vFinish < 1.5) {
        float row = abs(vLocal.z) * 7.0;
        float tile = vLocal.x * 9.3 + 0.5 * floor(row + 0.5);
        float ridges = cos(tile * 6.28318) * groundFade(11.0);
        float variation = groundHash(floor(vec2(tile, row) + 0.5)) - 0.5;
        scale *= 0.95 + drawn * (0.15 * ridges + 0.42 * variation * groundFade(8.5) - 0.48 * courses(row, 0.049));
        rough = 0.085;
    } else if (vFinish < 2.5) {
        vec2 panel = (uv - vec2(0.0, 0.257)) / vec2(1.093, 1.318);
        float seam = max(courses(panel.x, 0.011), courses(panel.y + 0.5, 0.009));
        float tone = groundHash(floor(panel + vec2(0.5, 0.0)));
        float leak = texture2D(grainMap, uv * vec2(0.286, 0.026)).g;
        float streak = smoothstep(0.53, 0.68, stain.g * 0.53 + 0.47 * leak + 0.16 * wet);
        float flake = smoothstep(0.602, 0.777, stain.g + 0.37 * (grit.g - 0.5));
        scale *= (0.897 + tone * 0.186) * (1.0 - seam * 0.39 - wet * 0.29 - streak * 0.31);
        color = mix(color, vec3(0.179, 0.155, 0.128), 0.78 * flake);
    } else if (vFinish < 3.5 || vFinish > 9.5) {
        float axis = (face.y > 0.8 ? uv.y : uv.x) * 7.8;
        float grain = texture2D(grainMap, vec2(axis * 0.046, uv.y * 0.086)).g;
        scale *= 0.77 + 0.47 * grain - 0.35 * drawn * courses(axis, 0.034) - 0.33 * wet;
        rough = 0.035;
    } else if (vFinish < 4.5) {
        float rust = smoothstep(0.57, 0.79, 0.25 * grit.b + 0.60 * stain.g + 0.15 * stain.r + 0.12 * wet);
        color = mix(color, vec3(0.189, 0.081, 0.034), rust);
        rough = 0.31 - 0.25 * rust;
        scale *= 1.0 - 0.26 * wet;
    } else if (vFinish < 5.5) {
        float horizon = smoothstep(0.26, 0.83, stain.r + 0.51 * (stain.g - 0.46));
        color = mix(color, vec3(0.079, 0.123, 0.142), horizon * 0.83);
        rough = 0.55;
        sheen = 0.021 * horizon;
        if (vFinish > 5.12) {
            vec2 pane = vec2(uv.x / 1.093 + 0.5, (uv.y - 0.25) / 1.318);
            vec2 offset = floor(pane) + vHouse * vec2(2.0, 9.0) + 31.0 * vFace.xz;
            vec2 q = fract(pane);
            float room = groundHash(offset);
            float blind = groundHash(offset + 4.0);
            float side = smoothstep(0.036, 0.11, abs(q.x - 0.45) - 0.28 * room + (grit.b - 0.5) * 0.064);
            float shade = smoothstep(0.006, 0.04, q.y - 0.83 + 0.48 * blind);
            float folds = 0.79 + 0.21 * cos(94.2 * q.x + 1.8 * stain.b) * groundFade(15.0);
            float cover = mix(side * folds, shade, step(0.54, blind));
            vec3 fabric = mix(vec3(0.095, 0.084, 0.065), vec3(0.246, 0.214, 0.165), room);
            color = mix(color * (0.41 + 0.78 * room), fabric, cover * smoothstep(0.22, 0.47, room));
            color += vec3(0.093, 0.046, 0.013) * smoothstep(0.92, 0.97, blind) * (1.0 - cover);
            rough *= 0.71 + 0.28 * blind;
        }
    } else if (vFinish > 8.5) {
        float ruts = 1.0 - smoothstep(0.09, 0.28, abs(abs(vLocal.z) - 0.57) + (stain.g - 0.5) * 0.19);
        float gaps = drawn * courses(vLocal.x * 5.0, 0.023);
        scale *= 1.0 - 0.26 * ruts - 0.51 * gaps;
        float splinters = texture2D(grainMap, vLocal.xz * vec2(0.74, 0.077)).g;
        scale *= 0.66 + 0.71 * splinters;
        rough = 0.1;
    } else {
        scale *= 0.72 + 0.58 * texture2D(grainMap, uv * vec2(1.0, 0.07)).b;
    }
    vec3 surface = color * scale + vec3(sheen);
    if (winter && vFace.y > 0.28 && abs(vFinish - 8.0) > 0.4) {
        vec4 coat = texture2D(grainMap, vGround * 0.119 + vLocal.y * vec2(0.39, -0.047));
        float load = vFace.y + 0.45 * (coat.r - 0.53) + 0.21 * (coat.g - 0.5) + 0.106 * (grit.g - 0.5);
        if (abs(vFinish - 1.0) < 0.4) load += 0.025 - 0.178 * sin(1.71 * abs(vLocal.z));
        if (abs(vFinish - 4.25) < 0.1) load -= 0.197 + 0.224 * (stain.g - 0.5) + 0.096 * (grit.b - 0.5);
        if (abs(vFinish - 9.0) < 0.4) {
            float track = 1.0 - smoothstep(0.092, 0.252, abs(abs(vLocal.z) - 0.564) + 0.141 * (coat.g - 0.5));
            load -= 0.36 * track + 0.19 * (1.0 - smoothstep(0.77, 1.31, abs(vLocal.z)));
        }
        float cover = smoothstep(0.717, 0.815, load);
        vec3 snow = vec3(0.581, 0.639, 0.728) * (0.86 + 0.061 * grit.b + 0.127 * stain.r + 0.048 * scale);
        surface = mix(surface, snow, cover);
        rough = mix(rough, 0.078, cover);
    }
    specularStrength = rough;
    return surface;
}`;

function weatherShader(shader: WebGLProgramParametersWithUniforms, uniforms: GroundUniforms, facades: Scans | undefined, building: boolean, mill: boolean): void {
    if (facades) Object.assign(shader.uniforms, facadeUniforms(facades));
    groundShader(shader, uniforms, { decals: building ? false : "deck", detail: false });
    if (building) screenShader(shader, uniforms, mill);
    else railShader(shader, uniforms);
    const output = "varying vec3 vLocal;\nvarying vec3 vFace;\nvarying float vFinish;\nvarying float vHouse;\n";
    shader.vertexShader = shader.vertexShader.replace("#include <common>",
        "#include <common>\n" + output + (mill || !building ? "" : "attribute vec3 finish;"))
        .replace("#include <begin_vertex>", `#include <begin_vertex>
vLocal = position;
vFace = normal;
vFinish = finish.z;
vHouse = 0.0;
#ifdef USE_INSTANCING
    vHouse = fract(dot(floor(instanceMatrix[3].xz * 2.0), vec2(0.1757, 0.3178))) * 117.0;
#endif`);
    if (building) shader.vertexShader = shader.vertexShader.replace("#include <color_vertex>", `#include <color_vertex>
vec2 seed = floor(instanceMatrix[3].xz * 2.0);
float house = fract(dot(seed, vec2(0.1757, 0.3178)));
if (finish.z == 1.0) {
    vec3 slate = vec3(0.074, 0.078, 0.082);
    vec3 tile = vec3(0.347, 0.103, 0.054);
    float layer = smoothstep(0.35, 0.831, house);
    vColor.rgb = mix(vColor.rgb, mix(slate, tile, layer), 0.81);
} else if (finish.z == 2.0) {
    vColor.rgb *= mix(vec3(0.79, 0.885, 0.959), vec3(1.13, 1.016, 0.867), house);
} else if (finish.z == 0.0) {
    vColor.rgb = mix(vColor.rgb, mix(vec3(0.321, 0.257, 0.174), vec3(0.763, 0.735, 0.58), house), 0.52);
} else if (finish.z == 3.0 && color.g > color.r) {
    vColor.rgb *= mix(vec3(0.62, 0.87, 1.61), vec3(1.57, 0.79, 0.54), house);
}`);
    shader.fragmentShader = shader.fragmentShader.replace("void main() {", WEATHER + "\nvoid main() {")
        .replace("#include <specularmap_fragment>", "#include <specularmap_fragment>\ndiffuseColor.rgb = weather(diffuseColor.rgb, specularStrength);")
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
#ifdef SNW_FACADES
    if (facadeAt != vec2(0.0)) normal = facadeNormal(normal, -vViewPosition, facadeAt, facadeBend);
#endif`);
}

export function weathered(uniforms: GroundUniforms, facades: Scans | undefined, building: boolean, mill: boolean): MeshPhongMaterial {
    const material = new MeshPhongMaterial({ vertexColors: true, specular: 0xb4b3a4, shininess: 32 });
    if (facades) material.defines = { SNW_FACADES: "" };
    material.onBeforeCompile = shader => weatherShader(shader, uniforms, facades, building, mill);
    material.customProgramCacheKey = () => "snw-weather-" + building + "-" + mill + "-" + (facades !== undefined);
    return material;
}
