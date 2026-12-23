import { clampCamera, type Camera } from "./camera.js";
import type { Highlight, Hotspot } from "./messages.js";
import type { Tempo } from "./tempo.js";
import type { TimelineState } from "./timeline.js";

// Why: 数值取自《引擎实现说明》8.7 的自动导播。这里的秒都是真实秒，倍速播放时一个镜头停留的时间不变，看到的比赛时间变长。
const WINDOW_TICKS = 20;
const LEAD = 4;
const TAIL = 3;
const HOLD = 5;
const BORED = 14;
const BOREDOM = 0.8;
const EASE_COST = 1;
const CUT_COST = 4;
const OPENING = 4;
const EASE_SECONDS = 1.2;
const NEAR_CELLS = 26;
const PIN_SECONDS = 6;
// 开火的地方挪得比这么多格还远，才算边打边走。
const RUNNING_CELLS = 16;
// 快放时交火的位置最多取前后这么多 tick 的平均，再长镜头就跟不上了。
const FIGHT_TICKS = 360;
// 斜着看时竖直方向被压缩的比例，用来算画面上下能装下多少格。
const TILT = 0.75;
const HIGHEST = Math.PI / 3;
// 拍导弹升空和落下时：取景多宽（格）、俯角、画面中心抬多高（格）。
const SKYWARD = { span: 52, elevation: 0.2, rise: 11 } as const;

export interface Stage {
    extent: number;
    cell: number;
    lastTick: number;
    tempo: Tempo;
    aspect: number;
    covered: number;
    whole: Camera;
    cinematic: boolean;
    perspective: number;
    teamOf: ReadonlyMap<number, number>;
    tilt(x: number, y: number): number;
}

export interface Pose {
    camera: Camera;
    bearing: number;
    elevation: number;
    rise: number;
}

export interface Take {
    from: number;
    to: number;
    highlight: Highlight | undefined;
    spots: readonly Hotspot[];
    tilts: readonly number[];
}

interface Candidate {
    highlight: Highlight | undefined;
    spots: readonly Hotspot[];
    first: number;
    worth: number[];
}

interface Guess {
    candidate: Candidate;
    since: number;
    score: number;
    before: Guess | undefined;
}

function clamp(value: number, low: number, high: number): number {
    return Math.min(Math.max(value, low), high);
}

function smooth(value: number): number {
    const k = clamp(value, 0, 1);
    return k * k * (3 - 2 * k);
}

// 时刻早就定好的看点，镜头不必提前去等。
function scheduled(highlight: Highlight): boolean {
    return highlight.kind === "launch" || highlight.kind === "strike" || highlight.kind === "plan" || highlight.kind === "ace";
}

function moving(highlight: Highlight): boolean {
    return highlight.kind === "march" || highlight.kind === "ace";
}

function concerns(highlight: Highlight, stage: Stage): boolean {
    // Why: 据点、发射井和导弹谁都看得见（规则 5.10）。
    if (stage.perspective === 0 || highlight.kind === "zone" || highlight.kind === "launch" || highlight.kind === "strike") return true;
    const ours = (player: number): boolean => stage.teamOf.get(player) === stage.perspective;
    return ours(highlight.player) || (highlight.kind === "fight" && ours(highlight.owner));
}

// Why: 分数取平方根，一场大战不会因为开火次数多就压过所有事；逼近主基地、朝敌方去的行军比平时更值得看。
function appeal(highlight: Highlight, score: number, stage: Stage): number {
    const root = Math.sqrt(score);
    switch (highlight.kind) {
        case "fight":
            return (2 + root) * (highlight.place === "core" ? 1.2 : 1);
        case "zone":
            return score > 0 ? 2 + 0.6 * Math.min(score, 8) : 0.8;
        case "march": {
            if (highlight.owner === 0) return 0.9 + 0.35 * root;
            const home = stage.teamOf.get(highlight.owner) === stage.teamOf.get(highlight.player);
            return home ? 0.4 + 0.2 * root : 1.4 + 0.45 * root;
        }
        case "build":
            return 0.7 + 0.35 * root;
        case "launch":
            return 6;
        case "strike":
            return 10;
        case "plan":
            return 2.4;
        case "ace":
            return 1.9;
    }
}

function candidatesOf(timeline: TimelineState, stage: Stage, steps: number): Candidate[] {
    const spots: Hotspot[][] = timeline.highlights.map(() => []);
    for (const spot of timeline.hotspots) spots[spot.highlight]?.push(spot);
    const { tempo } = stage;
    const found: Candidate[] = [{ highlight: undefined, spots: [], first: 0, worth: Array.from({ length: steps }, (_, at) => (at < OPENING ? 6 : 0.4)) }];
    timeline.highlights.forEach((highlight, index) => {
        if (!concerns(highlight, stage)) return;
        const own = spots[index]!;
        const begin = Math.floor(tempo.seconds(highlight.from));
        const end = Math.ceil(tempo.seconds(highlight.to));
        const first = Math.max(begin - (scheduled(highlight) ? 0 : LEAD), 0);
        const scores = new Array<number>(end - begin + 2).fill(0);
        for (const spot of own) scores[Math.floor(tempo.seconds(spot.tick)) - begin + 1]! += (spot.score * WINDOW_TICKS) / tempo.rate(spot.tick);
        // Why: 据点开放前几秒才值得切过去，刚开放的几秒不管有没有人都要交代一下。
        const opening = highlight.kind === "zone" ? Math.floor(tempo.seconds(highlight.peak)) : -Infinity;
        const worth: number[] = [];
        for (let at = first; at < Math.min(end + TAIL + HOLD, steps); at += 1) {
            const k = at - begin + 1;
            if (at < begin) {
                worth.push(highlight.kind === "zone" ? 0 : 1.2 + 0.4 * (LEAD - begin + at));
            } else if (at >= end) {
                worth.push(at < end + TAIL ? 1 : 0);
            } else if (at < opening) {
                worth.push(at < opening - 3 ? 0.3 : 2);
            } else {
                const score = (scores[k - 1]! + scores[k]! + (scores[k + 1] ?? 0)) / 3;
                worth.push(appeal(highlight, score, stage) + (at < opening + HOLD ? 1.5 : 0));
            }
        }
        found.push({ highlight, spots: own, first, worth });
    });
    return found;
}

// 热点的位置是哪一刻的：行军和王牌记的是窗口末尾走到的地方，其余的记窗口里各件事的平均位置。
function moment(highlight: Highlight, spot: Hotspot): number {
    return spot.tick + (moving(highlight) ? WINDOW_TICKS : WINDOW_TICKS / 2);
}

function presence(spot: Hotspot, late: number): number {
    return Math.sqrt(spot.score) / (1 + late * late) ** 2;
}

// Why: 位置取前后几秒热点的加权平均，是显示时刻的光滑函数：暂停和跳转都得到同一个画面，也不会跟着每次开火抖动。
function middle(highlight: Highlight, spots: readonly Hotspot[], time: number, settle: number, cell: number): { x: number; y: number } {
    let [total, x, y, late, spread, alongX, alongY] = [0, 0, 0, 0, 0, 0, 0];
    for (const spot of spots) {
        const at = (moment(highlight, spot) - time) / settle;
        const weight = presence(spot, at);
        total += weight;
        x += spot.x * weight;
        y += spot.y * weight;
        late += at * weight;
        spread += at * at * weight;
        alongX += at * spot.x * weight;
        alongY += at * spot.y * weight;
    }
    if (total === 0) return { x: highlight.x, y: highlight.y };
    [x, y, late] = [x / total, y / total, late / total];
    // Why: 部队一直在走，镜头刚切过来时只有后面几秒的热点，平均位置会跑到部队前面去；改按加权的直线拟合取部队这一刻的位置，离热点太远时不再往外推。
    // 交火只在边打边走时才这样跟，原地对射时画面不跟着开火的地方来回晃。
    const variance = spread / total - late * late + 0.1;
    const [paceX, paceY] = [(alongX / total - late * x) / variance, (alongY / total - late * y) / variance];
    const pace = (paceX * paceX + paceY * paceY) / (RUNNING_CELLS * cell) ** 2;
    const follow = moving(highlight) ? 1 : highlight.kind === "fight" ? pace / (1 + pace) : 0;
    const shift = clamp(-late, -1.2, 0.4) * follow;
    return { x: x + paceX * shift, y: y + paceY * shift };
}

// Why: 战术视角斜着朝北看，部队走到山或树林背后时画面里就只剩山。俯角按前后几秒的热点平滑地抬起、过后落回，需要抬得高的热点占更大的比重。
function lift(highlight: Highlight, take: Take, time: number, settle: number): number {
    let total = 0;
    let sum = 0;
    take.spots.forEach((spot, index) => {
        const tilt = Math.min(take.tilts[index]!, HIGHEST);
        const weight = presence(spot, (moment(highlight, spot) - time) / settle) * tilt * tilt;
        total += weight;
        sum += tilt * weight;
    });
    return total > 0 ? sum / total : 0;
}

function settling(highlight: Highlight, time: number, stage: Stage): number {
    const rate = stage.tempo.rate(time);
    if (highlight.kind === "fight") return Math.min(6 * rate, FIGHT_TICKS);
    return moving(highlight) ? 2.5 * rate : Infinity;
}

// Why: 整局已经预读完，可以先看完全局再排镜头表。逐秒做动态规划：每秒的收益是那个看点值得看的程度，换镜头要付代价，
// 每个镜头至少看满 HOLD 秒，看久了收益下降；得到的镜头表只取决于时间线和倍速，跳到哪里画面都一样。
export function plan(timeline: TimelineState, stage: Stage): Take[] {
    const { tempo } = stage;
    const steps = Math.max(1, Math.ceil(tempo.seconds(stage.lastTick)));
    const candidates = candidatesOf(timeline, stage, steps);
    const place = (candidate: Candidate, at: number) => candidate.highlight === undefined ? undefined : middle(candidate.highlight, candidate.spots, tempo.tick(at), 3 * tempo.rate(tempo.tick(at)), stage.cell);
    let guesses: Guess[] = [];
    for (let at = 0; at < steps; at += 1) {
        const alive = candidates.filter((candidate) => at >= candidate.first && at < candidate.first + candidate.worth.length);
        const sources = new Map<Candidate, Guess>();
        for (const guess of guesses) {
            if (at - guess.since >= HOLD && guess.score > (sources.get(guess.candidate)?.score ?? -Infinity)) sources.set(guess.candidate, guess);
        }
        const where = new Map([...alive, ...sources.keys()].map((candidate) => [candidate, place(candidate, at)]));
        const started: Guess[] = [];
        for (const candidate of alive) {
            const worth = candidate.worth[at - candidate.first]!;
            let best: Guess | undefined;
            let score = at === 0 ? 0 : -Infinity;
            const to = where.get(candidate);
            for (const source of sources.values()) {
                if (source.candidate === candidate) continue;
                const from = where.get(source.candidate);
                const near = to !== undefined && from !== undefined && Math.hypot(to.x - from.x, to.y - from.y) <= NEAR_CELLS * stage.cell;
                const after = source.score - (near ? EASE_COST : CUT_COST);
                if (after > score) [best, score] = [source, after];
            }
            if (score > -Infinity) started.push({ candidate, since: at, score: score + worth, before: best });
        }
        const kept = new Map<Candidate, Guess>();
        const young: Guess[] = [];
        for (const guess of guesses) {
            const worth = guess.candidate.worth[at - guess.candidate.first];
            if (worth === undefined) continue;
            const bored = at - guess.since >= BORED;
            guess.score += worth - (bored ? BOREDOM : 0);
            if (!bored) young.push(guess);
            else if (guess.score > (kept.get(guess.candidate)?.score ?? -Infinity)) kept.set(guess.candidate, guess);
        }
        guesses = [...young, ...kept.values(), ...started];
    }
    const takes: Take[] = [];
    let to = steps;
    let last: Guess | undefined;
    for (const guess of guesses) {
        if ((steps - guess.since >= HOLD || guess.since === 0) && guess.score > (last?.score ?? -Infinity)) last = guess;
    }
    for (; last !== undefined; last = last.before) {
        const { since, candidate } = last;
        const { highlight, spots } = candidate;
        const [early, late] = [tempo.tick(since - LEAD), tempo.tick(to + LEAD)];
        const during = spots.filter((spot) => spot.tick >= early && spot.tick < late);
        const shown = during.length > 0 ? during : spots;
        takes.unshift({ from: tempo.tick(since), to: tempo.tick(to), highlight, spots: shown, tilts: shown.map((spot) => stage.tilt(spot.x, spot.y)) });
        to = since;
    }
    return takes;
}

// Why: 电影机位大致朝北看，只随交战方向左右偏，左边始终是西，画面和小地图对得上；从攻方侧后方看过去，偏向有阳光的一侧。
function bearingOf(x: number, y: number): number {
    if (x === 0 && y === 0) return -0.48;
    let along = Math.atan2(-x, -y);
    if (Math.abs(along) > Math.PI / 2) along -= Math.sign(along) * Math.PI;
    return clamp(along - (along > 0.2 ? 0.6 : along < -0.6 ? -0.6 : 0.55), -1.05, 1.05);
}

function framing(take: Take, time: number, stage: Stage): Pose {
    const { highlight, spots } = take;
    const { cell } = stage;
    const shown = 1 - stage.covered;
    if (highlight === undefined) {
        if (!stage.cinematic) return { camera: stage.whole, bearing: 0, elevation: 0, rise: 0 };
        return { camera: { x: stage.extent / 2, y: stage.extent / 2, span: 110 * cell }, bearing: -0.3, elevation: 0.6, rise: 0 };
    }
    const settle = settling(highlight, time, stage);
    const center = middle(highlight, spots, time, settle, cell);
    let reach = highlight.kind === "zone" ? 14 * cell : 6 * cell;
    for (const spot of spots) {
        const from = middle(highlight, spots, moment(highlight, spot), settle, cell);
        reach = Math.max(reach, Math.hypot(spot.x - from.x, spot.y - from.y) * 0.8 + spot.reach);
    }
    reach = Math.min(reach, 30 * cell);
    if (!stage.cinematic) {
        const visible = Math.min(shown, 1 / (stage.aspect * TILT));
        const span = clamp((2 * (reach + 3.4 * cell)) / visible, 34 * cell, 86 * cell);
        return { camera: { x: center.x + (stage.covered / 2) * span, y: center.y, span }, bearing: 0, elevation: lift(highlight, take, time, settle), rise: 0 };
    }
    const seconds = stage.tempo.seconds(time) - stage.tempo.seconds(take.from);
    const first = spots[0];
    const last = spots.at(-1);
    const marching = moving(highlight) && first !== undefined && last !== undefined;
    const base = marching ? bearingOf(last.x - first.x, last.y - first.y) : bearingOf(...highlight.aim);
    const drift = 0.16 * (smooth(seconds / 20) - 0.5) * (base > 0 ? -1 : 1);
    // Why: 导弹升空、砸下来和在半空被打掉都在天上，照着地面拍只看得到最后一瞬；机位放低、画面中心抬高，地面和天空各占一半。
    if (highlight.kind === "launch" || highlight.kind === "strike") {
        return { camera: { ...center, span: SKYWARD.span * cell }, bearing: base + drift, elevation: SKYWARD.elevation, rise: SKYWARD.rise };
    }
    const span = clamp(1.7 * reach + 8 * cell, 24 * cell, 50 * cell) * (1 - 0.1 * smooth(seconds / 16));
    return { camera: { ...center, span }, bearing: base + drift, elevation: clamp(0.33 + (reach / cell) * 0.008, 0.36, 0.54), rise: 0 };
}

function blend(a: Pose, b: Pose, k: number): Pose {
    const mix = (from: number, to: number): number => from + (to - from) * k;
    return {
        camera: { x: mix(a.camera.x, b.camera.x), y: mix(a.camera.y, b.camera.y), span: Math.exp(mix(Math.log(a.camera.span), Math.log(b.camera.span))) },
        bearing: mix(a.bearing, b.bearing),
        elevation: mix(a.elevation, b.elevation),
        rise: mix(a.rise, b.rise),
    };
}

export class Director {
    enabled = false;
    take: Take | undefined;
    following: { x: number; y: number } | undefined;
    private takes: Take[] = [];
    private key = "";
    private pin: { x: number; y: number; from: number; to: number; tilt: number } | undefined;
    private entry: { pose: Pose; seconds: number } | undefined;

    setEnabled(enabled: boolean): void {
        this.enabled = enabled;
        this.take = undefined;
        this.following = undefined;
        this.pin = undefined;
        this.entry = undefined;
        this.key = "";
    }

    // Why: 点事件或标记是想看那一处，先把镜头留在那里，过了 PIN_SECONDS 秒再回到镜头表。
    hold(x: number, y: number, from: number, stage: Stage): void {
        const { tempo } = stage;
        this.pin = { x, y, from, to: tempo.tick(tempo.seconds(from) + LEAD + PIN_SECONDS), tilt: stage.tilt(x, y) };
    }

    private at(index: number, time: number, stage: Stage): Pose {
        const take = this.takes[index]!;
        const pose = framing(take, time, stage);
        const before = this.takes[index - 1];
        const k = (stage.tempo.seconds(time) - stage.tempo.seconds(take.from)) / EASE_SECONDS;
        if (before === undefined || k >= 1) return pose;
        // Why: 平滑移过去还是直接切，由换镜头那一刻的距离定；每帧重新判断的话，移到一半距离变了画面会突然跳。
        const [old, next] = [framing(before, take.from, stage).camera, framing(take, take.from, stage).camera];
        const near = Math.hypot(next.x - old.x, next.y - old.y) <= 0.6 * Math.sqrt(next.span * old.span);
        return near ? blend(framing(before, time, stage), pose, smooth(k)) : pose;
    }

    // Why: 时间线没预读完时镜头表会一直变，先停在全图；打开导播、换倍速或换视角后从当前镜头平滑过渡到镜头表。
    step(current: Pose, timeline: TimelineState, time: number, seconds: number, stage: Stage): Pose {
        const key = timeline.state === "running" ? "" : [stage.tempo.name, stage.perspective, timeline.hotspots.length].join();
        if (key !== this.key || (key !== "" && this.takes.length === 0)) {
            this.key = key;
            this.takes = key === "" ? [] : plan(timeline, stage);
            this.entry = { pose: current, seconds: 0 };
        }
        const index = this.takes.findLastIndex((take) => take.from <= time);
        this.take = this.takes[index];
        let pose = this.take === undefined ? framing({ from: 0, to: 0, highlight: undefined, spots: [], tilts: [] }, time, stage) : this.at(index, time, stage);
        if (this.pin !== undefined && (time < this.pin.from || time > this.pin.to)) this.pin = undefined;
        if (this.pin !== undefined) {
            const span = (stage.cinematic ? 30 : 56) * stage.cell;
            pose = { ...pose, camera: { x: this.pin.x + (stage.covered / 2) * span, y: this.pin.y, span }, elevation: stage.cinematic ? pose.elevation : this.pin.tilt };
        }
        this.following = { x: pose.camera.x - (stage.covered / 2) * pose.camera.span, y: pose.camera.y };
        if (this.entry !== undefined) {
            this.entry.seconds += seconds;
            const k = this.entry.seconds / EASE_SECONDS;
            if (k >= 1) this.entry = undefined;
            else pose = blend(this.entry.pose, pose, smooth(k));
        }
        return { ...pose, camera: clampCamera(pose.camera, stage.extent, stage.cell, stage.cinematic) };
    }
}
