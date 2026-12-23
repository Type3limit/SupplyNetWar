import type { FeedItem, Highlight, Hotspot, TeamSample, TimelineData, TimelineMarker } from "./messages.js";

export interface TimelineState {
    samples: { tick: number; teams: TeamSample[] }[];
    markers: TimelineMarker[];
    feed: FeedItem[];
    story: FeedItem[];
    hotspots: Hotspot[];
    highlights: Highlight[];
    scouted: number;
    state: TimelineData["state"];
    error: string | null;
    verified: number;
    keyframes: number;
    keyframeBytes: number;
}

export function emptyTimeline(): TimelineState {
    return { samples: [], markers: [], feed: [], story: [], hotspots: [], highlights: [], scouted: 0, state: "running", error: null, verified: 0, keyframes: 0, keyframeBytes: 0 };
}

// Why: 交战打完才记进事件流，追加的顺序不一定按时刻；按下标续传用原顺序，显示用按时刻排好的副本。
export function mergeTimeline(state: TimelineState, data: TimelineData): TimelineState {
    const feed = state.feed.slice(0, data.feed_from).concat(data.feed);
    return {
        samples: state.samples.slice(0, data.samples_from).concat(data.samples),
        markers: data.markers,
        feed,
        story: data.feed.length === 0 ? state.story : [...feed].sort((a, b) => a.tick - b.tick),
        hotspots: state.hotspots.slice(0, data.hotspots_from).concat(data.hotspots),
        highlights: data.highlights,
        scouted: data.scouted,
        state: data.state,
        error: data.error,
        verified: data.verified,
        keyframes: data.keyframes,
        keyframeBytes: data.keyframe_bytes,
    };
}
