import type { FromWorker, ToWorker } from "./messages.js";
import { Player, type Pace } from "./player.js";
import { readShot, type Shot } from "./camera.js";
import { isQuality, isRendererName, RENDERERS, visibleTo, type Quality, type RendererName, type View } from "./renderer.js";
import { mapTitle } from "./roles.js";
import { objectiveAt, parseScene, type Scene } from "./scene.js";
import { CODES } from "./schema.js";
import { Caption, Scoreboard } from "./story.js";
import { Curve, drawTimeline, Feed, formatTime, MARKER_LABEL, markerNear, Minimap, renderMemos, renderSelection, renderTeams, teamName, tickAt, Tooltip } from "./ui.js";

const PACES = ["auto", 1, 2, 4, 8, 16] as const;
const PANEL_EVERY_MS = 200;
const TIMELINE_EVERY_MS = 100;
const MARKER_LEAD_TICKS = 100;
const ARROW_SEEK_TICKS = 200;
const DRAG_PIXELS = 4;
const DEFAULT_BUDGET_MEGABYTES = 256;
const DEFAULT_RENDERER: RendererName = "three";
const DEFAULT_QUALITY: Quality = "auto";
const RENDERER_ORDER: readonly RendererName[] = ["three", "webgl", "canvas"];

function byId<T extends HTMLElement>(id: string): T {
    const node = document.getElementById(id);
    if (node === null) {
        throw new Error(`页面缺少 #${id}`);
    }
    return node as T;
}

const notice = byId<HTMLElement>("notice");
const message = byId<HTMLElement>("message");
const picker = byId<HTMLElement>("picker");

function showNotice(text: string, offerPicker: boolean): void {
    notice.hidden = false;
    message.textContent = text;
    picker.hidden = !offerPicker;
}

function post(worker: Worker, payload: ToWorker, transfer: Transferable[]): void {
    worker.postMessage(payload, transfer);
}

interface Settings {
    replay: string;
    cinema: boolean;
    shot: Shot | undefined;
    tick: number;
    paused: boolean;
    renderer: RendererName;
    quality: Quality;
    budgetMegabytes: number;
}

function readSettings(): Settings {
    const params = new URLSearchParams(location.search);
    const renderer = params.get("renderer") ?? DEFAULT_RENDERER;
    const quality = params.get("quality") ?? DEFAULT_QUALITY;
    const tick = Number(params.get("tick"));
    const budget = Math.floor(Number(params.get("budget") ?? DEFAULT_BUDGET_MEGABYTES));
    return {
        replay: params.get("replay") ?? "replay",
        cinema: params.get("cinema") === "1",
        shot: readShot(params.get("shot")),
        tick: Number.isSafeInteger(tick) && tick > 0 ? tick : 0,
        paused: params.get("paused") === "1",
        renderer: isRendererName(renderer) ? renderer : DEFAULT_RENDERER,
        quality: isQuality(quality) ? quality : DEFAULT_QUALITY,
        budgetMegabytes: Number.isFinite(budget) && budget >= 1 ? budget : DEFAULT_BUDGET_MEGABYTES,
    };
}

function rememberRenderer(name: RendererName): void {
    const url = new URL(location.href);
    url.searchParams.set("renderer", name);
    history.replaceState(null, "", url);
}

function stagePoint(stage: HTMLElement, event: MouseEvent): [number, number] {
    const rect = stage.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
}

function statusText(player: Player): string {
    const timeline = player.timeline;
    const parts: string[] = [];
    if (timeline.state === "running") {
        parts.push(`校验中 ${Math.floor((timeline.scouted / Math.max(player.scene.last_tick, 1)) * 100)}%`);
    } else if (timeline.state === "done") {
        parts.push(`回放校验通过（${timeline.verified} 个校验和）`);
    } else {
        parts.push(`回放校验失败：${timeline.error ?? ""}`);
    }
    if (player.waiting && !player.clock.paused) {
        parts.push("等待画面");
    }
    if (player.error !== undefined) {
        parts.push(player.error);
    }
    return parts.join(" · ");
}

interface Toggle {
    button: HTMLButtonElement;
    code: string;
    on(): boolean;
    flip(): void;
}

function toggles(player: Player): Toggle[] {
    return [
        {
            button: byId<HTMLButtonElement>("layer-supply"),
            code: "KeyS",
            on: () => player.layers.supply,
            flip: () => {
                player.layers.supply = !player.layers.supply;
            },
        },
        {
            button: byId<HTMLButtonElement>("layer-network"),
            code: "KeyN",
            on: () => player.layers.network,
            flip: () => {
                player.layers.network = !player.layers.network;
            },
        },
        {
            button: byId<HTMLButtonElement>("director"),
            code: "KeyD",
            on: () => player.director.enabled,
            flip: () => player.director.setEnabled(!player.director.enabled),
        },
    ];
}

interface Hover {
    x: number;
    y: number;
}

function setupModes(player: Player, stage: HTMLElement, onHover: (hover: Hover | undefined) => void) {
    const app = byId("app");
    const cinema = byId<HTMLButtonElement>("cinema");
    const stats = byId<HTMLButtonElement>("stats");
    const panel = byId("panel");
    const director = byId("cinema-director");
    const tracking = byId("tracking");
    let timer = 0;
    const wake = (): void => {
        if (!player.lens.cinematic) return;
        app.classList.add("awake");
        clearTimeout(timer);
        timer = window.setTimeout(() => app.classList.remove("awake"), 2400);
    };
    const change = (enabled: boolean): void => {
        player.setCinema(enabled);
        app.classList.toggle("cinema", player.lens.cinematic);
        app.classList.remove("awake");
        onHover(undefined);
        wake();
    };
    const fit = (): void => {
        if (player.lens.cinematic) change(false);
        player.director.setEnabled(false);
        player.resize(stage.clientWidth, stage.clientHeight, window.devicePixelRatio || 1);
        player.fit();
    };
    new ResizeObserver(() => {
        if (!player.lens.cinematic) player.cover(panel.hidden ? 0 : stage.clientWidth - panel.offsetLeft);
    }).observe(panel);
    const togglePanel = (): void => {
        panel.hidden = !panel.hidden;
        stats.setAttribute("aria-expanded", String(!panel.hidden));
    };
    stats.addEventListener("click", togglePanel);
    cinema.addEventListener("click", () => change(true));
    byId("exit-cinema").addEventListener("click", () => change(false));
    byId("fit").addEventListener("click", fit);
    director.addEventListener("click", () => {
        player.director.setEnabled(!player.director.enabled);
        wake();
    });
    stage.addEventListener("pointermove", wake);
    stage.addEventListener("pointerdown", wake);
    stage.addEventListener("contextmenu", (event) => {
        if (player.lens.cinematic) event.preventDefault();
    });
    return {
        change,
        fit,
        togglePanel,
        wake,
        update(): void {
            if (player.lens.cinematic !== app.classList.contains("cinema")) change(player.lens.cinematic);
            if (player.lens.cinematic) director.classList.toggle("active", player.director.enabled);
            if (tracking.hidden === Boolean(player.tracking)) tracking.hidden = !player.tracking;
            const available = player.rendererName === "three";
            if (cinema.disabled === available) cinema.disabled = !available;
        },
    };
}

function setupControls(player: Player, stage: HTMLElement, scene: Scene, map: Minimap, switches: Toggle[], onSelect: () => void, onHover: (hover: Hover | undefined) => void) {
    const modes = setupModes(player, stage, onHover);
    const play = byId<HTMLButtonElement>("play");
    const speeds = byId<HTMLElement>("speeds");
    const perspective = byId<HTMLSelectElement>("perspective");
    const renderer = byId<HTMLSelectElement>("renderer");
    const timeline = byId<HTMLCanvasElement>("timeline");
    const minimap = byId<HTMLCanvasElement>("minimap");
    const toggle = (): void => {
        const real = performance.now();
        if (player.clock.paused) {
            player.play(real);
        } else {
            player.pause(real);
        }
    };
    play.addEventListener("click", toggle);
    const choose = (pace: Pace): void => {
        player.setPace(pace, performance.now());
        for (const button of speedButtons) button.classList.toggle("active", button.dataset["speed"] === String(pace));
    };
    const speedButtons = PACES.map((pace) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = pace === "auto" ? "自动" : `${pace}×`;
        if (pace === "auto") button.title = "没有战事时快进，打起来回到原速";
        button.dataset["speed"] = String(pace);
        button.addEventListener("click", () => choose(pace));
        return button;
    });
    choose(1);
    speeds.replaceChildren(...speedButtons);
    perspective.replaceChildren(new Option("全知视角", "0"), ...scene.teams.map((team) => new Option(`队伍 ${team.id} 的视野`, String(team.id))));
    perspective.addEventListener("change", () => {
        player.setPerspective(Number(perspective.value), performance.now());
        perspective.blur();
    });
    renderer.replaceChildren(...Object.entries(RENDERERS).map(([name, info]) => new Option(info.label, name)));
    renderer.value = player.rendererName ?? DEFAULT_RENDERER;
    renderer.addEventListener("change", () => {
        renderer.blur();
        const name = renderer.value;
        if (!isRendererName(name)) {
            return;
        }
        player.useRenderer(name).then(
            () => rememberRenderer(name),
            (error: unknown) => {
                renderer.value = player.rendererName ?? DEFAULT_RENDERER;
                player.error = `渲染器 ${RENDERERS[name].label} 无法启用：${String(error)}`;
            },
        );
    });
    for (const toggle of switches) {
        toggle.button.addEventListener("click", () => {
            toggle.flip();
            toggle.button.blur();
        });
    }
    let drag: { x: number; y: number; moved: boolean; orbit: boolean; pointer: number } | undefined;
    stage.addEventListener("pointerdown", (event) => {
        const orbit = event.button === 2 && player.lens.cinematic;
        if (drag !== undefined || (!orbit && event.button !== 0) || !(event.target instanceof HTMLElement) || !event.target.classList.contains("renderer")) {
            return;
        }
        stage.setPointerCapture(event.pointerId);
        const [x, y] = stagePoint(stage, event);
        drag = { x, y, moved: false, orbit, pointer: event.pointerId };
        onHover(undefined);
    });
    stage.addEventListener("pointerleave", () => onHover(undefined));
    stage.addEventListener("pointermove", (event) => {
        if (drag === undefined) {
            if (player.lens.cinematic) return;
            const onMap = event.target instanceof HTMLElement && event.target.classList.contains("renderer");
            const [x, y] = stagePoint(stage, event);
            onHover(onMap ? { x, y } : undefined);
            return;
        }
        const [x, y] = stagePoint(stage, event);
        if (drag.pointer !== event.pointerId) return;
        if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < DRAG_PIXELS) {
            return;
        }
        if (drag.orbit) player.orbit((x - drag.x) * 0.007, (drag.y - y) * 0.0035);
        else player.pan(drag.x, drag.y, x, y);
        drag.x = x;
        drag.y = y;
        drag.moved = true;
    });
    stage.addEventListener("pointerup", (event) => {
        if (drag?.pointer !== event.pointerId) return;
        if (!drag.moved && !drag.orbit && !player.lens.cinematic) {
            const [x, y] = stagePoint(stage, event);
            player.select(x, y);
            onSelect();
        }
        drag = undefined;
    });
    stage.addEventListener("lostpointercapture", (event) => {
        if (drag?.pointer === event.pointerId) drag = undefined;
    });
    stage.addEventListener(
        "wheel",
        (event) => {
            if (!(event.target instanceof HTMLElement) || !event.target.classList.contains("renderer")) {
                return;
            }
            event.preventDefault();
            const [x, y] = stagePoint(stage, event);
            player.zoom(Math.exp(event.deltaY * 0.0015), x, y);
        },
        { passive: false },
    );
    const moveCamera = (event: PointerEvent): void => {
        if ((event.buttons & 1) === 0) {
            return;
        }
        const rect = minimap.getBoundingClientRect();
        player.steer(...map.worldAt(event.clientX - rect.left - minimap.clientLeft, event.clientY - rect.top - minimap.clientTop));
    };
    minimap.addEventListener("pointerdown", (event) => {
        minimap.setPointerCapture(event.pointerId);
        moveCamera(event);
    });
    minimap.addEventListener("pointermove", moveCamera);
    const seekTimeline = (event: PointerEvent): void => {
        if ((event.buttons & 1) === 0) {
            return;
        }
        const rect = timeline.getBoundingClientRect();
        const px = event.clientX - rect.left;
        const marker = event.type === "pointerdown" ? markerNear(timeline, scene, player.timeline, px, event.clientY - rect.top) : undefined;
        if (marker !== undefined) {
            player.visit(marker.x, marker.y, marker.tick - MARKER_LEAD_TICKS, performance.now());
            return;
        }
        player.seek(tickAt(timeline, scene, px), performance.now());
    };
    timeline.addEventListener("pointerdown", (event) => {
        timeline.setPointerCapture(event.pointerId);
        seekTimeline(event);
    });
    timeline.addEventListener("pointermove", seekTimeline);
    timeline.addEventListener("mousemove", (event) => {
        const rect = timeline.getBoundingClientRect();
        const marker = markerNear(timeline, scene, player.timeline, event.clientX - rect.left, event.clientY - rect.top);
        timeline.title = marker === undefined ? formatTime(scene, tickAt(timeline, scene, event.clientX - rect.left)) : `${formatTime(scene, marker.tick)} ${MARKER_LABEL[marker.kind]}`;
    });
    window.addEventListener("keydown", (event) => {
        if (event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey || event.altKey) {
            return;
        }
        const switched = switches.find((entry) => entry.code === event.code);
        if (event.repeat && !event.code.startsWith("Arrow")) return;
        if (event.code === "Space") {
            event.preventDefault();
            toggle();
        } else if (event.code === "ArrowLeft" || event.code === "ArrowRight") {
            player.seek(player.time + (event.code === "ArrowLeft" ? -ARROW_SEEK_TICKS : ARROW_SEEK_TICKS), performance.now());
        } else if (event.code === "KeyC" || (event.code === "Escape" && player.lens.cinematic)) {
            modes.change(!player.lens.cinematic);
        } else if (event.code === "Home") {
            event.preventDefault();
            modes.fit();
        } else if (event.code === "KeyB" && !player.lens.cinematic) {
            modes.togglePanel();
        } else if (switched !== undefined && (!player.lens.cinematic || event.code === "KeyD")) {
            switched.flip();
            modes.wake();
        }
    });
    return { ...modes, choose };
}

interface Meter {
    fps: number;
    drawMs: number;
    frames: number;
    since: number;
    at: number;
}

function expose(player: Player, meter: Meter, current: () => View | undefined): void {
    const scene = player.scene;
    const state = () => ({
        at: meter.at,
        time: player.time,
        renderedTick: current()?.tick,
        lastTick: scene.last_tick,
        extent: scene.extent,
        ticksPerSecond: scene.ticksPerSecond,
        camera: { ...player.camera },
        lens: { ...player.lens },
        renderer: player.rendererName ?? null,
        perspective: player.perspective,
        selected: player.selected,
        tracking: player.tracking,
        layers: { ...player.layers },
        director: { enabled: player.director.enabled, following: player.director.following ?? null },
        speed: player.speed,
        paused: player.clock.paused,
        waiting: player.waiting,
        buffered: player.store.last - player.store.first + 1,
        scout: player.timeline.state,
        scouted: player.timeline.scouted,
        verified: player.timeline.verified,
        keyframes: player.timeline.keyframes,
        keyframeBytes: player.timeline.keyframeBytes,
        scoutError: player.timeline.error,
        error: player.error ?? null,
        fps: meter.fps,
        drawMs: meter.drawMs,
    });
    const units = () => {
        const view = current();
        if (view === undefined) {
            return [];
        }
        const rows = view.next.units;
        const list: { id: number; kind: string; x: number; y: number }[] = [];
        for (let index = 0; index < rows.rows; index += 1) {
            if (rows.order[index] !== CODES.order.sheltered && visibleTo(rows.seen[index]!, rows.owner[index]!, scene, player.perspective)) {
                list.push({ id: rows.id[index]!, kind: scene.unit_kinds[rows.kind[index]!] ?? "", x: view.units.x[index]!, y: view.units.y[index]! });
            }
        }
        return list;
    };
    const structures = () => {
        const view = current();
        if (view === undefined) {
            return [];
        }
        const rows = view.next.structures;
        const list: { id: number; kind: string; owner: number; x: number; y: number; half: number; built: boolean; cut: number; toward: number }[] = [];
        for (let index = 0; index < rows.rows; index += 1) {
            if (visibleTo(rows.seen[index]!, rows.owner[index]!, scene, player.perspective)) {
                list.push({
                    id: rows.id[index]!,
                    kind: scene.structure_kinds[rows.kind[index]!] ?? "",
                    owner: rows.owner[index]!,
                    x: rows.x[index]!,
                    y: rows.y[index]!,
                    half: rows.half[index]!,
                    built: (rows.state[index]! & CODES.structure_state.built) !== 0,
                    cut: rows.cut[index]!,
                    toward: rows.toward[index]!,
                });
            }
        }
        return list;
    };
    const ground = (px: number, py: number) => player.ground(player.camera, px, py);
    const screen = (x: number, y: number) => player.screen(x, y);
    const markers = () => player.timeline.markers.map((marker) => ({ ...marker }));
    const feed = () => player.timeline.story.map((item) => ({ ...item }));
    const hotspots = () => player.timeline.hotspots.map((hotspot) => ({ ...hotspot, kind: player.timeline.highlights[hotspot.highlight]?.kind }));
    Object.assign(window, { snwPlayer: { state, units, structures, ground, screen, markers, feed, hotspots } });
}

// Why: 指定的渲染器无法启用时依次改用 2D 俯视和简图（《引擎实现说明》8.8）。
async function installRenderer(player: Player, first: RendererName): Promise<void> {
    const problems: string[] = [];
    for (const name of RENDERER_ORDER.slice(RENDERER_ORDER.indexOf(first))) {
        try {
            await player.useRenderer(name);
            if (problems.length > 0) {
                player.error = `${problems.join("；")}，已改用${RENDERERS[name].label}`;
            }
            return;
        } catch (error) {
            problems.push(`渲染器 ${RENDERERS[name].label} 无法启用：${String(error)}`);
        }
    }
    throw new Error(problems.join("；"));
}

async function launch(scene: Scene, worker: Worker, settings: Settings): Promise<void> {
    document.title = `补给网战争 · 回放 · ${mapTitle(scene.map.label)}`;
    const stage = byId<HTMLElement>("stage");
    const player = new Player(scene, worker, stage, { quality: settings.quality });
    worker.onmessage = (event: MessageEvent<FromWorker>) => player.receive(event.data);
    let density = window.devicePixelRatio;
    const resize = (): void => {
        density = window.devicePixelRatio;
        player.resize(Math.max(stage.clientWidth, 1), Math.max(stage.clientHeight, 1), density || 1);
    };
    resize();
    new ResizeObserver(resize).observe(stage);
    player.seek(0, performance.now());
    showNotice("正在准备战场……", false);
    await installRenderer(player, settings.renderer);
    player.fit();
    const minimap = new Minimap(byId<HTMLCanvasElement>("minimap"), scene);
    const switches = toggles(player);
    const tooltip = new Tooltip(byId<HTMLElement>("tooltip"), scene);
    let panelAt = 0;
    let hover: Hover | undefined;
    let lastView: View | undefined;
    const refreshTooltip = (): void => {
        if (hover === undefined || lastView === undefined) {
            tooltip.hide();
            return;
        }
        tooltip.show(lastView.next, player.perspective, player.pick(hover.x, hover.y), hover.x, hover.y, stage.clientWidth, stage.clientHeight);
    };
    const name = byId("map-name");
    name.textContent = mapTitle(scene.map.label);
    name.title = `${name.textContent}（最后一项是枢纽的位置）`;
    byId("map-size").textContent = `${scene.map.side}×${scene.map.side}`;
    const modes = setupControls(
        player,
        stage,
        scene,
        minimap,
        switches,
        () => {
            panelAt = 0;
        },
        (next) => {
            hover = next;
            refreshTooltip();
        },
    );
    const income = new Curve(byId<HTMLCanvasElement>("income"), byId<HTMLElement>("income-readout"), scene, (sample) => sample.income);
    const army = new Curve(byId<HTMLCanvasElement>("army"), byId<HTMLElement>("army-readout"), scene, (sample) => sample.army);
    const feed = new Feed(byId<HTMLElement>("feed"), scene, (item) => {
        if (item.at === null) player.seek(item.tick - MARKER_LEAD_TICKS, performance.now());
        else player.visit(item.at[0], item.at[1], item.tick - MARKER_LEAD_TICKS, performance.now());
    });
    const caption = new Caption(byId<HTMLElement>("caption"), scene);
    const scoreboard = new Scoreboard(byId<HTMLElement>("score"), scene);
    const objective = byId<HTMLButtonElement>("objective");
    objective.addEventListener("pointerdown", (event) => event.stopPropagation());
    objective.addEventListener("click", () => {
        const zone = objectiveAt(scene, lastView?.next);
        if (zone) player.steer(zone.at.x, zone.at.y);
    });
    const meter: Meter = { fps: 0, drawMs: 0, frames: 0, since: performance.now(), at: 0 };
    expose(player, meter, () => lastView);
    const play = byId<HTMLButtonElement>("play");
    const clock = byId<HTMLElement>("clock");
    const status = byId<HTMLElement>("status");
    const problem = byId<HTMLElement>("problem");
    const fps = byId<HTMLElement>("fps");
    const timeline = byId<HTMLCanvasElement>("timeline");
    const teams = byId<HTMLElement>("teams");
    const selection = byId<HTMLElement>("selection");
    const memos = byId<HTMLElement>("memos");
    const panel = byId("panel");
    let pending = Math.min(settings.tick, scene.last_tick);
    let enterCinema = settings.cinema;
    let measuring = false;
    let starting = true;
    let timelineAt = 0;
    const duration = formatTime(scene, scene.last_tick);
    const frame = (real: number): void => {
        if (density !== window.devicePixelRatio) resize();
        if (pending > 0) {
            const until = Math.min(pending + 4 * scene.ticksPerSecond, scene.last_tick);
            if (player.timeline.state === "running" && player.seekable() < until) {
                const text = `正在定位 ${formatTime(scene, pending)} · ${statusText(player)}`;
                if (message.textContent !== text) showNotice(text, false);
                requestAnimationFrame(frame);
                return;
            }
            player.seek(pending, real);
            pending = 0;
        }
        const started = performance.now();
        const view = player.update(real);
        meter.at = real;
        meter.drawMs = meter.drawMs * 0.95 + (performance.now() - started) * 0.05;
        lastView = view ?? lastView;
        if (player.timeline.state === "failed" || player.error !== undefined) {
            const text = statusText(player);
            if (problem.textContent !== text) problem.textContent = text;
            problem.hidden = false;
            if (starting && view === undefined && player.timeline.state === "failed" && message.textContent !== text) showNotice(text, false);
        } else if (!problem.hidden) {
            problem.hidden = true;
        }
        if (starting && view !== undefined) {
            notice.hidden = true;
            starting = false;
            // Why: 直接播放时由导播带着看；链接指定了暂停或机位，是要看固定的画面。
            if (!settings.paused && player.time < player.end()) {
                player.play(performance.now());
                if (settings.shot === undefined) {
                    player.director.setEnabled(true);
                    modes.choose("auto");
                }
            }
        } else if (!measuring && !starting) {
            meter.since = real;
            meter.drawMs = 0;
            measuring = true;
        } else if (measuring) {
            meter.frames += 1;
        }
        if (measuring && real - meter.since >= 1000) {
            meter.fps = (meter.frames * 1000) / (real - meter.since);
            meter.frames = 0;
            meter.since = real;
            fps.textContent = `${meter.fps.toFixed(0)} fps · ${meter.drawMs.toFixed(1)} ms`;
        }
        if (enterCinema && view !== undefined) {
            enterCinema = false;
            modes.change(true);
            if (settings.shot) player.compose(settings.shot);
        }
        modes.update();
        if (lastView !== undefined) {
            caption.render(lastView, player.timeline, player.shown());
            if (player.lens.cinematic || panel.hidden) scoreboard.render(lastView);
        }
        if (player.lens.cinematic) {
            requestAnimationFrame(frame);
            return;
        }
        play.classList.toggle("playing", !player.clock.paused);
        const time = `${formatTime(scene, player.time)} / ${duration}`;
        if (clock.textContent !== time) clock.textContent = time;
        const summary = statusText(player);
        if (status.textContent !== summary) {
            status.textContent = summary;
            status.title = summary;
            status.classList.toggle("failed", player.timeline.state === "failed" || player.error !== undefined);
        }
        for (const toggle of switches) {
            const active = toggle.on();
            toggle.button.classList.toggle("active", active);
            const pressed = String(active);
            if (toggle.button.getAttribute("aria-pressed") !== pressed) toggle.button.setAttribute("aria-pressed", pressed);
        }
        if (lastView !== undefined && (real - panelAt >= PANEL_EVERY_MS || (!panel.hidden && teams.childElementCount === 0))) {
            panelAt = real;
            const zone = objectiveAt(scene, lastView?.next);
            objective.hidden = !zone;
            if (zone) {
                objective.classList.toggle("live", zone.active);
                const name = zone.decisive ? "决胜据点" : "争夺据点";
                const control = zone.controller ? teamName(scene, zone.controller) + " 控制" : "无控制方";
                objective.textContent = zone.active ? name + " · " + control + " · " + zone.seconds + " 秒 · 每秒 +" + zone.rate + " 分" : name + "预告 · " + zone.seconds + " 秒后开放";
            }
            if (!panel.hidden) {
                renderTeams(teams, scene, lastView.next);
                income.draw(player.timeline, player.time);
                army.draw(player.timeline, player.time);
                feed.render(player.timeline, player.time);
                renderMemos(memos, scene, lastView.notes);
            }
            renderSelection(selection, scene, lastView.next, player.selected, player.perspective);
            if (player.rendererName === "three" && player.selectedUnit(lastView.next.units) >= 0) {
                const shortcut = document.createElement("kbd");
                shortcut.textContent = "C";
                selection.append(shortcut, " 跟拍");
            }
            refreshTooltip();
        }
        if (real - timelineAt >= TIMELINE_EVERY_MS) {
            timelineAt = real;
            drawTimeline(timeline, scene, player.timeline, player.time);
            if (lastView !== undefined) {
                minimap.draw(lastView.next, player.perspective, player.outline());
            }
        }
        requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
}

function start(replay: ArrayBuffer, settings: Settings, retry: () => void): void {
    showNotice("正在打开回放……", false);
    const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
        const data = event.data;
        if (data.type === "scene") {
            launch(parseScene(data.scene), worker, settings).catch((error: unknown) => showNotice(String(error), false));
        } else if (data.type === "error") {
            worker.terminate();
            retry();
            showNotice(data.message, true);
        }
    };
    worker.onerror = (event) => showNotice(`后台线程出错：${event.message}`, true);
    post(worker, { type: "open", replay, budgetMegabytes: settings.budgetMegabytes }, [replay]);
}

async function boot(): Promise<void> {
    const settings = readSettings();
    let started = false;
    const begin = (replay: ArrayBuffer): void => {
        if (!started) {
            started = true;
            start(replay, settings, () => { started = false; });
        }
    };
    byId<HTMLInputElement>("file").addEventListener("change", (event) => {
        const input = event.target as HTMLInputElement;
        const file = input.files?.[0];
        input.value = "";
        file?.arrayBuffer().then(begin, (error: unknown) => showNotice(String(error), true));
    });
    window.addEventListener("dragover", (event) => event.preventDefault());
    window.addEventListener("drop", (event) => {
        event.preventDefault();
        event.dataTransfer?.files[0]?.arrayBuffer().then(begin, (error: unknown) => showNotice(String(error), true));
    });
    const response = await fetch(settings.replay).catch(() => undefined);
    if (started) return;
    if (response === undefined || !response.ok) {
        showNotice("没有找到回放。用 arena view 打开，或选择一个回放文件。", true);
        return;
    }
    begin(await response.arrayBuffer());
}

boot().catch((error: unknown) => showNotice(String(error), true));
