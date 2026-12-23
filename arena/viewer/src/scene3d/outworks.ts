import { hash } from "./heights.js";
import { crate, ladder, mast, rail } from "./industry.js";
import type { Builder } from "./kit.js";
import { Maker, P, coat, tower, type Model } from "./parts.js";

const SIDES = [-1, 1];
const WALL = 1.52;
const CORNER = 0.62;
const LAYER = 0.17;

// 圆角方形的沙袋墙上走过 s 之后的位置和走向。
function perimeter(s: number): [number, number, number] {
    const straight = 2 * (WALL - CORNER);
    const quarter = straight + CORNER * Math.PI * 0.5;
    const k = Math.floor(s / quarter);
    const rest = s - k * quarter;
    const a = Math.max(0, rest - straight) / CORNER;
    const x = WALL - CORNER + CORNER * Math.cos(a);
    const z = rest < straight ? rest - WALL + CORNER : WALL - CORNER + CORNER * Math.sin(a);
    const c = Math.cos(k * Math.PI * 0.5);
    const d = Math.sin(k * Math.PI * 0.5);
    return [x * c - z * d, x * d + z * c, (k + 1) * Math.PI * 0.5 + a];
}

function sandbags(body: Builder): void {
    const length = 4 * (2 * (WALL - CORNER) + CORNER * Math.PI * 0.5);
    const count = 21;
    coat(body, P.sack);
    for (let layer = 0; layer < 4; layer++) {
        for (let k = 0; k < count; k++) {
            const seed = layer * count + k;
            const [x, z, turn] = perimeter((((k + layer * 0.5) % count) * length) / count);
            // 朝 +x 的一面留出入口，最上一层隔几袋留一个射击口。
            if (x > 1 && Math.abs(z) < 0.47 - layer * 0.04) continue;
            if (layer === 3 && k % 5 < 2) continue;
            const l = 0.315 + 0.03 * hash(seed, 3);
            const w = 0.17 + 0.025 * hash(seed, 5);
            const inset = 1 - layer * 0.017 + 0.02 * (hash(seed, 9) - 0.5);
            body.at(x * inset, 0.13 + layer * LAYER, z * inset, -turn + 0.17 * (hash(seed, 7) - 0.5));
            body.loft(0, 0, [[-0.015, l * 0.87, w * 0.8, 0], [LAYER * 0.5, l, w, 0], [LAYER + 0.02, l * 0.78, w * 0.66, 0]], 8).pop();
        }
    }
}

// 一块布按 height(x, z) 垂下来，两面都画；holes 是破口的比例。
function drape(builder: Builder, x0: number, x1: number, z0: number, z1: number, columns: number, rows: number, holes: number, height: (x: number, z: number) => number): void {
    const point = (i: number, j: number): number[] => {
        const x = x0 + ((x1 - x0) * i) / columns;
        const z = z0 + ((z1 - z0) * j) / rows;
        return [x, height(x, z), z];
    };
    for (let i = 0; i < columns; i++) {
        for (let j = 0; j < rows; j++) {
            if (hash(i * 31 + j, 77) < holes) continue;
            const [a, b, c, d] = [point(i, j), point(i, j + 1), point(i + 1, j + 1), point(i + 1, j)] as const;
            builder.quad(a, b, c, d).quad(d, c, b, a);
        }
    }
}

export function fort(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    coat(body, P.earth).prism(0, -0.16, 0, 2.02, 1.78, 0.33, 18, 0);
    for (let k = -3; k <= 3; k++) coat(body, P.crate).block(k * 0.3, 0.155, 0, 0.22, 0.035, 2.05);
    sandbags(body);
    const net = (x: number, z: number): number => {
        const u = (x + 0.62) / 1.05;
        const v = z / 1.6;
        return 1.17 + 0.62 * Math.cos(u * 1.25) * Math.cos(v * 1.25) + 0.05 * Math.sin(x * 9.1 + z * 3.7) - 0.09 * Math.max(0, Math.sin(z * 7.3));
    };
    for (const z of [-1.36, 1.36]) {
        for (const x of [-1.5, 0.27]) coat(body, P.loop).beam([x, 0.1, z], [x, net(x, z), z], 0.055, 5);
    }
    coat(body, P.loop).beam([-0.62, 0.1, 0], [-0.62, net(-0.62, 0), 0], 0.065, 5);
    drape(coat(body, P.canvas), -1.67, 0.43, -1.6, 1.6, 10, 14, 0.09, net);
    // 对空识别布：铺在伪装网上，俯视时靠它认队伍。
    drape(team.finish(0, 0.9, 0.12), -1.12, -0.12, -0.92, 0.92, 5, 8, 0, (x, z) => net(x, z) + 0.035);
    coat(team, P.team);
    crate(body, 0.86, 0.17, 0.95, 0.5);
    crate(body, 0.83, 0.53, 0.97, 0.42);
    coat(body, P.olive).slab(0.95, 0.17, -0.9, 0.42, 0.5, 0.34, 0.03);
    coat(body, P.dark).beam([1.08, 0.66, -0.98], [1.08, 1.75, -0.98], 0.022, 4);
    mast(body, team, 1.42, 0.5, -1.42, 1.75);
    return m.done(2.3, 1.9);
}

// 枢纽的地基：混凝土板上嵌一圈队伍色的标线，四角各一盏矮灯。
export function pad(half: number): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const side = half * 2 - 0.12;
    const tile = side / 3;
    const r = half * 0.76;
    coat(body, P.dark).slab(0, -0.16, 0, side, 0.26, side, 0.1);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) coat(body, P.concrete).slab(i * tile, 0.08, j * tile, tile - 0.04, 0.09, tile - 0.04, 0.035);
    coat(body, P.gunmetal).prism(0, 0.13, 0, r, r * 0.985, 0.07, 40, 0);
    team.prism(0, 0.17, 0, r * 0.93, r * 0.93, 0.045, 40, 0);
    coat(body, P.slab).prism(0, 0.18, 0, r * 0.81, r * 0.805, 0.055, 40, 0);
    coat(body, P.dark).prism(0, 0.21, 0, r * 0.46, r * 0.455, 0.045, 28, 0);
    coat(body, P.steel).prism(0, 0.24, 0, 0.82, 0.66, 0.19, 12, 0);
    glow.prism(0, 0.42, 0, 0.43, 0.4, 0.06, 12, 0);
    for (let k = 0; k < 32; k++) {
        body.at(0, 0, 0, (k * Math.PI) / 16);
        coat(body, P.steel).prism(r * 0.963, 0.2, 0, 0.035, 0.03, 0.022, 6, 0);
        if (k % 4 === 0) coat(body, P.gunmetal).slab(r * 0.635, 0.225, 0, r * 0.32, 0.035, 0.17, 0.012);
        body.pop();
    }
    const corner = half - 0.4;
    for (let k = 0; k < 4; k++) {
        const turn = (k * Math.PI) / 2;
        body.at(0, 0, 0, turn);
        glow.at(0, 0, 0, turn);
        coat(body, P.steel).slab(0, 0.13, half - 0.15, side * 0.62, 0.07, 0.2, 0.02);
        for (let j = -4; j <= 4; j++) coat(body, j % 2 === 0 ? P.hazard : P.dark).block(j * 0.21, 0.195, half - 0.15, 0.2, 0.012, 0.12);
        coat(body, P.concrete).slab(corner, 0.13, corner, 0.52, 0.17, 0.52, 0.06);
        coat(body, P.gunmetal).prism(corner, 0.28, corner, 0.085, 0.06, 0.62, 8, 0).prism(corner, 0.88, corner, 0.13, 0.13, 0.035, 10, 0);
        glow.prism(corner, 0.915, corner, 0.09, 0.09, 0.12, 10, 0);
        coat(body, P.dark).prism(corner, 1.03, corner, 0.145, 0.05, 0.07, 10, 0);
        body.pop();
        glow.pop();
    }
    return m.done(0.5, 0.5);
}

export function supplyStation(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    coat(body, P.earth).slab(0, -0.16, 0, 3.94, 0.24, 3.94, 0.1);
    for (let k = -2; k <= 2; k++) coat(body, P.gunmetal).slab(k * 0.75, 0.05, 0, 0.72, 0.07, 3.6, 0.02);
    const frames = [-1.62, -0.54, 0.54, 1.62];
    const roof = (x: number, z: number): number => {
        const v = Math.abs(z + 0.5) / 1.32;
        const span = Math.sin((x + 1.62) * (Math.PI / 1.08));
        return 2.36 - 0.62 * v - 0.075 * span * span - 0.1 * Math.sin(Math.min(1, v) * Math.PI);
    };
    for (const x of frames) {
        for (const side of SIDES) {
            const z = -0.5 + side * 1.27;
            coat(body, P.steel).beam([x, 0.08, z], [x, roof(x, z), z], 0.062, 6);
            coat(body, P.steel).beam([x, roof(x, z) - 0.03, z], [x, 2.33, -0.5], 0.048, 5);
        }
    }
    coat(body, P.steel).beam([-1.7, 2.33, -0.5], [1.7, 2.33, -0.5], 0.055, 5);
    for (const side of SIDES) {
        const z0 = side < 0 ? -1.9 : -0.5;
        const from = side * 0.54;
        drape(coat(body, P.canvas), Math.min(from, side * 1.78), Math.max(from, side * 1.78), -1.9, 0.9, 6, 12, 0, roof);
        drape(coat(team, P.team).finish(0, 0.88, 0.1), -0.54, 0.54, z0, z0 + 1.4, 6, 6, 0, roof);
        coat(body, P.pale).quad([-0.24, roof(0, z0 + 0.7) + 0.09, z0 + 0.38], [-0.24, roof(0, z0 + 0.7) + 0.09 - side * 0.3, z0 + 1.02],
            [0.24, roof(0, z0 + 0.7) + 0.09 - side * 0.3, z0 + 1.02], [0.24, roof(0, z0 + 0.7) + 0.09, z0 + 0.38]);
    }
    coat(team, P.team);
    for (const x of [-1.05, 0, 1.05]) {
        coat(body, P.loop).slab(x, 0.11, -0.62, 0.94, 0.09, 1.5, 0.01);
        for (const [y, z, h] of [[0.2, -0.98, 0.62], [0.2, -0.28, 0.52], [0.82, -0.98, 0.45]] as const) {
            coat(body, P.crate).slab(x + 0.05 * Math.sin(x * 7 + z * 9), y, z, 0.8, h, 0.62, 0.03);
            for (const u of [-0.27, 0.27]) coat(body, P.steel).block(x + u, y - 0.004, z, 0.05, h + 0.012, 0.64);
        }
    }
    for (const [x, z] of [[1.2, 1.25], [1.56, 1.32], [1.39, 1.62], [1.02, 1.6]] as const) {
        coat(body, P.enamel).prism(x, 0.11, z, 0.165, 0.165, 0.5, 12, 0);
        for (const y of [0.26, 0.44]) coat(body, P.gunmetal).prism(x, y, z, 0.174, 0.174, 0.03, 12, 0);
        coat(body, P.dark).prism(x, 0.6, z, 0.14, 0.14, 0.016, 12, 0);
    }
    crate(body, -0.05, 0.12, 1.36, 0.56);
    crate(body, -0.02, 0.53, 1.38, 0.47);
    crate(body, -0.92, 0.12, 1.43, 0.52);
    mast(body, team, -1.72, 0.08, 1.7, 2.45);
    return m.done(2.3, 1.9);
}

// 可以回收的残骸：发动机、车轮、翘起的装甲板和断开的车架；补给残留是翻倒的箱子。
export function salvage(rations: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    for (let k = 0; k < 9; k++) {
        const angle = k * 2.4 + hash(k, 61);
        const reach = 0.08 + 0.36 * Math.sqrt(hash(k, 67));
        const size = 0.13 + 0.13 * hash(k, 71);
        body.at(reach * Math.cos(angle), 0.01, reach * Math.sin(angle), hash(k, 79) * 6.28);
        if (rations && k < 5) coat(body.tilt(0.3 * hash(k, 83)), P.crate).slab(0, 0, 0, size * 1.5, size, size * 1.1, 0.015);
        else if (k === 0) coat(body.tilt(0.12), P.gunmetal).slab(0, 0, 0, 0.34, 0.19, 0.24, 0.03).prism(0.05, 0.18, 0, 0.09, 0.07, 0.07, 8, 0);
        else if (k < 3) coat(body.tilt(0.25), P.rubber).beam([0, 0.05, -0.05], [0, 0.05, 0.05], 0.3, 14);
        else if (k < 6) coat(body.tilt(0.5 + 0.8 * hash(k, 83)), P.armor).slab(0, 0, 0, size * 1.6, 0.028, size * 1.1, 0.01);
        else coat(body.tilt(0.2 + 0.5 * hash(k, 83)), P.dark).block(0, 0, 0, size * 2.6, 0.035, 0.05);
        body.pop().pop();
    }
    return m.done(0.35, 0.35);
}

function square(half: number): [number, number][] {
    return [[-half, -half], [half, -half], [half, half], [-half, half]];
}

export function watchtower(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    coat(body, P.slab).slab(0, -0.16, 0, 1.95, 0.24, 1.95, 0.1);
    for (const x of SIDES) for (const z of SIDES) coat(body, P.concrete).slab(x * 0.74, 0.04, z * 0.74, 0.36, 0.22, 0.36, 0.05);
    tower(coat(body, P.gunmetal), 0.74, 0.52, 0.2, 2.92, 0.13, [1.05, 1.95, 2.86]);
    ladder(body, 0, 0.75, 0.1, 3.12);
    coat(body, P.dark).slab(0, 2.9, 0, 1.72, 0.1, 1.72, 0.03);
    for (let k = 0; k < 4; k++) {
        body.at(0, 0, 0, (k * Math.PI) / 2);
        coat(body, P.gunmetal).beam([0.5, 2.5, 0.5], [0.82, 2.92, 0.82], 0.07, 5);
        if (k !== 1) rail(body, 0, 3, 0.83, 1.62);
        coat(body, P.armor).beam([0.5, 3.36, 0.5], [0.6, 3.8, 0.6], 0.075, 4);
        body.pop();
    }
    coat(body, P.armor).slab(0, 3, 0, 1.06, 0.38, 1.06, 0.05);
    coat(body, P.glass).taper(square(0.48), 3.38, square(0.57), 3.78);
    team.taper(square(0.8), 3.76, square(0.82), 3.82).taper(square(0.82), 3.82, square(0.46), 3.97);
    coat(body, P.plate).taper(square(0.46), 3.97, square(0.2), 4.05);
    coat(body, P.gunmetal).slab(0.08, 4.03, -0.05, 0.22, 0.1, 0.22, 0.02);
    coat(body, P.dark).beam([-0.28, 3.9, 0.28], [-0.28, 4.92, 0.28], 0.032, 5);
    for (const y of [4.38, 4.6]) coat(body, P.dark).beam([-0.45, y, 0.28], [-0.11, y, 0.28], 0.02, 4);
    coat(body, P.black).beam([0.68, 3.34, 0.68], [0.8, 3.31, 0.8], 0.22, 10);
    coat(body, P.steel).beam([0.72, 3, 0.72], [0.72, 3.3, 0.72], 0.045, 5);
    glow.beam([0.8, 3.31, 0.8], [0.808, 3.308, 0.808], 0.18, 10);
    return m.done(4.92, 1.1);
}
