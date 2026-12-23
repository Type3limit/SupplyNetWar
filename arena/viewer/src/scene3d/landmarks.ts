import { missileBody } from "./gunship.js";
import { crate, ladder, mast, rail } from "./industry.js";
import type { Builder } from "./kit.js";
import { Maker, P, coat, tower, type Model } from "./parts.js";

const SIDES = [-1, 1];
const TURN = Math.PI * 2;

export const PAD_LEVEL = 0.27;
export const DISH_SPEED = 0.7;
// 冷却塔的塔口：烟从这里升起来。
export const STACKS = [[-2.45, 4.62, -2.3], [1.75, 4.62, -2.5]] as const;

function each(count: number, visit: (angle: number, k: number) => void): void {
    for (let k = 0; k < count; k++) visit((TURN * k) / count, k);
}

function windows(body: Builder, glow: Builder, x: number, y: number, z: number, width: number, height: number, count: number): void {
    coat(body, P.glass).block(x, y, z, width, height, 0.05);
    for (let k = 0; k <= count; k++) coat(body, P.steel).block(x - width / 2 + (width * k) / count, y - 0.03, z, 0.045, height + 0.06, 0.09);
    coat(body, P.steel).block(x, y - 0.05, z, width + 0.08, 0.05, 0.12);
    glow.block(x, y + height * 0.36, z + Math.sign(z) * 0.018, width * 0.94, height * 0.2, 0.02);
}

export function airfield(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    coat(body, P.slab).slab(0, -0.14, 0, 5.86, 0.3, 5.86, 0.1);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) coat(body, P.concrete).slab(i * 1.93, 0.12, j * 1.93, 1.88, 0.06, 1.88, 0.03);
    // 起降坪：深色道面、一圈队伍色的边线和正中的 H。
    coat(body, P.gunmetal).prism(0, 0.13, 0, 2.2, 2.16, 0.09, 40, 0);
    team.prism(0, 0.18, 0, 2.06, 2.06, 0.055, 40, 0);
    coat(body, P.dark).prism(0, 0.19, 0, 1.86, 1.86, 0.06, 40, 0);
    coat(body, P.pale).prism(0, 0.2, 0, 1.2, 1.2, 0.056, 32, 0);
    coat(body, P.dark).prism(0, 0.2, 0, 1.09, 1.09, 0.061, 32, 0);
    coat(body, P.pale);
    for (const side of SIDES) body.block(side * 0.36, 0.2, 0, 0.19, 0.067, 1.2);
    body.block(0, 0.2, 0, 0.6, 0.067, 0.19);
    each(12, (angle) => {
        body.at(0, 0, 0, angle);
        glow.at(0, 0, 0, angle);
        coat(body, P.steel).prism(1.96, 0.22, 0, 0.075, 0.06, 0.05, 8, 0);
        glow.prism(1.96, 0.265, 0, 0.046, 0.03, 0.035, 8, 0);
        body.pop();
        glow.pop();
    });
    // 塔台。
    coat(body, P.concrete).slab(-2.2, 0.14, -2.2, 1.25, 1.35, 1.25, 0.07);
    coat(body, P.gunmetal).slab(-2.2, 1.46, -2.2, 1.42, 0.1, 1.42, 0.03);
    const corner = (half: number): [number, number][] => [[-2.2 - half, -2.2 - half], [-2.2 + half, -2.2 - half], [-2.2 + half, -2.2 + half], [-2.2 - half, -2.2 + half]];
    coat(body, P.glass).taper(corner(0.53), 1.55, corner(0.64), 2.02);
    for (const x of SIDES) for (const z of SIDES) coat(body, P.steel).beam([-2.2 + x * 0.53, 1.55, -2.2 + z * 0.53], [-2.2 + x * 0.64, 2.02, -2.2 + z * 0.64], 0.07, 4);
    team.slab(-2.2, 2.01, -2.2, 1.5, 0.13, 1.5, 0.05);
    coat(body, P.dark).slab(-2.32, 2.13, -2.1, 0.5, 0.14, 0.36, 0.03).beam([-1.86, 2.1, -2.5], [-1.86, 3.05, -2.5], 0.035, 5);
    coat(body, P.ceramic).prism(-2.05, 2.13, -2.42, 0.2, 0.1, 0.16, 10, 0);
    glow.prism(-1.86, 3.05, -2.5, 0.055, 0.02, 0.09, 6, 0);
    windows(body, glow, -2.2, 0.72, -1.565, 0.84, 0.32, 3);
    ladder(body, -2.68, -1.545, 0.15, 1.5);
    // 加油车位：两个横放的油罐、软管盘和弹药箱。
    for (const z of [-2.52, -1.98]) {
        coat(body, P.pale).beam([1.72, 0.52, z], [2.78, 0.52, z], 0.46, 14);
        for (const x of [1.98, 2.52]) {
            coat(body, P.gunmetal).beam([x, 0.52, z], [x + 0.045, 0.52, z], 0.485, 14).slab(x + 0.02, 0.14, z, 0.12, 0.22, 0.4, 0.02);
        }
        coat(body, P.enamel).beam([2.2, 0.52, z], [2.3, 0.52, z], 0.47, 14);
    }
    coat(body, P.dark).beam([1.62, 0.36, -2.52], [1.62, 0.36, -1.98], 0.07, 6);
    crate(body, 2.45, 0.17, 2.4, 0.62);
    crate(body, 2.4, 0.61, 2.42, 0.5);
    crate(body, 1.86, 0.17, 2.55, 0.5);
    coat(body, P.olive).slab(-2.45, 0.17, 2.4, 0.66, 0.42, 0.8, 0.05);
    for (const k of [-0.2, 0, 0.2]) coat(body, P.pale).beam([-2.45 + k, 0.64, 2.05], [-2.45 + k, 0.64, 2.72], 0.12, 8);
    mast(body, team, -1.78, 0.15, 2.55, 1.9);
    return m.done(2.3, 1.6);
}

function hatch(body: Builder, y: number): void {
    for (let k = -5; k <= 5; k++) coat(body, k % 2 === 0 ? P.hazard : P.dark).block(k * 0.25, y, 0, 0.24, 0.02, 0.17);
}

export function silo(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const charge = m.joint("charge", "light", "fill", [0, 0.62, 0], 0);
    coat(body, P.slab).slab(0, -0.14, 0, 5.86, 0.3, 5.86, 0.1);
    for (const x of SIDES) for (const z of SIDES) coat(body, P.concrete).slab(x * 1.46, 0.12, z * 1.46, 2.86, 0.07, 2.86, 0.04);
    // 井口：八角形的护圈，正中的方井平时被两扇滑动的井盖盖住。
    coat(body, P.concrete).prism(0, 0.1, 0, 2.3, 2.02, 0.56, 8, Math.PI / 8);
    team.prism(0, 0.6, 0, 1.99, 1.99, 0.09, 8, Math.PI / 8);
    coat(body, P.gunmetal).prism(0, 0.6, 0, 1.78, 1.76, 0.11, 8, Math.PI / 8);
    coat(body, P.black).block(0, 0.6, 0, 1.6, 0.115, 1.6);
    for (const side of SIDES) {
        coat(body, P.steel).block(0, 0.69, side * 0.86, 3.3, 0.06, 0.09);
        body.at(0, 0, side * 0.86, 0);
        hatch(body, 0.75);
        body.pop();
        const lid = m.joint("lid" + side, "body", "door", [side, 0, 0], side * 0.88);
        const mark = m.joint("mark" + side, "team", "door", [side, 0, 0], side * 0.88);
        coat(lid, P.plate).slab(side * 0.42, 0.72, 0, 0.83, 0.2, 1.62, 0.05);
        for (const z of [-0.55, 0, 0.55]) coat(lid, P.gunmetal).slab(side * 0.42, 0.9, z, 0.72, 0.05, 0.14, 0.02);
        for (const z of SIDES) coat(lid, P.steel).prism(side * 0.72, 0.9, z * 0.66, 0.06, 0.05, 0.06, 8, 0);
        mark.slab(side * 0.42, 0.915, 0.275, 0.56, 0.025, 0.3, 0.01).slab(side * 0.42, 0.915, -0.275, 0.56, 0.025, 0.3, 0.01);
    }
    each(4, (angle) => {
        const turn = angle + Math.PI / 4;
        for (const part of [body, glow, charge]) part.at(0, 0, 0, turn);
        coat(body, P.dark).slab(2.12, 0.14, 0, 0.36, 1.12, 0.5, 0.05);
        coat(body, P.black).block(2.3, 0.6, 0, 0.03, 0.58, 0.3);
        charge.block(2.315, 0.62, 0, 0.03, 0.54, 0.24);
        coat(body, P.hazard).block(2.12, 1.24, 0, 0.3, 0.05, 0.44);
        coat(body, P.copper).beam([2.0, 0.3, 0.34], [2.6, 0.18, 0.62], 0.09, 6).beam([2.0, 0.3, -0.34], [2.6, 0.18, -0.62], 0.09, 6);
        for (const part of [body, glow, charge]) part.pop();
    });
    // 导弹竖在井里，充能到后半程升起来，弹头露出井口。
    const rocket = m.joint("rocket", "body", "lift", [0, 0, 0], 2.05);
    const stripe = m.joint("stripe", "team", "lift", [0, 0, 0], 2.05);
    rocket.at(0, -1.24, 0, 0).tilt(Math.PI / 2);
    stripe.at(0, -1.24, 0, 0).tilt(Math.PI / 2);
    missileBody(rocket, stripe);
    rocket.pop().pop();
    stripe.pop().pop();
    // 角上的控制室、通风塔和天线。
    coat(body, P.concrete).slab(-2.28, 0.14, 2.28, 1.1, 0.95, 1.1, 0.08);
    team.slab(-2.28, 1.07, 2.28, 1.18, 0.12, 1.18, 0.04);
    windows(body, glow, -2.28, 0.55, 2.84, 0.74, 0.24, 3);
    coat(body, P.gunmetal).prism(2.35, 0.14, -2.35, 0.36, 0.32, 0.95, 12, 0);
    coat(body, P.dark).prism(2.35, 1.08, -2.35, 0.42, 0.42, 0.12, 12, 0);
    for (const x of [-2.62, -2.2]) coat(body, P.steel).prism(x, 0.14, -2.4, 0.18, 0.18, 1.05, 12, 0).prism(x, 1.19, -2.4, 0.18, 0.06, 0.14, 12, 0);
    coat(body, P.copper).beam([-2.62, 0.4, -2.22], [-2.62, 0.4, -1.5], 0.08, 6).beam([-2.2, 0.4, -2.22], [-2.2, 0.4, -1.5], 0.08, 6);
    coat(body, P.dark).beam([-2.6, 1.15, 1.98], [-2.6, 2.7, 1.98], 0.04, 5);
    for (const y of [1.85, 2.2]) coat(body, P.dark).beam([-2.83, y, 1.98], [-2.37, y, 1.98], 0.025, 4);
    glow.prism(-2.6, 2.7, 1.98, 0.06, 0.02, 0.1, 6, 0);
    mast(body, team, 2.45, 0.15, 2.45, 1.7);
    return m.done(1.7, 1.2);
}

function coolingTower(body: Builder, team: Builder, x: number, z: number): void {
    body.at(x, 0, z, 0);
    team.at(x, 0, z, 0);
    coat(body, P.slab).prism(0, 0, 0, 2.05, 1.98, 0.2, 28, 0);
    each(18, (angle) => {
        const at = (a: number, r: number): [number, number, number] => [r * Math.cos(a), r === 1.86 ? 0.15 : 0.72, r * Math.sin(a)];
        coat(body, P.concrete).beam(at(angle, 1.86), at(angle + TURN / 36, 1.72), 0.09, 4).beam(at(angle, 1.86), at(angle - TURN / 36, 1.72), 0.09, 4);
    });
    coat(body, P.dark).prism(0, 0.18, 0, 1.5, 1.5, 0.6, 24, 0);
    coat(body, P.pale).loft(0, 0, [[0.68, 1.76, 1.76, 0], [1.2, 1.56, 1.56, 0], [1.9, 1.34, 1.34, 0], [2.7, 1.18, 1.18, 0], [3.5, 1.13, 1.13, 0], [4.2, 1.18, 1.18, 0], [4.6, 1.25, 1.25, 0]], 28);
    team.loft(0, 0, [[3.1, 1.165, 1.165, 0], [3.5, 1.145, 1.145, 0], [3.86, 1.165, 1.165, 0]], 28);
    coat(body, P.concrete).prism(0, 4.52, 0, 1.29, 1.31, 0.13, 28, 0);
    coat(body, P.black).prism(0, 4.62, 0, 1.13, 1.13, 0.045, 24, 0);
    ladder(body, 0, 1.36, 1.86, 4.6);
    body.pop();
    team.pop();
}

export function powerPlant(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    coat(body, P.slab).slab(0, -0.14, 0, 9.8, 0.28, 9.8, 0.14);
    for (const [x, z] of STACKS.map(([x, , z]) => [x, z] as const)) coolingTower(body, team, x, z);
    // 汽轮机厂房：窗带朝镜头，屋顶一条队伍色的采光棚。
    coat(body, P.concrete).slab(-1.35, 0.1, 2.05, 5.9, 1.95, 2.5, 0.08);
    coat(body, P.gunmetal).slab(-1.35, 2.0, 2.05, 6.1, 0.14, 2.7, 0.04);
    team.at(-1.35, 0, 2.05, 0).extrude([[-0.62, 2.1], [0.62, 2.1], [0.4, 2.52], [-0.4, 2.52]], -2.75, 2.75).pop();
    for (let k = 0; k < 6; k++) coat(body, P.steel).block(-3.85 + k, 2.1, 2.05, 0.09, 0.46, 1.4);
    for (const x of [-3.2, -1.35, 0.5]) windows(body, glow, x, 1.08, 3.31, 1.5, 0.48, 5);
    coat(body, P.dark).block(-3.2, 0.14, 3.31, 0.95, 0.74, 0.06);
    for (let k = 0; k < 5; k++) coat(body, P.gunmetal).block(-3.2, 0.2 + k * 0.14, 3.35, 0.9, 0.04, 0.03);
    // 冷却水管从厂房通到两座塔。
    for (const [x, z] of [[-3.1, -0.35], [-1.8, -0.35], [1.1, -0.55], [2.3, -0.55]] as const) {
        const end = Math.min(x, 1.35);
        coat(body, P.gunmetal).beam([x, 0.42, z], [x, 0.42, 0.62], 0.34, 12).beam([x, 0.42, 0.62], [end, 0.42, 0.95], 0.34, 12);
        for (const k of [0, 0.5]) coat(body, P.steel).beam([x, 0.42, z + k], [x, 0.42, z + k + 0.07], 0.42, 12);
    }
    // 升压站：两台变压器、瓷瓶和出线架。
    coat(body, P.concrete).slab(3.35, 0.1, 1.95, 2.5, 0.12, 4.6, 0.03);
    for (const z of [0.75, 2.75]) {
        coat(body, P.olive).slab(3.3, 0.2, z, 1.05, 0.86, 0.92, 0.06);
        for (let k = 0; k < 6; k++) for (const side of SIDES) coat(body, P.steel).block(2.92 + k * 0.15, 0.3, z + side * 0.54, 0.06, 0.66, 0.16);
        for (const x of [-0.3, 0, 0.3]) {
            for (let k = 0; k < 4; k++) coat(body, P.ceramic).prism(3.3 + x, 1.06 + k * 0.11, z, 0.085, 0.085, 0.055, 9, 0);
            coat(body, P.copper).prism(3.3 + x, 1.5, z, 0.03, 0.03, 0.09, 6, 0);
        }
        coat(body, P.hazard).block(3.3, 0.21, z + 0.72, 1.2, 0.02, 0.09);
    }
    body.at(3.5, 0.15, 4.05, 0);
    tower(coat(body, P.gunmetal), 0.36, 0.12, 0, 3.1, 0.085, [1, 2, 2.8]);
    coat(body, P.gunmetal).beam([-0.85, 2.75, 0], [0.85, 2.75, 0], 0.08, 4);
    for (const x of [-0.75, 0, 0.75]) {
        coat(body, P.ceramic).prism(x, 2.4, 0, 0.06, 0.06, 0.3, 8, 0);
        coat(body, P.dark).beam([x, 2.4, 0], [x * 0.4 - 0.2, 1.42, -1.3], 0.022, 4);
    }
    body.pop();
    glow.prism(3.5, 3.24, 4.05, 0.08, 0.03, 0.14, 6, 0);
    rail(body, -1.35, 2.13, 3.28, 5.8);
    for (const [x, z] of [[-4.45, 4.3], [4.5, -4.45], [-4.55, 0.4]] as const) {
        coat(body, P.steel).prism(x, 0.12, z, 0.06, 0.045, 1.5, 7, 0).slab(x, 1.58, z, 0.3, 0.09, 0.2, 0.02);
        glow.block(x, 1.565, z, 0.22, 0.02, 0.13);
    }
    mast(body, team, 1.95, 0.14, 4.3, 2.6);
    return m.done(4.7, 2.6);
}

export function radarStation(): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const dish = m.part("dish", "body", "spin");
    const feed = m.part("feed", "team", "spin");
    coat(body, P.slab).slab(0, -0.14, 0, 7.8, 0.28, 7.8, 0.12);
    coat(body, P.concrete).prism(0, 0.1, 0, 2.35, 2.2, 1.15, 8, Math.PI / 8);
    coat(body, P.gunmetal).prism(0, 1.24, 0, 2.32, 2.3, 0.13, 8, Math.PI / 8);
    team.prism(0, 1.36, 0, 1.98, 1.9, 0.13, 8, Math.PI / 8);
    windows(body, glow, 0, 0.62, 2.06, 1.3, 0.3, 5);
    each(8, (angle) => {
        body.at(0, 0, 0, angle);
        coat(body, P.dark).slab(2.12, 0.14, 0, 0.2, 0.32, 1.1, 0.03);
        body.pop();
    });
    coat(body, P.concrete).prism(0, 1.45, 0, 0.86, 0.66, 1.75, 16, 0);
    team.prism(0, 2.55, 0, 0.76, 0.735, 0.3, 16, 0);
    coat(body, P.gunmetal).prism(0, 3.18, 0, 0.84, 0.84, 0.16, 18, 0);
    each(10, (angle) => coat(body, P.steel).beam([0.8 * Math.cos(angle), 3.34, 0.8 * Math.sin(angle)], [0.8 * Math.cos(angle), 3.62, 0.8 * Math.sin(angle)], 0.03, 4));
    // 转台、支臂和抛物面天线；背面有桁架，看得出它在转。
    coat(dish, P.plate).prism(0, 3.34, 0, 0.6, 0.55, 0.26, 16, 0);
    coat(dish, P.plate).slab(-0.12, 3.56, 0, 0.62, 0.5, 0.74, 0.07);
    for (const side of SIDES) coat(dish, P.gunmetal).beam([-0.1, 3.9, side * 0.42], [0.14, 4.6, side * 0.42], 0.16, 6);
    dish.at(0.14, 4.6, 0, 0).tilt(-Math.PI / 2 + 0.28);
    feed.at(0.14, 4.6, 0, 0).tilt(-Math.PI / 2 + 0.28);
    const bowl = [[0, 0.18], [0.07, 0.72], [0.21, 1.18], [0.42, 1.6], [0.5, 1.72]] as const;
    coat(dish, P.pale).loft(0, 0, [...bowl.map(([y, r]) => [y, r, r, 0] as const), [0.52, 1.66, 1.66, 0] as const, [0.27, 1.1, 1.1, 0] as const, [0.13, 0.5, 0.5, 0] as const, [0.1, 0.05, 0.05, 0] as const], 28);
    each(10, (angle) => {
        for (let k = 1; k < bowl.length; k++) {
            const [ya, ra] = bowl[k - 1]!;
            const [yb, rb] = bowl[k]!;
            coat(dish, P.gunmetal).beam([ra * Math.cos(angle), ya - 0.04, ra * Math.sin(angle)], [rb * Math.cos(angle), yb - 0.04, rb * Math.sin(angle)], 0.055, 4);
        }
    });
    coat(dish, P.gunmetal).prism(0, -0.34, 0, 0.26, 0.4, 0.36, 12, 0).slab(0, -0.62, 0, 0.7, 0.3, 0.56, 0.05);
    each(3, (angle) => coat(dish, P.steel).beam([1.5 * Math.cos(angle), 0.4, 1.5 * Math.sin(angle)], [0.06 * Math.cos(angle), 1.32, 0.06 * Math.sin(angle)], 0.035, 4));
    feed.prism(0, 1.22, 0, 0.1, 0.17, 0.2, 10, 0);
    each(28, (angle) => {
        const next = angle + TURN / 28;
        feed.beam([1.7 * Math.cos(angle), 0.52, 1.7 * Math.sin(angle)], [1.7 * Math.cos(next), 0.52, 1.7 * Math.sin(next)], 0.13, 5);
    });
    dish.pop().pop();
    feed.pop().pop();
    // 角上的两个天线罩、方舱和油机。
    for (const [x, z, r] of [[-2.75, -2.7, 0.92], [2.85, 2.75, 0.68]] as const) {
        coat(body, P.concrete).prism(x, 0.1, z, r * 0.86, r * 0.8, 0.42, 14, 0);
        coat(body, P.ceramic).oval(x, 0.5 + r * 0.72, z, r, r * 0.94, r, 18);
        coat(body, P.gunmetal).prism(x, 0.48, z, r * 0.84, r * 0.86, 0.07, 18, 0);
    }
    coat(body, P.olive).slab(2.75, 0.14, -2.45, 1.5, 0.98, 1.15, 0.06);
    for (let k = -3; k <= 3; k++) coat(body, P.plate).block(2.75 + k * 0.2, 0.2, -1.865, 0.07, 0.86, 0.04);
    team.slab(2.75, 1.11, -2.45, 1.2, 0.05, 0.86, 0.02);
    coat(body, P.dark).beam([2.2, 1.1, -2.8], [2.2, 2.9, -2.8], 0.045, 5);
    for (const y of [1.9, 2.3, 2.65]) coat(body, P.dark).beam([1.9, y, -2.8], [2.5, y, -2.8], 0.028, 4);
    glow.prism(2.2, 2.9, -2.8, 0.07, 0.02, 0.12, 6, 0);
    coat(body, P.gunmetal).slab(-2.7, 0.14, 2.7, 1.35, 0.72, 0.86, 0.06).prism(-3.1, 0.86, 2.7, 0.09, 0.09, 0.36, 8, 0);
    for (let k = 0; k < 5; k++) coat(body, P.black).block(-2.95 + k * 0.17, 0.3, 3.14, 0.09, 0.42, 0.03);
    coat(body, P.rubber).beam([-2.0, 0.17, 2.5], [-0.9, 0.17, 1.9], 0.07, 5);
    mast(body, team, -1.55, 0.14, 3.35, 2.4);
    return m.done(5.6, 3.1);
}
