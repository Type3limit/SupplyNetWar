import { CustomBlending, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Vector2, type Object3D } from "three";
import { Quads } from "./quads.js";

const VERTEX = `
attribute vec2 corner;
attribute vec4 origin;
attribute vec4 tip;
attribute vec2 energy;
uniform vec2 viewport;
varying vec2 local;
varying vec3 detail;
varying float bright;
void main() {
    vec4 a = projectionMatrix * viewMatrix * vec4(origin.xyz, 1.0);
    vec4 b = projectionMatrix * viewMatrix * vec4(tip.xyz, 1.0);
    vec2 span = (b.xy / max(b.w, 0.01) - a.xy / max(a.w, 0.01)) * viewport * 0.5;
    float lengthPx = length(span);
    vec2 axis = lengthPx < 0.01 ? vec2(1.0, 0.0) : span / lengthPx;
    float px = origin.w * projectionMatrix[1][1] * viewport.y * 0.5 / max(b.w, 0.01);
    float r = max(px, 0.68);
    float extent = (tip.w > 0.0 ? 3.35 : 1.32) * r;
    vec4 clip = corner.x < 0.0 ? a : b;
    clip.xy += (axis * corner.x + vec2(-axis.y, axis.x) * corner.y) * (extent * 2.0 / viewport) * clip.w;
    gl_Position = min(a.w, b.w) > 0.02 ? clip : vec4(-2.0, -2.0, 0.0, 1.0);
    local = vec2((corner.x > 0.0 ? lengthPx : 0.0) + corner.x * extent, corner.y * extent) / r;
    detail = vec3(lengthPx / r, tip.w, energy.y);
    bright = energy.x * min(1.0, px * 1.85);
}`;

const FRAGMENT = `
varying vec2 local;
varying vec3 detail;
varying float bright;
void main() {
    float head = clamp((local.x + 0.7) / (detail.x + 0.7), 0.0, 1.0);
    vec2 p = vec2(local.x - clamp(local.x, 0.0, detail.x), local.y);
    float d = dot(p, p);
    vec3 c;
    float a;
    if (detail.y <= 0.0) {
        float edge = abs(p.x + p.y * (detail.z - 0.5)) * 0.86 + abs(p.y);
        a = bright * (1.0 - smoothstep(0.54, 1.24, edge));
        c = mix(vec3(0.017, 0.012, 0.009), vec3(0.18, 0.099, 0.034), detail.z * (0.48 + 0.45 * p.y)) * a;
    } else {
        float heat = detail.y * (0.32 + 0.68 * head);
        float core = exp2(-2.71 * d / (0.32 + 0.68 * head));
        float halo = exp2(-0.49 * d);
        c = mix(vec3(2.81, 0.22, 0.009), vec3(5.3, 2.78, 0.78), smoothstep(0.21, 1.0, heat));
        c = bright * (0.23 + 0.77 * head) * (core * c + vec3(1.02, 0.22, 0.009) * halo);
        a = clamp(bright * core * 0.42, 0.0, 0.84);
    }
    gl_FragColor = vec4(c, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

const LAYOUT = { origin: 4, tip: 4, energy: 2 } as const;

export class Cinders {
    private readonly points: Quads<typeof LAYOUT>;
    private readonly viewport = new Vector2();

    constructor(world: Object3D) {
        const material = new ShaderMaterial({
            uniforms: { viewport: { value: this.viewport } },
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            blending: CustomBlending,
            blendSrc: OneFactor,
            blendDst: OneMinusSrcAlphaFactor,
            depthWrite: false,
            transparent: true,
        });
        this.points = new Quads(LAYOUT, material, world, 1024);
        this.points.mesh.renderOrder = 6.2;
    }

    resize(w: number, h: number): void {
        this.viewport.set(w, h);
    }

    add(x: number, y: number, z: number, dx: number, dy: number, dz: number, radius: number, heat: number, alpha: number, seed: number): void {
        if (alpha < 0.023 || this.points.count >= 4096) return;
        const slot = this.points.slot();
        this.points.put("origin", slot, x - dx, y - dy, z - dz, radius);
        this.points.put("tip", slot, x, y, z, heat);
        this.points.put("energy", slot, alpha, seed);
    }

    reset(): void {
        this.points.reset();
    }

    commit(): void {
        this.points.commit();
    }

    dispose(): void {
        this.points.dispose();
    }
}
