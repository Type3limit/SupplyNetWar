import type { FeedItem, TeamSample, TimelineMarker } from "./messages.js";
import { css, playerColor, teamColor, type Rgb } from "./palette.js";
import { visibleTo } from "./renderer.js";
import { describeObject, named, playerName, type Description } from "./roles.js";
import { hubRate, hubWorth, objectiveAt, paletteKey, type Scene } from "./scene.js";
import { CODES, type Frame } from "./schema.js";
import type { Notes } from "./store.js";
import type { TimelineState } from "./timeline.js";

const FEED_ITEMS = 10;
const CHART_SURFACE = "#101b24";
const CHART_GRID = "#263542";
const CHART_INK = "#9badba";
const NEUTRAL = "#8994a2";

const MARKER_COLOR: Record<TimelineMarker["kind"], string> = {
    battle: "#f4a259",
    outage: "#8fa3bf",
    core: "#f07167",
    eliminated: "#ffffff",
    strike: "#ffe066",
};

export const MARKER_LABEL: Record<TimelineMarker["kind"], string> = {
    battle: "大规模交战",
    outage: "大面积断电",
    core: "核心被毁",
    eliminated: "出局",
    strike: "导弹落地",
};

export function ink([r, g, b]: Rgb): string {
    return css([r * 0.82 + 0.18, g * 0.80 + 0.20, b * 0.78 + 0.22], 1);
}

export function formatTime(scene: Scene, tick: number): string {
    const seconds = Math.max(0, Math.floor((tick * scene.tick_ms) / 1000));
    return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function fitCanvas(canvas: HTMLCanvasElement): CanvasRenderingContext2D | undefined {
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
    }
    const context = canvas.getContext("2d") ?? undefined;
    context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    return context;
}

export function drawTimeline(canvas: HTMLCanvasElement, scene: Scene, timeline: TimelineState, time: number): void {
    const context = fitCanvas(canvas);
    if (context === undefined) {
        return;
    }
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const last = Math.max(scene.last_tick, 1);
    const x = (tick: number): number => (tick / last) * width;
    context.clearRect(0, 0, width, height);
    context.fillStyle = "rgb(150 184 214 / 7%)";
    context.fillRect(0, 0, x(timeline.scouted), height);
    context.fillStyle = "rgb(150 184 214 / 11%)";
    context.fillRect(0, 0, x(time), height);
    context.strokeStyle = "#253441";
    context.fillStyle = "#93aaba";
    context.font = "11px Consolas, monospace";
    const minute = (60 * 1000) / scene.tick_ms;
    for (let tick = minute; tick < last; tick += minute) {
        context.beginPath();
        context.moveTo(x(tick), 0);
        context.lineTo(x(tick), height);
        context.stroke();
        if (Math.round(tick / minute) % 5 === 0) {
            context.fillText(formatTime(scene, tick), x(tick) + 3, height - 4);
        }
    }
    let top = 1;
    for (const sample of timeline.samples) {
        for (const team of sample.teams) {
            top = Math.max(top, team.worth);
        }
    }
    scene.teams.forEach((team, index) => {
        context.strokeStyle = ink(teamColor(team.id));
        context.lineWidth = 1.5;
        context.beginPath();
        timeline.samples.forEach((sample, at) => {
            const worth = sample.teams[index]?.worth ?? 0;
            const y = height - 14 - (worth / top) * (height - 26);
            if (at === 0) {
                context.moveTo(x(sample.tick), y);
            } else {
                context.lineTo(x(sample.tick), y);
            }
        });
        context.stroke();
        const lastSample = timeline.samples.at(-1);
        if (lastSample === undefined) return;
        context.lineTo(x(lastSample.tick), height - 14);
        context.lineTo(0, height - 14);
        context.fillStyle = css(teamColor(team.id), 0.08);
        context.fill();
    });
    for (const marker of timeline.markers) {
        context.fillStyle = MARKER_COLOR[marker.kind];
        const mx = x(marker.tick);
        context.beginPath();
        context.moveTo(mx - 5, 0);
        context.lineTo(mx + 5, 0);
        context.lineTo(mx, 9);
        context.closePath();
        context.fill();
    }
    context.fillStyle = "#ffce82";
    context.beginPath();
    context.moveTo(x(time) - 5, 0);
    context.lineTo(x(time) + 5, 0);
    context.lineTo(x(time) + 5, 5);
    context.lineTo(x(time), 11);
    context.lineTo(x(time) - 5, 5);
    context.closePath();
    context.fill();
    context.strokeStyle = "#ffce82";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(x(time), 0);
    context.lineTo(x(time), height);
    context.stroke();
}

export function markerNear(canvas: HTMLCanvasElement, scene: Scene, timeline: TimelineState, px: number, py: number): TimelineMarker | undefined {
    if (py > 14) {
        return undefined;
    }
    const width = canvas.clientWidth;
    const last = Math.max(scene.last_tick, 1);
    return timeline.markers.find((marker) => Math.abs((marker.tick / last) * width - px) <= 6);
}

export function tickAt(canvas: HTMLCanvasElement, scene: Scene, px: number): number {
    return Math.round(Math.min(Math.max(px / canvas.clientWidth, 0), 1) * scene.last_tick);
}

export class Minimap {
    private readonly terrain = document.createElement("canvas");

    constructor(
        private readonly canvas: HTMLCanvasElement,
        private readonly scene: Scene,
    ) {
        const side = scene.map.side;
        this.terrain.width = side;
        this.terrain.height = side;
        const painter = this.terrain.getContext("2d");
        if (painter === null) {
            return;
        }
        const colors: Record<string, [number, number, number]> = {
            plain: [35, 51, 54],
            wall: [15, 27, 32],
            river: [38, 109, 141],
            ore: [78, 169, 159],
            hub: [172, 134, 95],
            high: [77, 88, 78],
            cliff: [119, 116, 96],
            ramp: [150, 144, 107],
            ford: [129, 166, 175],
        };
        const image = painter.createImageData(side, side);
        for (let cell = 0; cell < side * side; cell += 1) {
            const rgb = colors[paletteKey(scene, cell)] ?? [26, 31, 37];
            image.data.set([rgb[0], rgb[1], rgb[2], 255], cell * 4);
        }
        painter.putImageData(image, 0, 0);
    }

    draw(frame: Frame, perspective: number, outline: readonly [number, number][]): void {
        const context = fitCanvas(this.canvas);
        if (context === undefined) {
            return;
        }
        const size = this.canvas.clientWidth;
        const scale = size / this.scene.extent;
        context.imageSmoothingEnabled = false;
        context.drawImage(this.terrain, 0, 0, size, size);
        context.lineWidth = 1;
        context.strokeStyle = "rgba(181,211,224,0.12)";
        context.beginPath();
        for (let i = 1; i < 8; i += 1) {
            const off = Math.round(i * size / 8) + 0.5;
            context.moveTo(off, 0);
            context.lineTo(off, size);
            context.moveTo(0, off);
            context.lineTo(size, off);
        }
        context.stroke();
        const structures = frame.structures;
        const core = this.scene.structure_kinds.indexOf("core");
        for (let index = 0; index < structures.rows; index += 1) {
            if (this.scene.structure_kinds[structures.kind[index]!] === "tree" || !visibleTo(structures.seen[index]!, structures.owner[index]!, this.scene, perspective)) {
                continue;
            }
            const half = Math.max(structures.half[index]! * scale, 1.5);
            const x = structures.x[index]! * scale;
            const y = structures.y[index]! * scale;
            context.fillStyle = ink(playerColor(this.scene, structures.owner[index]!));
            context.fillRect(x - half, y - half, half * 2, half * 2);
            if (structures.kind[index] === core) {
                context.strokeStyle = context.fillStyle;
                context.beginPath();
                context.arc(x, y, half + 3.5, 0, 2 * Math.PI);
                context.stroke();
            }
        }
        const objective = objectiveAt(this.scene, frame);
        if (objective) {
            context.strokeStyle = objective.active ? "#ffc45e" : "#63ccff";
            context.lineWidth = 2;
            context.beginPath();
            context.arc(objective.at.x * scale, objective.at.y * scale, objective.radius * scale, 0, Math.PI * 2);
            context.stroke();
        }
        const units = frame.units;
        for (let index = 0; index < units.rows; index += 1) {
            if (units.order[index] === CODES.order.sheltered || !visibleTo(units.seen[index]!, units.owner[index]!, this.scene, perspective)) {
                continue;
            }
            context.fillStyle = ink(playerColor(this.scene, units.owner[index]!));
            context.fillRect(units.x[index]! * scale - 1, units.y[index]! * scale - 1, 2, 2);
        }
        context.strokeStyle = "#f4eddd";
        context.lineWidth = 1;
        context.beginPath();
        outline.forEach(([x, y], index) => (index === 0 ? context.moveTo(x * scale, y * scale) : context.lineTo(x * scale, y * scale)));
        context.closePath();
        context.stroke();
        context.rect(0, 0, size, size);
        context.fillStyle = "rgba(2, 7, 13, 0.34)";
        context.fill("evenodd");
    }

    worldAt(px: number, py: number): [number, number] {
        const scale = this.scene.extent / this.canvas.clientWidth;
        return [px * scale, py * scale];
    }
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className !== "") {
        node.className = className;
    }
    return node;
}

function meter(fraction: number, color: string): HTMLElement {
    const outer = element("div", "", "meter");
    const inner = element("div", "", "");
    inner.style.width = `${Math.round(Math.min(Math.max(fraction, 0), 1) * 100)}%`;
    inner.style.background = color;
    outer.append(inner);
    return outer;
}

export function swatch(color: string, className: string): HTMLElement {
    const node = element("span", "", className);
    node.style.background = color;
    return node;
}

export function teamName(scene: Scene, team: number): string {
    const members = scene.teams.find((entry) => entry.id === team)?.members ?? [];
    return members.length === 1 ? playerName(scene, members[0]!) : `队伍 ${team}`;
}

// 一队里都有谁：记分牌、名次和视野的选项要让人认得出是哪些脚本。
export function teamLabel(scene: Scene, team: number): string {
    const members = scene.teams.find((entry) => entry.id === team)?.members ?? [];
    if (members.length === 0) return `队伍 ${team}`;
    const names = members.map((id) => playerName(scene, id));
    return names.length <= 2 ? names.join(" + ") : `${names[0]} 等 ${names.length} 人`;
}

export interface Place {
    team: number;
    vp: number;
    worth: number;
    out: boolean;
    dim: boolean;
}

// 此刻各队的名次：出局的排在最后，其余先比胜利点，再比净资产。dim 是有队员正在限电。
export function places(frame: Frame): Place[] {
    const { teams, players } = frame;
    const rows = Array.from({ length: teams.rows }, (_, row): Place => {
        const team = teams.id[row]!;
        const states = Array.from(players.state).filter((_, at) => players.team[at] === team);
        return {
            team,
            vp: teams.vp[row]!,
            worth: teams.worth[row]!,
            out: states.length > 0 && states.every((state) => (state & CODES.player_state.eliminated) !== 0),
            dim: states.some((state) => (state & CODES.player_state.brownout) !== 0),
        };
    });
    return rows.sort((a, b) => Number(a.out) - Number(b.out) || b.vp - a.vp || b.worth - a.worth || a.team - b.team);
}

export function countAtOrBefore(list: readonly { tick: number }[], tick: number): number {
    let low = 0;
    let high = list.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (list[middle]!.tick <= tick) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    return low;
}

function race(scene: Scene, frame: Frame, row: number): string {
    const team = frame.teams.id[row]!;
    const vp = frame.teams.vp[row]!;
    const hub = scene.structure_kinds.indexOf("hubstation");
    const s = frame.structures;
    const t = scene.rules.tactics;
    const objective = objectiveAt(scene, frame);
    let points = objective?.controller === team && objective.active ? objective.rate : 0;
    for (let i = 0; i < s.rows; i++) {
        if (s.kind[i] === hub && scene.teamOf.get(s.owner[i]!) === team) points += hubRate(scene, frame, i);
    }
    if (t) {
        const o = frame.occupations;
        for (let i = 0; i < o.rows; i++) {
            if (o.team[i] !== team || o.held_ms[i]! < t.occupy_ms) continue;
            points += scene.rules.economy.hub_vp * Math.floor(t.occupy_pct * hubWorth(scene, frame.tick, o.x[i]!, o.y[i]!) / 100) / 100;
        }
    }
    const rate = Math.round(points * 100) / 100;
    if (vp >= scene.vp_goal) {
        return `每秒 +${rate} · 已到门槛`;
    }
    if (rate === 0) {
        return "每秒 +0 · 没有在产的枢纽站";
    }
    const eta = frame.tick + Math.ceil((scene.vp_goal - vp) / rate) * scene.ticksPerSecond;
    const limit = scene.max_time_ms / scene.tick_ms;
    return eta > limit ? `每秒 +${rate} · 时限内达不到` : `每秒 +${rate} · 预计 ${formatTime(scene, eta)} 到门槛`;
}

export function renderTeams(target: HTMLElement, scene: Scene, frame: Frame): void {
    const heading = element("h3", "胜利点", "");
    heading.append(element("small", `目标 ${scene.vp_goal}`, ""));
    const nodes: HTMLElement[] = [heading];
    for (let index = 0; index < frame.teams.rows; index += 1) {
        const team = frame.teams.id[index]!;
        const color = ink(teamColor(team));
        const total = frame.teams.vp[index]!;
        const box = element("div", "", "team");
        const name = element("div", "", "name");
        const label = element("span", "", "who");
        label.append(swatch(color, "swatch"), element("strong", teamName(scene, team), ""));
        label.title = scene.players.filter((player) => player.team === team).map((player) => player.name).join("，");
        const score = element("span", "", "score");
        score.append(element("b", String(total), ""), ` / ${scene.vp_goal}`);
        name.append(label, score);
        box.append(name, meter(total / Math.max(scene.vp_goal, 1), color));
        const single = scene.teams.find((entry) => entry.id === team)?.members.length === 1;
        for (let at = 0; at < frame.players.rows; at += 1) {
            if (frame.players.team[at] !== team) continue;
            const id = frame.players.id[at]!;
            const state = frame.players.state[at]!;
            const out = (state & CODES.player_state.eliminated) !== 0 ? "出局" : (state & CODES.player_state.brownout) !== 0 ? "断电" : "";
            if (!single || out !== "") {
                const member = element("div", single ? out : `${playerName(scene, id)} ${out}`, "who");
                member.style.color = ink(playerColor(scene, id));
                if (single) label.append(member);
                else box.append(member);
            }
            const stats = element("div", "", "player");
            stats.append(element("span", `能量 ${frame.players.energy[at]} (+${frame.players.income[at]}/s)`, ""), element("span", `人口 ${frame.players.pop[at]}`, ""));
            if (single) stats.append(element("span", `净资产 ${frame.teams.worth[index]}`, ""));
            box.append(stats);
        }
        if (!single) box.append(element("div", `净资产 ${frame.teams.worth[index]}`, "player"));
        box.append(element("div", race(scene, frame, index), "race"));
        nodes.push(box);
    }
    target.replaceChildren(...nodes);
}

function describeNodes(scene: Scene, description: Description): HTMLElement[] {
    const owner = element("div", "", "owner");
    owner.append(swatch(css(playerColor(scene, description.owner), 1), "swatch"), element("span", playerName(scene, description.owner), ""));
    return [element("div", description.title, "title"), owner, element("div", description.role, "role"), ...description.lines.map((line) => element("div", line, "player"))];
}

export function renderSelection(target: HTMLElement, scene: Scene, frame: Frame, selected: number, perspective: number): void {
    if (selected === 0) {
        if (!target.hidden) target.hidden = true;
        return;
    }
    const description = describeObject(scene, frame, selected, perspective);
    const body = description === undefined ? [element("div", `#${selected} 已不在场上`, "player")] : describeNodes(scene, description);
    target.hidden = false;
    target.replaceChildren(...body);
}

export class Tooltip {
    private key = "";

    constructor(
        private readonly node: HTMLElement,
        private readonly scene: Scene,
    ) {}

    show(frame: Frame, perspective: number, id: number, x: number, y: number, width: number, height: number): void {
        const description = id === 0 ? undefined : describeObject(this.scene, frame, id, perspective);
        if (description === undefined) {
            this.hide();
            return;
        }
        const key = JSON.stringify(description);
        if (key !== this.key) {
            this.key = key;
            this.node.replaceChildren(...describeNodes(this.scene, description));
        }
        this.node.hidden = false;
        const left = Math.max(8, Math.min(x + 16, width - this.node.offsetWidth - 8));
        const top = Math.max(8, Math.min(y + 16, height - this.node.offsetHeight - 8));
        this.node.style.transform = `translate(${left}px, ${top}px)`;
    }

    hide(): void {
        this.node.hidden = true;
        this.key = "";
    }
}

function niceCeiling(value: number): number {
    const power = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
    const step = [1, 2, 2.5, 5, 10].find((candidate) => candidate * power >= value) ?? 10;
    return step * power;
}

function compact(value: number): string {
    return value >= 10000 ? `${Math.round(value / 1000)}K` : String(Math.round(value));
}

// Why: 横轴固定为整局长度，曲线只画到显示时刻；纵轴取到显示时刻为止的最大值向上取整，避免提前透露后面的走势。
export class Curve {
    private hover: number | undefined;
    private key = "";

    constructor(
        private readonly canvas: HTMLCanvasElement,
        private readonly readout: HTMLElement,
        private readonly scene: Scene,
        private readonly measure: (sample: TeamSample) => number,
    ) {
        canvas.addEventListener("pointermove", (event) => {
            this.hover = event.offsetX;
        });
        canvas.addEventListener("pointerleave", () => {
            this.hover = undefined;
        });
    }

    draw(timeline: TimelineState, time: number): void {
        const context = fitCanvas(this.canvas);
        if (context === undefined) {
            return;
        }
        const width = this.canvas.clientWidth;
        const height = this.canvas.clientHeight;
        const samples = timeline.samples.slice(0, countAtOrBefore(timeline.samples, Math.ceil(time)));
        let peak = 1;
        for (const sample of samples) {
            for (const team of sample.teams) {
                peak = Math.max(peak, this.measure(team));
            }
        }
        const top = niceCeiling(peak);
        const left = 6;
        const right = width - 7;
        const ceiling = 14;
        const floor = height - 6;
        const x = (tick: number): number => left + (tick / Math.max(this.scene.last_tick, 1)) * (right - left);
        const y = (value: number): number => floor - (value / top) * (floor - ceiling);
        context.fillStyle = CHART_SURFACE;
        context.fillRect(0, 0, width, height);
        context.lineWidth = 1;
        context.strokeStyle = CHART_GRID;
        for (const value of [0, top / 2, top]) {
            context.beginPath();
            context.moveTo(left, Math.round(y(value)) + 0.5);
            context.lineTo(right, Math.round(y(value)) + 0.5);
            context.stroke();
        }
        context.fillStyle = CHART_INK;
        context.font = "10px system-ui, sans-serif";
        context.textBaseline = "bottom";
        context.fillText(compact(top), left, ceiling - 2);
        context.lineWidth = 2;
        context.lineJoin = "round";
        context.lineCap = "round";
        this.scene.teams.forEach((team, index) => {
            context.strokeStyle = ink(teamColor(team.id));
            context.beginPath();
            samples.forEach((sample, at) => {
                const value = this.measure(sample.teams[index] ?? sample.teams[0]!);
                if (at === 0) {
                    context.moveTo(x(sample.tick), y(value));
                } else {
                    context.lineTo(x(sample.tick), y(value));
                }
            });
            context.stroke();
        });
        const focus = this.focus(samples, left, right);
        if (focus === undefined) {
            this.show(undefined);
            return;
        }
        if (focus !== samples[samples.length - 1]) {
            context.strokeStyle = CHART_INK;
            context.lineWidth = 1;
            context.beginPath();
            context.moveTo(Math.round(x(focus.tick)) + 0.5, ceiling);
            context.lineTo(Math.round(x(focus.tick)) + 0.5, floor);
            context.stroke();
        }
        this.scene.teams.forEach((team, index) => {
            const value = this.measure(focus.teams[index] ?? focus.teams[0]!);
            context.fillStyle = CHART_SURFACE;
            context.beginPath();
            context.arc(x(focus.tick), y(value), 6, 0, Math.PI * 2);
            context.fill();
            context.fillStyle = ink(teamColor(team.id));
            context.beginPath();
            context.arc(x(focus.tick), y(value), 4, 0, Math.PI * 2);
            context.fill();
        });
        this.show(focus);
    }

    private focus(samples: TimelineState["samples"], left: number, right: number): TimelineState["samples"][number] | undefined {
        if (samples.length === 0) {
            return undefined;
        }
        if (this.hover === undefined) {
            return samples[samples.length - 1];
        }
        const tick = ((this.hover - left) / Math.max(right - left, 1)) * this.scene.last_tick;
        const after = Math.min(countAtOrBefore(samples, tick), samples.length - 1);
        const before = Math.max(after - 1, 0);
        return Math.abs(samples[before]!.tick - tick) <= Math.abs(samples[after]!.tick - tick) ? samples[before] : samples[after];
    }

    private show(focus: TimelineState["samples"][number] | undefined): void {
        const values = focus === undefined ? [] : this.scene.teams.map((_, index) => this.measure(focus.teams[index] ?? focus.teams[0]!));
        const key = focus === undefined ? "" : `${focus.tick}|${values.join(",")}`;
        if (key === this.key && this.readout.childElementCount > 0) {
            return;
        }
        this.key = key;
        if (focus === undefined) {
            this.readout.replaceChildren(element("span", "暂无数据", "player"));
            return;
        }
        const nodes: HTMLElement[] = [element("span", formatTime(this.scene, focus.tick), "when")];
        this.scene.teams.forEach((team, index) => {
            const entry = element("span", "", "entry");
            entry.append(swatch(ink(teamColor(team.id)), "key"), element("strong", String(values[index]), ""), element("span", teamName(this.scene, team.id), ""));
            entry.title = teamName(this.scene, team.id);
            nodes.push(entry);
        });
        this.readout.replaceChildren(...nodes);
    }
}

export function feedText(scene: Scene, item: FeedItem): string {
    const who = playerName(scene, item.player);
    switch (item.kind) {
        case "built":
            return `${who} 建成${named(scene.structure_kinds[item.subject])}`;
        case "destroyed": {
            const kinds = item.by_class === CODES.class.structure ? scene.structure_kinds : scene.unit_kinds;
            const weapon = kinds[item.by_kind] === "silo" ? "导弹" : named(kinds[item.by_kind]);
            const subject = scene.structure_kinds[item.subject];
            if (subject === "bridge" && item.player === 0) return item.by === 0 ? "一座桥塌了" : `${playerName(scene, item.by)} 的${weapon}炸断了一座桥`;
            const by = item.by === 0 ? "被拆除" : `被 ${playerName(scene, item.by)} 的${weapon}摧毁`;
            return `${who} 的${named(subject)}${by}${item.count > 0 ? `，${item.count} 座建筑断电` : ""}`;
        }
        case "outage":
            return `${teamName(scene, item.team)} ${item.count} 座建筑断电`;
        case "battle":
            return `大规模交战，阵亡 ${item.count}（${item.losses.map((lost, index) => `${teamName(scene, index + 1)} ${lost}`).join("，")}）`;
        case "brownout":
            return `${who} 进入限电`;
        case "first_unit":
            return `${who} 首次出动${named(scene.unit_kinds[item.subject])}`;
        case "lead":
            return `${teamName(scene, item.team)} 的胜利点超过 ${teamName(scene, item.other)}`;
        case "eliminated":
            return `${teamName(scene, item.team)} 出局`;
        case "claimed":
            return `${who} 占领了${named(scene.structure_kinds[item.subject])}`;
        case "armed":
            return `${who} 的导弹充能完毕`;
        case "launched":
            return `${who} 发射了导弹`;
        case "struck":
            return `${who} 的导弹落地，${item.count === 0 ? "没有炸到东西" : `摧毁 ${item.count} 个目标（${item.losses.flatMap((lost, index) => lost === 0 ? [] : `${teamName(scene, index + 1)} ${lost}`).join("，")}）`}`;
        case "intercepted":
            return `${who} 的防空车拦下了 ${playerName(scene, item.other)} 的导弹`;
        case "storm":
            return "磁暴来袭，线路缩短，视野变小";
        case "promoted":
            return `${who} 的${named(scene.unit_kinds[item.subject])}取得第 ${item.count} 个战果`;
    }
}

export function feedColor(scene: Scene, item: FeedItem): string {
    if (item.player !== 0) {
        return css(playerColor(scene, item.player), 1);
    }
    return item.team === 0 ? NEUTRAL : css(teamColor(item.team), 1);
}

export class Feed {
    private key = "";
    private shown: FeedItem[] = [];

    constructor(
        private readonly target: HTMLElement,
        private readonly scene: Scene,
        onPick: (item: FeedItem) => void,
    ) {
        target.addEventListener("click", (event) => {
            const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-index]") : null;
            const item = row === null ? undefined : this.shown[Number(row.dataset["index"])];
            if (item !== undefined) {
                onPick(item);
            }
        });
    }

    render(timeline: TimelineState, time: number): void {
        const end = countAtOrBefore(timeline.story, Math.ceil(time));
        const key = `${end}:${timeline.story.length}`;
        if (key === this.key) {
            return;
        }
        this.key = key;
        this.shown = timeline.story.slice(Math.max(0, end - FEED_ITEMS), end).reverse();
        if (this.shown.length === 0) {
            this.target.replaceChildren(element("div", "暂无", "player"));
            return;
        }
        this.target.replaceChildren(
            ...this.shown.map((item, index) => {
                const row = element("button", "", "item");
                row.type = "button";
                row.dataset["index"] = String(index);
                row.append(element("span", formatTime(this.scene, item.tick), "when"), swatch(feedColor(this.scene, item), "swatch"), element("span", feedText(this.scene, item), "text"));
                return row;
            }),
        );
    }
}

export function renderMemos(target: HTMLElement, scene: Scene, notes: Notes): void {
    target.hidden = notes.memos.size === 0;
    if (target.hidden) return;
    const nodes: HTMLElement[] = [element("h3", "脚本记录", "")];
    for (const [player, memo] of [...notes.memos].sort((a, b) => a[0] - b[0])) {
        const box = element("div", "", "memo");
        const name = element("div", playerName(scene, player), "");
        name.style.color = ink(playerColor(scene, player));
        box.append(name, element("div", memo, ""));
        nodes.push(box);
    }
    target.replaceChildren(...nodes);
}
