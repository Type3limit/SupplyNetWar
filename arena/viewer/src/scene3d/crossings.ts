import type { Scene } from "../scene.js";
import { bedAt, GROUND, type Heights } from "./heights.js";
import { APPROACH, deckLevel, ruleSpan, type Crossing } from "./deck.js";

function fords(heights: Heights): number[][] {
    const { side, kinds } = heights;
    const seen = new Uint8Array(kinds.length);
    const groups: number[][] = [];
    for (let k = 0; k < kinds.length; k++) {
        if (kinds[k] !== GROUND.ford || seen[k]) continue;
        const queue = [k];
        seen[k] = 1;
        for (const cell of queue) {
            for (const next of [cell - side, cell + side, cell - 1, cell + 1]) {
                if (kinds[next] !== GROUND.ford || seen[next] || Math.abs(next % side - cell % side) > 1) continue;
                seen[next] = 1;
                queue.push(next);
            }
        }
        groups.push(queue);
    }
    return groups;
}

function fits(heights: Heights, b: Crossing): boolean {
    const { side, kinds } = heights;
    const { x, z, dx, dz, half, width } = b;
    const at = (u: number): number => kinds[Math.floor(z + u * dz) * side + Math.floor(x + u * dx)]!;
    if (at(0) !== GROUND.ford || at(-half) !== GROUND.low || at(half) !== GROUND.low) return false;
    const axisX = half * Math.abs(dx) + 0.5;
    const axisZ = half * Math.abs(dz) + 0.5;
    const boundX = axisX + width * Math.abs(dz);
    const boundZ = axisZ + width * Math.abs(dx);
    const radius = (Math.abs(dx) + Math.abs(dz)) * 0.5;
    for (let j = Math.ceil(z - 0.5 - boundZ); j <= z - 0.5 + boundZ; j++) {
        for (let i = Math.ceil(x - 0.5 - boundX); i <= x - 0.5 + boundX; i++) {
            const t = kinds[j * side + i];
            if (t === GROUND.low || t === GROUND.ford) continue;
            const u = i + 0.5 - x;
            const v = j + 0.5 - z;
            if (Math.abs(dx * u + dz * v) >= half + radius) continue;
            const lateral = Math.abs(dx * v - dz * u);
            if (lateral >= width + radius) continue;
            if (t !== GROUND.river) return false;
            if (lateral <= radius && Math.abs(u) <= axisX && Math.abs(v) <= axisZ) return false;
        }
    }
    const points = Math.ceil(half * 12);
    for (let k = 0; k <= points; k++) {
        const u = half * (2 * k / points - 1);
        const px = x + dx * u;
        const pz = z + dz * u;
        const high = Math.max(bedAt(heights, px - dz * width, pz + dx * width), bedAt(heights, px + dz * width, pz - dx * width));
        if (high > deckLevel(b, u) + 0.025) return false;
    }
    return true;
}

function widen(heights: Heights, span: Crossing, radius: number): Crossing {
    const { x, z, dx, dz, width } = span;
    const limit = Math.min(2.94, 1.03 + 0.55 * radius);
    let best = span;
    for (let step = 1; step <= Math.floor((limit - width) * 8); step++) {
        const extra = step * 0.125;
        const drift = Math.min(0.75, limit - width - extra);
        const current = best;
        for (let i = 0; i <= 2 * Math.min(step, Math.floor(8 * drift)); i++) {
            const offset = Math.ceil(i / 2) * 0.125 * (i % 2 ? 1 : -1);
            const test = { ...span, x: x - dz * offset, z: z + dx * offset, width: width + extra };
            if (!fits(heights, test)) continue;
            best = test;
            break;
        }
        if (best === current) break;
    }
    return best;
}

function span(heights: Heights, cells: number[]): Crossing | undefined {
    const { side, kinds } = heights;
    if (cells.length < 6 || cells.length > 88) return undefined;
    let cx = 0;
    let cz = 0;
    for (const k of cells) {
        cx += k % side + 0.5;
        cz += Math.floor(k / side) + 0.5;
    }
    cx /= cells.length;
    cz /= cells.length;
    if (Math.min(cx, cz, side - cx, side - cz) < 10) return undefined;
    let best: Crossing | undefined;
    let score = Infinity;
    const radius = Math.sqrt(cells.length / Math.PI);
    for (let i = -18; i < 18; i++) {
        const dx = Math.cos(Math.PI * i / 36);
        const dz = Math.sin(Math.PI * i / 36);
        for (let j = -6; j <= 6; j++) {
            const shift = j * 0.25;
            const x = cx - dz * shift;
            const z = cz + dx * shift;
            const kind = (u: number, v: number): number =>
                kinds[Math.floor(z + dz * u + dx * v) * side + Math.floor(x + dx * u - dz * v)]!;
            if (kind(0, 0) !== GROUND.ford) continue;
            const bank = (direction: number): number => {
                for (let r = 0.125; r < 6.75; r += 0.125) {
                    const at = kind(r * direction, 0);
                    if (at === GROUND.low) return r;
                    if (at !== GROUND.ford) break;
                }
                return 0;
            };
            const left = bank(-1);
            const right = bank(1);
            if (Math.min(left, right) < radius * 0.42 || left + right < radius * 1.23) continue;
            const end = Math.max(left, right);
            const start = -left;
            if (end + APPROACH > 8.6) continue;
            const middle = (right - left) / 2;
            const half = (right + left) / 2 + APPROACH;
            for (let width = Math.min(2.3, 1.04 + radius * 0.34); width >= 1.28; width -= 0.18) {
                let penalty = 0;
                let flanks = 0;
                for (let k = 0; k <= 40 && penalty < 100; k++) {
                    const u = middle + half * (k / 20 - 1);
                    const endDistance = half - Math.abs(u - middle);
                    for (let v = -4; v <= 4; v++) {
                        const t = kind(u, width * v / 4);
                        if (t > GROUND.river || t === GROUND.high || t === GROUND.ramp ||
                            (endDistance < 0.36 && Math.abs(v) <= 2 && t !== GROUND.low) ||
                            (v === 0 && t === GROUND.river)) {
                            penalty = 100;
                            break;
                        }
                        if (t === GROUND.river) penalty += 0.095;
                        if (t !== GROUND.low && endDistance < 1.28) penalty += 0.16;
                    }
                    if (u < start || u > right) continue;
                    for (const sign of [-1, 1]) {
                        const outside = kind(u, (radius + 1.7) * sign);
                        if (outside === GROUND.river) flanks++;
                    }
                }
                if (penalty >= 100 || flanks < 9) continue;
                const cost = penalty + Math.abs(shift) * 1.6 + Math.abs(middle) * 0.87 + half * 0.47 - 4.4 * width - 0.045 * flanks;
                if (cost < score) {
                    const candidate = { x: x + dx * middle, z: z + dz * middle, dx, dz, half, width };
                    if (!fits(heights, candidate)) continue;
                    score = cost;
                    best = candidate;
                }
            }
        }
    }
    return best && widen(heights, best, radius);
}

// Why: 规则里有桥时只画规则里的桥，画面上能过车的地方和对局里一致；没有桥的旧规则在浅滩上架装饰用的桥。
export function crossings(scene: Scene, heights: Heights): Crossing[] {
    if (scene.rules.map.bridges !== undefined) return scene.map.bridges.map(({ x, y, deck }) => ruleSpan(x / scene.map.cell, y / scene.map.cell, deck));
    const groups = fords(heights);
    const spans: Crossing[] = [];
    const limit = Math.ceil(groups.length * 0.5);
    const points = [...scene.map.ores, ...scene.map.hubs];
    const center = heights.side / 2;
    const distance = (b: Crossing): number => Math.hypot(b.x - center, b.z - center);
    const candidates = groups.map(g => span(heights, g)).filter(b => b !== undefined).sort((a, b) => distance(a) - distance(b));
    for (const b of candidates) {
        if (spans.length >= limit) break;
        const reach = Math.hypot(b.half, b.width);
        if (spans.some(c => Math.hypot(c.x - b.x, c.z - b.z) < reach + c.half + 3)) continue;
        if (points.some(p => Math.hypot(p.x / scene.map.cell - b.x, p.y / scene.map.cell - b.z) < reach + 3.5)) continue;
        spans.push(b);
    }
    return spans;
}
