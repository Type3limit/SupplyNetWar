export type ToWorker =
    | { type: "open"; replay: ArrayBuffer; budgetMegabytes: number }
    | { type: "seek"; request: number; tick: number; perspective: number }
    | { type: "want"; upto: number };

export type FromWorker =
    | { type: "scene"; scene: string }
    | { type: "error"; message: string }
    | { type: "frames"; request: number; buffer: ArrayBuffer; ended: boolean }
    | { type: "timeline"; data: string };

export interface TimelineMarker {
    tick: number;
    kind: "battle" | "outage" | "core" | "eliminated";
    team: number;
    count: number;
    x: number;
    y: number;
}

export interface TeamSample {
    vp: number;
    worth: number;
    income: number;
    army: number;
    units: number;
    structures: number;
    powered: number;
}

export interface TimelineData {
    state: "running" | "done" | "failed";
    error: string | null;
    scouted: number;
    verified: number;
    keyframes: number;
    keyframe_bytes: number;
    samples_from: number;
    samples: { tick: number; teams: TeamSample[] }[];
    markers: TimelineMarker[];
    feed_from: number;
    feed: FeedItem[];
    hotspots_from: number;
    hotspots: Hotspot[];
}

export interface FeedItem {
    tick: number;
    kind: "built" | "destroyed" | "outage" | "battle" | "brownout" | "first_unit" | "lead" | "eliminated";
    player: number;
    team: number;
    subject: number;
    by: number;
    by_class: number;
    by_kind: number;
    other: number;
    count: number;
    losses: number[];
    at: [number, number] | null;
}

export interface Hotspot {
    tick: number;
    x: number;
    y: number;
    score: number;
}
