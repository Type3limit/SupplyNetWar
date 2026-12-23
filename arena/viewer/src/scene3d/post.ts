import { type DataTexture, DepthTexture, HalfFloatType, Matrix4, Vector3, Vector4, type DirectionalLight, ShaderMaterial, UnsignedIntType, Vector2, WebGLRenderTarget, type Object3D, type PerspectiveCamera, type WebGLRenderer } from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { Bloom, SCREEN } from "./bloom.js";
import { Aerosol, COMPOSE } from "./aerosol.js";

import type { GroundUniforms } from "./ground.js";
import { REFLECTION_GLSL } from "./water.js";

const MAX_HOT = 4;

const DEPTH = `
uniform sampler2D depthMap;
uniform vec2 pixel;
uniform vec2 clipPlanes;
uniform float focal;
varying vec2 vUv;
float depthAt(vec2 uv) {
    float d = texture2D(depthMap, uv).r;
    return clipPlanes.x * clipPlanes.y / mix(clipPlanes.y, clipPlanes.x, d);
}
`;

const OCCLUSION = `${DEPTH}
uniform highp sampler2DShadow sunDepth;
uniform mat4 lightFromEye;
uniform vec2 viewSpan;
uniform float focus;
uniform vec3 sunlight;
uniform vec4 hot[${MAX_HOT}];
uniform int hotCount;
uniform sampler2D grainMap;
uniform float time;
float distortion(float depth) {
    if (focus <= 0.0 || hotCount == 0) return 0.0;
    vec2 ray = (2.0 * vUv - 1.0) * viewSpan;
    float bend = 0.0;
    for (int i = 0; i < ${MAX_HOT}; i++) {
        if (i >= hotCount) break;
        vec4 jet = hot[i];
        vec2 q = (ray - jet.xy) / jet.z;
        float d = dot(q, q * vec2(1.0, 0.49));
        if (d >= 1.0 || depth < jet.w * (1.0 - 0.71 * jet.z)) continue;
        float energy = smoothstep(0.021, 0.14, jet.z);
        float mask = (1.0 - smoothstep(0.25, 1.0, d)) * smoothstep(-1.0, -0.26, q.y);
        vec2 flow = q * vec2(0.171, 0.107) - time * vec2(0.023, 0.226);
        vec2 air = textureLod(grainMap, flow, 0.7).rg - 0.5;
        bend += mask * energy * dot(air, vec2(1.93, 0.98));
    }
    return clamp(bend, -1.0, 1.0);
}
float shafts(float depth, float jitter) {
    if (focus <= 0.0 || focus >= 112.0) return 0.0;
    vec3 ray = vec3((vUv * 2.0 - 1.0) * viewSpan, -1.0);
    float forward = max(0.0, dot(normalize(ray), sunlight));
    float reach = min(depth, 1.81 * focus + 4.0);
    vec3 stepRay = mat3(lightFromEye) * ray * (reach * 0.125);
    vec3 uvz = lightFromEye[3].xyz + stepRay * jitter;
    float beam = 0.0;
    for (int j = 0; j < 8; j++) {
        vec3 margin = abs(uvz - 0.5);
        float gate = 1.0 - smoothstep(0.409, 0.499, max(margin.x, max(margin.y, margin.z)));
        float sun = texture(sunDepth, uvz);
        beam += (sun - 0.73) * gate;
        uvz += stepRay;
    }
    float fade = (1.0 - smoothstep(52.0, 112.0, focus)) * (1.0 - exp(-0.047 * reach));
    return (beam * 0.125 + 0.105) * fade * (0.22 + 1.29 * pow(forward, 4.0));
}
float horizon(float drop, float reach) {
    float facing = drop * inversesqrt(drop * drop + reach * reach);
    float fade = 1.0 - smoothstep(1.5, 5.5, abs(drop) / reach);
    return facing * fade;
}
float occlusion(float depth, float jitter) {
    vec2 delta = vec2(cos(jitter), sin(jitter));
    float extent = clamp(0.85 * focal / depth, 3.0, 43.0);
    float sum = 0.0;
    for (int i = 0; i < 8; i++) {
        float u = (float(i) + 0.5) / 8.0;
        float rad = 1.4 + extent * u * u;
        float reach = depth * rad / focal;
        vec2 stepUV = delta * (pixel * rad);
        float a = depth - depthAt(vUv + stepUV);
        float b = depth - depthAt(vUv - stepUV);
        float f = horizon(a, reach) + horizon(b, reach);
        sum += max(0.0, f - 0.115);
        delta = mat2(0.362358, 0.932039, -0.932039, 0.362358) * delta;
    }
    return clamp(sum / 8.0, 0.0, 0.66);
}
void main() {
    float depth = depthAt(vUv);
    float noise = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    gl_FragColor = vec4(occlusion(depth, noise * 2.40), depth, shafts(depth, noise), distortion(depth));
}`;

const FINISH = `${DEPTH}
${COMPOSE}
uniform sampler2D radiance;
uniform sampler2D ambient;
uniform float focus;
${REFLECTION_GLSL}
vec3 lensColor(vec3 center, float depth) {
    float coc = abs(1.0 - focus / depth);
    float strength = smoothstep(0.24, 0.91, coc);
    if (strength < 0.01) return center;
    float radius = min(4.7, 0.00145 * focal) * strength;
    vec3 sum = center;
    float total = 1.0;
    vec2 direction = vec2(1.0, 0.0);
    for (int i = 0; i < 8; i++) {
        vec2 uv = vUv + direction * pixel * (radius * sqrt(0.19 + 0.115 * float(i)));
        float z = texture2D(ambient, uv).g;
        float weight = smoothstep(0.78, 0.98, z / depth);
        sum += texture2D(image, uv).rgb * weight;
        total += weight;
        direction = mat2(-0.73737, 0.67549, -0.67549, -0.73737) * direction;
    }
    return mix(center, sum / total, strength);
}
// Why: 烟的光线步进用逐像素抖动代替分层，3×3 均值正好抵消这种抖动图案，四次线性采样即可取全九个像素。
vec4 fogAt(vec2 uv) {
    vec2 texel = 1.0 / vec2(textureSize(clouds, 0));
    return (4.0 * texture2D(clouds, uv - 0.5 * texel) + 2.0 * texture2D(clouds, uv + vec2(1.0, -0.5) * texel) +
        2.0 * texture2D(clouds, uv + vec2(-0.5, 1.0) * texel) + texture2D(clouds, uv + texel)) / 9.0;
}
void main() {
    vec3 color = texture2D(image, vUv).rgb;
    vec2 st = vUv;
    float depth = depthAt(vUv);
    float noise = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float ao = 0.0;
    float scattering = 0.0;
    float warp = 0.0;
    float total = 0.0;
    for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
            vec2 offset = vec2(x, y);
            vec4 sampleAO = texture2D(ambient, vUv + pixel * 1.75 * offset);
            float diff = (sampleAO.g - depth) * (focal / depth);
            float weight = 1.0 / (1.0 + dot(offset, offset) * 0.65 + diff * diff * 0.07);
            ao += sampleAO.r * weight;
            scattering += sampleAO.b * weight;
            warp += sampleAO.a * weight;
            total += weight;
        }
    }
    ao /= max(total, 1e-4);
    if (focus > 0.0) {
        if (abs(warp) > 0.004) {
            vec2 shifted = vUv + vec2(1.0, 0.37) * pixel * (0.00374 * focal * warp / total);
            float continuity = 1.0 - smoothstep(0.037, 0.18, abs(depthAt(shifted) / depth - 1.0));
            st = mix(vUv, shifted, continuity);
            color = texture2D(image, st).rgb;
        }
        color = lensColor(color, depth);
        color = reflectBank(color, depth);
        scattering = max(-0.08, scattering / max(total, 1e-4));
        ao *= 1.0 - 0.96 * smoothstep(1.72, 4.55, depth / focus);
        color = max(vec3(0.0), color + vec3(0.196, 0.134, 0.079) * scattering);
    }
    color *= 1.0 - min(0.64, 1.54 * ao / (1.0 + dot(color, vec3(0.4))));
    if (hazy) {
        vec4 fog = fogAt(st);
        color = color * (1.0 - fog.a) + fog.rgb;
    }
    vec3 halo = texture2D(radiance, st).rgb;
    color += halo * (focus > 0.0 ? 0.47 : 0.33);
    vec2 screen = 2.0 * vUv - 1.0;
    float vignette = smoothstep(0.22, 2.0, dot(screen, screen));
    color *= 1.0 - (focus > 0.0 ? 0.35 : 0.24) * vignette;
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    vec3 graded = gl_FragColor.rgb;
    float light = dot(graded, vec3(0.2126, 0.7152, 0.0722));
    graded = mix(vec3(light), graded, 0.97);
    graded *= mix(vec3(0.91, 0.995, 1.05), vec3(1.04, 1.0, 0.95), smoothstep(0.06, 0.45, light));
    float sh = 1.0 - smoothstep(0.018, 0.22, light);
    graded *= mix(vec3(1.028, 1.0, 0.969), vec3(0.929, 1.054, 1.123), sh);
    graded = mix(graded, graded * graded * (3.0 - 2.0 * graded), focus > 0.0 ? 0.139 : 0.26);
    graded += vec3(0.004, 0.007, 0.011) * sh;
    gl_FragColor.rgb = max(vec3(0.0), graded * 1.025 - vec3(0.005, 0.003, 0.0));
    #include <colorspace_fragment>
    gl_FragColor.rgb += (noise - 0.5) * 0.005;
}`;

// Why: 浏览器不等待垂直同步时，过长的 GPU 队列会造成成批阻塞。仅上一帧还未完成时才读回四字节，避开整个画布的拷贝。
export class FrameQueue {
    private readonly token = new Uint8Array(4);
    private readonly marker = new WebGLRenderTarget(1, 1, { depthBuffer: false });
    private readonly gl: WebGL2RenderingContext;
    private fence: WebGLSync | null = null;
    private last = 0;
    private rapidUntil = 0;
    private shortIntervals = 0;

    constructor(private readonly renderer: WebGLRenderer) {
        this.gl = renderer.getContext() as WebGL2RenderingContext;
    }

    begin(now: number): void {
        const { gl, fence } = this;
        const interval = now - this.last;
        // Why: 同步播放偶尔连续补帧，过早启用 GPU 读回会阻塞主线程。
        this.shortIntervals = this.last > 0 && interval < 1000 / 90 ? this.shortIntervals + 1 : 0;
        if (this.shortIntervals >= 3 || (now < this.rapidUntil && interval < 14)) this.rapidUntil = now + 1000;
        this.last = now;
        if (!fence) return;
        if (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
            this.renderer.initRenderTarget(this.marker);
            this.renderer.readRenderTargetPixels(this.marker, 0, 0, 1, 1, this.token);
        }
        gl.deleteSync(fence);
        this.fence = null;
    }

    end(): void {
        if (this.last >= this.rapidUntil) return;
        this.fence = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        this.gl.flush();
    }

    dispose(): void {
        this.gl.deleteSync(this.fence);
        this.marker.dispose();
    }
}

export class Post {
    private readonly depth = new DepthTexture(1, 1, UnsignedIntType);
    private readonly target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4, depthTexture: this.depth });
    readonly air = new Aerosol();
    private readonly bloom = new Bloom(this.target.texture, this.air);
    private readonly size = new Vector2();
    private readonly minimum = new Vector2(1, 1);
    private readonly ambient = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
    private readonly params = {
        image: { value: this.target.texture },
        clouds: { value: this.air.buffer.texture },
        hazy: this.air.hazy,
        radiance: { value: this.bloom.texture },
        grainMap: { value: null as DataTexture | null },
        eyeToWorld: { value: new Matrix4() },
        time: { value: 0 },
        hot: { value: Array.from({ length: MAX_HOT }, () => new Vector4()) },
        hotCount: { value: 0 },
        depthMap: { value: this.depth },
        sunDepth: { value: null as DepthTexture | null },
        lightFromEye: { value: new Matrix4() },
        viewSpan: { value: new Vector2() },
        sunlight: { value: new Vector3() },
        pixel: { value: new Vector2() },
        clipPlanes: { value: new Vector2() },
        focal: { value: 1 },
        focus: { value: 0 },
        ambient: { value: this.ambient.texture },
    };
    private readonly occlusion = new ShaderMaterial({ vertexShader: SCREEN, fragmentShader: OCCLUSION, uniforms: this.params, depthTest: false, depthWrite: false, toneMapped: false });
    private readonly grade = new ShaderMaterial({ vertexShader: SCREEN, fragmentShader: FINISH, uniforms: this.params, depthTest: false, depthWrite: false });
    private readonly output = new FullScreenQuad(this.grade);

    clearHeat(): void {
        this.params.hotCount.value = 0;
    }

    heat(camera: PerspectiveCamera, x: number, y: number, z: number, radius: number): void {
        const view = camera.matrixWorldInverse.elements;
        const dx = view[0] * x + view[4] * y + view[8] * z + view[12];
        const dy = view[1] * x + view[5] * y + view[9] * z + view[13];
        const depth = -(view[2] * x + view[6] * y + view[10] * z + view[14]);
        const proj = camera.projectionMatrix.elements;
        if (depth <= camera.near || radius < depth * 0.021) return;
        if (Math.abs(dx) > depth / proj[0] + radius || Math.abs(dy) > depth / proj[5] + 1.5 * radius) return;
        const { hot, hotCount } = this.params;
        let slot = hotCount.value;
        if (slot === MAX_HOT) {
            slot = 0;
            for (let i = 1; i < MAX_HOT; i++) if (hot.value[i]!.z < hot.value[slot]!.z) slot = i;
            if (hot.value[slot]!.z >= radius / depth) return;
        } else {
            hotCount.value++;
        }
        hot.value[slot]!.set(dx / depth, dy / depth, radius / depth, depth);
    }

    render(renderer: WebGLRenderer, world: Object3D, overlay: Object3D, camera: PerspectiveCamera, bloom: boolean, focus: number, sun: DirectionalLight, ground: GroundUniforms, scale: number): void {
        if (bloom) {
            renderer.getDrawingBufferSize(this.size);
            if (scale < 1) this.size.multiplyScalar(scale).round().max(this.minimum);
            if (this.target.width !== this.size.x || this.target.height !== this.size.y) {
                this.target.setSize(this.size.x, this.size.y);
                this.bloom.resize(this.size.x, this.size.y);
                this.ambient.setSize(Math.ceil(this.size.x / 2), Math.ceil(this.size.y / 2));
                this.params.pixel.value.set(1 / this.size.x, 1 / this.size.y);
            }
            this.params.focus.value = focus;
            this.params.eyeToWorld.value.copy(camera.matrixWorld);
            this.params.time.value = ground.time.value;
            this.params.grainMap.value = ground.grainMap.value;
            this.params.clipPlanes.value.set(camera.near, camera.far);
            this.params.focal.value = this.size.y * camera.projectionMatrix.elements[5]! * 0.5;
            renderer.setRenderTarget(this.target);
            renderer.render(world, camera);
            this.params.sunDepth.value = sun.shadow.map?.depthTexture ?? null;
            this.params.lightFromEye.value.multiplyMatrices(sun.shadow.matrix, camera.matrixWorld);
            this.params.viewSpan.value.set(1 / camera.projectionMatrix.elements[0], 1 / camera.projectionMatrix.elements[5]);
            this.params.sunlight.value.subVectors(sun.position, sun.target.position).transformDirection(camera.matrixWorldInverse);
            this.air.renderClouds(renderer, camera, this.depth, this.size);
            this.bloom.render(renderer, focus > 0);
            renderer.setRenderTarget(this.ambient);
            this.output.material = this.occlusion;
            this.output.render(renderer);
            renderer.setRenderTarget(null);
            this.output.material = this.grade;
            this.output.render(renderer);
        } else {
            renderer.setRenderTarget(null);
            renderer.render(world, camera);
            this.air.renderClouds(renderer, camera, null, this.size);
        }
        renderer.autoClear = false;
        renderer.render(overlay, camera);
        renderer.autoClear = true;
    }

    dispose(): void {
        this.target.dispose();
        this.bloom.dispose();
        this.air.buffer.dispose();
        this.ambient.dispose();
        this.occlusion.dispose();
        this.grade.dispose();
        this.output.dispose();
    }
}
