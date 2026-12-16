import { type BufferGeometry } from "three";
import { Builder, linear, shade, type Rgb } from "./kit.js";
import type { Site } from "./rural.js";
import { FINISH } from "./weathering.js";

const WHITE = linear(0xd7c9ac);
const LIME = linear(0xb9af8e);
const SAND = linear(0xb3936a);
const STONE = linear(0x776954);
const TIMBER = linear(0x5a4030);
const OAK = linear(0x93704c);
const WINE = linear(0x8b4334);
const CLAY = linear(0xa55539);
const SLATE = linear(0x464647);
const GREEN = linear(0x3f574d);
const DARK = linear(0x282520);
const GLASS = linear(0x243234);
const ZINC = linear(0x75746a);
const STRAW = linear(0xc3994a);
const BOTH = [-1, 1];

function timber(m: Builder, color: Rgb): Builder {
    return m.finish(0, 1, FINISH.timber).paint(color);
}

function windowFrame(m: Builder, x: number, y: number, z: number, detail: boolean, shutters: boolean): void {
    m.at(x, y, z, 0);
    timber(m, DARK).block(0, 0, 0, 0.48, 0.65, 0.046);
    if (detail) {
        m.finish(0, 1, FINISH.glass).paint(GLASS).block(0, 0.032, 0.028, 0.38, 0.568, 0.019);
        timber(m, WHITE).block(0, 0, 0.044, 0.024, 0.64, 0.032);
        m.block(0, 0.35, 0.043, 0.395, 0.025, 0.031);
        m.paint(LIME).block(0, -0.052, 0.038, 0.58, 0.064, 0.136);
        m.paint(TIMBER).block(0, 0.648, 0.021, 0.58, 0.066, 0.078);
        if (shutters) for (const sign of BOTH) {
            m.at(sign * 0.233, 0, 0.041, -sign * 0.15);
            m.paint(GREEN).block(0.115 * sign, 0, 0, 0.216, 0.63, 0.041);
            for (const h of [0.106, 0.5]) m.paint(TIMBER).block(sign * 0.115, h, 0.027, 0.209, 0.028, 0.017);
            m.pop();
        }
    }
    m.pop();
}

function porch(m: Builder, z: number, detail: boolean): void {
    m.at(0, 0, z, 0);
    timber(m, DARK).block(0, 0.105, 0.021, 0.76, 1.29, 0.13);
    m.paint(GREEN).block(0, 0.13, 0.084, 0.628, 1.19, 0.035);
    m.paint(STONE).finish(0, 1, FINISH.masonry).block(0, -0.27, 0.36, 1.31, 0.436, 0.86);
    if (detail) {
        m.paint(LIME).block(0, -0.21, 0.86, 1.38, 0.292, 0.234);
        timber(m, TIMBER).block(0, 0.85, 0.102, 0.389, 0.34, 0.026);
        m.finish(0, 1, FINISH.glass).paint(GLASS).block(0, 0.89, 0.12, 0.339, 0.269, 0.017);
        m.finish(0, 1, FINISH.metal).paint(ZINC).block(0.23, 0.67, 0.108, 0.071, 0.049, 0.052);
        for (const x of BOTH) {
            timber(m, TIMBER).block(x * 0.53, 0.119, 0.71, 0.087, 1.37, 0.087);
            m.beam([x * 0.53, 1.11, 0.71], [x * 0.53, 1.45, 0.37], 0.072, 4);
        }
    }
    timber(m, TIMBER).extrude([[0, 1.58], [0, 1.665], [0.93, 1.49], [0.93, 1.393]], -0.71, 0.71);
    m.pop();
}

function ridge(m: Builder, w: number, d: number, y: number, rise: number, tone: Rgb, detail: boolean): void {
    const tip = y + rise;
    const lip = d + 0.215;
    const low = y - 0.215 * rise / d;
    const end = w + 0.172;
    m.finish(0, 1, FINISH.tiles).paint(tone);
    for (const s of BOTH) {
        m.extrude([[0, tip], [s * lip, low], [s * lip, low + 0.085], [0, tip + 0.085]], -end, end);
    }
    if (!detail) return;
    timber(m, shade(TIMBER, 0.83));
    for (const s of BOTH) {
        m.block(0, low - 0.05, lip * s, end * 2, 0.11, 0.068);
        for (const side of BOTH) m.beam([s * end, low - 0.033, side * lip], [s * end, tip + 0.034, 0], 0.143, 4);
        for (let x = -w + 0.074; x < w; x += 0.5) m.block(x, low - 0.077, s * (d + 0.078), 0.05, 0.09, 0.18);
    }
    m.finish(0, 1, FINISH.tiles).paint(shade(tone, 1.23)).beam([-end, tip + 0.079, 0], [end, tip + 0.079, 0], 0.141, 7);
}

function chimney(m: Builder, x: number, z: number, y: number, detail: boolean): void {
    m.finish(0, 1, FINISH.masonry).paint(WINE).block(x, y - 0.84, z, 0.387, 1.49, 0.32);
    m.paint(STONE).block(x, y + 0.63, z, 0.463, 0.119, 0.402);
    if (!detail) return;
    for (const s of BOTH) {
        m.paint(CLAY).prism(x + s * 0.101, y + 0.746, z, 0.082, 0.069, 0.18, 8, 0);
        m.paint(DARK).prism(x + s * 0.101, y + 0.922, z, 0.08, 0.08, 0.042, 8, 0);
    }
}

function house(m: Builder, tall: boolean, detail: boolean): void {
    const w = tall ? 2.27 : 1.94;
    const d = tall ? 1.65 : 1.45;
    const y = tall ? 3.07 : 1.95;
    const rise = tall ? 1.04 : 0.97;
    const tiles = tall ? SLATE : CLAY;
    m.finish(0, 1, FINISH.masonry).paint(STONE).block(0, -0.65, 0, 2 * w + 0.089, 0.965, 2 * d + 0.089);
    m.finish(0, 1, FINISH.plaster).paint(tall ? SAND : WHITE);
    m.extrude([[-d, 0.29], [-d, y], [0, y + rise], [d, y], [d, 0.29]], -w, w);
    ridge(m, w, d, y, rise, tiles, detail);
    chimney(m, -w * 0.65, -0.39, y + rise, detail);
    porch(m, d, detail);
    for (const side of BOTH) {
        m.at(0, 0, d * side, side === 1 ? 0 : Math.PI);
        for (const sign of BOTH) {
            windowFrame(m, w * 0.617 * sign, 0.683, 0, detail, true);
            if (tall) windowFrame(m, w * 0.617 * sign, 1.95, 0, detail, false);
            if (detail) timber(m, TIMBER).block(sign * (w - 0.025), 0.303, 0.029, 0.085, y - 0.32, 0.081);
        }
        if (tall) windowFrame(m, 0, 1.95, 0, detail, true);
        if (detail && tall) timber(m, TIMBER).block(0, 1.643, 0.021, w * 2, 0.112, 0.082);
        m.pop().at(w * side, 0, 0, side * Math.PI / 2);
        if (detail) {
            for (const sign of BOTH) {
                windowFrame(m, sign * 0.72, 0.68, 0, detail, false);
                if (tall) windowFrame(m, sign * 0.72, 1.95, 0, detail, false);
            }
            timber(m, TIMBER).block(0, y - 0.054, 0.02, 2 * d, 0.082, 0.08);
            m.block(0, y + 0.1, 0.021, 0.36, 0.391, 0.05);
            for (let i = 0; i < 5; i++) m.paint(OAK).block(0, y + 0.115 + i * 0.075, 0.064, 0.32, 0.032, 0.027);
            if (tall) for (const s of BOTH) m.beam([s * 1.24, y, 0.03], [s * 0.45, y + 0.734, 0.03], 0.102, 4);
        }
        m.pop();
    }
    if (detail && !tall) {
        m.at(0.21, y + 0.33, 0.87, Math.PI / 2);
        timber(m, LIME).extrude([[-0.42, 0], [-0.42, 0.51], [0, 0.78], [0.42, 0.51], [0.42, 0]], 0, 0.997);
        m.at(0.47, 0, 0, 0);
        ridge(m, 0.5, 0.42, 0.51, 0.27, CLAY, false);
        m.pop().at(-0.016, 0, 0, -Math.PI / 2);
        timber(m, DARK).block(0, 0.071, 0, 0.44, 0.389, 0.059);
        m.paint(WHITE).block(0, 0.071, 0.034, 0.031, 0.389, 0.025);
        m.pop().pop();
    }
}

const PANEL = linear(0xabaaa1);
const CONCRETE = linear(0x776f62);
const TRIM = linear(0xaba797);
const FRAME = linear(0x45443f);
const WINDOW = linear(0x415059);
const ROOF = linear(0x474a4b);

function balcony(m: Builder, x: number, y: number, detail: boolean, enclosed: boolean): void {
    m.at(x, y, -0.024, 0);
    m.finish(0, 1, FINISH.masonry).paint(CONCRETE).block(0, 0, 0.193, 1.016, 0.089, 0.495);
    m.finish(0, 1, FINISH.metal).paint(enclosed ? SLATE : GREEN).block(0, 0.085, 0.396, 0.98, 0.38, 0.052);
    for (const side of BOTH) m.block(side * 0.459, 0.085, 0.194, 0.046, 0.38, 0.383);
    if (enclosed) {
        m.paint(WINDOW).finish(0, 1, FINISH.glass).block(0, 0.467, 0.202, 0.935, 0.696, 0.387);
        m.paint(ROOF).finish(0, 1, FINISH.metal).block(0, 1.157, 0.216, 1.02, 0.061, 0.491);
    }
    if (detail) {
        m.paint(TRIM).finish(0, 1, FINISH.metal);
        m.block(0, 0.45, 0.407, 0.998, 0.039, 0.066);
        for (const s of BOTH) {
            m.block(s * 0.478, 0.458, 0.205, 0.032, 0.038, 0.437);
            if (enclosed) m.block(s * 0.472, 0.461, 0.21, 0.026, 0.687, 0.037);
        }
        for (let j = -2; j <= 2; j++) {
            m.block(j * 0.234, 0.097, 0.426, 0.027, enclosed ? 1.062 : 0.362, 0.027);
        }
        if (enclosed) m.block(0, 0.889, 0.427, 0.986, 0.024, 0.028);
    }
    m.pop();
}

function apartment(m: Builder, detail: boolean): void {
    const height = 5.53;
    const half = 2.731;
    m.finish(0, 1, FINISH.masonry).paint(CONCRETE).block(0, -0.62, 0, 5.52, 0.885, 3.169);
    m.finish(0, 1, FINISH.panel).paint(PANEL).block(0, 0.25, 0, 2 * half, height - 0.25, 3.11);
    for (let k = 0; k < 4; k++) {
        const depth = k < 2 ? 1.555 : half;
        const angle = [0, Math.PI, Math.PI * 0.5, -Math.PI * 0.5][k]!;
        m.at(0, 0, 0, angle).at(0, 0, depth, 0);
        for (let floor = 0; floor < 4; floor++) {
            const y = 0.25 + floor * 1.318;
            const cols = k < 2 ? 2 : 0;
            for (let j = -cols; j <= cols; j++) {
                const x = j * 1.093;
                const entrance = !floor && j === 0 && k !== 1;
                const dy = entrance ? 0.012 : 0.342;
                const h = entrance ? 1.029 : 0.639;
                const w = k < 2 ? 0.634 : 0.464;
                m.finish(0, 1, FINISH.metal).paint(FRAME).block(x, y + dy, 0.018, w + 0.087, h + 0.075, 0.063);
                if (!detail) continue;
                m.paint(entrance ? GREEN : (j + floor + k) % 3 ? WINDOW : GLASS)
                    .finish(0, 1, entrance ? FINISH.metal : FINISH.window).block(x, y + dy + 0.039, 0.056, w, h, 0.019);
                m.paint(TRIM).finish(0, 1, FINISH.metal);
                m.block(x, y + dy, 0.077, w + 0.162, 0.039, 0.111);
                m.block(x + w * 0.096, y + dy + 0.021, 0.074, 0.028, h, 0.017);
                m.block(x, y + dy + 0.7 * h, 0.074, w, 0.024, 0.019);
                if (entrance) {
                    m.paint(CONCRETE).finish(0, 1, FINISH.masonry);
                    m.block(0, y + 1.137, 0.231, 1.343, 0.092, 0.685);
                    for (let step = 0; step < 3; step++) m.block(0, y - (step + 1) * 0.115, 0.18 + step * 0.135, 1.196, 0.116, 0.45);
                }
            }
            if (k < 2 && floor) {
                const offset = k ? -1 : 1;
                balcony(m, -1.093 * offset, y, detail, (floor + k) % 2 > 0);
                if (floor > 1) balcony(m, 1.093 * offset, y, detail, floor === 2);
            }
        }
        m.finish(0, 1, FINISH.panel).paint(PANEL).block(0, height, -0.058, k < 2 ? 5.44 : 3.08, 0.222, 0.119);
        if (detail) {
            m.finish(0, 1, FINISH.metal).paint(ZINC).block(0, height + 0.217, -0.058, k < 2 ? 5.51 : 3.184, 0.034, 0.176);
            if (k < 2) for (const s of BOTH) m.paint(ZINC).prism(2.57 * s, 0.134, 0.063, 0.041, 0.041, height - 0.102, 7, 0);
        }
        m.pop().pop();
    }
    m.finish(0, 1, FINISH.roof).paint(ROOF).block(0, height, 0, 5.257, 0.035, 2.882);
    m.finish(0, 1, FINISH.panel).paint(LIME).block(-1.23, height, -0.316, 1.307, 0.766, 1.07);
    m.finish(0, 1, FINISH.metal).paint(SLATE).block(-1.23, height + 0.751, -0.316, 1.416, 0.084, 1.155);
    if (!detail) return;
    m.paint(IRON).block(-0.99, height + 0.026, 0.231, 0.367, 0.623, 0.047);
    for (const x of [0.17, 1.29, 1.88]) {
        const z = x < 1.5 ? 0.45 : -0.61;
        m.paint(FRAME).block(x, height + 0.027, z, 0.439, 0.263, 0.326);
        m.paint(ZINC).block(x, height + 0.284, z, 0.488, 0.051, 0.371);
        for (let j = 0; j < 3; j++) m.block(x, height + 0.086 + 0.061 * j, z + 0.168, 0.364, 0.023, 0.032);
    }
    m.paint(FRAME).prism(-1.62, height + 0.83, -0.65, 0.015, 0.011, 0.809, 6, 0);
    for (let j = 0; j < 3; j++) m.block(-1.62, height + 1.334 + j * 0.107, -0.65, 0.53 - j * 0.077, 0.012, 0.011);
}

function barn(m: Builder, detail: boolean): void {
    const w = 2.48;
    const d = 1.63;
    m.finish(0, 1, FINISH.masonry).paint(STONE).block(0, -0.58, 0, 5.04, 0.895, 3.34);
    timber(m, WINE).extrude([[-d, 0.26], [-d, 2.01], [0, 3.13], [d, 2.01], [d, 0.26]], -w, w);
    ridge(m, w, d, 2.01, 1.12, SLATE, detail);
    for (const sign of BOTH) {
        m.at(0, 0, d * sign, sign === 1 ? 0 : Math.PI);
        timber(m, DARK).block(0, 0.03, 0.03, 1.95, 1.694, 0.095);
        m.paint(TIMBER).block(0, 1.706, 0.103, 3.52, 0.094, 0.074);
        for (const s of BOTH) {
            const x = 0.67 * s;
            timber(m, shade(WINE, 0.77)).block(x, 0.087, 0.114, 0.924, 1.602, 0.121);
            m.paint(LIME).block(s * (w - 0.057), 0.3, 0.036, 0.129, 1.584, 0.108);
            if (!detail) continue;
            for (const du of BOTH) {
                m.block(x + du * 0.427, 0.091, 0.191, 0.058, 1.592, 0.05);
                m.beam([x + du * 0.406, 0.153, 0.19], [x - du * 0.406, 1.59, 0.19], 0.103, 4);
            }
            for (const y of [0.119, 1.59]) m.block(x, y, 0.19, 0.926, 0.071, 0.064);
            windowFrame(m, s * 1.84, 0.74, 0, true, false);
        }
        m.pop().at(w * sign, 0, 0, sign * Math.PI / 2);
        timber(m, LIME).block(0, 1.94, 0.02, 2 * d, 0.11, 0.081);
        m.paint(DARK).block(0, 2.057, 0.036, 0.71, 0.63, 0.062);
        if (detail) for (const s of BOTH) {
            timber(m, LIME).block(s * 0.397, 2.005, 0.081, 0.08, 0.76, 0.072);
            m.block(s * 1.518, 0.288, 0.032, 0.108, 1.76, 0.094);
            m.beam([s * 1.482, 1.939, 0.081], [s * 0.155, 0.368, 0.081], 0.122, 4);
            timber(m, WINE).block(s * 0.62, 2.083, 0.068, 0.354, 0.59, 0.089);
        }
        m.pop();
    }
    if (!detail) return;
    timber(m, WINE).block(0, 2.86, 0, 0.642, 0.679, 0.722);
    timber(m, DARK).block(0, 3.446, 0, 0.657, 0.32, 0.743);
    for (let i = 0; i < 4; i++) timber(m, LIME).block(0, 3.49 + i * 0.07, 0, 0.687, 0.025, 0.775);
    m.paint(SLATE).prism(0, 3.743, 0, 0.712, 0, 0.4, 4, Math.PI / 4);
    m.paint(ZINC).prism(0, 4.077, 0, 0.019, 0.019, 0.53, 6, 0);
    m.paint(IRON).block(0, 4.42, 0, 0.54, 0.043, 0.016);
    m.paint(RUST).block(-0.21, 4.35, 0, 0.172, 0.18, 0.021);
}

const IRON = linear(0x353731);
const RUST = linear(0x7f4a2b);

function silo(m: Builder, detail: boolean): void {
    for (const side of BOTH) {
        const h = side === 1 ? 4.4 : 3.4;
        m.at(1.07 * side, 0, -0.12 * side, 0);
        m.finish(0, 1, FINISH.masonry).paint(STONE).prism(0, -0.5, 0, 1.045, 1.018, 0.87, 12, 0);
        m.finish(0, 1, FINISH.metal).paint(side > 0 ? ZINC : LIME).prism(0, 0.35, 0, 0.942, 0.942, h - 0.35, detail ? 20 : 10, 0);
        m.paint(side > 0 ? WINE : SLATE).prism(0, h, 0, 1.042, 0.155, 0.59, 14, 0);
        m.paint(IRON).prism(0, h + 0.59, 0, 0.151, 0.151, 0.18, 8, 0);
        m.paint(ZINC).prism(0, h + 0.77, 0, 0.176, 0, 0.079, 8, 0);
        if (detail) {
            m.paint(IRON);
            for (let y = 0.39; y < h; y += 0.49) m.prism(0, y, 0, 0.955, 0.955, 0.041, 20, 0);
            for (const sign of BOTH) m.block(sign * 0.177, 0.1, 1, 0.036, h + 0.236, 0.042);
            for (let y = 0.18; y < h + 0.39; y += 0.162) m.block(0, y, 1.02, 0.379, 0.023, 0.036);
            m.paint(RUST).prism(-0.52, 0.23, 0.82, 0.047, 0.047, h, 7, 0);
        }
        m.pop();
    }
}

function mill(m: Builder, detail: boolean): void {
    const count = detail ? 16 : 10;
    m.finish(0, 1, FINISH.masonry).paint(STONE).prism(0, -0.67, 0, 1.66, 1.489, 1.18, count, Math.PI / count);
    m.finish(0, 1, FINISH.plaster).paint(WHITE).prism(0, 0.48, 0, 1.484, 0.947, 3.65, count, Math.PI / count);
    timber(m, TIMBER).prism(0, 3.856, 0, 1.106, 1.103, 0.353, count, 0);
    m.finish(0, 1, FINISH.tiles).paint(WINE).prism(0, 4.192, 0, 1.26, 0, 1.144, count, 0);
    m.paint(ZINC).finish(0, 1, FINISH.metal).prism(0, 5.263, 0, 0.045, 0.016, 0.458, 7, 0);
    timber(m, TIMBER).block(0, 0.084, 1.32, 0.73, 1.26, 0.37);
    m.paint(GREEN).block(0, 0.104, 1.494, 0.642, 1.15, 0.076);
    m.beam([0, 3.96, 0.9], [0, 3.96, 1.6], 0.259, 10);
    if (detail) {
        for (let k = 0; k < 4; k++) {
            m.at(0, 0, 0, Math.PI * 0.5 * k);
            timber(m, TIMBER).block(0, 2.37, 1.085, 0.49, 0.79, 0.219);
            windowFrame(m, 0, 2.431, 1.211, true, false);
            m.pop();
        }
        timber(m, OAK).prism(0, 3.36, 0, 1.195, 1.195, 0.076, 16, 0);
    }
    for (let k = 0; k < 4; k++) {
        m.at(0, 3.96, 1.7, 0).tilt(k * Math.PI * 0.5).finish(0, 1, FINISH.sails);
        m.paint(TIMBER).block(0.016, 0, 0, 0.103, 2.72, 0.076);
        m.paint(WHITE).block(-0.251, 0.849, 0.005, 0.476, 1.796, 0.016);
        if (detail) {
            m.paint(OAK).block(-0.488, 0.651, 0, 0.035, 2.037, 0.038);
            m.block(-0.247, 0.64, 0.014, 0.02, 2.04, 0.023);
            for (let i = 0; i < 12; i++) m.block(-0.226, 0.651 + i * 0.182, 0.018, 0.592, 0.027, 0.021);
        }
        m.pop().pop();
    }
    m.paint(IRON).finish(0, 1, FINISH.metal).beam([0, 3.96, 1.584], [0, 3.96, 1.869], 0.305, 10);
}

function fence(m: Builder): void {
    for (let i = 0; i < 5; i++) {
        const x = 1.29 * (i - 2);
        timber(m, TIMBER).block(x, -0.41, 0, 0.096, 1.06, 0.11);
        if (i !== 2) continue;
        m.beam([x, 0.565, 0], [x + 0.43, -0.12, 0], 0.105, 4);
    }
    for (const y of [0.21, 0.48]) timber(m, OAK).block(0, y, 0.059, 5.232, 0.098, 0.06);
}

function bales(m: Builder, detail: boolean): void {
    for (let r = 0; r < 2; r++) {
        for (let i = 0; i < 3 - r; i++) {
            m.at((i - 1 + r * 0.5) * 0.902, 0.364 + r * 0.757, 0, Math.PI / 2 + i * 0.048).tilt(Math.PI / 2);
            m.paint(STRAW).finish(0, 1, FINISH.straw).prism(0, -0.449, 0, 0.428, 0.428, 0.875, detail ? 12 : 7, 0);
            if (detail) for (const s of BOTH) m.paint(TIMBER).prism(0, -0.018 + s * 0.28, 0, 0.437, 0.437, 0.028, 12, 0);
            m.pop().pop();
        }
    }
}

function cask(m: Builder, x: number, y: number, z: number, size: number): void {
    m.at(x, y, z, 0).scale(size);
    timber(m, OAK).loft(0, 0, [[0, 0.195, 0.195, 0], [0.276, 0.231, 0.231, 0], [0.552, 0.195, 0.195, 0]], 10);
    m.paint(IRON).finish(0, 1, FINISH.metal);
    for (const level of [0.063, 0.27, 0.469]) {
        const r = level === 0.27 ? 0.237 : 0.216;
        m.prism(0, level, 0, r, r, 0.036, 10, 0);
    }
    timber(m, TIMBER).prism(0.095, 0.55, -0.006, 0.037, 0.037, 0.021, 6, 0);
    m.pop().pop();
}

function cart(m: Builder): void {
    for (const sign of BOTH) {
        const z = sign * 0.488;
        timber(m, TIMBER).block(0.39, 0.289, sign * 0.284, 2.23, 0.094, 0.075);
        m.beam([-0.187, 0.298, 0], [-0.187, 0.298, z * 1.19], 0.091, 6);
        for (let k = 0; k < 12; k++) {
            m.at(-0.187, 0.308, z, 0).tilt(k * Math.PI / 6);
            timber(m, OAK).block(0, 0, 0, 0.029, 0.308, 0.036);
            m.paint(IRON).finish(0, 1, FINISH.metal).block(0, 0.274, 0, 0.168, 0.039, 0.071);
            m.pop().pop();
        }
        for (let k = 0; k < 3; k++) {
            timber(m, k === 1 ? OAK : TIMBER).block(-0.181, 0.426 + k * 0.107, sign * 0.389, 1.28, 0.085, 0.047);
        }
        for (const x of [-0.707, 0.317]) m.block(x, 0.358, sign * 0.419, 0.054, 0.372, 0.057);
    }
    timber(m, OAK).block(-0.18, 0.342, 0, 1.32, 0.084, 0.823);
    for (const x of [-0.811, 0.444]) m.block(x, 0.414, 0, 0.056, 0.307, 0.755);
    cask(m, -0.41, 0.42, 0.092, 0.95);
    timber(m, SAND).block(0.103, 0.419, -0.014, 0.43, 0.403, 0.533);
}

function logs(m: Builder): void {
    timber(m, TIMBER).block(0, -0.124, 0, 1.692, 0.173, 0.457);
    for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 9 - row; col++) {
            const u = (col + row * 0.5 - 4) * 0.192;
            const length = 0.496 + 0.068 * Math.sin(37 * (row + 6 * col));
            m.at(u, 0.136 + row * 0.162, 0, Math.PI / 2).tilt(Math.PI / 2);
            timber(m, (row + col) % 3 === 1 ? TIMBER : DARK).prism(0, -length * 0.5, 0, 0.099, 0.097, length, 7, 0);
            m.paint((row + col) % 3 === 0 ? SAND : OAK).prism(0, -length * 0.5 - 0.004, 0, 0.076, 0.076, length + 0.008, 7, 0);
            m.pop().pop();
        }
    }
}

export function homestead(kind: Site, detail: boolean): BufferGeometry {
    const m = new Builder();
    switch (kind) {
        case "apartment": apartment(m, detail); break;
        case "cottage": house(m, false, detail); break;
        case "house": house(m, true, detail); break;
        case "barn": barn(m, detail); break;
        case "mill": mill(m, detail); break;
        case "silo": silo(m, detail); break;
        case "fence": fence(m); break;
        case "hay": bales(m, detail); break;
        case "casks":
            cask(m, -0.193, -0.076, -0.11, 1.09);
            cask(m, 0.256, -0.072, 0.051, 0.87);
            break;
        case "logs": logs(m); break;
        case "cart": cart(m); break;
    }
    return m.build();
}
