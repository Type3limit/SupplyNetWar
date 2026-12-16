import type { Scene } from "../scene.js";
import { GROUND, hash, noise, type Heights } from "./heights.js";
import type { Surface } from "./surface.js";

interface Village {
    x: number;
    z: number;
    seed: number;
}

export type Site = "apartment" | "cottage" | "house" | "barn" | "mill" | "silo" | "fence" | "hay" | "cart" | "logs" | "casks";

export interface Lot {
    x: number;
    z: number;
    yaw: number;
    size: number;
    site: Site;
}

export interface Rural {
    lots: Lot[];
    mask: Uint8Array;
    reserved: Uint8Array;
}

export function villages(scene: Scene, heights: Heights, surface: Surface): Village[] {
    const { side, kinds } = heights;
    if (scene.rules.structures.house && scene.map.houses) {
        return scene.map.houses.map(({ x, y }) => ({ x: x / scene.map.cell, z: y / scene.map.cell, seed: (y * side + x) / scene.map.cell }));
    }
    const points = [...scene.map.ores, ...scene.map.hubs];
    const list: Village[] = [];
    const seed = Math.floor((scene.map.ores[0]?.x ?? 0) / scene.map.cell) + scene.map.ford_cells.length * 11;
    const limit = Math.round(side * side / 4150);
    for (let i = 1; i <= limit * 36 && list.length < limit; i++) {
        const x = 20 + hash(i, seed + 1322) * (side - 40);
        const z = 20 + hash(i, seed + 1591) * (side - 40);
        const cell = Math.floor(z) * side + Math.floor(x);
        if (kinds[cell] !== GROUND.low || surface.shore[cell]! < 9 || surface.rock[cell]! < 8) continue;
        if (points.some(p => Math.hypot(x - p.x / scene.map.cell, z - p.y / scene.map.cell) < 15)) continue;
        if (list.some(p => Math.hypot(x - p.x, z - p.z) < 43)) continue;
        list.push({ x, z, seed: cell });
    }
    return list;
}

function street(v: Village, surface: Surface): number {
    let angle = 0;
    let best = -Infinity;
    for (let i = 0; i < 24; i++) {
        const t = (i + hash(v.seed, 184)) * Math.PI / 24;
        const c = Math.cos(t);
        const s = Math.sin(t);
        let score = 0;
        for (let r = -10; r <= 10; r++) {
            score += 3 - surface.distanceToRoad(v.x + c * r, v.z + s * r);
        }
        if (score <= best) continue;
        best = score;
        angle = t;
    }
    return angle;
}

function field(rural: Rural, heights: Heights, surface: Surface, x: number, z: number, angle: number,
    w: number, d: number, seed: number): void {
    const { side } = heights;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const r = Math.ceil(Math.hypot(w, d) + 2);
    const crop = 25 + Math.floor(hash(seed, 732) * 4) * 68 + 20 * hash(seed, 533);
    const axis = (angle + Math.PI + (hash(seed, 891) < 0.32 ? Math.PI * 0.5 : 0)) % Math.PI;
    const angleCode = Math.round(axis * 255 / Math.PI);
    const endZ = Math.min(2 * side, Math.ceil((z + r) * 2));
    const endX = Math.min(2 * side, Math.ceil((x + r) * 2));
    for (let j = Math.max(0, Math.floor((z - r) * 2)); j < endZ; j++) {
        const pz = (j + 0.5) * 0.5;
        for (let i = Math.max(0, Math.floor((x - r) * 2)); i < endX; i++) {
            const px = (i + 0.5) * 0.5;
            const u = (px - x) * c + (pz - z) * s;
            const v = (pz - z) * c - (px - x) * s;
            const offset = Math.min(w - Math.abs(u), d - Math.abs(v));
            if (offset < -0.87) continue;
            const k = (j >> 1) * side + (i >> 1);
            if (rural.reserved[k] || heights.kinds[k] !== GROUND.low || surface.shore[k]! < 3 || surface.rock[k]! < 3) continue;
            const border = offset + 0.51 * noise(px * 0.19, pz * 0.19) + 0.16 * noise(px, pz);
            const distance = surface.distanceToRoad(px, pz);
            const weight = Math.min(1, border * 1.44 + 0.33, 1.28 * (distance - 1.37));
            if (weight <= 0) continue;
            const at = 4 * (j * side * 2 + i);
            if (rural.mask[at + 1]! >= weight * 255) continue;
            rural.mask[at + 1] = Math.round(255 * weight);
            rural.mask[at + 2] = crop;
            rural.mask[at + 3] = angleCode;
        }
    }
}

function reserve(rural: Rural, side: number, x: number, z: number, radius: number): void {
    for (let j = Math.max(0, Math.floor(z - radius)); j < Math.min(side, z + radius); j++) {
        for (let i = Math.max(0, Math.floor(x - radius)); i < Math.min(side, x + radius); i++) {
            if ((i + 0.5 - x) ** 2 + (j + 0.5 - z) ** 2 <= radius ** 2) rural.reserved[j * side + i] = 1;
        }
    }
}

function yard(rural: Rural, heights: Heights, surface: Surface, home: Lot, key: number): void {
    const { x, z, size, yaw, site } = home;
    const c = Math.cos(yaw) * size;
    const s = Math.sin(yaw) * size;
    const side = hash(key, 241) > 0.5 ? 1 : -1;
    const place = (kind: Site, u: number, v: number, turn: number): void => {
        const px = x + u * c + v * s;
        const pz = z - u * s + v * c;
        const k = Math.floor(pz) * heights.side + Math.floor(px);
        if (heights.kinds[k] !== GROUND.low || surface.shore[k]! < 1.8 || surface.rock[k]! < 1.8) return;
        if (kind === "cart" && surface.distanceToRoad(px, pz) < 1.29) return;
        rural.lots.push({ site: kind, x: px, z: pz, yaw: yaw + turn, size });
        reserve(rural, heights.side, px, pz, kind === "cart" ? 1.61 : 0.98);
    };
    if (site === "barn" || site === "mill") {
        place("cart", side * (site === "mill" ? 2.24 : 1.88), 2.39, 0.38 * (hash(key, 613) - 0.5));
        if (site === "barn") place("casks", -side * 1.83, 2.01, -0.31);
    } else if (site === "house" || site === "cottage") {
        const w = site === "house" ? 2.27 : 1.94;
        const d = site === "house" ? 1.65 : 1.45;
        if (hash(key, 375) < 0.83) place("logs", side * (w + 0.347), 0.04, Math.PI / 2);
        if (hash(key, 388) < 0.67) place("casks", -side * (w - 0.52), d + 0.396, 0.19);
    }
}

function build(rural: Rural, heights: Heights, surface: Surface, town: Village, index: number, decorate: boolean): void {
    const { x, z, seed } = town;
    const angle = street(town, surface);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const main = index % 3 === 0;
    const small = index % 3 === 2;
    const length = main ? 8.6 : small ? 3.8 : 6.9;
    surface.lane(x - length * c, z - length * s, x + length * c, z + length * s);
    let count = 0;
    for (const sign of decorate ? [1, -1] : []) {
        let last: Site | undefined;
        const line = main ? 3 : 2;
        for (let slot = 0; slot < line; slot++) {
            const key = seed + sign * (slot + 1);
            if ((slot === 1 && small) || (hash(key, 666) < 0.21 && count > 1)) continue;
            const u = (slot - (line - 1) / 2) * 7.35 + (hash(key, 73) - 0.5) * 0.89;
            const v = sign * (4.36 + 0.94 * hash(key, 884));
            const px = x + u * c - v * s;
            const pz = z + v * c + u * s;
            const k = Math.floor(pz) * heights.side + Math.floor(px);
            if (rural.reserved[k] || surface.distanceToRoad(px, pz) < 2.6 || heights.kinds[k] !== GROUND.low ||
                Math.min(surface.rock[k]!, surface.shore[k]!) < 4.2) continue;
            const yaw = -angle + (sign > 0 ? Math.PI : 0) + 0.16 * (hash(key, 95) - 0.5);
            const size = 0.85 + hash(key, 685) * 0.22;
            const home: Site = hash(key, 108) > 0.56 ? "house" : "cottage";
            const block = index % 6 === 1 && (count < 2 || slot === 0);
            const site: Site = block ? "apartment" : count === 0 && main ? (index % 2 ? "silo" : "mill") : count === 1 ? "barn" :
                home === last ? (home === "house" ? "cottage" : "house") : home;
            last = site;
            const lot = { x: px, z: pz, yaw, size, site };
            rural.lots.push(lot);
            yard(rural, heights, surface, lot, key);
            reserve(rural, heights.side, px, pz, 3.55);
            surface.lane(x + u * c, z + u * s, px, pz);
            count++;
            if (block || site !== "barn" && hash(key, 378) < 0.47) continue;
            const fx = px - sign * s * 3.1;
            const fz = pz + sign * c * 3.1;
            const cell = Math.floor(fz) * heights.side + Math.floor(fx);
            if (Math.min(surface.rock[cell]!, surface.shore[cell]!, surface.distanceToRoad(fx, fz)) < 2.5) continue;
            rural.lots.push({ x: fx, z: fz, yaw: -angle, size, site: site === "barn" ? "hay" : "fence" });
        }
    }
    const skew = (hash(seed, 887) - 0.5) * 0.23;
    for (const sign of [-1, 1]) {
        const depth = 5.2 + 4.7 * hash(seed, sign + 617);
        const v = (9.28 + depth) * sign;
        const n = main ? 3 : small ? 1 : 2;
        let start = -n * 8.45 + 3.1 * (hash(seed, sign + 111) - 0.5);
        for (let slot = 0; slot < n; slot++) {
            const key = seed + sign * (slot + 573);
            const w = 5 + hash(key, 741) * 5.8;
            const u = start + w;
            const px = x + u * c - v * s;
            const pz = z + u * s + v * c;
            field(rural, heights, surface, px, pz, angle + skew, w, depth, key);
            start += 2 * w + 0.97 + hash(key, 442);
        }
    }
}

export function parcels(scene: Scene, heights: Heights, surface: Surface, towns: Village[]): Rural {
    const side = heights.side;
    const rural: Rural = { lots: [], mask: new Uint8Array(16 * side * side), reserved: new Uint8Array(side * side) };
    for (const point of [...scene.map.ores, ...scene.map.hubs]) {
        reserve(rural, side, point.x / scene.map.cell, point.y / scene.map.cell, 6.5);
    }
    for (const b of surface.bridges) {
        for (let u = -b.half; u <= b.half; u++) reserve(rural, side, b.x + u * b.dx, b.z + u * b.dz, b.width + 1.7);
    }
    towns.forEach((v, index) => build(rural, heights, surface, v, index, !scene.rules.structures.house));
    return rural;
}
