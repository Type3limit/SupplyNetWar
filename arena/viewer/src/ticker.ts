import type { FeedItem } from "./messages.js";
import type { Player } from "./player.js";
import type { Scene } from "./scene.js";
import { countAtOrBefore, element, feedColor, feedText, formatTime, swatch } from "./ui.js";

const ITEMS = 3;
const STAY_SECONDS = 6;
const FADE_SECONDS = 0.4;
// 建成时值得报一声的建筑，和被毁时值得报一声的建筑。
const MILESTONES = new Set(["airfield", "silo"]);
const LANDMARKS = new Set(["core", "hubstation", "factory", "depot", "bridge", ...MILESTONES]);

function worth(scene: Scene, item: FeedItem): boolean {
    const kind = scene.structure_kinds[item.subject] ?? "";
    if (item.kind === "built") return MILESTONES.has(kind);
    return item.kind !== "destroyed" || item.count > 0 || LANDMARKS.has(kind);
}

// 战场快讯：刚发生的几件大事在字幕旁边停留几秒，字幕正在说的那件不重复。
// Why: 和字幕一样只看显示时刻，暂停时停着，跳回来看到的相同；几秒按播放时的真实时间算，快进时不会一闪而过。
export class Ticker {
    private readonly rows = new Map<FeedItem, HTMLElement>();

    constructor(
        private readonly node: HTMLElement,
        private readonly scene: Scene,
    ) {}

    update(player: Player, told: FeedItem | undefined): void {
        const { node, rows } = this;
        const { story } = player.timeline;
        const { tempo } = player.clock;
        const now = tempo.seconds(player.time);
        const left = new Map<FeedItem, number>();
        for (let at = countAtOrBefore(story, Math.floor(player.time)) - 1; at >= 0 && left.size < ITEMS; at -= 1) {
            const item = story[at]!;
            const remaining = STAY_SECONDS - (now - tempo.seconds(item.tick));
            if (remaining <= 0) break;
            if (worth(this.scene, item) && item !== told) left.set(item, remaining);
        }
        for (const [item, row] of rows) {
            if (left.has(item)) continue;
            row.remove();
            rows.delete(item);
        }
        const shown = [...left].reverse().map(([item, remaining]) => {
            const row = rows.get(item) ?? this.row(item);
            row.style.opacity = String(Math.min(1, remaining / FADE_SECONDS));
            return row;
        });
        // Why: 已经在页面上的行不重新插入，进场动画才不会重放。
        shown.forEach((row, index) => {
            if (node.children[index] !== row) node.insertBefore(row, node.children[index] ?? null);
        });
    }

    private row(item: FeedItem): HTMLElement {
        const { scene } = this;
        const row = element("div", "", "item");
        row.append(element("span", formatTime(scene, item.tick), "when"), swatch(feedColor(scene, item), "swatch"), element("span", feedText(scene, item), "text"));
        this.rows.set(item, row);
        return row;
    }
}
