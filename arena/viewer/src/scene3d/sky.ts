import { BackSide, Color, Mesh, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, Vector3, type PerspectiveCamera, type WebGLRenderer, type WebGLRenderTarget } from "three";

export const HORIZON = 0xa1b0bf;
const ZENITH = 0x285288;

// Why: 天空的颜色只由方向和显示时刻决定：地平线是和雾相同的灰蓝色，往上变成深蓝，太阳周围有光晕，云按显示时刻随风飘动；水面的反射也用同一个函数。
export const SKY_GLSL = `
uniform vec3 sunDirection;
uniform vec3 skyHorizon;
uniform vec3 skyZenith;
uniform float skyGloom;
float skyHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
}
float skyNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), u.x), mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec3 skyColor(vec3 direction, float seconds, float clouds) {
    vec3 d = normalize(direction);
    float up = clamp(d.y, 0.0, 1.0);
    vec3 color = mix(skyHorizon, skyZenith, pow(up, 0.55));
    float toward = max(dot(d, sunDirection), 0.0);
    color += vec3(1.0, 0.705, 0.395) * (0.73 * pow(toward, 6.0) + 1.84 * pow(toward, 51.0) + 8.3 * pow(toward, 1290.0)) * (1.0 - skyGloom);
    if (d.y > 0.0) {
        vec2 p = d.xz / (d.y + 0.12) * vec2(2.8, 2.15) + vec2(seconds * 0.008, -seconds * 0.006);
        p += vec2(0.31, 0.44) * skyNoise(p * 1.86);
        float cloud = 0.5 * skyNoise(p) + 0.25 * skyNoise(p * 2.1 + 3.7) + 0.125 * skyNoise(p * 4.3 + 9.1) + 0.0625 * skyNoise(p * 8.7 + 1.3);
        cloud += 0.045 * skyNoise(p * 18.1) + 0.026 * skyNoise(p * 36.2);
        float cover = smoothstep(mix(0.397, 0.17, skyGloom), mix(0.686, 0.55, skyGloom), cloud) * smoothstep(0.004, 0.146, d.y);
        vec3 lit = mix(vec3(0.37, 0.43, 0.51), vec3(1.4, 1.31, 1.16), smoothstep(0.49, 0.78, cloud));
        lit *= 0.76 + 0.5 * (cloud - 0.5);
        lit += vec3(0.82, 0.57, 0.26) * pow(toward, 4.0) * (0.68 + 0.92 * (1.0 - cover)) * (1.0 - skyGloom);
        lit = mix(lit, lit * skyZenith * 5.5 + skyHorizon * 0.36, skyGloom);
        color = mix(color, lit, cover * 0.84 * clouds);
    }
    return color;
}`;

export interface SkyUniforms {
    sunDirection: { value: Vector3 };
    skyHorizon: { value: Color };
    skyZenith: { value: Color };
    skyGloom: { value: number };
    time: { value: number };
}

export function skyUniforms(sun: Vector3, time: { value: number }, winter: boolean): SkyUniforms {
    return { sunDirection: { value: sun.clone() }, skyHorizon: { value: new Color(winter ? 0xc8d5de : HORIZON) }, skyZenith: { value: new Color(winter ? 0x41648c : ZENITH) }, skyGloom: { value: 0 }, time };
}

// Why: 天穹画在最远处、最先画，跟着镜头移动，任何角度看过去地图外面都是天空和远景，没有黑边。
export class Sky {
    readonly mesh: Mesh;

    constructor(uniforms: SkyUniforms) {
        const material = new ShaderMaterial({
            uniforms: { ...uniforms },
            vertexShader: `
varying vec3 vDirection;
void main() {
    vDirection = position;
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = clip.xyww;
}`,
            fragmentShader: `
uniform float time;
varying vec3 vDirection;
${SKY_GLSL}
void main() {
    gl_FragColor = vec4(skyColor(vDirection, time, 1.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`,
            side: BackSide,
            depthWrite: false,
            fog: false,
        });
        this.mesh = new Mesh(new SphereGeometry(1, 32, 16), material);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = -10;
    }

    follow(camera: PerspectiveCamera): void {
        this.mesh.position.copy(camera.position);
        this.mesh.scale.setScalar(camera.far * 0.5);
        this.mesh.updateMatrixWorld();
    }
}

// Why: 造型的金属件按天空反光：开局时把天空画进一张预过滤的环境贴图，太阳固定，天空不随显示时刻变的部分足够用。
export function skyEnvironment(renderer: WebGLRenderer, sky: SkyUniforms): WebGLRenderTarget {
    const scene = new Scene();
    const dome = new Sky(sky);
    scene.add(dome.mesh);
    const generator = new PMREMGenerator(renderer);
    const target = generator.fromScene(scene, 0.02, 0.1, 10);
    generator.dispose();
    dome.mesh.geometry.dispose();
    (dome.mesh.material as ShaderMaterial).dispose();
    return target;
}
