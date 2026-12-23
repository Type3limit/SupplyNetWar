import { DoubleSide, MeshLambertMaterial } from "three";
import { GUST_GLSL, groundShader, type GroundUniforms } from "./ground.js";
import { ATLAS_SIZE, type Atlas } from "./scans.js";
import { screenShader } from "./screening.js";

const CONTACT = `
attribute vec2 stemRoot;
uniform sampler2D bendMap;
uniform sampler2D bedMap;
uniform vec4 bendRect;
float elevation(vec2 uv) {
    vec2 pos = uv * float(textureSize(bedMap, 0).x - 1);
    ivec2 cell = ivec2(floor(pos));
    vec2 d = fract(pos);
    float a = texelFetch(bedMap, cell, 0).r;
    float b = texelFetch(bedMap, cell + ivec2(1, 1), 0).r;
    float m = texelFetch(bedMap, cell + (d.x >= d.y ? ivec2(1, 0) : ivec2(0, 1)), 0).r;
    return (1.0 - max(d.x, d.y)) * a + min(d.x, d.y) * b + abs(d.x - d.y) * m;
}
void deflect(inout vec3 p, inout vec3 tint) {
    vec3 anchor = vec3(stemRoot.x, 0.0, stemRoot.y);
    vec2 base = (instanceMatrix * vec4(anchor, 1.0)).xz;
    vec2 uv = (base - bendRect.xy) * bendRect.z;
    float edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5));
    if (edge >= 0.5) return;
    float weight = bendRect.w * (1.0 - smoothstep(0.39, 0.5, edge));
    float height = elevation(uv) - instanceMatrix[3].y - 0.018;
    float delta = height * weight / instanceMatrix[1].y;
    float cliff = smoothstep(0.24, 0.57, abs(height)) * weight;
    p = mix(p, anchor, cliff);
    vec4 contact = texture2D(bendMap, uv) * weight;
    if (contact.b < 0.003 || p.y <= 0.0) {
        p.y += delta;
        return;
    }
    vec2 force = 2.0 * contact.rg - contact.bb;
    float magnitude = length(force);
    vec2 axis = force / max(magnitude, 0.001);
    float angle = min(1.44, 1.43 * magnitude + 0.38 * contact.a);
    mat3 basis = mat3(instanceMatrix);
    vec3 stem = basis * (p - anchor);
    float along = dot(stem.xz, axis);
    float c = cos(angle);
    float s = sin(angle);
    stem.xz += axis * (s * stem.y + (c - 1.0) * along);
    stem.y = max(0.035 * stem.y, c * stem.y - s * along) * (1.0 - 0.51 * contact.a);
    vec3 scale2 = vec3(dot(basis[0], basis[0]), dot(basis[1], basis[1]), dot(basis[2], basis[2]));
    p = anchor + (stem * basis) / max(scale2, vec3(0.00001));
    p.y += delta;
    tint *= 1.0 - 0.31 * contact.a;
}
`;

// Why: 庄稼一格一丛地放，每根茎按自己的位置查田块的范围，田边才是斜的，不是一格一格的台阶。
export function meadowMaterial(uniforms: GroundUniforms, reach: number, sown: boolean): MeshLambertMaterial {
    const material = new MeshLambertMaterial({ side: DoubleSide, vertexColors: true });
    material.onBeforeCompile = shader => {
        groundShader(shader, uniforms, { decals: false, detail: false });
        shader.uniforms.reach = { value: reach };
        shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform float time;\nuniform float range;\nuniform float reach;\nuniform sampler2D worksMap;\nuniform sampler2D coverMap;\nuniform float side;\n" + GUST_GLSL + CONTACT)
            .replace("#include <begin_vertex>", `#include <begin_vertex>
vec2 root = instanceMatrix[3].xz;
float phase = dot(root, vec2(0.72, 0.56)) + time * 1.7;
float wind = sin(phase + position.x) + 0.42 * sin(phase * 1.97 + position.z);
float away = distance(root, cameraPosition.xz);
float fade = (1.0 - smoothstep(85.0, 216.0, range)) * (1.0 - smoothstep(0.61 * reach, reach, away));
vec2 turf = root + (instanceMatrix * vec4(position, 0.0)).xz;
float cleared = texture2D(worksMap, turf / side).r;
vec3 gust = gustAt(turf);
transformed.y *= fade * (1.0 - smoothstep(0.19, 0.77, cleared))${sown ? " * smoothstep(0.34, 0.60, texture2D(coverMap, (root + (instanceMatrix * vec4(stemRoot.x, 0.0, stemRoot.y, 0.0)).xz) / side).g)" : ""};
vec3 worldWind = vec3(0.13, 0.0, -0.074) * wind * transformed.y;
worldWind.xz += gust.xy * (0.84 * transformed.y);
transformed.xz += (worldWind * mat3(instanceMatrix)).xz;
transformed.y *= 1.0 - 0.64 * gust.z;
if (bendRect.w > 0.0) deflect(transformed, vColor.rgb);
vColor.rgb *= mix(vec3(0.14, 0.17, 0.11), vec3(1.42, 1.24, 0.83), smoothstep(0.0, 0.223, position.y));`);
        shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
normal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz * 0.68 + normal * faceDirection * 0.32);`)
            .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
float scatter = 0.10 + 0.67 * pow(max(dot(normalize(cameraPosition - vec3(vGround.x, vAir.x, vGround.y)), -sunWorld), 0.0), 3.0);
reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.09, 0.89, 0.4) * scatter;`);
    };
    material.customProgramCacheKey = () => sown ? "snw-crop" : "snw-meadow";
    return material;
}

// Why: 每张叶簇面片都从扫描树上烘出颜色和法线；远处 mipmap 会把透明度抹薄，按级别补回来，树冠才不会越远越稀。
export function foliageMaterial(kind: "needles" | "leaves", uniforms: GroundUniforms, atlas: Atlas): MeshLambertMaterial {
    const material = new MeshLambertMaterial({ map: atlas.color, side: DoubleSide, alphaTest: 0.36, alphaToCoverage: true });
    const needles = kind === "needles";
    material.onBeforeCompile = shader => {
        groundShader(shader, uniforms, { decals: false, detail: false });
        shader.uniforms.leafRelief = { value: atlas.relief };
        shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
uniform float time;
attribute vec3 facing;
attribute vec4 sprig;
varying vec3 vFacing;
varying vec4 vSprig;
${GUST_GLSL}`)
            .replace("#include <begin_vertex>", `#include <begin_vertex>
float phase = dot(instanceMatrix[3].xz, vec2(0.59, 0.76)) + time * 1.34;
vec2 gust = gustAt(instanceMatrix[3].xz).xy;
transformed.xz += (vec3(gust.x, 0.0, gust.y) * mat3(instanceMatrix)).xz * max(position.y - 0.21, 0.0) * 0.117;
transformed.xz += vec2(0.83, -0.46) * (sin(phase) + 0.32 * sin(phase * 2.37)) * (0.019 * max(position.y - 0.35, 0.0));
mat3 stance = normalMatrix * mat3(instanceMatrix);
vFacing = stance * facing;
vSprig = vec4(stance * sprig.xyz, sprig.w);`)
            .replace("#include <color_vertex>", `#include <color_vertex>
if (min(uv.x, uv.y) > 0.9376) vColor.rgb = vec3(${needles ? "0.72" : "0.86"});`);
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
uniform sampler2D leafRelief;
varying vec3 vFacing;
varying vec4 vSprig;`)
            .replace("#include <map_fragment>", `vec2 texel = vMapUv * ${ATLAS_SIZE}.0;
vec2 spanX = dFdx(texel);
vec2 spanY = dFdy(texel);
vec4 leaf = texture2D(map, vMapUv);
leaf.a *= 1.0 + 0.12 * max(0.0, log2(max(dot(spanX, spanX), dot(spanY, spanY))));
diffuseColor *= vec4(leaf.rgb * ${needles ? "2.05" : "1.62"}, leaf.a);`)
            .replace("#include <normal_fragment_maps>", `vec2 bend = texture2D(leafRelief, vMapUv).rg * 2.0 - 1.0;
vec3 front = normalize(vFacing);
vec3 across = normalize(vSprig.xyz);
vec3 detail = across * bend.x + cross(front, across) * bend.y + front * (sqrt(max(0.04, 1.0 - dot(bend, bend))) * faceDirection);
normal = normalize(0.62 * detail + normalize(vNormal));
if (winter) {
    diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.3333))), diffuseColor.rgb, 0.5) * 0.86;
    vec4 rime = texture2D(grainMap, vGround * 0.249 + vAir.x * vec2(0.143, -0.113));
    float top = (vec4(normal, 0.0) * viewMatrix).y;
    float cap = smoothstep(0.44, 0.79, 0.49 * top + 0.52 * vSprig.w + 0.53 * (rime.r - 0.5) + 0.31 * (rime.g - 0.46));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.70, 0.81) * (0.62 + 0.38 * vSprig.w), cap);
}`)
            .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
#if NUM_DIR_LIGHTS > 0
reflectedLight.directDiffuse += directLight.color * diffuseColor.rgb * vec3(${needles ? "0.10, 0.11, 0.05" : "0.21, 0.19, 0.08"}) * max(dot(-normal, directLight.direction), 0.0);
#endif`);
        screenShader(shader, uniforms, false);
    };
    material.customProgramCacheKey = () => "snw-foliage-" + kind;
    return material;
}
