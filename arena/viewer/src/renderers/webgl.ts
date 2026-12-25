import { toScreen, toWorld, type Camera } from "../camera.js";
import { findIndex } from "../frame.js";
import { css, playerColor, type Rgb } from "../palette.js";
import { aimAngle, isLit, OUTAGE, powerOf, type Power } from "../power.js";
import { Pulses, SETTLE_TICKS } from "../pulses.js";
import { DANGER, notices } from "../notices.js";
import { airborneSeconds, eachRecent, pickAt, pointVisible, unitRadius, visibleTo, supplyRadius, type Pick, type Renderer, type View } from "../renderer.js";
import { playerName, rankOf } from "../roles.js";
import { hubRate, objectiveAt, type Scene } from "../scene.js";
import { CODES } from "../schema.js";

const FLOATS = 14;

const SHAPE = { disc: 0, ring: 1, box: 2, line: 3, pointer: 4, bar: 5, polygon: 6, gear: 7 } as const;

// Why: 远景下单位只有几个像素，朝向、状态圈和血条会盖住队伍颜色，只在够大时画；建筑不足 12 个像素宽时按固定尺寸画成图标（《引擎实现说明》8.6）。
const UNIT_DETAIL_PIXELS = 3;
const ICON_HALF_PIXELS = 6;
const DETAIL_HALF_PIXELS = 9;
const RISE_TICKS = 30;
const ENERGY: Rgb = [1, 0.84, 0.36];
const WARNING: Rgb = [1, 0.55, 0.12];
const INK: Rgb = [0.06, 0.07, 0.08];
const WHITE: Rgb = [0.94, 0.95, 0.97];
const DARKENED: Rgb = [0.5, 0.55, 0.7];
const PLANKS: Rgb = [0.5, 0.41, 0.3];
// 没有电也照常起作用的建筑，断了电不变暗。
const UNPOWERED = new Set(["wall", "house", "fort", "supply_station", "watchtower", "bridge", "power_plant", "radar_station"]);

const SPRITE_VERTEX = `#version 300 es
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec2 a_center;
layout(location = 2) in vec2 a_size;
layout(location = 3) in float a_angle;
layout(location = 4) in float a_shape;
layout(location = 5) in vec4 a_color;
layout(location = 6) in vec4 a_param;
uniform vec4 u_view;
uniform float u_pixel;
out vec2 v_local;
out vec2 v_size;
flat out int v_shape;
out vec4 v_color;
out vec4 v_param;
void main() {
    int shape = int(a_shape + 0.5);
    vec2 size = shape <= 1 ? vec2(a_size.x) : a_size;
    float glow = shape == 3 ? a_param.x * size.y * 3.0 : 0.0;
    float outline = (shape == 1 || shape == 6) ? a_param.x : 0.0;
    vec2 extent = size + vec2(2.0 * u_pixel + glow + outline);
    vec2 local = a_corner * extent;
    float c = cos(a_angle);
    float s = sin(a_angle);
    vec2 world = a_center + vec2(local.x * c - local.y * s, local.x * s + local.y * c);
    gl_Position = vec4((world - u_view.xy) * u_view.zw * vec2(1.0, -1.0), 0.0, 1.0);
    v_local = local;
    v_size = size;
    v_shape = shape;
    v_color = a_color;
    v_param = a_param;
}`;

const SPRITE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_local;
in vec2 v_size;
flat in int v_shape;
in vec4 v_color;
in vec4 v_param;
uniform float u_pixel;
uniform float u_premultiply;
out vec4 o_color;
float fill(float d) {
    return 1.0 - smoothstep(-u_pixel, u_pixel, d);
}
float box(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float polygon(vec2 p, float r, float n) {
    float an = 3.1415927 / n;
    vec2 acs = vec2(cos(an), sin(an));
    float bn = mod(atan(p.x, p.y), 2.0 * an) - an;
    p = length(p) * vec2(cos(bn), abs(sin(bn)));
    p -= r * acs;
    p.y += clamp(-p.y, 0.0, r * acs.y);
    return length(p) * sign(p.x);
}
float triangle(vec2 p, vec2 p0, vec2 p1, vec2 p2) {
    vec2 e0 = p1 - p0, e1 = p2 - p1, e2 = p0 - p2;
    vec2 v0 = p - p0, v1 = p - p1, v2 = p - p2;
    vec2 pq0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
    vec2 pq1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
    vec2 pq2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
    float s = sign(e0.x * e2.y - e0.y * e2.x);
    vec2 d = min(min(vec2(dot(pq0, pq0), s * (v0.x * e0.y - v0.y * e0.x)), vec2(dot(pq1, pq1), s * (v1.x * e1.y - v1.y * e1.x))), vec2(dot(pq2, pq2), s * (v2.x * e2.y - v2.y * e2.x)));
    return -sqrt(d.x) * sign(d.y);
}
void main() {
    vec2 p = v_local;
    vec3 color = v_color.rgb;
    float alpha = 0.0;
    if (v_shape == 0) {
        float d = length(p) - v_size.x;
        alpha = fill(d);
        color *= mix(0.55, 1.0, smoothstep(0.0, v_param.x + u_pixel, -d));
    } else if (v_shape == 1) {
        float d = abs(length(p) - v_size.x) - v_param.x * 0.5;
        alpha = fill(d);
        float turn = atan(p.x, -p.y) / 6.2831853 + 0.5;
        alpha *= step(turn, v_param.y);
        if (v_param.z > 0.0) {
            alpha *= step(0.5, fract(turn * v_param.z));
        }
    } else if (v_shape == 2) {
        float d = box(p, v_size, v_param.x);
        alpha = v_param.z > 0.0 ? fill(abs(d + v_param.z * 0.5) - v_param.z * 0.5) : fill(d);
        float level = v_size.y - 2.0 * v_size.y * v_param.y;
        alpha *= step(level, p.y);
    } else if (v_shape == 3) {
        float d = length(vec2(max(abs(p.x) - v_size.x, 0.0), p.y)) - v_size.y;
        float glow = v_param.x > 0.0 ? exp(-max(d, 0.0) / (v_size.y * v_param.x + u_pixel)) * 0.7 : 0.0;
        alpha = max(fill(d), glow);
    } else if (v_shape == 4) {
        float d = triangle(p, vec2(v_size.x, 0.0), vec2(-0.45 * v_size.x, v_size.y), vec2(-0.45 * v_size.x, -v_size.y));
        alpha = fill(d);
    } else if (v_shape == 5) {
        alpha = fill(box(p, v_size, 0.0));
        color = p.x < -v_size.x + 2.0 * v_size.x * v_param.x ? color : vec3(0.06, 0.07, 0.08);
    } else if (v_shape == 6) {
        float d = polygon(p, v_size.x, v_param.y);
        alpha = v_param.x > 0.0 ? fill(abs(d + v_param.x * 0.5) - v_param.x * 0.5) : fill(d);
    } else {
        float r = length(p);
        float wave = smoothstep(-0.35, 0.35, cos(atan(p.y, p.x) * v_param.y));
        alpha = fill(max(r - v_size.x * (0.78 + 0.22 * wave), v_size.x * 0.3 - r));
    }
    float a = v_color.a * alpha;
    o_color = u_premultiply > 0.5 ? vec4(color * a, a) : vec4(color, a);
}`;

const TERRAIN_VERTEX = `#version 300 es
layout(location = 0) in vec2 a_corner;
uniform vec4 u_view;
uniform float u_extent;
out vec2 v_uv;
out vec2 v_world;
void main() {
    vec2 uv = a_corner * 0.5 + 0.5;
    vec2 world = uv * u_extent;
    gl_Position = vec4((world - u_view.xy) * u_view.zw * vec2(1.0, -1.0), 0.0, 1.0);
    v_uv = uv;
    v_world = world;
}`;

const TERRAIN_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_world;
uniform sampler2D u_field;
uniform sampler2D u_relief;
uniform sampler2D u_fog;
uniform float u_fogOn;
uniform float u_fogTexel;
uniform float u_reach;
uniform float u_cell;
out vec4 o_color;
float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float edge(float value) {
    float w = max(fwidth(value), 0.004);
    return smoothstep(0.5 - w, 0.5 + w, value);
}
const vec2 TO_LIGHT = vec2(-0.7071, -0.7071);
void main() {
    vec4 field = texture(u_field, v_uv);
    vec4 relief = texture(u_relief, v_uv);
    vec2 cells = v_world / u_cell;
    float grain = noise(cells / 7.3) * 0.6 + noise(cells / 2.1) * 0.4;
    float high = edge(relief.r);
    vec2 slope = vec2(
        texture(u_relief, v_uv + vec2(u_reach, 0.0)).r - texture(u_relief, v_uv - vec2(u_reach, 0.0)).r,
        texture(u_relief, v_uv + vec2(0.0, u_reach)).r - texture(u_relief, v_uv - vec2(0.0, u_reach)).r);
    vec2 uphill = length(slope) > 0.0001 ? normalize(slope) : vec2(0.0);
    float facing = dot(-uphill, TO_LIGHT);
    float shade = texture(u_relief, v_uv + TO_LIGHT * u_reach * 2.0).r;
    vec3 plateau = vec3(0.2, 0.215, 0.215) * (0.92 + 0.16 * grain);
    vec3 color = vec3(0.095, 0.11, 0.125) * (0.9 + 0.2 * grain);
    color *= 1.0 - 0.45 * smoothstep(0.1, 0.6, shade);
    color = mix(color, plateau, high);
    color = mix(color, vec3(0.19, 0.16, 0.30), edge(field.a) * 0.75);
    color = mix(color, vec3(0.11, 0.33, 0.28) * (0.85 + 0.3 * grain), edge(field.b));
    float steps = smoothstep(0.32, 0.5, abs(fract(dot(cells, uphill) * 1.4) - 0.5));
    vec3 ramp = mix(vec3(0.44, 0.4, 0.3), plateau, smoothstep(0.0, 0.9, relief.r)) * (0.9 + 0.15 * grain) * (1.0 - 0.14 * steps);
    color = mix(color, ramp, edge(relief.b));
    vec3 water = mix(vec3(0.16, 0.38, 0.55), vec3(0.07, 0.21, 0.36), smoothstep(0.5, 0.62, field.g));
    water *= 1.0 - 0.3 * smoothstep(0.1, 0.6, shade) * (1.0 - high);
    color = mix(color, water, edge(field.g));
    vec3 shallow = mix(water, vec3(0.42, 0.4, 0.31), 0.72) * (0.92 + 0.16 * grain);
    color = mix(color, shallow, edge(relief.a));
    vec3 rock = mix(vec3(0.46, 0.47, 0.50), vec3(0.25, 0.26, 0.29), smoothstep(0.5, 0.92, field.r)) * (0.9 + 0.2 * grain);
    vec3 cliff = vec3(0.46, 0.38, 0.28) * (0.78 + 0.42 * facing) * (0.9 + 0.2 * grain);
    rock = mix(rock, cliff, smoothstep(0.3, 0.7, relief.g));
    color = mix(color, rock, edge(field.r));
    float rim = 1.0 - smoothstep(0.0, 1.5, abs(relief.r - 0.5) / max(fwidth(relief.r), 0.0001));
    color = mix(color, vec3(0.62, 0.56, 0.44), rim * 0.75 * smoothstep(0.05, 0.3, relief.g));
    if (u_fogOn > 0.5) {
        float fog = 0.0;
        for (int dy = -1; dy <= 1; dy++) {
            for (int dx = -1; dx <= 1; dx++) {
                fog += texture(u_fog, v_uv + vec2(float(dx), float(dy)) * u_fogTexel).r;
            }
        }
        color *= 0.14 + 0.86 * fog / 9.0;
    }
    o_color = vec4(color, 1.0);
}`;

class Batch {
    data = new Float32Array(FLOATS * 2048);
    count = 0;

    push(x: number, y: number, sx: number, sy: number, angle: number, shape: number, color: Rgb, alpha: number, p0: number, p1: number, p2: number, p3: number): void {
        if ((this.count + 1) * FLOATS > this.data.length) {
            const grown = new Float32Array(this.data.length * 2);
            grown.set(this.data);
            this.data = grown;
        }
        const at = this.count * FLOATS;
        const data = this.data;
        data[at] = x;
        data[at + 1] = y;
        data[at + 2] = sx;
        data[at + 3] = sy;
        data[at + 4] = angle;
        data[at + 5] = shape;
        data[at + 6] = color[0];
        data[at + 7] = color[1];
        data[at + 8] = color[2];
        data[at + 9] = alpha;
        data[at + 10] = p0;
        data[at + 11] = p1;
        data[at + 12] = p2;
        data[at + 13] = p3;
        this.count += 1;
    }

    line(x0: number, y0: number, x1: number, y1: number, width: number, color: Rgb, alpha: number, glow: number): void {
        const length = Math.hypot(x1 - x0, y1 - y0);
        this.push((x0 + x1) / 2, (y0 + y1) / 2, length / 2, width / 2, Math.atan2(y1 - y0, x1 - x0), SHAPE.line, color, alpha, glow, 1, 0, 0);
    }
}

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
    const program = gl.createProgram();
    for (const [type, source] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
        const shader = gl.createShader(type);
        if (shader === null) {
            throw new Error("无法创建着色器");
        }
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
            throw new Error(`着色器编译失败：${gl.getShaderInfoLog(shader) ?? ""}`);
        }
        gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
        throw new Error(`着色器链接失败：${gl.getProgramInfoLog(program) ?? ""}`);
    }
    return program;
}

function boxBlur(source: Float32Array, size: number, radius: number): Float32Array {
    const temp = new Float32Array(size * size);
    const out = new Float32Array(size * size);
    const span = radius * 2 + 1;
    for (const [input, output, horizontal] of [
        [source, temp, true],
        [temp, out, false],
    ] as const) {
        for (let line = 0; line < size; line += 1) {
            const at = (k: number): number => {
                const clamped = Math.min(Math.max(k, 0), size - 1);
                return horizontal ? input[line * size + clamped]! : input[clamped * size + line]!;
            };
            let sum = 0;
            for (let k = -radius; k <= radius; k += 1) {
                sum += at(k);
            }
            for (let k = 0; k < size; k += 1) {
                output[horizontal ? line * size + k : k * size + line] = sum / span;
                sum += at(k + radius + 1) - at(k - radius);
            }
        }
    }
    return out;
}

interface Field {
    size: number;
    terrain: Uint8Array;
    relief: Uint8Array;
}

// Why: 渲染器换出去再换回来时同一局的地形场不用重算，重算会在切换的那一帧卡顿。
const fields = new WeakMap<Scene, Field>();

function blurredMasks(side: number, scale: number, masks: readonly ((cell: number) => boolean)[]): Uint8Array {
    const size = side * scale;
    const pixels = new Uint8Array(size * size * 4);
    masks.forEach((inside, channel) => {
        let mask: Float32Array = new Float32Array(size * size);
        for (let y = 0; y < size; y += 1) {
            const row = Math.floor(y / scale) * side;
            for (let x = 0; x < size; x += 1) {
                mask[y * size + x] = inside(row + Math.floor(x / scale)) ? 1 : 0;
            }
        }
        mask = boxBlur(boxBlur(mask, size, scale - 1), size, scale - 1);
        for (let index = 0; index < size * size; index += 1) {
            pixels[index * 4 + channel] = Math.round(mask[index]! * 255);
        }
    });
    return pixels;
}

// Why: 地形按格子算出平滑的场再插值取等值线，画面上看不出格子；高地、断崖、坡道、浅滩放在第二张场里，断崖按高地场的坡向打光（《引擎实现说明》8.6）。
function terrainField(scene: Scene): Field {
    const cached = fields.get(scene);
    if (cached !== undefined) {
        return cached;
    }
    const side = scene.map.side;
    const scale = side > 300 ? 2 : 4;
    const terrainIs = (name: string): ((cell: number) => boolean) => {
        const code = scene.map.terrain_names.indexOf(name);
        return (cell) => scene.terrain[cell] === code;
    };
    const { high, cliff, ramp, ford } = scene.relief;
    const field = {
        size: side * scale,
        terrain: blurredMasks(side, scale, ["wall", "river", "ore", "hub"].map(terrainIs)),
        relief: blurredMasks(side, scale, [high, cliff, ramp, ford].map((mask) => (cell: number) => mask[cell] === 1)),
    };
    fields.set(scene, field);
    return field;
}

function halfOf(scene: Scene, kind: number): number {
    const size = scene.rules.structures[scene.structure_kinds[kind]!]?.size ?? 4;
    return (size * scene.map.cell) / 2;
}

// Why: 桥的占地是方的，能走的桥面只有一半宽，沿桥面两侧仍是水（规则 5.5）。
function footprint(deck: number): [number, number] {
    return deck === CODES.deck.across ? [1, 0.5] : deck === CODES.deck.down ? [0.5, 1] : [1, 1];
}

function dim(color: Rgb): Rgb {
    return [color[0] * 0.35 + 0.12, color[1] * 0.35 + 0.12, color[2] * 0.35 + 0.12];
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

class WebglRenderer implements Renderer {
    private readonly canvas = document.createElement("canvas");
    private readonly overlay = document.createElement("canvas");
    private gl: WebGL2RenderingContext | undefined;
    private scene: Scene | undefined;
    private sprites: WebGLProgram | undefined;
    private terrain: WebGLProgram | undefined;
    private quad: WebGLVertexArrayObject | undefined;
    private instanced: WebGLVertexArrayObject | undefined;
    private instances: WebGLBuffer | undefined;
    private field: WebGLTexture | undefined;
    private relief: WebGLTexture | undefined;
    private fog: WebGLTexture | undefined;
    private fogPixels = new Uint8Array(0);
    private fogKey = "";
    private readonly supplyBatch = new Batch();
    private readonly links = new Batch();
    private readonly under = new Batch();
    private readonly glow = new Batch();
    private readonly over = new Batch();
    private width = 1;
    private height = 1;
    private ratio = 1;
    private camera: Camera = { x: 0, y: 0, span: 1 };
    private last: View | undefined;
    private grid = -1;
    private pulseTrack: Pulses | undefined;
    private power: Power | undefined;

    mount(host: HTMLElement, scene: Scene): void {
        this.scene = scene;
        this.grid = scene.power_names.indexOf("grid");
        this.pulseTrack = new Pulses(scene);
        this.canvas.className = "renderer";
        this.overlay.className = "renderer overlay";
        host.append(this.canvas, this.overlay);
        const gl = this.canvas.getContext("webgl2", { antialias: false, alpha: false });
        if (gl === null) {
            throw new Error("浏览器不支持 WebGL2");
        }
        this.gl = gl;
        this.sprites = compile(gl, SPRITE_VERTEX, SPRITE_FRAGMENT);
        this.terrain = compile(gl, TERRAIN_VERTEX, TERRAIN_FRAGMENT);
        const corners = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, corners);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        this.quad = gl.createVertexArray();
        gl.bindVertexArray(this.quad);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        this.instanced = gl.createVertexArray();
        gl.bindVertexArray(this.instanced);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        this.instances = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
        const attributes: [number, number, number][] = [
            [1, 2, 0],
            [2, 2, 2],
            [3, 1, 4],
            [4, 1, 5],
            [5, 4, 6],
            [6, 4, 10],
        ];
        for (const [location, size, offset] of attributes) {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, FLOATS * 4, offset * 4);
            gl.vertexAttribDivisor(location, 1);
        }
        gl.bindVertexArray(null);
        const { size, terrain, relief } = terrainField(scene);
        this.field = this.texture(gl, gl.RGBA8, gl.RGBA, size, terrain);
        this.relief = this.texture(gl, gl.RGBA8, gl.RGBA, size, relief);
        const side = scene.map.side;
        this.fogPixels = new Uint8Array(side * side);
        this.fog = this.texture(gl, gl.R8, gl.RED, side, this.fogPixels);
    }

    private texture(gl: WebGL2RenderingContext, internal: number, format: number, size: number, pixels: Uint8Array): WebGLTexture {
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, internal, size, size, 0, format, gl.UNSIGNED_BYTE, pixels);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return texture;
    }

    resize(width: number, height: number, ratio: number): void {
        this.width = width;
        this.height = height;
        this.ratio = ratio;
        for (const canvas of [this.canvas, this.overlay]) {
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
        }
    }

    private updateFog(view: View, scene: Scene, gl: WebGL2RenderingContext): void {
        const key = `${view.perspective}:${view.tick}`;
        if (view.perspective === 0 || key === this.fogKey) {
            return;
        }
        this.fogKey = key;
        const side = scene.map.side;
        const perRow = scene.map.words_per_row * 2;
        const visible = view.next.visible.word;
        const explored = view.explored;
        const pixels = this.fogPixels;
        for (let j = 0; j < side; j += 1) {
            for (let w = 0; w < perRow; w += 1) {
                const seen = visible[j * perRow + w] ?? 0;
                const known = explored[j * perRow + w] ?? 0;
                const base = j * side + w * 32;
                const limit = Math.min(32, side - w * 32);
                for (let b = 0; b < limit; b += 1) {
                    pixels[base + b] = (seen >>> b) & 1 ? 255 : (known >>> b) & 1 ? 110 : 0;
                }
            }
        }
        gl.bindTexture(gl.TEXTURE_2D, this.fog ?? null);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, side, side, gl.RED, gl.UNSIGNED_BYTE, pixels);
    }

    private collect(view: View, scene: Scene, pixel: number): void {
        for (const batch of [this.supplyBatch, this.links, this.under, this.glow, this.over]) {
            batch.count = 0;
        }
        const power = powerOf(view, scene);
        this.power = power;
        const next = view.next;
        const structures = next.structures;
        if (view.layers.supply) {
            this.supply(view, scene, pixel);
        }
        const links = next.links;
        for (let index = 0; index < links.rows; index += 1) {
            const a = findIndex(structures.id, structures.rows, links.a[index]!);
            const b = findIndex(structures.id, structures.rows, links.b[index]!);
            const owner = a < 0 ? 0 : structures.owner[a]!;
            if (!visibleTo(0, owner, scene, view.perspective) && !pointVisible(view, links.ax[index]!, links.ay[index]!)) {
                continue;
            }
            const on = a >= 0 && b >= 0 && isLit(view, power, a) && isLit(view, power, b);
            const color: Rgb = on ? playerColor(scene, owner) : [0.35, 0.37, 0.4];
            this.links.line(links.ax[index]!, links.ay[index]!, links.bx[index]!, links.by[index]!, Math.max(160, pixel * 1.5), color, on ? 0.4 : 0.3, on ? 0.8 : 0);
        }
        this.pulses(view, pixel);
        const ghosts = next.ghosts;
        for (let index = 0; index < ghosts.rows; index += 1) {
            const half = halfOf(scene, ghosts.kind[index]!);
            const [w, h] = footprint(ghosts.deck[index]!);
            this.under.push(ghosts.x[index]!, ghosts.y[index]!, half * w, half * h, 0, SHAPE.box, playerColor(scene, ghosts.owner[index]!), 0.45, half * 0.15, 1, Math.max(pixel * 2, 120), 0);
        }
        for (let index = 0; index < structures.rows; index += 1) {
            if (visibleTo(structures.seen[index]!, structures.owner[index]!, scene, view.perspective)) {
                this.structure(view, index, scene, pixel);
            }
        }
        const units = next.units;
        for (let index = 0; index < units.rows; index += 1) {
            if (units.order[index] !== CODES.order.sheltered && visibleTo(units.seen[index]!, units.owner[index]!, scene, view.perspective)) {
                this.unit(view, index, scene, pixel);
            }
        }
        this.objective(view, scene, pixel);
        this.strikes(view, scene, pixel);
        this.effects(view, scene);
        this.order(view, pixel);
        for (const [player, marks] of view.notes.marks) {
            for (const mark of marks) {
                this.over.push(mark.x, mark.y, 900, 900, 0, SHAPE.ring, playerColor(scene, player), 0.9, Math.max(pixel * 2, 90), 1, 0, 0);
            }
        }
    }

    private objective(view: View, scene: Scene, pixel: number): void {
        const zone = objectiveAt(scene, view.next);
        if (zone === undefined) return;
        const holder = scene.teams.find((team) => team.id === zone.controller)?.members[0] ?? 0;
        const width = Math.max(pixel * 2, zone.decisive ? 260 : 160);
        this.over.push(zone.at.x, zone.at.y, zone.radius, zone.radius, 0, SHAPE.ring, zone.active ? playerColor(scene, holder) : WHITE, zone.active ? 0.95 : 0.5, width, 1, zone.active ? 0 : 48, 0);
        if (zone.active) this.glow.push(zone.at.x, zone.at.y, zone.radius, 0, 0, SHAPE.disc, playerColor(scene, holder), 0.08, 0, 1, 0, 0);
    }

    // 飞行中的导弹：落点的爆炸范围、越收越小的倒计时圈和弹体。
    private strikes(view: View, scene: Scene, pixel: number): void {
        const rules = scene.rules.strike;
        if (rules === undefined) return;
        const row = view.next.strikes;
        const flight = rules.flight_ms / 1000;
        for (let i = 0; i < row.rows; i += 1) {
            const seconds = airborneSeconds(view, i);
            if (seconds < 0) continue;
            const [x, y, fx, fy] = [row.x[i]!, row.y[i]!, row.from_x[i]!, row.from_y[i]!];
            const progress = Math.min(seconds / flight, 1);
            const beat = 0.65 + 0.35 * Math.sin(seconds * (flight - seconds < 3 ? 19 : 6.5));
            const width = Math.max(pixel * 2, 180);
            this.glow.push(x, y, rules.radius, 0, 0, SHAPE.disc, DANGER, 0.08 + 0.14 * beat, 0, 1, 0, 0);
            this.over.push(x, y, rules.radius, 0, 0, SHAPE.ring, DANGER, beat, width, 1, 0, 0);
            this.over.push(x, y, rules.radius * (1 - progress), 0, 0, SHAPE.ring, DANGER, 0.9, width, 1, 0, 0);
            const at = (part: number): [number, number] => [fx + (x - fx) * part, fy + (y - fy) * part];
            const [mx, my] = at(progress);
            const size = Math.max(1100, pixel * 7);
            this.glow.line(...at(Math.max(progress - 0.16, 0)), mx, my, size * 0.3, [1, 0.7, 0.35], 0.9, 1.5);
            this.over.push(mx, my, size, size * 0.55, Math.atan2(y - fy, x - fx), SHAPE.pointer, WHITE, 1, 0, 1, 0, 0);
        }
    }

    private supply(view: View, scene: Scene, pixel: number): void {
        const s = view.next.structures;
        for (let index = 0; index < s.rows; index += 1) {
            const range = supplyRadius(view, index);
            if (range === 0) {
                continue;
            }
            const color = playerColor(scene, s.owner[index]!);
            this.supplyBatch.push(s.x[index]!, s.y[index]!, range, range, 0, SHAPE.disc, [color[0] * 0.34, color[1] * 0.34, color[2] * 0.34], 1, 0, 1, 0, 0);
        }
        const u = view.next.units;
        const truck = scene.unit_kinds.indexOf("truck");
        const reach = scene.rules.supply.truck_range;
        for (let index = 0; index < u.rows; index += 1) {
            if (u.kind[index] !== truck || u.cargo[index] === 0 || !visibleTo(u.seen[index]!, u.owner[index]!, scene, view.perspective)) {
                continue;
            }
            this.over.push(view.units.x[index]!, view.units.y[index]!, reach, reach, 0, SHAPE.ring, playerColor(scene, u.owner[index]!), 0.7, Math.max(pixel * 1.5, 70), 1, 32, 0);
        }
    }

    private pulses(view: View, pixel: number): void {
        const s = view.next.structures;
        this.pulseTrack?.each(view, (from, to, t) => {
            const x = s.x[from]! + (s.x[to]! - s.x[from]!) * t;
            const y = s.y[from]! + (s.y[to]! - s.y[from]!) * t;
            this.links.push(x, y, Math.max(380, pixel * 3.2), 0, 0, SHAPE.disc, ENERGY, 0.95, 0, 1, 0, 0);
        });
    }

    private aim(view: View, index: number): number {
        return this.power === undefined ? -Math.PI / 2 : aimAngle(view.next.structures, this.power, index);
    }

    private barrel(x: number, y: number, angle: number, length: number, width: number, outline: number, color: Rgb): void {
        const tx = x + Math.cos(angle) * length;
        const ty = y + Math.sin(angle) * length;
        this.under.line(x, y, tx, ty, width + outline * 2, INK, 0.95, 0);
        this.under.line(x, y, tx, ty, width, mix(color, WHITE, 0.45), 1, 0);
    }

    private silhouette(view: View, index: number, scene: Scene, size: number, body: Rgb, outline: number, detail: boolean): void {
        const s = view.next.structures;
        const x = s.x[index]!;
        const y = s.y[index]!;
        const kind = scene.structure_kinds[s.kind[index]!] ?? "";
        const working = (s.state[index]! & CODES.structure_state.working) !== 0;
        const under = this.under;
        switch (kind) {
            case "core": {
                const r = size * 1.04;
                under.push(x, y, r + outline, r + outline, Math.PI / 8, SHAPE.polygon, INK, 0.95, 0, 8, 0, 0);
                under.push(x, y, r, r, Math.PI / 8, SHAPE.polygon, body, 1, 0, 8, 0, 0);
                if (detail) {
                    under.push(x, y, size * 0.62, size * 0.62, 0, SHAPE.ring, INK, 0.85, size * 0.08, 1, 0, 0);
                }
                under.push(x, y, size * 0.34, 0, 0, SHAPE.disc, INK, 0.95, 0, 1, 0, 0);
                this.barrel(x, y, this.aim(view, index), size * 0.85, size * 0.2, outline * 0.5, body);
                under.push(x, y, size * 0.26, 0, 0, SHAPE.disc, mix(body, WHITE, 0.3), 1, size * 0.08, 1, 0, 0);
                return;
            }
            case "relay":
                under.push(x, y, size * 1.02 + outline, size * 1.02 + outline, 0, SHAPE.polygon, INK, 0.95, 0, 4, 0, 0);
                under.push(x, y, size * 1.02, size * 1.02, 0, SHAPE.polygon, body, 1, 0, 4, 0, 0);
                under.push(x, y, size * 0.26, 0, 0, SHAPE.disc, INK, 0.9, 0, 1, 0, 0);
                return;
            case "extractor": {
                const turn = working ? (view.time / scene.ticksPerSecond) * 1.4 : 0;
                under.push(x, y, size + outline, size + outline, turn, SHAPE.gear, INK, 0.95, 0, 8, 0, 0);
                under.push(x, y, size, size, turn, SHAPE.gear, body, 1, 0, 8, 0, 0);
                return;
            }
            case "hubstation": {
                const r = size * 1.06;
                under.push(x, y, r + outline, r + outline, Math.PI / 6, SHAPE.polygon, INK, 0.95, 0, 6, 0, 0);
                under.push(x, y, r, r, Math.PI / 6, SHAPE.polygon, body, 1, 0, 6, 0, 0);
                if (detail) {
                    under.push(x, y, size * 0.52, size * 0.52, 0, SHAPE.ring, INK, 0.85, size * 0.1, 1, 0, 0);
                }
                under.push(x, y, size * 0.24, 0, 0, SHAPE.disc, working ? WHITE : INK, 0.95, 0, 1, 0, 0);
                if (working && s.power[index] === this.grid) {
                    const phase = ((view.time + 1) % SETTLE_TICKS) / SETTLE_TICKS;
                    this.glow.push(x, y, size * (0.5 + phase), size * (0.5 + phase), 0, SHAPE.ring, body, 0.55 * (1 - phase), size * 0.1, 1, 0, 0);
                }
                return;
            }
            case "factory":
                under.push(x, y, size + outline, size + outline, 0, SHAPE.box, INK, 0.95, size * 0.14, 1, 0, 0);
                under.push(x, y, size, size, 0, SHAPE.box, body, 1, size * 0.14, 1, 0, 0);
                if (detail) {
                    under.push(x - size * 0.52, y, size * 0.17, size * 0.62, 0, SHAPE.box, INK, 0.8, size * 0.05, 1, 0, 0);
                    under.push(x + size * 0.52, y, size * 0.17, size * 0.62, 0, SHAPE.box, INK, 0.8, size * 0.05, 1, 0, 0);
                }
                return;
            case "tree":
                under.push(x, y, Math.min(s.half[index]!, size), 0, 0, SHAPE.disc, [0.24, 0.45, 0.24], 1, 0, 1, 0, 0);
                return;
            case "fort":
                under.push(x, y, size, size, 0, SHAPE.box, body, 1, size * 0.1, 1, 0, 0);
                under.push(x, y, size * 0.68, size * 0.68, 0, SHAPE.box, INK, 0.85, 0, 1, 0, 0);
                return;
            case "watchtower":
                under.push(x, y, size, size, 0, SHAPE.box, body, 1, size * 0.1, 1, 0, 0);
                under.push(x, y, size * 0.62, 0, 0, SHAPE.disc, INK, 0.87, 0, 1, 0, 0);
                return;
            case "supply_station":
                under.push(x, y, size, size, 0, SHAPE.box, body, 1, size * 0.1, 1, 0, 0);
                for (const side of [-1, 1]) {
                    under.push(x + side * 0.38 * size, y, size * 0.28, size * 0.64, 0, SHAPE.box, [0.62, 0.45, 0.23], 1, 0, 1, 0, 0);
                }
                return;
            case "house":
                under.push(x, y, size, size, 0, SHAPE.box, body, 1, size * 0.1, 1, 0, 0);
                under.push(x, y, size * 0.8, size * 0.63, 0, SHAPE.box, [0.52, 0.28, 0.16], 1, 0, 1, 0, 0);
                return;
            case "bunker":
            case "lance":
            case "turret":
            case "battery": {
                const heavy = kind === "battery" || kind === "lance";
                const r = size * (heavy ? 0.95 : 0.9);
                under.push(x, y, r + outline, 0, 0, SHAPE.disc, INK, 0.95, 0, 1, 0, 0);
                under.push(x, y, r, 0, 0, SHAPE.disc, body, 1, size * 0.12, 1, 0, 0);
                under.push(x, y, size * (heavy ? 0.58 : 0.46), 0, 0, SHAPE.disc, INK, 0.9, 0, 1, 0, 0);
                this.barrel(x, y, this.aim(view, index), size * (heavy ? 1.55 : 1.15), size * (heavy ? 0.36 : 0.28), outline * 0.5, body);
                under.push(x, y, size * (heavy ? 0.36 : 0.28), 0, 0, SHAPE.disc, mix(body, WHITE, 0.3), 1, size * 0.08, 1, 0, 0);
                return;
            }
            case "depot": {
                const spec = scene.rules.structures[kind];
                const level = Math.min(s.charge[index]! / Math.max(spec?.charge_max ?? 1, 1), 1);
                under.push(x, y - size * 1.0, size * 0.3, size * 0.14, 0, SHAPE.box, body, 1, size * 0.05, 1, 0, 0);
                under.push(x, y, size * 0.8 + outline, size * 0.92 + outline, 0, SHAPE.box, INK, 0.95, size * 0.16, 1, 0, 0);
                under.push(x, y, size * 0.8, size * 0.92, 0, SHAPE.box, body, 1, size * 0.16, 1, 0, 0);
                under.push(x, y, size * 0.5, size * 0.66, 0, SHAPE.box, INK, 0.9, size * 0.08, 1, 0, 0);
                under.push(x, y, size * 0.5, size * 0.66, 0, SHAPE.box, ENERGY, 0.95, size * 0.08, level, 0, 0);
                return;
            }
            case "wall": {
                under.push(x, y, size, size, 0, SHAPE.box, INK, 1, size * 0.08, 1, 0, 0);
                under.push(x, y, size * 0.9, size * 0.9, 0, SHAPE.box, body, 1, size * 0.08, 1, 0, 0);
                if (detail) {
                    under.push(x, y, size * 0.68, size * 0.68, 0, SHAPE.box, INK, 0.7, 0, 1, 0, 0);
                    under.push(x, y, size * 0.56, size * 0.56, 0, SHAPE.box, mix(body, WHITE, 0.54), 1, 0, 1, 0, 0);
                }
                return;
            }
            case "bridge": {
                const [w, h] = footprint(s.deck[index]!);
                under.push(x, y, size * w + outline, size * h + outline, 0, SHAPE.box, INK, 0.95, 0, 1, 0, 0);
                under.push(x, y, size * w, size * h, 0, SHAPE.box, PLANKS, 1, 0, 1, 0, 0);
                if (!detail) return;
                for (let k = -3; k <= 3; k += 1) {
                    const at = (k * size) / 4;
                    if (w > h) under.line(x + at, y - size * h, x + at, y + size * h, size * 0.05, INK, 0.45, 0);
                    else under.line(x - size * w, y + at, x + size * w, y + at, size * 0.05, INK, 0.45, 0);
                }
                return;
            }
            case "airfield":
                under.push(x, y, size + outline, size + outline, 0, SHAPE.box, INK, 0.95, size * 0.1, 1, 0, 0);
                under.push(x, y, size, size, 0, SHAPE.box, body, 1, size * 0.1, 1, 0, 0);
                under.push(x, y, size * 0.74, 0, 0, SHAPE.disc, INK, 0.9, 0, 1, 0, 0);
                under.push(x, y, size * 0.62, 0, 0, SHAPE.ring, body, 1, size * 0.08, 1, 0, 0);
                for (const side of [-1, 1]) under.line(x + side * size * 0.22, y - size * 0.32, x + side * size * 0.22, y + size * 0.32, size * 0.11, WHITE, 0.95, 0);
                under.line(x - size * 0.22, y, x + size * 0.22, y, size * 0.11, WHITE, 0.95, 0);
                return;
            case "silo": {
                const armed = s.arm[index]! / 1000;
                under.push(x, y, size + outline, size + outline, 0, SHAPE.box, INK, 0.95, size * 0.1, 1, 0, 0);
                under.push(x, y, size, size, 0, SHAPE.box, body, 1, size * 0.1, 1, 0, 0);
                under.push(x, y, size * 0.66, 0, 0, SHAPE.disc, INK, 0.95, 0, 1, 0, 0);
                under.push(x, y - size * 0.05, size * 0.44, size * 0.2, -Math.PI / 2, SHAPE.pointer, armed >= 1 ? DANGER : WHITE, 0.4 + 0.6 * armed, 0, 1, 0, 0);
                this.over.push(x, y, size * 0.78, 0, 0, SHAPE.ring, DANGER, 0.95, size * 0.14, armed, 0, 0);
                return;
            }
            case "power_plant":
                under.push(x, y, size + outline, size + outline, 0, SHAPE.box, INK, 0.95, size * 0.1, 1, 0, 0);
                under.push(x, y, size, size, 0, SHAPE.box, body, 1, size * 0.1, 1, 0, 0);
                for (const side of [-1, 1]) {
                    under.push(x + side * size * 0.46, y - size * 0.3, size * 0.4, 0, 0, SHAPE.disc, INK, 0.9, 0, 1, 0, 0);
                    under.push(x + side * size * 0.46, y - size * 0.3, size * 0.27, 0, 0, SHAPE.disc, WHITE, 0.9, size * 0.1, 1, 0, 0);
                }
                under.push(x, y + size * 0.55, size * 0.75, size * 0.2, 0, SHAPE.box, ENERGY, 0.9, size * 0.05, 1, 0, 0);
                return;
            case "radar_station": {
                const turn = (view.time / scene.ticksPerSecond) * 0.7;
                under.push(x, y, size * 1.04 + outline, 0, 0, SHAPE.disc, INK, 0.95, 0, 1, 0, 0);
                under.push(x, y, size * 1.04, 0, 0, SHAPE.disc, body, 1, size * 0.1, 1, 0, 0);
                under.push(x, y, size * 0.72, 0, 0, SHAPE.ring, INK, 0.8, size * 0.07, 1, 0, 0);
                under.push(x + Math.cos(turn) * size * 0.4, y + Math.sin(turn) * size * 0.4, size * 0.62, size * 0.34, turn + Math.PI, SHAPE.pointer, WHITE, 0.95, 0, 1, 0, 0);
                under.push(x, y, size * 0.2, 0, 0, SHAPE.disc, INK, 0.95, 0, 1, 0, 0);
                return;
            }
            case "outpost": {
                const spec = scene.rules.structures[kind];
                under.push(x, y + size * 0.1, size * 1.05 + outline, size * 0.95 + outline, -Math.PI / 2, SHAPE.pointer, INK, 0.95, 0, 1, 0, 0);
                under.push(x, y + size * 0.1, size * 1.05, size * 0.95, -Math.PI / 2, SHAPE.pointer, body, 1, 0, 1, 0, 0);
                this.over.push(x, y + size * 1.3, size, Math.max(size * 0.12, 1), 0, SHAPE.bar, ENERGY, 0.95, s.charge[index]! / Math.max(spec?.charge_max ?? 1, 1), 1, 0, 0);
                return;
            }
            default:
                under.push(x, y, size + outline, size + outline, 0, SHAPE.box, INK, 0.95, size * 0.18, 1, 0, 0);
                under.push(x, y, size, size, 0, SHAPE.box, body, 1, size * 0.18, 1, 0, 0);
        }
    }

    private structure(view: View, index: number, scene: Scene, pixel: number): void {
        const s = view.next.structures;
        const x = s.x[index]!;
        const y = s.y[index]!;
        const half = s.half[index]!;
        const size = Math.max(half, ICON_HALF_PIXELS * pixel);
        const owner = s.owner[index]!;
        const color = playerColor(scene, owner);
        const state = s.state[index]!;
        const outline = Math.max(pixel * 1.5, size * 0.08);
        if ((state & CODES.structure_state.built) === 0) {
            const corner = size * 0.18;
            const [w, h] = footprint(s.deck[index]!);
            this.under.push(x, y, size * w, size * h, 0, SHAPE.box, color, 0.18, corner, 1, 0, 0);
            this.under.push(x, y, size * w, size * h, 0, SHAPE.box, color, 0.55, corner, s.progress[index]! / 1000, 0, 0);
            this.under.push(x, y, size * w, size * h, 0, SHAPE.box, color, 0.9, corner, 1, outline, 0);
            return;
        }
        const lit = this.power !== undefined && isLit(view, this.power, index);
        const detail = size / pixel >= DETAIL_HALF_PIXELS;
        if (lit) {
            this.glow.push(x, y, size * 1.3, 0, 0, SHAPE.disc, color, 0.07, 0, 1, 0, 0);
        }
        const kind = scene.structure_kinds[s.kind[index]!] ?? "";
        this.silhouette(view, index, scene, size, lit || UNPOWERED.has(kind) ? color : dim(color), outline, detail);
        if (s.training[index] !== CODES.no_training && detail) {
            const trained = scene.unit_kinds[s.training[index]!] ?? "";
            this.glyph(this.over, trained, x, y, size * 0.3, -Math.PI / 2, INK, 0.95, size * 0.06);
            this.glyph(this.over, trained, x, y, size * 0.24, -Math.PI / 2, WHITE, 0.95, 0);
            this.over.push(x, y, size * 0.74, size * 0.74, 0, SHAPE.ring, WHITE, 0.85, size * 0.08, s.training_progress[index]! / 1000, 0, 0);
        }
        const claims = scene.rules.facilities;
        if (claims !== undefined && s.claim[index]! > 0) {
            const reach = claims.range + half;
            this.over.push(x, y, reach, 0, 0, SHAPE.ring, playerColor(scene, s.claimant[index]!), 0.95, Math.max(pixel * 3, 260), s.claim[index]! / 1000, 0, 0);
        }
        const ownTeam = view.perspective === 0 || scene.teamOf.get(owner) === view.perspective;
        if ((state & CODES.structure_state.alert) !== 0 && ownTeam) {
            const reach = (scene.rules.structures[kind]?.range ?? 0) + half;
            const firing = (state & CODES.structure_state.fired) !== 0;
            this.over.push(x, y, reach, reach, 0, SHAPE.ring, color, firing ? 0.8 : 0.5, Math.max(pixel * 1.5, 70), 1, 72, 0);
        }
        if (view.layers.network && s.cut[index]! > 0) {
            const beat = 0.65 + 0.3 * Math.sin((view.time / scene.ticksPerSecond) * Math.PI * 2);
            this.over.push(x, y, size * 1.5, size * 1.5, 0, SHAPE.ring, WARNING, beat, Math.max(pixel * 2, size * 0.14), 1, 0, 0);
        }
        if (s.id[index] === view.selected) {
            this.over.push(x, y, size * 1.7, size * 1.7, 0, SHAPE.ring, WHITE, 0.95, Math.max(pixel * 2, 90), 1, 0, 0);
        }
        this.healthBar(x, y - size * 1.3, size, s.hp[index]!, s.hp_max[index]!, pixel);
    }

    private glyph(batch: Batch, kind: string, x: number, y: number, r: number, angle: number, color: Rgb, alpha: number, shade: number): void {
        switch (kind) {
            case "scout":
                batch.push(x, y, r, r, angle, SHAPE.ring, color, alpha, r * 0.35, 1, 0, 0);
                return;
            case "sapper":
                batch.push(x, y, r, r, Math.PI / 4, SHAPE.box, color, alpha, shade, 1, 0, 0);
                return;
            case "raider":
                batch.push(x, y, r * 1.35, r * 0.9, angle, SHAPE.pointer, color, alpha, 0, 1, 0, 0);
                return;
            case "heavy":
                batch.push(x, y, r * 0.92, r * 0.92, angle, SHAPE.box, color, alpha, r * 0.3, 1, 0, 0);
                return;
            case "assault":
                batch.push(x, y, r, r, angle + Math.PI / 6, SHAPE.polygon, color, alpha, shade, 1, 6, 0);
                return;
            case "destroyer":
                batch.line(x, y, x + Math.cos(angle) * r * 2.1, y + Math.sin(angle) * r * 2.1, r * 0.32, color, alpha, 0);
                batch.push(x, y, r, r * 0.75, angle, SHAPE.box, color, alpha, r * 0.27, 1, 0, 0);
                return;
            case "siege":
                batch.line(x, y, x + Math.cos(angle) * r * 1.75, y + Math.sin(angle) * r * 1.75, r * 0.46, color, alpha, 0);
                batch.push(x, y, r * 0.86, 0, 0, SHAPE.disc, color, alpha, shade, 1, 0, 0);
                return;
            case "truck":
                batch.push(x, y, r * 1.2, r * 0.78, angle, SHAPE.box, color, alpha, r * 0.22, 1, 0, 0);
                return;
            case "flak":
                for (const side of [-0.5, 0.5]) {
                    const [sx, sy] = [x - Math.sin(angle) * r * side, y + Math.cos(angle) * r * side];
                    batch.line(sx, sy, sx + Math.cos(angle) * r * 1.65, sy + Math.sin(angle) * r * 1.65, r * 0.26, color, alpha, 0);
                }
                batch.push(x, y, r * 0.84, r * 0.84, angle, SHAPE.box, color, alpha, r * 0.25, 1, 0, 0);
                return;
            case "gunship":
                for (const turn of [Math.PI / 4, -Math.PI / 4]) {
                    const [dx, dy] = [Math.cos(angle + turn) * r * 1.4, Math.sin(angle + turn) * r * 1.4];
                    batch.line(x - dx, y - dy, x + dx, y + dy, r * 0.26, color, alpha, 0);
                }
                batch.push(x, y, r * 1.25, r * 0.62, angle, SHAPE.pointer, color, alpha, 0, 1, 0, 0);
                return;
            case "pioneer":
                batch.push(x, y, r * 1.05, r * 1.05, angle + Math.PI / 6, SHAPE.polygon, color, alpha, 0, 6, 0, 0);
                return;
            default:
                batch.push(x, y, r, 0, 0, SHAPE.disc, color, alpha, shade, 1, 0, 0);
        }
    }

    private unit(view: View, index: number, scene: Scene, pixel: number): void {
        const u = view.next.units;
        const x = view.units.x[index]!;
        const y = view.units.y[index]!;
        const angle = view.units.angle[index]!;
        const radius = unitRadius(scene, u.kind[index]!);
        const color = playerColor(scene, u.owner[index]!);
        const kind = scene.unit_kinds[u.kind[index]!] ?? "";
        if (u.id[index] === view.selected) {
            this.over.push(x, y, radius, 0, 0, SHAPE.ring, WHITE, 0.95, Math.max(pixel * 2, 90), 1, 0, 0);
        }
        if (radius / pixel < UNIT_DETAIL_PIXELS) {
            this.under.push(x, y, Math.max(radius, pixel * 1.5), 0, 0, SHAPE.disc, color, 1, 0, 1, 0, 0);
            return;
        }
        const edge = Math.max(pixel * 1.2, radius * 0.16);
        // Why: 俯视看不出高度，天上飞的在脚下斜斜地留一块影子。
        if (scene.rules.units[kind]?.mobility === "air") this.under.push(x + radius * 0.9, y + radius * 1.2, radius * 0.9, 0, 0, SHAPE.disc, INK, 0.4, radius * 0.5, 1, 0, 0);
        this.glyph(this.under, kind, x, y, radius + edge, angle, INK, 0.9, 0);
        this.glyph(this.under, kind, x, y, radius, angle, color, 1, Math.max(pixel * 1.5, radius * 0.18));
        if (kind === "infantry" || kind === "assault" || kind === "heavy" || kind === "pioneer") {
            this.under.push(x, y, radius * 0.7, radius * 0.45, angle, SHAPE.pointer, WHITE, 0.9, 0, 1, 0, 0);
        }
        const state = u.state[index]!;
        const rations = u.rations[index]!;
        const rationsMax = u.rations_max[index]!;
        if ((state & CODES.unit_state.starved) !== 0) {
            this.over.push(x, y, radius * 1.35, radius * 1.35, 0, SHAPE.ring, [0.95, 0.25, 0.2], 0.9, Math.max(pixel * 1.5, 80), 1, 0, 0);
        } else if (rationsMax > 0 && rations < rationsMax) {
            this.over.push(x, y, radius * 1.3, radius * 1.3, 0, SHAPE.ring, [0.95, 0.8, 0.3], 0.7, Math.max(pixel, 60), rations / rationsMax, 0, 0);
        }
        if ((state & CODES.unit_state.flanked) !== 0) {
            for (const side of [-1, 1]) this.over.push(x + side * radius * 1.9, y, radius * 0.6, radius * 0.5, side < 0 ? 0 : Math.PI, SHAPE.pointer, DANGER, 0.95, 0, 1, 0, 0);
        }
        if ((state & CODES.unit_state.suppressed) !== 0) {
            this.over.push(x, y, radius * 1.6, 0, 0, SHAPE.ring, [0.75, 0.82, 1], 0.9, Math.max(pixel * 1.5, 90), 1, 8, 0);
        }
        const rank = rankOf(u.kills[index]!);
        for (let k = 0; k < rank; k += 1) {
            this.over.push(x + (k - (rank - 1) / 2) * radius * 0.7, y - radius * 2.2, radius * 0.24, radius * 0.24, Math.PI / 4, SHAPE.box, ENERGY, 1, 0, 1, 0, 0);
        }
        const cargoMax = scene.rules.units[kind]?.cargo ?? 0;
        if (cargoMax > 0) {
            this.over.push(x, y + radius * 1.55, Math.max(radius, pixel * 6), Math.max(pixel * 1.2, radius * 0.14), 0, SHAPE.bar, ENERGY, 0.95, u.cargo[index]! / cargoMax, 1, 0, 0);
        }
        this.healthBar(x, y - radius * 1.6, radius, u.hp[index]!, u.hp_max[index]!, pixel);
    }

    private healthBar(x: number, y: number, half: number, hp: number, max: number, pixel: number): void {
        if (hp >= max || max === 0) {
            return;
        }
        const fraction = hp / max;
        const color: Rgb = fraction > 0.5 ? [0.35, 0.85, 0.4] : fraction > 0.25 ? [0.95, 0.75, 0.2] : [0.95, 0.3, 0.25];
        this.over.push(x, y, Math.max(half, pixel * 8), Math.max(pixel * 1.5, half * 0.12), 0, SHAPE.bar, color, 0.95, fraction, 1, 0, 0);
    }

    private effects(view: View, scene: Scene): void {
        const glow = this.glow;
        const flight = 2;
        eachRecent(view, 6, (frame, age) => {
            const shots = frame.shots;
            for (let index = 0; index < shots.rows; index += 1) {
                const fx = shots.from_x[index]!;
                const fy = shots.from_y[index]!;
                if (!pointVisible(view, fx, fy)) {
                    continue;
                }
                const tx = shots.to_x[index]!;
                const ty = shots.to_y[index]!;
                const heavy = shots.class[index] === CODES.class.structure;
                const color: Rgb = heavy ? [1, 0.6, 0.25] : [1, 0.92, 0.55];
                const progress = Math.min(age / flight, 1);
                const tail = Math.max(progress - 0.35, 0);
                if (age < flight) {
                    glow.line(fx + (tx - fx) * tail, fy + (ty - fy) * tail, fx + (tx - fx) * progress, fy + (ty - fy) * progress, heavy ? 260 : 150, color, 0.95, 1.5);
                }
                if (age < 1.5) {
                    glow.push(fx, fy, heavy ? 700 : 450, 0, 0, SHAPE.disc, color, 0.8 * (1 - age / 1.5), 0, 1, 0, 0);
                }
                if (age >= flight && age < flight + 3) {
                    const after = age - flight;
                    glow.push(tx, ty, (heavy ? 900 : 500) * (1 + after * 0.2), 0, 0, SHAPE.disc, color, 0.7 * (1 - after / 3), 0, 1, 0, 0);
                }
            }
        });
        eachRecent(view, 24, (frame, age) => {
            const events = frame.events;
            for (let index = 0; index < events.rows; index += 1) {
                const x = events.x[index]!;
                const y = events.y[index]!;
                if (!pointVisible(view, x, y)) {
                    continue;
                }
                const what = events.what[index];
                const structure = events.class[index] === CODES.class.structure;
                const color = playerColor(scene, events.owner[index]!);
                if (what === CODES.what.vanished) {
                    const size = structure ? 4200 : 1300;
                    const t = age / 24;
                    glow.push(x, y, size * (0.4 + t), size * (0.4 + t), 0, SHAPE.ring, [1, 0.55, 0.2], 0.9 * (1 - t), size * 0.25 * (1 - t) + 60, 1, 0, 0);
                    if (age < 8) {
                        glow.push(x, y, size * 0.7, 0, 0, SHAPE.disc, [1, 0.85, 0.5], 0.9 * (1 - age / 8), 0, 1, 0, 0);
                    }
                } else if (what === CODES.what.struck) {
                    const reach = scene.rules.strike?.radius ?? 0;
                    const t = age / 24;
                    glow.push(x, y, reach * (0.7 + 0.5 * t), 0, 0, SHAPE.disc, [1, 0.72, 0.36], (1 - t) ** 2, reach * 0.4, 1, 0, 0);
                    glow.push(x, y, reach * (0.5 + 1.3 * t), 0, 0, SHAPE.ring, [1, 0.55, 0.2], 0.95 * (1 - t), reach * 0.22 * (1 - t) + 80, 1, 0, 0);
                } else if (what === CODES.what.intercepted) {
                    const reach = scene.rules.strike?.radius ?? 0;
                    const t = age / 24;
                    glow.push(x, y, reach * (1 + 0.4 * t), 0, 0, SHAPE.ring, playerColor(scene, events.value[index]!), 0.95 * (1 - t), reach * 0.18 * (1 - t) + 80, 1, 0, 0);
                } else if (what === CODES.what.claimed) {
                    glow.push(x, y, 5000 + age * 260, 0, 0, SHAPE.ring, color, 0.9 * (1 - age / 24), 420, 1, 0, 0);
                } else if (what === CODES.what.promoted && age < 16) {
                    glow.push(x, y, 900 + age * 90, 0, 0, SHAPE.ring, ENERGY, 0.95 * (1 - age / 16), 200, 1, 0, 0);
                } else if (what === CODES.what.completed && age < 16) {
                    glow.push(x, y, 3000 + age * 150, 3000 + age * 150, 0, SHAPE.ring, color, 0.8 * (1 - age / 16), 220, 1, 0, 0);
                } else if (what === CODES.what.appeared && !structure && age < 10) {
                    glow.push(x, y, 900 + age * 60, 900 + age * 60, 0, SHAPE.ring, color, 0.7 * (1 - age / 10), 120, 1, 0, 0);
                }
            }
        });
        const power = this.power;
        if (power === undefined) {
            return;
        }
        for (const dark of power.darkenings) {
            if (dark.age < 20 && pointVisible(view, dark.x, dark.y)) {
                glow.push(dark.x, dark.y, 2000 + dark.age * 200, 2000 + dark.age * 200, 0, SHAPE.ring, DARKENED, 0.6 * (1 - dark.age / 20), 260, 1, 0, 0);
            }
        }
        const spread = OUTAGE.spreadCellsPerTick * scene.map.cell;
        for (const outage of power.outages) {
            if (pointVisible(view, outage.x, outage.y)) {
                const radius = 1500 + outage.age * spread;
                glow.push(outage.x, outage.y, radius, radius, 0, SHAPE.ring, DARKENED, 0.7 * (1 - outage.age / OUTAGE.ticks), 380, 1, 0, 0);
            }
        }
    }

    private order(view: View, pixel: number): void {
        const units = view.next.units;
        const index = findIndex(units.id, units.rows, view.selected);
        if (index < 0) {
            return;
        }
        const order = units.order[index];
        if (order === CODES.order.none || order === CODES.order.hold || order === CODES.order.sheltered) {
            return;
        }
        const hostile = order === CODES.order.attack || order === CODES.order.attack_move;
        const color: Rgb = hostile ? [1, 0.45, 0.35] : [0.5, 0.9, 0.55];
        const width = Math.max(pixel * 1.5, 60);
        this.over.line(view.units.x[index]!, view.units.y[index]!, units.order_x[index]!, units.order_y[index]!, width, color, 0.7, 0);
        this.over.push(units.order_x[index]!, units.order_y[index]!, 500, 500, 0, SHAPE.ring, color, 0.8, width, 1, 0, 0);
    }

    private drawBatch(gl: WebGL2RenderingContext, batch: Batch): void {
        if (batch.count === 0) {
            return;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instances ?? null);
        gl.bufferData(gl.ARRAY_BUFFER, batch.data.subarray(0, batch.count * FLOATS), gl.STREAM_DRAW);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, batch.count);
    }

    draw(view: View): void {
        const gl = this.gl;
        const scene = this.scene;
        if (gl === undefined || scene === undefined || this.sprites === undefined || this.terrain === undefined) {
            return;
        }
        this.last = view;
        this.camera = view.camera;
        const width = this.canvas.width;
        const height = this.canvas.height;
        const camera = view.camera;
        const spanY = (camera.span * height) / width;
        const pixel = camera.span / width;
        gl.viewport(0, 0, width, height);
        gl.clearColor(0.03, 0.035, 0.045, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.updateFog(view, scene, gl);
        gl.disable(gl.BLEND);
        gl.useProgram(this.terrain);
        gl.uniform4f(gl.getUniformLocation(this.terrain, "u_view"), camera.x, camera.y, 2 / camera.span, 2 / spanY);
        gl.uniform1f(gl.getUniformLocation(this.terrain, "u_extent"), scene.extent);
        gl.uniform1f(gl.getUniformLocation(this.terrain, "u_cell"), scene.map.cell);
        gl.uniform1f(gl.getUniformLocation(this.terrain, "u_fogOn"), view.perspective === 0 ? 0 : 1);
        gl.uniform1f(gl.getUniformLocation(this.terrain, "u_fogTexel"), 1 / scene.map.side);
        gl.uniform1f(gl.getUniformLocation(this.terrain, "u_reach"), (scene.rules.map.cliff_width + 0.5) / scene.map.side);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.field ?? null);
        gl.uniform1i(gl.getUniformLocation(this.terrain, "u_field"), 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.fog ?? null);
        gl.uniform1i(gl.getUniformLocation(this.terrain, "u_fog"), 1);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.relief ?? null);
        gl.uniform1i(gl.getUniformLocation(this.terrain, "u_relief"), 2);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindVertexArray(this.quad ?? null);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        this.collect(view, scene, pixel);
        gl.useProgram(this.sprites);
        gl.uniform4f(gl.getUniformLocation(this.sprites, "u_view"), camera.x, camera.y, 2 / camera.span, 2 / spanY);
        gl.uniform1f(gl.getUniformLocation(this.sprites, "u_pixel"), pixel);
        const premultiply = gl.getUniformLocation(this.sprites, "u_premultiply");
        gl.bindVertexArray(this.instanced ?? null);
        gl.enable(gl.BLEND);
        if (this.supplyBatch.count > 0) {
            // Why: 补给范围取各圆的最大值而不是叠加，重叠处不加深（《引擎实现说明》8.6）。
            gl.uniform1f(premultiply, 1);
            gl.blendEquation(gl.MAX);
            this.drawBatch(gl, this.supplyBatch);
            gl.blendEquation(gl.FUNC_ADD);
        }
        gl.uniform1f(premultiply, 0);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        this.drawBatch(gl, this.links);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this.drawBatch(gl, this.under);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        this.drawBatch(gl, this.glow);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this.drawBatch(gl, this.over);
        gl.bindVertexArray(null);
        this.labels(view, scene, pixel);
    }

    private text(context: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
        context.strokeText(text, x, y);
        context.fillStyle = color;
        context.fillText(text, x, y);
    }

    private labels(view: View, scene: Scene, pixel: number): void {
        const context = this.overlay.getContext("2d");
        if (context === null) {
            return;
        }
        context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        context.clearRect(0, 0, this.width, this.height);
        context.textAlign = "center";
        context.lineJoin = "round";
        context.lineWidth = 3;
        context.strokeStyle = "rgba(8, 10, 12, 0.75)";
        context.font = "12px system-ui, sans-serif";
        const viewport = { width: this.width, height: this.height };
        const { occupations, wrecks } = view.next;
        for (let i = 0; i < occupations.rows; i++) {
            const [x, y] = toScreen(view.camera, viewport, occupations.x[i]!, occupations.y[i]!);
            const percent = Math.floor(100 * occupations.held_ms[i]! / (scene.rules.tactics?.occupy_ms ?? 1));
            this.text(context, "队伍 " + occupations.team[i] + " · " + percent + "%", x, y - 11, "#ffdb75");
        }
        for (let i = 0; i < wrecks.rows; i++) {
            const [x, y] = toScreen(view.camera, viewport, wrecks.x[i]!, wrecks.y[i]!);
            this.text(context, wrecks.energy[i] ? "◆" : "✚", x, y, wrecks.energy[i] ? "#ffcb55" : "#54efaa");
        }
        const structures = view.next.structures;
        const core = scene.structure_kinds.indexOf("core");
        for (let index = 0; index < structures.rows; index += 1) {
            if (structures.kind[index] !== core || !visibleTo(structures.seen[index]!, structures.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const owner = structures.owner[index]!;
            const [sx, sy] = toScreen(view.camera, viewport, structures.x[index]!, structures.y[index]! + structures.half[index]! * 1.6);
            this.text(context, playerName(scene, owner), sx, sy + 6, css(playerColor(scene, owner), 1));
        }
        for (const { row, x, y, text, color } of notices(view)) {
            const rise = row < 0 ? scene.rules.strike?.radius ?? 0 : Math.max(structures.half[row]!, ICON_HALF_PIXELS * pixel);
            const [sx, sy] = toScreen(view.camera, viewport, x, y - rise);
            this.text(context, text, sx, sy - 8, css(color, 1));
        }
        for (const [player, marks] of view.notes.marks) {
            for (const mark of marks) {
                if (mark.label !== undefined) {
                    const [sx, sy] = toScreen(view.camera, viewport, mark.x, mark.y);
                    this.text(context, mark.label, sx, sy - 14, css(playerColor(scene, player), 1));
                }
            }
        }
        context.font = "bold 13px system-ui, sans-serif";
        const hub = scene.structure_kinds.indexOf("hubstation");
        eachRecent(view, RISE_TICKS, (frame, age) => {
            if (frame.tick % SETTLE_TICKS !== 0) {
                return;
            }
            const s = frame.structures;
            for (let index = 0; index < s.rows; index += 1) {
                const points = hubRate(scene, frame, index);
                if (s.kind[index] !== hub || !points || !visibleTo(s.seen[index]!, s.owner[index]!, scene, view.perspective)) {
                    continue;
                }
                const [sx, sy] = toScreen(view.camera, viewport, s.x[index]!, s.y[index]! - Math.max(s.half[index]!, ICON_HALF_PIXELS * pixel));
                context.globalAlpha = 1 - age / RISE_TICKS;
                this.text(context, `+${points}`, sx, sy - 4 - age * 0.8, css(playerColor(scene, s.owner[index]!), 1));
            }
        });
        context.globalAlpha = 1;
        context.strokeStyle = "rgba(8, 10, 12, 0.95)";
        context.lineWidth = 4;
        for (const outage of this.power?.outages ?? []) {
            if (!pointVisible(view, outage.x, outage.y)) {
                continue;
            }
            const [sx, sy] = toScreen(view.camera, viewport, outage.x, outage.y);
            context.globalAlpha = Math.min(1, 2 * (1 - outage.age / OUTAGE.ticks));
            this.text(context, `断电 ${outage.count} 座`, sx, sy - Math.max(18, 3000 / pixel), "#c9d3ff");
        }
        context.strokeStyle = "rgba(8, 10, 12, 0.75)";
        context.lineWidth = 3;
        context.globalAlpha = 1;
        if (view.layers.network) {
            context.font = "bold 11px system-ui, sans-serif";
            for (let index = 0; index < structures.rows; index += 1) {
                const cut = structures.cut[index]!;
                const size = Math.max(structures.half[index]!, ICON_HALF_PIXELS * pixel);
                if (cut === 0 || (size / pixel < DETAIL_HALF_PIXELS && cut < 5)) {
                    continue;
                }
                const [sx, sy] = toScreen(view.camera, viewport, structures.x[index]!, structures.y[index]! - size * 1.6);
                this.text(context, `割点 ${cut}`, sx, sy - 2, css(WARNING, 1));
            }
        }
    }

    ground(camera: Camera, x: number, y: number): [number, number] {
        return toWorld(camera, { width: this.width, height: this.height }, x, y);
    }

    project(camera: Camera, x: number, y: number): [number, number] {
        return toScreen(camera, { width: this.width, height: this.height }, x, y);
    }

    pick(x: number, y: number): Pick {
        const [wx, wy] = toWorld(this.camera, { width: this.width, height: this.height }, x, y);
        const minimum = (ICON_HALF_PIXELS * this.camera.span) / this.width;
        return { x: wx, y: wy, id: this.last === undefined ? 0 : pickAt(this.last, wx, wy, minimum) };
    }

    dispose(): void {
        this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
        this.canvas.remove();
        this.overlay.remove();
        this.gl = undefined;
    }
}

export function create(): Renderer {
    return new WebglRenderer();
}
