import { Vector3 } from "three";
import { grating, hatch, hull, mirrored } from "./armor.js";
import type { Builder } from "./kit.js";
import { Maker, P, armed, coat, type Model } from "./parts.js";
import { aerial, axle, bundle, TIRE } from "./vehicles.js";

type Spot = readonly [number, number];
type Corner = readonly [number, number, number];
type Face = readonly [Corner, Corner, Corner, Corner];

const SIDES = [-1, 1];

// 贴在斜面上的一块板：四角按底边方向 u 和向上方向 v 取，向外抬起 lift；斜面的四角从外面看是逆时针，side 为 −1 时画到车身另一侧。
function panel(builder: Builder, [a, b, c, d]: Face, side: number, u0: number, u1: number, v0: number, v1: number, lift: number): void {
    const at = (u: number, v: number): Vector3 => new Vector3(...a).lerp(new Vector3(...b), u).lerp(new Vector3(...d).lerp(new Vector3(...c), u), v);
    const low = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
    const out = new Vector3().subVectors(low[1]!, low[0]!).cross(new Vector3().subVectors(low[3]!, low[0]!)).setLength(lift);
    const base = low.map((p) => [p.x, p.y, p.z * side]);
    const top = low.map((p) => [p.x + out.x, p.y + out.y, (p.z + out.z) * side]);
    if (side < 0) {
        base.reverse();
        top.reverse();
    }
    builder.quad(top[0]!, top[1]!, top[2]!, top[3]!);
    for (let k = 0; k < 4; k += 1) builder.quad(base[k]!, base[(k + 1) % 4]!, top[(k + 1) % 4]!, top[k]!);
}

// 沿侧视折线 (x, y) 弯出来的钢板，折线从车尾往车头写，厚度朝上。
function bent(builder: Builder, path: readonly Spot[], thick: number, z0: number, z1: number): void {
    for (let k = 1; k < path.length; k += 1) {
        const [xa, ya] = path[k - 1]!;
        const [xb, yb] = path[k]!;
        const length = Math.hypot(xb - xa, yb - ya);
        const nx = (-(yb - ya) / length) * thick;
        const ny = ((xb - xa) / length) * thick;
        hull(builder, [[xa, ya], [xb, yb], [xb + nx, yb + ny], [xa + nx, ya + ny]], z0, z1);
    }
}

// 轮拱绕着轮心 (x, r) 折成五段，out 是离轮心的距离。
function arch(builder: Builder, x: number, r: number, out: number, z0: number, z1: number): void {
    const path = [0.88, 0.71, 0.58, 0.42, 0.29, 0.12].map((k) => [x + out * Math.cos(k * Math.PI), r + out * Math.sin(k * Math.PI)] as const);
    for (const side of SIDES) bent(builder, path, 0.03, Math.min(side * z0, side * z1), Math.max(side * z0, side * z1));
}

export function raider(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    const wheel = TIRE.raider;
    axle(m, "front", 0.5, 0.4, wheel, 0.165, detail);
    axle(m, "rear", -0.5, 0.4, wheel, 0.165, detail);
    hull(coat(body, P.dark), [[-0.86, 0.22], [0.76, 0.22], [0.88, 0.31], [0.88, 0.37], [-0.9, 0.37], [-0.9, 0.3]], -0.27, 0.27);
    // 车身中段是两侧内收的防雷船底，前后是机器盖和货斗。
    coat(body, P.armor).extrude([[-0.31, 0.23], [0.31, 0.23], [0.43, 0.36], [0.41, 0.6], [-0.41, 0.6], [-0.43, 0.36]], -0.25, 0.24);
    hull(body, [[0.22, 0.34], [0.84, 0.34], [0.9, 0.41], [0.885, 0.49], [0.82, 0.545], [0.22, 0.615]], -0.25, 0.25);
    hull(body, [[0.22, 0.34], [0.83, 0.34], [0.87, 0.41], [0.85, 0.47], [0.79, 0.51], [0.22, 0.575]], -0.3, 0.3);
    arch(body, 0.5, wheel, 0.305, 0.27, 0.49);
    arch(body, -0.5, wheel, 0.305, 0.27, 0.49);
    coat(body, P.dark).block(-0.58, 0.355, 0, 0.66, 0.035, 0.6);
    for (const side of SIDES) hull(coat(body, P.armor), [[-0.9, 0.36], [-0.27, 0.36], [-0.27, 0.61], [-0.9, 0.55]], side * 0.3 - 0.016, side * 0.3 + 0.016);
    coat(body, P.armor).slab(-0.9, 0.35, 0, 0.034, 0.2, 0.61, 0.01);
    // 座舱。
    const skirt: readonly Spot[] = [[0.3, 0.25], [0.21, 0.405], [-0.3, 0.405]];
    const eaves: readonly Spot[] = [[0.13, 0.19], [0.065, 0.3], [-0.25, 0.3]];
    coat(body, P.armor).taper(mirrored(skirt), 0.6, mirrored(eaves), 0.885);
    const screen: Face = [[0.3, 0.6, 0.25], [0.3, 0.6, -0.25], [0.13, 0.885, -0.19], [0.13, 0.885, 0.19]];
    const corner: Face = [[0.21, 0.6, 0.405], [0.3, 0.6, 0.25], [0.13, 0.885, 0.19], [0.065, 0.885, 0.3]];
    const flank: Face = [[-0.3, 0.6, 0.405], [0.21, 0.6, 0.405], [0.065, 0.885, 0.3], [-0.25, 0.885, 0.3]];
    const door: Face = [[-0.25, 0.36, 0.43], [0.24, 0.36, 0.43], [0.24, 0.6, 0.41], [-0.25, 0.6, 0.41]];
    const bonnet: Face = [[0.22, 0.615, 0.25], [0.82, 0.545, 0.25], [0.82, 0.545, -0.25], [0.22, 0.615, -0.25]];
    for (const [u0, u1] of [[0.05, 0.48], [0.52, 0.95]] as const) panel(coat(body, P.glass), screen, 1, u0, u1, 0.13, 0.86, 0.012);
    for (const side of SIDES) {
        panel(coat(body, P.glass), corner, side, 0.13, 0.87, 0.16, 0.85, 0.012);
        for (const [u0, u1] of [[0.1, 0.46], [0.55, 0.92]] as const) panel(coat(body, P.glass), flank, side, u0, u1, 0.17, 0.84, 0.012);
        panel(coat(body, P.armor), door, side, 0.1, 0.92, 0.05, 0.96, 0.014);
        panel(coat(team, P.team), door, side, 0.16, 0.86, 0.13, 0.52, 0.021);
    }
    panel(coat(team, P.team), bonnet, 1, 0.12, 0.9, 0.12, 0.88, 0.01);
    coat(team, P.team).taper(mirrored(eaves.map(([x, z]) => [x * 0.95 - 0.004, z * 0.95] as const)), 0.88, mirrored(eaves.map(([x, z]) => [x * 0.9 - 0.008, z * 0.9] as const)), 0.898);
    // 保险杠、散热格栅和车灯。
    coat(body, P.plate).slab(0.88, 0.25, 0, 0.07, 0.13, 0.76, 0.024);
    coat(body, P.black).block(0.893, 0.4, 0, 0.02, 0.105, 0.3);
    for (const side of SIDES) {
        coat(body, P.black).slab(0.875, 0.405, side * 0.225, 0.055, 0.095, 0.11, 0.014);
        glow.beam([0.899, 0.452, side * 0.225], [0.909, 0.452, side * 0.225], 0.062, 10);
        coat(body, P.enamel).block(-0.922, 0.43, side * 0.245, 0.016, 0.05, 0.075);
    }
    // 货斗里的备胎、弹药箱和伪装网。
    coat(body, P.rubber).beam([-0.375, 0.61, -0.05], [-0.295, 0.61, -0.05], 0.38, 14);
    coat(body, P.steel).beam([-0.385, 0.61, -0.05], [-0.37, 0.61, -0.05], 0.2, 10);
    coat(body, P.crate).slab(-0.7, 0.39, -0.12, 0.3, 0.17, 0.28, 0.014);
    // 车顶遥控机炮。
    const turret = m.part("turret", "body", "aim");
    const marks = m.part("turretTeam", "team", "aim");
    const barrel = m.joint("barrel", "body", "recoil", [0, 1.03, 0], 0);
    coat(turret, P.dark).prism(0, 0.893, 0, 0.15, 0.145, 0.036, 14, 0);
    coat(turret, P.plate).taper(mirrored([[0.11, 0.1], [-0.12, 0.12]]), 0.929, mirrored([[0.08, 0.075], [-0.1, 0.09]]), 0.985);
    for (const side of SIDES) coat(turret, P.plate).slab(-0.01, 0.96, side * 0.062, 0.18, 0.13, 0.024, 0.01);
    coat(turret, P.plate).slab(0.01, 0.985, -0.145, 0.15, 0.125, 0.1, 0.02);
    coat(turret, P.olive).slab(-0.04, 0.975, 0.145, 0.22, 0.125, 0.1, 0.016);
    coat(marks, P.team).slab(0, 1.107, -0.145, 0.11, 0.012, 0.075, 0.004).slab(-0.04, 1.097, 0.145, 0.18, 0.012, 0.08, 0.004);
    coat(barrel, P.gunmetal).slab(-0.05, 0.987, 0, 0.38, 0.085, 0.078, 0.014);
    coat(barrel, P.dark).beam([0.13, 1.03, 0], [0.4, 1.03, 0], 0.056, 8);
    coat(barrel, P.gunmetal).beam([0.38, 1.03, 0], [0.74, 1.03, 0], 0.036, 8).beam([0.69, 1.03, 0], [0.78, 1.03, 0], 0.062, 8);
    if (!detail) return armed(m.done(1.15, 0.5), 0.78, 1.03);
    for (const side of SIDES) {
        const z = side * 0.4;
        // 独立悬挂：摇臂和减振簧。
        for (const x of [-0.5, 0.5]) {
            coat(body, P.gunmetal).beam([x - 0.09, 0.25, side * 0.2], [x, wheel, side * 0.33], 0.035, 5).beam([x + 0.09, 0.25, side * 0.2], [x, wheel, side * 0.33], 0.035, 5);
            coat(body, P.hazard).beam([x + 0.03, 0.24, side * 0.29], [x + 0.05, 0.44, side * 0.255], 0.046, 8);
            coat(body, P.rubber).block(x - 0.3, 0.17, z, 0.014, 0.17, 0.17);
        }
        // 车门缝、铰链、把手和踏脚管。
        panel(coat(body, P.black), door, side, 0.505, 0.52, 0.08, 0.94, 0.0145);
        for (const v of [0.2, 0.76]) panel(coat(body, P.dark), door, side, 0.87, 0.97, v, v + 0.1, 0.026);
        panel(coat(body, P.dark), door, side, 0.56, 0.7, 0.72, 0.8, 0.026);
        coat(body, P.steel).beam([0.22, 0.245, side * 0.43], [-0.22, 0.245, side * 0.43], 0.036, 7);
        for (const x of [-0.16, 0.16]) body.beam([x, 0.245, side * 0.43], [x, 0.3, side * 0.32], 0.024, 5);
        // 窗框和后视镜。
        panel(coat(body, P.plate), flank, side, 0.07, 0.95, 0.05, 0.12, 0.017);
        panel(coat(body, P.plate), flank, side, 0.47, 0.54, 0.12, 0.9, 0.017);
        coat(body, P.dark).beam([0.2, 0.68, side * 0.375], [0.24, 0.7, side * 0.47], 0.016, 4).slab(0.24, 0.65, side * 0.485, 0.03, 0.1, 0.055, 0.008);
        // 轮拱上的防滑片、示廓灯和车顶灯。
        coat(body, P.black).block(0.5, 0.55, side * 0.38, 0.13, 0.006, 0.15).block(-0.5, 0.55, side * 0.38, 0.13, 0.006, 0.15);
        coat(body, P.amber).block(0.76, 0.44, side * 0.44, 0.03, 0.022, 0.05);
        coat(body, P.black).slab(0.105, 0.885, side * 0.15, 0.05, 0.05, 0.085, 0.01);
        glow.block(0.133, 0.897, side * 0.15, 0.008, 0.026, 0.06);
        // 烟幕弹发射器。
        for (let k = 0; k < 3; k += 1) coat(body, P.dark).beam([0.02 - k * 0.06, 0.86, side * 0.29], [0.05 - k * 0.06, 0.94, side * 0.36], 0.042, 8);
        coat(body, P.enamel).block(0.913, 0.27, side * 0.27, 0.03, 0.05, 0.028);
        coat(body, P.gunmetal).beam([0.916, 0.36, side * 0.13], [0.916, 0.54, side * 0.13], 0.024, 6).beam([0.916, 0.54, side * 0.13], [0.84, 0.54, side * 0.13], 0.02, 5);
    }
    panel(coat(body, P.plate), screen, 1, 0.48, 0.52, 0.06, 0.92, 0.018);
    panel(coat(body, P.plate), screen, 1, 0.02, 0.98, 0.04, 0.1, 0.018);
    coat(body, P.black).beam([0.317, 0.625, -0.13], [0.262, 0.732, -0.03], 0.012, 4).beam([0.317, 0.625, 0.1], [0.262, 0.732, 0.19], 0.012, 4);
    coat(body, P.gunmetal).beam([0.916, 0.54, -0.2], [0.916, 0.54, 0.2], 0.024, 6);
    coat(body, P.black).block(0.917, 0.29, 0, 0.012, 0.045, 0.17);
    for (let k = 0; k < 7; k += 1) coat(body, P.gunmetal).block(0.906, 0.406, -0.126 + k * 0.042, 0.014, 0.092, 0.014);
    // 机器盖散热窗和锁扣。
    panel(coat(body, P.black), bonnet, 1, 0.36, 0.72, 0.3, 0.7, 0.014);
    for (let k = 0; k < 6; k += 1) panel(coat(body, P.gunmetal), bonnet, 1, 0.375 + k * 0.058, 0.4 + k * 0.058, 0.31, 0.69, 0.024);
    for (const v of [0.05, 0.92]) panel(coat(body, P.steel), bonnet, 1, 0.78, 0.86, v, v + 0.03, 0.016);
    // 涉水进气管和排气管。
    coat(body, P.dark).beam([0.32, 0.57, 0.28], [0.27, 0.64, 0.415], 0.05, 8).beam([0.27, 0.62, 0.412], [0.115, 0.92, 0.325], 0.042, 8).slab(0.115, 0.915, 0.325, 0.075, 0.055, 0.06, 0.012);
    coat(body, P.steel).beam([-0.8, 0.26, 0.2], [-0.924, 0.25, 0.2], 0.05, 9);
    coat(body, P.black).beam([-0.922, 0.25, 0.2], [-0.927, 0.25, 0.2], 0.034, 8);
    // 随车物资。
    for (const [x, z] of [[-0.8, 0.13], [-0.8, 0.215]] as const) {
        coat(body, P.olive).slab(x, 0.39, z, 0.17, 0.24, 0.07, 0.014);
        coat(body, P.dark).block(x, 0.628, z, 0.09, 0.022, 0.022);
    }
    coat(body, P.steel).block(-0.7, 0.47, -0.262, 0.06, 0.05, 0.008);
    bundle(body, -0.58, 0.63, 0.1, 0.3);
    for (const side of SIDES) coat(body, P.steel).beam([-0.88, 0.6, side * 0.3], [-0.42, 0.64, side * 0.3], 0.018, 5).beam([-0.88, 0.54, side * 0.3], [-0.88, 0.6, side * 0.3], 0.018, 5);
    // 炮上的瞄准镜、供弹槽和护圈。
    coat(turret, P.glass).beam([0.086, 1.062, -0.165], [0.092, 1.062, -0.165], 0.052, 12).beam([0.086, 1.04, -0.118], [0.092, 1.04, -0.118], 0.03, 10);
    coat(turret, P.black).block(0.075, 1.09, -0.145, 0.06, 0.012, 0.09);
    coat(turret, P.gunmetal).beam([-0.02, 1.085, 0.13], [0, 1.075, 0.03], 0.05, 5);
    for (const side of SIDES) coat(turret, P.steel).beam([-0.01, 1.03, side * 0.07], [-0.01, 1.03, side * 0.092], 0.07, 10);
    for (let k = 0; k < 4; k += 1) coat(barrel, P.black).beam([0.17 + k * 0.055, 1.03, 0], [0.185 + k * 0.055, 1.03, 0], 0.062, 8);
    coat(barrel, P.black).block(0.735, 1.018, 0, 0.026, 0.024, 0.066).beam([0.778, 1.03, 0], [0.783, 1.03, 0], 0.032, 8);
    hatch(body, -0.18, 0.892, 0.14, 0.07);
    aerial(m, -0.27, 0.86, 0.27);
    aerial(m, -0.27, 0.86, -0.27);
    return armed(m.done(1.15, 0.5), 0.78, 1.03);
}

export function recon(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const wheel = TIRE.scout;
    axle(m, "front", 0.36, 0.32, wheel, 0.12, detail);
    axle(m, "back", -0.36, 0.32, wheel, 0.12, detail);
    hull(coat(body, P.dark), [[-0.5, 0.15], [0.46, 0.15], [0.56, 0.22], [0.56, 0.28], [-0.55, 0.28], [-0.55, 0.2]], -0.235, 0.235);
    coat(body, P.armor).taper(mirrored([[0.59, 0.14], [0.5, 0.25], [-0.5, 0.25], [-0.56, 0.2]]), 0.27, mirrored([[0.35, 0.13], [0.29, 0.21], [-0.46, 0.21], [-0.51, 0.16]]), 0.43);
    for (const side of SIDES) coat(body, P.armor).extrude([[side * 0.2, 0.2], [side * 0.31, 0.21], [side * 0.36, 0.28], [side * 0.3, 0.41], [side * 0.2, 0.41]], -0.175, 0.175);
    arch(body, 0.36, wheel, 0.225, 0.22, 0.385);
    arch(body, -0.36, wheel, 0.225, 0.22, 0.385);
    const skirt: readonly Spot[] = [[0.31, 0.13], [0.22, 0.2], [-0.15, 0.2]];
    const eaves: readonly Spot[] = [[0.16, 0.1], [0.09, 0.155], [-0.12, 0.155]];
    coat(body, P.armor).taper(mirrored(skirt), 0.425, mirrored(eaves), 0.61);
    const screen: Face = [[0.31, 0.425, 0.13], [0.31, 0.425, -0.13], [0.16, 0.61, -0.1], [0.16, 0.61, 0.1]];
    const corner: Face = [[0.22, 0.425, 0.2], [0.31, 0.425, 0.13], [0.16, 0.61, 0.1], [0.09, 0.61, 0.155]];
    const flank: Face = [[-0.15, 0.425, 0.2], [0.22, 0.425, 0.2], [0.09, 0.61, 0.155], [-0.12, 0.61, 0.155]];
    const pod: Face = [[-0.175, 0.28, 0.36], [0.175, 0.28, 0.36], [0.175, 0.41, 0.3], [-0.175, 0.41, 0.3]];
    const nose: Face = [[0.59, 0.27, 0.14], [0.59, 0.27, -0.14], [0.35, 0.43, -0.13], [0.35, 0.43, 0.13]];
    panel(coat(body, P.glass), screen, 1, 0.06, 0.94, 0.15, 0.86, 0.01);
    for (const side of SIDES) {
        panel(coat(body, P.glass), corner, side, 0.12, 0.88, 0.18, 0.84, 0.01);
        panel(coat(body, P.glass), flank, side, 0.12, 0.9, 0.2, 0.82, 0.01);
        panel(coat(team, P.team), pod, side, 0.08, 0.92, 0.16, 0.7, 0.01);
    }
    panel(coat(team, P.team), nose, 1, 0.06, 0.94, 0.36, 0.94, 0.008);
    coat(team, P.team).taper(mirrored(eaves), 0.605, mirrored(eaves.map(([x, z]) => [x * 0.93 - 0.002, z * 0.92] as const)), 0.624);
    // 伸缩桅杆：下面是光电球，上面是一直在转的雷达。
    coat(body, P.plate).slab(-0.32, 0.425, 0, 0.19, 0.08, 0.24, 0.02);
    coat(body, P.gunmetal).beam([-0.32, 0.5, 0], [-0.32, 0.72, 0], 0.075, 10);
    coat(body, P.steel).beam([-0.32, 0.72, 0], [-0.32, 0.96, 0], 0.046, 10);
    coat(body, P.dark).beam([-0.32, 0.7, 0], [-0.32, 0.735, 0], 0.1, 10);
    coat(body, P.plate).slab(-0.27, 0.77, 0, 0.1, 0.11, 0.13, 0.025);
    const array = m.joint("array", "body", "spin", [-0.32, 0, 0], 0);
    coat(array, P.plate).slab(-0.32, 0.95, 0, 0.1, 0.05, 0.13, 0.014).slab(-0.29, 0.985, 0, 0.04, 0.18, 0.44, 0.016);
    coat(array, P.ceramic).slab(-0.264, 0.998, 0, 0.018, 0.154, 0.405, 0.006);
    if (!detail) return m.done(1.17, 0.49);
    const glow = m.part("glow", "light", "fixed");
    for (const side of SIDES) {
        coat(body, P.black).slab(0.545, 0.285, side * 0.175, 0.06, 0.06, 0.07, 0.012);
        glow.beam([0.573, 0.316, side * 0.175], [0.581, 0.316, side * 0.175], 0.038, 9);
        coat(body, P.enamel).block(-0.558, 0.3, side * 0.17, 0.014, 0.034, 0.055);
        for (const x of [-0.36, 0.36]) {
            coat(body, P.gunmetal).beam([x, 0.18, side * 0.18], [x, wheel, side * 0.27], 0.03, 5);
            coat(body, P.rubber).block(x - 0.225, 0.12, side * 0.32, 0.011, 0.12, 0.12);
        }
        panel(coat(body, P.black), pod, side, 0.49, 0.51, 0.04, 0.96, 0.012);
        panel(coat(body, P.dark), pod, side, 0.56, 0.72, 0.78, 0.86, 0.018);
        panel(coat(body, P.plate), flank, side, 0.47, 0.54, 0.1, 0.92, 0.014);
        coat(body, P.steel).beam([0.15, 0.17, side * 0.33], [-0.15, 0.17, side * 0.33], 0.024, 6);
        coat(body, P.dark).beam([0.2, 0.47, side * 0.19], [0.22, 0.485, side * 0.26], 0.012, 4).slab(0.22, 0.45, side * 0.27, 0.02, 0.07, 0.04, 0.006);
        // 雷达背面的加强筋。
        coat(array, P.gunmetal).block(-0.315, 0.99, side * 0.13, 0.03, 0.17, 0.02);
    }
    panel(coat(body, P.plate), screen, 1, 0.48, 0.52, 0.05, 0.93, 0.014);
    coat(body, P.plate).slab(0.555, 0.17, 0, 0.05, 0.08, 0.5, 0.015);
    coat(body, P.black).block(0.575, 0.262, 0, 0.012, 0.045, 0.2);
    coat(body, P.glass).beam([-0.218, 0.825, 0.025], [-0.212, 0.825, 0.025], 0.055, 12).beam([-0.218, 0.825, -0.035], [-0.212, 0.825, -0.035], 0.034, 10);
    coat(body, P.black).beam([-0.29, 0.5, 0.06], [-0.3, 0.75, 0.045], 0.014, 5);
    for (const y of [1.02, 1.07, 1.12]) coat(array, P.trim).block(-0.254, y, 0, 0.004, 0.006, 0.38);
    hatch(body, -0.02, 0.62, 0.06, 0.06);
    grating(body, -0.47, 0.43, 0, 0.06, 0.24, 4);
    coat(body, P.rubber).beam([-0.59, 0.33, 0], [-0.54, 0.33, 0], 0.26, 12);
    coat(body, P.steel).beam([-0.597, 0.33, 0], [-0.588, 0.33, 0], 0.13, 10);
    for (const side of SIDES) coat(body, P.olive).slab(-0.36, 0.42, side * 0.19, 0.18, 0.09, 0.06, 0.012);
    coat(body, P.canvas).beam([-0.14, 0.655, -0.08], [0.08, 0.655, -0.08], 0.075, 9);
    aerial(m, -0.2, 0.47, 0.2);
    return m.done(1.17, 0.49);
}
