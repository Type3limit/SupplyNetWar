import { HalfFloatType, ShaderMaterial, Vector2, WebGLRenderTarget, type Texture, type WebGLRenderer } from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { COMPOSE, type Aerosol } from "./aerosol.js";

export const SCREEN = `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const BRIGHT = `
varying vec2 vUv;
${COMPOSE}
void main() {
    vec3 c = clamp(sceneAt(vUv), 0.0, 15.0);
    float peak = max(c.r, max(c.g, c.b));
    float y = max(0.57 * peak, dot(c, vec3(0.28, 0.61, 0.11)));
    float power = max(y - 1.0, 0.32 * smoothstep(0.61, 1.43, y));
    gl_FragColor = vec4(c * (power / max(0.01, y)), 1.0);
}`;

const BLUR = `
uniform sampler2D shine;
uniform vec2 stepUV;
varying vec2 vUv;
vec3 box(vec2 radius) {
    vec2 flip = vec2(-radius.x, radius.y);
    return 0.25 * (texture2D(shine, vUv + radius).rgb + texture2D(shine, vUv - radius).rgb +
        texture2D(shine, vUv + flip).rgb + texture2D(shine, vUv - flip).rgb);
}`;

const REDUCE = `${BLUR}
void main() {
    gl_FragColor = vec4(0.5 * (box(stepUV * 1.25) + texture2D(shine, vUv).rgb), 1.0);
}`;

const EXPAND = `${BLUR}
uniform sampler2D sharp;
uniform bool streak;
void main() {
    vec3 glow = box(stepUV * 0.71);
    vec3 detail = texture2D(sharp, vUv).rgb;
    vec3 color = mix(detail, glow, 0.747);
    if (streak) {
        vec3 haze = vec3(0.0);
        for (int i = 1; i <= 6; i++) {
            float u = float(i) / 6.0;
            vec2 d = vec2(stepUV.x * (1.25 + 10.2 * u * u), 0.0);
            vec3 pair = texture2D(shine, vUv - d).rgb + texture2D(shine, vUv + d).rgb;
            haze += pair * (1.0 - 0.89 * u);
        }
        color += haze * vec3(0.042, 0.034, 0.026);
    }
    gl_FragColor = vec4(color, 1.0);
}`;

const buffer = (): WebGLRenderTarget => new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });

export class Bloom {
    private readonly levels = Array.from({ length: 6 }, buffer);
    private readonly merged = Array.from({ length: 5 }, buffer);
    private readonly params = {
        shine: { value: null as Texture | null },
        sharp: { value: null as Texture | null },
        stepUV: { value: new Vector2() },
        streak: { value: false },
    };
    private readonly bright: ShaderMaterial;
    private readonly down: ShaderMaterial;
    private readonly up: ShaderMaterial;
    private readonly quad: FullScreenQuad;

    constructor(source: Texture, mist: Aerosol) {
        const config = { vertexShader: SCREEN, depthTest: false, depthWrite: false, toneMapped: false };
        const inputs = { image: { value: source }, clouds: { value: mist.buffer.texture }, hazy: mist.hazy };
        this.bright = new ShaderMaterial({ ...config, uniforms: inputs, fragmentShader: BRIGHT });
        this.down = new ShaderMaterial({ ...config, uniforms: this.params, fragmentShader: REDUCE });
        this.up = new ShaderMaterial({ ...config, uniforms: this.params, fragmentShader: EXPAND });
        this.quad = new FullScreenQuad(this.bright);
    }

    get texture(): Texture {
        return this.merged[0]!.texture;
    }

    resize(width: number, height: number): void {
        for (let i = 0; i < this.levels.length; i++) {
            width = Math.ceil(width * 0.5);
            height = Math.ceil(height * 0.5);
            this.levels[i]!.setSize(width, height);
            this.merged[i]?.setSize(width, height);
        }
    }

    private pass(renderer: WebGLRenderer, target: WebGLRenderTarget, material: ShaderMaterial, source: WebGLRenderTarget): void {
        this.params.shine.value = source.texture;
        this.params.stepUV.value.set(1 / source.width, 1 / source.height);
        renderer.setRenderTarget(target);
        this.quad.material = material;
        this.quad.render(renderer);
    }

    render(renderer: WebGLRenderer, cinematic: boolean): void {
        const { levels, merged } = this;
        this.quad.material = this.bright;
        renderer.setRenderTarget(levels[0]!);
        this.quad.render(renderer);
        for (let i = 1; i < levels.length; i++) this.pass(renderer, levels[i]!, this.down, levels[i - 1]!);
        for (let i = merged.length - 1; i >= 0; i--) {
            this.params.sharp.value = levels[i]!.texture;
            this.params.streak.value = cinematic && (i === 1 || i === 3);
            this.pass(renderer, merged[i]!, this.up, merged[i + 1] ?? levels[i + 1]!);
        }
    }

    dispose(): void {
        for (const layer of [...this.levels, ...this.merged]) layer.dispose();
        for (const material of [this.bright, this.up, this.down]) material.dispose();
        this.quad.dispose();
    }
}
