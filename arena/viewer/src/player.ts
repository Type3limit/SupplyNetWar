import { CINEMA_ELEVATION, clampCamera, toScreen, toWorld, zoomAt, type Camera, type Lens, type Shot } from "./camera.js";
import { Clock } from "./clock.js";
import { Director } from "./director.js";
import { decode, findIndex } from "./frame.js";
import { emptyMotion, interpolateUnits, type Motion } from "./interpolate.js";
import type { FromWorker, TimelineData, ToWorker } from "./messages.js";
import { loadRenderer, visibleTo, type Layers, type Renderer, type RendererName, type RendererOptions, type View } from "./renderer.js";
import type { Scene } from "./scene.js";
import type { Frame } from "./schema.js";
import { FrameStore } from "./store.js";
import { emptyTimeline, mergeTimeline, type TimelineState } from "./timeline.js";

const HISTORY_TICKS = 160;
const MIN_LOOKAHEAD_TICKS = 40;
const LOOKAHEAD_SECONDS = 2;
const WANT_STEP_TICKS = 8;
const FIT_STEPS = 40;
const FIT_GROWTH = 1.05;
const MAP_CORNERS = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
] as const;

export interface Viewport {
    width: number;
    height: number;
    ratio: number;
}

// Why: 播放时钟、画面缓存和镜头都在这里，渲染器只拿到每一帧的 View，所以可以在播放中途替换渲染器（《引擎实现说明》8.5）。
export class Player {
    readonly clock: Clock;
    readonly store = new FrameStore();
    timeline: TimelineState = emptyTimeline();
    camera: Camera;
    perspective = 0;
    selected = 0;
    readonly layers: Layers = { supply: false, network: false };
    readonly director = new Director();
    readonly lens: Lens = { cinematic: false, bearing: 0, elevation: 0 };
    private overview: Camera | undefined;
    private tracked = 0;
    time = 0;
    waiting = true;
    error: string | undefined;
    rendererName: RendererName | undefined;
    private renderer: Renderer | undefined;
    private swap: Promise<void> = Promise.resolve();
    private request = 0;
    private wanted = -1;
    private motion: Motion = emptyMotion();
    private viewport: Viewport = { width: 1, height: 1, ratio: 1 };
    private lastReal: number | undefined;

    constructor(
        readonly scene: Scene,
        private readonly worker: Worker,
        private readonly host: HTMLElement,
        private readonly options: RendererOptions,
    ) {
        this.clock = new Clock(scene.ticksPerSecond);
        this.camera = { x: scene.extent / 2, y: scene.extent / 2, span: scene.extent };
    }

    private post(message: ToWorker): void {
        this.worker.postMessage(message);
    }

    receive(message: FromWorker): void {
        switch (message.type) {
            case "frames":
                if (message.request === this.request) {
                    const frames = decode(message.buffer, this.scene.layout);
                    this.store.add(frames, message.ended || frames.at(-1)?.tick === this.scene.last_tick);
                }
                return;
            case "timeline":
                this.timeline = mergeTimeline(this.timeline, JSON.parse(message.data) as TimelineData);
                return;
            case "error":
                this.error = message.message;
                return;
            case "scene":
                return;
        }
    }

    useRenderer(name: RendererName): Promise<void> {
        const swap = this.swap.then(() => this.install(name));
        this.swap = swap.catch(() => undefined);
        return swap;
    }

    private async install(name: RendererName): Promise<void> {
        const next = await loadRenderer(name, this.options);
        this.renderer?.dispose();
        this.renderer = undefined;
        this.rendererName = undefined;
        try {
            next.mount(this.host, this.scene);
        } catch (error) {
            next.dispose();
            throw error;
        }
        next.resize(this.viewport.width, this.viewport.height, this.viewport.ratio);
        this.renderer = next;
        this.rendererName = name;
        this.setCinema(false);
    }

    resize(width: number, height: number, ratio: number): void {
        this.viewport = { width, height, ratio };
        this.renderer?.resize(width, height, ratio);
    }

    private clamp(camera: Camera): Camera {
        return clampCamera(camera, this.scene.extent, this.scene.map.cell, this.lens.cinematic);
    }

    // Why: 3D 镜头斜着看，地图远处窄、近处宽；按渲染器给出的画布位置放大范围直到四角都在画布里，再把地图上下边缘的中点移到画布中央。
    fit(): void {
        const extent = this.scene.extent;
        const { width, height } = this.viewport;
        let camera = this.clamp({ x: extent / 2, y: extent / 2, span: extent * Math.max(1, width / height) * 1.04 });
        for (let step = 0; step < FIT_STEPS; step += 1) {
            const corners = MAP_CORNERS.map(([x, y]) => this.renderer?.project(camera, x * extent, y * extent) ?? toScreen(camera, this.viewport, x * extent, y * extent));
            const top = Math.min(...corners.map((point) => point[1]));
            const bottom = Math.max(...corners.map((point) => point[1]));
            const inside = corners.every(([px, py]) => px >= 0 && py >= 0 && px <= width && py <= height);
            const [, middle] = this.ground(camera, width / 2, (top + bottom) / 2);
            const centered = this.clamp({ x: camera.x, y: middle, span: camera.span });
            if (inside && Math.abs(centered.y - camera.y) < extent * 0.002) {
                break;
            }
            camera = this.clamp({ x: centered.x, y: centered.y, span: inside ? camera.span : camera.span * FIT_GROWTH });
        }
        this.camera = camera;
    }

    ground(camera: Camera, px: number, py: number): [number, number] {
        return this.renderer?.ground(camera, px, py) ?? toWorld(camera, this.viewport, px, py);
    }

    screen(x: number, y: number): [number, number] {
        return this.renderer?.project(this.camera, x, y) ?? toScreen(this.camera, this.viewport, x, y);
    }

    // Why: 视口是画布四角在参考平面上的点连成的四边形，3D 镜头斜着看时是梯形（《引擎实现说明》8.5）。
    outline(): [number, number][] {
        const { width, height } = this.viewport;
        return [this.ground(this.camera, 0, 0), this.ground(this.camera, width, 0), this.ground(this.camera, width, height), this.ground(this.camera, 0, height)];
    }

    // Why: 拖动时光标下参考平面上的点跟着光标走（《引擎实现说明》8.5），换算交给渲染器，2D 和 3D 都成立。
    pan(fromX: number, fromY: number, toX: number, toY: number): void {
        this.tracked = 0;
        this.director.setEnabled(false);
        const [ax, ay] = this.ground(this.camera, fromX, fromY);
        const [bx, by] = this.ground(this.camera, toX, toY);
        this.camera = this.clamp({ x: this.camera.x + ax - bx, y: this.camera.y + ay - by, span: this.camera.span });
    }

    // Why: 3D 的俯角随范围变化，按比例缩放后光标下的点会偏一点，再按新镜头下的位置补回，光标下参考平面上的点不动。
    zoom(factor: number, px: number, py: number): void {
        this.director.setEnabled(false);
        if (this.tracked) {
            this.camera = this.clamp({ ...this.camera, span: this.camera.span * factor });
            return;
        }
        const [x, y] = this.ground(this.camera, px, py);
        const zoomed = this.clamp(zoomAt(this.camera, { x, y }, factor));
        const [gx, gy] = this.ground(zoomed, px, py);
        this.camera = this.clamp({ x: zoomed.x + x - gx, y: zoomed.y + y - gy, span: zoomed.span });
    }

    setCinema(enabled: boolean): void {
        if (enabled === this.lens.cinematic || (enabled && this.rendererName !== "three")) return;
        if (enabled) {
            this.overview = { ...this.camera };
            this.camera = this.closeup();
        } else {
            this.camera = this.overview ?? this.camera;
            this.overview = undefined;
            this.tracked = 0;
        }
        this.lens.cinematic = enabled;
        this.lens.bearing = enabled ? -0.48 : 0;
        this.lens.elevation = enabled ? CINEMA_ELEVATION : 0;
        this.renderer?.lens?.(this.lens);
    }

    compose(shot: Shot): void {
        if (!this.lens.cinematic) return;
        const { x, y, span } = shot.camera;
        const cell = this.scene.map.cell;
        this.tracked = 0;
        this.camera = this.clamp({ x: x * cell, y: y * cell, span: span * cell });
        this.orbit(shot.bearing - this.lens.bearing, shot.elevation - this.lens.elevation);
    }

    orbit(turn: number, tilt: number): void {
        if (!this.lens.cinematic) return;
        this.lens.bearing = (this.lens.bearing + turn) % (Math.PI * 2);
        this.lens.elevation = Math.min(Math.max(this.lens.elevation + tilt, Math.PI / 36), Math.PI / 3);
        this.renderer?.lens?.(this.lens);
    }

    get tracking(): number {
        return this.tracked;
    }

    selectedUnit(units: Frame["units"]): number {
        if (!this.selected) return -1;
        const index = findIndex(units.id, units.rows, this.selected);
        if (index < 0 || !visibleTo(units.seen[index]!, units.owner[index]!, this.scene, this.perspective)) return -1;
        return index;
    }

    private closeup(): Camera {
        const cell = this.scene.map.cell;
        const span = 25 * cell;
        const frame = this.store.get(Math.ceil(this.time))?.frame;
        let core: Camera | undefined;
        if (frame !== undefined) {
            const { units, structures } = frame;
            const i = this.selectedUnit(units);
            if (i >= 0) {
                this.director.setEnabled(false);
                this.tracked = this.selected;
                const soldier = this.scene.unit_kinds[units.kind[i]!] === "infantry";
                return { x: units.x[i]!, y: units.y[i]!, span: (soldier ? 7.25 : 10.5) * cell };
            }
            for (let j = 0; j < structures.rows; j++) {
                if (!visibleTo(structures.seen[j]!, structures.owner[j]!, this.scene, this.perspective)) continue;
                const subject = { x: structures.x[j]!, y: structures.y[j]!, span };
                if (structures.id[j] === this.selected) return subject;
                if (this.scene.structure_kinds[structures.kind[j]!] === "core") core ??= subject;
            }
        }
        if (this.camera.span <= 95 * cell) return { ...this.camera };
        let point = core;
        let score = 0;
        if (this.perspective === 0) {
            for (const hit of this.timeline.hotspots) {
                const age = Math.abs(hit.tick - this.time);
                if (age > this.scene.ticksPerSecond * 3) continue;
                const weight = hit.score / (1 + age / this.scene.ticksPerSecond);
                if (weight <= score) continue;
                score = weight;
                point = { x: hit.x, y: hit.y, span: 27 * cell };
            }
        }
        return point ?? { x: this.camera.x, y: this.camera.y, span };
    }

    private follow(units: Frame["units"]): void {
        const at = findIndex(units.id, units.rows, this.tracked);
        if (this.director.enabled || at < 0 || !visibleTo(units.seen[at]!, units.owner[at]!, this.scene, this.perspective)) {
            this.tracked = 0;
            return;
        }
        const x = this.motion.x[at]!;
        const y = this.motion.y[at]!;
        if (x !== this.camera.x || y !== this.camera.y) this.camera = { x, y, span: this.camera.span };
    }

    lookAt(x: number, y: number): void {
        this.tracked = 0;
        this.camera = this.clamp({ x, y, span: this.camera.span });
    }

    // Why: 手动拖动、缩放或点小地图时导播关闭（《引擎实现说明》8.7）；跳到标记和事件只是换时刻和位置，导播保持。
    steer(x: number, y: number): void {
        this.director.setEnabled(false);
        this.lookAt(x, y);
    }

    select(px: number, py: number): number {
        this.selected = this.pick(px, py);
        return this.selected;
    }

    pick(px: number, py: number): number {
        return this.renderer?.pick(px, py).id ?? 0;
    }

    end(): number {
        return this.store.ended ? this.store.last : this.scene.last_tick;
    }

    seekable(): number {
        return this.timeline.state === "done" ? this.scene.last_tick : this.timeline.scouted;
    }

    play(real: number): void {
        if (this.store.ended && this.time >= this.end()) {
            this.seek(0, real);
        }
        this.clock.setPaused(false, real);
    }

    pause(real: number): void {
        this.clock.setPaused(true, real);
    }

    setSpeed(speed: number, real: number): void {
        this.clock.setSpeed(speed, real);
        this.requestFrames();
    }

    seek(time: number, real: number): void {
        this.time = Math.min(Math.max(time, 0), this.seekable());
        this.clock.set(this.time, real);
        this.restart();
    }

    setPerspective(perspective: number, real: number): void {
        this.perspective = perspective;
        this.clock.set(this.time, real);
        this.restart();
    }

    // Why: 从显示时刻之前 HISTORY_TICKS 个 tick 开始取，换视角或跳转后第一帧就有插值的两端，也有弹道、烟、残骸和扬尘要回看的最近画面，画面和连续播放到这一时刻时相同（《引擎实现说明》8.5）。
    private restart(): void {
        this.waiting = true;
        this.request += 1;
        this.store.clear();
        this.wanted = -1;
        this.post({ type: "seek", request: this.request, tick: Math.max(Math.ceil(this.time) - 1 - HISTORY_TICKS, 0), perspective: this.perspective });
        this.requestFrames();
    }

    private requestFrames(): void {
        const lookahead = Math.max(MIN_LOOKAHEAD_TICKS, Math.ceil(this.clock.speed * this.scene.ticksPerSecond * LOOKAHEAD_SECONDS));
        const upto = Math.min(Math.ceil(this.time) + lookahead, this.scene.last_tick);
        if (upto - this.wanted >= WANT_STEP_TICKS || (upto > this.wanted && upto === this.scene.last_tick)) {
            this.wanted = upto;
            this.post({ type: "want", upto });
        }
    }

    private direct(real: number): void {
        const seconds = this.lastReal === undefined ? 0 : (real - this.lastReal) / 1000;
        this.lastReal = real;
        if (!this.director.enabled) {
            return;
        }
        const stage = { extent: this.scene.extent, cell: this.scene.map.cell, ticksPerSecond: this.scene.ticksPerSecond, aspect: this.viewport.width / this.viewport.height, cinematic: this.lens.cinematic };
        this.camera = this.director.step(this.camera, this.timeline.hotspots, this.time, seconds, stage);
    }

    update(real: number): View | undefined {
        const end = this.end();
        const proposed = Math.min(Math.max(this.clock.now(real), 0), end);
        const ready = this.store.has(Math.ceil(proposed));
        const time = ready ? proposed : Math.max(Math.min(proposed, this.store.last), this.time);
        if (!ready) {
            this.clock.set(time, real);
        }
        if (this.store.ended && time >= end && !this.clock.paused) {
            this.clock.setPaused(true, real);
        }
        this.time = time;
        this.waiting = !ready;
        this.requestFrames();
        this.direct(real);
        const tick = Math.ceil(time);
        const stored = this.store.get(tick);
        if (stored === undefined) {
            return undefined;
        }
        const previous = this.store.get(tick - 1)?.frame;
        const alpha = time - (tick - 1);
        this.motion = interpolateUnits(previous, stored.frame, Math.min(alpha, 1), this.motion);
        if (this.tracked) this.follow(stored.frame.units);
        const view: View = {
            time,
            tick,
            alpha,
            previous,
            next: stored.frame,
            frame: (at) => this.store.get(at)?.frame,
            units: this.motion,
            explored: stored.explored,
            notes: stored.notes,
            camera: this.camera,
            perspective: this.perspective,
            selected: this.selected,
            layers: this.layers,
            scene: this.scene,
        };
        this.renderer?.draw(view);
        this.store.trim(tick - HISTORY_TICKS);
        return view;
    }
}
