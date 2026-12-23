import { MeshLambertMaterial, type WebGLProgramParametersWithUniforms } from "three";
import { SNOW_GLSL } from "./frost.js";
import { LAYER_GLSL, type Atlas, type Scans } from "./scans.js";
import { GROUND_COMMON_END, groundShader, type GroundUniforms } from "./ground.js";

const SOIL_GLSL = `
uniform sampler2D worksMap;
uniform sampler2D coverMap;
varying vec4 vSoilA;
varying vec4 vSoilB;
varying float vShade;
varying vec3 vWorld;
varying vec3 vWorldNormal;
// Why: 田的作物由遮罩里的编码定：翻过的土、青苗、麦茬、熟麦。
vec3 cropTone(float crop) {
    vec3 tone = mix(vec3(0.086, 0.066, 0.049), vec3(0.082, 0.107, 0.041), smoothstep(0.17, 0.34, crop));
    tone = mix(tone, vec3(0.215, 0.158, 0.078), smoothstep(0.46, 0.63, crop));
    return mix(tone, vec3(0.31, 0.213, 0.083), smoothstep(0.73, 0.94, crop));
}
#ifdef SNW_SIMPLE
vec3 terrainAlbedo(vec3 w, vec3 n) {
    float steep = 1.0 - smoothstep(0.55, 0.8, n.y);
    vec4 a = vSoilA * (1.0 - steep);
    vec4 b = vSoilB * (1.0 - steep);
    b.y += steep;
    float macro = groundNoise(w.xz * 0.06 + 1.7);
    vec3 c = a.x * vec3(0.110, 0.125, 0.067) + a.y * vec3(0.22, 0.195, 0.093) + a.z * vec3(0.23, 0.157, 0.092) + a.w * vec3(0.18, 0.155, 0.132)
        + b.x * vec3(0.09, 0.089, 0.076) + b.y * vec3(0.145, 0.15, 0.16) + b.z * vec3(0.066, 0.058, 0.051) + b.w * vec3(0.19, 0.19, 0.18);
    float distance = texture2D(roadMap, w.xz / side).r;
    float path = 1.0 - smoothstep(0.28, 0.54, distance);
    if (winter) {
        float cover = a.x + a.y + 0.84 * a.z + b.y * smoothstep(0.67, 0.87, n.y) * 0.82;
        float tire = (1.0 - smoothstep(0.024, 0.072, abs(distance - 0.19))) * groundFade(3.0);
        return mix(c, vec3(0.61, 0.65, 0.73) * (1.0 - path * 0.29 - 0.32 * tire), cover) * (0.77 + 0.41 * macro);
    }
    vec4 cover = texture2D(coverMap, w.xz / side);
    float inside = smoothstep(0.0, 2.0, min(min(w.x, w.z), side - max(w.x, w.z)));
    c = mix(c, cropTone(cover.b), inside * smoothstep(0.21, 0.94, cover.g) * (1.0 - path) * a.x);
    return mix(c, vec3(0.22, 0.15, 0.095), path * (a.x + a.y)) * (0.70 + 0.5 * macro);
}
#else
${LAYER_GLSL}
uniform sampler2DArray scanColor;
uniform sampler2DArray scanRelief;
struct Soil {
    vec3 color;
    vec3 tilt;
    float height;
    float wet;
};
vec2 spanX;
vec2 spanY;
vec2 snwRotate(vec2 v) {
    return vec2(0.80 * v.x - 0.60 * v.y, 0.60 * v.x + 0.80 * v.y);
}
// Why: 同一层取两处错开的样，按噪声来回切换，大片地面看不出贴图在重复；导数在分支外算好，按需取样的分支边上不会花。
Soil scan(float layer, vec2 p, float scale, float vary) {
    float k = vary * 7.0;
    float f = fract(k);
    vec2 a = p * scale + sin(vec2(3.0, 7.0) * (k - f));
    vec2 b = p * scale + sin(vec2(3.0, 7.0) * (k - f + 1.0));
    vec2 dx = spanX * scale;
    vec2 dy = spanY * scale;
    vec4 first = textureGrad(scanColor, vec3(a, layer), dx, dy);
    vec4 second = textureGrad(scanColor, vec3(b, layer), dx, dy);
    float w = smoothstep(0.2, 0.8, f + 0.3 * (second.a - first.a));
    vec4 c = mix(first, second, w);
    vec2 n = 2.0 * mix(textureGrad(scanRelief, vec3(a, layer), dx, dy).rg, textureGrad(scanRelief, vec3(b, layer), dx, dy).rg, w) - 1.0;
    return Soil(c.rgb, vec3(n.x, 0.0, -n.y), c.a, 0.0);
}
// Why: 两层交界处高的一层先露出来，碎石、落叶和草一簇簇互相咬合，不是两种颜色平滑渐变。
void lay(inout Soil base, Soil top, float amount) {
    float w = smoothstep(0.28, 0.72, amount + 2.3 * amount * (1.0 - amount) * (top.height - base.height));
    base.color = mix(base.color, top.color, w);
    base.tilt = mix(base.tilt, top.tilt, w);
    base.height = mix(base.height, top.height, w);
    base.wet = mix(base.wet, top.wet, w);
}
${SNOW_GLSL}
Soil plain(vec2 p, vec2 biome, float macro, float terrace, float ramp, inout float relief) {
    vec4 broad = texture2D(grainMap, p * 0.0125);
    vec4 fine = texture2D(grainMap, snwRotate(p) * 0.061);
    vec4 cover = texture2D(coverMap, p / side);
    float inside = smoothstep(0.0, 2.0, min(min(p.x, p.y), side - max(p.x, p.y)));
    float path = texture2D(roadMap, p / side).r * 3.0 + (1.0 - inside) * 3.0;
    float works = smoothstep(0.16, 0.92, texture2D(worksMap, p / side).r + 0.3 * (fine.r - 0.5));
    float dry = smoothstep(0.40, 0.68, 0.66 * macro + 0.42 * broad.r + 0.14 * terrace + 0.12 * (fine.r - 0.5));
    Soil s = scan(MEADOW, p, 0.052, broad.g);
    s.tilt *= 1.6;
    if (dry > 0.01) {
        Soil heath = scan(HEATH, p, 0.147, broad.r);
        heath.tilt *= 1.3;
        lay(s, heath, dry * 0.94);
    }
    s.color *= mix(vec3(0.82, 0.93, 0.80), vec3(1.30, 1.06, 0.74), smoothstep(0.32, 0.70, broad.g * 0.55 + macro * 0.5));
    Soil turf = scan(TURF, p, 0.49, fine.r);
    s.color *= mix(vec3(1.0), turf.color / vec3(0.150, 0.138, 0.072), 0.62);
    s.tilt += 0.75 * turf.tilt;
    s.height = mix(s.height, turf.height, 0.45);

    float field = inside * smoothstep(0.21, 0.94, cover.g);
    if (field > 0.01) {
        float ploughed = 1.0 - smoothstep(0.18, 0.34, cover.b);
        float angle = texelFetch(coverMap, ivec2(p * 2.0), 0).a * 3.14159265;
        float u = dot(p, vec2(cos(angle), sin(angle))) + 0.05 * (fine.r - 0.5);
        float footprint = groundFootprint();
        float swath = cos(3.08 * u) * (1.0 - smoothstep(0.31, 1.2, footprint));
        float furrow = cos(16.86 * u + 0.39 * swath) * (1.0 - smoothstep(0.05, 0.22, footprint));
        float tram = (1.0 - smoothstep(0.016, 0.05, abs(abs(fract(u * 0.152) - 0.5) - 0.083))) * (1.0 - smoothstep(0.12, 0.44, footprint));
        Soil crop = scan(MUD, p, 0.29, fine.g);
        vec3 clod = mix(vec3(dot(crop.color, vec3(0.3333))), crop.color, 0.4) / 0.066;
        crop.color = mix(turf.color / 0.130, clod, max(ploughed, 0.35)) * cropTone(cover.b);
        crop.color *= (0.86 + 0.42 * broad.g) * (1.0 + 0.07 * swath + (0.11 + 0.13 * ploughed) * furrow) * (1.0 - 0.3 * tram);
        crop.tilt = mix(turf.tilt, crop.tilt, ploughed);
        relief += field * (furrow * (0.008 + 0.014 * ploughed) - 0.02 * tram);
        lay(s, crop, field);
    }
    float grove = inside * cover.r;
    float edge = 1.0 - smoothstep(0.6, 4.2, biome.y + 2.4 * (broad.g - 0.5));
    float fallen = max(grove, 0.62 * edge);
    if (fallen > 0.01) lay(s, scan(LITTER, p, 0.33, fine.g), fallen * (1.0 - 0.6 * field));
    float bank = 1.0 - smoothstep(0.35, 1.9, biome.x + 1.5 * (fine.r - 0.5));
    float scree = 1.0 - smoothstep(0.3, 2.2, biome.y + 1.8 * (fine.r - 0.5));
    float stony = max(0.88 * bank, max(0.8 * scree, 0.5 * ramp));
    if (stony > 0.01) lay(s, scan(GRAVEL, p, 0.41, fine.r), stony);
    // Why: 车辙宽窄不一，有的段被草啃掉一半，露出来的是压实的棕土；从头到尾一样宽一样亮就像贴上去的带子。
    vec4 patchy = texture2D(grainMap, snwRotate(p) * 0.027);
    float wear = smoothstep(0.24, 0.66, patchy.r);
    float track = 1.0 - smoothstep(0.50 + 0.30 * wear, 1.25 + 0.45 * wear, path + 1.05 * (fine.r - 0.5));
    float crest = 1.0 - smoothstep(0.1, 0.36, path + 0.3 * (fine.g - 0.5));
    float rut = (0.42 + 0.58 * wear) * (1.0 - smoothstep(0.02, 0.18 + 0.24 * wear + groundFootprint(), abs(path + 0.42 * (fine.g - 0.5) + 0.24 * (patchy.g - 0.5) - 0.56)));
    if (track > 0.01) {
        Soil dirt = scan(GRAVEL, p, 0.43, fine.g);
        dirt.color *= vec3(1.18, 0.94, 0.69);
        lay(s, dirt, track * (0.66 - 0.42 * crest) * (0.55 + 0.45 * wear));
        Soil mire = scan(MUD, p, 0.31, fine.b);
        mire.color *= vec3(1.36, 1.14, 0.92);
        lay(s, mire, rut * track);
        s.wet = max(s.wet, 0.8 * rut * track * smoothstep(0.50, 0.66, patchy.b));
    }
    if (works > 0.01) {
        Soil dirt = scan(MUD, p, 0.37, fine.g);
        float churned = smoothstep(0.45, 0.9, works);
        dirt.color *= mix(vec3(2.05, 1.86, 1.62), vec3(1.05, 0.96, 0.9), churned);
        dirt.wet = churned * smoothstep(0.62, 0.38, dirt.height + 0.5 * (broad.g - 0.4)) * 0.85;
        lay(s, dirt, works);
    }
    relief -= 0.035 * rut * track * groundFade(2.0) * inside;
    float damp = bank * smoothstep(0.02, -0.30, vWorld.y);
    s.color *= 1.0 - 0.5 * damp;
    s.wet = max(s.wet, 0.7 * damp);
    return s;
}
// Why: 岩面按三个方向投影取样再合起来，陡壁上的纹理不拉长。
Soil crag(vec3 w, vec3 n, float macro) {
    vec3 blend = pow(abs(n), vec3(4.0));
    blend /= blend.x + blend.y + blend.z;
    vec3 q = w * vec3(0.17, -0.17, 0.17);
    vec3 dx = dFdx(q);
    vec3 dy = dFdy(q);
    vec4 c = textureGrad(scanColor, vec3(q.zy, CLIFF), dx.zy, dy.zy) * blend.x + textureGrad(scanColor, vec3(q.xz, CLIFF), dx.xz, dy.xz) * blend.y
        + textureGrad(scanColor, vec3(q.xy, CLIFF), dx.xy, dy.xy) * blend.z;
    vec2 nx = 2.0 * textureGrad(scanRelief, vec3(q.zy, CLIFF), dx.zy, dy.zy).rg - 1.0;
    vec2 ny = 2.0 * textureGrad(scanRelief, vec3(q.xz, CLIFF), dx.xz, dy.xz).rg - 1.0;
    vec2 nz = 2.0 * textureGrad(scanRelief, vec3(q.xy, CLIFF), dx.xy, dy.xy).rg - 1.0;
    vec4 stone = texture2D(grainMap, (w.xz + w.y * vec2(0.6, -0.8)) * 0.031);
    c.rgb *= mix(vec3(0.62, 0.63, 0.66), vec3(1.18, 1.10, 0.98), smoothstep(0.3, 0.7, 0.5 * stone.g + 0.5 * macro)) * mix(0.55, 1.22, smoothstep(0.2, 0.75, c.a));
    vec3 tilt = 2.4 * (vec3(0.0, nx.y, nx.x) * blend.x + vec3(ny.x, 0.0, -ny.y) * blend.y + vec3(nz.x, nz.y, 0.0) * blend.z);
    // Why: 层理和山体的岩层同一个倾向，陡面上一道道横着的缝，再被竖着的节理断开；只有扫描纹理时，山坡看着像抹平的泥。
    float layer = (w.y + 0.12 * w.x - 0.07 * w.z) * 2.3 + 2.6 * stone.r + 0.7 * stone.b;
    float shelf = fract(layer);
    float split = texture2D(grainMap, vec2(dot(w.xz, vec2(0.83, 0.56)), w.y * 0.16) * 0.21 + 0.13 * floor(layer)).g;
    float fine = groundFade(2.4) * (1.0 - blend.y);
    float seam = max((1.0 - smoothstep(0.0, 0.16, shelf)) * smoothstep(0.36, 0.6, stone.g + 0.3 * split), 1.0 - smoothstep(0.012, 0.05, abs(split - 0.5)));
    c.rgb *= 1.0 - 0.52 * fine * seam;
    tilt.y += fine * (0.5 * smoothstep(0.6, 1.0, shelf) - 0.55 * (1.0 - smoothstep(0.0, 0.3, shelf)));
    return Soil(c.rgb, tilt, c.a * (1.0 - 0.5 * fine * seam), 0.0);
}
float overgrown(inout Soil stone, vec3 w, vec3 n, float vary) {
    if (winter) return capped(stone, w, n);
    float moss = smoothstep(0.62, 0.88, n.y + 0.5 * (stone.height - 0.5) + 0.3 * (vary - 0.5));
    if (moss > 0.01) lay(stone, scan(LITTER, w.xz, 0.33, vary), moss * 0.85);
    return moss;
}
#ifdef SNW_CRAG
uniform sampler2D cragColor;
uniform sampler2D cragRelief;
varying vec2 vCragUv;
varying vec2 vCragRise;
varying mat3 vCragTurn;
// Why: 崖面的颜色和法线都从扫描岩壁正面烘下来，法线存在岩块自己的坐标里，转到世界里就能用；往后弯的侧面和顶边正面投影会拉丝，换成三向投影；脚下埋进碎石，不留一条硬边。
Soil outcrop(vec3 w, inout vec3 n) {
    spanX = dFdx(w.xz);
    spanY = dFdy(w.xz);
    vec4 face = texture2D(cragColor, vCragUv);
    vec2 bend = 2.0 * texture2D(cragRelief, vCragUv).rg - 1.0;
    vec4 stain = texture2D(grainMap, (w.xz + w.y * vec2(0.6, -0.8)) * 0.031);
    Soil flank = crag(w, n, stain.b);
    vec3 bulk = n;
    float turned = 1.0 - smoothstep(0.24, 0.5, vCragRise.y + 0.2 * (stain.r - 0.5));
    n = normalize(mix(vCragTurn * vec3(bend, sqrt(max(0.02, 1.0 - dot(bend, bend)))), n + flank.tilt, turned));
    Soil stone = Soil(face.rgb * mix(vec3(0.70, 0.71, 0.74), vec3(1.16, 1.09, 0.98), smoothstep(0.3, 0.7, stain.g)) * mix(0.42, 1.0, face.a), vec3(0.0), face.a, 0.0);
    stone.color = mix(stone.color, flank.color, turned);
    float foot = 1.0 - smoothstep(0.02, 0.2, vCragRise.x + 0.16 * (stain.r - 0.5));
    if (foot > 0.01) {
        Soil rubble = scan(GRAVEL, w.xz, 0.41, stain.g);
        rubble.color *= 0.82;
        lay(stone, rubble, foot * 0.7);
    }
    // Why: 雪和苔藓填平了岩石的细缝；盖着的地方还用岩石的法线，雪面会像揉皱的纸。
    float cover = overgrown(stone, w, n, stain.r);
    n = normalize(mix(n, bulk + stone.tilt, 0.8 * cover));
    return stone;
}
#endif
Soil slab(vec2 p, float vary, inout float relief) {
    vec2 tile = fract(p * 0.5);
    vec2 edge = min(tile, 1.0 - tile);
    float seam = (1.0 - smoothstep(0.008, 0.028, min(edge.x, edge.y))) * groundFade(6.0);
    Soil s = scan(CLIFF, p, 0.23, vary);
    s.color *= vec3(0.92, 0.88, 0.80) * (0.8 + 0.4 * groundHash(floor(p * 0.5) + 0.37)) * (1.0 - 0.6 * seam);
    s.tilt *= 0.7;
    relief -= 0.03 * seam;
    return s;
}
Soil terrain(vec3 w, vec3 n, out float relief) {
    vec2 p = w.xz;
    spanX = dFdx(p);
    spanY = dFdy(p);
    vec4 a = vSoilA * vSoilA;
    vec4 b = vSoilB * vSoilB;
    float steep = 1.0 - smoothstep(0.55, 0.8, n.y);
    float total = max(dot(a, vec4(1.0)) + dot(b, vec4(1.0)), 1e-4);
    a = a / total * (1.0 - steep);
    b = b / total * (1.0 - steep);
    b.y += steep;
    vec2 alteration = texture2D(grainMap, p * 0.0036).rg;
    float macro = mix(alteration.r, texture2D(grainMap, snwRotate(p) * 0.0087 + alteration * 0.035).r, 0.4);
    Soil s = Soil(vec3(0.1), vec3(0.0), 0.5, 0.0);
    relief = 0.0;
    float open = a.x + a.y + a.z;
    if (open > 0.004) {
        vec2 biome = texture2D(biomeMap, biomeUv(p)).rg * 16.0;
        if (winter) s = snowfield(p, biome, macro, a.z, relief);
        else s = plain(p, biome, macro, a.y / open, a.z, relief);
    }
    // Why: 其余地表在各自占主要的地方盖上去；第一个有份量的地表垫底，后面的按占比压过前面的。
    float laid = open;
    if (a.w + b.x > 0.004) {
        Soil bed = scan(GRAVEL, p, 0.37, alteration.g);
        bed.color *= mix(vec3(0.8), vec3(0.44, 0.42, 0.36), smoothstep(-0.32, -0.7, w.y));
        bed.wet = 0.5 * smoothstep(-0.2, -0.36, w.y);
        lay(s, bed, (a.w + b.x) / (laid + a.w + b.x));
        laid += a.w + b.x;
    }
    if (b.z > 0.004) {
        Soil ore = scan(MUD, p, 0.31, alteration.g);
        lay(ore, scan(GRAVEL, p, 0.36, alteration.r), 0.45);
        ore.color *= vec3(0.62, 0.70, 0.72);
        if (winter) lay(ore, scan(SNOW, p, 0.21, alteration.r), 0.42);
        lay(s, ore, b.z / (laid + b.z));
        laid += b.z;
    }
    if (b.w > 0.004) {
        float groove = 0.0;
        Soil paved = slab(p, alteration.g, groove);
        if (winter) lay(paved, scan(SNOW, p, 0.21, alteration.r), 0.4);
        lay(s, paved, b.w / (laid + b.w));
        relief += groove * b.w;
        laid += b.w;
    }
    if (b.y > 0.004) {
        Soil stone = crag(w, n, macro);
        overgrown(stone, w, n, alteration.g);
        relief *= 1.0 - b.y;
        lay(s, stone, b.y / (laid + b.y));
    }
    s.color *= winter ? 0.90 + 0.2 * macro : 0.80 + 0.4 * macro;
    return s;
}
// Why: 扫描法线直接偏转地面法线；车辙、田垄和岩层这些按公式画的起伏没有法线贴图，由屏幕导数求坡度。
vec3 terrainBump(vec3 w, vec3 n, vec3 tilt, float h) {
    vec3 dpx = dFdx(w);
    vec3 dpy = dFdy(w);
    vec3 r1 = cross(dpy, n);
    vec3 r2 = cross(n, dpx);
    float det = dot(dpx, r1);
    vec3 shift = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2) / max(abs(det), 1e-10);
    return normalize(n - shift * inversesqrt(1.0 + 5.0 * dot(shift, shift)) + tilt);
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
varying vec3 vWorldNormal;
#ifdef SNW_CRAG
varying vec2 vCragUv;
varying vec2 vCragRise;
varying mat3 vCragTurn;
#endif`,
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
#ifdef SNW_CRAG
vCragUv = uv;
vCragRise = vec2(position.y, normal.z);
vCragTurn = mat3(basis[0] / dot(basis[0], basis[0]), basis[1] / dot(basis[1], basis[1]), basis[2] / dot(basis[2], basis[2]));
#endif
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
#ifdef SNW_SIMPLE
diffuseColor.rgb = terrainAlbedo(vWorld, terrainNormal);
#elif defined(SNW_CRAG)
Soil ground = outcrop(vWorld, terrainNormal);
diffuseColor.rgb = ground.color;
#else
float groove = 0.0;
Soil ground = terrain(vWorld, terrainNormal, groove);
terrainNormal = terrainBump(vWorld, terrainNormal, ground.tilt, groove);
diffuseColor.rgb = ground.color * (1.0 - 0.45 * ground.wet);
#endif`,
        )
        .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(terrainNormal, 0.0)).xyz);")
        .replace(
            "#include <lights_fragment_end>",
            `#include <lights_fragment_end>
#ifndef SNW_SIMPLE
{
    vec3 eye = normalize(cameraPosition - vWorld);
    vec3 beam = reflectedLight.directDiffuse / max(diffuseColor.rgb, vec3(0.01));
    float gloss = max(ground.wet, winter ? 0.16 : 0.0);
    float facing = max(dot(terrainNormal, normalize(eye + sunWorld)), 0.0);
    float fresnel = 0.03 + 0.97 * pow(1.0 - max(dot(eye, terrainNormal), 0.0), 5.0);
    reflectedLight.directDiffuse += beam * pow(facing, mix(9.0, 190.0, gloss)) * mix(0.02, 1.5, gloss) * (0.25 + fresnel);
    reflectedLight.indirectDiffuse += ground.wet * vShade * (0.05 + 0.6 * fresnel) * vec3(0.42, 0.50, 0.60);
    reflectedLight.indirectDiffuse *= mix(0.62, 1.0, smoothstep(0.05, 0.5, ground.height));
}
#endif
reflectedLight.indirectDiffuse *= vShade * (winter ? vec3(0.61, 0.69, 0.77) : vec3(1.0));
reflectedLight.directDiffuse *= mix(1.0, vShade, 0.4);`,
        );
}

// Why: 扫描贴图取不到时和低档画质一样，按地表占比画底色。
export function terrainMaterial(uniforms: GroundUniforms, scans: Scans | undefined, crags: Atlas | undefined): MeshLambertMaterial {
    const material = new MeshLambertMaterial();
    if (scans === undefined) material.defines = { SNW_SIMPLE: "" };
    else if (crags) material.defines = { SNW_CRAG: "" };
    material.onBeforeCompile = (shader) => {
        if (scans) Object.assign(shader.uniforms, { scanColor: { value: scans.color }, scanRelief: { value: scans.relief } });
        if (crags) Object.assign(shader.uniforms, { cragColor: { value: crags.color }, cragRelief: { value: crags.relief } });
        groundShader(shader, uniforms, { decals: true, detail: false });
        soilShader(shader);
    };
    material.customProgramCacheKey = () => (scans ? crags ? "snw-soil-crags" : "snw-soil-scans" : "snw-soil-simple");
    return material;
}
