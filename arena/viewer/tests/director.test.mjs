import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { distDir, recordMatch, removeDir, requireDist, tempDir } from "./support.mjs";

requireDist();
const { Engine } = await import("../dist/wasm.js");
const { parseScene } = await import("../dist/scene.js");
const { Director, plan } = await import("../dist/director.js");
const { playerName } = await import("../dist/roles.js");
const { Plans } = await import("../dist/story.js");
const { steady, varied } = await import("../dist/tempo.js");

const dir = tempDir("director");
after(() => removeDir(dir));
const file = recordMatch(dir, { players: ["b3_hold:factory_s=300,hub_turrets=1,silo_s=441", "b1_rush"], seed: 381046, maxMinutes: 20, strategy: true });
const engine = await Engine.load(readFileSync(join(distDir, "snw_viewer.wasm")));
const opened = engine.open(new Uint8Array(readFileSync(file)));
assert.ok(opened.ok, opened.error);
const scene = parseScene(opened.scene);
let status = "running";
while (status === "running") status = engine.scout(1500);
assert.equal(status, "done");
const timeline = JSON.parse(engine.timeline(0, 0, 0));
const cell = scene.map.cell;
const extent = scene.map.side * cell;
const RATE = scene.ticksPerSecond;
const LOW = 0.576;
const HIGH = 1.04;

function stageOf(changes) {
    return {
        extent,
        cell,
        lastTick: scene.last_tick,
        tempo: steady(1, RATE),
        aspect: 16 / 9,
        covered: 0.2,
        whole: { x: extent / 2, y: extent / 2, span: extent * 1.3 },
        cinematic: false,
        perspective: 0,
        teamOf: scene.teamOf,
        // 每隔几十格有一片山，山后要抬高俯角才看得见。
        tilt: (x, y) => (Math.sin(x / (9 * cell)) * Math.cos(y / (7 * cell)) > 0.6 ? HIGH : LOW),
        ...changes,
    };
}

// 打开导播后过了衔接的时间，画面完全由镜头表决定。
function settled(stage, time) {
    const director = new Director();
    director.setEnabled(true);
    const start = { camera: stage.whole, bearing: 0, elevation: 0.42, rise: 0 };
    director.step(start, timeline, time, 0, stage);
    return { director, pose: director.step(start, timeline, time, 10, stage) };
}

test("镜头表排满全局，每个镜头至少看 5 秒，只在有事发生时停在一处，决胜的一战一定在镜头里", (t) => {
    for (const speed of [1, 2, 8]) {
        const stage = stageOf({ tempo: steady(speed, RATE) });
        const takes = plan(timeline, stage);
        const step = RATE * speed;
        assert.equal(takes[0].from, 0);
        assert.ok(takes.at(-1).to >= scene.last_tick);
        takes.forEach((take, index) => {
            if (index > 0) {
                assert.equal(take.from, takes[index - 1].to, "镜头首尾相接");
                assert.notEqual(take.highlight, takes[index - 1].highlight, "换镜头就换了看点");
            }
            assert.ok(take.to - take.from >= 5 * step, `${speed} 倍速第 ${index} 个镜头只有 ${(take.to - take.from) / step} 秒`);
            if (take.highlight === undefined) return;
            assert.ok(take.from >= take.highlight.from - 5 * step && take.to <= take.highlight.to + 9 * step, `${speed} 倍速第 ${index} 个镜头在看点的时段附近`);
            assert.ok(take.spots.every((spot) => timeline.highlights[spot.highlight] === take.highlight), "只看自己这处看点");
        });
        const final = takes.at(-1).highlight;
        assert.ok(final.kind === "fight" && final.place === "core", "最后一个镜头是主基地被攻破");
        const seconds = scene.last_tick / step / takes.length;
        t.diagnostic(`${speed} 倍速 ${takes.length} 个镜头，平均每个 ${seconds.toFixed(1)} 秒`);
        // 8 倍速时事情一件接一件，镜头自然更短，只保证上面的 5 秒。
        assert.ok(speed === 8 || seconds > 8, `平均每个镜头只有 ${seconds.toFixed(1)} 秒，切得太碎`);
    }
});

const auto = varied(timeline, scene.last_tick, RATE);

test("自动变速：打起来是原速，没有战事时快进，时刻和秒数来回换算不走样", (t) => {
    const speedAt = (tick) => auto.rate(tick) / RATE;
    const heat = new Map();
    for (const spot of timeline.hotspots) {
        if (timeline.highlights[spot.highlight].kind === "fight") heat.set(spot.tick, (heat.get(spot.tick) ?? 0) + spot.score);
    }
    const battles = [...heat].filter(([, score]) => score >= 24).map(([tick]) => tick);
    assert.ok(battles.length > 0);
    for (const tick of battles) assert.ok(speedAt(tick) <= 1, `tick ${tick} 正在交战，却放到 ${speedAt(tick)} 倍`);
    const fallen = timeline.markers.find((marker) => marker.kind === "core");
    assert.ok(speedAt(fallen.tick) < 1, "主基地被攻破时放慢");
    assert.equal(speedAt(0), 1, "开场交代双方时是原速");
    let quick = 0;
    let before = 0;
    for (let tick = 0; tick <= scene.last_tick; tick += 1) {
        if (speedAt(tick) > 4) quick += 1;
        const seconds = auto.seconds(tick);
        assert.ok(tick === 0 || seconds > before);
        assert.ok(Math.abs(auto.tick(seconds) - tick) < 1e-6);
        before = seconds;
    }
    const whole = scene.last_tick / RATE;
    assert.ok(before < 0.6 * whole, `全局 ${whole.toFixed(0)} 秒，自动变速后还要 ${before.toFixed(0)} 秒`);
    t.diagnostic(`全局 ${whole.toFixed(0)} 秒，自动变速后 ${before.toFixed(0)} 秒，快进的路段占 ${((100 * quick) / scene.last_tick).toFixed(0)}%`);
    const takes = plan(timeline, stageOf({ tempo: auto }));
    assert.equal(takes[0].from, 0);
    assert.ok(takes.at(-1).to >= scene.last_tick);
    for (const take of takes) assert.ok(auto.seconds(take.to) - auto.seconds(take.from) >= 5 - 1e-6, "每个镜头仍至少看 5 秒");
});

test("镜头内的移动平缓，只在换到远处的看点时切换，跳转后回到同一个画面", () => {
    for (const cinematic of [false, true]) {
        const stage = stageOf({ cinematic });
        const takes = plan(timeline, stage);
        const director = new Director();
        director.setEnabled(true);
        let pose = { camera: stage.whole, bearing: 0, elevation: 0.42, rise: 0 };
        let before;
        let cuts = 0;
        const wanted = new Map([0.31, 0.58, 0.83].map((part) => [Math.floor(scene.last_tick * part), undefined]));
        for (let time = 0; time <= scene.last_tick; time += 1) {
            pose = director.step(pose, timeline, time, 1 / RATE, stage);
            assert.ok([pose.camera.x, pose.camera.y, pose.camera.span, pose.bearing, pose.elevation, pose.rise].every(Number.isFinite));
            if (wanted.has(time)) wanted.set(time, pose);
            if (before !== undefined) {
                const moved = Math.hypot(pose.camera.x - before.camera.x, pose.camera.y - before.camera.y) / before.camera.span;
                const zoomed = Math.abs(Math.log(pose.camera.span / before.camera.span));
                const cut = takes.some((take) => take.from > time - 1 && take.from <= time);
                if (cut && (moved > 0.08 || zoomed > 0.2)) cuts += 1;
                else assert.ok(moved <= 0.08 && zoomed <= 0.2 && Math.abs(pose.elevation - before.elevation) < 0.04 && Math.abs(pose.rise - before.rise) < 1, `tick ${time} 一个 tick 移动了 ${moved.toFixed(3)} 屏，缩放 ${zoomed.toFixed(3)}，俯角从 ${before.elevation.toFixed(3)} 到 ${pose.elevation.toFixed(3)}，画面中心从离地 ${before.rise.toFixed(1)} 格到 ${pose.rise.toFixed(1)} 格`);
            }
            before = pose;
        }
        assert.ok(cuts > 0 && cuts < takes.length, `${takes.length} 个镜头里切换了 ${cuts} 次`);
        for (const [time, played] of wanted) assert.deepEqual(settled(stage, time).pose, played, `跳到 tick ${time}`);
    }
});

// 一支部队从第 55 格往东直走，每秒 4 格；走出 5 格以后才开始有热点，记的是每个窗口末尾它走到的地方。
const marched = (time) => Math.max(55, 60 + (4 * (time - 220)) / RATE);
const hotspots = Array.from({ length: 30 }, (_, k) => ({ highlight: 0, tick: 200 + RATE * k, x: marched(220 + RATE * k) * cell, y: 100 * cell, score: 400, reach: 2 * cell }));
const hill = hotspots[15];
const march = { kind: "march", from: 200, to: 800, peak: hill.tick, player: scene.players[0].id, owner: 0, place: "", x: hill.x, y: hill.y, aim: [1, 0] };

function follow(highlight, time, changes, spots) {
    const stage = stageOf({ lastTick: 1000, ...changes });
    const director = new Director();
    director.setEnabled(true);
    const passing = { ...timeline, highlights: [highlight], hotspots: spots };
    const start = { camera: stage.whole, bearing: 0, elevation: 0, rise: 0 };
    director.step(start, passing, time, 0, stage);
    const pose = director.step(start, passing, time, 10, stage);
    assert.equal(director.take.highlight, highlight);
    return pose;
}

const trek = (time, changes) => follow(march, time, changes, hotspots);

test("行军的镜头移到位以后一直对着部队，不跑到它前面，也不落在后面", () => {
    for (const cinematic of [false, true]) {
        for (let time = 170; time < 800; time += 10) {
            const ahead = trek(time, { cinematic, covered: 0 }).camera.x / cell - marched(time);
            assert.ok(Math.abs(ahead) < 2, `tick ${time} 镜头在部队前方 ${ahead.toFixed(1)} 格`);
        }
    }
});

test("8 倍速时镜头跟得上边打边走的交火，原地对射时不来回晃", () => {
    const fight = { ...march, kind: "fight" };
    const tempo = steady(8, RATE);
    const still = hotspots.map((spot, k) => ({ ...spot, x: (k % 2 ? 104 : 96) * cell }));
    for (let time = 200; time < 800; time += 10) {
        const ahead = follow(fight, time, { tempo, covered: 0 }, hotspots).camera.x / cell - marched(time);
        assert.ok(Math.abs(ahead) < 20, `tick ${time} 镜头在交火前方 ${ahead.toFixed(1)} 格`);
        const off = follow(fight, time, { tempo, covered: 0 }, still).camera.x / cell - 100;
        assert.ok(Math.abs(off) < 1, `tick ${time} 镜头离交火中心 ${off.toFixed(1)} 格`);
    }
});

test("战术视角里部队走到山后时抬高俯角，走出来以后落回", () => {
    const lifted = (tilt) => (time) => trek(time, { tilt }).elevation;
    const behind = lifted((x) => (Math.abs(x - hill.x) < 14 * cell ? HIGH : LOW));
    assert.ok(behind(hill.tick) > 0.95, `走到山后时俯角是 ${behind(hill.tick)}`);
    for (const time of [240, 760]) assert.ok(behind(time) < LOW + 0.02, `离山还远时俯角是 ${behind(time)}`);
    const open = lifted(() => LOW);
    for (let time = 200; time < 800; time += 50) assert.ok(Math.abs(open(time) - LOW) < 1e-9, "没有遮挡时俯角不变");
});

test("电影视角拍导弹时画面中心抬到半空，别的镜头和战术视角都对着地面", () => {
    const rise = (kind, cinematic) => follow({ ...march, kind }, hill.tick, { cinematic }, hotspots).rise;
    for (const kind of ["launch", "strike"]) {
        assert.ok(rise(kind, true) > 5, `${kind} 抬高了 ${rise(kind, true)} 格`);
        assert.equal(rise(kind, false), 0);
    }
    for (const kind of ["fight", "march"]) assert.equal(rise(kind, true), 0);
});

test("看一队的视角时，导播不拍这队看不到的建设和行军", () => {
    const stage = stageOf({ perspective: 1 });
    const takes = plan(timeline, stage).filter((take) => take.highlight !== undefined);
    const other = scene.players.find((player) => scene.teamOf.get(player.id) !== 1).id;
    assert.ok(timeline.highlights.some((highlight) => highlight.kind === "build" && highlight.player === other));
    assert.ok(takes.length > 0);
    for (const { highlight } of takes) {
        // 据点、发射和落点是公开的（规则 14.5）。
        const open = ["zone", "launch", "strike"].includes(highlight.kind);
        assert.ok(open || highlight.player !== other || (highlight.kind === "fight" && highlight.owner !== other), JSON.stringify(highlight));
    }
});

test("点开事件后镜头先停在那里，再回到镜头表；时间线没读完时留在全图", () => {
    const stage = stageOf({});
    const from = Math.floor(scene.last_tick * 0.5);
    const { director, pose } = settled(stage, from);
    const spot = { x: extent * 0.2, y: extent * 0.8 };
    director.hold(spot.x, spot.y, from, stage);
    const held = director.step(pose, timeline, from + 5 * RATE, 1 / RATE, stage);
    assert.deepEqual(director.following, spot);
    assert.ok(Math.abs(held.camera.y - spot.y) < 1e-6 && held.camera.span < 60 * cell);
    const later = from + 30 * RATE;
    assert.deepEqual(director.step(held, timeline, later, 1 / RATE, stage), settled(stage, later).pose);
    const waiting = new Director();
    waiting.setEnabled(true);
    waiting.step(pose, { ...timeline, state: "running" }, from, 0, stage);
    const whole = waiting.step(pose, { ...timeline, state: "running" }, from, 10, stage);
    assert.deepEqual(whole.camera, stage.whole);
});

test("记分牌上写着双方的打算，每句至少停留一秒半，跳转后换成那一刻的话；多队混战时不写", () => {
    const notes = (memo) => ({ memos: new Map([[1, memo]]), marks: new Map() });
    const sides = [{ id: 1, members: [1] }, { id: 2, members: [2] }];
    const plans = new Plans({ teams: sides });
    assert.equal(plans.read(notes("集结"), 1, 1000, 400), "集结");
    assert.equal(plans.read(notes("出击"), 1, 2400, 428), "集结");
    assert.equal(plans.read(notes("出击"), 1, 2500, 430), "出击");
    assert.equal(plans.read(notes("出击"), 2, 2500, 430), "");
    assert.equal(plans.read(notes("集结"), 1, 2600, 330), "集结");
    assert.equal(plans.read(notes("出击"), 1, 2700, 430), "出击");
    assert.equal(new Plans({ teams: [...sides, { id: 3, members: [3] }] }).read(notes("集结"), 1, 1000, 400), "");
});

test("选手名去掉参数，去掉后重名时保留全名", () => {
    const names = (...players) => players.map((name, index) => ({ id: index + 1, name }));
    const shown = (players) => players.map((player) => playerName({ players }, player.id));
    assert.deepEqual(shown(names("b3_hold:factory_s=300,hub_turrets=1", "b1_rush")), ["b3_hold", "b1_rush"]);
    assert.deepEqual(shown(names("b3_hold:factory_s=300", "b3_hold:factory_s=60")), ["b3_hold:factory_s=300", "b3_hold:factory_s=60"]);
    assert.equal(playerName({ players: [] }, 0), "中立");
});
