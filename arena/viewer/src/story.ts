import type { Take } from "./director.js";
import type { FeedItem, Highlight } from "./messages.js";
import { playerColor, teamColor } from "./palette.js";
import { eachRecent, visibleTo, visibleUnit, type View } from "./renderer.js";
import { named, playerName } from "./roles.js";
import { objectiveAt, stormAt, type Scene } from "./scene.js";
import { CODES } from "./schema.js";
import type { Notes } from "./store.js";
import type { TimelineState } from "./timeline.js";
import { element, feedText, formatTime, ink, places, swatch, teamLabel, teamName } from "./ui.js";

const EVENT_SECONDS = 4;
// 磁暴和后期加分提前这么多秒预告。
const NOTICE_SECONDS = 20;
// Why: 夹击按 tick 判定，一闪一闪的；取最近两秒里被夹过的单位数，字幕才稳得住。
const PINCER_TICKS = 40;
const PINCER_LEAST = 3;
const PLAN_HOLD_MS = 1500;
// 8 倍速下一帧也只走几个 tick，两帧之间差出这么多就是跳转。
const PLAN_JUMP_TICKS = 50;

type Part = string | { player: number };

export interface Shown {
    take: Take | undefined;
    x: number;
    y: number;
    radius: number;
    speed: number;
    hurried: boolean;
}

function headline(scene: Scene, highlight: Highlight | undefined, view: View, timeline: TimelineState): Part[] {
    if (highlight === undefined) {
        const sides = scene.players.flatMap((player, index): Part[] => (index === 0 ? [{ player: player.id }] : [" 对 ", { player: player.id }]));
        return view.time < 10 * scene.ticksPerSecond ? sides : ["全图 · 暂无交战"];
    }
    const { kind, place, host } = highlight;
    const who = { player: highlight.player };
    const foe = { player: highlight.owner };
    const subject = scene.structure_kinds[highlight.subject];
    const base = subject === "core" ? "主基地" : named(subject);
    if (kind === "zone") return [objectiveAt(scene, view.next)?.decisive ? "决胜据点" : "争夺据点"];
    if (kind === "launch") return [who, " 发射导弹"];
    if (kind === "strike") {
        const stopped = strikeText(view, highlight) === "" ? interception(timeline, highlight, view.time) : undefined;
        if (stopped !== undefined) return [{ player: stopped.player }, " 的防空车拦下了 ", who, " 的导弹"];
        const verb = view.time < highlight.peak ? "飞向" : "命中";
        return highlight.owner === 0 ? [who, view.time < highlight.peak ? " 的导弹正在落下" : " 的导弹落地"] : [who, ` 的导弹${verb} `, foe, subject === undefined ? " 的阵地" : ` 的${base}`];
    }
    if (kind === "plan") return [who, `：${highlight.note}`];
    if (kind === "ace") return [who, ` 的王牌${named(scene.unit_kinds[highlight.subject])}`];
    if (kind === "build" && (subject === "power_plant" || subject === "radar_station")) return [who, ` 占领${base}`];
    if (kind === "build") return [who, place === "core" ? " 的主基地" : place === "field" ? " 的前线工地" : " 在枢纽施工"];
    if (kind === "march") {
        if (highlight.owner === 0) return [who, place === "zone" ? " 的部队赶往据点" : place === "hub" ? " 的部队前往枢纽" : " 的部队正在行军"];
        if (scene.teamOf.get(highlight.owner) === scene.teamOf.get(highlight.player)) return [who, " 的部队返回己方阵地"];
        return [who, " 的部队扑向 ", foe, subject === undefined ? " 的阵地" : ` 的${base}`];
    }
    if (subject === "bridge" && highlight.player !== 0) return [who, " 要炸断这座桥"];
    if (highlight.player === 0 || highlight.owner === 0) return ["交火"];
    if (place === "core" && host === highlight.owner) return [who, " 进攻 ", foe, " 的主基地"];
    // Why: 从野外一路打到主基地的仗，最激烈的一秒在半路上，开头就写袭击主基地对不上画面。
    if (subject === "core") return [who, " 一路打向 ", foe, " 的主基地"];
    if (subject !== undefined) return [who, " 袭击 ", foe, ` 的${base}`];
    return [who, " 与 ", foe, place === "zone" ? " 争夺据点" : " 交火"];
}

function objectiveText(scene: Scene, view: View): string {
    const zone = objectiveAt(scene, view.next);
    if (zone === undefined) return "";
    if (!zone.active) return `${zone.seconds} 秒后开放`;
    return `${zone.controller ? `${teamName(scene, zone.controller)} 控制，每秒 +${zone.rate} 分` : "无人控制"} · 还剩 ${zone.seconds} 秒`;
}

// 磁暴和枢纽后期加分，快到时预告，进行中说明还剩多久。
export function weatherText(scene: Scene, view: View): string {
    const storm = stormAt(scene, view.time, NOTICE_SECONDS);
    if (storm !== undefined) return storm.active ? `磁暴中 · 还剩 ${storm.seconds} 秒` : `磁暴 ${storm.seconds} 秒后来袭`;
    const late = scene.rules.economy.hub_worth;
    if (late === undefined) return "";
    const left = Math.ceil((late.late_ms - view.time * scene.tick_ms) / 1000);
    return left > NOTICE_SECONDS ? "" : left > 0 ? `${left} 秒后枢纽产分升到 ${late.late_pct}%` : `枢纽产分 ${late.late_pct}%`;
}

// 这个看点里的导弹到 time 为止有没有被防空车打掉。
function interception(timeline: TimelineState, highlight: Highlight, time: number): FeedItem | undefined {
    return timeline.story.findLast(({ kind, tick, at }) => kind === "intercepted" && tick <= time && tick >= highlight.from && at?.[0] === highlight.x && at[1] === highlight.y);
}

// 离镜头最近的那枚导弹还有几秒落地。
function strikeText(view: View, highlight: Highlight): string {
    const row = view.next.strikes;
    let best = -1;
    for (let i = 0; i < row.rows; i += 1) {
        const [x, y] = highlight.kind === "launch" ? [row.from_x[i]!, row.from_y[i]!] : [row.x[i]!, row.y[i]!];
        if (Math.hypot(x - highlight.x, y - highlight.y) < 1 && (best < 0 || row.left_ms[i]! < row.left_ms[best]!)) best = i;
    }
    return best < 0 ? "" : `${Math.ceil(row.left_ms[best]! / 1000)} 秒后落地`;
}

// 画面里一座掉了血的建筑：主人是谁，还剩百分之几。
function wounded(scene: Scene, view: View, shown: Shown, kind: string): { owner: number; percent: number } | undefined {
    const s = view.next.structures;
    const wanted = scene.structure_kinds.indexOf(kind);
    for (let i = 0; i < s.rows; i += 1) {
        const near = s.kind[i] === wanted && Math.hypot(s.x[i]! - shown.x, s.y[i]! - shown.y) <= shown.radius;
        if (near && s.hp[i]! < s.hp_max[i]! && visibleTo(s.seen[i]!, s.owner[i]!, scene, view.perspective)) {
            return { owner: s.owner[i]!, percent: Math.ceil((100 * s.hp[i]!) / s.hp_max[i]!) };
        }
    }
    return undefined;
}

function bridgeText(scene: Scene, view: View, shown: Shown): string {
    const bridge = wounded(scene, view, shown, "bridge");
    return bridge === undefined ? "" : `桥体还剩 ${bridge.percent}%`;
}

function pincerText(scene: Scene, view: View, shown: Shown): string {
    const caught = new Map<number, Set<number>>();
    eachRecent(view, PINCER_TICKS, (frame) => {
        const u = frame.units;
        for (let i = 0; i < u.rows; i += 1) {
            if ((u.state[i]! & CODES.unit_state.flanked) === 0 || Math.hypot(u.x[i]! - shown.x, u.y[i]! - shown.y) > shown.radius) continue;
            const team = scene.teamOf.get(u.owner[i]!)!;
            caught.set(team, (caught.get(team) ?? new Set()).add(u.id[i]!));
        }
    });
    const [team, units] = [...caught].sort((a, b) => b[1].size - a[1].size)[0] ?? [0, new Set()];
    return units.size < PINCER_LEAST ? "" : `${teamName(scene, team)} 被两面夹击，${units.size} 个单位护甲失效`;
}

function detailText(scene: Scene, view: View, shown: Shown, highlight: Highlight | undefined): string {
    switch (highlight?.kind) {
        case "build":
            return workText(scene, view, shown);
        case "launch":
        case "strike":
            return strikeText(view, highlight);
        case "ace":
            return `战果 ${highlight.note}`;
        case "fight":
            return pincerText(scene, view, shown) || (scene.structure_kinds[highlight.subject] === "bridge" ? bridgeText(scene, view, shown) : "");
        default:
            return "";
    }
}

// 画面里正在施工的建筑，取进度最快的一座；没有时说在训练什么。
function workText(scene: Scene, view: View, shown: Shown): string {
    const s = view.next.structures;
    let site = -1;
    let trainer = -1;
    for (let i = 0; i < s.rows; i += 1) {
        if (s.owner[i] === 0 || Math.hypot(s.x[i]! - shown.x, s.y[i]! - shown.y) > shown.radius) continue;
        if ((s.state[i]! & CODES.structure_state.built) === 0) {
            if (site < 0 || s.progress[i]! > s.progress[site]!) site = i;
        } else if (s.training[i] !== CODES.no_training && (trainer < 0 || s.training_progress[i]! > s.training_progress[trainer]!)) {
            trainer = i;
        }
    }
    if (site >= 0) return `正在建造${named(scene.structure_kinds[s.kind[site]!])}`;
    return trainer < 0 ? "" : `正在训练${named(scene.unit_kinds[s.training[trainer]!])}`;
}

function recentEvent(scene: Scene, timeline: TimelineState, time: number, shown: Shown): FeedItem | undefined {
    const since = time - EVENT_SECONDS * scene.ticksPerSecond * shown.speed;
    return timeline.story.findLast((item) => {
        // Why: 大规模交战那条写的是打完后的总阵亡数，交战刚开始就显示会提前透露结果；发射和拦下导弹已经写在标题里。
        if (item.tick > time || item.tick < since || item.kind === "battle" || item.kind === "launched") return false;
        if (item.kind === "intercepted" && shown.take?.highlight?.kind === "strike") return false;
        return item.at === null || item.kind === "brownout" || Math.hypot(item.at[0] - shown.x, item.at[1] - shown.y) <= shown.radius;
    });
}

function forces(scene: Scene, view: View, shown: Shown): number[] {
    const u = view.next.units;
    const counts = scene.teams.map(() => 0);
    for (let i = 0; i < u.rows; i += 1) {
        if (scene.rules.units[scene.unit_kinds[u.kind[i]!]!]?.attack === undefined || !visibleUnit(u, i, scene, view.perspective)) continue;
        if (Math.hypot(u.x[i]! - shown.x, u.y[i]! - shown.y) > shown.radius) continue;
        counts[scene.teams.findIndex((team) => team.id === scene.teamOf.get(u.owner[i]!))]! += 1;
    }
    return counts;
}

// Why: 内容只取决于镜头表、显示时刻和这一份画面，暂停或跳回来看到的字幕相同（《引擎实现说明》8.7）。
export class Caption {
    // 字幕正在说的那件事，战场快讯不重复它。
    event: FeedItem | undefined;
    private key = "";

    constructor(
        private readonly node: HTMLElement,
        private readonly scene: Scene,
    ) {}

    render(view: View, timeline: TimelineState, shown: Shown | undefined): void {
        const { scene, node } = this;
        this.event = undefined;
        if (shown === undefined) {
            node.hidden = true;
            return;
        }
        const highlight = shown.take?.highlight;
        const parts = headline(scene, highlight, view, timeline);
        const event = recentEvent(scene, timeline, view.time, shown);
        this.event = event;
        const contested = highlight?.kind === "fight" || highlight?.kind === "march" || highlight?.kind === "zone" || highlight?.kind === "ace";
        const counts = contested ? forces(scene, view, shown) : [];
        const core = highlight?.kind === "fight" ? wounded(scene, view, shown, "core") : undefined;
        const detail = event !== undefined ? feedText(scene, event) : detailText(scene, view, shown, highlight);
        const key = JSON.stringify([parts, detail, counts, core, shown.hurried]);
        node.hidden = false;
        if (key === this.key) return;
        this.key = key;
        const title = element("div", "", "headline");
        if (shown.hurried) title.append(element("i", "快进", ""));
        for (const part of parts) {
            if (typeof part === "string") {
                title.append(part);
                continue;
            }
            const name = element("b", playerName(scene, part.player), "");
            name.style.color = ink(playerColor(scene, part.player));
            title.append(name);
        }
        const nodes: HTMLElement[] = [title];
        // Why: 对比条只在双方都有部队时画，一方没有部队时只写另一方的数量。
        const present = counts.filter((count) => count > 0).length;
        if (present > 0) {
            const row = element("div", "", "forces");
            row.append(element("span", "兵力", ""));
            scene.teams.forEach((team, index) => {
                if (counts[index] === 0) return;
                const color = ink(teamColor(team.id));
                const count = element("b", String(counts[index]), "");
                count.style.color = color;
                const bar = swatch(color, "force");
                bar.style.flexGrow = String(counts[index]);
                if (present === 1) row.append(count);
                else if (index === 0) row.append(count, bar);
                else row.append(bar, count);
            });
            nodes.push(row);
        }
        // Why: 拆一座核心要半分钟，看的就是守方来不来得及，血量要一直在画面上。
        if (core !== undefined) {
            const color = ink(playerColor(scene, core.owner));
            const row = element("div", "", "forces");
            const rail = element("span", "", "vital");
            const fill = swatch(color, "fill");
            fill.style.width = `${core.percent}%`;
            rail.append(fill);
            const left = element("b", `${core.percent}%`, "");
            left.style.color = color;
            row.append(element("span", "核心", ""), rail, left);
            nodes.push(row);
        }
        if (detail !== "") nodes.push(element("div", detail, "detail"));
        node.replaceChildren(...nodes);
    }
}

// 电影视角收起了所有面板，比分、时间和据点放进画面顶部的一条。
// 两队各在打什么主意：脚本最近一次的备注，写在队名下面。
// Why: 有的脚本一秒改好几次备注，每句至少停留一秒半，观众才读得完。跳转以后直接换成那一刻的备注，不留着别的时刻的话。
export class Plans {
    private readonly shown = new Map<number, { text: string; since: number; time: number }>();

    constructor(private readonly scene: Scene) {}

    read(notes: Notes, team: number, now: number, time: number): string {
        const members = this.scene.teams.find((other) => other.id === team)?.members ?? [];
        if (this.scene.teams.length !== 2 || members.length !== 1) return "";
        const text = notes.memos.get(members[0]!) ?? "";
        const shown = this.shown.get(team);
        if (shown !== undefined) {
            const jumped = time < shown.time || time - shown.time > PLAN_JUMP_TICKS;
            shown.time = time;
            if (shown.text === text || (!jumped && now - shown.since < PLAN_HOLD_MS)) return shown.text;
        }
        this.shown.set(team, { text, since: now, time });
        return text;
    }
}

export class Scoreboard {
    private readonly plans: Plans;
    private key = "";

    constructor(
        private readonly node: HTMLElement,
        private readonly scene: Scene,
    ) {
        this.plans = new Plans(scene);
    }

    render(view: View): void {
        const { scene, node } = this;
        const { teams, players } = view.next;
        const zone = objectiveText(scene, view);
        const weather = weatherText(scene, view);
        const clock = formatTime(scene, view.time);
        // Why: 两队对战时各占一边不换位置；三队以上按此刻的名次从左到右排。
        const ranked = places(view.next);
        const order = teams.rows > 2 ? ranked : ranked.sort((a, b) => a.team - b.team);
        const economy = order.map(({ team }) => {
            let income = 0;
            let pop = 0;
            for (let at = 0; at < players.rows; at += 1) {
                if (players.team[at] !== team) continue;
                income += players.income[at]!;
                pop += players.pop[at]!;
            }
            return `能量 +${income}/s · 人口 ${pop}`;
        });
        const now = performance.now();
        const plans = order.map(({ team }) => this.plans.read(view.notes, team, now, view.time));
        const key = [clock, zone, weather, ...order.flatMap(({ team, vp, out, dim }) => [team, vp, out, dim]), ...economy, ...plans].join("|");
        if (key === this.key) return;
        this.key = key;
        const sides = order.map(({ team, vp, out, dim }, row) => {
            const color = ink(teamColor(team));
            const side = element("div", "", out ? "side out" : "side");
            side.style.borderColor = color;
            const fill = swatch(color, "fill");
            fill.style.width = `${Math.min(vp / Math.max(scene.vp_goal, 1), 1) * 100}%`;
            const who = element("span", "", "who");
            const name = element("strong", teamLabel(scene, team), "");
            who.title = name.textContent;
            if (order.length > 2) who.append(element("i", String(row + 1), "rank"));
            who.append(name);
            if (out || dim) who.append(element("em", out ? "出局" : "限电", ""));
            side.append(fill, who, element("b", String(vp), ""), element("small", economy[row]!, "economy"), element("small", plans[row]!, "plan"));
            return side;
        });
        const middle = element("div", clock, "clock");
        if (zone !== "") middle.append(element("small", `据点 ${zone}`, "zone"));
        if (weather !== "") middle.append(element("small", weather, ""));
        const half = Math.ceil(sides.length / 2);
        node.replaceChildren(...sides.slice(0, half), middle, ...sides.slice(half));
    }
}
