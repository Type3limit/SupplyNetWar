import {
    AddEquation,
    CustomBlending,
    LinearFilter,
    MaxEquation,
    OneFactor,
    OneMinusSrcAlphaFactor,
    OrthographicCamera,
    RGBAFormat,
    Scene,
    ShaderMaterial,
    Vector4,
    WebGLRenderTarget,
    type WebGLRenderer,
} from "three";
import { Quads } from "./quads.js";
import { Trampling } from "./trample.js";

export const DECAL = { disc: 0, ring: 1, line: 2, soft: 3, pad: 4, scar: 5 } as const;

export const PRINT = { tire: 2, belt: 3, boot: 4, drag: 5 } as const;

const VERTEX = `
uniform vec4 rect;
attribute vec2 corner;
attribute vec4 spot;
attribute vec4 tone;
attribute vec4 shape;
varying vec2 vWorld;
varying vec4 vSpot;
varying vec4 vTone;
varying vec4 vShape;
void main() {
    int kind = int(shape.x + 0.5);
    vec2 world;
    if (kind == 2) {
        vec2 a = spot.xy;
        vec2 b = shape.zw;
        vec2 along = b - a;
        float span = max(sqrt(dot(along, along)), 1e-4);
        vec2 direction = along / span;
        vec2 side = vec2(-direction.y, direction.x);
        float reach = spot.w * 0.5 + rect.w / 256.0;
        world = mix(a - direction * reach, b + direction * reach, corner.x * 0.5 + 0.5) + side * corner.y * reach;
    } else {
        world = spot.xy + corner * (spot.z + spot.w + rect.w / 256.0);
    }
    vWorld = world;
    vSpot = spot;
    vTone = tone;
    vShape = shape;
    gl_Position = vec4((world - rect.xy) / rect.zw * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `
uniform float texel;
varying vec2 vWorld;
varying vec4 vSpot;
varying vec4 vTone;
varying vec4 vShape;
float speckle(vec2 p) {
    vec3 v = fract(vec3(floor(p).xyx) * vec3(0.1031, 0.1030, 0.0973));
    v += dot(v, v.yzx + 33.33);
    return fract((v.x + v.y) * v.z);
}
float debrisNoise(vec2 p) {
    vec2 d = fract(p);
    d = d * d * (3.0 - 2.0 * d);
    return mix(mix(speckle(p), speckle(p + vec2(1.0, 0.0)), d.x),
        mix(speckle(p + vec2(0.0, 1.0)), speckle(p + 1.0), d.x), d.y);
}
float cover(float d) {
    return 1.0 - smoothstep(-texel, texel, d);
}
void main() {
    int kind = int(vShape.x + 0.5);
    float coverage;
    vec3 color = vTone.rgb;
    if (kind == 5) {
        vec2 p = (vWorld - vSpot.xy) / vSpot.z;
        float distanceOut = length(p);
        vec2 direction = p / max(0.0001, distanceOut);
        float grit = debrisNoise(vWorld * 38.0);
        float coarse = debrisNoise(vWorld * 6.1);
        float lobe = debrisNoise(direction * 3.1 + vSpot.xy);
        float seam = debrisNoise(direction * 11.8 + vWorld * 2.3);
        float r = distanceOut * (0.78 + 0.47 * lobe) + 0.163 * (coarse - 0.5) + 0.058 * (grit - 0.5);
        float wall = smoothstep(0.214, 0.379, r) * (1.0 - smoothstep(0.385, 0.55, r));
        float light = dot(direction, vec2(-0.92, 0.39)) * (2.0 * smoothstep(0.29, 0.414, r) - 1.0);
        float dirt = 1.0 - smoothstep(0.27, 0.61, r + 0.067 * seam);
        float outward = (1.0 - smoothstep(0.33, 0.94, distanceOut));
        float pebbles = smoothstep(0.66, 0.72, 0.43 * grit + 0.37 * coarse + 0.2 * seam);
        color *= 0.65 + 1.17 * grit;
        color = mix(color, vec3(0.122, 0.077, 0.045) * (1.0 + 0.73 * light), wall * (0.54 + 0.46 * coarse));
        color += vec3(0.061, 0.049, 0.032) * pebbles;
        float heat = smoothstep(0.836, 0.99, grit) * smoothstep(0.47, 0.74, coarse) * vShape.y;
        color += vec3(0.93, 0.147, 0.016) * heat * dirt * (1.0 - wall * 0.72);
        float dust = outward * (0.069 + 0.232 * seam + 0.113 * coarse);
        coverage = min(1.0, dirt * 0.95 + dust + pebbles * sqrt(outward) * 0.89);
    } else if (kind == 0) {
        coverage = cover(length(vWorld - vSpot.xy) - vSpot.z);
    } else if (kind == 3 || kind == 4) {
        vec2 offset = vWorld - vSpot.xy;
        vec2 local = abs(offset);
        float grit = debrisNoise(vWorld * 18.0);
        float mottle = debrisNoise(vWorld * 4.3);
        float d = length(offset) / vSpot.z;
        if (kind == 4) {
            float shape = max(max(local.x, local.y), 0.81 * (local.x + local.y)) / vSpot.z;
            d = mix(d, shape, vShape.y);
            float edge = d + (grit - 0.5) * 0.08 + (mottle - 0.5) * 0.066;
            coverage = (1.0 - smoothstep(0.39, 1.0, edge)) * (0.70 + 0.30 * grit);
        } else {
            float angle = atan(offset.y, offset.x);
            float noise = sin(angle * 7.0 + vSpot.x) + sin(angle * 13.0 + vSpot.y) * 0.55;
            coverage = (1.0 - smoothstep(0.04, 0.87, d + 0.065 * noise + 0.18 * (mottle - 0.5))) * (0.65 + 0.35 * grit);
        }
    } else if (kind == 1) {
        vec2 local = vWorld - vSpot.xy;
        float turn = fract(atan(local.x, -local.y) / 6.2831853);
        coverage = turn <= vShape.y ? cover(abs(length(local) - vSpot.z) - vSpot.w * 0.5) : 0.0;
    } else {
        vec2 a = vSpot.xy;
        vec2 b = vShape.zw;
        vec2 along = b - a;
        float t = clamp(dot(vWorld - a, along) / max(dot(along, along), 1e-6), 0.0, 1.0);
        float d = length(vWorld - a - along * t);
        float radius = vSpot.w * 0.5;
        coverage = cover(d - radius);
        if (vShape.y > 1.5) {
            vec2 axis = along / max(0.0001, length(along));
            float side = dot(vWorld - a, vec2(-axis.y, axis.x)) / radius;
            float alongTrack = dot(vWorld, axis);
            float grain = speckle(vWorld * 53.0);
            float chips = speckle(vWorld * 14.5);
            float rough = 0.23 * (grain - 0.5) + 0.28 * (chips - 0.5);
            float tread = vShape.y > 2.5 ? 47.0 : 77.0;
            float fade = 1.0 - smoothstep(0.013, 0.046, texel);
            float groove = cos(alongTrack * tread + (vShape.y > 2.5 ? 0.56 : 2.36) * abs(side));
            float press = 0.85 + 0.16 * fade * groove + 0.48 * rough;
            float edge = d - radius * (1.0 + 0.47 * rough);
            if (vShape.y > 4.5) {
                float furrow = d / radius;
                edge += radius * (rough - 0.18);
                press = (1.0 - smoothstep(0.57, 1.15, furrow)) * (0.82 + rough);
                color *= 1.0 + 2.2 * smoothstep(0.59, 0.91, furrow);
            } else if (vShape.y > 3.5) {
                float sole = 1.0 - smoothstep(0.02, 0.18, abs(t - 0.34));
                press *= 1.0 - 0.41 * sole;
                edge += radius * 0.21 * sole;
            }
            coverage = cover(edge) * press;
            color *= 1.0 + rough + 0.38 * clamp(side, -1.0, 1.0);
        }
    }
    float alpha = vTone.a * coverage;
    gl_FragColor = vec4(color * alpha, kind == 0 && vShape.y < 0.5 ? 0.0 : alpha);
}`;

const LAYOUT = { spot: 4, tone: 4, shape: 4 } as const;

function material(rect: { value: Vector4 }, texel: { value: number }, max: boolean): ShaderMaterial {
    const result = new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { rect, texel }, transparent: true, depthTest: false, depthWrite: false });
    result.blending = CustomBlending;
    result.blendEquation = max ? MaxEquation : AddEquation;
    result.blendEquationAlpha = max ? MaxEquation : AddEquation;
    result.blendSrc = OneFactor;
    result.blendDst = OneMinusSrcAlphaFactor;
    result.blendSrcAlpha = OneFactor;
    result.blendDstAlpha = OneMinusSrcAlphaFactor;
    return result;
}

// Why: 补给范围、射程圈、选中圈和指令线画在一张覆盖视口的地面贴图上，地形着色器按世界坐标取样，贴图随地形起伏（《引擎实现说明》8.9）。
export class Decals {
    readonly pressure = new Trampling();
    readonly target: WebGLRenderTarget;
    readonly rect = { value: new Vector4(0, 0, 1, 1) };
    private readonly texel = { value: 0.1 };
    private readonly scene = new Scene();
    private readonly camera = new OrthographicCamera();
    private readonly fills: Quads<typeof LAYOUT>;
    private readonly marks: Quads<typeof LAYOUT>;

    constructor(size: number) {
        this.target = new WebGLRenderTarget(size, size, { format: RGBAFormat, magFilter: LinearFilter, minFilter: LinearFilter, generateMipmaps: false, depthBuffer: false });
        this.fills = new Quads(LAYOUT, material(this.rect, this.texel, true), this.scene, 128);
        this.marks = new Quads(LAYOUT, material(this.rect, this.texel, false), this.scene, 256);
        this.fills.mesh.renderOrder = 0;
        this.marks.mesh.renderOrder = 1;
    }

    resize(size: number): void {
        this.target.setSize(size, size);
    }

    begin(x0: number, z0: number, x1: number, z1: number): void {
        this.rect.value.set(x0, z0, Math.max(x1 - x0, 1e-3), Math.max(z1 - z0, 1e-3));
        this.texel.value = Math.max(x1 - x0, z1 - z0) / this.target.width;
        this.fills.reset();
        this.marks.reset();
    }

    get pixel(): number {
        return this.texel.value;
    }

    // Why: 补给范围按各圆的最大值合成，重叠处不加深，只提亮地面不遮盖（《引擎实现说明》8.6）。
    fill(x: number, z: number, radius: number, color: readonly [number, number, number]): void {
        const slot = this.fills.slot();
        this.fills.put("spot", slot, x, z, radius, 0);
        this.fills.put("tone", slot, color[0], color[1], color[2], 1);
        this.fills.put("shape", slot, DECAL.disc, 0, 0, 0);
    }

    disc(x: number, z: number, radius: number, color: readonly [number, number, number], alpha: number): void {
        const slot = this.marks.slot();
        this.marks.put("spot", slot, x, z, radius, 0);
        this.marks.put("tone", slot, color[0], color[1], color[2], alpha);
        this.marks.put("shape", slot, DECAL.disc, 1, 0, 0);
    }

    scar(x: number, z: number, radius: number, age: number, fade: number): void {
        const slot = this.marks.slot();
        this.marks.put("spot", slot, x, z, radius, 0);
        this.marks.put("tone", slot, 0.016, 0.011, 0.008, fade);
        this.marks.put("shape", slot, DECAL.scar, Math.max(0, 1 - age / 85), 0, 0);
    }

    foot(x: number, z: number, radius: number, building: boolean): void {
        const slot = this.marks.slot();
        this.marks.put("spot", slot, x, z, radius, 0);
        this.marks.put("tone", slot, 0.023, 0.017, 0.014, building ? 0.77 : 0.52);
        this.marks.put("shape", slot, DECAL.pad, building ? 1 : 0, 0, 0);
    }

    soft(x: number, z: number, radius: number, color: readonly [number, number, number], alpha: number): void {
        const slot = this.marks.slot();
        this.marks.put("spot", slot, x, z, radius, 0);
        this.marks.put("tone", slot, color[0], color[1], color[2], alpha);
        this.marks.put("shape", slot, DECAL.soft, 1, 0, 0);
    }

    ring(x: number, z: number, radius: number, width: number, color: readonly [number, number, number], alpha: number, fraction: number): void {
        const slot = this.marks.slot();
        this.marks.put("spot", slot, x, z, radius, width);
        this.marks.put("tone", slot, color[0], color[1], color[2], alpha);
        this.marks.put("shape", slot, DECAL.ring, fraction, 0, 0);
    }

    line(x0: number, z0: number, x1: number, z1: number, width: number, color: readonly [number, number, number], alpha: number): void {
        const slot = this.marks.slot();
        this.marks.put("spot", slot, x0, z0, 0, width);
        this.marks.put("tone", slot, color[0], color[1], color[2], alpha);
        this.marks.put("shape", slot, DECAL.line, 1, x1, z1);
    }

    imprint(x0: number, z0: number, x1: number, z1: number, width: number, kind: number, alpha: number): void {
        if (alpha < 0.008) return;
        if (this.pressure.rect.w) {
            const boot = kind === PRINT.boot;
            const radius = boot ? 0.215 : 0.67 * width + (kind === PRINT.drag ? 0.14 : 0.12);
            this.pressure.press(x0, z0, x1, z1, radius, alpha * (boot ? 1.04 : 1.96));
        }
        const { x, y, z, w } = this.rect.value;
        if (Math.max(x0, x1) < x - width || Math.min(x0, x1) > x + z + width ||
            Math.max(z0, z1) < y - width || Math.min(z0, z1) > y + w + width) return;
        const slot = this.fills.slot();
        this.fills.put("spot", slot, x0, z0, 0, width);
        this.fills.put("tone", slot, 0.038, 0.032, 0.031, alpha);
        this.fills.put("shape", slot, DECAL.line, kind, x1, z1);
    }

    empty(): boolean {
        return this.fills.count === 0 && this.marks.count === 0;
    }

    render(renderer: WebGLRenderer): void {
        this.fills.commit();
        this.marks.commit();
        const previous = renderer.getRenderTarget();
        const alpha = renderer.getClearAlpha();
        renderer.setRenderTarget(this.target);
        renderer.setClearAlpha(0);
        renderer.clear(true, false, false);
        renderer.render(this.scene, this.camera);
        renderer.setClearAlpha(alpha);
        renderer.setRenderTarget(previous);
    }

    dispose(): void {
        this.pressure.map.dispose();
        this.pressure.bed.dispose();
        this.fills.dispose();
        this.marks.dispose();
        this.target.dispose();
    }
}
