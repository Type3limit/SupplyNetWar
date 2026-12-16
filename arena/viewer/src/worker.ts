import type { FromWorker, TimelineData, ToWorker } from "./messages.js";
import { Engine } from "./wasm.js";

interface Scope {
    postMessage(message: FromWorker, transfer?: Transferable[]): void;
    onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
}

const SLICE_MS = 12;
const FRAMES_PER_BATCH = 16;
const SCOUT_STEP_TICKS = 40;
const TIMELINE_EVERY_MS = 400;

const scope = self as unknown as Scope;
let engine: Engine | undefined;
let pending: { request: number; tick: number; perspective: number } | undefined;
let request = 0;
let want = -1;
let produced = -1;
let ended = false;
let scouting = true;
let samples = 0;
let feed = 0;
let hotspots = 0;
let timelineAt = 0;
let timelineFinal = false;
let scheduled = false;

function post(message: FromWorker, transfer: Transferable[]): void {
    scope.postMessage(message, transfer);
}

function schedule(): void {
    if (!scheduled && engine !== undefined) {
        scheduled = true;
        setTimeout(work, 0);
    }
}

function sendTimeline(active: Engine): void {
    const data = active.timeline(samples, feed, hotspots);
    const parsed = JSON.parse(data) as TimelineData;
    samples += parsed.samples.length;
    feed += parsed.feed.length;
    hotspots += parsed.hotspots.length;
    timelineAt = performance.now();
    post({ type: "timeline", data }, []);
}

function work(): void {
    scheduled = false;
    const active = engine;
    if (active === undefined) {
        return;
    }
    const deadline = performance.now() + SLICE_MS;
    if (pending !== undefined && active.seek(pending.tick, pending.perspective)) {
        request = pending.request;
        produced = pending.tick - 1;
        ended = false;
        pending = undefined;
    }
    while (pending === undefined && !ended && produced < want && performance.now() < deadline) {
        const asked = Math.min(want - produced, FRAMES_PER_BATCH);
        const { count, buffer } = active.produce(asked);
        produced += count;
        ended = count < asked;
        if (count > 0) {
            post({ type: "frames", request, buffer, ended }, [buffer]);
        }
    }
    while (scouting && performance.now() < deadline) {
        scouting = active.scout(SCOUT_STEP_TICKS) === "running";
    }
    const timelineDue = scouting ? performance.now() - timelineAt > TIMELINE_EVERY_MS : !timelineFinal;
    if (timelineDue) {
        sendTimeline(active);
        timelineFinal = !scouting;
    }
    if (scouting || pending !== undefined || (!ended && produced < want)) {
        schedule();
    }
}

async function open(replay: ArrayBuffer, budgetMegabytes: number): Promise<void> {
    const response = await fetch(new URL("./snw_viewer.wasm", import.meta.url));
    engine = await Engine.load(await response.arrayBuffer());
    const opened = engine.open(new Uint8Array(replay));
    if (!opened.ok) {
        engine = undefined;
        post({ type: "error", message: opened.error }, []);
        return;
    }
    engine.budget(budgetMegabytes);
    post({ type: "scene", scene: opened.scene }, []);
    schedule();
}

scope.onmessage = (event) => {
    const message = event.data;
    switch (message.type) {
        case "open":
            open(message.replay, message.budgetMegabytes).catch((error: unknown) => post({ type: "error", message: String(error) }, []));
            return;
        case "seek":
            pending = { request: message.request, tick: message.tick, perspective: message.perspective };
            break;
        case "want":
            want = message.upto;
            break;
    }
    schedule();
};
