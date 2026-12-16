import { Mesh, type BufferGeometry } from "three";
import { APPROACH, BANK, DECK, DROP, deckLevel, type Crossing } from "./deck.js";
import type { GroundUniforms } from "./ground.js";
import { Builder, linear, shade } from "./kit.js";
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

function railing(m: Builder, crossing: Crossing, z: number, timber: boolean): void {
    const { half } = crossing;
    const reach = half - APPROACH;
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

function shoulder(m: Builder, b: Crossing, sign: number, timber: boolean): void {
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

export function bridgeGeometry(b: Crossing): BufferGeometry {
    const { half, width } = b;
    const m = new Builder();
    const reach = half - APPROACH;
    const timber = width < 1.7 || half < 4.54;
    m.finish(0, 1, FINISH.deck).paint(timber ? PLANK : shade(PLANK, 0.92));
    m.block(0, DECK - 0.125, 0, reach * 2, 0.125, width * 2);
    for (const sign of [-1, 1]) {
        const x = sign * reach;
        const a = Math.min(x, sign * half);
        const c = Math.max(x, sign * half);
        m.finish(0, 1, FINISH.deck).paint(PLANK);
        segment(m, a, c, deckLevel(b, a), deckLevel(b, c), 0, 2 * width, 0.128);
        m.finish(0, 1, FINISH.masonry).paint(STONE);
        segment(m, a, c, deckLevel(b, a) - 0.11, deckLevel(b, c) - 0.11, 0, 2 * width - 0.08, 0.9);
        pier(m, x, width, timber);
        railing(m, b, sign * (width + 0.009), timber);
        shoulder(m, b, sign, timber);
        apron(m, b, sign);
        m.finish(0, 1, FINISH.metal).paint(IRON).block(x, DECK - 0.02, 0, 0.084, 0.032, width * 2);
    }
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

export function bridges(crossings: readonly Crossing[], uniforms: GroundUniforms): Mesh[] {
    if (!crossings.length) return [];
    const material = weathered(uniforms, false, false);
    const depth = railDepth(uniforms);
    return crossings.map(b => {
        const mesh = new Mesh(bridgeGeometry(b), material);
        mesh.position.set(b.x, 0, b.z);
        mesh.rotation.y = -Math.atan2(b.dz, b.dx);
        mesh.customDepthMaterial = depth;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        return mesh;
    });
}
