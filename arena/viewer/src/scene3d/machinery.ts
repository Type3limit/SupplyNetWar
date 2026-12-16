import type { View } from "../renderer.js";
import { findIndex } from "../frame.js";
import { CODES } from "../schema.js";
import { hash } from "./heights.js";

const TAU = Math.PI * 2;

function ease(x: number): number {
    const u = Math.min(1, Math.max(0, x));
    return u * u * (3 - 2 * u);
}

function prior(view: View, index: number, id: number): number {
    const rows = view.frame(view.tick - index)?.structures;
    return rows ? findIndex(rows.id, rows.rows, id) : -1;
}

function doors(view: View, index: number, id: number): number {
    const s = view.next.structures;
    let opening = 0;
    if (s.training[index] !== CODES.no_training) {
        const i = prior(view, 1, id);
        const end = s.training_progress[index]!;
        const start = i < 0 ? end : view.previous?.structures.training_progress[i] ?? end;
        const value = start > end ? end : start + (end - start) * view.alpha;
        opening = ease((value - 772) / 146);
    }
    if (opening || s.training_progress[index]! > 440) return opening;
    for (let step = 1; step <= 28; step++) {
        const i = prior(view, step, id);
        if (i < 0) break;
        const p = view.frame(view.tick - step)!.structures.training_progress[i]!;
        if (p > 910) return 1 - ease((step + view.alpha - 9) / 19);
    }
    return 0;
}

export class Machinery {
    spin = 0;
    sweep = 0;
    fan = 0;
    lift = 0;
    stroke = 0;
    opening = 0;
    welding = 0;
    private lead = 0;

    gate(bay: number): number {
        const p = this.opening;
        return p + bay * this.lead * p * (1 - p);
    }

    pallet(bay: number): number {
        return ease((this.gate(bay) - 0.58) / 0.42);
    }

    update(view: View, index: number, kind: string, powered: boolean): void {
        const rows = view.next.structures;
        const id = rows.id[index]!;
        const active = powered && (rows.state[index]! & CODES.structure_state.working) !== 0;
        const training = rows.training[index] !== CODES.no_training;
        const seed = hash(id, 23);
        const phase = seed * TAU;
        const time = view.time / view.scene.ticksPerSecond;
        let run = active ? 1 : 0;
        let reference = time;
        for (let n = 1; n < 14; n++) {
            const i = prior(view, n, id);
            if (i < 0) break;
            const working = (view.frame(view.tick - n)!.structures.state[i]! & CODES.structure_state.working) !== 0;
            if (working === active) continue;
            const delta = n - 1 + view.alpha;
            run = active ? ease(delta / 13) : 1 - ease(delta / 13);
            reference = time + (6.5 - delta) / view.scene.ticksPerSecond;
            break;
        }
        const speed = 0.92 + 0.15 * hash(id, 26);
        const clock = time * speed;
        const track = (1 - Math.cos(clock * 0.974 + phase)) * 0.5;
        this.lift = ease(track * 1.69 - 0.343) * run;
        this.stroke = 0.5 + 0.5 * Math.sin(4.29 * clock + phase) * run;
        this.sweep = phase + run * 2.23 * (ease(1.61 * track - 0.33) - 0.5);
        this.opening = kind === "factory" ? doors(view, index, id) : 0;
        this.lead = (seed < 0.5 ? -1 : 1) * (0.47 + 0.32 * hash(id, 52));
        this.welding = 0;
        if (training && active) {
            const work = Math.max(0, Math.sin(time * 5.68 + phase));
            this.welding = (1 - this.opening) * work * (0.62 + 0.38 * Math.sin(time * 41 + phase));
        }
        this.fan = this.turn(clock, reference * speed, 7.83, phase, run);
        this.spin = this.turn(clock, reference * speed, 2.4, phase, run);
    }

    private turn(clock: number, reference: number, speed: number, phase: number, factor: number): number {
        if (factor === 1) return phase + clock * speed;
        const rest = TAU * Math.round(reference * speed / TAU);
        return phase + (clock * speed - rest) * factor;
    }
}
