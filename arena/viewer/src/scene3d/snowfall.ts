import { BufferAttribute, BufferGeometry, Points, ShaderMaterial } from "three";
import type { GroundUniforms } from "./ground.js";
import { hash } from "./heights.js";

const COUNT = 16500;
const REACH = 97;

const VERTEX = `
uniform float time;
uniform float range;
uniform float focal;
attribute vec2 variation;
varying vec2 flake;
void main() {
    float drift = time * (0.42 + variation.y * 0.49);
    float phase = position.x + position.y + drift * 2.46;
    vec3 wind = vec3(0.49 * time + sin(phase) * 0.193, -drift * 1.35, -0.24 * time + cos(phase * 0.83) * 0.125);
    vec3 offset = mod(position - cameraPosition + wind + 22.0, 44.0) - 22.0;
    vec3 eye = mat3(viewMatrix) * offset;
    float depth = max(0.6, -eye.z);
    float far = 1.0 - smoothstep(12.0, 21.93, length(offset));
    float fog = 1.0 - smoothstep(33.0, ${REACH.toFixed(1)}, range);
    float blur = 1.0 - smoothstep(1.1, 8.0, depth);
    float size = 0.013 + 0.027 * variation.x * variation.x;
    gl_PointSize = clamp(focal * (size + 0.012 * blur) / depth, 1.4, 46.0);
    float glint = 0.76 + 0.24 * sin(phase * 1.31);
    flake = vec2((0.27 + 0.54 * variation.x) * glint * far * fog * (1.0 - 0.64 * blur) * smoothstep(0.62, 1.89, depth), blur);
    gl_Position = projectionMatrix * vec4(eye, 1.0);
}`;

const FRAGMENT = `
varying vec2 flake;
void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float d = dot(p, p);
    float edge = 1.0 - smoothstep(0.051, 0.99, d);
    float weight = mix(edge * (1.0 - 0.49 * d), edge, flake.y);
    gl_FragColor = vec4(vec3(1.34, 1.51, 1.74), weight * flake.x);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`;

export class Snowfall {
    readonly mesh: Points<BufferGeometry, ShaderMaterial>;
    private readonly focal = { value: 1 };

    constructor(uniforms: GroundUniforms) {
        const geometry = new BufferGeometry();
        const position = Float32Array.from({ length: COUNT * 3 }, (_, i) => 44 * hash(i, 638));
        const variation = Float32Array.from({ length: COUNT * 2 }, (_, i) => hash(i, 975));
        geometry.setAttribute("position", new BufferAttribute(position, 3));
        geometry.setAttribute("variation", new BufferAttribute(variation, 2));
        const material = new ShaderMaterial({
            uniforms: { time: uniforms.time, range: uniforms.range, focal: this.focal },
            vertexShader: VERTEX,
            fragmentShader: FRAGMENT,
            transparent: true,
            depthWrite: false,
        });
        this.mesh = new Points(geometry, material);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 8;
    }

    update(focal: number, range: number, detail: boolean): void {
        this.focal.value = focal;
        this.mesh.visible = detail && range < REACH;
    }

    dispose(): void {
        this.mesh.geometry.dispose();
        this.mesh.material.dispose();
    }
}
