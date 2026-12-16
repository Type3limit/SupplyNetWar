import { pointVisible, visibleTo, type View } from "../renderer.js";
import type { Scene } from "../scene.js";
import { CODES, type Frame } from "../schema.js";
import type { Impulses } from "./behavior.js";

export const REST_TICKS = 104;
export const SHOT_FLIGHT_TICKS = 2;
export const ARC_FLIGHT_TICKS = 4;
export const ARCS = new Set(["siege", "battery"]);

function flightOf(scene: Scene, structure: boolean, kind: number): number {
    const kinds = structure ? scene.structure_kinds : scene.unit_kinds;
    return ARCS.has(kinds[kind] ?? "") ? ARC_FLIGHT_TICKS : SHOT_FLIGHT_TICKS;
}

// Why: 被打死的单位留到最后一发弹丸落地再爆炸，弹道和爆炸的先后对得上。
export function killFlight(scene: Scene, frame: Frame, id: number): number {
    const shots = frame.shots;
    let flight = 0;
    for (let index = 0; index < shots.rows; index += 1) {
        if (shots.target[index] === id) {
            flight = Math.max(flight, flightOf(scene, shots.class[index] === CODES.class.structure, shots.kind[index]!));
        }
    }
    return flight;
}

function witness(frame: Frame, row: number, view: View): number {
    const { events, units } = frame;
    const { scene, perspective } = view;
    const team = scene.teamOf.get(events.owner[row]!);
    let best = 0;
    let distance = (4.52 * scene.map.cell) ** 2;
    for (let i = 0; i < units.rows; i++) {
        if (scene.unit_kinds[units.kind[i]!] !== "infantry") continue;
        const owner = units.owner[i]!;
        if (scene.teamOf.get(owner) !== team || !visibleTo(units.seen[i]!, owner, scene, perspective)) continue;
        const r2 = (events.x[row]! - units.x[i]!) ** 2 + (events.y[row]! - units.y[i]!) ** 2;
        if (r2 >= distance) continue;
        distance = r2;
        best = units.id[i]!;
    }
    return best;
}

export function collectReactions(impulses: Impulses, frame: Frame, view: View, age: number): void {
    const { scene } = view;
    const { cell } = scene.map;
    const { events, shots } = frame;
    for (let i = 0; i < events.rows; i++) {
        if (events.what[i] !== CODES.what.vanished || !pointVisible(view, events.x[i]!, events.y[i]!)) continue;
        const after = (age - killFlight(scene, frame, events.id[i]!)) / scene.ticksPerSecond;
        const small = events.class[i] === CODES.class.unit && scene.unit_kinds[events.kind[i]!] === "infantry";
        impulses.add(events.x[i]! / cell, events.y[i]! / cell, after, small ? 0.43 : events.class[i] === CODES.class.structure && events.value[i] === 0 ? 0.64 : 1, events.id[i]!, 0);
        if (small && after > 0.1 && after < 1.9) {
            const observer = witness(frame, i, view);
            if (observer) impulses.notice(observer, events.id[i]!, events.x[i]! / cell, events.y[i]! / cell, after);
        }
    }
    for (let i = 0; i < shots.rows; i++) {
        if (pointVisible(view, shots.from_x[i]!, shots.from_y[i]!)) impulses.action(shots.shooter[i]!, age / scene.ticksPerSecond);
        if (!pointVisible(view, shots.to_x[i]!, shots.to_y[i]!)) continue;
        const structure = shots.class[i] === CODES.class.structure;
        const flight = flightOf(scene, structure, shots.kind[i]!);
        const after = (age - flight) / scene.ticksPerSecond;
        const large = flight === ARC_FLIGHT_TICKS;
        const incoming = pointVisible(view, shots.from_x[i]!, shots.from_y[i]!)
            ? Math.atan2(shots.to_y[i]! - shots.from_y[i]!, shots.to_x[i]! - shots.from_x[i]!) : 0;
        impulses.add(shots.to_x[i]! / cell, shots.to_y[i]! / cell, after, large ? 0.91 : structure ? 0.44 : 0.24, shots.target[i]!, incoming);
    }
}
