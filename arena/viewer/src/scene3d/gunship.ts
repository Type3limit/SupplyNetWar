import { hull } from "./armor.js";
import type { Builder } from "./kit.js";
import { Maker, P, armed, coat, type Model } from "./parts.js";

const SIDES = [-1, 1];
const BLADES = 4;

// speed 和 tail 是旋翼和尾桨每秒转的弧度。
export const ROTOR = { reach: 1.36, blades: BLADES, level: 1.33, speed: 34, tail: 61 } as const;
const TAIL = [-1.66, 1.16, 0.11] as const;
// 火箭巢离机身中线多远，左右轮流开火。
export const PODS = 0.52;

// Why: 机身、短舱这类沿车头方向放的流线体，按 x 处的半高、半宽和中心高度给出截面，横过来放样。
function body(builder: Builder, sections: readonly (readonly [number, number, number, number])[], z: number, sides: number): Builder {
    builder.tilt(-Math.PI / 2).loft(0, z, sections.map(([x, tall, wide, level]) => [x, tall, wide, -level] as const), sides);
    return builder.pop();
}

export function missileBody(rocket: Builder, stripe: Builder): void {
    coat(rocket, P.pale);
    body(rocket, [[0, 0.21, 0.21, 0], [0.06, 0.24, 0.24, 0], [1.5, 0.24, 0.24, 0], [1.74, 0.2, 0.2, 0], [1.98, 0.11, 0.11, 0], [2.12, 0.02, 0.02, 0]], 0, 16);
    coat(rocket, P.black);
    body(rocket, [[-0.17, 0.2, 0.2, 0], [0, 0.12, 0.12, 0]], 0, 14);
    coat(rocket, P.enamel);
    body(rocket, [[1.52, 0.244, 0.244, 0], [1.62, 0.232, 0.232, 0]], 0, 16);
    stripe.beam([0.52, 0, 0], [0.86, 0, 0], 0.5, 16);
    for (let k = 0; k < 4; k++) {
        const c = Math.cos((k * Math.PI) / 2 + Math.PI / 4);
        const s = Math.sin((k * Math.PI) / 2 + Math.PI / 4);
        const fin = (x: number, r: number, t: number): number[] => [x, r * c - t * s, r * s + t * c];
        for (const [a, b, h] of [[0, 0.5, 0.27], [1.18, 1.36, 0.13]] as const) {
            const root = 0.22;
            const tip = root + h;
            coat(rocket, P.gunmetal);
            for (const side of SIDES) {
                const t = side * 0.018;
                const face = [fin(a - 0.04, root, t), fin(a - 0.06, tip, t), fin(a + (b - a) * 0.45, tip, t), fin(b, root, t)] as const;
                if (side > 0) rocket.quad(face[0], face[1], face[2], face[3]);
                else rocket.quad(face[3], face[2], face[1], face[0]);
            }
        }
    }
}

export function missile(): Model {
    const m = new Maker();
    missileBody(m.part("body", "body", "fixed"), m.part("team", "team", "fixed"));
    return m.done(0.6, 0);
}

function pod(armor: Builder, team: Builder, side: number, detail: boolean): void {
    const z = side * PODS;
    const y = 0.5;
    coat(armor, P.olive);
    body(armor, [[-0.26, 0.05, 0.05, y], [-0.18, 0.092, 0.092, y], [0.26, 0.092, 0.092, y], [0.29, 0.082, 0.082, y]], z, 12);
    coat(armor, P.black).beam([0.285, y, z], [0.297, y, z], 0.15, 12);
    if (detail) {
        for (let k = 0; k < 7; k++) {
            const r = k === 0 ? 0 : 0.047;
            const a = (k * Math.PI) / 3;
            coat(armor, P.steel).beam([0.28, y + r * Math.sin(a), z + r * Math.cos(a)], [0.306, y + r * Math.sin(a), z + r * Math.cos(a)], 0.034, 7);
        }
    }
    team.beam([-0.02, y, z], [0.07, y, z], 0.192, 12);
    // 翼尖的导弹。
    const tip = side * 0.76;
    coat(armor, P.pale).beam([-0.24, 0.63, tip], [0.2, 0.63, tip], 0.07, 8);
    coat(armor, P.enamel).beam([0.2, 0.63, tip], [0.26, 0.63, tip], 0.05, 8);
    coat(armor, P.dark).block(-0.2, 0.62, tip, 0.09, 0.015, 0.18).block(-0.2, 0.545, tip, 0.09, 0.17, 0.014);
}

export function gunship(detail: boolean): Model {
    const m = new Maker();
    const armor = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const sides = detail ? 18 : 12;
    // 机身：短粗的座舱段往后收成细长的尾梁。
    coat(armor, P.armor);
    body(armor, [[-1.7, 0.05, 0.035, 1.0], [-1.25, 0.07, 0.05, 0.95], [-0.72, 0.115, 0.085, 0.88], [-0.5, 0.2, 0.17, 0.8], [-0.24, 0.28, 0.235, 0.735], [0.22, 0.29, 0.245, 0.7], [0.55, 0.235, 0.21, 0.65], [0.84, 0.16, 0.15, 0.6], [1.0, 0.085, 0.09, 0.57], [1.06, 0.02, 0.02, 0.56]], 0, sides);
    // 前后错层的两个座舱盖。
    coat(armor, P.glass).oval(0.63, 0.77, 0, 0.23, 0.15, 0.135, detail ? 14 : 10).oval(0.3, 0.93, 0, 0.25, 0.165, 0.15, detail ? 14 : 10);
    coat(armor, P.plate);
    for (const [x, y, w] of [[0.46, 0.84, 0.15], [0.09, 0.98, 0.155]] as const) armor.beam([x, y - 0.13, -w], [x + 0.02, y + 0.1, 0], 0.035, 5).beam([x, y - 0.13, w], [x + 0.02, y + 0.1, 0], 0.035, 5);
    // 两侧的发动机短舱、进气口和朝外的排气管。
    for (const side of SIDES) {
        coat(armor, P.plate);
        body(armor, [[-0.52, 0.07, 0.065, 1.03], [-0.38, 0.115, 0.1, 1.04], [0.12, 0.12, 0.105, 1.03], [0.22, 0.09, 0.08, 1.02]], side * 0.22, detail ? 14 : 10);
        coat(armor, P.black).beam([0.215, 1.02, side * 0.22], [0.232, 1.02, side * 0.22], 0.13, 10);
        coat(armor, P.dark).beam([-0.44, 1.05, side * 0.24], [-0.62, 1.09, side * 0.35], 0.13, 9);
        coat(armor, P.black).beam([-0.62, 1.09, side * 0.35], [-0.63, 1.092, side * 0.357], 0.1, 9);
        // 短翼。
        coat(armor, P.armor).taper([[-0.2, side * 0.18], [0.16, side * 0.18], [0.08, side * 0.78], [-0.18, side * 0.78]], 0.63, [[-0.2, side * 0.18], [0.16, side * 0.18], [0.08, side * 0.78], [-0.18, side * 0.78]], 0.67);
        team.slab(-0.05, 0.672, side * 0.6, 0.2, 0.014, 0.22, 0.004);
        pod(armor, team, side, detail);
        // 前轮和起落架。
        coat(armor, P.gunmetal).beam([0.36, 0.5, side * 0.17], [0.42, 0.13, side * 0.33], 0.055, 6);
        coat(armor, P.rubber).beam([0.43, 0.105, side * 0.3], [0.43, 0.105, side * 0.37], 0.21, 12);
        coat(armor, P.rim).beam([0.43, 0.105, side * 0.37], [0.43, 0.105, side * 0.376], 0.1, 8);
        team.block(-0.98, 0.875, side * 0.074, 0.3, 0.075, 0.012);
    }
    coat(armor, P.gunmetal).beam([-1.34, 0.9, 0], [-1.45, 0.62, 0], 0.035, 5);
    coat(armor, P.rubber).beam([-1.46, 0.6, -0.02], [-1.46, 0.6, 0.02], 0.13, 10);
    // 机背：俯视时靠这条队伍色认人。
    team.slab(-0.12, 1.06, 0, 0.56, 0.075, 0.24, 0.03);
    // 垂尾、平尾。
    hull(coat(armor, P.armor), [[-1.8, 1.34], [-1.62, 1.34], [-1.3, 0.98], [-1.72, 0.98]], -0.028, 0.028);
    hull(team, [[-1.79, 1.32], [-1.64, 1.32], [-1.52, 1.18], [-1.76, 1.18]], -0.034, 0.034);
    coat(armor, P.armor).slab(-1.2, 0.95, 0, 0.2, 0.024, 0.78, 0.008);
    // 机头的观瞄球和探管。
    coat(armor, P.dark).oval(0.98, 0.5, 0, 0.1, 0.095, 0.1, 10);
    coat(armor, P.glass).beam([1.06, 0.5, 0.03], [1.085, 0.5, 0.03], 0.06, 8);
    coat(armor, P.gunmetal).beam([0.98, 0.62, 0], [1.24, 0.62, 0], 0.02, 5);
    // 下颌的机炮。
    const turret = m.joint("turret", "body", "aim", [0.68, 0, 0], 0);
    const barrel = m.joint("barrel", "body", "recoil", [0.68, 0.4, 0], 0);
    coat(turret, P.dark).prism(0.68, 0.37, 0, 0.075, 0.1, 0.09, 10, 0);
    coat(barrel, P.gunmetal).beam([0.7, 0.385, 0], [1.05, 0.355, 0], 0.036, 7).beam([0.62, 0.392, 0], [0.76, 0.38, 0], 0.075, 7);
    // 旋翼：桨毂和四片桨叶，桨尖涂黄。
    coat(armor, P.gunmetal).prism(-0.02, 1.1, 0, 0.12, 0.055, 0.2, 10, 0);
    const rotor = m.part("rotor", "body", "spin");
    coat(rotor, P.steel).prism(0, 1.27, 0, 0.095, 0.075, 0.1, 10, 0);
    for (let k = 0; k < BLADES; k++) {
        rotor.at(0, ROTOR.level, 0, (k * Math.PI * 2) / BLADES);
        coat(rotor, P.steel).beam([0.05, 0, 0], [0.24, 0.004, 0], 0.045, 5);
        coat(rotor, P.dark).taper([[0.2, -0.045], [1.24, -0.05], [1.24, 0.05], [0.2, 0.05]], 0.0, [[0.2, -0.04], [1.24, -0.045], [1.24, 0.045], [0.2, 0.045]], 0.016);
        coat(rotor, P.hazard).block(1.3, 0.001, 0, 0.12, 0.015, 0.095);
        rotor.pop();
    }
    // 尾桨绕横轴转，和车轮用同一种关节。
    const tail = m.joint("tail", "body", "roll", TAIL, 1);
    tail.at(TAIL[0], TAIL[1], TAIL[2], 0);
    coat(tail, P.steel).beam([0, 0, -0.07], [0, 0, 0.03], 0.06, 7);
    for (let k = 0; k < 3; k++) {
        tail.tilt((k * Math.PI * 2) / 3);
        coat(tail, P.dark).block(0.15, -0.018, 0, 0.26, 0.036, 0.012);
        coat(tail, P.hazard).block(0.3, -0.018, 0, 0.04, 0.036, 0.013);
        tail.pop();
    }
    tail.pop();
    glow.oval(-1.81, 1.31, 0, 0.026, 0.026, 0.026, 6);
    for (const side of SIDES) glow.oval(0.06, 0.65, side * 0.8, 0.028, 0.024, 0.024, 6);
    if (detail) {
        coat(armor, P.black);
        for (const side of SIDES) {
            for (let k = 0; k < 6; k++) armor.block(-0.27 + k * 0.055, 1.146, side * 0.22, 0.026, 0.012, 0.11);
            for (const [x, y, z] of [[-0.05, 0.74, 0.248], [-0.33, 0.8, 0.222]] as const) armor.block(x, y - 0.11, side * z, 0.012, 0.22, 0.01);
            coat(armor, P.steel).beam([0.2, 0.44, side * 0.2], [-0.1, 0.44, side * 0.22], 0.022, 5);
            coat(armor, P.amber).block(0.62, 0.5, side * 0.198, 0.05, 0.024, 0.012);
            coat(armor, P.dark).beam([-0.66, 0.84, side * 0.1], [-0.66, 0.96, side * 0.14], 0.05, 6);
            coat(armor, P.black);
        }
        coat(armor, P.dark).beam([-0.62, 0.98, 0], [-0.7, 1.24, 0], 0.014, 4).beam([-1.05, 1.02, 0], [-1.12, 1.17, 0], 0.012, 4);
        coat(armor, P.steel).slab(0.3, 1.085, 0, 0.1, 0.03, 0.1, 0.01);
        coat(armor, P.webbing).slab(0.12, 0.985, 0, 0.13, 0.07, 0.18, 0.02);
    }
    return armed(m.done(1.38, 0.7), 0.32, 0.5);
}
