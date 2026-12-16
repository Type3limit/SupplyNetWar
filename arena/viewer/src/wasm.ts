interface Exports {
    memory: WebAssembly.Memory;
    snw_inbox(length: number): number;
    snw_outbox_ptr(): number;
    snw_outbox_len(): number;
    snw_open(): number;
    snw_scout(budget: number): number;
    snw_timeline(samplesFrom: number, feedFrom: number, hotspotsFrom: number): number;
    snw_seek(tick: number, perspective: number): number;
    snw_produce(maxFrames: number): number;
    snw_budget(megabytes: number): void;
}

export type ScoutCode = "running" | "done" | "failed";

export type Opened = { ok: true; scene: string } | { ok: false; error: string };

export class Engine {
    private readonly decoder = new TextDecoder();

    private constructor(private readonly exports: Exports) {}

    static async load(bytes: BufferSource): Promise<Engine> {
        const { instance } = await WebAssembly.instantiate(bytes, {});
        return new Engine(instance.exports as unknown as Exports);
    }

    private outbox(): Uint8Array {
        return new Uint8Array(this.exports.memory.buffer, this.exports.snw_outbox_ptr(), this.exports.snw_outbox_len());
    }

    private text(): string {
        return this.decoder.decode(this.outbox());
    }

    open(replay: Uint8Array): Opened {
        const pointer = this.exports.snw_inbox(replay.length);
        new Uint8Array(this.exports.memory.buffer, pointer, replay.length).set(replay);
        const code = this.exports.snw_open();
        const text = this.text();
        return code === 0 ? { ok: true, scene: text } : { ok: false, error: text };
    }

    scout(budgetTicks: number): ScoutCode {
        const code = this.exports.snw_scout(budgetTicks);
        return code === 0 ? "running" : code === 1 ? "done" : "failed";
    }

    timeline(samplesFrom: number, feedFrom: number, hotspotsFrom: number): string {
        this.exports.snw_timeline(samplesFrom, feedFrom, hotspotsFrom);
        return this.text();
    }

    seek(tick: number, perspective: number): boolean {
        return this.exports.snw_seek(tick, perspective) === 1;
    }

    produce(maxFrames: number): { count: number; buffer: ArrayBuffer } {
        const count = this.exports.snw_produce(maxFrames);
        return { count, buffer: this.outbox().slice().buffer };
    }

    budget(megabytes: number): void {
        this.exports.snw_budget(megabytes);
    }
}
