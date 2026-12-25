import { Matrix4, Vector3 } from "three";
import { STRAIGHT, type Builder } from "./kit.js";
import { Maker, P, armed, coat, type Model } from "./parts.js";
import { aerial, bundle, stepLength } from "./vehicles.js";

type Spot = readonly [number, number];

const SIDES = [-1, 1];
const ROAD_STEPS = 8;
const END_STEPS = 7;
const TURN = Math.PI * 2;

// Why: 车体按侧视的轮廓 (x, y) 沿 z 方向拉伸，斜的首上装甲直接写在轮廓里。
export function hull(builder: Builder, points: readonly Spot[], z0: number, z1: number): Builder {
    builder.at(0, 0, 0, -Math.PI / 2).extrude(points.map(([x, y]) => [-x, y] as const), z0, z1);
    return builder.pop();
}

export function mirrored(points: readonly Spot[]): Spot[] {
    return [...points, ...points.map(([x, z]) => [x, -z] as const).reverse()];
}

interface Wheel {
    x: number;
    y: number;
    r: number;
}

// 履带上的一段：直线段有起点和方向；绕轮子的弧段另有圆心和半径，方向顺时针转。
interface Run {
    x: number;
    y: number;
    angle: number;
    length: number;
    wheel: Wheel | null;
}

// Why: 履带绕着四个轮子拉紧，轮子按履带前进时经过的顺序给出：贴地从前往后，绕过主动轮再从上方回到前面。
function loop(wheels: readonly Wheel[]): Run[] {
    const normals = wheels.map((a, k) => {
        const b = wheels[(k + 1) % wheels.length]!;
        const distance = Math.hypot(b.x - a.x, b.y - a.y);
        return Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2 - Math.asin((a.r - b.r) / distance);
    });
    return wheels.flatMap((a, k) => {
        const b = wheels[(k + 1) % wheels.length]!;
        const normal = normals[k]!;
        const before = normals[(k + wheels.length - 1) % wheels.length]!;
        const turn = (((before - normal) % TURN) + TURN) % TURN;
        const x = a.x + a.r * Math.cos(normal);
        const y = a.y + a.r * Math.sin(normal);
        const length = Math.hypot(b.x + b.r * Math.cos(normal) - x, b.y + b.r * Math.sin(normal) - y);
        return [
            { x: a.x + a.r * Math.cos(before), y: a.y + a.r * Math.sin(before), angle: before - Math.PI / 2, length: a.r * turn, wheel: a },
            { x, y, angle: normal - Math.PI / 2, length, wheel: null },
        ];
    });
}

// Why: 链节和轮子都按履带节距对称，行驶距离差整数个双节时画面相同，暂停和跳转后不会错位；相邻两节深浅不同，跑起来看得出转的方向。
function links(track: Builder, wheels: readonly Wheel[], step: number, z: number, side: number, width: number, thick: number): void {
    const runs = loop(wheels);
    const total = runs.reduce((sum, run) => sum + run.length, 0);
    const count = 2 * Math.round(total / (2 * step));
    const pitch = total / count;
    let from = 0;
    let k = 0;
    for (const run of runs) {
        for (; k < count && (k + 0.5) * pitch < from + run.length; k += 1) {
            const s = (k + 0.5) * pitch - from;
            const { wheel } = run;
            const angle = wheel ? run.angle - s / wheel.r : run.angle;
            const x = wheel ? wheel.x + wheel.r * Math.cos(angle + Math.PI / 2) : run.x + s * Math.cos(angle);
            const y = wheel ? wheel.y + wheel.r * Math.sin(angle + Math.PI / 2) : run.y + s * Math.sin(angle);
            if (wheel) track.gear(wheel.x, wheel.y, side * wheel.r * step / pitch);
            else track.gear(Math.cos(angle) * pitch / step, Math.sin(angle) * pitch / step, side * STRAIGHT);
            const along = new Vector3(Math.cos(angle), Math.sin(angle), 0);
            track.push(new Matrix4().makeBasis(along, new Vector3(-along.y, along.x, 0), new Vector3(0, 0, 1)).setPosition(x, y, z));
            coat(track, k % 2 === 0 ? P.dark : P.gunmetal).block(0, 0, 0, pitch * 0.9, thick * 0.55, width);
            coat(track, k % 2 === 0 ? P.rubber : P.dark).block(0, thick * 0.5, 0, pitch * 0.36, thick * 0.5, width * 0.94);
            coat(track, P.steel).block(0, thick * 0.05, side * width * 0.5, pitch * 0.46, thick * 0.62, width * 0.07);
            track.pop();
        }
        from += run.length;
    }
    track.gear(0, 0, 0);
}

function wheelAt(track: Builder, wheel: Wheel, z: number, side: number, width: number, teeth: number): void {
    const { x, y, r } = wheel;
    const outer = z + side * width * 0.42;
    track.gear(x, y, side * r).at(x, y, 0, 0);
    if (teeth === 0) coat(track, P.rubber).beam([0, 0, z - width * 0.42], [0, 0, z + width * 0.42], r * 2, 16);
    coat(track, P.plate).beam([0, 0, z - width * 0.4], [0, 0, outer + side * 0.012], r * (teeth ? 1.72 : 1.56), 16);
    coat(track, P.dark).beam([0, 0, outer], [0, 0, outer + side * 0.017], r * 1.18, 16);
    coat(track, P.armor).beam([0, 0, outer], [0, 0, outer + side * 0.036], r * 0.66, 8);
    const count = teeth || ROAD_STEPS;
    for (let k = 0; k < count; k += 1) {
        track.tilt((k * TURN) / count);
        coat(track, P.steel).block(r * 0.45, -r * 0.05, outer + side * 0.02, r * 0.12, r * 0.1, 0.022);
        if (teeth) coat(track, P.gunmetal).block(r * 0.93, -r * 0.11, z, r * 0.3, r * 0.22, width * 0.5);
        else coat(track, P.black).block(r * 0.66, -r * 0.075, outer + side * 0.006, r * 0.17, r * 0.15, 0.024);
        track.pop();
    }
    track.pop().gear(0, 0, 0);
}

// 一对履带：length 是车长，z 是履带中线离车身中线的距离，负重轮、主动轮和诱导轮的位置都按车长定。
function crawler(m: Maker, length: number, z: number, width: number, detail: boolean): void {
    const track = m.joint("track", "body", "track", [0, 0, z], 2 * stepLength(length));
    const step = stepLength(length);
    const thick = length * 0.017;
    const r = (ROAD_STEPS * step) / TURN;
    const end = (END_STEPS * step) / TURN;
    const road = [-2, -1, 0, 1, 2].map((k) => ({ x: k * 0.155 * length, y: r + thick, r }));
    const sprocket = { x: -0.432 * length, y: 0.142 * length, r: end };
    const idler = { x: 0.432 * length, y: 0.142 * length, r: end };
    for (const side of SIDES) {
        const middle = side * z;
        if (detail) {
            for (const wheel of road) wheelAt(track, wheel, middle, side, width * 0.9, 0);
            wheelAt(track, sprocket, middle, side, width * 0.8, END_STEPS);
            wheelAt(track, idler, middle, side, width * 0.8, 0);
            links(track, [road[4]!, road[0]!, sprocket, idler], step, middle, side, width, thick);
            continue;
        }
        const outline: Spot[] = [[0.33, 0], [0.485, 0.11], [0.485, 0.185], [0.44, 0.22], [-0.44, 0.22], [-0.485, 0.185], [-0.485, 0.11], [-0.33, 0]];
        hull(coat(track, P.rubber), outline.map(([x, y]) => [x * length, y * length] as const), middle - width * 0.44, middle + width * 0.44);
        for (const wheel of road) {
            coat(track, P.plate).beam([wheel.x, wheel.y, middle], [wheel.x, wheel.y, middle + side * width * 0.5], r * 1.7, 8);
        }
    }
}

// 挂在车体两侧的裙板，一块块分开，后面几块刷队伍色。
function skirts(body: Builder, team: Builder, x0: number, x1: number, y0: number, y1: number, z: number, count: number, marked: number): void {
    const width = (x1 - x0) / count;
    for (const side of SIDES) {
        for (let k = 0; k < count; k += 1) {
            const x = x0 + width * (k + 0.5);
            const drop = k % 2 === 0 ? 0 : (y1 - y0) * 0.09;
            coat(body, P.armor).slab(x, y0 + drop, side * z, width * 0.95, y1 - y0 - drop, 0.036, 0.012);
            if (k < marked) coat(team, P.team).slab(x, y0 + (y1 - y0) * 0.42, side * (z + 0.014), width * 0.95, (y1 - y0) * 0.5, 0.018, 0.006);
        }
    }
}

export function grating(body: Builder, x: number, y: number, z: number, length: number, width: number, count: number): void {
    coat(body, P.black).block(x, y, z, length, 0.008, width);
    for (let k = 0; k < count; k += 1) coat(body, P.gunmetal).block(x + length * ((k + 0.5) / count - 0.5), y + 0.006, z, length * 0.42 / count, 0.016, width);
}

export function hatch(body: Builder, x: number, y: number, z: number, r: number): void {
    coat(body, P.plate).prism(x, y, z, r, r * 0.94, r * 0.36, 12, 0);
    coat(body, P.armor).prism(x, y + r * 0.36, z, r * 0.86, r * 0.78, r * 0.16, 12, 0);
    coat(body, P.steel).block(x - r * 0.3, y + r * 0.5, z, r * 0.42, r * 0.13, r * 0.12);
}

// 车灯和护栏、牵引钩、尾灯：前脸 front 和车尾 rear 是所在的 x，y 是灯的高度，z 是离中线的距离。
function fittings(body: Builder, glow: Builder, front: number, rear: number, y: number, z: number): void {
    for (const side of SIDES) {
        coat(body, P.black).slab(front - 0.05, y, side * z, 0.11, 0.09, 0.14, 0.015);
        glow.beam([front, y + 0.045, side * z], [front + 0.012, y + 0.045, side * z], 0.062, 10);
        coat(body, P.steel).beam([front + 0.02, y - 0.01, side * (z - 0.09)], [front + 0.02, y + 0.1, side * (z - 0.09)], 0.014, 4);
        coat(body, P.steel).beam([front + 0.02, y + 0.1, side * (z - 0.09)], [front + 0.02, y + 0.1, side * (z + 0.09)], 0.014, 4);
        coat(body, P.steel).block(front - 0.01, y - 0.17, side * z * 0.62, 0.07, 0.06, 0.05);
        coat(body, P.enamel).block(rear - 0.006, y, side * z, 0.02, 0.05, 0.09);
    }
}

export function heavy(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    crawler(m, 2, 0.61, 0.34, detail);
    hull(coat(body, P.plate), [[-0.93, 0.22], [0.7, 0.17], [0.97, 0.36], [0.97, 0.45], [-0.97, 0.45]], -0.42, 0.42);
    hull(coat(body, P.armor), [[-0.99, 0.455], [0.9, 0.455], [1, 0.49], [0.52, 0.69], [-0.88, 0.69], [-0.99, 0.62]], -0.79, 0.79);
    skirts(body, team, -0.93, 0.84, 0.2, 0.52, 0.8, 5, 2);
    // 发动机舱盖和首上装甲上的队伍色板。
    coat(team, P.team).slab(-0.79, 0.684, 0, 0.16, 0.02, 1.36, 0.008);
    team.at(0.76, 0.592, 0, 0).tilt(-0.395).slab(0, 0, 0, 0.2, 0.012, 0.92, 0.006).pop().pop();
    grating(body, -0.79, 0.704, 0.4, 0.12, 0.42, 6);
    grating(body, -0.79, 0.704, -0.4, 0.12, 0.42, 6);
    const turret = m.part("turret", "body", "aim");
    const marks = m.part("turretTeam", "team", "aim");
    const barrel = m.joint("barrel", "body", "recoil", [0.3, 0.9, 0], 0);
    const ring = mirrored([[0.47, 0.16], [0.31, 0.43], [-0.3, 0.49], [-0.68, 0.4]]);
    const roof = mirrored([[0.24, 0.14], [0.14, 0.31], [-0.3, 0.35], [-0.62, 0.3]]);
    coat(turret, P.dark).prism(-0.08, 0.68, 0, 0.44, 0.44, 0.06, 16, 0);
    coat(turret, P.armor).taper(ring, 0.735, roof, 1.01);
    coat(marks, P.team).taper(roof.map(([x, z]) => [x * 0.86 - 0.026, z * 0.86] as const), 1.0, roof.map(([x, z]) => [x * 0.83 - 0.03, z * 0.83] as const), 1.022);
    for (const side of SIDES) {
        // 炮塔侧面斜板上的队伍色条。
        coat(marks, P.team).taper([[0.02, side * 0.475], [-0.25, side * 0.498], [-0.25, side * 0.47], [0.02, side * 0.447]], 0.79, [[-0.03, side * 0.405], [-0.26, side * 0.424], [-0.26, side * 0.4], [-0.03, side * 0.38]], 0.925);
    }
    coat(turret, P.plate).slab(0.38, 0.79, 0, 0.24, 0.21, 0.3, 0.04);
    hatch(turret, -0.24, 1.01, 0.15, 0.115);
    coat(turret, P.plate).slab(0.02, 1.01, -0.17, 0.15, 0.1, 0.12, 0.018);
    coat(turret, P.glass).block(0.1, 1.035, -0.17, 0.012, 0.055, 0.085);
    coat(barrel, P.armor).beam([0.44, 0.9, 0], [1.46, 0.935, 0], 0.112, 12);
    coat(barrel, P.plate).beam([0.44, 0.9, 0], [0.66, 0.908, 0], 0.158, 12).beam([0.92, 0.916, 0], [1.12, 0.923, 0], 0.166, 12);
    coat(barrel, P.gunmetal).beam([1.4, 0.933, 0], [1.56, 0.938, 0], 0.158, 10);
    coat(barrel, P.black).beam([1.555, 0.938, 0], [1.565, 0.938, 0], 0.09, 10);
    coat(turret, P.webbing).slab(-0.77, 0.79, 0, 0.17, 0.15, 0.66, 0.03);
    if (!detail) {
        for (const side of SIDES) glow.block(0.99, 0.5, side * 0.6, 0.02, 0.06, 0.09);
        return armed(m.done(1.2, 0.8), 1.55, 0.94);
    }
    fittings(body, glow, 0.985, -0.99, 0.5, 0.6);
    hatch(body, 0.36, 0.69, -0.24, 0.1);
    hatch(turret, -0.27, 1.01, -0.16, 0.095);
    for (let k = 0; k < 3; k += 1) coat(body, P.black).block(0.47, 0.697, -0.31 + k * 0.07, 0.03, 0.03, 0.045);
    // 首上的备用履带板、拖车钢缆和随车工具。
    body.at(0.76, 0.6, 0, 0).tilt(-0.395);
    for (const side of SIDES) {
        for (let k = 0; k < 3; k += 1) coat(body, P.gunmetal).slab(0.02, 0, side * (0.52 + k * 0.085), 0.24, 0.035, 0.075, 0.01);
    }
    body.pop().pop();
    for (const side of SIDES) {
        coat(body, P.steel).beam([-0.6, 0.71, side * 0.7], [0.3, 0.71, side * 0.7], 0.022, 6);
        coat(body, P.crate).beam([-0.45, 0.715, side * 0.64], [0.12, 0.715, side * 0.64], 0.02, 5);
        coat(body, P.gunmetal).slab(0.12, 0.695, side * 0.64, 0.12, 0.022, 0.085, 0.006);
        coat(body, P.plate).slab(-0.95, 0.27, side * 0.3, 0.1, 0.14, 0.26, 0.02);
        coat(body, P.dark).beam([-0.99, 0.58, side * 0.46], [-1.05, 0.58, side * 0.46], 0.09, 10);
        coat(body, P.rubber).block(0.95, 0.3, side * 0.61, 0.016, 0.17, 0.32).block(-0.985, 0.27, side * 0.61, 0.016, 0.19, 0.32);
        // 烟幕弹发射器。
        for (let k = 0; k < 4; k += 1) coat(turret, P.dark).beam([0.16 - k * 0.055, 0.93, side * 0.38], [0.21 - k * 0.05, 1, side * 0.47], 0.042, 8);
        coat(turret, P.steel).beam([-0.68, 0.96, side * 0.33], [-0.87, 0.96, side * 0.33], 0.014, 5).beam([-0.68, 0.8, side * 0.36], [-0.87, 0.8, side * 0.36], 0.014, 5);
    }
    for (const y of [0.8, 0.88, 0.96]) coat(turret, P.steel).beam([-0.87, y, -0.34], [-0.87, y, 0.34], 0.014, 5);
    for (const z of [-0.34, -0.11, 0.11, 0.34]) coat(turret, P.steel).beam([-0.87, 0.8, z], [-0.87, 0.96, z], 0.012, 4);
    bundle(turret, -0.78, 0.985, -0.16, 0.05 + 0.3);
    coat(turret, P.crate).slab(-0.77, 0.93, 0.2, 0.15, 0.1, 0.22, 0.012);
    // 车长机枪。
    coat(turret, P.dark).beam([-0.24, 1.05, 0.15], [-0.17, 1.13, 0.15], 0.03, 5).slab(-0.13, 1.115, 0.15, 0.17, 0.05, 0.045, 0.01);
    coat(turret, P.black).beam([-0.06, 1.14, 0.15], [0.18, 1.145, 0.15], 0.022, 6);
    coat(turret, P.olive).slab(-0.13, 1.1, 0.205, 0.09, 0.07, 0.05, 0.01);
    coat(turret, P.dark).beam([-0.55, 1, -0.24], [-0.6, 1.62, -0.26], 0.012, 4);
    coat(barrel, P.webbing).beam([0.68, 0.909, 0], [0.71, 0.91, 0], 0.13, 10).beam([1.2, 0.926, 0], [1.23, 0.927, 0], 0.13, 10);
    coat(barrel, P.black).block(1.48, 0.9, 0.075, 0.05, 0.06, 0.02).block(1.48, 0.9, -0.075, 0.05, 0.06, 0.02);
    return armed(m.done(1.2, 0.8), 1.55, 0.94);
}

export function destroyer(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    crawler(m, 1.8, 0.54, 0.3, detail);
    hull(coat(body, P.plate), [[-0.85, 0.16], [0.64, 0.16], [0.94, 0.36], [0.42, 0.57], [-0.91, 0.57]], -0.41, 0.41);
    skirts(body, team, -0.86, 0.78, 0.22, 0.49, 0.7, 5, 2);
    const turret = m.part("turret", "body", "aim");
    const marks = m.part("turretTeam", "team", "aim");
    const ring = mirrored([[0.59, 0.22], [0.09, 0.51], [-0.57, 0.43]]);
    const roof = mirrored([[0.23, 0.14], [-0.05, 0.34], [-0.5, 0.29]]);
    coat(turret, P.armor).taper(ring, 0.54, roof, 0.86);
    coat(marks, P.team).slab(-0.12, 0.862, 0, 0.18, 0.015, 0.58, 0.005);
    const barrel = m.joint("barrel", "body", "recoil", [0.35, 0.69, 0], 0);
    coat(turret, P.plate).slab(0.42, 0.69, 0, 0.39, 0.24, 0.3, 0.05);
    coat(barrel, P.gunmetal).beam([0.4, 0.69, 0], [2.18, 0.69, 0], 0.082, 10);
    coat(barrel, P.plate).beam([0.49, 0.69, 0], [1.03, 0.69, 0], 0.13, 10);
    coat(barrel, P.armor).slab(2.08, 0.69, 0, 0.23, 0.14, 0.17, 0.02);
    coat(barrel, P.black).beam([2.19, 0.69, 0], [2.2, 0.69, 0], 0.081, 10);
    if (detail) {
        hatch(turret, -0.32, 0.863, -0.1, 0.115);
        grating(body, -0.73, 0.574, 0, 0.23, 0.6, 7);
        fittings(body, m.part("glow", "light", "fixed"), 0.9, -0.89, 0.41, 0.52);
        coat(turret, P.dark).slab(0.01, 0.88, 0.15, 0.12, 0.08, 0.11, 0.015);
        coat(turret, P.glass).block(0.074, 0.88, 0.15, 0.01, 0.04, 0.085);
        for (const side of SIDES) coat(body, P.crate).slab(-0.58, 0.55, side * 0.55, 0.38, 0.12, 0.2, 0.02);
    }
    return armed(m.done(0.96, 0.64), 2.2, 0.69);
}

export function siege(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    crawler(m, 1.75, 0.54, 0.3, detail);
    hull(coat(body, P.plate), [[-0.82, 0.2], [0.62, 0.16], [0.86, 0.32], [0.86, 0.4], [-0.86, 0.4]], -0.38, 0.38);
    hull(coat(body, P.armor), [[-0.88, 0.4], [0.82, 0.4], [0.92, 0.44], [0.5, 0.63], [-0.88, 0.63]], -0.69, 0.69);
    skirts(body, team, -0.8, 0.74, 0.18, 0.46, 0.7, 4, 1);
    team.at(0.71, 0.545, 0, 0).tilt(-0.425).slab(0, 0, 0, 0.2, 0.012, 0.82, 0.006).pop().pop();
    // 尾部驻锄，开火时顶住地面。
    for (const side of SIDES) {
        coat(body, P.plate).beam([-0.84, 0.42, side * 0.3], [-1.08, 0.1, side * 0.42], 0.085, 6);
        coat(body, P.steel).beam([-0.86, 0.3, side * 0.36], [-1.02, 0.17, side * 0.42], 0.045, 6);
    }
    coat(body, P.gunmetal).slab(-1.1, 0.01, 0, 0.06, 0.2, 1.02, 0.02);
    const turret = m.part("turret", "body", "aim");
    const marks = m.part("turretTeam", "team", "aim");
    const barrel = m.joint("barrel", "body", "recoil", [0.1, 0.95, 0], Math.atan2(0.65, 1.75));
    const ring = mirrored([[0.24, 0.24], [0.12, 0.44], [-0.62, 0.47], [-0.76, 0.4]]);
    const roof = mirrored([[0.04, 0.2], [-0.04, 0.35], [-0.6, 0.37], [-0.71, 0.32]]);
    coat(turret, P.dark).prism(-0.24, 0.61, 0, 0.42, 0.42, 0.06, 16, 0);
    coat(turret, P.armor).taper(ring, 0.665, roof, 1.13);
    coat(marks, P.team).taper(roof.map(([x, z]) => [x * 0.8 - 0.07, z * 0.8] as const), 1.12, roof.map(([x, z]) => [x * 0.77 - 0.08, z * 0.77] as const), 1.142);
    for (const side of SIDES) {
        coat(marks, P.team).taper([[-0.14, side * 0.458], [-0.4, side * 0.467], [-0.4, side * 0.44], [-0.14, side * 0.43]], 0.77, [[-0.17, side * 0.415], [-0.41, side * 0.423], [-0.41, side * 0.4], [-0.17, side * 0.39]], 0.96);
    }
    coat(turret, P.plate).slab(0.14, 0.76, 0, 0.26, 0.32, 0.36, 0.05);
    hatch(turret, -0.42, 1.13, 0.17, 0.11);
    coat(turret, P.plate).slab(-0.79, 0.74, 0, 0.09, 0.32, 0.62, 0.03);
    const at = (t: number): readonly number[] => [0.1 + 1.75 * t, 0.95 + 0.65 * t, 0];
    coat(barrel, P.armor).beam(at(0), at(0.96), 0.135, 12);
    coat(barrel, P.plate).beam(at(0.03), at(0.34), 0.205, 12).beam(at(0.52), at(0.63), 0.182, 12);
    coat(barrel, P.gunmetal).beam(at(0.9), at(1.03), 0.212, 10);
    coat(barrel, P.black).beam(at(1.028), at(1.034), 0.12, 10);
    if (!detail) return armed(m.done(1.6, 0.8), 1.9, 1.62);
    fittings(body, m.part("glow", "light", "fixed"), 0.905, -0.88, 0.44, 0.52);
    hatch(body, 0.34, 0.63, -0.26, 0.095);
    grating(body, 0.32, 0.632, 0.2, 0.26, 0.34, 7);
    for (const side of SIDES) {
        coat(barrel, P.steel).beam([0.24, 0.93, side * 0.12], [0.66, 1.086, side * 0.12], 0.06, 8);
        coat(body, P.steel).beam([-0.5, 0.645, side * 0.6], [0.4, 0.645, side * 0.6], 0.02, 6);
        coat(body, P.rubber).block(0.84, 0.25, side * 0.54, 0.016, 0.17, 0.28).block(-0.855, 0.22, side * 0.54, 0.016, 0.19, 0.28);
        coat(body, P.olive).slab(-0.6, 0.63, side * 0.58, 0.36, 0.11, 0.15, 0.02);
        coat(turret, P.steel).beam([-0.7, 1.13, side * 0.3], [-0.7, 1.21, side * 0.3], 0.014, 4).beam([-0.24, 1.13, side * 0.32], [-0.24, 1.21, side * 0.32], 0.014, 4);
        coat(turret, P.steel).beam([-0.7, 1.21, side * 0.3], [-0.24, 1.21, side * 0.32], 0.014, 4);
        for (let k = 0; k < 3; k += 1) coat(turret, P.dark).beam([0 - k * 0.06, 0.98, side * 0.39], [0.04 - k * 0.055, 1.05, side * 0.48], 0.042, 8);
    }
    // 随车弹药箱和伪装网。
    coat(turret, P.crate).slab(-0.86, 0.8, 0.13, 0.08, 0.2, 0.3, 0.012).slab(-0.86, 0.8, -0.17, 0.08, 0.2, 0.24, 0.012);
    bundle(turret, -0.52, 1.2, -0.17, 0.32);
    coat(turret, P.plate).slab(-0.12, 1.13, -0.2, 0.12, 0.08, 0.1, 0.014);
    coat(turret, P.glass).block(-0.055, 1.15, -0.2, 0.012, 0.045, 0.07);
    coat(turret, P.dark).beam([-0.62, 1.12, 0.28], [-0.67, 1.66, 0.3], 0.012, 4);
    for (const side of SIDES) coat(barrel, P.black).beam([1.76, 1.566, side * 0.06], [1.76, 1.566, side * 0.112], 0.075, 6);
    return armed(m.done(1.6, 0.8), 1.9, 1.62);
}

// 双管自行高炮。Why: 两门炮挂在炮塔两侧，收炮时也斜指着天，顶上的雷达一直在转，远看也不会认成别的车。炮口登记在两管中间，两管各离中线 TWIN 格。
export const TWIN = 0.5;
export const TRUNNION = 0.87;

export function flak(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    crawler(m, 1.65, 0.53, 0.28, detail);
    hull(coat(body, P.plate), [[-0.77, 0.2], [0.6, 0.16], [0.82, 0.31], [0.82, 0.39], [-0.81, 0.39]], -0.37, 0.37);
    hull(coat(body, P.armor), [[-0.83, 0.39], [0.78, 0.39], [0.87, 0.43], [0.5, 0.6], [-0.83, 0.6]], -0.66, 0.66);
    skirts(body, team, -0.76, 0.7, 0.18, 0.45, 0.67, 4, 2);
    team.at(0.685, 0.518, 0, 0).tilt(-0.43).slab(0, 0, 0, 0.22, 0.012, 0.84, 0.006).pop().pop();
    const turret = m.part("turret", "body", "aim");
    const marks = m.part("turretTeam", "team", "aim");
    const barrel = m.joint("barrel", "body", "recoil", [0.02, TRUNNION, 0], 0);
    const sleeve = m.joint("barrelTeam", "team", "recoil", [0.02, TRUNNION, 0], 0);
    const ring = mirrored([[0.34, 0.17], [0.2, 0.31], [-0.42, 0.33], [-0.58, 0.24]]);
    const roof = mirrored([[0.23, 0.14], [0.12, 0.24], [-0.4, 0.26], [-0.52, 0.2]]);
    coat(turret, P.dark).prism(-0.06, 0.58, 0, 0.42, 0.42, 0.06, 16, 0);
    coat(turret, P.armor).taper(ring, 0.635, roof, 1.06);
    coat(marks, P.team).taper(roof.map(([x, z]) => [x * 0.84 - 0.02, z * 0.84] as const), 1.05, roof.map(([x, z]) => [x * 0.8 - 0.03, z * 0.8] as const), 1.074);
    // 正面的跟踪雷达。
    coat(turret, P.plate).slab(0.29, 0.73, 0, 0.13, 0.26, 0.28, 0.03);
    coat(turret, P.gunmetal).beam([0.34, 0.865, 0], [0.4, 0.865, 0], 0.27, 18);
    coat(turret, P.ceramic).beam([0.398, 0.865, 0], [0.412, 0.865, 0], 0.235, 18);
    for (const side of SIDES) {
        const z = side * TWIN;
        coat(turret, P.plate).beam([0.02, TRUNNION, side * 0.27], [0.02, TRUNNION, side * 0.42], 0.27, 14);
        coat(barrel, P.armor).slab(-0.02, 0.755, z, 0.64, 0.23, 0.17, 0.035);
        coat(sleeve, P.team).slab(-0.05, 0.982, z, 0.44, 0.014, 0.12, 0.005);
        coat(sleeve, P.team).slab(-0.05, 0.82, side * (TWIN + 0.086), 0.44, 0.1, 0.012, 0.005);
        coat(barrel, P.plate).beam([0.28, TRUNNION, z], [0.68, TRUNNION, z], 0.098, 10);
        coat(barrel, P.gunmetal).beam([0.6, TRUNNION, z], [1.42, TRUNNION, z], 0.056, 10);
        coat(barrel, P.dark).beam([1.34, TRUNNION, z], [1.5, TRUNNION, z], 0.092, 10);
        coat(barrel, P.black).beam([1.498, TRUNNION, z], [1.506, TRUNNION, z], 0.05, 8);
    }
    // 顶上的搜索雷达，绕车身中心转。
    coat(turret, P.gunmetal).prism(0, 1.055, 0, 0.12, 0.085, 0.09, 12, 0);
    const array = m.part("array", "body", "spin");
    coat(array, P.steel).beam([0, 1.14, 0], [0, 1.23, 0], 0.07, 8);
    coat(array, P.plate).slab(0, 1.215, 0, 0.13, 0.045, 0.26, 0.012);
    // Why: 天线面折成五片，往前微微兜着，侧面看才是一口雷达而不是一块板。
    for (let k = -2; k <= 2; k += 1) {
        array.at(-0.02 + 0.026 * k * k, 0, k * 0.148, k * 0.3);
        coat(array, P.plate).slab(0, 1.235, 0, 0.028, 0.25, 0.152, 0.008);
        coat(array, P.ceramic).slab(0.017, 1.25, 0, 0.01, 0.22, 0.138, 0.004);
        array.pop();
    }
    if (!detail) return armed(m.done(1.48, 0.8), 1.5, TRUNNION);
    fittings(body, m.part("glow", "light", "fixed"), 0.855, -0.83, 0.43, 0.48);
    hatch(body, 0.36, 0.6, -0.28, 0.092);
    grating(body, 0.34, 0.602, 0.2, 0.22, 0.32, 6);
    grating(body, -0.7, 0.602, 0, 0.16, 0.7, 5);
    hatch(turret, -0.34, 1.074, 0.1, 0.095);
    // 光电瞄准镜和雷达的馈源臂。
    coat(turret, P.plate).slab(0.12, 1.06, -0.14, 0.1, 0.1, 0.11, 0.016);
    coat(turret, P.glass).block(0.173, 1.085, -0.14, 0.01, 0.055, 0.08);
    coat(array, P.dark).beam([0.02, 1.24, 0], [0.2, 1.33, 0], 0.022, 5).slab(0.205, 1.32, 0, 0.035, 0.05, 0.13, 0.01);
    for (const side of SIDES) {
        const z = side * TWIN;
        coat(body, P.steel).beam([-0.45, 0.615, side * 0.58], [0.36, 0.615, side * 0.58], 0.02, 6);
        coat(body, P.rubber).block(0.8, 0.25, side * 0.53, 0.016, 0.16, 0.26).block(-0.8, 0.22, side * 0.53, 0.016, 0.18, 0.26);
        coat(body, P.olive).slab(-0.6, 0.6, side * 0.52, 0.32, 0.1, 0.17, 0.02);
        // 供弹槽、复进筒和炮口制退器的开孔。
        coat(turret, P.dark).beam([-0.2, 0.8, side * 0.26], [-0.12, 0.83, side * 0.43], 0.09, 8);
        coat(barrel, P.steel).beam([0.28, 0.79, z], [0.56, 0.79, z], 0.036, 7);
        for (let k = 0; k < 3; k += 1) coat(barrel, P.black).block(1.38 + k * 0.045, TRUNNION - 0.012, z, 0.016, 0.024, 0.096);
        for (let k = 0; k < 4; k += 1) coat(barrel, P.gunmetal).beam([0.36 + k * 0.07, TRUNNION, z], [0.38 + k * 0.07, TRUNNION, z], 0.112, 10);
        coat(barrel, P.dark).block(-0.345, 0.8, z, 0.014, 0.13, 0.1);
        // 天线面背后的筋和烟幕弹发射器。
        coat(array, P.gunmetal).block(-0.03 + 0.026, 1.24, side * 0.148, 0.03, 0.23, 0.02);
        for (let k = 0; k < 3; k += 1) coat(turret, P.dark).beam([-0.42 - k * 0.055, 0.95, side * 0.25], [-0.45 - k * 0.055, 1.03, side * 0.32], 0.04, 8);
    }
    bundle(turret, -0.62, 0.84, 0, 0.4);
    coat(turret, P.crate).slab(-0.64, 0.7, 0.02, 0.1, 0.12, 0.34, 0.012);
    coat(turret, P.dark).beam([-0.46, 1.05, -0.17], [-0.5, 1.56, -0.19], 0.012, 4);
    return armed(m.done(1.48, 0.8), 1.5, TRUNNION);
}

export function pioneer(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    const glow = m.part("glow", "light", "fixed");
    crawler(m, 1.7, 0.55, 0.3, detail);
    hull(coat(body, P.plate), [[-0.8, 0.2], [0.68, 0.2], [0.78, 0.32], [0.78, 0.42], [-0.82, 0.42]], -0.39, 0.39);
    hull(coat(body, P.armor), [[-0.86, 0.42], [0.72, 0.42], [0.76, 0.5], [0.7, 0.73], [-0.8, 0.73], [-0.86, 0.66]], -0.4, 0.4);
    for (const side of SIDES) coat(body, P.armor).slab(-0.02, 0.4, side * 0.55, 1.6, 0.05, 0.36, 0.015);
    // 驾驶舱。
    coat(body, P.armor).taper(mirrored([[0.72, 0.35], [0.12, 0.35]]), 0.73, mirrored([[0.62, 0.3], [0.16, 0.31]]), 1.14);
    coat(team, P.team).slab(0.39, 1.135, 0, 0.5, 0.03, 0.62, 0.012);
    coat(team, P.team).slab(-0.42, 0.722, 0, 0.18, 0.02, 0.76, 0.006);
    for (const side of SIDES) coat(team, P.team).slab(-0.05, 0.47, side * 0.402, 1.3, 0.17, 0.014, 0.004);
    coat(body, P.glass).taper(mirrored([[0.713, 0.27], [0.69, 0.27]]), 0.82, mirrored([[0.655, 0.24], [0.63, 0.24]]), 1.06);
    for (const side of SIDES) coat(body, P.glass).taper([[0.6, side * 0.345], [0.26, side * 0.348], [0.26, side * 0.33], [0.6, side * 0.33]], 0.84, [[0.56, side * 0.315], [0.27, side * 0.32], [0.27, side * 0.3], [0.56, side * 0.3]], 1.05);
    // 推土铲。
    hull(coat(body, P.hazard), [[0.93, 0.03], [1.0, 0.02], [0.96, 0.16], [0.95, 0.34], [1.0, 0.5], [0.93, 0.5], [0.89, 0.34], [0.9, 0.16]], -0.68, 0.68);
    hull(coat(body, P.steel), [[0.96, 0.01], [1.05, 0], [1.0, 0.07], [0.95, 0.09]], -0.69, 0.69);
    for (const side of SIDES) {
        coat(body, P.gunmetal).beam([0.5, 0.32, side * 0.33], [0.93, 0.2, side * 0.33], 0.085, 6);
        coat(body, P.steel).beam([0.66, 0.52, side * 0.24], [0.92, 0.38, side * 0.24], 0.045, 8);
        glow.block(0.64, 1.18, side * 0.22, 0.05, 0.05, 0.07);
    }
    // 吊臂和电缆盘。
    coat(body, P.hazard).beam([-0.66, 0.92, 0], [0.5, 1.2, 0], 0.085, 4);
    coat(body, P.gunmetal).beam([-0.66, 0.72, 0], [-0.66, 0.95, 0], 0.14, 8).beam([-0.4, 0.74, 0], [-0.2, 1.02, 0], 0.05, 6);
    coat(body, P.dark).beam([0.5, 1.2, 0], [0.55, 1.05, 0], 0.03, 4);
    coat(body, P.copper).beam([-0.15, 0.86, 0.12], [-0.15, 0.86, 0.34], 0.24, 14);
    for (const z of [0.115, 0.345]) coat(body, P.crate).beam([-0.15, 0.86, z - 0.008], [-0.15, 0.86, z + 0.008], 0.3, 14);
    if (!detail) return m.done(1.2, 0.8);
    fittings(body, glow, 0.775, -0.86, 0.46, 0.3);
    for (let k = 0; k < 7; k += 1) coat(body, P.dark).block(0.905, 0.08, -0.6 + k * 0.2, 0.03, 0.38, 0.035);
    grating(body, -0.63, 0.732, 0.22, 0.24, 0.26, 6);
    grating(body, -0.63, 0.732, -0.22, 0.24, 0.26, 6);
    coat(body, P.dark).beam([-0.52, 0.72, -0.33], [-0.52, 1.0, -0.33], 0.05, 8);
    coat(body, P.crate).slab(-0.18, 0.73, -0.24, 0.42, 0.13, 0.22, 0.015);
    coat(body, P.steel).beam([-0.4, 0.88, -0.2], [0.05, 0.88, -0.2], 0.025, 6);
    bundle(body, -0.62, 0.53, 0.55, 0.4);
    coat(body, P.olive).slab(0.1, 0.45, 0.56, 0.5, 0.12, 0.2, 0.02).slab(0.05, 0.45, -0.56, 0.62, 0.12, 0.2, 0.02);
    aerial(m, 0.2, 1.17, 0.24);
    return m.done(1.2, 0.8);
}

export function sapper(detail: boolean): Model {
    const m = new Maker();
    const body = m.part("body", "body", "fixed");
    const team = m.part("team", "team", "fixed");
    crawler(m, 0.86, 0.29, 0.17, detail);
    hull(coat(body, P.armor), [[-0.37, 0.13], [0.3, 0.13], [0.36, 0.22], [0.3, 0.38], [-0.33, 0.4], [-0.38, 0.32]], -0.2, 0.2);
    for (const side of SIDES) coat(body, P.armor).slab(-0.01, 0.205, side * 0.29, 0.8, 0.028, 0.19, 0.008);
    coat(team, P.team).slab(-0.13, 0.392, 0, 0.34, 0.02, 0.34, 0.006);
    for (const side of SIDES) coat(team, P.team).slab(-0.02, 0.25, side * 0.202, 0.56, 0.09, 0.012, 0.004);
    coat(body, P.plate).taper(mirrored([[0.2, 0.16], [-0.02, 0.16]]), 0.38, mirrored([[0.14, 0.13], [0, 0.13]]), 0.6);
    coat(body, P.glass).taper(mirrored([[0.197, 0.12], [0.18, 0.12]]), 0.43, mirrored([[0.152, 0.1], [0.135, 0.1]]), 0.56);
    const blade = m.part("blade", "body", "recoil");
    hull(coat(blade, P.hazard), [[0.41, 0.02], [0.47, 0.01], [0.44, 0.13], [0.45, 0.32], [0.41, 0.34], [0.39, 0.13]], -0.42, 0.42);
    coat(blade, P.steel).block(0.455, 0.005, 0, 0.035, 0.04, 0.85);
    for (const side of SIDES) coat(blade, P.gunmetal).beam([0.24, 0.2, side * 0.14], [0.41, 0.15, side * 0.14], 0.04, 6);
    if (detail) {
        coat(body, P.dark).beam([-0.3, 0.39, -0.12], [-0.3, 0.68, -0.12], 0.035, 8);
        grating(body, -0.28, 0.402, 0.06, 0.12, 0.2, 5);
        coat(body, P.crate).slab(-0.16, 0.412, 0.1, 0.16, 0.08, 0.13, 0.01);
        aerial(m, -0.33, 0.42, 0.14);
    }
    return armed(m.done(0.8, 0.4), 0.5, 0.31);
}
