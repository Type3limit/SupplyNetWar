// 播放器放进站点页面时，和外层网页之间的消息。顶栏左边留给站点的入口；站点的抽屉和对话框盖住战场时，播放器收起自己的战况栏。
export type FromHost =
    // 站点的入口在顶栏左边占多宽。
    | { type: "layout"; width: number }
    // open 是有没有抽屉或对话框开着，width 是它在右侧盖住多宽，全图按剩下的部分取景。
    | { type: "cover"; open: boolean; width: number }
    | { type: "key"; code: string }
    | { type: "wake" };

export type ToHost =
    | { type: "hello" }
    | { type: "ready" }
    | { type: "idle"; idle: boolean }
    | { type: "dismiss" }
    | { type: "rematch" }
    | { type: "error" }
    | { type: "file"; file: File };

function sameOriginParent(): boolean {
    try {
        return window.parent !== window && window.parent.location.origin === location.origin;
    } catch {
        return false;
    }
}

// Why: 只认同源的外层网页，别的网站把播放器嵌进去时按单独打开处理。
export class Host {
    readonly embedded: boolean;

    constructor(wanted: boolean) {
        this.embedded = wanted && sameOriginParent();
    }

    tell(message: ToHost): void {
        if (this.embedded) window.parent.postMessage({ source: "snw-viewer", ...message }, location.origin);
    }

    listen(receive: (message: FromHost) => void): void {
        if (!this.embedded) return;
        window.addEventListener("message", (event: MessageEvent<FromHost & { target?: string }>) => {
            if (event.source === window.parent && event.origin === location.origin && event.data?.target === "snw-viewer") receive(event.data);
        });
        this.tell({ type: "hello" });
    }

    // Why: 全屏的是整个站点页面，站点的入口才留在画面上。
    get page(): Document {
        return this.embedded ? window.parent.document : document;
    }
}
