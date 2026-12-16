import type { Scene } from "../scene.js";
import { TIRE, aerial, axle, bed, cab, chassisScale, fitChassis, luggage, scout, tread } from "./vehicles.js";
import { type Builder, linear } from "./kit.js";
import { Maker, P, coat, armed, type Model } from "./parts.js";
import { homestead } from "./homestead.js";
import { FINISH } from "./weathering.js";
import { infantry } from "./infantry.js";

export { infantry };
export type { Model, Motion, Tint, Piece } from "./parts.js";

// Why: 车体按侧视的轮廓 (x, y) 沿 z 方向拉伸，斜的首上装甲直接写在轮廓里。
function hull(builder: Builder, points: readonly (readonly [number, number])[], z0: number, z1: number): Builder {
    builder.at(0, 0, 0, -Math.PI / 2).extrude(
        points.map(([x, y]) => [-x, y] as const),
        z0,
        z1,
    );
    return builder.pop();
}

function ring(count: number, radius: number, phase: number, visit: (x: number, z: number, angle: number) => void): void {
    for (let k = 0; k < count; k += 1) {
        const angle = phase + (2 * Math.PI * k) / count;
        visit(Math.cos(angle) * radius, Math.sin(angle) * radius, angle);
    }
}

function tower(builder: Builder, base: number, top: number, y0: number, y1: number, thickness: number, braces: readonly number[]): void {
    const at = (y: number): number => base + ((top - base) * (y - y0)) / (y1 - y0);
    for (const [sx, sz] of [
        [1, 1],
        [1, -1],
        [-1, -1],
        [-1, 1],
    ] as const) {
        builder.beam([sx * base, y0, sz * base], [sx * top, y1, sz * top], thickness, 4);
    }
    for (let k = 0; k < braces.length; k += 1) {
        const y = braces[k]!;
        const r = at(y);
        builder.beam([-r, y, -r], [r, y, -r], thickness * 0.7, 4).beam([r, y, -r], [r, y, r], thickness * 0.7, 4);
        builder.beam([r, y, r], [-r, y, r], thickness * 0.7, 4).beam([-r, y, r], [-r, y, -r], thickness * 0.7, 4);
        const below = k === 0 ? y0 : braces[k - 1]!;
        const rb = at(below);
        builder.beam([-rb, below, -rb], [r, y, -r], thickness * 0.5, 4).beam([rb, below, rb], [-r, y, r], thickness * 0.5, 4);
        builder.beam([rb, below, -rb], [r, y, r], thickness * 0.5, 4).beam([-rb, below, rb], [-r, y, -r], thickness * 0.5, 4);
    }
}

// Why: 黄黑相间的警示条，画在底座和平台的边上。
function hazardBand(builder: Builder, x: number, y: number, z: number, length: number, height: number, along: "x" | "z", count: number): void {
    for (let k = 0; k < count; k += 1) {
        coat(builder, k % 2 === 0 ? P.hazard : P.dark);
        const offset = -length / 2 + (length * (k + 0.5)) / count;
        if (along === "x") {
            builder.block(x + offset, y, z, length / count, height, 0.04);
        } else {
            builder.block(x, y, z + offset, 0.04, height, length / count);
        }
    }
}

function louvres(body: Builder, x: number, y: number, z: number, width: number, length: number, count: number): void {
    coat(body, P.rubber).block(x, y, z, width, 0.03, length);
    for (let i = 0; i < count; i += 1) {
        const at = z + length * ((i + 0.5) / count - 0.5);
        coat(body, P.steel).block(x, y + 0.02, at, width * 0.88, 0.036, length * 0.48 / count);
    }
}

function rail(body: Builder, x: number, y: number, z: number, length: number, h: number): void {
    coat(body, P.hazard);
    for (let post = -1; post <= 1; post += 1) {
        body.block(x, y, z + post * length * 0.5, 0.034, h, 0.034);
    }
    for (const level of [0.42, 1]) body.block(x, y + h * level, z, 0.035, 0.03, length + 0.04);
}

function powerDeck(body: Builder, team: Builder, glow: Builder, s: number): void {
    ring(8, 3.4 * s, Math.PI / 8, (x, z, angle) => {
        body.at(x, 0, z, -angle);
        team.at(x, 0, z, -angle);
        glow.at(x, 0, z, -angle);
        coat(body, P.dark).slab(0, 1.365, 0, 0.79, 0.11, 0.97, 0.04);
        louvres(body, 0, 1.472, 0, 0.54, 0.7, 7);
        for (const sign of [-1, 1]) {
            team.block(0, 1.47, sign * 0.405, 0.54, 0.034, 0.10);
            coat(body, P.steel).block(0.466, 0.72, sign * 0.35, 0.08, 0.6, 0.065);
        }
        glow.block(0.505, 1.10, 0, 0.022, 0.068, 0.45);
        coat(body, P.dark).slab(0.21, 0.05, 0, 0.84, 0.30, 1.39, 0.07);
        coat(body, P.gunmetal).slab(0.39, 0.16, 0, 0.42, 0.60, 0.94, 0.06);
        for (const z of [-0.25, 0.25]) coat(body, P.hazard).block(0.6, 0.31, z, 0.02, 0.30, 0.12);
        body.pop();
        team.pop();
        glow.pop();
    });
    ring(8, 2.9 * s, 0, (x, z, angle) => {
        body.at(x, 0, z, -angle);
        glow.at(x, 0, z, -angle);
        coat(body, P.rubber).slab(0.21, 0.73, 0, 0.43, 0.84, 1.28, 0.06);
        coat(body, P.steel).block(0.435, 1.4, 0, 0.055, 0.10, 1.26);
        glow.block(0.437, 1.27, 0, 0.045, 0.050, 1.15);
        for (let k = -2; k <= 2; k += 1) coat(body, P.gunmetal).block(0.44, 0.735, k * 0.225, 0.035, 0.49, 0.041);
        for (const sign of [-1, 1]) {
            coat(body, P.copper).beam([-0.09, 1.69, 0.63 * sign], [0.48, 0.87, 0.63 * sign], 0.10, 6);
            coat(body, P.dark).slab(-0.62, 1.92, 0.73 * sign, 0.53, 0.15, 0.33, 0.042);
        }
        rail(body, 0.58, 0.703, 0, 1.27, 0.35);
        coat(body, P.dark).slab(-0.43, 1.91, 0, 0.35, 0.079, 0.93, 0.025);
        louvres(body, -0.43, 1.985, 0, 0.30, 0.79, 8);
        for (let k = -1; k <= 1; k += 1) glow.block(-1.29, 2.386, k * 0.24, 0.35, 0.024, 0.088);
        body.pop();
        glow.pop();
    });
}

function core(size: number): Model {
    const m = new Maker();
    const s = size / 8;
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const turret = m.part("turret", "body", "aim");
    const turretTeam = m.part("turretTeam", "team", "aim");
    const barrel = m.part("barrel", "body", "recoil");
    coat(body, P.slab).prism(0, 0, 0, 4.05 * s, 3.9 * s, 0.7, 8, Math.PI / 8);
    ring(8, 3.4 * s, Math.PI / 8, (x, z, angle) => {
        body.at(x, 0.7, z, -angle);
        coat(body, P.concrete).slab(0, 0, 0, 0.95, 0.7, 1.15, 0.12);
        coat(body, P.dark).block(0.48, 0.15, 0, 0.04, 0.35, 0.6);
        body.pop();
    });
    coat(body, P.concrete).prism(0, 0.7, 0, 3.2 * s, 2.95 * s, 0.95, 8, Math.PI / 8);
    ring(8, 2.98 * s, 0, (x, z, angle) => {
        body.at(x, 0.85, z, -angle);
        coat(body, P.gunmetal).slab(0, 0, 0, 0.18, 0.7, 0.9, 0.04);
        body.pop();
    });
    team.prism(0, 1.65, 0, 3.0 * s, 2.85 * s, 0.28, 8, Math.PI / 8);
    coat(body, P.steel).prism(0, 1.93, 0, 2.2 * s, 1.95 * s, 0.45, 8, Math.PI / 8);
    powerDeck(body, team, glow, s);
    coat(body, P.dark).prism(0, 2.38, 0, 1.02 * s, 0.78 * s, 0.26, 12, 0);
    glow.prism(0, 2.60, 0, 0.68 * s, 0.68 * s, 2.18, 16, 0);
    ring(12, 0.71 * s, Math.PI / 12, (x, z, angle) => {
        body.at(x, 2.55, z, -angle);
        coat(body, P.glass).slab(0, 0, 0, 0.065, 2.23, 0.224, 0.016);
        coat(body, P.steel).block(0.049, 0.0, 0, 0.081, 2.23, 0.042);
        body.pop();
    });
    for (const level of [2.54, 3.02, 3.72, 4.42]) glow.prism(0, level, 0, 0.79 * s, 0.79 * s, 0.076, 16, 0);
    for (const y of [2.9, 3.6, 4.3]) {
        coat(body, P.steel).prism(0, y, 0, 0.86 * s, 0.86 * s, 0.12, 8, Math.PI / 8);
    }
    ring(4, 1.2 * s, Math.PI / 4, (x, z) => {
        coat(body, P.gunmetal).slab(x, 2.38, z, 0.34, 2.45, 0.34, 0.06);
        coat(body, P.steel).slab(x, 2.38, z, 0.46, 0.45, 0.46, 0.06);
        coat(body, P.copper).prism(x * 1.23, 2.53, z * 1.23, 0.062, 0.062, 2.12, 8, 0);
        for (const y of [2.72, 3.47, 4.55]) coat(body, P.dark).slab(x, y, z, 0.43, 0.125, 0.43, 0.033);
        coat(body, P.dark).beam([x, 2.6, z], [x * 0.5, 2.38, z * 0.5], 0.08, 4);
    });
    coat(body, P.steel).prism(0, 4.8, 0, 1.45 * s, 1.25 * s, 0.35, 8, Math.PI / 8);
    coat(turret, P.gunmetal).prism(0, 5.15, 0, 1.0, 0.92, 0.42, 8, Math.PI / 8);
    coat(turret, P.steel).slab(0.15, 5.45, 0, 1.65, 0.62, 1.3, 0.14);
    coat(turret, P.dark).slab(-0.55, 5.55, 0.45, 0.4, 0.3, 0.3, 0.05);
    coat(turret, P.dark).beam([-0.45, 6.05, -0.4], [-0.45, 6.9, -0.4], 0.04, 4);
    turretTeam.slab(0.1, 6.05, 0, 1.3, 0.12, 0.95, 0.05);
    louvres(turret, -0.22, 6.17, -0.04, 0.32, 0.72, 7);
    coat(turret, P.steel).prism(0.27, 6.17, 0.10, 0.22, 0.19, 0.07, 12, 0);
    coat(turret, P.dark).prism(0.27, 6.23, 0.10, 0.14, 0.14, 0.06, 12, 0);
    ring(16, 1.16, Math.PI / 16, (x, z, angle) => {
        coat(body, P.dark).at(x, 5.14, z, -angle).block(0, 0, 0, 0.13, 0.08, 0.32).pop();
        glow.at(x * 1.188, 4.88, z * 1.188, -angle).block(0, 0, 0, 0.065, 0.076, 0.29).pop();
    });
    coat(barrel, P.dark).beam([0.8, 5.75, 0.32], [2.7, 5.8, 0.32], 0.22, 8).beam([0.8, 5.75, -0.32], [2.7, 5.8, -0.32], 0.22, 8);
    coat(barrel, P.gunmetal).beam([2.45, 5.79, 0.32], [2.75, 5.8, 0.32], 0.3, 8).beam([2.45, 5.79, -0.32], [2.75, 5.8, -0.32], 0.3, 8);
    coat(barrel, P.gunmetal).slab(0.85, 5.5, 0, 0.3, 0.55, 1.0, 0.06);
    hazardBand(body, 0, 0.02, 3.95 * s * Math.cos(Math.PI / 8), 2.6 * s, 0.22, "x", 8);
    return armed(m.done(6.2, 4.4), 2.75, 5.8);
}

function relay(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    for (const [sx, sz] of [
        [1, 1],
        [1, -1],
        [-1, -1],
        [-1, 1],
    ] as const) {
        coat(body, P.concrete).slab(sx * 1.05, 0, sz * 1.05, 0.55, 0.35, 0.55, 0.08);
    }
    tower(coat(body, P.gunmetal), 1.05, 0.28, 0.3, 5.4, 0.18, [1.5, 2.9, 4.2]);
    coat(body, P.slab).slab(0, 0, 0, 1.52, 0.17, 1.32, 0.035);
    coat(body, P.steel).slab(0.24, 0.17, 0, 0.68, 0.88, 0.94, 0.05);
    louvres(body, 0.24, 1.05, 0, 0.50, 0.75, 7);
    team.block(0.23, 0.45, 0.48, 0.56, 0.22, 0.038);
    for (const x of [-0.68, -0.33]) {
        coat(body, P.hazard).beam([x, 0.16, 0.29], [x + 0.31, 4.35, 0.29], 0.046, 5);
        coat(body, P.copper).beam([x, 0.20, -0.34], [x + 0.31, 4.27, -0.22], 0.067, 5);
    }
    for (let k = 0; k < 18; k += 1) {
        coat(body, P.steel).block(-0.5 + 0.017 * k, 0.31 + 0.22 * k, 0.29, 0.40, 0.034, 0.04);
    }
    coat(body, P.dark).slab(0, 4.13, 0, 1.38, 0.12, 1.1, 0.04);
    for (const sign of [-1, 1]) rail(body, 0.64 * sign, 4.23, 0, 0.96, 0.26);
    coat(body, P.steel).slab(0, 5.3, 0, 0.75, 0.4, 0.75, 0.06);
    coat(body, P.gunmetal).beam([-1.4, 5.15, 0], [1.4, 5.15, 0], 0.16, 4).beam([-0.9, 4.65, 0], [0, 5.15, 0], 0.08, 4).beam([0.9, 4.65, 0], [0, 5.15, 0], 0.08, 4);
    for (const x of [-1.25, 1.25]) {
        for (let k = 0; k < 4; k += 1) {
            coat(body, P.ceramic).prism(x, 4.62 + k * 0.12, 0, 0.1, 0.1, 0.06, 8, 0);
        }
        glow.prism(x, 4.5, 0, 0.11, 0.11, 0.12, 6, Math.PI / 6);
    }
    team.slab(0, 5.7, 0, 0.5, 0.3, 0.5, 0.05);
    coat(body, P.dark).beam([0, 6.0, 0], [0, 6.5, 0], 0.05, 4);
    glow.prism(0, 6.5, 0, 0.1, 0.03, 0.22, 6, Math.PI / 6);
    return m.done(6.4, 5.0);
}

function extractor(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const drill = m.part("drill", "body", "spin");
    coat(body, P.slab).slab(0, 0, 0, 3.5, 0.35, 3.5, 0.1);
    coat(body, P.gunmetal).slab(0, 0.35, 0, 2.6, 0.3, 2.6, 0.08);
    tower(coat(body, P.dark), 1.0, 0.26, 0.65, 4.0, 0.15, [1.6, 2.5, 3.3]);
    coat(body, P.steel).slab(0, 4.0, 0, 0.85, 0.4, 0.85, 0.06);
    coat(body, P.gunmetal).beam([0, 4.4, 0], [0, 4.75, 0], 0.18, 6);
    coat(drill, P.steel).prism(0, 0.2, 0, 0.19, 0.19, 3.9, 8, Math.PI / 8);
    for (const y of [1.1, 2.0, 2.9]) {
        coat(drill, P.hazard).prism(0, y, 0, 0.26, 0.26, 0.12, 8, 0);
        coat(drill, P.dark).block(0, y + 0.03, 0, 0.7, 0.06, 0.1);
    }
    coat(body, P.steel).prism(1.15, 0.65, 1.1, 0.55, 0.55, 1.15, 12, 0);
    for (const y of [0.85, 1.45]) {
        coat(body, P.dark).prism(1.15, y, 1.1, 0.57, 0.57, 0.06, 12, 0);
    }
    team.prism(1.15, 1.8, 1.1, 0.55, 0.32, 0.25, 12, 0);
    coat(body, P.gunmetal).beam([1.15, 0.9, 0.55], [0.35, 0.9, 0.35], 0.1, 6);
    coat(body, P.concrete).slab(-1.05, 0.65, 1.05, 0.95, 0.75, 0.95, 0.08);
    team.slab(-1.05, 1.4, 1.05, 1.05, 0.15, 1.05, 0.04);
    coat(body, P.glass).block(-1.05, 0.95, 1.53, 0.5, 0.26, 0.03);
    coat(body, P.crate).block(-1.1, 0.65, -1.15, 0.5, 0.4, 0.5).block(-0.55, 0.65, -1.2, 0.4, 0.35, 0.4);
    glow.block(0, 4.42, 0.43, 0.25, 0.14, 0.04).block(-1.05, 0.98, 1.55, 0.4, 0.12, 0.03);
    for (const sign of [-1, 1]) {
        rail(body, sign * 1.69, 0.35, -0.16, 2.64, 0.32);
        coat(body, P.steel).beam([1.32 * sign, 0.56, -1.58], [0.56 * sign, 2.24, -0.52], 0.102, 6);
        coat(body, P.copper).beam([1.18 * sign, 0.30, -1.50], [1.18 * sign, 0.30, 1.55], 0.15, 6);
    }
    louvres(body, -1.05, 1.552, 1.08, 0.66, 0.66, 6);
    coat(body, P.steel).prism(1.15, 2.04, 1.1, 0.242, 0.20, 0.064, 12, 0);
    coat(body, P.dark).prism(1.15, 2.102, 1.1, 0.14, 0.14, 0.044, 10, 0);
    hazardBand(body, 0, 0.13, 1.755, 1.78, 0.14, "x", 8);
    return m.done(4.75, 3.6);
}

function hubstation(size: number): Model {
    const m = new Maker();
    const s = size / 6;
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    coat(body, P.slab).prism(0, 0, 0, 3.0 * s, 2.85 * s, 0.5, 6, Math.PI / 6);
    coat(body, P.concrete).prism(0, 0.5, 0, 2.4 * s, 2.2 * s, 0.4, 6, Math.PI / 6);
    team.prism(0, 0.9, 0, 2.2 * s, 2.1 * s, 0.18, 6, Math.PI / 6);
    ring(6, 1.75 * s, Math.PI / 6, (x, z) => {
        coat(body, P.gunmetal).slab(x, 1.08, z, 0.32, 0.75, 0.32, 0.05);
        coat(body, P.steel).prism(x, 1.83, z, 0.12, 0.06, 0.2, 6, 0);
    });
    coat(body, P.gunmetal).prism(0, 1.08, 0, 0.45, 0.25, 2.8, 8, Math.PI / 8);
    coat(body, P.steel).prism(0, 3.85, 0, 0.25, 0.8, 0.4, 12, Math.PI / 12);
    const dish = m.joint("dish", "body", "sweep", [0, 4.2, 0], 1);
    coat(dish, P.gunmetal).beam([0, 4.2, 0], [0.4, 4.45, 0], 0.08, 6);
    dish.at(0.45, 4.4, 0, 0).tilt(-0.7);
    coat(dish, P.ceramic).prism(0, 0, 0, 0.12, 0.55, 0.2, 14, 0);
    coat(dish, P.dark).beam([0, 0.05, 0], [0, 0.45, 0], 0.03, 4);
    for (let k = 0; k < 7; k++) {
        const a = k * 2 * Math.PI / 7;
        coat(dish, P.steel).beam([0, -0.01, 0], [0.55 * Math.cos(a), 0.198, 0.55 * Math.sin(a)], 0.038, 4);
    }
    dish.pop().pop();
    glow.prism(0, 3.95, 0, 0.12, 0.03, 1.1, 6, Math.PI / 6);
    ring(12, 1.1 * s, 0, (x, z, angle) => {
        glow.at(x, 1.08, z, -angle).block(0, 0, 0, 0.12, 0.08, 0.22).pop();
    });
    ring(6, 2.31 * s, 0, (x, z, angle) => {
        body.at(x, 0.495, z, -angle);
        rail(body, 0.126, 0, 0, 1.25, 0.36);
        coat(body, P.steel).slab(-0.82, 0.58, 0, 0.78, 0.23, 0.68, 0.04);
        louvres(body, -0.82, 0.80, 0, 0.64, 0.49, 6);
        body.pop();
    });
    return m.done(5.2, 3.0);
}

function factory(size: number): Model {
    const m = new Maker();
    const s = size / 6;
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const half = 2.6 * s;
    const arch: [number, number][] = [];
    for (let k = 0; k <= 8; k += 1) {
        const angle = (Math.PI * k) / 8;
        arch.push([1.35 * s * Math.cos(angle), 1.75 + 0.85 * Math.sin(angle)]);
    }
    for (const x of [-1.42 * s, 1.42 * s]) {
        const gap = 1.46 * s;
        coat(body, P.concrete).block(x, 0, -gap * 0.5, 2.6 * s, 1.75, 2 * half - gap);
        for (const end of [-1, 1]) {
            coat(body, P.concrete).block(x + end * 1.051 * s, 0, half - gap * 0.5, 0.498 * s, 1.75, gap);
            coat(body, P.gunmetal).block(x + end * 0.774 * s, 0.04, half - gap * 0.51, 0.081, 1.43, gap);
            glow.block(x + end * 0.693 * s, 0.401, half - 0.213, 0.029, 0.74, 0.049);
        }
        coat(body, P.dark).block(x, 0.091, half - gap, 1.63 * s, 1.43, 0.17);
        coat(body, P.dark).block(x, 0.0, half - 0.47 * gap, 1.614 * s, 0.16, gap);
        coat(body, P.gunmetal).block(x, 1.384, half - gap * 0.47, 1.73 * s, 0.365, gap);
        glow.block(x, 1.354, half - gap * 0.35, 1.15 * s, 0.052, 0.069);
        for (let r = 0; r < 8; r++) {
            const z = half - r * (gap / 8);
            coat(body, P.steel).beam([x - 0.68 * s, 0.165, z], [x + 0.68 * s, 0.165, z], 0.094, 7);
        }
        coat(body, P.rim).at(x, 0, 0, Math.PI / 2).extrude(arch, -half, half).pop();
        for (const edge of [-half, half]) team.at(x, 0, edge, Math.PI / 2).extrude(arch, -0.023, 0.023).pop();
        team.block(x, 1.565, 0, 2.637 * s, 0.201, half * 2 + 0.031);
        for (let k = 1; k < 5; k += 1) {
            const z = -half + (2 * half * k) / 5;
            coat(body, P.gunmetal).at(x, 0, z, Math.PI / 2).extrude(
                arch.map(([u, v]) => [u * 1.02, v + 0.02] as [number, number]),
                -0.05,
                0.05,
            );
            body.pop();
        }
        coat(body, P.steel).block(x, 1.35, half + 0.03, 1.7 * s, 0.12, 0.14);
        glow.block(x, 1.5, half + 0.08, 1.0 * s, 0.1, 0.05);
        coat(body, P.gunmetal).slab(x, 2.5, -half * 0.4, 0.5, 0.25, 0.5, 0.05).slab(x, 2.5, half * 0.3, 0.5, 0.25, 0.5, 0.05);
        hazardBand(body, x, 0.02, half + 0.09, 1.9 * s, 0.16, "x", 10);
        louvres(body, x, 2.746, -half * 0.4, 0.38, 0.43, 5);
        louvres(body, x, 2.746, half * 0.3, 0.38, 0.43, 5);
        for (const side of [-1, 1]) {
            coat(body, P.steel).block(x + side * 0.84, 0.1, half + 0.06, 0.15, 1.31, 0.21);
            coat(body, P.glass).block(x + side * 0.45, 1.86, half + 0.02, 0.63, 0.29, 0.05);
            glow.block(x + side * 0.45, 1.92, half + 0.05, 0.53, 0.07, 0.018);
            coat(body, P.dark).block(x + side * 1.31 * s, 1.58, 0, 0.13, 0.17, 2 * half);
            for (let k = 0; k < 5; k += 1) {
                const z = half * (-0.8 + k * 0.4);
                coat(body, P.glass).block(x + side * 1.30 * s, 0.88, z, 0.038, 0.48, 0.7);
                coat(body, P.steel).block(x + side * 1.316 * s, 1.09, z, 0.055, 0.05, 0.7);
                glow.block(x + side * 1.33 * s, 1.25, z, 0.025, 0.07, 0.50);
            }
        }
    }
    coat(body, P.slab).block(0, 0, 0, 0.3, 2.0, 2 * half);
    coat(body, P.concrete).slab(2.95 * s, 0, 0.5 * s, 0.6 * s, 1.1, 1.6 * s, 0.06);
    coat(body, P.glass).block(3.26 * s, 0.6, 0.5 * s, 0.03, 0.3, 1.2 * s);
    coat(body, P.gunmetal).prism(2.3 * s, 0, -2.2 * s, 0.34, 0.27, 3.8, 10, 0);
    for (const y of [1.2, 2.2, 3.2]) {
        coat(body, P.dark).prism(2.3 * s, y, -2.2 * s, 0.36, 0.36, 0.08, 10, 0);
    }
    team.prism(2.3 * s, 3.0, -2.2 * s, 0.36, 0.36, 0.3, 10, 0);
    coat(body, P.rubber).prism(2.3 * s, 3.78, -2.2 * s, 0.24, 0.24, 0.025, 12, 0);
    coat(body, P.hazard).prism(2.3 * s, 3.63, -2.2 * s, 0.30, 0.30, 0.095, 12, 0);
    return m.done(3.8, 2.6);
}

function gun(kind: "turret" | "battery" | "bunker" | "lance"): Model {
    const m = new Maker();
    const heavy = kind === "battery" || kind === "lance";
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const turret = m.part("turret", "body", "aim");
    const turretTeam = m.part("turretTeam", "team", "aim");
    const sensor = m.part("sensor", "light", "aim");
    const barrel = m.part("barrel", "body", "recoil");
    if (kind === "bunker") {
        coat(body, P.concrete).slab(0, 0, 0, 3.65, 1.32, 3.65, 0.4);
        coat(body, P.dark).slab(0, 1.3, 0, 3.36, 0.38, 3.36, 0.35);
        team.slab(0, 1.68, 0, 3.72, 0.26, 3.72, 0.4);
        coat(body, P.slab).slab(0, 1.94, 0, 3.55, 0.16, 3.55, 0.36);
        for (const sign of [-1, 1]) {
            coat(barrel, P.dark).beam([1.42, 1.48, sign * 0.19], [2.13, 1.48, sign * 0.19], 0.12, 8);
        }
        return armed(m.done(2.1, 1.3), 2.13, 1.48);
    }
    if (kind === "lance") {
        team.slab(0, 0.69, 0, 2.9, 0.24, 2.9, 0.28);
        for (const sign of [-1, 1]) {
            coat(turret, P.copper).slab(0.05, 1.48, sign * 0.86, 1.3, 0.36, 0.18, 0.05);
            sensor.block(0.72, 1.53, sign * 0.86, 0.07, 0.16, 0.14);
        }
    }
    const base = heavy ? 0.7 : 0.55;
    coat(body, P.slab).prism(0, 0, 0, heavy ? 2.0 : 1.95, heavy ? 1.85 : 1.75, base, 8, Math.PI / 8);
    ring(8, heavy ? 1.75 : 1.65, 0, (x, z, angle) => {
        body.at(x, 0.08, z, -angle);
        coat(body, P.concrete).slab(0, 0, 0, 0.3, base - 0.08, 0.6, 0.05);
        body.pop();
    });
    team.prism(0, base, 0, heavy ? 1.8 : 1.7, heavy ? 1.75 : 1.65, 0.15, 8, Math.PI / 8);
    coat(body, P.gunmetal).prism(0, base + 0.15, 0, heavy ? 1.35 : 1.05, heavy ? 1.25 : 0.95, heavy ? 0.45 : 0.6, 12, 0);
    if (heavy) {
        coat(turret, P.steel).slab(-0.1, 1.3, 0, 1.85, 0.9, 1.5, 0.18);
        coat(turret, P.gunmetal).slab(-0.95, 1.4, 0, 0.35, 0.65, 1.2, 0.06);
        coat(turret, P.gunmetal).slab(0.8, 1.45, 0, 0.3, 0.7, 0.75, 0.08);
        coat(barrel, P.dark).beam([0.6, 1.8, 0], [3.4, 2.45, 0], 0.32, 10);
        coat(barrel, P.gunmetal).beam([1.3, 1.96, 0], [1.9, 2.1, 0], 0.42, 10);
        coat(barrel, P.gunmetal).slab(3.3, 2.22, 0, 0.42, 0.42, 0.46, 0.06);
        turretTeam.slab(-0.1, 2.2, 0, 1.4, 0.1, 1.0, 0.04);
        coat(turret, P.dark).beam([-0.7, 2.2, 0.5], [-0.7, 3.0, 0.5], 0.04, 4);
        sensor.block(0.82, 1.55, 0.45, 0.06, 0.18, 0.3);
        return armed(m.done(2.6, 1.6), 3.55, 2.45);
    }
    coat(turret, P.steel).slab(0.1, 1.3, 0, 1.5, 0.75, 1.2, 0.15);
    coat(turret, P.gunmetal).slab(-0.6, 1.35, 0, 0.5, 0.6, 1.0, 0.06);
    coat(barrel, P.dark).beam([0.8, 1.7, 0.26], [2.3, 1.72, 0.26], 0.18, 8).beam([0.8, 1.7, -0.26], [2.3, 1.72, -0.26], 0.18, 8);
    coat(barrel, P.gunmetal).beam([2.1, 1.715, 0.26], [2.35, 1.72, 0.26], 0.24, 8).beam([2.1, 1.715, -0.26], [2.35, 1.72, -0.26], 0.24, 8);
    turretTeam.slab(0.1, 2.05, 0, 1.2, 0.1, 0.9, 0.04);
    coat(turret, P.dark).beam([-0.5, 2.05, 0.4], [-0.5, 2.7, 0.4], 0.035, 4);
    sensor.block(0.87, 1.45, 0, 0.06, 0.16, 0.5);
    return armed(m.done(2.2, 1.6), 2.35, 1.72);
}

function depot(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const charge = m.joint("charge", "light", "fill", [0, 0.55, 0], 0);
    coat(body, P.slab).slab(0, 0, 0, 3.4, 0.35, 3.0, 0.08);
    for (const x of [-1.05, 0, 1.05]) {
        coat(body, P.steel).prism(x, 0.35, 0, 0.48, 0.48, 2.2, 14, 0);
        for (const y of [0.45, 1.4, 2.35]) {
            coat(body, P.gunmetal).prism(x, y, 0, 0.5, 0.5, 0.08, 14, 0);
        }
        coat(body, P.dark).block(x, 0.5, 0.45, 0.3, 1.95, 0.06);
        team.prism(x, 2.55, 0, 0.48, 0.3, 0.25, 14, 0);
        coat(body, P.copper).beam([x, 2.8, 0], [x, 3.0, 0], 0.08, 6);
        charge.block(x, 0.55, 0.47, 0.2, 1.85, 0.06);
    }
    coat(body, P.dark).beam([-1.05, 2.95, 0], [1.05, 2.95, 0], 0.07, 6);
    return m.done(3.0, 2.2);
}

function wall(size: number): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    coat(body, P.gunmetal).slab(0, 0, 0, size, 0.22, size, 0.06);
    for (let tier = 0; tier < 3; tier++) {
        coat(body, P.concrete).slab(0, 0.22 + tier * 0.43, 0, size * 0.96, 0.42, size * 0.96, 0.045);
    }
    team.slab(0, 1.51, 0, size, 0.14, size, 0.05);
    coat(body, P.steel).slab(0, 1.65, 0, size * 0.94, 0.13, size * 0.94, 0.04);
    for (const x of [-0.42, 0.42]) {
        for (const z of [-0.42, 0.42]) {
            coat(body, P.gunmetal).block(x * size, 0.12, z * size, 0.29, 1.71, 0.29);
            team.block(x * size, 1.83, z * size, 0.21, 0.045, 0.21);
        }
    }
    return m.done(1.875, 1.1);
}

function outpost(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const charge = m.joint("charge", "light", "fill", [0, 1.55, 0], 0);
    ring(3, 1.6, Math.PI / 2, (x, z) => {
        coat(body, P.gunmetal).beam([x, 0, z], [x * 0.35, 1.5, z * 0.35], 0.17, 6);
        coat(body, P.slab).slab(x, 0, z, 0.5, 0.12, 0.5, 0.04);
    });
    coat(body, P.steel).slab(0, 1.4, 0, 1.7, 0.9, 1.7, 0.12);
    team.slab(0, 2.3, 0, 1.85, 0.18, 1.85, 0.05);
    coat(body, P.dark).beam([0.5, 2.48, 0.5], [0.5, 4.0, 0.5], 0.08, 4);
    coat(body, P.dark).beam([-0.55, 2.48, -0.5], [-0.55, 3.3, -0.5], 0.05, 4);
    coat(body, P.ceramic).prism(-0.4, 2.48, 0.1, 0.35, 0.2, 0.2, 10, 0);
    glow.prism(0.5, 4.0, 0.5, 0.11, 0.04, 0.22, 6, Math.PI / 6);
    coat(body, P.dark).block(0, 1.5, 0.86, 1.3, 0.7, 0.04);
    charge.block(0, 1.55, 0.89, 1.2, 0.6, 0.04);
    return m.done(4.2, 2.6);
}

function scaffold(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const r = 0.46;
    for (let k = 0; k < 4; k += 1) {
        body.at(0, 0, 0, k * Math.PI / 2);
        coat(body, P.dark).block(r, 0, r, 0.079, 0.055, 0.079);
        coat(body, P.steel).beam([r, 0, r], [r, 1, r], 0.025, 5);
        coat(body, P.hazard).block(r, 0.929, r, 0.04, 0.074, 0.04);
        for (let row = 0; row < 3; row += 1) {
            const y = row / 3;
            const sign = (row + k) % 2 === 0 ? 1 : -1;
            coat(body, P.dark).block(0, y + 0.29, r - 0.026, r * 2, 0.022, 0.094);
            coat(body, P.hazard).beam([-r, y + 0.332, r], [r, y + 0.332, r], 0.012, 4);
            coat(body, P.steel).beam([sign * r, y + 0.01, r], [-sign * r, y + 0.285, r], 0.014, 4);
            coat(body, P.hazard).block(r, y + 0.263, r, 0.046, 0.05, 0.046);
            if ((row + k) % 3 !== 1) continue;
            coat(body, P.hazard).block(0, y + 0.253, r + 0.012, 0.24, 0.055, 0.022);
            for (const s of [-1, 0, 1]) {
                coat(body, P.dark).beam([s * 0.07 - 0.024, y + 0.253, r + 0.026], [s * 0.07 + 0.019, y + 0.308, r + 0.026], 0.019, 4);
            }
        }
        if (k % 2 === 0) {
            for (const x of [-0.36, -0.25]) coat(body, P.hazard).block(x, 0, r + 0.025, 0.009, 1, 0.012);
            for (let j = 1; j < 16; j += 1) coat(body, P.steel).block(-0.305, j / 16, r + 0.025, 0.11, 0.007, 0.014);
        }
        body.pop();
    }
    return m.done(1, 1);
}

// Why: 履带是两条带裙板的车体，裙板下露出负重轮的下半，前后有主动轮和诱导轮。
function tracks(builder: Builder, length: number, z: number, width: number, height: number): void {
    for (const side of [-1, 1]) {
        coat(builder, P.rubber).slab(0, 0, side * z, length, height * 0.55, width, 0.06);
        const wheels = 5;
        for (let k = 0; k < wheels; k += 1) {
            const x = -length * 0.38 + (length * 0.76 * k) / (wheels - 1);
            coat(builder, P.gunmetal).beam([x, height * 0.3, side * (z - width / 2 - 0.01)], [x, height * 0.3, side * (z + width / 2 + 0.01)], height * 0.5, 10);
        }
        for (const end of [-1, 1]) {
            coat(builder, P.dark).beam([end * length * 0.46, height * 0.42, side * (z - width / 2)], [end * length * 0.46, height * 0.42, side * (z + width / 2)], height * 0.5, 10);
        }
        coat(builder, P.olive).slab(0, height * 0.4, side * (z + width * 0.05), length * 0.96, height * 0.62, width * 1.04, 0.04);
        for (let k = 0; k < 6; k += 1) {
            coat(builder, P.dark).block(-length * 0.4 + (length * 0.8 * k) / 5, height * 0.42, side * (z + width * 0.57), 0.03, height * 0.55, 0.01);
        }
    }
}

function raider(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    axle(m, "front", 0.47, 0.4, TIRE.raider, 0.15, detail);
    axle(m, "rear", -0.45, 0.4, TIRE.raider, 0.15, detail);
    coat(body, P.dark).slab(0, 0.15, 0, 1.4, 0.14, 0.6, 0.03);
    team.extrude(
        [
            [-0.36, 0.24],
            [0.36, 0.24],
            [0.36, 0.44],
            [0.25, 0.52],
            [-0.25, 0.52],
            [-0.36, 0.44],
        ],
        -0.72,
        0.3,
    );
    team.extrude(
        [
            [-0.34, 0.24],
            [0.34, 0.24],
            [0.34, 0.4],
            [-0.34, 0.4],
        ],
        0.3,
        0.78,
    );
    for (const side of [-1, 1]) {
        coat(body, P.olive).extrude(
            [
                [side * 0.42, 0.33],
                [side * 0.32, 0.33],
                [side * 0.32, 0.44],
                [side * 0.42, 0.42],
            ],
            0.2,
            0.75,
        );
        coat(body, P.olive).extrude(
            [
                [side * 0.42, 0.33],
                [side * 0.32, 0.33],
                [side * 0.32, 0.44],
                [side * 0.42, 0.42],
            ],
            -0.72,
            -0.2,
        );
    }
    coat(body, P.gunmetal).slab(0.86, 0.22, 0, 0.12, 0.18, 0.66, 0.03);
    coat(body, P.glass).block(-0.049, 0.494, 0, 0.445, 0.303, 0.614);
    coat(body, P.black).slab(-0.051, 0.788, 0, 0.54, 0.069, 0.722, 0.033);
    coat(body, P.canvas).slab(-0.051, 0.842, 0, 0.523, 0.039, 0.687, 0.017);
    for (const side of [-1, 1]) {
        const z = side * 0.318;
        coat(body, P.dark).beam([0.207, 0.47, z], [0.148, 0.786, z], 0.048, 6);
        body.beam([-0.272, 0.793, z], [-0.272, 0.468, z], 0.047, 5);
        body.beam([-0.242, 0.781, z], [-0.611, 0.466, z], 0.041, 5);
    }
    coat(body, P.gunmetal).beam([-0.4, 0.52, 0], [-0.4, 0.72, 0], 0.05, 6);
    coat(body, P.gunmetal).slab(-0.42, 0.68, 0, 0.26, 0.14, 0.18, 0.03);
    coat(body, P.dark).beam([-0.4, 0.75, 0], [0.28, 0.78, 0], 0.07, 6);
    coat(body, P.rubber).beam([-0.8, 0.45, 0], [-0.74, 0.45, 0], 0.34, 12);
    coat(body, P.dark).beam([-0.6, 0.5, 0.26], [-0.7, 1.25, 0.3], 0.015, 4);
    if (detail) {
        aerial(m, -0.36, 0.819, 0.245);
        scout(body, team, m.part("glow", "light", "fixed"));
    }
    return armed(m.done(0.95, 0.5), 0.3, 0.78);
}

function heavy(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const track = m.part("track", "body", "track");
    tracks(track, 2.0, 0.62, 0.42, 0.48);
    if (detail) tread(m, track, 2.0, 0.62, 0.42, 0.48);
    hull(
        team,
        [
            [-0.95, 0.3],
            [0.98, 0.3],
            [0.98, 0.38],
            [0.55, 0.72],
            [-0.95, 0.72],
        ],
        -0.44,
        0.44,
    );
    coat(body, P.gunmetal).slab(-0.75, 0.72, 0, 0.35, 0.05, 0.8, 0.02);
    for (let k = 0; k < 5; k += 1) {
        coat(body, P.dark).block(-0.88 + k * 0.065, 0.765, 0, 0.025, 0.01, 0.7);
    }
    coat(body, P.crate).slab(-0.86, 0.72, 0.42, 0.22, 0.14, 0.12, 0.02).slab(-0.86, 0.72, -0.42, 0.22, 0.14, 0.12, 0.02);
    glow.block(0.98, 0.55, 0.34, 0.03, 0.06, 0.09).block(0.98, 0.55, -0.34, 0.03, 0.06, 0.09);
    const turret = m.part("turret", "body", "aim");
    const turretTeam = m.part("turretTeam", "team", "aim");
    const barrel = m.part("barrel", "body", "recoil");
    turretTeam.at(-0.05, 0.72, 0, 0).extrude(
        [
            [-0.42, 0],
            [0.42, 0],
            [0.36, 0.26],
            [-0.36, 0.26],
        ],
        -0.55,
        0.35,
    );
    turretTeam.pop();
    coat(turret, P.gunmetal).extrude(
        [
            [-0.36, 0.72],
            [0.36, 0.72],
            [0.3, 0.98],
            [-0.3, 0.98],
        ],
        0.3,
        0.5,
    );
    coat(turret, P.olive).slab(-0.72, 0.75, 0, 0.26, 0.2, 0.62, 0.03);
    coat(turret, P.steel).prism(-0.18, 0.98, 0.18, 0.12, 0.1, 0.1, 8, 0);
    coat(turret, P.dark).prism(-0.18, 1.08, 0.18, 0.1, 0.0, 0.02, 8, 0);
    coat(turret, P.dark).beam([-0.45, 0.98, -0.24], [-0.5, 1.6, -0.26], 0.015, 4);
    coat(turret, P.dark).block(0.08, 0.98, -0.2, 0.06, 0.06, 0.06);
    coat(barrel, P.dark).beam([0.45, 0.9, 0], [1.5, 0.95, 0], 0.13, 10);
    coat(barrel, P.gunmetal).beam([0.95, 0.92, 0], [1.1, 0.93, 0], 0.18, 10);
    coat(barrel, P.gunmetal).beam([1.42, 0.945, 0], [1.55, 0.95, 0], 0.17, 8);
    if (detail) luggage(body, turret, true);
    return armed(m.done(1.2, 0.8), 1.55, 0.97);
}

function siege(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const track = m.part("track", "body", "track");
    tracks(track, 1.75, 0.55, 0.36, 0.42);
    if (detail) tread(m, track, 1.75, 0.55, 0.36, 0.42);
    hull(
        team,
        [
            [-0.85, 0.28],
            [0.9, 0.28],
            [0.9, 0.34],
            [0.55, 0.62],
            [-0.85, 0.62],
        ],
        -0.39,
        0.39,
    );
    coat(body, P.gunmetal).beam([-0.8, 0.45, 0.38], [-1.12, 0.05, 0.62], 0.1, 6).beam([-0.8, 0.45, -0.38], [-1.12, 0.05, -0.62], 0.1, 6);
    coat(body, P.dark).slab(-1.12, 0, 0.62, 0.12, 0.12, 0.3, 0.02).slab(-1.12, 0, -0.62, 0.12, 0.12, 0.3, 0.02);
    coat(body, P.crate).slab(-0.6, 0.62, 0.3, 0.3, 0.12, 0.14, 0.02);
    const turret = m.part("turret", "body", "aim");
    const turretTeam = m.part("turretTeam", "team", "aim");
    const barrel = m.part("barrel", "body", "recoil");
    turretTeam.slab(-0.25, 0.62, 0, 0.85, 0.42, 0.66, 0.08);
    coat(turret, P.olive).slab(-0.7, 0.66, 0, 0.12, 0.32, 0.6, 0.03);
    coat(turret, P.gunmetal).slab(0.2, 0.75, 0, 0.18, 0.3, 0.36, 0.04);
    coat(turret, P.dark).beam([-0.5, 1.04, 0.25], [-0.55, 1.5, 0.27], 0.015, 4);
    coat(barrel, P.dark).beam([0.1, 0.95, 0], [1.85, 1.6, 0], 0.16, 10);
    coat(barrel, P.gunmetal).beam([0.15, 0.97, 0], [0.6, 1.14, 0], 0.24, 10);
    coat(barrel, P.gunmetal).beam([1.72, 1.555, 0], [1.9, 1.62, 0], 0.22, 8);
    if (detail) luggage(body, turret, false);
    return armed(m.done(1.6, 0.8), 1.9, 1.62);
}

function truck(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const cargo = m.joint("cargo", "body", "fill", [0, 0.48, 0], 0);
    axle(m, "a0", 0.62, 0.42, TIRE.truck, 0.16, detail);
    axle(m, "a1", -0.2, 0.42, TIRE.truck, 0.16, detail);
    axle(m, "a2", -0.66, 0.42, TIRE.truck, 0.16, detail);
    coat(body, P.dark).slab(0, 0.22, 0, 1.9, 0.12, 0.6, 0.02);
    team.slab(0.66, 0.34, 0, 0.52, 0.58, 0.82, 0.06);
    coat(body, P.glass).extrude(
        [
            [-0.36, 0.64],
            [0.36, 0.64],
            [0.34, 0.85],
            [-0.34, 0.85],
        ],
        0.91,
        0.93,
    );
    coat(body, P.glass).block(0.68, 0.66, 0.415, 0.3, 0.18, 0.01).block(0.68, 0.66, -0.415, 0.3, 0.18, 0.01);
    if (!detail) {
        coat(body, P.gunmetal).slab(0.97, 0.26, 0, 0.08, 0.12, 0.84, 0.02);
        for (const side of [-1, 1]) glow.block(0.98, 0.38, side * 0.31, 0.02, 0.065, 0.089);
    }
    louvres(body, 0.66, 0.918, 0, 0.28, 0.5, 6);
    for (const side of [-1, 1]) {
        coat(body, P.dark).beam([0.81, 0.81, side * 0.40], [0.80, 0.86, side * 0.53], 0.022, 4);
        coat(body, P.steel).block(0.80, 0.78, side * 0.52, 0.04, 0.13, 0.082);
        coat(body, P.rubber).block(0.62, 0.58, side * 0.41, 0.088, 0.028, 0.02);
    }
    coat(body, P.steel).beam([0.42, 0.4, 0.44], [0.42, 0.95, 0.44], 0.05, 6);
    for (const side of [-1, 1]) {
        coat(body, P.olive).slab(0.62, 0.38, side * 0.4, 0.5, 0.05, 0.18, 0.01);
        coat(body, P.olive).slab(-0.43, 0.38, side * 0.4, 0.82, 0.05, 0.18, 0.01);
    }
    coat(body, P.olive).block(-0.32, 0.4, 0, 1.16, 0.08, 0.84);
    if (!detail) {
        for (const side of [-1, 1]) {
            coat(body, P.olive).block(-0.32, 0.48, side * 0.419, 1.16, 0.26, 0.03);
            team.block(-0.319, 0.718, side * 0.427, 1.169, 0.035, 0.032);
        }
        coat(body, P.olive).block(-0.89, 0.48, 0, 0.03, 0.26, 0.84);
    }
    coat(cargo, P.crate).slab(-0.6, 0.48, -0.19, 0.42, 0.4, 0.34, 0.03).slab(-0.6, 0.48, 0.19, 0.42, 0.4, 0.34, 0.03);
    coat(cargo, P.canvas).slab(-0.12, 0.48, 0, 0.44, 0.4, 0.72, 0.06);
    if (detail) {
        aerial(m, 0.47, 0.975, -0.327);
        cab(body, team, glow);
        bed(body, team, cargo);
    }
    return m.done(1.0, 0.6);
}

function pioneer(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const track = m.part("track", "body", "track");
    tracks(track, 1.7, 0.55, 0.36, 0.42);
    if (detail) tread(m, track, 1.7, 0.55, 0.36, 0.42);
    team.slab(0, 0.28, 0, 1.5, 0.46, 0.8, 0.06);
    team.slab(0.42, 0.74, 0, 0.55, 0.42, 0.7, 0.06);
    coat(body, P.glass).extrude(
        [
            [-0.3, 0.84],
            [0.3, 0.84],
            [0.3, 1.08],
            [-0.3, 1.08],
        ],
        0.69,
        0.71,
    );
    coat(body, P.hazard).extrude(
        [
            [-0.62, 0.05],
            [0.62, 0.05],
            [0.62, 0.5],
            [-0.62, 0.5],
        ],
        0.95,
        1.02,
    );
    for (let k = 0; k < 6; k += 1) {
        coat(body, P.dark).block(1.03, 0.1, -0.5 + k * 0.2, 0.01, 0.38, 0.07);
    }
    coat(body, P.gunmetal).beam([0.62, 0.35, 0.3], [0.96, 0.25, 0.3], 0.07, 6).beam([0.62, 0.35, -0.3], [0.96, 0.25, -0.3], 0.07, 6);
    coat(body, P.gunmetal).beam([-0.72, 0.86, 0], [0.48, 0.86, 0], 0.12, 6);
    coat(body, P.steel).prism(-0.5, 0.74, 0, 0.12, 0.36, 0.22, 10, 0);
    coat(body, P.dark).beam([0.48, 0.86, 0], [0.62, 0.7, 0], 0.03, 4);
    coat(body, P.ceramic).block(-0.1, 0.74, 0.3, 0.5, 0.06, 0.06);
    glow.block(0.7, 1.15, 0.2, 0.06, 0.04, 0.06).block(0.7, 1.15, -0.2, 0.06, 0.04, 0.06);
    return m.done(1.2, 0.8);
}

// Why: 造型按类型名登记（《引擎实现说明》8.9），以后换成 glTF 模型只改这两张表。
function house(): Model {
    const m = new Maker();
    const pole = m.part("mast", "body", "fixed");
    coat(pole, P.steel).beam([0.72, 2.32, 0], [0.72, 4.18, 0], 0.045, 6);
    m.part("flag", "team", "fixed").block(1.16, 3.56, 0, 0.89, 0.57, 0.06);
    const model = m.done(4.18, 1.75);
    const geometry = homestead("cottage", true);
    geometry.scale(0.92, 1, 0.92);
    // 场景模型的 finish.z 是材质编号，实体着色器用同一分量控制织物和旗帜形变。
    const finish = geometry.getAttribute("finish");
    for (let i = 0; i < finish.count; i++) {
        const kind = finish.getZ(i);
        const surface = kind === FINISH.glass ? P.glass : kind === FINISH.metal ? P.steel : P.concrete;
        finish.setXYZ(i, surface.metal, surface.rough, 0);
    }
    model.pieces.push({ geometry, motion: "fixed", tint: "body", pivot: [0, 0, 0], rate: 0 });
    return model;
}

function tree(): Model {
    const m = new Maker();
    const body = m.part("tree", "body", "fixed");
    coat(body, P.crate).prism(0, -0.16, 0, 0.24, 0.082, 2.58, 8, 0);
    for (let layer = 0; layer < 5; layer++) {
        const y = 0.62 + layer * 0.43;
        const width = 1.1 - layer * 0.147;
        body.paint(linear([0x293f26, 0x36522e, 0x486537, 0x517443, 0x63834a][layer]!)).finish(0, 1, 0);
        body.prism(0, y, 0, width, 0.02, 1.24, 9, layer * 0.73);
        for (let i = 0; i < 7; i++) {
            const a = i * 2.4 + layer;
            body.prism(Math.cos(a) * width * 0.7, y - 0.13, Math.sin(a) * width * 0.7, width * 0.32, 0.01, 0.61, 5, a);
        }
    }
    return m.done(3.58, 1.75);
}

function recon(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    axle(m, "front", 0.36, 0.32, TIRE.scout, 0.11, detail);
    axle(m, "back", -0.36, 0.32, TIRE.scout, 0.11, detail);
    m.part("team", "team", "fixed").slab(0, 0.17, 0, 1.08, 0.28, 0.61, 0.06);
    coat(body, P.glass).slab(0.18, 0.45, 0, 0.48, 0.17, 0.52, 0.04);
    coat(body, P.steel).beam([-0.27, 0.45, 0], [-0.27, 0.91, 0], 0.035, 6);
    coat(m.part("array", "body", "spin"), P.ceramic).slab(0, 0.93, 0, 0.56, 0.13, 0.11, 0.03);
    if (detail) aerial(m, -0.33, 0.45, 0.23);
    return m.done(1.06, 0.49);
}

function sapper(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    tracks(m.part("track", "body", "track"), 0.86, 0.29, 0.2, 0.23);
    team.slab(-0.045, 0.21, 0, 0.71, 0.31, 0.49, 0.05);
    coat(body, P.glass).slab(-0.06, 0.52, 0, 0.32, 0.16, 0.37, 0.03);
    coat(m.part("blade", "body", "recoil"), P.hazard).slab(0.43, 0.04, 0, 0.12, 0.31, 0.84, 0.025);
    if (detail) {
        tread(m, body, 0.86, 0.29, 0.2, 0.23);
        coat(body, P.dark).block(-0.33, 0.52, 0, 0.09, 0.29, 0.08);
    }
    return armed(m.done(0.8, 0.4), 0.5, 0.31);
}

function fieldwork(station: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    coat(body, P.dark).slab(0, -0.1, 0, 3.88, 0.26, 3.88, 0.14);
    if (station) {
        for (const x of [-1.42, 1.42]) {
            for (const z of [-1.32, 1.32]) coat(body, P.steel).block(x, 0.1, z, 0.13, 1.95, 0.13);
        }
        team.slab(0, 2.04, 0, 3.75, 0.2, 3.32, 0.07);
        for (const x of [-0.97, 0, 0.97]) {
            for (const z of [-0.8, 0.24]) {
                coat(body, P.crate).slab(x, 0.16, z, 0.9, 0.88, 0.93, 0.05);
                coat(body, P.steel).block(x, 0.14, z, 0.09, 0.93, 0.96);
            }
            coat(body, P.ceramic).block(x, 2.24, 0, 0.28, 0.03, 1.85);
        }
    } else {
        for (const side of [-1, 1]) {
            for (let layer = 0; layer < 3; layer++) {
                for (let k = -2; k <= 2; k++) {
                    const y = 0.12 + layer * 0.31;
                    const at = k * 0.74 + (layer % 2) * 0.1;
                    coat(body, P.crate).slab(at, y, side * 1.56, 0.73, 0.34, 0.64, 0.11);
                    if (Math.abs(k) < 2 && (k !== 0 || side < 0)) {
                        coat(body, P.crate).slab(side * 1.56, y, at, 0.64, 0.34, 0.73, 0.11);
                    }
                }
            }
            team.block(0, 0.48, side * 1.88, 1.22, 0.31, 0.07);
        }
        coat(body, P.steel).block(-1.43, 0.8, -1.44, 0.08, 1.5, 0.08);
        team.block(-0.87, 1.69, -1.44, 1.1, 0.62, 0.06);
    }
    return m.done(2.3, 1.9);
}

const STRUCTURES: Record<string, (size: number) => Model> = {
    core,
    relay,
    extractor,
    hubstation,
    factory,
    turret: () => gun("turret"),
    battery: () => gun("battery"),
    depot,
    outpost,
    wall,
    tree,
    house,
    bunker: () => gun("bunker"),
    lance: () => gun("lance"),
    fort: () => fieldwork(false),
    supply_station: () => fieldwork(true),
};

const UNITS: Record<string, (detail: boolean) => Model> = { infantry, raider, heavy, siege, truck, pioneer, scout: recon, sapper };

function fallback(size: number): Model {
    const m = new Maker();
    coat(m.part("body", "body", "fixed"), P.concrete).block(0, 0, 0, size * 0.9, 1.5, size * 0.9);
    m.part("team", "team", "fixed").block(0, 1.5, 0, size * 0.7, 0.2, size * 0.7);
    return m.done(1.7, 1.2);
}

export function structureModel(kind: string, size: number): Model {
    return (STRUCTURES[kind] ?? fallback)(size);
}

export function unitModel(kind: string, scene?: Scene): Model {
    return fitChassis(UNITS[kind]?.(false) ?? fallback(1.4), chassisScale(scene, kind));
}

export function closeModel(kind: string, scene?: Scene): Model {
    return fitChassis(UNITS[kind]?.(true) ?? fallback(1.4), chassisScale(scene, kind));
}

export function scaffoldModel(): Model {
    return scaffold();
}

// Why: 爆炸飞出的碎块，按单位尺寸造型，颜色全由实例颜色决定。
export function debrisModel(): Model {
    const m = new Maker();
    const piece = coat(m.part("body", "body", "fixed"), P.white);
    piece.tilt(0.55).prism(0, -0.19, 0, 0.52, 0.36, 0.33, 5, 0.35).pop();
    piece.beam([-0.45, -0.20, 0.3], [0.28, 0.28, -0.34], 0.18, 4);
    return m.done(0.75, 0.4);
}
