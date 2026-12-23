import type { BufferGeometry } from "three";
import type { Fragment } from "./ruins.js";
import { Builder, linear, type Rgb } from "./kit.js";

export type Tint = "body" | "team" | "light";
export type Motion = "fixed" | "aim" | "recoil" | "spin" | "fill" | "torso" | "head" | "hands" | "shoulder" | "elbow" | "fingers" | "thigh" | "shin" | "foot" | "roll" | "track" | "flex" | "rotor" | "sweep" | "lift" | "stroke" | "door" | "dock";

interface Part {
    geometry: BufferGeometry;
    tint: Tint;
    pivot: readonly [number, number, number];
    rate: number;
}

export type BrokenPiece = Part & { motion: "fall"; fragment: Fragment };
export type Piece = (Part & { motion: Motion }) | BrokenPiece;

export interface Model {
    pieces: Piece[];
    height: number;
    anchor: number;
    muzzle?: readonly [number, number];
}

interface Paint {
    rgb: Rgb;
    metal: number;
    rough: number;
}

function paint(hex: number, metal: number, rough: number): Paint {
    return { rgb: linear(hex), metal, rough };
}

// Why: 每种材料一组颜色、金属度和粗糙度：钢件反光，混凝土和橡胶不反光，玻璃很光滑；队伍颜色的部件是浅灰的油漆，实例颜色乘上去。
export const P = {
    concrete: paint(0x8a857b, 0, 0.92),
    slab: paint(0x6c6862, 0, 0.9),
    steel: paint(0x868d96, 0.85, 0.42),
    gunmetal: paint(0x5d646d, 0.8, 0.44),
    dark: paint(0x30353c, 0.6, 0.55),
    rubber: paint(0x1c1f22, 0, 0.92),
    glass: paint(0x1a3044, 0.3, 0.08),
    hazard: paint(0xd6a13c, 0.1, 0.6),
    crate: paint(0x8a6a42, 0, 0.85),
    canvas: paint(0x66674c, 0, 0.95),
    sack: paint(0x8d7c5c, 0, 0.95),
    earth: paint(0x54432f, 0, 1),
    olive: paint(0x4f5641, 0.25, 0.62),
    armor: paint(0x59604b, 0.3, 0.62),
    plate: paint(0x3d4338, 0.3, 0.66),
    skin: paint(0xb3896a, 0, 0.7),
    pale: paint(0xaea692, 0.07, 0.65),
    black: paint(0x242626, 0.12, 0.55),
    loop: paint(0x6a634d, 0.04, 0.72),
    rim: paint(0x797157, 0.23, 0.59),
    enamel: paint(0xb33f23, 0.34, 0.47),
    amber: paint(0xf0a43c, 0.26, 0.38),
    cloth: paint(0x515743, 0, 0.79),
    webbing: paint(0x3b4030, 0.02, 0.73),
    leather: paint(0x392e24, 0.05, 0.72),
    trim: paint(0x97937a, 0.04, 0.67),
    ceramic: paint(0xd9d6cf, 0.05, 0.3),
    copper: paint(0xb8794a, 0.9, 0.35),
    team: { rgb: [0.8, 0.8, 0.8] as Rgb, metal: 0.3, rough: 0.5 },
    white: { rgb: [1, 1, 1] as Rgb, metal: 0, rough: 1 },
} as const;

export function coat(builder: Builder, color: Paint): Builder {
    const fabric = color === P.cloth ? 1 : color === P.canvas || color === P.webbing ? 0.4 : color === P.sack ? 0.12 : 0;
    return builder.paint(color.rgb).finish(color.metal, color.rough, fabric);
}

const ORIGIN = [0, 0, 0] as const;

export class Maker {
    private readonly parts = new Map<string, { builder: Builder; tint: Tint; motion: Motion; pivot: readonly [number, number, number]; rate: number }>();

    part(name: string, tint: Tint, motion: Motion): Builder {
        return this.joint(name, tint, motion, ORIGIN, 0);
    }

    joint(name: string, tint: Tint, motion: Motion, pivot: readonly [number, number, number], rate: number): Builder {
        const existing = this.parts.get(name);
        if (existing !== undefined) {
            return existing.builder;
        }
        const builder = coat(new Builder(), tint === "body" ? P.gunmetal : tint === "team" ? P.team : P.white);
        this.parts.set(name, { builder, tint, motion, pivot, rate });
        return builder;
    }

    done(height: number, anchor: number): Model {
        const pieces: Piece[] = [];
        for (const { builder, tint, motion, pivot, rate } of this.parts.values()) {
            if (!builder.empty()) {
                pieces.push({ geometry: builder.build(), tint, motion, pivot, rate });
            }
        }
        return { pieces, height, anchor };
    }
}

// 四条腿的塔架，braces 是横撑所在的高度。
export function tower(builder: Builder, base: number, top: number, y0: number, y1: number, thickness: number, braces: readonly number[]): void {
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

export function armed(model: Model, reach: number, height: number): Model {
    return { ...model, muzzle: [reach, height] };
}
