import { Data3DTexture, LinearFilter, NormalBlending, RepeatWrapping, RGBAFormat, ShaderMaterial } from "three";
import { SOFT_DEPTH, type Aerosol } from "./aerosol.js";
import { SUN } from "./ground.js";
import { hash } from "./heights.js";
import { Quads } from "./quads.js";

const SIDE = 64;
const LAYOUT = { center: 4, life: 4 } as const;

function field(): Data3DTexture {
    const n = SIDE;
    const bytes = new Uint8Array(n * n * n * 4);
    for (let channel = 0; channel < 4; channel++) {
        const cells = 8 << channel;
        const scale = cells / n;
        const mask = cells - 1;
        const noise = Uint8Array.from({ length: cells ** 3 }, (_, i) => hash(i, 771 + channel) * 256);
        const offset = (i: number, j: number): number => cells * ((i & mask) + cells * (j & mask));
        const weights = Float32Array.from({ length: n }, (_, i) => {
            const f = (i * scale) % 1;
            return f * f * (3 - 2 * f);
        });
        let at = channel;
        for (let z = 0; z < n; z++) {
            for (let y = 0; y < n; y++) {
                const a = offset(y * scale, z * scale);
                const b = offset(y * scale + 1, z * scale);
                const c = offset(y * scale, z * scale + 1);
                const d = offset(y * scale + 1, z * scale + 1);
                const v = weights[y]!;
                const w = weights[z]!;
                const sample = (x: number): number =>
                    (noise[a + x]! * (1 - v) + noise[b + x]! * v) * (1 - w) + (noise[c + x]! * (1 - v) + noise[d + x]! * v) * w;
                for (let x = 0; x < n; x++, at += 4) {
                    const left = Math.floor(x * scale);
                    const u = weights[x]!;
                    bytes[at] = sample(left) * (1 - u) + sample((left + 1) & mask) * u;
                }
            }
        }
    }
    const texture = new Data3DTexture(bytes, n, n, n);
    texture.format = RGBAFormat;
    texture.wrapR = texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.minFilter = texture.magFilter = LinearFilter;
    texture.needsUpdate = true;
    return texture;
}

const VERTEX = `
attribute vec2 corner;
attribute vec4 center;
attribute vec4 life;
varying vec4 vLife;
varying vec3 vThrough;
varying vec3 vEye;
varying float vRadius;
void main() {
    vRadius = center.w;
    vEye = (cameraPosition - center.xyz) / center.w;
    vThrough = (vec3(corner * 1.04, 0.0) * mat3(viewMatrix));
    vLife = life;
    gl_Position = projectionMatrix * viewMatrix * vec4(center.xyz + center.w * vThrough, 1.0);
}`;

const FRAGMENT = `
${SOFT_DEPTH}
uniform highp sampler3D vortices;
uniform vec3 sunWorld;
varying vec4 vLife;
varying vec3 vThrough;
varying vec3 vEye;
varying float vRadius;
vec3 glow(float t) {
    vec3 light = mix(vec3(0.009, 0.007, 0.006), vec3(0.33, 0.031, 0.003), smoothstep(0.12, 0.39, t));
    light = mix(light, vec3(1.86, 0.233, 0.009), smoothstep(0.31, 0.64, t));
    light = mix(light, vec3(3.69, 1.09, 0.069), smoothstep(0.53, 0.84, t));
    return mix(light, vec3(6.6, 3.51, 1.04), smoothstep(0.75, 1.0, t));
}
void main() {
    vec3 ray = normalize(vThrough - vEye);
    float proj = dot(ray, -vEye);
    vec3 mid = vEye + ray * proj;
    float chord = 1.0 - dot(mid, mid);
    if (chord <= 0.0 || proj < 0.0) discard;
    float t = vLife.x;
    float seed = vLife.y;
    float halfLength = sqrt(chord);
    float count = abs(vLife.w);
    float back = clearanceAtPixel() * length(vEye - vThrough) * gl_FragCoord.w / vRadius;
    float start = max(-proj, -halfLength);
    float end = min(length(vEye - vThrough) + back - proj, halfLength);
    if (end <= start) discard;
    float stepLength = (end - start) / count;
    float jitter = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.005837))));
    vec3 p = mid + ray * (stepLength * (0.45 + 0.10 * jitter) + start);
    vec3 bias = vec3(seed * 1.7 - 0.08 * t, 0.31 * seed - 0.40 * t, seed * 3.67 + 0.14 * t);
    bool column = vLife.w < 0.0;
    float chill = smoothstep(0.075, 0.79, t);
    float fade = 1.0 - smoothstep(0.61, 1.0, t);
    if (column) {
        fade = smoothstep(0.0, 0.095, t) * (1.0 - smoothstep(0.38, 1.0, t));
        bias.y -= 0.135 * t;
    }
    vec4 mass = vec4(0.0);
    for (int i = 0; i < 12; ++i) {
        if (float(i) >= count || mass.a > 0.987) break;
        float clearance = p.y + vLife.z;
        vec3 q = p;
        q.xz -= vec2(0.221, -0.295) * (max(q.y, 0.0) + 0.31) * t;
        float width = length(q.xz);
        q.y += 0.14 * sin(4.0 * width - t * 5.7) + 0.071;
        if (column) {
            q.xz *= 0.93 + 0.23 * q.y * q.y;
            q.y += 0.153 * sin(6.8 * width + 3.1 * q.y - 8.6 * t);
        }
        vec4 f = texture(vortices, q * (0.38 + 0.14 * t) + bias) - 0.5;
        vec4 g = texture(vortices, q.zxy * 1.84 + f.yzx * 0.14 + bias.zxy * 1.65) - 0.5;
        float curl = dot(f, vec4(0.38, 0.24, 0.16, 0.086)) + dot(g, vec4(0.168, 0.109, 0.07, 0.043));
        float dist = length(q * vec3(1.11, 0.98, 1.11));
        float billow = 0.629 - dist + curl * 1.68;
        float edge = (1.0 - smoothstep(0.67, 0.99, dot(p, p))) * smoothstep(-0.006, 0.15, clearance);
        float smoke = smoothstep(-0.12, 0.21, billow) * edge;
        if (column) {
            float facing = dot(p, sunWorld);
            vec3 litPoint = q + sunWorld * 0.27;
            vec4 cloud = texture(vortices, litPoint * (0.38 + 0.14 * t) + bias) - 0.5;
            float occlusion = max(0.0, 0.79 - length(litPoint) + dot(cloud, vec4(0.57, 0.34, 0.19, 0.11)));
            float light = exp(-6.75 * occlusion) * smoothstep(-0.55, 0.59, facing + 0.27 * curl);
            float scatter = smoothstep(-0.1, 0.52, p.y - 0.73 * billow + 0.46 * g.x);
            vec3 soot = mix(vec3(0.014, 0.012, 0.013), vec3(0.094, 0.091, 0.094), scatter + 0.38 * t);
            soot += vec3(0.61, 0.511, 0.411) * light * (0.82 + 0.72 * scatter);
            float ember = max(0.0, 1.0 - 3.71 * t) * max(0.0, 0.51 - p.y + 0.72 * g.r);
            soot += vec3(1.01, 0.126, 0.009) * ember * ember;
            float density = 1.0 - exp(-smoke * stepLength * (10.4 - 6.7 * t));
            mass += (1.0 - mass.a) * vec4(soot, 1.0) * density;
            p += ray * stepLength;
            continue;
        }
        float crust = smoothstep(0.53, 0.86, 0.43 + 0.73 * f.g - 0.51 * f.r + 0.34 * g.b + 0.44 * p.y + 0.37 * chill);
        float temp = 0.48 + 1.43 * billow + 0.51 * g.r + 0.121 * g.g - 0.26 * p.y - 0.82 * chill;
        float trapped = clamp(temp * 0.77, 0.0, 1.0) * (1.0 - chill);
        float sun = clamp(0.29 + 0.39 * p.y - 0.55 * p.x - 0.68 * billow + 0.38 * g.b, 0.0, 1.0);
        vec3 soot = vec3(0.016, 0.021, 0.026) + sun * vec3(0.157, 0.146, 0.127);
        soot += vec3(0.384, 0.061, 0.003) * trapped * trapped;
        vec3 light = glow(temp - 0.64 * crust) + soot * (0.56 + 0.44 * crust);
        float coverage = 1.0 - exp(-smoke * stepLength * (7.3 + 3.8 * crust));
        mass += (1.0 - mass.a) * vec4(light, 1.0) * coverage;
        p += ray * stepLength;
    }
    if (mass.a < 0.005) discard;
    gl_FragColor = vec4(mass.rgb / mass.a, mass.a * fade);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

export class Combustion {
    private readonly cells: Quads<typeof LAYOUT>;
    private readonly noise: Data3DTexture | null;

    constructor(parent: Aerosol, enabled: boolean) {
        this.noise = enabled ? field() : null;
        const material = new ShaderMaterial({
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            uniforms: { ...parent.softDepth, vortices: { value: this.noise }, sunWorld: { value: SUN } },
            transparent: true,
            depthWrite: false,
            blending: NormalBlending,
        });
        this.cells = new Quads(LAYOUT, material, parent, 16);
        this.cells.mesh.renderOrder = 5.5;
    }

    add(x: number, y: number, z: number, radius: number, progress: number, seed: number, elevation: number, pixels: number): void {
        const slot = this.cells.slot();
        this.cells.put("center", slot, x, y, z, radius);
        this.cells.put("life", slot, progress, seed, elevation / radius, pixels > 480 ? 6 : pixels > 175 ? 9 : 12);
    }

    plume(seed: number, x: number, y: number, z: number, size: number, seconds: number, elevation: number, pixels: number): void {
        if (!this.noise) return;
        const count = pixels > 92 ? 4 : 2;
        const scale = Math.min(size, 3.5);
        for (let j = 0; j < count; j++) {
            const salt = hash(seed, 867 + j);
            const delay = j * (0.082 + 0.059 * salt) + 0.047;
            const t = (seconds - delay) / (1.83 + 0.79 * hash(seed, 758 + j));
            if (t <= 0 || t >= 1) continue;
            const angle = hash(seed, 91) * 6.28 + j * 2.4 + 1.08 * t;
            const drift = scale * t * t * 1.49;
            const d = scale * (0.12 + salt * 0.51) * (1 - Math.exp(-t * 16)) * (1 + t);
            const lift = scale * ((0.96 + salt * 0.82) * (1 - Math.exp(-7 * t)) + 2.1 * t) / (1 + 0.35 * j);
            const radius = scale * (0.151 + (0.89 + salt * 0.57) * Math.sqrt(t));
            const slot = this.cells.slot();
            this.cells.put("center", slot, x + d * Math.cos(angle) + drift * 0.6, y + lift, z + d * Math.sin(angle) - drift * 0.8, radius);
            this.cells.put("life", slot, t, salt, (elevation + lift) / radius, pixels > 241 ? -5 : -8);
        }
    }

    reset(): void {
        this.cells.reset();
    }

    commit(): void {
        this.cells.commit();
    }

    dispose(): void {
        this.noise?.dispose();
        this.cells.dispose();
    }
}
