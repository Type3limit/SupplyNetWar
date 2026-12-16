import { AdditiveBlending, NormalBlending, ShaderMaterial, Vector2, type Object3D } from "three";
import { Quads } from "./quads.js";
import { SRGB_TO_LINEAR } from "./sprites.js";

const RIBBON_VERTEX = `
uniform vec2 viewport;
uniform float gain;
uniform bool trail;
attribute vec2 corner;
attribute vec3 start;
attribute vec3 finish;
attribute vec4 tone;
attribute vec2 width;
varying vec4 vTone;
varying float vSide;
varying float vHead;
${SRGB_TO_LINEAR}
void main() {
    vec4 a = projectionMatrix * viewMatrix * vec4(start, 1.0);
    vec4 b = projectionMatrix * viewMatrix * vec4(finish, 1.0);
    float along = corner.x * 0.5 + 0.5;
    float front = max(0.0001, projectionMatrix[3][2] / (projectionMatrix[2][2] - 1.0));
    if (a.w < front && b.w >= front) a = mix(a, b, (front - a.w) / (b.w - a.w));
    if (b.w < front && a.w >= front) b = mix(b, a, (front - b.w) / (a.w - b.w));
    vec4 clip = mix(a, b, along);
    vec2 sa = a.xy / max(front, a.w) * viewport;
    vec2 sb = b.xy / max(front, b.w) * viewport;
    vec2 direction = sb - sa;
    direction = length(direction) < 1e-4 ? vec2(1.0, 0.0) : normalize(direction);
    float pixels = max(width.x * projectionMatrix[1][1] * viewport.y * 0.5 / max(clip.w, 1e-4), width.y);
    if (trail) pixels *= 0.32 + 0.68 * along;
    vHead = trail ? along : -1.0;
    clip.xy += vec2(-direction.y, direction.x) * corner.y * (pixels * 0.5 + 0.75) / (viewport * 0.5) * clip.w;
    gl_Position = clip;
    vTone = vec4(srgbToLinear(tone.rgb) * gain, tone.a);
    vSide = corner.y * (pixels * 0.5 + 0.75) / max(pixels * 0.5, 0.5);
}`;

const RIBBON_FRAGMENT = `
varying vec4 vTone;
varying float vSide;
varying float vHead;
void main() {
    float edge = 1.0 - smoothstep(0.42, 1.18, abs(vSide));
    vec3 color = vTone.rgb;
    if (vHead >= 0.0) {
        edge *= smoothstep(0.0, 0.24, vHead) * (0.45 + 0.55 * vHead);
        color *= mix(vec3(0.95, 0.48, 0.18), vec3(1.44, 1.09, 0.94), vHead);
    }
    gl_FragColor = vec4(color, vTone.a * edge);
    if (gl_FragColor.a < 0.01) discard;
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

const LAYOUT = { start: 3, finish: 3, tone: 4, width: 2 } as const;

// Why: WebGL 的线宽只有 1 像素，电缆和弹道按两端点在屏幕上展开成带宽度的四边形，宽度取世界宽度和最小像素宽度中较大的。
export class Ribbons {
    private readonly quads: Quads<typeof LAYOUT>;
    private readonly viewport = new Vector2(1, 1);

    constructor(parent: Object3D, additive: boolean, order: number, gain: number, trail: boolean) {
        const material = new ShaderMaterial({
            vertexShader: RIBBON_VERTEX,
            fragmentShader: RIBBON_FRAGMENT,
            uniforms: { viewport: { value: this.viewport }, gain: { value: gain }, trail: { value: trail } },
            transparent: true,
            depthWrite: false,
            blending: additive ? AdditiveBlending : NormalBlending,
        });
        this.quads = new Quads(LAYOUT, material, parent, 1024);
        this.quads.mesh.renderOrder = order;
    }

    resize(width: number, height: number): void {
        this.viewport.set(width, height);
    }

    reset(): void {
        this.quads.reset();
    }

    add(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, width: number, minPixels: number, color: readonly [number, number, number], alpha: number): void {
        const slot = this.quads.slot();
        this.quads.put("start", slot, x0, y0, z0);
        this.quads.put("finish", slot, x1, y1, z1);
        this.quads.put("tone", slot, color[0], color[1], color[2], alpha);
        this.quads.put("width", slot, width, minPixels);
    }

    commit(): void {
        this.quads.commit();
    }

    dispose(): void {
        this.quads.dispose();
    }
}
