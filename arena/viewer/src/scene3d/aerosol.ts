import { Color, HalfFloatType, Scene, Vector2, WebGLRenderTarget, type DepthTexture, type PerspectiveCamera, type WebGLRenderer } from "three";
import { SUN } from "./ground.js";

export const SOFT_DEPTH = `
uniform sampler2D solidDepth;
uniform vec2 fogPixel;
uniform vec2 fogClip;
uniform bool soft;
float clearanceAtPixel() {
    if (!soft) return 1e5;
    float d = texture2D(solidDepth, gl_FragCoord.xy * fogPixel).r;
    float surface = fogClip.x * fogClip.y / mix(fogClip.y, fogClip.x, d);
    return surface - 1.0 / gl_FragCoord.w;
}
`;

export const COMPOSE = `
uniform sampler2D image;
uniform sampler2D clouds;
uniform bool hazy;
vec3 sceneAt(vec2 uv) {
    vec3 solid = texture2D(image, uv).rgb;
    if (!hazy) return solid;
    vec4 fog = texture2D(clouds, uv);
    return solid * (1.0 - fog.a) + fog.rgb;
}`;

export class Aerosol extends Scene {
    readonly buffer = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
    readonly softDepth = {
        solidDepth: { value: null as DepthTexture | null },
        fogPixel: { value: new Vector2() },
        fogClip: { value: new Vector2() },
        soft: { value: false },
    };
    readonly daylight = { sunWorld: { value: SUN }, sunTone: { value: new Color() }, skyTone: { value: new Color() } };
    readonly hazy = { value: false };

    // Why: 浓烟多层重叠，软边只需一次采样，静态场景保留原分辨率和 4 倍多重采样。
    renderClouds(renderer: WebGLRenderer, camera: PerspectiveCamera, depth: DepthTexture | null, size: Vector2): void {
        this.hazy.value = this.children.some(mesh => mesh.visible);
        if (!this.hazy.value) return;
        this.softDepth.solidDepth.value = depth;
        this.softDepth.soft.value = depth !== null;
        if (!depth) {
            renderer.autoClear = false;
            renderer.render(this, camera);
            renderer.autoClear = true;
            return;
        }
        const scale = Math.min(1, 1080 / size.y, 1920 / size.x);
        this.buffer.setSize(Math.ceil(size.x * scale), Math.ceil(size.y * scale));
        this.softDepth.fogPixel.value.set(1 / this.buffer.width, 1 / this.buffer.height);
        this.softDepth.fogClip.value.set(camera.near, camera.far);
        const alpha = renderer.getClearAlpha();
        renderer.setRenderTarget(this.buffer);
        renderer.setClearAlpha(0);
        renderer.render(this, camera);
        renderer.setClearAlpha(alpha);
    }
}
