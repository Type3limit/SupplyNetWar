import { courseAt, wrap, type Course } from "../course.js";
import { findIndex } from "../frame.js";
import { visibleTo, type View } from "../renderer.js";
import type { Scene } from "../scene.js";
import type { Builder } from "./kit.js";
import { Maker, P, coat, type Model } from "./parts.js";

const SIDES = [-1, 1];
// 车轮转过五分之一圈后图案重合。
const SPOKES = 5;
const SEGMENTS = 10;
const CHASSIS = { raider: 0.8, truck: 0.91 } as const;
export const TIRE = { raider: 0.215, truck: 0.21, scout: 0.16 } as const;
export const RADII = { raider: TIRE.raider * CHASSIS.raider, truck: TIRE.truck * CHASSIS.truck, scout: TIRE.scout } as const;

export function chassisScale(scene: Scene | undefined, kind: string): number {
    if (kind !== "raider" && kind !== "truck") return 1;
    const radius = scene?.rules.units[kind]?.radius;
    if (!scene || !radius) return CHASSIS[kind];
    const length = kind === "raider" ? 0.93 : 1.09;
    return Math.min(CHASSIS[kind], radius / (scene.map.cell * length));
}

export function fitChassis(model: Model, scale: number): Model {
    if (scale === 1) return model;
    for (const part of model.pieces) {
        part.geometry.scale(scale, scale, scale);
        const [x, y, z] = part.pivot;
        part.pivot = [x * scale, y * scale, z * scale];
        if (part.motion === "roll") part.rate /= scale;
    }
    model.height *= scale;
    model.anchor *= scale;
    if (model.muzzle) model.muzzle = [model.muzzle[0] * scale, model.muzzle[1] * scale];
    return model;
}

export const TRACKS: Readonly<Record<string, number>> = { heavy: 2, destroyer: 1.8, siege: 1.75, pioneer: 1.7, flak: 1.65, sapper: 0.86 };
export const stepLength = (span: number): number => span * 0.94 / 17;

// Why: 相邻两个 tick 以实际路程选择最近的等价轮辐，转弯不受地图原点影响，跳转后也能重现同一轮位。
export function wheelRoll(view: View, index: number, radius: number): number {
    const { cell } = view.scene.map;
    const { tick, scene, perspective } = view;
    const now = courseAt(view, tick)!;
    const along = (course: Course, row: number): number => (course.x[row]! * Math.cos(course.angle[row]!) + course.y[row]! * Math.sin(course.angle[row]!)) / cell;
    const end = along(now, index);
    const old = view.previous?.units;
    const i = old ? findIndex(old.id, old.rows, view.next.units.id[index]!) : -1;
    if (!old || i < 0 || !visibleTo(old.seen[i]!, old.owner[i]!, scene, perspective)) return end;
    const before = courseAt(view, tick - 1)!;
    const start = along(before, i);
    const dx = (now.x[index]! - before.x[i]!) / cell;
    const dy = (now.y[index]! - before.y[i]!) / cell;
    const angle = before.angle[i]! + wrap(now.angle[index]! - before.angle[i]!) * 0.5;
    const distance = dx * Math.cos(angle) + dy * Math.sin(angle);
    const period = radius * 2 * Math.PI / SPOKES;
    const steps = Math.round((distance - (end - start)) / period);
    return start + (end - start + steps * period) * view.alpha;
}

export function axle(m: Maker, name: string, x: number, z: number, r: number, width: number, detail: boolean): void {
    const segments = detail ? SEGMENTS * 2 : SEGMENTS;
    for (const side of SIDES) {
        const wheel = m.joint(detail ? name + side : name, "body", "roll", [x, r, detail ? side * z : 0], 1 / r);
        const outer = (z + width * 0.5) * side;
        const inside = (z - width * 0.5) * side;
        wheel.at(x, r, 0, 0);
        coat(wheel, P.rubber).beam([0, 0, inside], [0, 0, outer], r * (detail ? 1.89 : 2), segments);
        if (detail) {
            wheel.beam([0, 0, outer], [0, 0, outer + side * 0.015], r * 1.64, segments);
            for (let j = 0; j < segments; j++) {
                const q = j * Math.PI * 2 / segments;
                const shift = j % 2 === 0 ? 0.025 : -0.025;
                wheel.tilt(q);
                coat(wheel, P.black).block(0, r * 0.915, side * (z + shift), r * 0.257, 0.016, width * 0.757);
                coat(wheel, P.rubber).block(-0.011, r * 0.876, side * (z - shift * 1.93), r * 0.186, 0.022, width * 0.48);
                wheel.pop();
            }
        }
        const face = outer + side * 0.018;
        coat(wheel, P.steel).beam([0, 0, outer], [0, 0, face], r * 1.15, segments);
        coat(wheel, P.dark).beam([0, 0, face], [0, 0, face + side * 0.008], r * 0.88, SEGMENTS);
        if (detail) {
            coat(wheel, P.rim).beam([0, 0, face], [0, 0, face + side * 0.019], r * 0.49, SEGMENTS);
            coat(wheel, P.gunmetal).beam([0, 0, face], [0, 0, face + side * 0.029], r * 0.307, SEGMENTS);
            for (let j = 0; j < SPOKES; j++) {
                const u = r * 0.328;
                wheel.tilt(j * Math.PI * 2 / SPOKES);
                coat(wheel, P.steel).beam([u, 0, face], [u, 0, face + side * 0.022], 0.03, 6);
                coat(wheel, P.black).beam([r * 0.5, 0, face], [r * 0.5, 0, face + side * 0.006], 0.045, 7);
                wheel.pop();
            }
        }
        wheel.pop();
    }
}

function grille(body: Builder, x: number, y: number, w: number, h: number): void {
    coat(body, P.gunmetal).slab(x, y, 0, 0.073, h, w, 0.02);
    coat(body, P.black).block(x + 0.039, y + 0.019, 0, 0.017, h - 0.038, w - 0.031);
    for (let j = 1; j <= 5; j++) coat(body, P.steel).block(x + 0.049, y + h * j / 6, 0, 0.021, 0.012, w * 0.821);
    coat(body, P.dark).block(x + 0.059, y + h * 0.21, 0, 0.019, h * 0.6, 0.055);
    coat(body, P.trim).block(x + 0.07, y + h * 0.36, 0, 0.009, h * 0.21, 0.039);
}

function bumper(body: Builder, lights: Builder, x: number, z: number): void {
    for (const s of SIDES) {
        const p = s * z;
        coat(body, P.dark).slab(x, 0.339, p, 0.105, 0.159, 0.168, 0.026);
        coat(body, P.black).beam([x + 0.049, 0.411, p], [x + 0.064, 0.411, p], 0.11, 11);
        lights.beam([x + 0.063, 0.411, p], [x + 0.071, 0.411, p], 0.083, 12);
        coat(body, P.amber).block(x + 0.058, 0.461, p, 0.022, 0.024, 0.084);
        coat(body, P.steel).block(x + 0.073, 0.41, p, 0.009, 0.007, 0.124);
        coat(body, P.black).block(x + 0.073, 0.253, p * 0.722, 0.07, 0.16, 0.034);
        coat(body, P.hazard).block(x + 0.11, 0.267, p * 0.722, 0.006, 0.066, 0.032);
        coat(body, P.dark).slab(x + 0.038, 0.23, p * 0.941, 0.098, 0.112, 0.282, 0.016);
    }
    coat(body, P.black).block(x + 0.047, 0.215, 0, 0.064, 0.117, z * 2.07);
    coat(body, P.trim).block(x + 0.083, 0.244, 0, 0.007, 0.052, 0.17);
    for (const j of [-2, -1, 1, 2]) coat(body, P.dark).block(x + 0.09, 0.251, 0.031 * j, 0.008, 0.033, 0.016);
}

export function cab(body: Builder, team: Builder, glow: Builder): void {
    grille(body, 0.935, 0.37, 0.483, 0.244);
    bumper(body, glow, 0.965, 0.31);
    coat(body, P.black).block(0.928, 0.63, 0, 0.035, 0.017, 0.762);
    coat(body, P.gunmetal).block(0.936, 0.646, 0, 0.027, 0.202, 0.026);
    coat(body, P.gunmetal).slab(0.878, 0.857, 0, 0.263, 0.043, 0.87, 0.025);
    coat(body, P.rubber).slab(0.662, 0.907, 0, 0.481, 0.02, 0.728, 0.012);
    team.slab(0.662, 0.922, 0, 0.44, 0.016, 0.5, 0.006);
    team.block(0.932, 0.602, 0, 0.022, 0.026, 0.8);
    for (const s of SIDES) {
        coat(body, P.gunmetal).beam([0.944, 0.657, s * 0.055], [0.944, 0.704, s * 0.302], 0.011, 5);
        coat(body, P.black).beam([0.949, 0.631, s * 0.293], [0.948, 0.679, s * 0.13], 0.012, 4);
        body.block(0.933, 0.625, s * 0.354, 0.023, 0.229, 0.02);
        coat(body, P.gunmetal).slab(0.665, 0.405, 0.413 * s, 0.462, 0.241, 0.044, 0.017);
        team.slab(0.673, 0.424, 0.441 * s, 0.399, 0.198, 0.021, 0.009);
        coat(body, P.rubber).block(0.533, 0.569, 0.453 * s, 0.087, 0.025, 0.009);
        coat(body, P.rubber).block(0.783, 0.657, 0.421 * s, 0.019, 0.19, 0.018);
        coat(body, P.steel).block(0.462, 0.368, 0.49 * s, 0.169, 0.027, 0.144);
        coat(body, P.dark).slab(0.256, 0.218, s * 0.329, 0.269, 0.225, 0.264, 0.044);
        coat(body, P.steel).block(0.256, 0.32, 0.464 * s, 0.27, 0.038, 0.021);
        coat(body, P.amber).block(0.912, 0.911, s * 0.301, 0.075, 0.029, 0.085);
        glow.block(0.95, 0.914, s * 0.301, 0.011, 0.022, 0.061);
        coat(body, P.black).beam([0.493, 0.928, 0.281 * s], [0.833, 0.928, 0.281 * s], 0.054, 6);
        for (const x of [0.473, 0.812]) coat(body, P.steel).block(x, 0.911, s * 0.272, 0.029, 0.083, 0.243);
        coat(body, P.canvas).beam([0.48, 0.983, s * 0.286], [0.803, 0.983, s * 0.286], 0.093, 9);
        for (const x of [0.539, 0.721]) coat(body, P.webbing).block(x, 0.954, s * 0.286, 0.027, 0.076, 0.095);
    }
    coat(body, P.dark).prism(0.393, 0.675, 0.445, 0.054, 0.054, 0.395, 8, 0);
    coat(body, P.steel).prism(0.393, 1.04, 0.445, 0.048, 0.048, 0.055, 8, 0);
    coat(body, P.black).prism(0.393, 1.091, 0.445, 0.033, 0.033, 0.009, 8, 0);
}

export function bed(body: Builder, team: Builder, cargo: Builder): void {
    for (const side of SIDES) {
        const z = side * 0.427;
        for (let i = 0; i < 3; i++) {
            const y = 0.478 + i * 0.081;
            coat(body, P.canvas).slab(-0.319, y, z, 1.148, 0.074, 0.027, 0.009);
            if (side === 1) coat(body, P.canvas).slab(-0.911, y, 0, 0.027, 0.074, 0.844, 0.009);
        }
        team.block(-0.319, 0.718, z, 1.169, 0.035, 0.032);
        for (let j = 0; j < 5; j++) {
            const x = -0.875 + j * 0.278;
            coat(body, P.dark).block(x, 0.471, z * 1.045, 0.042, 0.294, 0.031);
            for (const h of [0.496, 0.684]) coat(body, P.steel).block(x, h, z * 1.092, 0.025, 0.019, 0.014);
            coat(body, P.trim).block(x, 0.485, z * 1.086, 0.019, 0.037, 0.018);
        }
        coat(body, P.dark).slab(-0.913, 0.278, 0.313 * side, 0.101, 0.142, 0.186, 0.025);
        coat(body, P.enamel).block(-0.966, 0.312, 0.336 * side, 0.026, 0.066, 0.088);
        coat(body, P.amber).block(-0.966, 0.312, 0.256 * side, 0.026, 0.066, 0.051);
        coat(body, P.rubber).block(-0.907, 0.087, side * 0.412, 0.036, 0.269, 0.177);
        coat(cargo, P.webbing).block(-0.117, 0.735, side * 0.17, 0.448, 0.149, 0.042);
        for (const q of SIDES) {
            const px = -0.602 + q * 0.128;
            coat(cargo, P.loop).block(px, 0.709, side * 0.19, 0.025, 0.181, 0.346);
        }
    }
    for (const x of [-0.836, -0.342, 0.188]) {
        for (const s of SIDES) {
            coat(body, P.steel).beam([x, 0.727, s * 0.406], [x, 0.934, s * 0.392], 0.023, 5);
            body.beam([x, 0.934, s * 0.392], [x, 1.018, s * 0.279], 0.023, 5);
        }
        body.beam([x, 1.018, -0.279], [x, 1.018, 0.279], 0.023, 5);
    }
    coat(body, P.cloth).beam([0.171, 1.012, -0.383], [0.171, 1.012, 0.383], 0.113, 9);
    for (const s of SIDES) coat(body, P.loop).beam([0.171, 1.012, s * 0.19], [0.171, 1.012, s * 0.236], 0.123, 9);
}

export function aerial(m: Maker, x: number, y: number, z: number): void {
    const socket = m.part("body", "body", "fixed");
    coat(socket, P.black).prism(x, y - 0.07, z, 0.03, 0.026, 0.084, 7, 0);
    const wire = m.joint("antenna", "body", "flex", [x, y, z], 0.86);
    coat(wire, P.dark).beam([x, y, z], [x - 0.043, y + 0.54, z], 0.011, 5);
    coat(wire, P.trim).beam([x - 0.043, y + 0.54, z], [x - 0.047, y + 0.571, z], 0.014, 5);
}

export function bundle(body: Builder, x: number, y: number, z: number, length: number): void {
    const l = x - length / 2;
    const r = x + length / 2;
    coat(body, P.webbing).slab(x, y - 0.09, z, length * 0.93, 0.037, 0.168, 0.018);
    coat(body, P.canvas).beam([l, y, z], [r, y, z], 0.174, 11);
    for (const end of [l, r]) {
        coat(body, P.loop).beam([end - 0.012, y, z], [end + 0.012, y, z], 0.156, 10);
        coat(body, P.dark).beam([end - 0.014, y, z], [end + 0.014, y, z], 0.087, 10);
    }
    for (const u of [-0.31, 0.26]) {
        const p = x + length * u;
        coat(body, P.leather).beam([p - 0.02, y, z], [p + 0.02, y, z], 0.184, 10);
        coat(body, P.trim).block(p, y + 0.081, z, 0.044, 0.017, 0.047);
    }
}
