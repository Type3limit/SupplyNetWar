import { isSoldier } from "./scene.js";
import { CINEMA_ELEVATION, clampCamera, toScreen, toWorld, zoomAt, type Camera, type Lens, type Shot } from "./camera.js";
import { Clock } from "./clock.js";
import { COURSE_TICKS, follow } from "./course.js";
import { Director, type Pose, type Stage } from "./director.js";
import type { Shown } from "./story.js";
import { decode, findIndex } from "./frame.js";
import { emptyMotion, interpolateUnits, type Motion } from "./interpolate.js";
import type { FromWorker, TimelineData, ToWorker } from "./messages.js";
import { loadRenderer, visibleTo, type Layers, type Renderer, type RendererName, type RendererOptions, type View } from "./renderer.js";
import type { Scene } from "./scene.js";
import type { Frame } from "./schema.js";
import { FrameStore } from "./store.js";
import { steady, varied } from "./tempo.js";
import { emptyTimeline, mergeTimeline, type TimelineState } from "./timeline.js";

// Why: 车辆的行车路线、炮塔提前转向目标都要看显示时刻之后的画面，凑齐这么多个 tick 才画；画得最早的车辙也要它之前这么多个 tick。
const FORESIGHT_TICKS = COURSE_TICKS;
const HISTORY_TICKS = 160 + COURSE_TICKS;
const MIN_LOOKAHEAD_TICKS = 40;
const LOOKAHEAD_SECONDS = 2;
const WANT_STEP_TICKS = 8;
const FIT_STEPS = 40;
const FIT_GROWTH = 1.05;
// 抬高的画面中心放回地面时每秒降几格。
const LOWER_PER_SECOND = 12;
const MAP_CORNERS = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
] as const;

export type Pace = number | "auto";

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
    readonly lens: Lens = { cinematic: false, bearing: 0, elevation: 0, rise: 0 };
    private whole: Camera;
    private covered = 0;
    private overview: { camera: Camera; elevation: number } | undefined;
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
    pace: Pace = 1;

    constructor(
        readonly scene: Scene,
        private readonly worker: Worker,
        private readonly host: HTMLElement,
        private readonly options: RendererOptions,
    ) {
        this.clock = new Clock(steady(1, scene.ticksPerSecond));
        this.camera = { x: scene.extent / 2, y: scene.extent / 2, span: scene.extent };
        this.whole = this.camera;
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
                if (this.pace === "auto" && this.timeline.state === "done") this.setPace("auto", performance.now());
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
        const next = await loadRenderer(name, this.options, this.scene);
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
        this.whole = this.measure();
        // Why: 各镜头的俯角由渲染器算，换了渲染器要重排镜头表。
        this.director.setEnabled(this.director.enabled);
    }

    resize(width: number, height: number, ratio: number): void {
        this.viewport = { width, height, ratio };
        this.renderer?.resize(width, height, ratio);
        this.whole = this.measure();
    }

    // Why: 战况栏盖住画布右侧，全图和导播的取景都放进左边没被遮住的部分。
    cover(pixels: number): void {
        this.covered = Math.min(pixels / this.viewport.width, 0.5);
        this.whole = this.measure();
    }

    private clamp(camera: Camera): Camera {
        return clampCamera(camera, this.scene.extent, this.scene.map.cell, this.lens.cinematic);
    }

    // Why: 3D 镜头斜着看，地图远处窄、近处宽；按渲染器给出的画布位置放大范围直到四角都在没被遮住的部分里，再把地图的中线移到这部分中央。
    private measure(): Camera {
        const extent = this.scene.extent;
        const { width, height } = this.viewport;
        const right = width * (1 - this.covered);
        let camera = clampCamera({ x: extent / 2, y: extent / 2, span: extent * Math.max(1, width / height) * 1.04 }, extent, this.scene.map.cell, false);
        for (let step = 0; step < FIT_STEPS; step += 1) {
            const corners = MAP_CORNERS.map(([x, y]) => this.renderer?.project(camera, x * extent, y * extent) ?? toScreen(camera, this.viewport, x * extent, y * extent));
            const across = corners.map((point) => point[0]);
            const down = corners.map((point) => point[1]);
            const inside = Math.min(...across, ...down) >= 0 && Math.max(...across) <= right && Math.max(...down) <= height;
            const [fromX, fromY] = this.ground(camera, right / 2, height / 2);
            const [toX, toY] = this.ground(camera, (Math.min(...across) + Math.max(...across)) / 2, (Math.min(...down) + Math.max(...down)) / 2);
            const centered = { x: camera.x + toX - fromX, y: camera.y + toY - fromY };
            if (inside && Math.hypot(toX - fromX, toY - fromY) < extent * 0.002) {
                break;
            }
            camera = clampCamera({ ...centered, span: inside ? camera.span : camera.span * FIT_GROWTH }, extent, this.scene.map.cell, false);
        }
        return camera;
    }

    fit(): void {
        this.camera = { ...this.whole };
        this.lens.elevation = 0;
        this.renderer?.lens?.(this.lens);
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
            this.overview = { camera: { ...this.camera }, elevation: this.lens.elevation };
            this.camera = this.closeup();
        } else {
            this.camera = this.overview?.camera ?? this.camera;
            this.tracked = 0;
        }
        this.lens.cinematic = enabled;
        this.lens.bearing = enabled ? -0.48 : 0;
        this.lens.elevation = enabled ? CINEMA_ELEVATION : this.overview?.elevation ?? 0;
        this.lens.rise = 0;
        if (!enabled) this.overview = undefined;
        this.renderer?.lens?.(this.lens);
    }

    compose(shot: Shot): void {
        if (!this.lens.cinematic) return;
        const { x, y, span } = shot.camera;
        const cell = this.scene.map.cell;
        this.tracked = 0;
        this.camera = this.clamp({ x: x * cell, y: y * cell, span: span * cell });
        this.aim(shot.bearing, shot.elevation, 0);
    }

    orbit(turn: number, tilt: number): void {
        if (!this.lens.cinematic) return;
        this.director.setEnabled(false);
        this.aim(this.lens.bearing + turn, this.lens.elevation + tilt, this.lens.rise);
    }

    private aim(bearing: number, elevation: number, rise: number): void {
        this.lens.bearing = bearing % (Math.PI * 2);
        this.lens.elevation = Math.min(Math.max(elevation, Math.PI / 36), Math.PI / 3);
        this.lens.rise = rise;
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
                const soldier = isSoldier(this.scene.unit_kinds[units.kind[i]!]);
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
                if (age > this.scene.ticksPerSecond * 3 || this.timeline.highlights[hit.highlight]?.kind !== "fight") continue;
                const weight = hit.score / (1 + age / this.scene.ticksPerSecond);
                if (weight <= score) continue;
                score = weight;
                point = { x: hit.x, y: hit.y, span: 27 * cell };
            }
        }
        return point ?? { x: this.camera.x, y: this.camera.y, span };
    }

    private track(units: Frame["units"]): void {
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

    // Why: 点标记或事件是想看那件事：跳到它前面几秒，导播开着时镜头在那里停一会儿再回到镜头表（《引擎实现说明》8.7）。
    visit(x: number, y: number, tick: number, real: number): void {
        this.seek(tick, real);
        this.lookAt(x, y);
        this.director.hold(x, y, this.time, this.stage());
    }

    // Why: 手动拖动、缩放、旋转或点小地图时导播关闭（《引擎实现说明》8.7）。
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

    // Why: 自动变速要看完整局的时间线才排得出来，读完之前按原速播放。
    setPace(pace: Pace, real: number): void {
        const { scene, timeline } = this;
        this.pace = pace;
        const ready = pace === "auto" && timeline.state === "done";
        this.clock.setTempo(ready ? varied(timeline, scene.last_tick, scene.ticksPerSecond) : steady(pace === "auto" ? 1 : pace, scene.ticksPerSecond), real);
        this.requestFrames();
    }

    get speed(): number {
        return this.clock.tempo.rate(this.time) / this.scene.ticksPerSecond;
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
        const { tempo } = this.clock;
        const lookahead = Math.max(MIN_LOOKAHEAD_TICKS, Math.ceil(tempo.tick(tempo.seconds(this.time) + LOOKAHEAD_SECONDS) - this.time));
        const upto = Math.min(Math.ceil(this.time) + lookahead, this.scene.last_tick);
        if (upto - this.wanted >= WANT_STEP_TICKS || (upto > this.wanted && upto === this.scene.last_tick)) {
            this.wanted = upto;
            this.post({ type: "want", upto });
        }
    }

    private stage(): Stage {
        const { scene, viewport, lens } = this;
        return {
            extent: scene.extent,
            cell: scene.map.cell,
            lastTick: scene.last_tick,
            tempo: this.clock.tempo,
            aspect: viewport.width / viewport.height,
            covered: lens.cinematic ? 0 : this.covered,
            whole: this.whole,
            cinematic: lens.cinematic,
            perspective: this.perspective,
            teamOf: scene.teamOf,
            tilt: (x, y) => this.renderer?.tilt?.(x, y) ?? 0,
        };
    }

    // 导播正在拍的地方，字幕按它数兵力、挑事件；导播关着时没有字幕。
    shown(): Shown | undefined {
        const { following, take, enabled } = this.director;
        if (!enabled || following === undefined || this.timeline.state === "running") return undefined;
        const visible = this.camera.span * (this.lens.cinematic ? 1 : 1 - this.covered);
        return { take, ...following, radius: visible / 2, speed: this.speed, hurried: this.pace === "auto" && this.speed > 1.5 };
    }

    private direct(real: number): void {
        const seconds = this.lastReal === undefined ? 0 : (real - this.lastReal) / 1000;
        this.lastReal = real;
        const { bearing, elevation, rise } = this.lens;
        if (!this.director.enabled) {
            // 观众接过镜头时导播正抬着头，慢慢放回地面。
            if (rise > 0) this.aim(bearing, elevation, Math.max(0, rise - LOWER_PER_SECOND * seconds));
            return;
        }
        const pose: Pose = this.director.step({ camera: this.camera, bearing, elevation, rise }, this.timeline, this.time, seconds, this.stage());
        this.camera = pose.camera;
        this.aim(pose.bearing, pose.elevation, pose.rise);
    }

    private foreseen(time: number): boolean {
        const tick = Math.ceil(time);
        return this.store.has(tick) && this.store.has(Math.min(tick + FORESIGHT_TICKS, this.end()));
    }

    update(real: number): View | undefined {
        const end = this.end();
        const proposed = Math.min(Math.max(this.clock.now(real), 0), end);
        const ready = this.foreseen(proposed);
        const time = ready ? proposed : Math.max(Math.min(proposed, this.store.last - FORESIGHT_TICKS), this.time);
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
        if (stored === undefined || !this.foreseen(time)) {
            return undefined;
        }
        const previous = this.store.get(tick - 1)?.frame;
        const alpha = time - (tick - 1);
        this.motion = interpolateUnits(previous, stored.frame, Math.min(alpha, 1), this.motion);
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
        follow(view);
        if (this.tracked) {
            this.track(stored.frame.units);
            view.camera = this.camera;
        }
        this.renderer?.draw(view, real);
        this.store.trim(tick - HISTORY_TICKS);
        return view;
    }
}
