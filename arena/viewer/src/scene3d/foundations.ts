import { DataTexture, LinearFilter, RedFormat } from "three";
import { visibleTo, type View } from "../renderer.js";
import { pose, type Actors, type Pose, type Tints } from "./actors.js";
import { groundAt, type Heights } from "./heights.js";
import { coat, Maker, P, type Model } from "./parts.js";

function footing(round: boolean): Model {
    const m = new Maker();
    const base = coat(m.part("footing", "body", "fixed"), P.slab);
    if (round) {
        base.prism(0, -1, 0, 0.51, 0.475, 1, 8, Math.PI / 8);
    } else {
        base.slab(0, -1, 0, 0.977, 1, 0.977, 0.035);
    }
    return m.done(0, 0);
}

const SPAN: Record<string, number> = { relay: 0.713, depot: 0.83, outpost: 0.83, factory: 0.94, extractor: 0.85 };

export class Foundations {
    private readonly plinth = pose();
    readonly map: DataTexture;
    private readonly pixels: Uint8Array;
    private readonly previous: number[] = [];
    private readonly width: number;

    constructor(side: number) {
        this.width = side * 2;
        this.pixels = new Uint8Array(this.width * this.width);
        this.map = new DataTexture(this.pixels, this.width, this.width, RedFormat);
        this.map.minFilter = this.map.magFilter = LinearFilter;
        this.map.needsUpdate = true;
    }

    support(actors: Actors, heights: Heights, site: Pose, tints: Tints, kind: string, size: number): void {
        const width = (SPAN[kind] ?? 1) * size;
        const round = kind === "core" || kind === "turret" || kind === "battery" || kind === "hubstation";
        const { x, y, z } = site;
        const edge = width * (round ? 0.35 : 0.48);
        let bottom = y;
        for (let i = -1; i <= 1; i++) {
            for (let j = -1; j <= 1; j++) {
                if (i === 0 && j === 0) continue;
                const d = round && (i === 0 || j === 0) ? width * 0.46 : edge;
                bottom = Math.min(bottom, groundAt(heights, x + d * i, z + d * j));
            }
        }
        if (y - bottom < 0.016) return;
        const p = this.plinth;
        p.x = x;
        p.z = z;
        p.y = y + 0.006;
        p.width = width;
        p.rise = y - bottom + 0.36;
        actors.pool(round ? "foundation:octagon" : "foundation:square", () => footing(round), 32).add(p, tints);
    }

    update(view: View): void {
        const rows = view.next.structures;
        const { scene, perspective } = view;
        const { previous, pixels } = this;
        let changed = false;
        let count = 0;
        for (let i = 0; i < rows.rows; i++) {
            if (!visibleTo(rows.seen[i]!, rows.owner[i]!, scene, perspective)) continue;
            const id = rows.id[i]!;
            if (previous[count] !== id) changed = true;
            previous[count++] = id;
        }
        if (!changed && count === previous.length) return;
        previous.length = count;
        pixels.fill(0);
        const unit = 2 / scene.map.cell;
        for (let i = 0; i < rows.rows; i++) {
            if (!visibleTo(rows.seen[i]!, rows.owner[i]!, scene, perspective)) continue;
            const kind = scene.structure_kinds[rows.kind[i]!];
            if (kind === "tree" || kind === "house") continue;
            this.stamp(rows.x[i]! * unit, rows.y[i]! * unit, rows.half[i]! * unit, kind === "factory", kind === "relay");
        }
        this.map.needsUpdate = true;
    }

    private stamp(x: number, z: number, half: number, factory: boolean, relay: boolean): void {
        const { width, pixels } = this;
        const reach = half + 5;
        const endX = Math.min(width, Math.ceil(x + reach));
        const endZ = Math.min(width, Math.ceil(z + reach + (factory ? 3 : 0)));
        for (let j = Math.max(0, Math.floor(z - reach)); j < endZ; j++) {
            const dz = Math.abs(j + 0.5 - z - (factory ? 1.25 : 0));
            for (let i = Math.max(0, Math.floor(x - reach)); i < endX; i++) {
                const dx = Math.abs(i + 0.5 - x);
                const edge = factory ? Math.max(dx, dz - 1.25) : Math.max(dx, dz, (dx + dz) * 0.71);
                const fade = (edge - half + (relay ? 1 : -0.37)) * 0.245;
                const at = j * width + i;
                if (fade < 1) pixels[at] = Math.max(pixels[at]!, Math.round(255 * (1 - Math.max(0, fade))));
            }
        }
    }
}
