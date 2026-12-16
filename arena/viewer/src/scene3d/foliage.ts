import { CanvasTexture, DoubleSide, Float32BufferAttribute, MeshLambertMaterial, type BufferGeometry } from "three";
import { GUST_GLSL, groundShader, type GroundUniforms } from "./ground.js";
import { screenShader } from "./screening.js";
import { hash } from "./heights.js";

type Plant = "fir" | "leaf";

function sprig(ctx: CanvasRenderingContext2D, x: number, y: number, dx: number, dy: number, width: number, light: number): void {
    const d = width / Math.max(1, Math.hypot(dx, dy));
    ctx.beginPath();
    ctx.moveTo(x - dy * d, y + dx * d);
    ctx.lineTo(x + dx, y + dy);
    ctx.lineTo(x + dy * d, y - dx * d);
    ctx.fillStyle = `rgb(${light} ${light} ${light})`;
    ctx.fill();
}

function fir(ctx: CanvasRenderingContext2D): void {
    sprig(ctx, 128, 256, 0, -247, 6, 79);
    for (let i = 0; i < 32; i += 1) {
        const t = i / 32;
        const x = 128 + 9 * (hash(i, 52) - 0.5);
        const y = 246 - t * 204;
        const sign = (i % 2) * 2 - 1;
        const dx = sign * (1.0 - 0.58 * t) * (61 + 55 * hash(i, 175));
        const dy = -24 - hash(i, 4) * 37;
        sprig(ctx, x, y, dx, dy, 3.8, 90);
        for (let k = 0; k < 39; k += 1) {
            const u = k / 39;
            const lx = x + u * dx;
            const ly = y + u * dy;
            const size = (1.0 - 0.51 * u) * (12 + hash(i, k) * 17);
            const angle = Math.atan2(dy, dx) + (k % 2 ? -1 : 1) * (0.42 + 0.95 * hash(k, i + 73));
            const light = 78 + u * 68 + hash(i + 49, k) * 99;
            sprig(ctx, lx, ly, size * Math.cos(angle), size * Math.sin(angle), 1.4 + 1.8 * hash(i * 13, k), light);
        }
    }
}

function twigs(ctx: CanvasRenderingContext2D): void {
    ctx.lineCap = "round";
    const limb = (x: number, y: number, angle: number, length: number, width: number, level: number, key: number): void => {
        const dx = length * Math.sin(angle);
        const dy = -length * Math.cos(angle);
        const bend = length * (hash(key, level + 31) - 0.5) * 0.38;
        const branch = (offset: number, size: number, color: string): void => {
            ctx.strokeStyle = color;
            ctx.lineWidth = size;
            ctx.beginPath();
            ctx.moveTo(x, y + offset);
            ctx.lineTo(x + dx * 0.49 + bend, y + dy * 0.53 + offset);
            ctx.lineTo(x + dx, y + dy + offset);
            ctx.stroke();
        };
        branch(0, width, "#545454");
        if (hash(key, 177) > 0.27) branch(-width * 0.49, width * 0.51 + 0.48, "#ededed");
        if (level === 0) return;
        const n = level > 2 ? 3 : 2;
        for (let k = 0; k < n; k++) {
            const id = key * 3 + k;
            const change = (k === 0 ? 0 : k === 1 ? 1 : -1) * (0.46 + 0.53 * hash(id, 377));
            const yaw = angle * 0.78 + change + (hash(id, 743) - 0.5) * 0.61;
            limb(x + dx, y + dy, yaw, length * (0.644 + hash(id, 224) * 0.195), Math.max(1.31, width * 0.62), level - 1, id);
        }
    };
    limb(128, 256, 0, 73, 9.5, 5, 12);
    limb(128, 217, -0.77, 51, 5.1, 4, 19);
    limb(128, 229, 0.88, 57, 5.8, 4, 27);
}

function leaves(ctx: CanvasRenderingContext2D): void {
    for (let i = 0; i < 22; i += 1) {
        const angle = i * 2.39996 + hash(273, i) * 0.43;
        const radius = Math.sqrt((i + 0.42) / 22) * 91;
        const x = 128 + Math.cos(angle) * radius;
        const y = 127 + Math.sin(angle) * radius;
        sprig(ctx, 128, 188, x - 128, y - 188, 1.65, 79);
        for (let k = 0; k < 42; k += 1) {
            const a = hash(i, k) * Math.PI * 2;
            const r = Math.sqrt(hash(k, i)) * 29;
            const light = 59 + 2.5 * r + 75 * hash(k, i * 9) + 49 * hash(i, 6);
            ctx.fillStyle = `rgb(${light} ${light} ${light})`;
            ctx.beginPath();
            ctx.ellipse(x + Math.cos(a) * r, y + Math.sin(a) * r, 2.4 + hash(k, i + 83) * 5.6, 1.7 + hash(k, i + 4) * 2.2, a, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}

export function meadowMaterial(uniforms: GroundUniforms, reach: number): MeshLambertMaterial {
    const material = new MeshLambertMaterial({ side: DoubleSide, vertexColors: true });
    material.onBeforeCompile = shader => {
        groundShader(shader, uniforms, { decals: false, detail: false });
        shader.uniforms.reach = { value: reach };
        shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform float time;\nuniform float range;\nuniform float reach;\nuniform sampler2D worksMap;\nuniform float side;\n" + GUST_GLSL)
            .replace("#include <begin_vertex>", `#include <begin_vertex>
vec2 root = instanceMatrix[3].xz;
float phase = dot(root, vec2(0.72, 0.56)) + time * 1.7;
float wind = sin(phase + position.x) + 0.42 * sin(phase * 1.97 + position.z);
float away = distance(root, cameraPosition.xz);
float fade = (1.0 - smoothstep(85.0, 216.0, range)) * (1.0 - smoothstep(0.61 * reach, reach, away));
vec2 turf = root + (instanceMatrix * vec4(position, 0.0)).xz;
float cleared = texture2D(worksMap, turf / side).r;
vec3 gust = gustAt(turf);
transformed.y *= fade * (1.0 - smoothstep(0.19, 0.77, cleared));
vec3 worldWind = vec3(0.13, 0.0, -0.074) * wind * transformed.y;
worldWind.xz += gust.xy * (0.84 * transformed.y);
transformed.xz += (worldWind * mat3(instanceMatrix)).xz;
transformed.y *= 1.0 - 0.64 * gust.z;
vColor.rgb *= mix(vec3(0.14, 0.17, 0.11), vec3(1.42, 1.24, 0.83), smoothstep(0.0, 0.223, position.y));`);
        shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
normal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz * 0.68 + normal * faceDirection * 0.32);`)
            .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
float scatter = 0.10 + 0.67 * pow(max(dot(normalize(cameraPosition - vec3(vGround.x, vAir.x, vGround.y)), -sunWorld), 0.0), 3.0);
reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.09, 0.89, 0.4) * scatter;`);
    };
    material.customProgramCacheKey = () => "snw-meadow";
    return material;
}

function canopy(source: HTMLCanvasElement, broad: boolean, bare: boolean): HTMLCanvasElement {
    const atlas = document.createElement("canvas");
    atlas.width = 1024;
    atlas.height = 512;
    const ctx = atlas.getContext("2d")!;
    ctx.drawImage(source, 0, 0);
    for (const overhead of [false, true]) {
        const center = overhead ? 896 : 640;
        const n = overhead ? 17 : broad ? 12 : 21;
        for (let k = 0; k < n; k++) {
            const t = (k + 0.5) / n;
            const a = 2.39996 * k + 0.25 * hash(k, 19);
            const size = 0.83 + 0.34 * hash(k, 27);
            ctx.save();
            if (bare) {
                const w = (overhead ? 119 : 103) * size;
                ctx.translate(center, overhead ? 256 : 284 + 35 * Math.cos(a));
                ctx.rotate(overhead ? a : (k % 2 ? 1 : -1) * (1.42 - t * 1.32));
                ctx.drawImage(source, -w * 0.54, -w, w * 1.08, w);
            } else if (overhead) {
                const r = (1 - t) ** 0.53 * (broad ? 79 : 47);
                ctx.translate(center + Math.sin(a) * r, 256 - Math.cos(a) * r);
                ctx.rotate(a);
                const w = size * (broad ? 103 : 134) * (1.0 - t * 0.53);
                ctx.drawImage(source, -w / 2, broad ? -w / 2 : -w * 0.55, w, w);
            } else if (broad) {
                const r = Math.sqrt(t) * 76;
                ctx.translate(center + Math.sin(a) * r, 256 - Math.cos(a) * r);
                ctx.rotate(a);
                ctx.drawImage(source, -56 * size, -56 * size, 112 * size, 112 * size);
            } else {
                ctx.translate(center, 356 - 184 * t);
                ctx.rotate((k % 2 ? 1 : -1) * (1.87 - 1.6 * t));
                const w = size * (123 - 81 * t);
                ctx.drawImage(source, -w * 0.43, -w, w * 0.86, w);
            }
            ctx.restore();
        }
    }
    return atlas;
}

export function foliageMaterial(kind: Plant, uniforms: GroundUniforms): MeshLambertMaterial {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(2, 2);
    if (kind === "fir") fir(ctx);
    const bare = kind === "leaf" && uniforms.winter.value;
    if (bare) twigs(ctx);
    else if (kind === "leaf") leaves(ctx);
    const atlas = canopy(canvas, kind === "leaf", bare);
    const pen = atlas.getContext("2d")!;
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, 20, 20);
    const map = new CanvasTexture(atlas);
    map.anisotropy = 2;
    const material = new MeshLambertMaterial({ map, side: DoubleSide, vertexColors: true, alphaTest: bare ? 0.19 : kind === "fir" ? 0.35 : 0.32, alphaToCoverage: true });
    material.onBeforeCompile = shader => {
        groundShader(shader, uniforms, { decals: false, detail: false });
        shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform float time;\n" + GUST_GLSL)
            .replace("#include <begin_vertex>", `#include <begin_vertex>
float phase = dot(instanceMatrix[3].xz, vec2(0.59, 0.76)) + time * 1.34;
vec2 gust = gustAt(instanceMatrix[3].xz).xy;
transformed.xz += (vec3(gust.x, 0.0, gust.y) * mat3(instanceMatrix)).xz * max(position.y - 0.21, 0.0) * 0.117;
transformed.xz += vec2(0.83, -0.46) * (sin(phase) + 0.32 * sin(phase * 2.37)) * (0.019 * max(position.y - 0.35, 0.0));`);
        shader.vertexShader = shader.vertexShader.replace("#include <color_vertex>", `#include <color_vertex>
if (uv.x < 0.02) vColor.rgb = color.rgb * (0.63 + 0.29 * smoothstep(0.0, 0.68, position.y));`);
        shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
normal *= faceDirection;
if (vMapUv.x < 0.02) {
    float angle = dot(vGround, vec2(0.83, 0.66));
    vec3 bark = texture2D(grainMap, vec2(angle * 0.47, vAir.x * 0.061)).rgb;
    diffuseColor.rgb *= 0.23 + 0.74 * bark.g + 0.69 * bark.b + 0.28 * bark.r;
} else if (winter) {
    vec4 rime = texture2D(grainMap, vGround * 0.249 + vAir.x * vec2(0.143, -0.113));
    float c = sampledDiffuseColor.r;
    float top = (vec4(normal, 0.0) * viewMatrix).y;
    float cap = ${bare ? "smoothstep(0.42, 0.82, c + 0.23 * (rime.g - 0.5))" :
        "smoothstep(0.62, 0.84, 0.81 * c + 0.57 * (rime.r - 0.48) + 0.29 * (rime.g - 0.46) + 0.18 * top)"};
    vec3 base = ${bare ? "vec3(0.108, 0.077, 0.061) * (0.45 + c)" : "diffuseColor.rgb * vec3(0.72, 0.81, 1.16)"};
    diffuseColor.rgb = mix(base, vec3(0.68, 0.769, 0.894) * (0.57 + 0.39 * rime.b + 0.23 * top), cap);
}`)
            .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
float transmitted = 0.12 * max(dot(normal, normalize(vViewPosition)) * -1.0, 0.0);
reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.1, 0.89, 0.38) * transmitted;`);
        screenShader(shader, uniforms, false);
    };
    material.customProgramCacheKey = () => "snw-foliage-" + kind;
    return material;
}

export function leafCards(geometry: BufferGeometry, start: number, distant: boolean): BufferGeometry {
    const positions = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const color = geometry.getAttribute("color");
    const uv = new Float32Array(positions.count * 2);
    const coords = [0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0];
    for (let i = 0; i < start; i += 1) {
        uv[i * 2] = 0.0075;
        uv[i * 2 + 1] = 0.985;
    }
    for (let i = start; i < positions.count; i += 1) {
        const j = ((i - start) % 6) * 2;
        const overhead = distant && i - start >= 18;
        uv[i * 2] = distant ? (overhead ? 0.754 : 0.504) + 0.242 * coords[j]! : 0.0275 + 0.445 * coords[j]!;
        uv[i * 2 + 1] = distant ? 0.257 + 0.486 * coords[j + 1]! : coords[j + 1]!;
        const x = positions.getX(i);
        const y = positions.getY(i);
        const z = positions.getZ(i);
        const ny = 0.17 + y * 0.18;
        const length = Math.hypot(x, ny, z);
        normal.setXYZ(i, x / length, ny / length, z / length);
        const light = distant ? (overhead ? 1.25 : 0.43 + 0.523 * y) :
            0.36 + y * 0.34 + 0.45 * coords[j + 1]! + hash(Math.floor(i / 6), 75) * 0.17;
        color.setXYZ(i, color.getX(i) * light, color.getY(i) * light, color.getZ(i) * light);
    }
    geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
    return geometry;
}
