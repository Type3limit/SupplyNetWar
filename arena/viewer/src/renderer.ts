import type { Camera, Lens } from "./camera.js";
import { bit } from "./frame.js";
import type { Motion } from "./interpolate.js";
import type { Scene } from "./scene.js";
import { CODES, type Frame } from "./schema.js";
import type { Notes } from "./store.js";

export interface Layers {
    supply: boolean;
    network: boolean;
}

export interface View {
    time: number;
    tick: number;
    alpha: number;
    previous: Frame | undefined;
    next: Frame;
    frame(tick: number): Frame | undefined;
    units: Motion;
    explored: Uint32Array;
    notes: Notes;
    camera: Camera;
    perspective: number;
    selected: number;
    layers: Layers;
    scene: Scene;
}

export function supplyRadius(view: View, index: number): number {
    const { scene, perspective } = view;
    const s = view.next.structures;
    if (!visibleTo(s.seen[index]!, s.owner[index]!, scene, perspective)) return 0;
    if (scene.structure_kinds[s.kind[index]!] === "supply_station") {
        if (perspective !== 0 && scene.teamOf.get(s.owner[index]!) !== perspective) return 0;
        const bonus = scene.upgrade_names?.[s.upgrade?.[index]! - 1] === "radius" ? scene.rules.tactics?.station_bonus ?? 0 : 0;
        return s.charge[index]! > 0 ? (scene.rules.engineering?.station_range ?? 0) + bonus : 0;
    }
    return (s.state[index]! & CODES.structure_state.working) !== 0 ? scene.rules.supply.range : 0;
}

// 第 row 枚导弹飞了多少秒。
export function airborneSeconds(view: View, row: number): number {
    const { rules, ticksPerSecond } = view.scene;
    return ((rules.strike?.flight_ms ?? 0) - view.next.strikes.left_ms[row]!) / 1000 - (1 - view.alpha) / ticksPerSecond;
}

export interface Pick {
    x: number;
    y: number;
    id: number;
}

export interface Renderer {
    mount(host: HTMLElement, scene: Scene): void;
    draw(view: View, frameTime: number): void;
    lens?(lens: Lens): void;
    pick(x: number, y: number): Pick;
    ground(camera: Camera, x: number, y: number): [number, number];
    project(camera: Camera, x: number, y: number): [number, number];
    // 从南往北斜着看，这一点不被山和树林挡住要抬到的俯角；2D 没有遮挡，不提供。
    tilt?(x: number, y: number): number;
    resize(width: number, height: number, ratio: number): void;
    dispose(): void;
}

export const QUALITIES = ["auto", "high", "medium", "low"] as const;

export type Quality = (typeof QUALITIES)[number];

export function isQuality(name: string): name is Quality {
    return (QUALITIES as readonly string[]).includes(name);
}

export interface RendererOptions {
    quality: Quality;
}

export const RENDERERS = {
    three: { label: "3D", module: "./renderers/three.js" },
    webgl: { label: "2D 俯视", module: "./renderers/webgl.js" },
    canvas: { label: "简图", module: "./renderers/canvas.js" },
} as const;

export type RendererName = keyof typeof RENDERERS;

export function isRendererName(name: string): name is RendererName {
    return Object.hasOwn(RENDERERS, name);
}

export async function loadRenderer(name: RendererName, options: RendererOptions, scene: Scene): Promise<Renderer> {
    const module = (await import(RENDERERS[name].module)) as { create(options: RendererOptions, scene: Scene): Renderer | Promise<Renderer> };
    return module.create(options, scene);
}

export function visibleTo(seen: number, owner: number, scene: Scene, perspective: number): boolean {
    if (perspective === 0) {
        return true;
    }
    return scene.teamOf.get(owner) === perspective || (seen & (1 << (perspective - 1))) !== 0;
}

export function visibleUnit(u: Frame["units"], i: number, scene: Scene, perspective: number): boolean {
    return u.order[i] !== CODES.order.sheltered && visibleTo(u.seen[i]!, u.owner[i]!, scene, perspective);
}

export function pointVisible(view: View, x: number, y: number): boolean {
    if (view.perspective === 0) {
        return true;
    }
    const cell = view.scene.map.cell;
    const side = view.scene.map.side;
    const i = Math.floor(x / cell);
    const j = Math.floor(y / cell);
    return i >= 0 && j >= 0 && i < side && j < side && bit(view.next.visible.word, view.scene.map.words_per_row, i, j);
}

// Why: 效果只由“显示时刻减去事件所在的 tick”决定，渲染器不保存动画状态；第 T 份画面里的开火和事件从显示时刻 T-1 开始（《引擎实现说明》8.5）。
export function eachRecent(view: View, durationTicks: number, visit: (frame: Frame, age: number) => void): void {
    const oldest = Math.floor(view.time - durationTicks);
    for (let tick = Math.max(oldest, 0); tick <= view.tick; tick += 1) {
        const frame = view.frame(tick);
        const age = view.time - (tick - 1);
        if (frame !== undefined && age >= 0 && age <= durationTicks) {
            visit(frame, age);
        }
    }
}

export function unitRadius(scene: Scene, kind: number): number {
    return scene.rules.units[scene.unit_kinds[kind]!]?.radius ?? 700;
}

// Why: 远景下建筑按固定像素画成图标，点选和悬停也按画出来的大小算，minimum 是渲染器给出的最小半径（世界坐标）。
export function pickAt(view: View, x: number, y: number, minimum: number): number {
    const scene = view.scene;
    const units = view.next.units;
    let best = 0;
    let bestDistance = Infinity;
    for (let index = 0; index < units.rows; index += 1) {
        if (!visibleUnit(units, index, scene, view.perspective)) {
            continue;
        }
        const distance = Math.hypot(view.units.x[index]! - x, view.units.y[index]! - y);
        if (distance < Math.max(unitRadius(scene, units.kind[index]!) * 1.6, minimum * 0.6) && distance < bestDistance) {
            best = units.id[index]!;
            bestDistance = distance;
        }
    }
    if (best !== 0) {
        return best;
    }
    const structures = view.next.structures;
    for (let index = 0; index < structures.rows; index += 1) {
        const half = Math.max(structures.half[index]!, minimum);
        const inside = Math.abs(structures.x[index]! - x) <= half && Math.abs(structures.y[index]! - y) <= half;
        if (inside && visibleTo(structures.seen[index]!, structures.owner[index]!, scene, view.perspective)) {
            return structures.id[index]!;
        }
    }
    return 0;
}
