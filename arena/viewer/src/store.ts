import { isStart } from "./frame.js";
import type { Frame } from "./schema.js";

export interface Mark {
    x: number;
    y: number;
    label?: string;
}

export interface Notes {
    memos: ReadonlyMap<number, string>;
    marks: ReadonlyMap<number, readonly Mark[]>;
}

export interface Stored {
    frame: Frame;
    notes: Notes;
    explored: Uint32Array;
}

interface NotesData {
    full: boolean;
    memos: [number, string][];
    marks: [number, Mark[]][];
}

const EMPTY: Notes = { memos: new Map(), marks: new Map() };
const decoder = new TextDecoder();

function applyNotes(previous: Notes, frame: Frame): Notes {
    if (frame.notes.rows === 0) {
        return previous;
    }
    const data = JSON.parse(decoder.decode(frame.notes.byte)) as NotesData;
    const memos = new Map(data.full ? [] : previous.memos);
    const marks = new Map(data.full ? [] : previous.marks);
    for (const [player, memo] of data.memos) {
        memos.set(player, memo);
    }
    for (const [player, list] of data.marks) {
        marks.set(player, list);
    }
    return { memos, marks };
}

export class FrameStore {
    private readonly frames = new Map<number, Stored>();
    private stream = -1;
    first = -1;
    last = -1;
    ended = false;

    clear(): void {
        this.frames.clear();
        this.stream = -1;
        this.first = -1;
        this.last = -1;
        this.ended = false;
    }

    add(frames: readonly Frame[], ended: boolean): void {
        for (const frame of frames) {
            if (isStart(frame)) {
                this.clear();
                this.stream = frame.stream;
                this.first = frame.tick;
            } else if (frame.stream !== this.stream || frame.tick !== this.last + 1) {
                continue;
            }
            const previous = this.frames.get(frame.tick - 1);
            this.frames.set(frame.tick, {
                frame,
                notes: applyNotes(previous?.notes ?? EMPTY, frame),
                explored: frame.explored.rows > 0 ? frame.explored.word : (previous?.explored ?? frame.explored.word),
            });
            this.last = frame.tick;
        }
        this.ended = this.ended || ended;
    }

    get(tick: number): Stored | undefined {
        return this.frames.get(tick);
    }

    has(tick: number): boolean {
        return this.frames.has(tick);
    }

    trim(before: number): void {
        while (this.first >= 0 && this.first < before && this.first < this.last) {
            this.frames.delete(this.first);
            this.first += 1;
        }
    }
}
