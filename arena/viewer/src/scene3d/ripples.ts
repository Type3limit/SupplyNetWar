import { ShaderMaterial, type Object3D } from "three";
import { findIndex } from "../frame.js";
import { visibleUnit, type View } from "../renderer.js";
import { groundAt, hash, LEVEL, submerged, type Heights } from "./heights.js";
import type { Ribbons } from "./ribbons.js";
import { Quads } from "./quads.js";

const LAYOUT = { spot: 4, fade: 2, flow: 2, swell: 2 } as const;

const VERTEX = `
attribute vec2 corner;
attribute vec4 spot;
attribute vec2 fade;
attribute vec2 flow;
attribute vec2 swell;
varying vec2 vSwell;
varying vec2 vOffset;
varying vec4 vRipple;
varying vec2 vFlow;
void main(){
    vSwell = swell;
    vOffset = vec2(corner.x, -corner.y) * (swell.x > 0.0 ? 3.6 * spot.z : spot.z + 0.27);
    vRipple = vec4(spot.zw, fade);
    vFlow = flow;
    vec2 p = spot.xy + vOffset;
    gl_Position = projectionMatrix * viewMatrix * vec4(p.x, ${(LEVEL.water + 0.003).toFixed(3)}, p.y, 1.0);
}`;

const FRAGMENT = `
varying vec2 vOffset;
varying vec4 vRipple;
varying vec2 vFlow;
varying vec2 vSwell;
float froth(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f*f*(3.0 - 2.0*f);
    vec4 cell = dot(i, vec2(1.0, 57.0)) + vec4(0.0, 1.0, 57.0, 58.0);
    vec4 n = fract(sin(cell) * 12797.71);
    return mix(mix(n.x, n.y, f.x), mix(n.z, n.w, f.x), f.y);
}
vec4 bowWave() {
    vec2 p = vOffset / vRipple.x;
    float x = dot(vFlow, p);
    float y = dot(vec2(-vFlow.y, vFlow.x), p);
    float t = vSwell.y + 2.3 * x;
    float behind = max(0.0, -x);
    float shape = length(vec2(0.89 * max(x, 0.0), y)) - 1.0 - behind * (0.25 + 0.15 * vSwell.x);
    float wave = sin(7.2 * y + t) + 0.67 * sin(9.3 * x - t + 1.8 * y) + 0.53 * sin(14.9 * y + 12.1 * x + t);
    vec2 drift = p + vec2(vSwell.y * 0.19, 0.017 * sin(t));
    float eddy = froth(drift * 3.51);
    float bubbles = froth(drift * 11.72);
    float churn = 0.62 * eddy + 0.38 * bubbles;
    float d = shape + 0.071 * wave + 0.44 * (churn - 0.5);
    float width = 0.152 + 0.062 * behind + 0.34 * fwidth(d);
    float crest = 1.0 - smoothstep(0.0, width, abs(d));
    float trough = 1.0 - smoothstep(0.0, 1.42 * width, abs(d + 0.213));
    float tail = (1.0 - smoothstep(0.0, 0.37, abs(d - 0.48))) * smoothstep(0.0, 1.34, behind);
    float flecks = smoothstep(0.57, 0.87, bubbles + 0.123 * wave) * (1.0 - smoothstep(0.12, 0.81, abs(shape)));
    float foam = max(crest * (0.58 + 0.15 * wave) + tail * 0.23, flecks * 0.83);
    foam *= 0.26 + 0.89 * smoothstep(0.21, 0.77, churn);
    vec3 tint = mix(vec3(0.022, 0.049, 0.058), vec3(0.89, 0.96, 1.0), smoothstep(0.0, 0.58, foam));
    float fade = 1.0 - smoothstep(0.02, 3.31, behind);
    return vec4(tint, vRipple.z * fade * max(foam, trough * 0.46));
}
void main() {
    if (vSwell.x > 0.0) {
        gl_FragColor = bowWave();
        return;
    }
    float angle = atan(vOffset.y, vOffset.x + 0.0001);
    float phase = vRipple.w;
    float wave = sin(angle * 9.0 + phase) + 0.56 * sin(17.0 * angle - phase) + 0.24 * sin(27.0 * angle + phase);
    float d = length(vOffset) - vRipple.x + 0.023 * wave;
    float width = vRipple.y + fwidth(d) * 0.5;
    float foam = 1.0 - smoothstep(0.0, width, abs(d));
    float trough = 1.0 - smoothstep(0.0, width * 1.42, abs(d + 0.063));
    float cosTheta = dot(vFlow, vOffset) / max(0.001, length(vOffset));
    float light = (0.54 + 0.22 * wave) * (1.0 - 0.92 * smoothstep(0.15, 0.86, cosTheta));
    vec3 color = mix(vec3(0.025, 0.044, 0.038), vec3(0.71, 0.78, 0.73), foam);
    gl_FragColor = vec4(color, vRipple.z * light * max(foam, 0.64 * trough));
}`;

export class Ripples extends Quads<typeof LAYOUT> {
    constructor(parent: Object3D) {
        const material = new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false });
        super(LAYOUT, material, parent, 64);
        this.mesh.renderOrder = 2;
    }

    add(x: number, z: number, radius: number, width: number, strength: number): number {
        const slot = this.slot();
        this.put("spot", slot, x, z, radius, width);
        this.put("fade", slot, strength, x + z + radius * 0.76);
        this.put("flow", slot, 0, 0);
        this.put("swell", slot, 0, 0);
        return slot;
    }
}

const GLINT = [0.89, 0.947, 0.982] as const;
const SPLASH_GRAVITY = 9.8;
const INTERVAL = 4;

export class Wakes {
    constructor(private readonly ripples: Ripples, private readonly drops: Ribbons) {}

    bow(view: View, i: number, heights: Heights, radius: number): void {
        const { scene, next, units, perspective, alpha } = view;
        const { cell } = scene.map;
        const x = units.x[i]! / cell;
        const z = units.y[i]! / cell;
        if (!submerged(heights, x, z)) return;
        const depth = LEVEL.water - groundAt(heights, x, z);
        if (depth < 0.018 || !visibleUnit(next.units, i, scene, perspective)) return;
        const id = next.units.id[i]!;
        let dx = 0;
        let dz = 0;
        let px = next.units.x[i]!;
        let pz = next.units.y[i]!;
        for (let k = 1; k <= 3; k++) {
            const past = view.frame(view.tick - k)?.units;
            const j = past ? findIndex(past.id, past.rows, id) : -1;
            if (!past || j < 0 || !visibleUnit(past, j, scene, perspective)) return;
            const weight = k === 1 ? alpha : k === 2 ? 1 : 1 - alpha;
            dx += weight * (px - past.x[j]!);
            dz += weight * (pz - past.y[j]!);
            px = past.x[j]!;
            pz = past.y[j]!;
        }
        const length = Math.hypot(dx, dz);
        const speed = length * scene.ticksPerSecond / (2 * cell);
        if (speed < 0.19) return;
        const flow = Math.min(1, (speed - 0.19) / 3.5);
        const strength = Math.min(1, (depth - 0.018) * 6.2) * Math.sqrt(flow);
        const width = radius * (0.82 + 0.31 * Math.min(1, depth * 2.1));
        const slot = this.ripples.add(x, z, width, 0, strength * 0.71);
        this.ripples.put("flow", slot, dx / length, dz / length);
        this.ripples.put("swell", slot, flow, 6.28 * hash(id, 881) + view.time * (5.1 + 2.64 * hash(id, 842)) / scene.ticksPerSecond);
    }

    contact(heights: Heights, x: number, z: number, vx: number, vz: number, radius: number, age: number, seed: number, close: boolean): void {
        const speed = Math.hypot(vx, vz);
        const life = 0.71 + 0.48 * radius;
        if (age < 0 || age >= life || speed < 0.26 || !submerged(heights, x, z)) return;
        const depth = LEVEL.water - groundAt(heights, x, z);
        if (depth < 0.008) return;
        const flow = Math.min(1, (speed - 0.26) / 3.9) * Math.min(1, depth * 11);
        const t = age / life;
        const energy = (1 - t) ** 1.4 * Math.min(1, age * 31) * flow;
        const distance = radius * 0.64 + (0.82 + 0.86 * radius) * age;
        const dx = vx / speed;
        const dz = vz / speed;
        const slot = this.ripples.add(x, z, distance, 0.022 + radius * 0.036 + 0.018 * t, energy * 0.89);
        this.ripples.put("flow", slot, dx, dz);
        if (!close || age > 0.61) return;
        const amount = Math.min(1, 0.46 + speed * 0.09);
        const count = radius > 0.3 ? 14 : 8;
        for (let i = 0; i < count; i++) {
            const value = hash(seed, i + 231);
            const elapsed = age - 0.056 * value;
            if (elapsed <= 0) continue;
            const side = (i % 2 ? 1 : -1) * (0.38 + hash(seed, i + 421) * 0.96);
            const up = (0.66 + 1.31 * hash(seed, i + 720)) * amount;
            const forward = (value - 0.63) * 1.31;
            const u = (dx * forward - dz * side) * amount;
            const v = (dz * forward + dx * side) * amount;
            const landing = up * 2 / SPLASH_GRAVITY;
            if (elapsed >= landing) {
                const settle = elapsed - landing;
                if (i > 2 || settle > 0.15) continue;
                const px = x + u * landing;
                const pz = z + v * landing;
                if (submerged(heights, px, pz) && groundAt(heights, px, pz) < LEVEL.water) {
                    this.ripples.add(px, pz, 0.012 + 0.63 * settle, 0.013, flow * 0.61 * (1 - settle / 0.15));
                }
                continue;
            }
            const s = Math.max(0, elapsed - 0.013 - value * 0.014);
            const y0 = LEVEL.water + s * (up - s * SPLASH_GRAVITY * 0.5);
            const y1 = LEVEL.water + elapsed * (up - elapsed * SPLASH_GRAVITY * 0.5);
            this.drops.add(x + u * s, y0, z + v * s, x + u * elapsed, y1, z + v * elapsed,
                0.006 + 0.012 * value, 0.68, GLINT, flow * (0.87 - 0.31 * elapsed / landing));
        }
    }

    trail(view: View, heights: Heights, id: number, radius: number, close: boolean): void {
        const { scene, time, perspective } = view;
        const { cell } = scene.map;
        const span = scene.ticksPerSecond;
        const step = perspective === 0 ? INTERVAL : 1;
        const first = Math.floor((time + id % step) / step) * step - id % step;
        let x = 0;
        let z = 0;
        let tick = -1;
        for (let k = first; k >= 0 && time - k < span * 1.25 + INTERVAL; k -= step) {
            const u = view.frame(k)?.units;
            if (!u) break;
            const i = findIndex(u.id, u.rows, id);
            if (i < 0 || !visibleUnit(u, i, scene, perspective)) break;
            if ((k + id) % INTERVAL !== 0) continue;
            const tx = u.x[i]! / cell;
            const tz = u.y[i]! / cell;
            if (tick >= 0 && (x !== tx || z !== tz)) {
                const scale = span / (tick - k);
                this.contact(heights, x, z, (x - tx) * scale, (z - tz) * scale, radius, (time - tick) / span, id + tick, close);
            }
            x = tx;
            z = tz;
            tick = k;
        }
    }
}
