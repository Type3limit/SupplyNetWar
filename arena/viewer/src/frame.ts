import { CODES, type Frame, type Layout, type SectionName } from "./schema.js";

const SIZE = { u8: 1, u16: 2, u32: 4, i32: 4 } as const;

function column(buffer: ArrayBuffer, offset: number, type: keyof typeof SIZE, rows: number): Uint8Array | Uint16Array | Uint32Array | Int32Array {
    switch (type) {
        case "u8":
            return new Uint8Array(buffer, offset, rows);
        case "u16":
            return new Uint16Array(buffer, offset, rows);
        case "u32":
            return new Uint32Array(buffer, offset, rows);
        case "i32":
            return new Int32Array(buffer, offset, rows);
    }
}

export function decode(buffer: ArrayBuffer, layout: Layout): Frame[] {
    const frames: Frame[] = [];
    const counts = layout.header.length;
    let start = 0;
    while (start < buffer.byteLength) {
        const head = new Uint32Array(buffer, start, counts + layout.sections.length);
        const length = head[0]!;
        const frame: Record<string, unknown> = { tick: head[1], stream: head[2], flags: head[3] };
        let offset = start + head.length * 4;
        layout.sections.forEach((section, index) => {
            const rows = head[counts + index]!;
            const table: Record<string, unknown> = { rows };
            for (const info of section.columns) {
                table[info.name] = column(buffer, offset, info.type, rows);
                offset += Math.ceil((SIZE[info.type] * rows) / 4) * 4;
            }
            frame[section.name] = table;
        });
        if (offset - start !== length) {
            throw new Error(`第 ${frames.length + 1} 份画面数据长 ${length} 字节，按布局解出 ${offset - start} 字节`);
        }
        frames.push(frame as Frame);
        start += length;
    }
    return frames;
}

export function rows<S extends SectionName>(frame: Frame, section: S): number {
    return frame[section].rows;
}

export function isStart(frame: Frame): boolean {
    return (frame.flags & CODES.flag.start) !== 0;
}

export function isOver(frame: Frame): boolean {
    return (frame.flags & CODES.flag.over) !== 0;
}

export function bit(words: Uint32Array, wordsPerRow: number, i: number, j: number): boolean {
    const word = words[j * wordsPerRow * 2 + (i >>> 5)]!;
    return ((word >>> (i & 31)) & 1) === 1;
}

export function findIndex(ids: Uint32Array, count: number, id: number): number {
    let low = 0;
    let high = count - 1;
    while (low <= high) {
        const middle = (low + high) >>> 1;
        const value = ids[middle]!;
        if (value === id) {
            return middle;
        }
        if (value < id) {
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    return -1;
}
