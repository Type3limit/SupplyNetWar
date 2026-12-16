import { MeshLambertMaterial, type WebGLProgramParametersWithUniforms } from "three";
import { SNOW_GLSL } from "./frost.js";
import type { Scans } from "./scans.js";
import { GROUND_COMMON_END, groundShader, type GroundUniforms } from "./ground.js";

const SOIL_GLSL = `
uniform sampler2D litterMap;
uniform sampler2D worksMap;
uniform sampler2D coverMap;
#ifdef SNW_SCANS
uniform sampler2D mossMap;
uniform sampler2D gravelMap;
uniform sampler2D shaleMap;
#endif
float film = 0.0;
varying vec4 vSoilA;
varying vec4 vSoilB;
varying float vShade;
varying vec3 vWorld;
varying vec3 vWorldNormal;
vec2 snwRotate(vec2 v) {
    return vec2(0.80 * v.x - 0.60 * v.y, 0.60 * v.x + 0.80 * v.y);
}
float soilFbm(vec2 p) {
    return texture2D(grainMap, p * 0.125).r;
}
float soilDetail(vec2 p, float frequency) {
    return texture2D(grainMap, p * (frequency / 128.0)).b;
}
vec3 cultivation(vec3 c, vec2 p, float earth, float grain, inout float h) {
    vec4 cover = texture2D(coverMap, p / side);
    float margin = min(min(p.x, p.y), side - max(p.x, p.y));
    float inside = smoothstep(0.0, 2.0, margin);
    float amount = inside * smoothstep(0.21, 0.94, cover.g) * (1.0 - earth);
    float footprint = groundFootprint();
    if (amount > 0.001) {
        float crop = cover.b;
        vec3 field = mix(vec3(0.123, 0.071, 0.039), vec3(0.066, 0.138, 0.035), smoothstep(0.17, 0.34, crop));
        field = mix(field, vec3(0.231, 0.161, 0.057), smoothstep(0.46, 0.63, crop));
        field = mix(field, vec3(0.35, 0.235, 0.071), smoothstep(0.73, 0.94, crop));
        float axis = cover.a * 3.14159265;
        float u = dot(p, vec2(cos(axis), sin(axis))) + 0.064 * (grain - 0.5);
        float strips = cos(u * 3.08) * (1.0 - smoothstep(0.31, 1.2, footprint));
        float track = (1.0 - smoothstep(0.016, 0.041, abs(abs(fract(u * 0.152) - 0.5) - 0.083)));
        track *= 1.0 - smoothstep(0.12, 0.44, footprint);
        float furrow = cos(16.86 * u + 0.39 * strips) * (1.0 - smoothstep(0.044, 0.21, footprint));
        float ploughed = 1.0 - smoothstep(0.10, 0.39, crop);
        field *= 0.39 + 1.24 * grain + 0.065 * strips + (0.09 + 0.133 * ploughed) * furrow;
        field *= 1.0 - 0.29 * track;
        float scattered = dot(c, vec3(0.82, 1.6, 0.4));
        c = mix(c, field * (0.67 + min(0.85, scattered)), amount * 0.78);
        h += amount * (furrow * (0.075 + 0.125 * ploughed) - 0.15 * track);
    }
    return c * mix(vec3(1.0), vec3(0.47, 0.49, 0.39), cover.r * inside * (1.0 - 0.69 * earth));
}
#ifdef SNW_SIMPLE
vec3 terrainAlbedo(vec3 w, vec3 n, out float h) {
    float steep = 1.0 - smoothstep(0.55, 0.8, n.y);
    vec4 a = vSoilA * (1.0 - steep);
    vec4 b = vSoilB * (1.0 - steep);
    b.y += steep;
    float macro = groundNoise(w.xz * 0.06 + 1.7);
    vec3 c = a.x * vec3(0.110, 0.125, 0.067) + a.y * vec3(0.22, 0.195, 0.093) + a.z * vec3(0.23, 0.157, 0.092) + a.w * vec3(0.18, 0.155, 0.132)
        + b.x * vec3(0.09, 0.089, 0.076) + b.y * vec3(0.145, 0.15, 0.16) + b.z * vec3(0.066, 0.058, 0.051) + b.w * vec3(0.19, 0.19, 0.18);
    float distance = texture2D(roadMap, w.xz / side).r;
    float path = 1.0 - smoothstep(0.28, 0.54, distance);
    h = 0.0;
    if (winter) {
        float cover = a.x + a.y + 0.84 * a.z + b.y * smoothstep(0.67, 0.87, n.y) * 0.82;
        float tire = (1.0 - smoothstep(0.024, 0.072, abs(distance - 0.19))) * groundFade(3.0);
        return mix(c, vec3(0.78, 0.816, 0.899) * (1.0 - path * 0.29 - 0.32 * tire), cover) * (0.77 + 0.41 * macro);
    }
    c = cultivation(c, w.xz, max(path, 1.0 - a.x), macro, h);
    return mix(c, vec3(0.22, 0.15, 0.095), path * (a.x + a.y)) * (0.70 + 0.5 * macro);
}
#else
${SNOW_GLSL}
vec3 plain(vec2 p, vec2 biome, float macro, float meadow, float slope, out float h) {
    vec4 soil = texture2D(grainMap, p * 0.026);
    vec4 dirt = texture2D(grainMap, snwRotate(p) * 0.127);
    vec4 stems = texture2D(grainMap, vec2(p.x * 0.225, p.y * 0.345) + soil.rg * 0.033);
    float path = texture2D(roadMap, p / side).r * 3.0;
    float verge = min(biome.x, biome.y);
    float sediment = 0.70 * soil.r + 0.25 * dirt.r + 0.20 * (soil.g - 0.40);
    float arid = macro * 0.77 + 0.28 * sediment + meadow * 0.18 + (soil.g - 0.5) * 0.24;
    float bare = smoothstep(0.56, 0.73, sediment * 0.52 + 0.49 * macro + 0.15 * (dirt.g - 0.45));
    float bank = 1.0 - smoothstep(0.53, 1.95, biome.x + 1.75 * (soil.g - 0.5) + 0.75 * (dirt.g - 0.5));
    float scree = (1.0 - smoothstep(0.5, 2.9, biome.y + 2.9 * (soil.r - 0.5))) * (0.5 + dirt.g * 0.8);
    float grove = (1.0 - smoothstep(1.0, 5.8, verge)) * (0.6 + 0.4 * soil.g);
    vec3 needles = vec3(0.033, 0.054, 0.028);
    vec3 olive = vec3(0.086, 0.124, 0.053);
    vec3 straw = vec3(0.231, 0.180, 0.082);
    vec3 c = mix(needles, olive, smoothstep(0.28, 0.51, arid));
    c = mix(c, straw, smoothstep(0.49, 0.73, arid) * 0.90);
    c = mix(c, needles, grove * 0.48);
    vec4 litter = texture2D(litterMap, p * 0.128 + soil.rg * 0.036);
    vec4 debris = texture2D(litterMap, snwRotate(p) * 0.075 + dirt.rr * 0.042);
    float blade = litter.r * 0.65 + debris.r * 0.35;
    float chip = litter.b * 0.49 + debris.b * 0.51;
    float thatch = stems.g * 0.42 + soil.b * 0.28 + stems.b * 0.30;
    c *= 0.23 + 0.59 * dirt.r + 0.94 * thatch;
    c *= clamp(0.08 + 2.07 * blade, 0.24, 1.87);
    c += vec3(0.053, 0.037, 0.009) * smoothstep(0.56, 0.80, debris.r) * smoothstep(0.43, 0.72, soil.r);
    float worn = path + (dirt.r - 0.5) * 0.58 + (soil.g - 0.5) * 0.7;
    float width = 0.78 + 0.90 * soil.r + 0.51 * (debris.r - 0.43);
    float track = 1.0 - smoothstep(width * 0.72, width * 1.35, worn);
    float ruts = 1.0 - smoothstep(0.065, 0.20 + groundFootprint(), abs(path + 0.14 * (dirt.r - 0.5) - 0.56));
    ruts *= smoothstep(0.21, 0.63, soil.g + dirt.g * 0.26);
    vec3 loam = mix(vec3(0.079, 0.059, 0.045), vec3(0.30, 0.211, 0.123), smoothstep(0.23, 0.74, dirt.r + 0.20 * (soil.r - 0.4)));
    loam = mix(loam, vec3(0.145, 0.139, 0.125), clamp(bank * 0.56 + scree * 0.65, 0.0, 1.0));
    float gravel = smoothstep(0.57, 0.82, dirt.b + 0.35 * (stems.b - 0.5));
    loam *= 0.54 + 0.43 * stems.b + 0.44 * dirt.g + 0.50 * gravel;
    loam = mix(loam * (0.76 + 0.44 * dirt.r), vec3(0.23, 0.168, 0.102) * (0.44 + 0.63 * stems.r + 0.36 * dirt.g), track * 0.59);
    loam *= 1.0 - ruts * 0.47 * groundFade(2.5);
    loam *= 0.14 + 1.76 * chip;
    loam = mix(loam, vec3(0.34, 0.31, 0.27), smoothstep(0.65, 0.95, debris.a) * max(0.0, 0.54 - ruts * 0.4));
    float works = smoothstep(0.16, 0.92, texture2D(worksMap, p / side).r + 0.28 * (dirt.r - 0.5));
    float dust = clamp(works + max(bare * 0.88, track) + bank + scree + slope, 0.0, 1.0);
    c = mix(c, loam, dust);
    c *= mix(1.0, 0.55, 1.0 - smoothstep(0.3, 1.2, biome.x));
    h = 0.5 * dirt.r + mix(0.45 * thatch + 0.12, 0.12 * gravel + 0.15 * stems.b - ruts * 0.14, dust);
    h += mix(litter.g * 0.57 + debris.g * 0.37, litter.a * 0.42 + debris.a * 0.84, dust) * groundFade(5.0);

    float footprint = groundFootprint();
    float close = (1.0 - smoothstep(0.022, 0.087, footprint)) * (1.0 - smoothstep(110.0, 216.0, range));
    float channel = smoothstep(0.47, 0.77, soil.g + 0.43 * (soil.r - 0.5) - 0.24 * (stems.r - 0.5));
    float damp = max(max(0.72 * ruts, 0.36 * track) * channel, bank * smoothstep(0.30, 0.66, sediment));
    float puddle = smoothstep(0.47, 0.68, damp + 0.21 * (dirt.g - 0.5));
    film = clamp(damp * 0.24 + puddle * 0.86, 0.0, 1.0);
#ifdef SNW_SCANS
    if (close > 0.0) {
        vec2 uv = snwRotate(p) * 0.286 + 0.095 * (soil.rg - 0.5);
        vec4 brush = texture2D(mossMap, uv);
        vec4 stones = texture2D(gravelMap, p * 0.321 + 0.086 * (soil.gr - 0.5));
        float rock = clamp(works * 0.78 + scree * 0.88 + bank * 0.83 + track * 0.21, 0.0, 1.0);
        float peel = smoothstep(0.31, 0.67, 0.61 * dirt.g + 0.39 * soil.r + (stones.a - 0.5) * 0.51);
        vec3 cover = brush.rgb * mix(vec3(0.215, 0.291, 0.258), vec3(0.79, 0.57, 0.44), smoothstep(0.38, 0.69, arid));
        cover = mix(cover, vec3(dot(cover, vec3(0.29, 0.61, 0.1))), 0.18);
        cover *= 0.49 + 0.77 * soil.r + 0.25 * blade;
        vec3 grit = stones.rgb * mix(vec3(1.83, 1.46, 1.11), vec3(1.22, 1.23, 1.18), rock);
        vec3 pathColor = mix(loam * (0.33 + 0.74 * brush.r + 1.53 * stones.g), grit, clamp(rock + peel * 0.31, 0.0, 1.0));
        pathColor *= 1.0 - track * ruts * 0.56 - bank * 0.19;
        float soilWeight = mix(dust, smoothstep(0.21, 0.79, dust + (stones.a - brush.a) * 0.36), 0.59);
        c = mix(c, mix(cover, pathColor, soilWeight), 0.81 * close);
        float field = mix(brush.a * 0.93, stones.a * (0.33 + 0.78 * rock) - ruts * 0.15, soilWeight);
        h = mix(h, field, close * 0.79);
    }
#endif
    c = cultivation(c, p, min(1.0, works + track + bank + slope), soil.r * 0.6 + dirt.r * 0.4, h);
    c *= 1.0 - damp * 0.36;
    h = mix(h, 0.36 + 0.027 * soil.g, puddle * 0.88);
    return c;
}
vec3 gravelAlbedo(vec2 p, out float h) {
    float round = smoothstep(0.38, 0.62, groundNoise(p * 4.6)) * groundFade(4.6);
    float tint = groundHash(floor(p * 4.6));
    vec3 stone = mix(vec3(0.22, 0.21, 0.18), vec3(0.32, 0.29, 0.25), tint);
    vec3 c = mix(vec3(0.10, 0.09, 0.075), stone, 0.35 + 0.65 * round);
    h = round;
    return c;
}
vec3 bedAlbedo(vec2 p, out float h) {
    float m = soilFbm(p * 0.7 + 4.0);
    float ripple = (sin(dot(p, vec2(2.1, 1.3)) * 2.6 + 5.0 * groundNoise(p * 0.6)) * 0.5 + 0.5) * groundFade(2.6);
    vec3 c = mix(vec3(0.075, 0.062, 0.042), vec3(0.17, 0.15, 0.10), m);
    c *= 0.88 + 0.24 * ripple;
    h = 0.5 * m + 0.5 * ripple;
    return c;
}
vec3 rockAlbedo(vec3 w, vec3 n, out float h) {
    vec3 blend = pow(abs(n), vec3(3.0));
    blend /= blend.x + blend.y + blend.z;
    vec3 p = w * vec3(0.041, 0.064, 0.041);
    vec4 stone = texture2D(grainMap, p.zy) * blend.x + texture2D(grainMap, p.xz + 0.37) * blend.y + texture2D(grainMap, p.xy - 0.17) * blend.z;
    vec4 fine = texture2D(grainMap, p.zy * 5.15) * blend.x + texture2D(grainMap, p.xz * 5.15 + 0.37) * blend.y + texture2D(grainMap, p.xy * 5.15 - 0.17) * blend.z;
    float band = w.y * 1.8 + 0.34 * w.x - 0.15 * w.z + 1.45 * stone.r + 0.32 * stone.g;
    float seams = 1.0 - smoothstep(0.02, 0.17, abs(fract(band) - 0.5));
    seams *= (1.0 - blend.y) * groundFade(2.5);
    float cracks = (1.0 - smoothstep(0.005, 0.052, abs(stone.g - 0.45))) * groundFade(5.0);
    float exposed = 0.52 * stone.r + 0.22 * stone.g + 0.26 * fine.g;
    vec3 c = mix(vec3(0.049, 0.058, 0.070), vec3(0.260, 0.24, 0.20), smoothstep(0.28, 0.72, exposed));
    c *= (1.0 - 0.36 * seams) * (1.0 - 0.32 * cracks);
    c *= 0.42 + 0.60 * fine.r + 0.57 * stone.b;
    float lichen = smoothstep(0.46, 0.91, n.y) * smoothstep(0.41, 0.68, stone.r + 0.32 * (fine.g - 0.5));
    c = mix(c, vec3(0.072, 0.088, 0.043) * (0.48 + 0.92 * fine.r), lichen * 0.9);
    vec4 chips = texture2D(litterMap, (w.xz + w.y * vec2(0.6, -0.8)) * 0.084);
    c *= 0.42 + 1.23 * chips.b;
    h = 0.13 * chips.a + 0.47 * stone.g + 0.31 * fine.r + 0.22 * fine.g - 0.19 * seams - 0.17 * cracks;

#ifdef SNW_SCANS
    float detail = (1.0 - smoothstep(0.035, 0.14, groundFootprint())) * (1.0 - smoothstep(110.0, 298.0, range));
    if (detail > 0.0) {
        vec3 uv = w * vec3(0.138, 0.211, 0.138) + vec3(stone.r, stone.g, stone.r) * 0.054;
        vec4 scan = texture2D(shaleMap, vec2(uv.z, -uv.y)) * blend.x
                  + texture2D(shaleMap, uv.xz) * blend.y
                  + texture2D(shaleMap, vec2(-uv.x, -uv.y)) * blend.z;
        float ledge = w.y * 1.9 + 0.31 * stone.r + 0.39 * scan.a - 0.12 * w.x - 0.04 * w.z;
        float cleft = 1.0 - smoothstep(0.01, 0.135, abs(fract(ledge) - 0.5));
        vec3 stratum = scan.rgb * vec3(0.9, 0.95, 1.04) * (0.48 + 0.86 * exposed + 0.4 * fine.g);
        stratum *= 1.0 - 0.47 * cleft * (1.0 - blend.y) - 0.22 * cracks;
        stratum = mix(stratum, vec3(0.058, 0.078, 0.026) * (0.28 + 1.64 * chips.b), lichen * 0.78);
        c = mix(c, stratum, detail * 0.85);
        h = mix(h, scan.a * 1.36 + 0.22 * fine.r - cleft * 0.24, detail * 0.79);
    }
#endif
    return c;
}
vec3 oreAlbedo(vec2 p, out float h) {
    float m = soilFbm(p * 0.9 + 2.0);
    vec3 c = mix(vec3(0.045, 0.036, 0.026), vec3(0.11, 0.085, 0.055), m);
    float vein = smoothstep(0.82, 0.95, groundNoise(p * 6.5)) * groundFade(6.5);
    c = mix(c, vec3(0.12, 0.32, 0.36), vein * 0.6);
    c *= 0.85 + 0.3 * soilDetail(p, 3.0);
    h = m + 0.3 * vein;
#ifdef SNW_SCANS
    vec4 gravel = texture2D(gravelMap, snwRotate(p) * 0.43);
    c = mix(c, gravel.rgb * vec3(0.674, 0.79, 0.77), 0.71);
    h = mix(h, 1.25 * gravel.a, 0.81);
#endif
    return c;
}
vec3 slabAlbedo(vec2 p, out float h) {
    vec2 tile = fract(p);
    vec2 edge = min(tile, 1.0 - tile);
    float seam = (1.0 - smoothstep(0.012, 0.045, min(edge.x, edge.y))) * groundFade(12.0);
    float tone = groundHash(floor(p) + 0.37);
    float stain = soilFbm(p * 0.7 + 21.0);
    vec3 c = vec3(0.21, 0.20, 0.18) * (0.82 + 0.25 * tone) * (0.8 + 0.35 * stain);
    c *= 0.85 + 0.2 * soilDetail(p, 5.0);
    c *= 1.0 - 0.55 * seam;
    h = 0.3 * stain - 0.6 * seam;
    return c;
}
vec3 terrainAlbedo(vec3 w, vec3 n, out float h) {
    vec2 p = w.xz;
    vec4 a = vSoilA * vSoilA;
    vec4 b = vSoilB * vSoilB;
    float steep = 1.0 - smoothstep(0.55, 0.8, n.y);
    float total = max(dot(a, vec4(1.0)) + dot(b, vec4(1.0)), 1e-4);
    a = a / total * (1.0 - steep);
    b = b / total * (1.0 - steep);
    b.y += steep;
    vec2 alteration = texture2D(grainMap, p * 0.0036).rg;
    float macro = mix(alteration.r, texture2D(grainMap, snwRotate(p) * 0.0087 + alteration * 0.035).r, 0.4);
    vec3 c = vec3(0.0);
    float part = 0.0;
    h = 0.0;
    if (a.x + a.y + a.z > 0.004) {
        vec2 biome = texture2D(biomeMap, p / side).rg * 16.0;
        vec2 outside = max(abs(p - side * 0.5) - side * 0.5, 0.0);
        float cover = a.x + a.y + a.z;
        biome += length(outside);
        if (winter) c += cover * snowField(p, biome, macro, a.z, part);
        else c += cover * plain(p, biome, macro, a.y / cover, a.z, part);
        h += cover * part;
    }
    if (a.w > 0.004) {
        c += a.w * gravelAlbedo(p, part);
        h += a.w * part;
    }
    if (b.x > 0.004) {
        c += b.x * bedAlbedo(p, part);
        h += b.x * part;
    }
    if (b.y > 0.004) {
        vec3 stone = rockAlbedo(w, n, part);
        if (winter) stone = driftOnStone(w, n, stone, part);
        c += b.y * stone;
        h += b.y * part * 2.5;
    }
    if (b.z > 0.004) {
        c += b.z * oreAlbedo(p, part);
        h += b.z * part;
    }
    if (b.w > 0.004) {
        c += b.w * slabAlbedo(p, part);
        h += b.w * part;
    }
    return c * (winter ? 0.84 + 0.29 * macro : 0.76 + 0.44 * macro);
}
vec3 terrainBump(vec3 w, vec3 n, float h) {
    vec3 dpx = dFdx(w);
    vec3 dpy = dFdy(w);
    float dhx = dFdx(h) * 0.044;
    float dhy = dFdy(h) * 0.044;
    vec3 r1 = cross(dpy, n);
    vec3 r2 = cross(n, dpx);
    float det = dot(dpx, r1);
    vec3 gradient = sign(det) * (dhx * r1 + dhy * r2);
    vec3 shift = gradient / max(abs(det), 1e-10);
    return normalize(n - shift * inversesqrt(1.0 + 5.0 * dot(shift, shift)));
}
#endif`;

function soilShader(shader: WebGLProgramParametersWithUniforms): void {
    shader.vertexShader = shader.vertexShader
        .replace(
            "#include <common>",
            `#include <common>
attribute vec4 soilA;
attribute vec4 soilB;
attribute float shade;
varying vec4 vSoilA;
varying vec4 vSoilB;
varying float vShade;
varying vec3 vWorld;
varying vec3 vWorldNormal;`,
        )
        .replace(
            "#include <project_vertex>",
            `#include <project_vertex>
vSoilA = soilA;
vSoilB = soilB;
vShade = shade;
vec4 soilPosition = vec4(transformed, 1.0);
vec3 soilNormal = objectNormal;
#ifdef USE_INSTANCING
soilPosition = instanceMatrix * soilPosition;
mat3 basis = mat3(instanceMatrix);
soilNormal = basis * (soilNormal / max(vec3(0.000001), vec3(dot(basis[0], basis[0]), dot(basis[1], basis[1]), dot(basis[2], basis[2]))));
#endif
vWorld = (modelMatrix * soilPosition).xyz;
vWorldNormal = normalize(mat3(modelMatrix) * soilNormal);`,
        );
    shader.fragmentShader = shader.fragmentShader
        .replace(GROUND_COMMON_END, SOIL_GLSL)
        .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
vec3 terrainNormal = normalize(vWorldNormal);
float terrainHeight = 0.0;
diffuseColor.rgb = terrainAlbedo(vWorld, terrainNormal, terrainHeight);`,
        )
        .replace(
            "#include <normal_fragment_maps>",
            `#include <normal_fragment_maps>
#ifdef SNW_SIMPLE
normal = normalize((viewMatrix * vec4(terrainNormal, 0.0)).xyz);
#else
normal = normalize((viewMatrix * vec4(terrainBump(vWorld, terrainNormal, terrainHeight), 0.0)).xyz);
#endif`,
        )
        .replace(
            "#include <lights_fragment_end>",
            `#include <lights_fragment_end>
reflectedLight.indirectDiffuse *= vShade * (winter ? vec3(0.61, 0.69, 0.77) : vec3(1.0));
reflectedLight.directDiffuse *= mix(1.0, vShade, 0.4);
#ifndef SNW_SIMPLE
if (film > 0.01) {
    vec3 eye = normalize(vViewPosition);
    float sheen = pow(1.0 - clamp(dot(normal, eye), 0.0, 1.0), 3.0);
    vec3 incoming = normalize(mat3(viewMatrix) * sunWorld);
    float glint = pow(max(0.0, dot(reflect(-incoming, normal), eye)), 108.0);
    reflectedLight.indirectDiffuse += film * vShade * (vec3(0.012, 0.024, 0.038) + vec3(0.139, 0.168, 0.21) * sheen);
    reflectedLight.directDiffuse += vec3(1.14, 0.90, 0.57) * glint * film * smoothstep(0.0, 0.053, reflectedLight.directDiffuse.g);
}
#endif`,
        );
}

export function terrainMaterial(uniforms: GroundUniforms, simple: boolean, scans: Scans | undefined): MeshLambertMaterial {
    const material = new MeshLambertMaterial();
    if (simple) {
        material.defines = { SNW_SIMPLE: "" };
    }
    if (scans) material.defines = { SNW_SCANS: "" };
    material.onBeforeCompile = (shader) => {
        if (scans) {
            shader.uniforms.mossMap = { value: scans.mossMap };
            shader.uniforms.gravelMap = { value: scans.gravelMap };
            shader.uniforms.shaleMap = { value: scans.shaleMap };
        }
        groundShader(shader, uniforms, { decals: true, detail: false });
        soilShader(shader);
    };
    material.customProgramCacheKey = () => (simple ? "snw-soil-simple" : scans ? "snw-soil-scans" : "snw-soil");
    return material;
}
