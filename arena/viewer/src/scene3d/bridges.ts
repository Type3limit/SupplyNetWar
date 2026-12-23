import { Mesh, type BufferGeometry, type Material, type Object3D } from "three";
import { CODES } from "../schema.js";
import { APPROACH, BANK, DECK, DROP, deckLevel, ruleSpan, type Crossing } from "./deck.js";
import type { GroundUniforms } from "./ground.js";
import { hash, LEVEL } from "./heights.js";
import { Builder, linear, shade } from "./kit.js";
import { P, type Model } from "./parts.js";
import type { Scans } from "./scans.js";
import { railDepth } from "./screening.js";
import { FINISH, weathered } from "./weathering.js";

const STONE = linear(0x857966);
const COPING = linear(0xad9f86);
const BEAM = linear(0x53605c);
const IRON = linear(0x353832);
const RUST = linear(0x925537);
const RAIL = linear(0x838775);
const OAK = linear(0x74583a);
const PLANK = linear(0x977e60);

function segment(m: Builder, a: number, b: number, start: number, end: number, z: number, depth: number, height: number): void {
    const grade = Math.atan2(end - start, b - a);
    const length = Math.hypot(b - a, end - start);
    m.at(a, start, z, 0).tilt(grade).block(length / 2, -height, 0, length, height, depth).pop().pop();
}

function pier(m: Builder, x: number, width: number, timber: boolean): void {
    m.finish(0, 1, FINISH.masonry).paint(STONE).slab(x, -1.23, 0, 0.64, 1.16, 2 * width + 0.28, 0.1);
    m.paint(COPING).block(x, -0.09, 0, 0.81, 0.164, 2 * width + 0.35);
    m.finish(0, 1, timber ? FINISH.timber : FINISH.metal).paint(timber ? OAK : IRON);
    for (const z of [-width + 0.12, -0.56, 0.56, width - 0.12]) m.block(x, 0.07, z, 0.56, 0.13, 0.22);
}

function truss(m: Builder, reach: number, z: number): void {
    const count = Math.max(4, Math.round(reach / 1.26) * 2);
    const span = reach * 2 / count;
    const foot = DECK + 0.038;
    const level = (k: number): number => foot + 0.52 + 0.54 * Math.sin(Math.PI * k / count);
    m.finish(1, 1, FINISH.metal);
    for (let k = 0; k <= count; k++) {
        const x = k * span - reach;
        const h = level(k);
        m.paint(BEAM).block(x, foot - 0.18, z, 0.11, h - foot + 0.21, 0.134);
        m.paint(RAIL).block(x, foot - 0.18, z, 0.048, h - foot + 0.21, 0.157);
        for (const y of [foot - 0.04, h - 0.09]) {
            m.paint(BEAM).block(x, y, z, 0.24, 0.176, 0.16);
            for (const dx of [-0.075, 0.075]) m.paint(RUST).block(x + dx, y + 0.07, z, 0.031, 0.031, 0.177);
        }
        if (k === count) break;
        const top = level(k + 1);
        m.paint(BEAM).beam([x, h, z], [x + span, top, z], 0.16, 4);
        m.paint(RAIL).beam([x, h + 0.064, z], [x + span, top + 0.064, z], 0.069, 4);
        const odd = k % 2 === 1;
        m.paint(BEAM).beam([x, odd ? h : foot, z], [x + span, odd ? foot : top, z], 0.122, 4);
        m.paint(IRON).block(x + span / 2, foot + 0.24, z, span, 0.033, 0.048);
    }
}

function parapet(m: Builder, reach: number, z: number, timber: boolean): void {
    const top = DECK + 0.047;
    m.finish(1, 1, timber ? FINISH.timber : FINISH.metal).paint(timber ? OAK : IRON);
    m.block(0, DECK - 0.23, z, reach * 2, 0.26, 0.16);
    m.paint(timber ? PLANK : BEAM).block(0, DECK - 0.23, z, reach * 2, 0.048, 0.215);
    m.block(0, DECK + 0.02, z, reach * 2, 0.067, 0.21);
    if (!timber) truss(m, reach, z);
    else {
        const count = Math.ceil(reach * 1.5);
        for (let i = 0; i <= count; i++) {
            const x = -reach + 2 * reach * i / count;
            m.paint(OAK).block(x, DECK - 0.2, z, 0.119, 0.89, 0.119);
            m.paint(IRON).block(x, DECK + 0.56, z, 0.135, 0.08, 0.135);
        }
        for (const relative of [0.17, 0.52]) m.paint(PLANK).block(0, top + relative, z, 2 * reach, 0.087, 0.103);
    }
}

function posts(m: Builder, crossing: Crossing, z: number, timber: boolean): void {
    const { half } = crossing;
    const reach = half - APPROACH;
    for (const sign of [-1, 1]) {
        const x = sign * (reach + 0.15);
        m.paint(STONE).finish(1, 1, FINISH.masonry).block(x, -0.88, z, 0.47, 1.48, 0.454);
        m.paint(COPING).slab(x, 0.6, z, 0.53, 0.136, 0.52, 0.044);
        m.paint(IRON).finish(1, 1, FINISH.metal).block(x, 0.734, z, 0.14, 0.18, 0.14);
        m.paint(linear(0xe2c286)).block(x, 0.765, z, 0.145, 0.105, 0.145);
        const edge = sign * (half - 0.33);
        m.paint(timber ? OAK : RAIL).finish(1, 1, timber ? FINISH.timber : FINISH.metal);
        m.block(edge, -0.25, z, 0.124, 0.68, 0.124);
        m.beam([edge, 0.37, z], [x, 0.59, z], 0.10, 4);
        m.paint(timber ? OAK : BEAM).beam([edge, 0.13, z], [x, 0.37, z], 0.14, 4);
    }
}

function apron(m: Builder, b: Crossing, sign: number): void {
    const u = sign * b.half;
    const v = sign * b.width;
    const foot = sign * (b.half + BANK);
    m.finish(0, 1, FINISH.masonry).paint(STONE);
    m.quad([u, 0, -v], [u, 0, v], [foot, -DROP, v], [foot, -DROP, -v]);
    m.triangle([u, 0, v], [u, -DROP, v + sign * BANK], [foot, -DROP, v]);
    m.triangle([u, 0, -v], [foot, -DROP, -v], [u, -DROP, -v - sign * BANK]);
}

function shoulder(m: Builder, b: Crossing, sign: number, timber: boolean, broken: boolean): void {
    const end = b.half - APPROACH;
    const z = sign * b.width;
    const toe = sign * (b.width + BANK);
    m.finish(0, 1, timber ? FINISH.timber : FINISH.masonry).paint(timber ? OAK : STONE);
    const cuts = [-b.half, -end, end, b.half];
    for (let i = 1; i < cuts.length; i++) {
        const a = sign * cuts[i - 1]!;
        const c = sign * cuts[i]!;
        const low = deckLevel(b, a);
        const high = deckLevel(b, c);
        if (i === 2) continue;
        m.quad([a, low, z], [a, low - DROP, toe], [c, high - DROP, toe], [c, high, z]);
    }
    if (broken) return;
    const arches = end > 2.86 ? 2 : 1;
    const span = end * 2 / arches;
    for (let bay = 0; bay < arches; bay++) {
        const point = (k: number, lip: number): number[] => {
            const t = k / 20;
            const drop = (timber ? 0.193 + 0.061 * Math.abs(2 * t - 1) : 0.214 + 0.78 * (2 * t - 1) ** 4) + lip;
            return [sign * (-end + span * (bay + t)), DECK - drop, z + sign * drop * BANK / DROP];
        };
        for (let k = 0; k < 20; k++) {
            const p = point(k, 0);
            const q = point(k + 1, 0);
            m.finish(0, 1, timber ? FINISH.timber : FINISH.masonry).paint(timber ? OAK : shade(STONE, 0.65));
            m.quad([p[0]!, DECK, z], p, q, [q[0]!, DECK, z]);
            m.finish(0, 1, timber ? FINISH.timber : FINISH.metal).paint(timber ? shade(OAK, 0.52) : BEAM);
            m.quad(p, point(k, 0.075), point(k + 1, 0.075), q);
        }
    }
}

// 桥塌以后桥头挑出来的一截：长短不一的断木板和垂进水里的钢梁。
function stump(m: Builder, reach: number, width: number, sign: number): void {
    const planks = 9;
    for (let k = 0; k < planks; k++) {
        const z = width * ((2 * k + 1) / planks - 1);
        const length = 0.16 + 0.85 * hash(k + 5 * sign, 41);
        m.at(sign * reach, DECK - 0.125, z, 0).tilt(sign * 0.21 * hash(k, 43));
        m.finish(0, 1, FINISH.deck).paint(shade(PLANK, 0.62 + 0.3 * hash(k, 47)));
        m.block(-sign * length / 2, 0, 0, length, 0.115, 2 * width / planks - 0.025).pop().pop();
    }
    m.finish(0, 1, FINISH.metal);
    for (const v of [-0.94, -0.3, 0.3, 0.94]) {
        const length = 0.8 + 1.1 * hash(Math.round(v * 10) + sign, 53);
        const bend = [sign * (reach - length * 0.55), DECK - 0.3, v * width];
        m.paint(BEAM).beam([sign * reach, DECK - 0.18, v * width], bend, 0.17, 4);
        m.paint(RUST).beam(bend, [sign * (reach - length), -0.42 - 0.6 * hash(Math.round(v * 10), 59), v * width * 0.93], 0.15, 4);
    }
}

// 引桥、桥台和护坡，立在岸上，施工和塌掉以后都在。
function landing(m: Builder, b: Crossing, sign: number, timber: boolean, arched: boolean): void {
    const { half, width } = b;
    const x = sign * (half - APPROACH);
    const a = Math.min(x, sign * half);
    const c = Math.max(x, sign * half);
    m.finish(0, 1, FINISH.deck).paint(PLANK);
    segment(m, a, c, deckLevel(b, a), deckLevel(b, c), 0, 2 * width, 0.128);
    m.finish(0, 1, FINISH.masonry).paint(STONE);
    segment(m, a, c, deckLevel(b, a) - 0.11, deckLevel(b, c) - 0.11, 0, 2 * width - 0.08, 0.9);
    pier(m, x, width, timber);
    posts(m, b, sign * (width + 0.009), timber);
    shoulder(m, b, sign, timber, !arched);
    apron(m, b, sign);
    m.finish(0, 1, FINISH.metal).paint(IRON).block(x, DECK - 0.02, 0, 0.084, 0.032, width * 2);
}

// 施工时撑在河里的临时木架。
function falsework(m: Builder, reach: number, width: number): void {
    const top = DECK - 0.4;
    m.finish(0, 1, FINISH.timber);
    for (const x of [-0.58 * reach, 0, 0.58 * reach]) {
        for (const v of [-1.06, -0.36, 0.36, 1.06]) m.paint(OAK).block(x, LEVEL.river, v * width, 0.15, top - LEVEL.river, 0.15);
        m.paint(PLANK).block(x, top, 0, 0.21, 0.13, 2.5 * width);
        for (const sign of [-1, 1]) m.paint(shade(OAK, 0.82)).beam([x + 0.09, LEVEL.river + 0.12, sign * width], [x + 0.09, top, sign * 0.1 * width], 0.09, 4);
    }
}

// whole 是完好的桥，stumps 是塌了以后留在两岸的残桩，span 是塌下来的那一段桥面。
type Part = "whole" | "stumps" | "span";

export function bridgeGeometry(b: Crossing, part: Part): BufferGeometry {
    const { half, width } = b;
    const m = new Builder();
    const reach = half - APPROACH;
    const timber = width < 1.7 || half < 4.54;
    const broken = part === "stumps";
    if (!broken) {
        m.finish(0, 1, FINISH.deck).paint(timber ? PLANK : shade(PLANK, 0.92));
        m.block(0, DECK - 0.125, 0, reach * 2, 0.125, width * 2);
        for (const sign of [-1, 1]) parapet(m, reach, sign * (width + 0.009), timber);
    }
    if (part !== "span") for (const sign of [-1, 1]) {
        landing(m, b, sign, timber, !broken);
        if (broken) stump(m, reach, width, sign);
    }
    if (broken) return m.build();
    m.finish(0, 1, timber ? FINISH.timber : FINISH.metal);
    for (const v of [-0.8, -0.3, 0.3, 0.8]) m.paint(timber ? OAK : BEAM).block(0, DECK - 0.275, width * v, 2 * reach, 0.18, 0.162);
    const ties = Math.ceil(reach * 2.2);
    for (let k = 0; k < ties; k++) {
        const u = reach * ((2 * k + 1) / ties - 1);
        m.paint(timber ? OAK : IRON).block(u, DECK - 0.26, 0, 0.14, 0.117, 2 * width + 0.37);
    }
    if (reach > 2.86) pier(m, 0, width, timber);
    return m.build();
}

export function bridgeYaw(deck: number): number {
    return deck === CODES.deck.down ? -Math.PI / 2 : 0;
}

// Why: 桥能炸能修（规则 5.5）：每个桥位的完好和塌掉两种样子第一次用到时各建一个网格，之后只开关显示。
export class Bridges {
    private readonly material: Material;
    private readonly depth: Material;
    private readonly meshes = new Map<string, Mesh>();

    constructor(private readonly parent: Object3D, uniforms: GroundUniforms, facades: Scans | undefined) {
        this.material = weathered(uniforms, facades, false, false);
        this.depth = railDepth(uniforms);
    }

    begin(): void {
        for (const mesh of this.meshes.values()) mesh.visible = false;
    }

    show(b: Crossing, broken: boolean): void {
        const key = `${b.x},${b.z},${b.dx},${broken}`;
        let mesh = this.meshes.get(key);
        if (mesh === undefined) {
            mesh = new Mesh(bridgeGeometry(b, broken ? "stumps" : "whole"), this.material);
            mesh.position.set(b.x, 0, b.z);
            mesh.rotation.y = -Math.atan2(b.dz, b.dx);
            mesh.customDepthMaterial = this.depth;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            this.meshes.set(key, mesh);
            this.parent.add(mesh);
        }
        mesh.visible = true;
    }
}

const BOARD = 0.32;

// Why: 架桥要十几秒（规则 5.5），要看得出铺到哪儿了：先有引桥和木架，钢梁从两岸往中间伸，桥板跟在后面铺，合龙以后才装桁架。
function siteGeometry(b: Crossing, laid: number): BufferGeometry {
    const m = new Builder();
    const reach = b.half - APPROACH;
    const steel = reach * Math.min(1, 1.6 * laid);
    const planks = reach * Math.min(1, Math.max(0, 1.6 * laid - 0.35));
    for (const sign of [-1, 1]) {
        landing(m, b, sign, false, false);
        if (steel > 0) {
            m.finish(0, 1, FINISH.metal);
            for (const v of [-0.8, -0.3, 0.3, 0.8]) m.paint(BEAM).block(sign * (reach - steel / 2), DECK - 0.275, b.width * v, steel, 0.18, 0.162);
        }
        m.finish(0, 1, FINISH.deck);
        for (let u = BOARD / 2; u < planks; u += BOARD) {
            m.paint(shade(PLANK, 0.74 + 0.3 * hash(Math.round(9 * u), sign + 67))).block(sign * (reach - u), DECK - 0.125, 0, BOARD - 0.03, 0.125, b.width * 2);
        }
        if (laid === 1) parapet(m, reach, sign * (b.width + 0.009), false);
    }
    falsework(m, reach, b.width);
    return m.build();
}

// Why: 施工、情报里的桥和塌下来的桥面用实体造型画。造型的零点在河床上，碎块落到河底时高度对得上。
export function bridgeModel(fallen: boolean): Model {
    return standing(bridgeGeometry(ruleSpan(0, 0, 0), fallen ? "span" : "whole"));
}

export const BRIDGE_STEPS = 8;

export function bridgeSite(step: number): Model {
    return standing(siteGeometry(ruleSpan(0, 0, 0), step / (BRIDGE_STEPS - 1)));
}

function standing(geometry: BufferGeometry): Model {
    geometry.translate(0, -LEVEL.river, 0);
    const finish = geometry.getAttribute("finish");
    for (let i = 0; i < finish.count; i++) {
        const kind = finish.getZ(i);
        const surface = kind === FINISH.metal ? P.dark : kind === FINISH.masonry ? P.concrete : P.crate;
        finish.setXYZ(i, surface.metal, surface.rough, 0);
    }
    return { pieces: [{ geometry, motion: "fixed", tint: "body", pivot: [0, 0, 0], rate: 0 }], height: 2.1, anchor: 1.2 };
}
