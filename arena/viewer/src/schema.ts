export const SCHEMA = {
    players: { id: "u8", team: "u8", state: "u8", energy: "u32", income: "u32", pop: "u32" },
    teams: { id: "u8", vp: "u32", worth: "u32" },
    ores: { reserve: "u32", seen: "u32" },
    units: {
        id: "u32",
        kind: "u8",
        owner: "u8",
        state: "u16",
        x: "i32",
        y: "i32",
        dir_x: "i32",
        dir_y: "i32",
        hp: "u32",
        hp_max: "u32",
        rations: "u32",
        rations_max: "u32",
        cargo: "u32",
        fired_at: "u32",
        order: "u8",
        order_x: "i32",
        order_y: "i32",
        seen: "u32",
    },
    structures: {
        id: "u32",
        kind: "u8",
        owner: "u8",
        state: "u16",
        x: "i32",
        y: "i32",
        half: "i32",
        hp: "u32",
        hp_max: "u32",
        progress: "u16",
        power: "u8",
        training: "u8",
        training_progress: "u16",
        charge: "u32",
        fired_at: "u32",
        aim_x: "i32",
        aim_y: "i32",
        toward: "u32",
        cut: "u16",
        seen: "u32",
    },
    links: { a: "u32", b: "u32", ax: "i32", ay: "i32", bx: "i32", by: "i32" },
    shots: { shooter: "u32", target: "u32", class: "u8", kind: "u8", owner: "u8", from_x: "i32", from_y: "i32", to_x: "i32", to_y: "i32" },
    events: { what: "u8", class: "u8", kind: "u8", owner: "u8", id: "u32", x: "i32", y: "i32", value: "u32" },
    ghosts: { id: "u32", kind: "u8", owner: "u8", built: "u8", x: "i32", y: "i32", hp: "u32", hp_max: "u32" },
    visible: { word: "u32" },
    explored: { word: "u32" },
    notes: { byte: "u8" },
} as const;

export const CODES = {
    class: { unit: 0, structure: 1 },
    no_training: 255,
    flag: { start: 1, over: 2 },
    what: { appeared: 1, vanished: 2, completed: 3, captured: 4, power: 5 },
    unit_state: { moving: 1, fired: 2, starved: 4, passive: 8, hold: 16, queued: 32 },
    structure_state: { built: 1, fired: 2, working: 4, rebooting: 8, waiting: 16, aiming: 32, alert: 64 },
    player_state: { brownout: 1, core_alive: 2, eliminated: 4 },
    order: { none: 0, move: 1, attack_move: 2, patrol: 3, attack: 4, follow: 5, hold: 6, capture: 7, garrison: 8, sheltered: 9, clear: 10 },
} as const;

export const FORMAT = 1;

type ColumnType = "u8" | "u16" | "u32" | "i32";
type ArrayOf<T> = T extends "u8" ? Uint8Array : T extends "u16" ? Uint16Array : T extends "u32" ? Uint32Array : T extends "i32" ? Int32Array : never;

export type SectionName = keyof typeof SCHEMA;
export type Section<S extends SectionName> = { rows: number } & { readonly [C in keyof (typeof SCHEMA)[S]]: ArrayOf<(typeof SCHEMA)[S][C]> };

export type Frame = {
    tick: number;
    stream: number;
    flags: number;
} & { [S in SectionName]: Section<S> };

export interface ColumnInfo {
    name: string;
    type: ColumnType;
}

export interface SectionInfo {
    name: string;
    columns: ColumnInfo[];
}

export interface Layout {
    header: string[];
    sections: SectionInfo[];
}

export function checkLayout(layout: Layout): void {
    for (const [name, columns] of Object.entries(SCHEMA)) {
        const section = layout.sections.find((candidate) => candidate.name === name);
        if (section === undefined) {
            throw new Error(`画面数据缺少 ${name} 段`);
        }
        for (const [column, type] of Object.entries(columns)) {
            const found = section.columns.find((candidate) => candidate.name === column);
            if (found?.type !== type) {
                throw new Error(`画面数据 ${name}.${column} 应为 ${type}，实际为 ${found?.type ?? "缺失"}`);
            }
        }
    }
    const header = ["length", "tick", "stream", "flags"];
    if (header.some((name, index) => layout.header[index] !== name)) {
        throw new Error(`画面数据的帧头应为 ${header.join("、")}`);
    }
}

export function checkCodes(codes: unknown, expected: unknown, path: string): void {
    if (typeof expected !== "object" || expected === null) {
        if (codes !== expected) {
            throw new Error(`${path} 应为 ${String(expected)}，实际为 ${String(codes)}`);
        }
        return;
    }
    if (typeof codes !== "object" || codes === null) {
        throw new Error(`${path} 缺失`);
    }
    for (const [key, value] of Object.entries(expected)) {
        checkCodes((codes as Record<string, unknown>)[key], value, `${path}.${key}`);
    }
}
