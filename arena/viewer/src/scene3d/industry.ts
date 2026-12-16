import type { Builder } from "./kit.js";
import { Maker, P, coat, type Model } from "./parts.js";

const SIGNS = [-1, 1];
const QUARTER = Math.PI * 0.5;

function rail(body: Builder, x: number, y: number, z: number, length: number): void {
    for (const t of [-0.5, 0, 0.5]) coat(body, P.steel).block(x + t * length, y, z, 0.034, 0.42, 0.037);
    coat(body, P.hazard).block(x, y + 0.392, z, length + 0.03, 0.035, 0.038);
    coat(body, P.gunmetal).block(x, y + 0.19, z, length + 0.03, 0.025, 0.03);
}

function ladder(body: Builder, x: number, z: number, low: number, high: number): void {
    for (const side of SIGNS) coat(body, P.hazard).block(x + side * 0.128, low, z, 0.027, high - low, 0.032);
    for (let y = low + 0.05; y < high; y += 0.146) coat(body, P.steel).block(x, y, z, 0.255, 0.022, 0.024);
}

function louvers(body: Builder, x: number, y: number, z: number, w: number, h: number, n: number): void {
    coat(body, P.dark).block(x, y, z, w, h, 0.075);
    for (let i = 0; i < n; i++) coat(body, P.steel).block(x, y + (i + 0.5) * h / n, z + 0.04, w * 0.91, h * 0.41 / n, 0.047);
}

function crate(body: Builder, x: number, y: number, z: number, size: number): void {
    body.at(x, y, z, 0).scale(size);
    coat(body, P.olive).slab(0, 0, 0, 1.24, 0.72, 0.87, 0.062);
    coat(body, P.webbing).slab(0, 0.595, 0, 1.27, 0.119, 0.887, 0.03);
    for (const sign of SIGNS) {
        coat(body, P.rim).block(sign * 0.42, 0.04, 0, 0.073, 0.69, 0.901);
        coat(body, P.black).block(0, 0.45, sign * 0.435, 0.29, 0.047, 0.045);
        coat(body, P.trim).block(-0.16, 0.25, sign * 0.436, 0.21, 0.117, 0.015);
    }
    body.pop().pop();
}

function stencil(body: Builder, x: number, y: number, z: number, size: number, number: number): void {
    body.at(x, y, z, 0).scale(size);
    const bars = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];
    const segments = [[0, 0.93, 0.42, 0.13], [0.21, 0.74, 0.12, 0.36], [0.21, 0.26, 0.12, 0.36], [0, 0.07, 0.42, 0.13],
        [-0.21, 0.26, 0.12, 0.36], [-0.21, 0.74, 0.12, 0.36], [0, 0.5, 0.42, 0.105]] as const;
    coat(body, P.pale);
    for (const side of SIGNS) {
        const mask = bars[side < 0 ? Math.floor(number / 10) : number % 10]!;
        for (let i = 0; i < segments.length; i++) {
            if ((mask & (1 << i)) === 0) continue;
            const [dx, h, w, b] = segments[i]!;
            const centre = dx + side * 0.335 - (mask === 0x06 ? 0.21 : 0);
            const l = centre - w / 2;
            const r = centre + w / 2;
            body.quad([l, h - b / 2, 0], [r, h - b / 2, 0], [r, h + b / 2, 0], [l, h + b / 2, 0]);
        }
    }
    body.pop().pop();
}

function mast(body: Builder, team: Builder, x: number, y: number, z: number, length: number): void {
    coat(body, P.gunmetal).prism(x, y, z, 0.051, 0.025, length, 7, 0);
    coat(body, P.trim).prism(x, y + length, z, 0.044, 0.042, 0.05, 6, 0);
    team.at(x, y + length - 0.06, z, 0.89);
    for (let i = 0; i < 12; i++) {
        const left = i / 12;
        const right = (i + 1) / 12;
        const point = (u: number, v: number): number[] => [u * 1.02, -0.53 * v - u * (0.128 + 0.027 * v), u * 0.114 * Math.sin(u * 10.6 + v * 0.87)];
        for (let k = 0; k < 4; k++) {
            const a = point(left, k / 4);
            const b = point(right, k / 4);
            const c = point(right, (k + 1) / 4);
            const d = point(left, (k + 1) / 4);
            const bright = i === 2 || i === 4 ? 1.86 : 0.88;
            team.paint([bright, bright, bright]).finish(0.04, 0.87, 2);
            team.quad(a, b, c, d).quad(d, c, b, a);
        }
    }
    team.pop();
    coat(team, P.team);
}

function roof(body: Builder, team: Builder, x: number): void {
    for (let k = 1; k < 20; k++) {
        const t = Math.PI * k / 20;
        const dx = 1.348 * Math.cos(t);
        const y = 1.753 + 0.849 * Math.sin(t);
        coat(body, k % 5 === 0 ? P.steel : P.gunmetal).beam([x + dx, y, -2.607], [x + dx, y, 2.607], 0.032, 5);
    }
    for (const side of SIGNS) {
        for (const at of [-2.56, 2.56]) {
            for (let i = 0; i < 4; i++) {
                const t = Math.PI * i / 8;
                const u = t + Math.PI / 8;
                team.beam([x + side * 1.35 * Math.cos(t), 1.75 + 0.85 * Math.sin(t), at],
                    [x + side * 1.35 * Math.cos(u), 1.75 + 0.85 * Math.sin(u), at], 0.142, 6);
            }
        }
        const lip = x + side * 0.875;
        coat(body, P.steel).at(lip, 2.37, 0, 0).tilt(-0.51 * side);
        for (let j = 0; j < 3; j++) {
            const z = -1.04 + j * 1.04;
            coat(body, P.dark).slab(0, 0, z, 0.55, 0.069, 0.86, 0.024);
            coat(body, P.glass).block(0, 0.06, z, 0.45, 0.016, 0.82);
            for (const step of [-0.24, 0, 0.24]) coat(body, P.steel).block(0, 0.074, z + step, 0.50, 0.018, 0.025);
        }
        body.pop().pop();
    }
}

function factory(body: Builder, team: Builder, glow: Builder): void {
    coat(body, P.slab).slab(0, -0.15, 0, 5.85, 0.25, 5.83, 0.045);
    for (const side of SIGNS) {
        const x = side * 1.42;
        roof(body, team, x);
        for (let k = 0; k < 3; k++) {
            const cx = x + 0.861 * (k - 1);
            coat(body, P.concrete).slab(cx, -0.12, 3.19, 0.85, 0.23, 1.14, 0.026);
            coat(body, P.black).block(cx, 0.103, 3.13, 0.73, 0.016, 0.089);
            for (let j = -5; j <= 5; j++) coat(body, P.gunmetal).block(cx + 0.063 * j, 0.118, 3.13, 0.024, 0.008, 0.09);
            if (k === 1) continue;
            coat(body, P.hazard).block(cx, 0.107, 3.47, 0.058, 0.014, 0.412);
            coat(body, P.steel).slab(cx, 0.18, 2.734, 0.247, 0.32, 0.133, 0.023);
            coat(body, P.dark).prism(cx, 0.12, 2.92, 0.068, 0.052, 0.51, 8, 0);
            for (const y of [0.29, 0.48]) coat(body, P.hazard).prism(cx, y, 2.92, 0.066, 0.066, 0.083, 8, 0);
        }
        team.block(x, 1.66, 2.716, 2.23, 0.105, 0.11);
        coat(body, P.gunmetal).slab(x, 1.612, 2.795, 2.01, 0.068, 0.455, 0.026);
        for (const sign of SIGNS) {
            const edge = x + sign * 1.106;
            coat(body, P.dark).block(edge, 0.196, 2.634, 0.136, 1.377, 0.121);
            for (let k = 0; k < 6; k++) {
                const level = 0.248 + 0.19 * k;
                coat(body, P.hazard).beam([edge - 0.061, level, 2.698], [edge + 0.061, level + 0.077, 2.698], 0.071, 4);
            }
            coat(body, P.dark).slab(x + sign * 0.856, 1.383, 2.747, 0.17, 0.186, 0.101, 0.017);
            glow.block(x + sign * 0.856, 1.439, 2.803, 0.101, 0.068, 0.02);
            for (const r of [-1, 0, 1]) coat(body, P.gunmetal).block(x + sign * 0.45 + 0.167 * r, 1.862, 2.668, 0.02, 0.296, 0.033);
        }
        for (let i = -2; i <= 2; i++) {
            const z = i * 1.04;
            const out = side * 2.775;
            coat(body, P.gunmetal).slab(out, 0.085, z - 0.48, 0.15, 1.66, 0.099, 0.033);
            for (const j of [-0.166, 0.166]) coat(body, P.steel).block(out, 0.894, z + j, 0.019, 0.454, 0.03);
            if (i === 0 && side > 0) continue;
            coat(body, P.steel).slab(out, 0.113, z, 0.196, 0.55, 0.83, 0.022);
            coat(body, P.dark).block(side * 2.884, 0.222, z, 0.017, 0.314, 0.627);
            for (let k = 0; k < 5; k++) coat(body, P.steel).block(side * 2.903, 0.262 + 0.056 * k, z, 0.033, 0.028, 0.542);
        }
        coat(body, P.copper).beam([side * 2.813, 0.77, -2.49], [side * 2.813, 0.77, 2.49], 0.071, 7);
        coat(body, P.dark).block(x, 0.19, -2.645, 2.24, 1.3, 0.11);
        body.at(x, 0.0, -2.71, Math.PI);
        louvers(body, 0.46, 0.36, 0, 0.99, 0.91, 9);
        louvers(body, -0.61, 0.36, 0, 0.97, 0.91, 9);
        body.pop();
    }
    coat(body, P.dark).slab(0, 2.01, 0, 0.43, 0.21, 5.26, 0.038);
    coat(body, P.copper).beam([-0.084, 2.253, -2.45], [-0.084, 2.253, 2.5], 0.133, 8);
    coat(body, P.steel).beam([0.082, 2.253, -2.45], [0.082, 2.253, 2.5], 0.12, 8);
    coat(body, P.dark).prism(2.30, 2.77, -2.2, 0.54, 0.55, 0.092, 12, 0);
    for (let k = 0; k < 8; k++) {
        const a = k * QUARTER * 0.5;
        body.at(2.3, 2.855, -2.2, a);
        coat(body, P.hazard).block(0, 0, 0.509, 0.025, 0.37, 0.025);
        body.block(0, 0.34, 0.509, 0.452, 0.027, 0.03);
        body.pop();
    }
    ladder(body, 2.31, -2.637, 0.17, 3.31);
    mast(body, team, -2.58, 1.92, -1.86, 1.59);
    crate(body, -2.99, 0.06, -2.06, 0.47);
}

function core(body: Builder, team: Builder, glow: Builder): void {
    coat(body, P.slab).prism(0, -0.18, 0, 4.36, 4.28, 0.32, 16, Math.PI / 16);
    coat(body, P.dark).prism(0, 4.729, 0, 1.61, 1.64, 0.096, 16, Math.PI / 16);
    for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4;
        body.at(0, 0, 0, a);
        team.at(0, 0, 0, a);
        glow.at(0, 0, 0, a);
        rail(body, 0, 4.819, 1.49, 1.221);
        for (const sign of SIGNS) {
            const offset = sign * 0.456;
            coat(body, P.steel).beam([offset, 4.62, 1.343], [offset * 0.7, 4.16, 0.794], 0.065, 5);
            coat(body, P.copper).beam([offset, 2.362, 1.525], [offset, 2.832, 1.368], 0.082, 6);
            coat(body, P.copper).beam([offset, 2.832, 1.368], [offset * 1.63, 3.131, 0.98], 0.083, 6);
            coat(body, P.dark).slab(sign * 0.83, 1.765, 2.48, 0.234, 0.38, 0.438, 0.033);
            glow.block(sign * 0.83, 1.945, 2.703, 0.134, 0.049, 0.014);
        }
        coat(body, P.concrete).slab(0, 0.068, 3.73, 1.74, 0.227, 0.85, 0.063);
        coat(body, P.steel).block(0, 0.287, 3.607, 1.54, 0.071, 0.51);
        coat(body, P.dark).slab(0, 0.278, 3.728, 1.285, 0.499, 0.224, 0.053);
        team.block(0, 0.475, 3.856, 1.11, 0.203, 0.034);
        for (const x of [-0.39, 0.39]) coat(body, P.slab).block(x, 0.355, 3.883, 0.104, 0.368, 0.042);
        if (i % 2 === 0) {
            stencil(body, -0.019, 0.506, 3.877, 0.155, 1 + i);
            for (let step = 0; step < 3; step++) {
                coat(body, P.slab).block(0, 0, 4.197 + 0.149 * step, 1.31, 0.262 - step * 0.078, 0.161);
            }
        } else {
            louvers(body, 0, 0.405, 3.854, 0.646, 0.282, 4);
        }
        coat(body, P.dark).slab(0, 1.938, 2.264, 0.983, 0.209, 0.312, 0.026);
        for (const side of SIGNS) team.block(0.382 * side, 2.114, 2.264, 0.131, 0.059, 0.259);
        for (let j = 0; j < 5; j++) coat(body, P.trim).block(-0.21 + 0.105 * j, 2.142, 2.268, 0.038, 0.023, 0.185);
        body.pop();
        team.pop();
        glow.pop();
    }
    for (let k = 0; k < 4; k++) {
        body.at(0, 0, 0, k * QUARTER);
        ladder(body, 1.36, 0.151, 2.378, 5.022);
        coat(body, P.black).block(1.33, 2.33, 0, 0.54, 0.137, 0.44);
        for (let j = 0; j < 4; j++) {
            coat(body, P.steel).beam([1.382, 2.672 + 0.54 * j, 0.157], [0.985, 2.672 + 0.54 * j, 0.716], 0.045, 5);
        }
        body.pop();
    }
    mast(body, team, -2.51, 1.93, 0.667, 2.817);
    for (const sign of SIGNS) {
        const z = sign * 0.46;
        coat(body, P.gunmetal).prism(2.51, 1.92, z, 0.116, 0.063, 0.913, 7, 0);
        coat(body, P.steel).prism(2.51, 2.8, z, 0.04, 0.018, 0.967 + 0.276 * sign, 6, 0);
        glow.prism(2.51, 3.767 + 0.276 * sign, z, 0.049, 0.023, 0.094, 6, 0);
    }
}

function relay(body: Builder, team: Builder, glow: Builder): void {
    coat(body, P.slab).slab(0, -0.18, 0, 2.896, 0.268, 2.90, 0.074);
    for (const side of SIGNS) {
        const z = side * 1.047;
        for (const x of [-1.05, 1.05]) {
            coat(body, P.gunmetal).slab(x, 0.329, z, 0.425, 0.079, 0.417, 0.034);
            for (const dx of [-0.145, 0.145]) coat(body, P.steel).prism(x + dx, 0.395, z + side * 0.125, 0.031, 0.031, 0.049, 6, 0);
        }
        for (const level of [1.467, 2.86, 4.139]) {
            const extent = 1.083 - (level - 0.3) * 0.15;
            coat(body, P.steel).block(0, level, side * extent, 2 * extent, 0.071, 0.067);
            for (const sign of SIGNS) team.block(sign * extent, level - 0.044, side * extent, 0.166, 0.172, 0.168);
        }
        const edge = side * 0.453;
        coat(body, P.copper).beam([edge, 1.116, 0.09], [edge * 0.65, 3.926, -0.12], 0.045, 5);
        coat(body, P.dark).block(side * 1.251, 4.473, 0.01, 0.042, 0.726, 0.039);
        coat(body, P.steel).slab(side * 1.121, 5.196, 0, 0.39, 0.066, 0.252, 0.022);
        glow.block(side * 1.263, 5.268, 0, 0.057, 0.054, 0.062);
    }
    body.at(-0.373, 0, 0.898, 0);
    coat(body, P.dark).slab(0, 0.093, 0, 0.565, 0.756, 0.412, 0.054);
    louvers(body, 0, 0.185, 0.215, 0.427, 0.325, 5);
    stencil(body, 0, 0.577, 0.214, 0.151, 7);
    body.pop();
    rail(body, 0, 4.25, 0.531, 1.28);
    crate(body, 0.407, 0.099, 1.02, 0.421);
    for (let j = 0; j < 2; j++) {
        const sign = j * 2 - 1;
        const half = 0.379 * sign;
        coat(body, P.ceramic).slab(0.351, 5.36, half, 0.136, 0.582, 0.181, 0.03);
        coat(body, P.steel).beam([half, 4.182, 0.281], [1.25 * sign, 4.485, 0.02], 0.023, 4);
    }
}

function extractor(body: Builder, team: Builder, glow: Builder): void {
    for (const sign of SIGNS) {
        const z = sign * 0.852;
        coat(body, P.gunmetal).slab(0, 2.366, z, 1.99, 0.104, 0.453, 0.028);
        rail(body, 0, 2.47, z * 1.217, 1.86);
        coat(body, P.dark).beam([sign * 0.772, 1.69, 0.338], [sign * 0.771, 2.418, 0.917], 0.078, 5);
        coat(body, P.hazard).block(sign * 0.916, 2.391, 0, 0.081, 0.059, 1.584);
        team.block(sign * 0.412, 3.911, 0, 0.11, 0.174, 0.75);
        coat(body, P.steel).beam([1.15, 1.677, 1.1 + sign * 0.574], [0.412, 1.677, 1.1 + sign * 0.574], 0.09, 8);
        coat(body, P.copper).beam([0.412, 1.681, 1.1 + sign * 0.574], [0.412, 0.409, 1.1 + sign * 0.574], 0.094, 8);
        coat(body, P.gunmetal).slab(0.412, 0.409, 1.1 + sign * 0.574, 0.243, 0.177, 0.227, 0.037);
    }
    coat(body, P.steel).slab(0, 3.862, 0, 1.41, 0.078, 1.23, 0.034);
    for (const z of [-0.597, 0.597]) rail(body, 0, 3.941, z, 1.33);
    ladder(body, -0.471, 1.061, 0.602, 2.882);
    body.at(-0.621, 0, -0.161, -QUARTER);
    ladder(body, 0, 0, 2.409, 4.217);
    body.pop();
    for (const phi of [0, QUARTER, -QUARTER]) {
        body.at(1.15, 0.0, 1.1, phi);
        coat(body, P.dark).slab(0, 1.029, 0.545, 0.373, 0.311, 0.059, 0.021);
        stencil(body, 0, 1.084, 0.58, 0.189, 3);
        body.pop();
    }
    glow.block(-0.558, 1.573, 1.527, 0.092, 0.059, 0.067);
    for (const z of [1.223, 0.987, 0.811]) coat(body, P.gunmetal).block(-1.552, 0.85, z, 0.108, 0.397, 0.079);
    const x = -1.193;
    coat(body, P.steel).block(x, 0.678, -1.28, 0.524, 0.898, 0.427);
    coat(body, P.black).prism(x, 1.577, -1.28, 0.214, 0.166, 0.439, 8, 0);
    coat(body, P.hazard).prism(x, 1.891, -1.28, 0.182, 0.182, 0.073, 8, 0);
    coat(body, P.steel).beam([x, 1.668, -1.28], [0.176, 1.668, -1.28], 0.134, 8);
    body.beam([0.176, 1.668, -1.28], [0.176, 0.433, -1.28], 0.134, 8);
}

function station(body: Builder, team: Builder, glow: Builder): void {
    for (let i = 0; i < 6; i++) {
        const a = Math.PI * i / 3;
        body.at(0, 0, 0, a);
        team.at(0, 0, 0, a);
        glow.at(0, 0, 0, a);
        coat(body, P.dark).slab(0, 1.079, 1.96, 0.777, 0.692, 0.481, 0.044);
        louvers(body, 0, 1.141, 2.201, 0.551, 0.367, 6);
        team.block(0, 1.624, 2.203, 0.727, 0.107, 0.056);
        glow.block(-0.218, 1.527, 2.212, 0.12, 0.046, 0.03);
        coat(body, P.steel).beam([0, 1.497, 1.971], [0, 2.503, 0.322], 0.079, 6);
        coat(body, P.copper).beam([0, 1.29, 0.61], [0, 3.848, 0.302], 0.059, 8);
        rail(body, 0, 3.238, 0.663, 0.76);
        body.pop();
        team.pop();
        glow.pop();
    }
    coat(body, P.dark).prism(0, 3.146, 0, 0.774, 0.778, 0.095, 6, 0);
    for (let k = 0; k < 3; k++) {
        const y = 2.512 + k * 0.19;
        coat(body, P.steel).prism(0, y, 0, 0.492, 0.459, 0.127, 12, 0);
        glow.prism(0, y + 0.117, 0, 0.456, 0.478, 0.049, 12, 0);
    }
}

function platform(body: Builder, team: Builder, glow: Builder, kind: string): void {
    const storage = kind === "depot";
    const raised = kind === "outpost";
    if (raised || storage) {
        coat(body, P.slab).slab(0, -0.103, 0, 3.57, 0.286, 3.33, 0.096);
        for (const sign of SIGNS) {
            body.at(1.673 * sign, storage ? 0.333 : 0.179, 0, QUARTER);
            rail(body, 0, 0, 0, 2.531);
            body.pop();
            coat(body, P.copper).beam([sign * 1.479, 0.299, 0.89], [sign * 0.662, raised ? 1.57 : 2.278, -0.118], 0.077, 7);
        }
        ladder(body, -0.752, 0.896, 0.194, storage ? 2.807 : 2.573);
        louvers(body, 0.636, 0.239, 1.072, 0.653, 0.544, 6);
        coat(body, P.gunmetal).slab(0.636, 0.177, 0.864, 0.776, 0.693, 0.409, 0.044);
        team.block(0.636, 0.813, 1.086, 0.653, 0.063, 0.036);
        crate(body, -1.184, storage ? 0.346 : 0.193, -1.014, 0.533);
        return;
    }
    const level = kind === "battery" ? 0.69 : 0.536;
    for (let i = 0; i < 4; i++) {
        body.at(0, 0, 0, QUARTER * i);
        glow.at(0, 0, 0, QUARTER * i);
        coat(body, P.steel).slab(0, 0.077, 1.895, 0.926, level - 0.066, 0.296, 0.037);
        louvers(body, 0, 0.146, 2.047, 0.66, 0.31, 5);
        coat(body, P.copper).beam([-0.452, 0.207, 1.898], [-1.201, 0.286, 1.313], 0.081, 6);
        glow.block(0, level - 0.063, 2.05, 0.651, 0.045, 0.04);
        body.pop();
        glow.pop();
    }
}

function ventilator(m: Maker, base: Builder, x: number, y: number, z: number, size: number): void {
    coat(base, P.black).prism(x, y - 0.063, z, size, size, 0.081, 16, 0);
    const rotor = m.joint("fan", "body", "rotor", [x, y, z], 1);
    coat(rotor, P.steel).prism(x, y, z, size * 0.19, size * 0.16, 0.082, 9, 0);
    for (let i = 0; i < 5; i++) {
        rotor.at(x, y + 0.043, z, i * 2 * Math.PI / 5);
        coat(rotor, i === 0 ? P.hazard : P.steel).beam([0.04, 0, 0], [size * 0.84, 0.028, size * 0.2], size * 0.24, 4);
        rotor.pop();
    }
    for (let i = 0; i < 12; i++) {
        base.at(x, y, z, i * Math.PI / 6);
        coat(base, P.gunmetal).block(0, -0.018, size, size * 0.53, 0.147, 0.036);
        if (i % 3 === 0) coat(base, P.black).beam([0, 0.119, 0], [0, 0.119, size], 0.027, 4);
        base.pop();
    }
}

function gates(m: Maker, base: Builder): void {
    for (const bay of SIGNS) {
        const center = bay * 1.42;
        const pallet = m.joint("pallet" + bay, "body", "dock", [bay, 0, 0], 0.816);
        coat(pallet, P.hazard).slab(center, 0.214, 1.727, 0.79, 0.122, 0.881, 0.017);
        coat(pallet, P.black).block(center, 0.236, 2.178, 0.483, 0.06, 0.013);
        crate(pallet, center, 0.338, 1.739, 0.597);
        if (bay === 1) crate(pallet, center, 0.774, 1.721, 0.472);
        for (const sign of SIGNS) {
            const gate = m.joint("door" + bay + "/" + sign, "body", "door", [bay, 0, 0], sign * 0.473);
            const x = center + sign * 0.373;
            coat(gate, P.steel).slab(x, 0.192, 2.738, 0.735, 1.134, 0.06, 0.014);
            coat(gate, P.dark).slab(x, 0.271, 2.774, 0.626, 0.982, 0.031, 0.019);
            for (let k = 0; k < 7; k++) coat(gate, P.gunmetal).block(x, 0.288 + k * 0.137, 2.793, 0.583, 0.127, 0.015);
            coat(gate, P.hazard).block(x, 0.418, 2.805, 0.607, 0.044, 0.016);
            coat(gate, P.black).block(x - sign * 0.29, 0.571, 2.805, 0.061, 0.258, 0.03);
            coat(gate, P.trim).block(x - sign * 0.29, 0.61, 2.831, 0.023, 0.183, 0.036);
            if (sign === 1) stencil(gate, x - 0.018, 0.697, 2.811, 0.297, bay < 0 ? 1 : 2);
        }
        for (const sign of SIGNS) {
            coat(base, P.black).block(center + sign * 1.093, 0.18, 2.831, 0.39, 1.16, 0.053);
            for (let j = 0; j < 7; j++) {
                coat(base, j % 2 ? P.gunmetal : P.hazard).beam([center + sign * 0.963, 0.216 + j * 0.157, 2.865], [center + sign * 1.212, 0.312 + j * 0.157, 2.865], 0.086, 4);
            }
        }
    }
    ventilator(m, base, 0, 2.405, 1.39, 0.386);
}

function pump(m: Maker, body: Builder): void {
    const lift = m.joint("pump", "body", "stroke", [0, 0, 0], 0.81);
    for (const x of [-0.401, 0.401]) {
        coat(body, P.steel).beam([x, 0.567, -1.056], [x, 2.458, -1.056], 0.087, 7);
        coat(body, P.black).prism(x, 0.631, -1.056, 0.126, 0.119, 0.44, 9, 0);
        coat(lift, P.hazard).prism(x, 1.148, -1.056, 0.104, 0.104, 0.317, 9, 0);
    }
    coat(lift, P.gunmetal).slab(0, 1.154, -1.057, 1.042, 0.241, 0.302, 0.041);
    coat(lift, P.steel).prism(0, 0.406, -1.057, 0.089, 0.089, 0.76, 9, 0);
    coat(body, P.dark).prism(0, 0.551, -1.057, 0.133, 0.13, 0.592, 9, 0);
    for (const x of [-0.24, 0, 0.24]) coat(lift, P.hazard).beam([x, 1.166, -1.221], [x + 0.142, 1.36, -1.221], 0.076, 4);
    for (const k of [0, 1]) {
        const z = 1.13 + k * 0.143;
        coat(lift, P.gunmetal).slab(0.387, 1.426, z, 0.428, 0.16, 0.104, 0.02);
        coat(body, P.steel).prism(0.4, 0.629, z, 0.031, 0.031, 1.852, 6, 0);
    }
}

function elevator(m: Maker, body: Builder, depot: boolean): void {
    const floor = depot ? 0.364 : 2.408;
    const reach = depot ? 1.43 : 1.72;
    const lift = m.joint("cargo", "body", "lift", [0, 0, 0], reach);
    const x = depot ? -0.21 : 0;
    const z = depot ? 1.126 : 1.969;
    for (const edge of SIGNS) {
        const px = x + edge * 0.383;
        coat(body, P.dark).block(px, floor - 0.094, z - 0.291, 0.088, reach + 0.86, 0.117);
        coat(body, P.steel).block(px, floor - 0.044, z - 0.211, 0.037, reach + 0.797, 0.053);
        coat(lift, P.hazard).block(px, floor, z - 0.242, 0.134, 0.448, 0.152);
        coat(lift, P.steel).beam([px, floor + 0.439, z - 0.214], [px, floor + 0.063, z + 0.311], 0.05, 5);
    }
    coat(body, P.gunmetal).slab(x, floor + reach + 0.595, z - 0.269, 0.958, 0.148, 0.272, 0.031);
    coat(lift, P.steel).slab(x, floor, z, 0.972, 0.094, 0.716, 0.021);
    coat(lift, P.hazard).block(x, floor + 0.023, z + 0.364, 0.829, 0.056, 0.037);
    crate(lift, x, floor + 0.09, z, depot ? 0.441 : 0.48);
    rail(lift, x, floor + 0.089, z + 0.288, 0.775);
}

function windMeter(m: Maker, body: Builder): void {
    coat(body, P.steel).prism(-1.116, 5.232, 0, 0.04, 0.031, 0.52, 6, 0);
    const fan = m.joint("fan", "body", "rotor", [-1.116, 5.78, 0], -1);
    for (let j = 0; j < 3; j++) {
        fan.at(-1.116, 5.78, 0, j * 2 * Math.PI / 3);
        coat(fan, P.dark).beam([0, 0, 0], [0.322, 0, 0], 0.031, 4);
        coat(fan, P.hazard).oval(0.32, 0, 0, 0.087, 0.087, 0.066, 7);
        fan.pop();
    }
}

function mechanism(m: Maker, kind: string, body: Builder): void {
    switch (kind) {
        case "factory": gates(m, body); break;
        case "core": elevator(m, body, false); break;
        case "depot": elevator(m, body, true); break;
        case "extractor": pump(m, body); break;
        case "relay": windMeter(m, body); break;
        case "hubstation": ventilator(m, body, 0.0, 1.803, 1.98, 0.298); break;
        case "outpost": ventilator(m, body, 0.327, 2.508, -0.337, 0.334); break;
        case "turret":
        case "battery": {
            coat(body, P.gunmetal).slab(1.251, 0.053, 1.26, 0.71, 0.42, 0.74, 0.055);
            ventilator(m, body, 1.251, 0.509, 1.26, 0.302);
            break;
        }
    }
}

export function siteModel(kind: string): Model {
    const m = new Maker();
    const body = m.part("site", "body", "fixed");
    const team = m.part("paint", "team", "fixed");
    const glow = m.part("lamps", "light", "fixed");
    switch (kind) {
        case "factory": factory(body, team, glow); break;
        case "core": core(body, team, glow); break;
        case "relay": relay(body, team, glow); break;
        case "extractor": extractor(body, team, glow); break;
        case "hubstation": station(body, team, glow); break;
        case "fort":
            for (const side of SIGNS) {
                coat(body, P.crate).slab(side * 0.76, 0.16, -0.83, 0.61, 0.48, 0.56, 0.06);
                coat(body, P.steel).block(side * 0.76, 0.16, -0.83, 0.1, 0.5, 0.58);
            }
            break;
        case "supply_station":
            for (const side of SIGNS) {
                coat(body, P.steel).beam([side * 1.42, 1.35, 1.32], [side * 0.78, 2.04, 1.32], 0.06, 6);
                coat(body, P.hazard).block(side * 1.42, 0.52, 1.32, 0.16, 0.24, 0.16);
            }
            break;
        case "wall":
            for (const side of SIGNS) {
                coat(body, P.dark).block(0, 1.78, side * 0.41, 1.22, 0.018, 0.19);
                for (const x of [-0.46, 0, 0.46]) {
                    coat(body, P.hazard).block(x, 1.798, side * 0.41, 0.18, 0.018, 0.19);
                }
            }
            break;
        case "outpost":
        case "depot":
        case "turret":
        case "battery": platform(body, team, glow, kind); break;
    }
    mechanism(m, kind, body);
    return m.done(0, 0);
}
