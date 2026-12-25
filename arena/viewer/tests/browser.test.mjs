import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { changedPixels, decodePng, launchBrowser, openPage, regionStats } from "./cdp.mjs";
import { annotate, distDir, recordMatch, replayFacts, requireDist, startView, tempDir } from "./support.mjs";

const WIDTH = 1280;
const HEIGHT = 800;
const MIN_FPS = Number(process.env.SNW_MIN_FPS ?? 50);
const RATE_TOLERANCE = 0.03;
const WHEEL_DELTA = -240;
const WHEEL_FACTOR = Math.exp(WHEEL_DELTA * 0.0015);
const POINT_TOLERANCE = 0.005;
const LONE_UNIT_GAP = 3000;
const LONE_STRUCTURE_GAP = 12000;
const THROTTLE_RATES = [4, 6, 8, 10, 14, 20, 28, 40];
// Why: 降速后帧间隔随倍数急剧变长，各台机器差别很大，逐档加大倍数；要求明显超过 20 毫秒，降档的时刻才确定。
const SLOW_INTERVAL_MS = 30;
const QUALITY_DROP_MS = 5000;
const FRAME_INTERVAL = `new Promise((resolve) => {
    const times = [];
    const step = (now) => {
        times.push(now);
        if (times.length < 6 || now - times[0] < 500) {
            requestAnimationFrame(step);
            return;
        }
        const gaps = times.slice(1).map((time, index) => time - times[index]).sort((a, b) => a - b);
        resolve(gaps[gaps.length >> 1]);
    };
    requestAnimationFrame(step);
})`;

requireDist();
const dir = tempDir("browser");
const replay = recordMatch(dir, { players: ["t11_rusher", "t21_expander"], seed: 12, maxMinutes: 20 });
annotate(replay, 25);
const facts = replayFacts(replay);
let server;
let browser;
let page;
const measured = [];

before(async () => {
    server = await startView(replay);
    browser = await launchBrowser(join(dir, "profile"), [`--window-size=${WIDTH},${HEIGHT}`]);
    page = await openPage(browser, `${server.url}?renderer=three`, { width: WIDTH, height: HEIGHT });
});

after(async () => {
    await browser?.close();
    server?.stop();
    await rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
});

const state = () => page.evaluate("window.snwPlayer.state()");
const rect = (selector) => page.evaluate(`JSON.parse(JSON.stringify(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()))`);
const choose = (selector, value) => page.evaluate(`(() => { const select = document.querySelector(${JSON.stringify(selector)}); select.value = ${JSON.stringify(value)}; select.dispatchEvent(new Event("change")); })()`);
const press = async (code, key) => {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", code, key });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", code, key });
};

// 跳到时间线的这个位置，等画面换好。
async function jump(fraction) {
    const timeline = await rect("#timeline");
    await page.click(timeline.left + timeline.width * fraction, timeline.top + timeline.height - 10);
    await page.waitFor("!window.snwPlayer.state().waiting", 10000, "跳转后的画面");
    await nextFrames();
}

const PLANTS = ["needles", "blast", "puff", "flame"];
const FACADES = ["coat", "steel", "concrete", "tiles", "plaster", "planks", "masonry", "thatch"];
const GROUNDS = {
    autumn: ["mud", "gravel", "cliff", "meadow", "heath", "turf", "litter"],
    winter: ["mud", "gravel", "cliff", "tundra", "snow", "thaw", "slush"],
};

async function checkTerrain(tab, scanned) {
    const result = await tab.evaluate(`(() => {
        const canvas = document.querySelector("#stage canvas.renderer");
        const gl = canvas.getContext("webgl2");
        const files = performance.getEntriesByType("resource")
            .filter(entry => entry.name.includes("/textures/") && entry.decodedBodySize > 0)
            .map(entry => new URL(entry.name).pathname.split("/").at(-1));
        return { mode: canvas.dataset.terrain, error: gl.getError(), lost: gl.isContextLost(), files: Array.from(new Set(files)).sort() };
    })()`);
    const winter = result.files.includes("twigs.avif");
    const names = [...PLANTS, winter ? "twigs" : "leaves", ...(scanned ? [...GROUNDS[winter ? "winter" : "autumn"], "crags", ...FACADES] : [])];
    const files = names.flatMap(name => [name + ".avif", name + "-relief.avif"]).sort();
    assert.deepEqual(result, { mode: scanned ? "scans" : "procedural", error: 0, lost: false, files });
}

async function capture(name) {
    const png = await page.screenshot();
    if (process.env.SNW_SHOTS !== undefined) {
        mkdirSync(process.env.SNW_SHOTS, { recursive: true });
        writeFileSync(join(process.env.SNW_SHOTS, `${name}.png`), png);
    }
    const stage = await rect("#stage");
    const panel = await rect("#panel");
    const [bar, timeline] = [await rect("#bar"), await rect("#timeline")];
    return { image: decodePng(png), region: { left: stage.left, top: bar.bottom, right: panel.width > 0 ? panel.left - 1 : stage.right, bottom: timeline.top } };
}

async function shoot(name) {
    const { image, region } = await capture(name);
    return regionStats(image, region);
}

async function minimapClick(x, y) {
    const extent = (await state()).extent;
    const minimap = await page.evaluate("(() => { const map = document.querySelector('#minimap'); const box = map.getBoundingClientRect(); return { left: box.left + map.clientLeft, top: box.top + map.clientTop, width: map.clientWidth, height: map.clientHeight }; })()");
    await page.click(minimap.left + (x / extent) * minimap.width, minimap.top + (y / extent) * minimap.height);
}

async function screenOf(x, y) {
    const stage = await rect("#stage");
    const [px, py] = await page.evaluate(`window.snwPlayer.screen(${x}, ${y})`);
    return [stage.left + px, stage.top + py];
}

async function groundOf(x, y) {
    const stage = await rect("#stage");
    return page.evaluate(`window.snwPlayer.ground(${x - stage.left}, ${y - stage.top})`);
}

const tier = () => page.evaluate("document.querySelector('#stage canvas.renderer').dataset.quality");
const bloom = () => page.evaluate("document.querySelector('#stage canvas.renderer').dataset.bloom");

async function nextFrames() {
    const at = (await state()).at;
    await page.waitFor(`window.snwPlayer.state().at > ${at}`, 5000, "下一帧");
    await sleep(100);
}

async function playbackRate(milliseconds) {
    const first = await state();
    await sleep(milliseconds);
    const last = await state();
    return { rate: (last.time - first.time) / ((last.at - first.at) / 1000), first, last };
}

function assertRate(actual, expected) {
    assert.ok(Math.abs(actual - expected) <= expected * RATE_TOLERANCE, `显示时刻每秒推进 ${actual.toFixed(2)} tick，应为 ${expected}`);
}

test("arena view 打开播放器，校验回放后按真实时间播放", async (t) => {
    await page.waitFor("window.snwPlayer && window.snwPlayer.state().renderer === 'three' && window.snwPlayer.state().time > 10", 30000, "开始播放");
    const { rate, last } = await playbackRate(2500);
    measured.push(last);
    assertRate(rate, 20);
    assert.equal(last.waiting, false);
    assert.equal(last.director.enabled, true, "直接播放时由导播带着看");
    assert.ok(last.fps >= MIN_FPS, `帧率 ${last.fps.toFixed(1)}`);
    t.diagnostic(`1 倍速：${rate.toFixed(2)} tick/s，${last.fps.toFixed(1)} fps，每帧主线程 ${last.drawMs.toFixed(2)} ms`);
    const scouted = await page.waitFor("window.snwPlayer.state().scout === 'done' && window.snwPlayer.state()", 60000, "预读完成");
    assert.equal(scouted.verified, facts.checksums);
    assert.equal(scouted.lastTick, facts.result.tick);
    await checkTerrain(page, true);
    const status = await page.evaluate("document.querySelector('#status').textContent");
    assert.match(status, new RegExp(`回放校验通过（${facts.checksums} 个校验和）`));
});

test("8 倍速按 160 tick/秒推进，暂停后显示时刻不动", async (t) => {
    await page.click(...(await center("[data-speed='8']")));
    await sleep(500);
    const { rate, last } = await playbackRate(2500);
    measured.push(last);
    assertRate(rate, 160);
    assert.ok(last.fps >= MIN_FPS, `帧率 ${last.fps.toFixed(1)}`);
    t.diagnostic(`8 倍速：${rate.toFixed(2)} tick/s，${last.fps.toFixed(1)} fps，每帧主线程 ${last.drawMs.toFixed(2)} ms`);
    await press("Space", " ");
    await sleep(200);
    const paused = await state();
    assert.equal(paused.paused, true);
    await sleep(600);
    assert.equal((await state()).time, paused.time);
});

async function center(selector) {
    const box = await rect(selector);
    return [box.left + box.width / 2, box.top + box.height / 2];
}

test("拖动时光标下参考平面上的点跟着光标走，滚轮缩放时光标下的点不动", async () => {
    const stage = await rect("#stage");
    const before = (await state()).camera;
    const from = [stage.left + stage.width * 0.4, stage.top + stage.height * 0.5];
    const to = [from[0] + 120, from[1] + 80];
    const grabbed = await groundOf(...from);
    await page.drag(from, to, 6);
    const moved = (await state()).camera;
    const held = await groundOf(...to);
    const tolerance = moved.span * POINT_TOLERANCE;
    assert.ok(Math.hypot(held[0] - grabbed[0], held[1] - grabbed[1]) <= tolerance, `拖动后光标下的点 ${held}，按下时 ${grabbed}`);
    assert.notDeepEqual([moved.x, moved.y], [before.x, before.y]);
    assert.equal(moved.span, before.span);
    const cursor = [stage.left + stage.width * 0.3, stage.top + stage.height * 0.35];
    const pinned = await groundOf(...cursor);
    await page.wheel(...cursor, WHEEL_DELTA);
    await sleep(100);
    const zoomed = (await state()).camera;
    assert.ok(Math.abs(zoomed.span / moved.span - WHEEL_FACTOR) < 0.001, `缩放比 ${zoomed.span / moved.span}`);
    const still = await groundOf(...cursor);
    assert.ok(Math.hypot(still[0] - pinned[0], still[1] - pinned[1]) <= zoomed.span * POINT_TOLERANCE, `缩放后光标下的点 ${still}，缩放前 ${pinned}`);
});

test("暂停时把渲染器从 3D 换成简图，显示时刻和镜头不变", async () => {
    const before = await state();
    const three = await shoot("01-three");
    assert.ok(three.colors >= 12, `3D 画面有 ${three.colors} 种颜色`);
    await choose("#renderer", "canvas");
    await page.waitFor("window.snwPlayer.state().renderer === 'canvas'", 10000, "换成 Canvas");
    await sleep(200);
    const after = await state();
    assert.equal(after.time, before.time);
    assert.deepEqual(after.camera, before.camera);
    assert.equal(await page.evaluate("document.querySelectorAll('#stage canvas.renderer').length"), 1, "旧渲染器的画布已移除");
    assert.match(await page.evaluate("location.search"), /renderer=canvas/);
    await page.waitFor("document.querySelector('#cinema').disabled", 5000, "简图禁用电影视角");
    await press("KeyC", "c");
    assert.equal((await state()).lens.cinematic, false);
    const canvas = await shoot("02-canvas");
    assert.ok(canvas.colors >= 8, `Canvas 画面有 ${canvas.colors} 种颜色`);
});

test("播放中换成 2D 俯视再换回 3D，播放不中断，镜头不变", async () => {
    await press("Space", " ");
    await sleep(700);
    for (const name of ["webgl", "three"]) {
        const before = await state();
        await choose("#renderer", name);
        await page.waitFor(`window.snwPlayer.state().renderer === '${name}'`, 10000, `换成 ${name}`);
        const swapped = await state();
        const expected = 160 * ((swapped.at - before.at) / 1000);
        assert.ok(Math.abs(swapped.time - before.time - expected) <= 0.01, `换渲染器期间推进 ${(swapped.time - before.time).toFixed(2)} tick，应为 ${expected.toFixed(2)}`);
        assert.deepEqual(swapped.camera, before.camera);
        assert.equal(swapped.paused, false);
        assert.equal(await page.evaluate("document.querySelectorAll('#stage canvas.renderer').length"), 2);
        const { rate } = await playbackRate(1500);
        assertRate(rate, 160);
    }
});

test("点时间线跳转，点标记跳到事件前 5 秒并把镜头移到事件处", async () => {
    await press("Space", " ");
    const timeline = await rect("#timeline");
    await page.click(timeline.left + timeline.width / 2, timeline.top + timeline.height - 10);
    await page.waitFor("!window.snwPlayer.state().waiting", 10000, "跳转后的画面");
    const middle = await state();
    const step = middle.lastTick / timeline.width;
    assert.ok(Math.abs(middle.time - middle.lastTick / 2) <= step, `跳到 ${middle.time}`);
    const markers = await page.evaluate("window.snwPlayer.markers()");
    const core = markers.find((marker) => marker.kind === "core");
    assert.ok(core !== undefined, "时间线上有核心被毁的标记");
    const x = Math.min(timeline.left + (core.tick / middle.lastTick) * timeline.width, timeline.right - 2);
    await page.click(x, timeline.top + 3);
    await page.waitFor("!window.snwPlayer.state().waiting", 10000, "标记处的画面");
    const marked = await state();
    assert.equal(marked.time, core.tick - 100);
    assert.equal(marked.camera.x, core.x);
    assert.equal(marked.camera.y, core.y);
    await press("ArrowLeft", "ArrowLeft");
    await page.waitFor("!window.snwPlayer.state().waiting", 10000, "后退 10 秒的画面");
    assert.equal((await state()).time, core.tick - 300);
});

test("切到队伍 1 的视野，显示时刻不变，迷雾压暗未探明的区域", async () => {
    const before = await state();
    const open = await shoot("03-omniscient");
    await choose("#perspective", "1");
    await page.waitFor("window.snwPlayer.state().perspective === 1 && !window.snwPlayer.state().waiting", 10000, "队伍 1 的画面");
    await sleep(200);
    const after = await state();
    assert.equal(after.time, before.time);
    assert.deepEqual(after.camera, before.camera);
    const fogged = await shoot("04-team1");
    assert.ok(fogged.luminance < open.luminance * 0.9, `迷雾下亮度 ${fogged.luminance.toFixed(1)}，全知 ${open.luminance.toFixed(1)}`);
});

test("小地图移动镜头，点画面上单位所在的位置选中它，侧栏显示详情和脚本 memo", async () => {
    let unit;
    const { engine, scene, decode, CODES } = await openMatch();
    for (const fraction of [0.25, 0.2, 0.4, 0.5, 0.6, 0.3, 0.7, 0.15]) {
        await jump(fraction);
        const units = await page.evaluate("window.snwPlayer.units()");
        const { time, perspective } = await state();
        assert.ok(engine.seek(Math.floor(time), perspective));
        const eligible = new Set(units.map(u => u.id));
        for (const { units: rows } of decode(engine.produce(60).buffer, scene.layout)) {
            for (const id of eligible) {
                const i = rows.id.indexOf(id);
                if (i < 0 || scene.teamOf.get(rows.owner[i]) !== perspective || rows.order[i] === CODES.order.sheltered) eligible.delete(id);
            }
        }
        unit = units.find((candidate) => eligible.has(candidate.id) && units.every((other) => other === candidate || Math.hypot(other.x - candidate.x, other.y - candidate.y) > LONE_UNIT_GAP));
        if (unit) break;
    }
    assert.ok(unit !== undefined, "画面里有附近没有别的单位的单位");
    const extent = (await state()).extent;
    const minimap = await page.evaluate("(() => { const map = document.querySelector('#minimap'); const box = map.getBoundingClientRect(); return { left: box.left + map.clientLeft, top: box.top + map.clientTop, width: map.clientWidth, height: map.clientHeight }; })()");
    await page.click(minimap.left + (unit.x / extent) * minimap.width, minimap.top + (unit.y / extent) * minimap.height);
    const camera = (await state()).camera;
    const pixel = extent / minimap.width;
    assert.ok(Math.abs(camera.x - unit.x) <= pixel && Math.abs(camera.y - unit.y) <= pixel, "镜头移到小地图上点的位置");
    await page.click(...(await screenOf(unit.x, unit.y)));
    await page.waitFor(`window.snwPlayer.state().selected === ${unit.id}`, 5000, `选中单位 ${unit.id}`);
    await page.waitFor(`document.querySelector('#selection').textContent.includes('#${unit.id}')`, 5000, "侧栏显示选中的单位");
    await press("KeyB", "b");
    await page.waitFor("document.querySelector('#memos').textContent.includes('的计划')", 5000, "侧栏显示 memo");
    await press("KeyB", "b");
    assert.ok(await page.evaluate("document.querySelector('#selection').textContent.includes('跟拍')"));
    assert.ok(await page.evaluate("document.querySelector('#selection').textContent.includes('碰撞半径')"));
    await shoot("05-selected");
});

test("选中单位后进入电影视角，缩放保持跟拍，拖动解除跟拍，退出恢复战术镜头", async () => {
    const before = await state();
    const target = (await page.evaluate("window.snwPlayer.units()")).find(({ id }) => id === before.selected);
    assert.ok(target);
    await press("KeyC", "c");
    await nextFrames();
    const close = await state();
    assert.equal(close.lens.cinematic, true);
    assert.equal(close.tracking, target.id);
    assert.equal(await page.evaluate("document.querySelector('#tracking').hidden"), false);
    assert.deepEqual(close.camera, { x: target.x, y: target.y, span: target.kind === "infantry" ? 7250 : 10500 });
    await page.wheel(WIDTH / 4, HEIGHT / 3, -175);
    await nextFrames();
    const zoom = (await state()).camera;
    assert.ok(zoom.span < close.camera.span);
    assert.equal(zoom.x, target.x);
    assert.equal(zoom.y, target.y);
    await press("Space", " ");
    await page.waitFor(`window.snwPlayer.state().time > ${before.time + 5}`, 5000, "跟拍时推进回放");
    await press("Space", " ");
    await nextFrames();
    const unit = (await page.evaluate("window.snwPlayer.units()")).find(({ id }) => id === target.id);
    assert.ok(unit);
    assert.deepEqual((await state()).camera, { x: unit.x, y: unit.y, span: zoom.span });
    await page.drag([WIDTH / 2, HEIGHT / 2], [WIDTH / 2 + 110, HEIGHT / 2 + 26], 5);
    await nextFrames();
    assert.notEqual((await state()).camera.x, unit.x);
    assert.equal((await state()).tracking, 0);
    assert.equal(await page.evaluate("document.querySelector('#tracking').hidden"), true);
    await press("Escape", "Escape");
    await nextFrames();
    assert.deepEqual((await state()).camera, before.camera);
});

test("补给图层和电网图层改变画面，按键 S、N 开关图层", async () => {
    await choose("#perspective", "0");
    await page.waitFor("window.snwPlayer.state().perspective === 0 && !window.snwPlayer.state().waiting", 10000, "全知视角的画面");
    let cut;
    for (const fraction of [0.25, 0.2, 0.3, 0.15, 0.6, 0.7]) {
        await jump(fraction);
        cut = (await page.evaluate("window.snwPlayer.structures()")).find((structure) => structure.cut > 0);
        if (cut !== undefined) {
            break;
        }
    }
    assert.ok(cut !== undefined, "电网里有割点");
    await minimapClick(cut.x, cut.y);
    await nextFrames();
    const plain = await capture("06-plain");
    await page.click(...(await center("#layer-supply")));
    await page.waitFor("window.snwPlayer.state().layers.supply && document.querySelector('#layer-supply').classList.contains('active')", 5000, "打开补给图层");
    await nextFrames();
    const supply = await capture("07-supply");
    const lit = changedPixels(plain.image, supply.image, plain.region);
    assert.ok(lit > 2000, `补给图层改变了 ${lit} 个像素`);
    assert.ok(regionStats(supply.image, supply.region).luminance > regionStats(plain.image, plain.region).luminance, "补给范围提亮地面");
    await press("KeyS", "s");
    await page.waitFor("!window.snwPlayer.state().layers.supply", 5000, "按 S 关闭补给图层");
    await press("KeyN", "n");
    await page.waitFor("window.snwPlayer.state().layers.network && document.querySelector('#layer-network').classList.contains('active')", 5000, "按 N 打开电网图层");
    await nextFrames();
    const network = await capture("08-network");
    const marked = changedPixels(plain.image, network.image, plain.region);
    assert.ok(marked > 200, `电网图层改变了 ${marked} 个像素`);
    await press("KeyN", "n");
    await page.waitFor("!window.snwPlayer.state().layers.network", 5000, "按 N 关闭电网图层");
});

test("鼠标停在建筑上显示名称、所属和作用，移开后消失", async () => {
    const names = { core: "核心", relay: "中继塔", extractor: "采集站", hubstation: "枢纽站", turret: "炮塔" };
    const stage = await rect("#stage");
    const blocked = await Promise.all(["#panel", "#radar", "#bar", "footer", "#story", "#score"].map(rect));
    const inside = (x, y, box, margin) => x >= box.left - margin && x <= box.right + margin && y >= box.top - margin && y <= box.bottom + margin;
    let target;
    for (const fraction of [undefined, 0.2, 0.3, 0.4, 0.15]) {
        if (fraction !== undefined) await jump(fraction);
        const structures = await page.evaluate("window.snwPlayer.structures()");
        const units = await page.evaluate("window.snwPlayer.units()");
        for (const structure of structures) {
            const [x, y] = await screenOf(structure.x, structure.y);
            const clear =
                units.every((unit) => Math.hypot(unit.x - structure.x, unit.y - structure.y) > structure.half + 4000) &&
                structures.every((other) => other === structure || Math.hypot(other.x - structure.x, other.y - structure.y) > LONE_STRUCTURE_GAP);
            if (structure.built && names[structure.kind] !== undefined && clear && inside(x, y, stage, -20) && blocked.every((box) => !inside(x, y, box, 20))) {
                target = { ...structure, screen: [x, y] };
                break;
            }
        }
        if (target !== undefined) break;
    }
    assert.ok(target !== undefined, "画面里有附近没有单位的建筑");
    await page.move(...target.screen);
    await page.waitFor("!document.querySelector('#tooltip').hidden", 5000, "悬停说明出现");
    const title = await page.evaluate("document.querySelector('#tooltip .title').textContent");
    const role = await page.evaluate("document.querySelector('#tooltip .role').textContent");
    const text = await page.evaluate("document.querySelector('#tooltip').textContent");
    assert.equal(title, `${names[target.kind]} #${target.id}`);
    assert.match(role, /\d/, `作用写出规则里的数值：${role}`);
    assert.match(text, /生命 \d+ \/ \d+/);
    await shoot("09-tooltip");
    await page.move(...(await center("#minimap")));
    await page.waitFor("document.querySelector('#tooltip').hidden", 5000, "悬停说明消失");
});

test("按 B 打开的侧栏显示胜利点的预计时刻、收入和兵力曲线、事件流；点事件跳到事件前 5 秒并把镜头移到事件处", async () => {
    assert.equal((await rect("#panel")).width, 0);
    await press("KeyB", "b");
    await page.waitFor("!document.querySelector('#panel').hidden", 5000, "按 B 打开战况栏");
    await nextFrames();
    const race = await page.evaluate("[...document.querySelectorAll('#teams .race')].map((node) => node.textContent)");
    assert.equal(race.length, 2);
    for (const line of race) {
        assert.match(line, /^每秒 \+\d+(?:\.\d{1,2})? · (预计 \d\d:\d\d 到门槛|时限内达不到|没有在产的枢纽站|已到门槛)$/);
    }
    const png = decodePng(await page.screenshot());
    for (const id of ["#income", "#army"]) {
        const box = await rect(id);
        const stats = regionStats(png, { left: box.left, top: box.top, right: box.right, bottom: box.bottom });
        assert.ok(stats.colors >= 4, `${id} 画出了 ${stats.colors} 种颜色`);
        const readout = await page.evaluate(`document.querySelector('${id}-readout').textContent`);
        assert.match(readout, /^\d\d:\d\d/);
    }
    const now = await state();
    const feed = await page.evaluate("window.snwPlayer.feed()");
    const shown = feed.filter((item) => item.tick <= Math.ceil(now.time)).slice(-10).reverse();
    assert.equal(await page.evaluate("document.querySelectorAll('#feed .item').length"), shown.length);
    const index = shown.findIndex((item) => item.at !== null && item.tick >= 100);
    assert.ok(index >= 0, "事件流里有带位置的事件");
    const item = shown[index];
    await page.click(...(await center(`#feed .item[data-index='${index}']`)));
    await page.waitFor(`window.snwPlayer.state().time === ${item.tick - 100} && !window.snwPlayer.state().waiting`, 10000, "跳到事件前 5 秒");
    const jumped = await state();
    assert.equal(jumped.camera.x, item.at[0]);
    assert.equal(jumped.camera.y, item.at[1]);
});

test("打开导播后镜头移向热点，开着图层和导播 8 倍速播放帧率不低于下限，手动拖动后导播关闭", async (t) => {
    const hotspots = await page.evaluate("window.snwPlayer.hotspots()");
    assert.ok(hotspots.length > 0, "有镜头热点");
    const top = hotspots.reduce((best, hotspot) => (hotspot.score > best.score ? hotspot : best));
    const timeline = await rect("#timeline");
    const lastTick = (await state()).lastTick;
    await page.click(timeline.left + (top.tick / lastTick) * timeline.width, timeline.top + timeline.height - 10);
    await page.waitFor("!window.snwPlayer.state().waiting", 10000, "热点处的画面");
    const extent = (await state()).extent;
    await minimapClick(top.x < extent / 2 ? extent * 0.95 : extent * 0.05, top.y < extent / 2 ? extent * 0.95 : extent * 0.05);
    const away = await state();
    assert.equal(away.director.enabled, false);
    await press("KeyD", "d");
    const following = await page.waitFor("window.snwPlayer.state().director.enabled && window.snwPlayer.state().director.following", 5000, "导播选定目标");
    await sleep(1500);
    const directed = await state();
    const distance = (camera) => Math.hypot(camera.x - following.x, camera.y - following.y);
    assert.ok(distance(directed.camera) < distance(away.camera) * 0.2, `导播后镜头离目标 ${distance(directed.camera).toFixed(0)}，开始时 ${distance(away.camera).toFixed(0)}`);
    const near = hotspots.some((hotspot) => Math.abs(hotspot.tick - directed.time) <= 80 && Math.hypot(hotspot.x - following.x, hotspot.y - following.y) <= 24000);
    assert.ok(near, "导播的目标在显示时刻附近的热点处");
    for (const id of ["#layer-supply", "#layer-network"]) {
        if (!(await page.evaluate(`document.querySelector('${id}').classList.contains('active')`))) {
            await page.click(...(await center(id)));
        }
    }
    await page.click(timeline.left + timeline.width * 0.3, timeline.top + timeline.height - 10);
    await page.waitFor("!window.snwPlayer.state().waiting", 10000, "跳到 30% 处");
    await press("Space", " ");
    await sleep(500);
    const { rate, last } = await playbackRate(2500);
    measured.push(last);
    assertRate(rate, 160);
    assert.equal(last.director.enabled, true);
    assert.ok(last.layers.supply && last.layers.network);
    t.diagnostic(`图层和导播打开时 8 倍速：${last.fps.toFixed(1)} fps，每帧主线程 ${last.drawMs.toFixed(2)} ms`);
    await press("Space", " ");
    const image = await shoot("10-director");
    assert.ok(image.luminance > 20, `导播画面亮度 ${image.luminance.toFixed(2)}`);
    const stage = await rect("#stage");
    const from = [stage.left + stage.width * 0.4, stage.top + stage.height * 0.5];
    await page.drag(from, [from[0] + 60, from[1] + 40], 4);
    await page.waitFor("!window.snwPlayer.state().director.enabled && !document.querySelector('#director').classList.contains('active')", 5000, "拖动后导播关闭");
    const { lens } = await state();
    assert.ok(lens.elevation > 0.5, `接过镜头后保持导播的俯角 ${lens.elevation}`);
    for (const cinematic of [true, false]) {
        await press("KeyC", "c");
        await page.waitFor(`window.snwPlayer.state().lens.cinematic === ${cinematic}`, 5000, "进出电影视角");
    }
    assert.deepEqual((await state()).lens, lens, "进出一次电影视角，俯角不变");
});

test("暂停后 3D 画面静止；按方向键跳走再跳回同一显示时刻，画面和跳走之前相同", async () => {
    if (!(await state()).paused) {
        await press("Space", " ");
    }
    await sleep(300);
    const first = await capture("still-1");
    await sleep(600);
    const second = await capture("still-2");
    assert.equal(changedPixels(first.image, second.image, first.region), 0, "暂停后画面仍在变化");
    const time = (await state()).time;
    await press("ArrowRight", "ArrowRight");
    await page.waitFor(`window.snwPlayer.state().time > ${time} && !window.snwPlayer.state().waiting`, 10000, "向后跳转");
    await press("ArrowLeft", "ArrowLeft");
    await page.waitFor(`Math.abs(window.snwPlayer.state().time - ${time}) < 1e-6 && !window.snwPlayer.state().waiting`, 10000, "跳回原来的显示时刻");
    await sleep(300);
    const back = await capture("still-3");
    assert.equal(changedPixels(first.image, back.image, first.region), 0, "跳回同一显示时刻后画面不同");
});

test("电影视角全屏显示战场，旋转和缩放独立于战术视角，退出时还原镜头及图层", async () => {
    await page.click(...(await center("#fit")));
    await nextFrames();
    const before = await state();
    const stage = await rect("#stage");
    await page.click(...(await center("#cinema")));
    await page.waitFor("window.snwPlayer.state().lens.cinematic && document.querySelector('#stage').clientHeight === innerHeight", 5000, "进入电影视角");
    await nextFrames();
    const cinema = await state();
    assert.equal((await rect("#stage")).width, WIDTH);
    assert.ok((await rect("#bar")).height > 0 && (await rect("#timeline")).height > 0, "刚进入时顶栏和时间轴还在");
    await page.waitFor("!document.querySelector('#app').classList.contains('awake')", 5000, "静止时收起顶栏和时间轴");
    for (const id of ["#bar", "#timeline", "#minimap", "#panel", ".overlay"]) assert.equal((await rect(id)).height, 0);
    await press("KeyS", "s");
    await press("KeyN", "n");
    assert.deepEqual((await state()).layers, before.layers);
    const x = WIDTH / 2;
    const y = HEIGHT / 2;
    for (const [type, px, buttons] of [["mousePressed", x, 2], ["mouseMoved", x + 114, 2], ["mouseReleased", x + 114, 0]]) {
        await page.send("Input.dispatchMouseEvent", { type, x: px, y: px === x ? y : y + 65, button: "right", buttons, clickCount: 1 });
    }
    await nextFrames();
    const after = await state();
    assert.ok(Math.abs(after.lens.bearing - cinema.lens.bearing) > 0.5);
    assert.ok(after.lens.elevation < cinema.lens.elevation - 0.15);
    assert.deepEqual(after.camera, cinema.camera);
    await page.wheel(x, y, 180);
    await nextFrames();
    assert.ok((await state()).camera.span > after.camera.span);
    await page.drag([x, y], [x + 84, y - 20], 4);
    await nextFrames();
    assert.notDeepEqual((await state()).camera, after.camera);
    await page.waitFor("!document.querySelector('#app').classList.contains('awake')", 5000, "静止时隐藏提示");
    // 等比分牌滑到位、提示淡出。
    await sleep(400);
    const region = { left: 0, right: WIDTH, top: 0, bottom: HEIGHT };
    const image = await page.screenshot();
    if (process.env.SNW_SHOTS !== undefined) writeFileSync(join(process.env.SNW_SHOTS, "11-cinema.png"), image);
    const first = decodePng(image);
    const imageStats = regionStats(first, region);
    assert.ok(imageStats.colors >= 15 && imageStats.luminance > 20, JSON.stringify({ screen: imageStats, camera: (await state()).camera, start: before.camera, perspective: before.perspective }));
    await press("ArrowRight", "ArrowRight");
    await page.waitFor(`window.snwPlayer.state().time > ${before.time} && !window.snwPlayer.state().waiting`, 10000, "电影视角跳转");
    await press("ArrowLeft", "ArrowLeft");
    await page.waitFor(`Math.abs(window.snwPlayer.state().time - ${before.time}) < 1e-6 && !window.snwPlayer.state().waiting`, 10000, "电影视角跳回");
    await page.waitFor("!document.querySelector('#app').classList.contains('awake')", 5000, "静止时又收起顶栏和时间轴");
    await sleep(400);
    const back = decodePng(await page.screenshot());
    assert.equal(changedPixels(first, back, region), 0);
    await page.wheel(x, y, -4000);
    await page.waitFor("window.snwPlayer.state().camera.span === 4500", 5000, "电影视角拉到最近的 4.5 格");
    await nextFrames();
    assert.equal((await state()).time, before.time);
    await checkTerrain(page, true);
    await press("Escape", "Escape");
    await page.waitFor("!window.snwPlayer.state().lens.cinematic", 5000, "退出电影视角");
    await nextFrames();
    const restored = await state();
    assert.deepEqual(restored.camera, before.camera);
    assert.deepEqual(restored.lens, before.lens);
    assert.deepEqual(restored.layers, before.layers);
    assert.equal(restored.selected, before.selected);
    assert.equal(restored.perspective, before.perspective);
    assert.equal(restored.paused, before.paused);
    assert.equal(restored.speed, before.speed);
    assert.equal((await rect("#stage")).height, stage.height);
});

test("战况栏可以折叠，电影视角的导播可开关，Home 切回全图", async () => {
    if ((await state()).lens.cinematic) await press("Escape", "Escape");
    await page.click(...(await center("#stats")));
    assert.equal((await rect("#panel")).width, 0);
    await press("KeyC", "c");
    await press("KeyD", "d");
    await nextFrames();
    assert.equal((await state()).director.enabled, true);
    assert.equal((await state()).lens.cinematic, true);
    await page.click(...(await center("#exit-cinema")));
    assert.equal((await state()).lens.cinematic, false);
    assert.equal((await rect("#panel")).width, 0);
    await press("KeyB", "b");
    assert.ok((await rect("#panel")).width > 0);
    await press("KeyC", "c");
    await press("Home", "Home");
    await nextFrames();
    const fitted = await state();
    assert.equal(fitted.director.enabled, false);
    assert.equal(fitted.lens.cinematic, false);
    assert.ok(fitted.camera.span >= fitted.extent);
});

async function slowDown() {
    for (const rate of THROTTLE_RATES) {
        const since = Date.now();
        await page.send("Emulation.setCPUThrottlingRate", { rate });
        const interval = await page.evaluate(FRAME_INTERVAL);
        if (interval > SLOW_INTERVAL_MS) {
            return { rate, interval, since };
        }
    }
    throw new Error(`CPU 降速 ${THROTTLE_RATES.at(-1)} 倍时相邻两帧间隔的中位数仍不超过 ${SLOW_INTERVAL_MS} 毫秒`);
}

test("画质为自动时，CPU 降速到相邻两帧的间隔超过 20 毫秒，画布的 data-quality 在 5 秒内降一档", async (t) => {
    assert.equal(await tier(), "high");
    assert.equal(await bloom(), "on");
    const paused = (await state()).paused;
    if (paused) await press("Space", " ");
    try {
        await page.waitFor("!snwPlayer.state().paused && !snwPlayer.state().waiting", 5000, "在连续绘制时测量降档");
        const { rate, interval, since } = await slowDown();
        t.diagnostic(`CPU 降速 ${rate} 倍，相邻两帧间隔的中位数 ${interval.toFixed(1)} 毫秒`);
        await page.waitFor("document.querySelector('#stage canvas.renderer').dataset.quality === 'medium'", QUALITY_DROP_MS - (Date.now() - since), "画质降到中档");
        assert.equal(await bloom(), "on");
    } finally {
        await page.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        if (paused && !(await state()).paused) await press("Space", " ");
    }
});

test("自动画质按屏幕自己的刷新间隔判断快慢", async () => {
    const { Governor } = await import("../dist/scene3d/quality.js");
    const play = (gap) => {
        const governor = new Governor("auto");
        let scale;
        for (let now = 0, i = 0; now < 20000; now += gap(i), i += 1) {
            governor.sample(now);
            scale = governor.resolution(now, 1920 * 1080, true);
        }
        return { tier: governor.tier, scale };
    };
    for (const hertz of [50, 57, 60, 144]) assert.deepEqual(play((i) => 1000 / hertz + (i % 3) - 1), { tier: "high", scale: 1 }, `${hertz} Hz`);
    const late = play((i) => i % 4 ? 1000 / 60 : 2000 / 60);
    assert.ok(late.scale < 1, "每四帧慢一帧时降分辨率");
    assert.equal(late.tier, "high");
    const slow = play(() => 2000 / 60);
    assert.ok(slow.scale < 1 || slow.tier === "low", "每帧都慢时一直降");
    assert.equal(slow.tier, "low");
});

test("自动画质在暂停期间反复切换图层时保持三维分辨率", async () => {
    const view = await openPage(browser, `${server.url}?renderer=three&quality=auto&paused=1&tick=300`, { width: 1920, height: 1080 });
    try {
        await view.waitFor("window.snwPlayer?.state().time === 300 && !snwPlayer.state().waiting && document.querySelector('#notice').hidden", 30000, "定位后暂停");
        const button = await view.evaluate(`(() => {
            const rect = document.querySelector("#layer-supply").getBoundingClientRect();
            return [rect.left + rect.width / 2, rect.top + rect.height / 2];
        })()`);
        await sleep(2100);
        const initial = await view.evaluate("snwPlayer.state().layers.supply");
        for (let i = 0; i < 28; i++) {
            await view.click(...button);
            await sleep(50);
            const state = await view.evaluate("snwPlayer.state()");
            assert.equal(state.time, 300);
            assert.equal(state.layers.supply, i % 2 === 0 ? !initial : initial);
            assert.equal(await view.evaluate("document.querySelector('#stage canvas.renderer').dataset.renderScale"), "1");
        }
        assert.deepEqual(view.problems, []);
    } finally {
        await view.close();
    }
});

test("自动画质在大视口持续超时时降低三维分辨率，保持画布和拾取精度，小视口恢复原比例", async (t) => {
    const view = await openPage(browser, `${server.url}?renderer=three&quality=auto`, { width: 1920, height: 1080 });
    const sample = () => view.evaluate(`(() => {
        const stage = document.querySelector("#stage");
        const canvas = stage.querySelector("canvas.renderer");
        const gl = canvas.getContext("webgl2");
        const x = stage.clientWidth * 0.41, y = stage.clientHeight * 0.63;
        const point = snwPlayer.ground(x, y);
        const [sx, sy] = snwPlayer.screen(...point);
        return {
            scale: Number(canvas.dataset.renderScale), bloom: canvas.dataset.bloom, point,
            stage: [stage.clientWidth, stage.clientHeight], pixels: [gl.drawingBufferWidth, gl.drawingBufferHeight],
            offset: Math.hypot(sx - x, sy - y), error: gl.getError()
        };
    })()`);
    try {
        await view.waitFor("window.snwPlayer?.state().time > 45 && !snwPlayer.state().waiting", 30000, "自动画质开始连续播放");
        // 导播会换镜头，前后两次取样要看同一处地面。
        await view.evaluate("document.querySelector('#director').click()");
        const initial = await sample();
        assert.equal(initial.scale, 1);
        let result = initial;
        for (const rate of THROTTLE_RATES) {
            await view.send("Emulation.setCPUThrottlingRate", { rate });
            await sleep(960);
            result = await sample();
            if (result.scale < 1) break;
        }
        await view.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        t.diagnostic(`画布 ${result.pixels.join("×")}，内部比例 ${result.scale.toFixed(3)}，拾取偏差 ${result.offset.toFixed(3)} px`);
        assert.ok(result.scale < 1 && result.scale ** 2 * result.pixels[0] * result.pixels[1] >= 1600 * 900 - 1);
        assert.deepEqual(result.pixels, initial.stage);
        assert.deepEqual(result.point, initial.point);
        assert.equal(result.offset, initial.offset);
        assert.equal(result.bloom, "on");
        assert.equal(result.error, 0);
        await view.send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
        await view.waitFor("document.querySelector('#stage canvas.renderer').width === " + WIDTH + " && document.querySelector('#stage canvas.renderer').dataset.renderScale === '1'", 5000, "缩小后恢复原比例");
        const resized = await sample();
        assert.deepEqual(resized.pixels, resized.stage);
        assert.equal(resized.error, 0);
        assert.deepEqual(view.problems, []);
    } finally {
        await view.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        await view.close();
    }
});

test("地址里指定低档画质时，画布标记 data-quality=low、data-bloom=off，正常播放且没有页面错误", async () => {
    const low = await openPage(browser, `${server.url}?renderer=three&quality=low`, { width: WIDTH, height: HEIGHT });
    try {
        await low.waitFor("window.snwPlayer && window.snwPlayer.state().time > 10", 30000, "低档开始播放");
        const marks = await low.evaluate("(() => { const canvas = document.querySelector('#stage canvas.renderer'); return { quality: canvas.dataset.quality, bloom: canvas.dataset.bloom }; })()");
        assert.deepEqual(marks, { quality: "low", bloom: "off" });
        await checkTerrain(low, false);
        assert.deepEqual(low.problems, []);
    } finally {
        await low.close();
    }
});

test("指定电影视角后由导播运镜，画面上有比分和字幕，正常播放并支持返回战术视角", async () => {
    const movie = await openPage(browser, `${server.url}?cinema=1&quality=medium`, { width: WIDTH, height: HEIGHT });
    try {
        await movie.waitFor("window.snwPlayer && window.snwPlayer.state().time > 10", 30000, "开始播放");
        const first = await movie.evaluate("window.snwPlayer.state()");
        assert.ok(first.lens.cinematic);
        assert.equal(first.renderer, "three");
        assert.equal(await movie.evaluate("document.querySelector('#stage canvas.renderer').dataset.quality"), "medium");
        assert.equal(first.director.enabled, true);
        await movie.waitFor("window.snwPlayer.state().scout === 'done' && window.snwPlayer.state().director.following", 30000, "导播排好镜头表");
        const text = await movie.evaluate("[document.querySelector('#caption'), document.querySelector('#score')].map(node => node.hidden || node.offsetHeight === 0 ? '' : node.textContent)");
        assert.ok(text.every(line => line.includes("t11_rusher") || line.includes("t21_expander") || line.includes("全图")), JSON.stringify(text));
        await movie.send("Input.dispatchKeyEvent", { type: "keyDown", code: "KeyC", key: "c" });
        await movie.send("Input.dispatchKeyEvent", { type: "keyUp", code: "KeyC", key: "c" });
        await movie.waitFor("!window.snwPlayer.state().lens.cinematic && window.snwPlayer.state().director.enabled", 5000, "回到战术视角，导播继续带着看");
        await checkTerrain(movie, true);
        assert.deepEqual(movie.problems, []);
    } finally {
        await movie.close();
    }
});

test("按链接指定的 tick 打开电影视角后保持暂停，退出时恢复战术视角", async () => {
    const hotspots = await page.evaluate("window.snwPlayer.hotspots()");
    const current = await state();
    const target = hotspots.find(hit => hit.kind === "fight" && hit.tick > 1000 && hit.tick < current.lastTick - 100);
    assert.ok(target);
    const shot = await openPage(browser, `${server.url}?tick=${target.tick}&paused=1&cinema=1`, { width: WIDTH, height: HEIGHT });
    try {
        await shot.waitFor("window.snwPlayer?.state().lens.cinematic && !window.snwPlayer.state().waiting && document.querySelector('#notice').hidden", 25000, "定位到指定时刻");
        await sleep(250);
        const s = await shot.evaluate("window.snwPlayer.state()");
        assert.equal(s.time, target.tick);
        assert.equal(s.paused, true);
        assert.ok(hotspots.some(hit => Math.abs(hit.tick - s.time) <= s.ticksPerSecond * 3 && hit.x === s.camera.x && hit.y === s.camera.y));
        await shot.send("Input.dispatchKeyEvent", { type: "keyDown", code: "Escape", key: "Escape" });
        await shot.send("Input.dispatchKeyEvent", { type: "keyUp", code: "Escape", key: "Escape" });
        await shot.waitFor("!window.snwPlayer.state().lens.cinematic && window.snwPlayer.state().camera.span >= window.snwPlayer.state().extent", 5000, "恢复战术视角");
        assert.deepEqual(shot.problems, []);
    } finally {
        await shot.close();
    }
});

test("同一帧内恢复播放并切换倍速，回放时刻不会退到定位点之前", async () => {
    const shot = await openPage(browser, "about:blank", { width: WIDTH, height: HEIGHT });
    try {
        await shot.send("Page.addScriptToEvaluateOnNewDocument", { source: `
            const readings = [];
            function sample() {
                const state = window.snwPlayer?.state();
                if (state && !state.waiting && document.querySelector("#notice").hidden) {
                    readings.push(state.time);
                    if (readings.length === 1) {
                        document.querySelector("#play").click();
                        document.querySelector("[data-speed='8']").click();
                    }
                }
                if (readings.length < 10) requestAnimationFrame(sample);
                else window.playbackTimes = readings;
            }
            requestAnimationFrame(sample);
        ` });
        await shot.send("Page.navigate", { url: `${server.url}?tick=250&paused=1&cinema=1` });
        const times = await shot.waitFor("window.playbackTimes", 30000, "恢复播放");
        assert.equal(times[0], 250);
        assert.ok(times.at(-1) > times[0]);
        assert.deepEqual(times, times.toSorted((a, b) => a - b));
        assert.equal(await shot.evaluate("window.snwPlayer.state().speed"), 8);
        assert.deepEqual(shot.problems, []);
    } finally {
        await shot.close();
    }
});

test("镜头链接按格数、方位角和俯角构图，退出后恢复全图", async () => {
    const shot = await openPage(browser, `${server.url}?tick=250&paused=1&cinema=1&shot=124.5,76.25,7,-32,8.2`, { width: WIDTH, height: HEIGHT });
    try {
        await shot.waitFor("window.snwPlayer?.state().lens.cinematic && !window.snwPlayer.state().waiting && document.querySelector('#notice').hidden", 25000, "镜头定位");
        const s = await shot.evaluate("window.snwPlayer.state()");
        assert.equal(s.time, 250);
        assert.equal(s.paused, true);
        assert.deepEqual(s.camera, { x: 124500, y: 76250, span: 7000 });
        assert.ok(Math.abs(s.lens.bearing + 32 * Math.PI / 180) < 1e-8);
        assert.ok(Math.abs(s.lens.elevation - 8.2 * Math.PI / 180) < 1e-8);
        await shot.send("Input.dispatchKeyEvent", { type: "keyDown", code: "Escape", key: "Escape" });
        await shot.send("Input.dispatchKeyEvent", { type: "keyUp", code: "Escape", key: "Escape" });
        await shot.waitFor("!window.snwPlayer.state().lens.cinematic && window.snwPlayer.state().camera.span >= window.snwPlayer.state().extent", 5000, "恢复全图");
        assert.deepEqual(shot.problems, []);
    } finally {
        await shot.close();
    }
});

async function openMatch() {
    const { Engine } = await import("../dist/wasm.js");
    const { parseScene } = await import("../dist/scene.js");
    const { decode } = await import("../dist/frame.js");
    const { CODES } = await import("../dist/schema.js");
    const engine = await Engine.load(readFileSync(join(distDir, "snw_viewer.wasm")));
    const result = engine.open(readFileSync(replay));
    assert.ok(result.ok, result.error);
    const scene = parseScene(result.scene);
    let state = "running";
    while (state === "running") state = engine.scout(1000);
    assert.equal(state, "done");
    return { engine, scene, decode, CODES };
}

async function vehicleInBattle() {
    const { engine, scene, decode, CODES } = await openMatch();
    assert.ok(engine.seek(0, 0));
    for (;;) {
        const batch = engine.produce(64);
        if (!batch.count) break;
        for (const { tick, units, shots } of decode(batch.buffer, scene.layout)) {
            if (shots.rows < 3 || tick + 5 * scene.ticksPerSecond >= scene.last_tick) continue;
            for (let i = 0; i < units.rows; i++) {
                if (scene.unit_kinds[units.kind[i]] === "infantry" || !(units.state[i] & CODES.unit_state.moving)) continue;
                const near = (x, y) => Math.hypot(x - units.x[i], y - units.y[i]) < 6 * scene.map.cell;
                let count = 0;
                for (let j = 0; j < shots.rows; j++) {
                    if (near(shots.from_x[j], shots.from_y[j]) || near(shots.to_x[j], shots.to_y[j])) count++;
                }
                if (count >= 6) return { tick, x: units.x[i] / scene.map.cell, y: units.y[i] / scene.map.cell };
            }
        }
    }
    assert.fail("缺少车辆在交战中移动的画面");
}

test("近景烟火与车辆随回放变化，各档画质跳回同一时刻后重现", async () => {
    const { tick, x, y } = await vehicleInBattle();
    const region = { left: 160, right: WIDTH - 160, top: 100, bottom: HEIGHT - 100 };
    for (const quality of ["high", "medium", "low"]) {
        const url = `${server.url}?renderer=three&quality=${quality}&tick=${tick}&paused=1&cinema=1&shot=${x},${y},14,67.55,26`;
        const tab = await openPage(browser, url, { width: WIDTH, height: HEIGHT });
        const captureAt = async condition => {
            await tab.waitFor(`window.snwPlayer && !snwPlayer.state().waiting && snwPlayer.state().renderedTick === snwPlayer.state().time && snwPlayer.state().paused && snwPlayer.state().scout === 'done' && ${condition} && !document.querySelector('#app').classList.contains('awake')`, 30000, "近景回放定位");
            await tab.evaluate("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
            const canvas = await tab.evaluate(`(() => {
                const c = document.querySelector('#stage canvas.renderer');
                return [c.dataset.quality, c.getContext("webgl2").getError(), snwPlayer.state().error];
            })()`);
            assert.deepEqual(canvas, [quality, 0, null]);
            return decodePng(await tab.screenshot());
        };
        const jump = async code => {
            for (const type of ["keyDown", "keyUp"]) await tab.send("Input.dispatchKeyEvent", { type, code, key: code });
        };
        try {
            const first = await captureAt(`snwPlayer.state().time === ${tick}`);
            assert.ok(regionStats(first, region).colors > 40);
            await jump("ArrowRight");
            const later = await captureAt(`snwPlayer.state().time > ${tick}`);
            const changes = changedPixels(first, later, region);
            assert.ok(changes > 1000, `${quality} 画质下，车辆周围变化 ${changes} 像素，起始 tick ${tick}`);
            await jump("ArrowLeft");
            const back = await captureAt(`snwPlayer.state().time === ${tick}`);
            assert.equal(changedPixels(first, back, region), 0, quality);
            assert.deepEqual(tab.problems, []);
        } finally {
            await tab.close();
        }
    }
});

test("电影视角播放到最后一帧时自动暂停，再按空格从开场播放", async () => {
    const start = facts.result.tick - 12;
    const shot = await openPage(browser, `${server.url}?tick=${start}&paused=1&cinema=1`, { width: WIDTH, height: HEIGHT });
    const space = async () => {
        await shot.send("Input.dispatchKeyEvent", { type: "keyDown", code: "Space", key: " " });
        await shot.send("Input.dispatchKeyEvent", { type: "keyUp", code: "Space", key: " " });
    };
    try {
        await shot.waitFor(`window.snwPlayer?.state().lens.cinematic && window.snwPlayer.state().time === ${start} && !window.snwPlayer.state().waiting`, 30000, "定位到回放尾部");
        await space();
        await shot.waitFor(`window.snwPlayer.state().time === ${facts.result.tick} && !window.snwPlayer.state().waiting`, 5000, "播放到末帧");
        assert.equal(await shot.evaluate("window.snwPlayer.state().paused"), true);
        await space();
        await shot.waitFor("window.snwPlayer.state().time > 0 && window.snwPlayer.state().time < 60 && !window.snwPlayer.state().waiting", 5000, "从开场播放");
        const next = await shot.evaluate("window.snwPlayer.state()");
        assert.equal(next.paused, false);
        assert.equal(next.lens.cinematic, true);
        assert.equal(next.error, null);
        assert.deepEqual(shot.problems, []);
    } finally {
        await shot.close();
    }
});

test("播到最后一刻弹出结算，重看从头播放，关掉结算以后留在终局画面", async () => {
    const start = facts.result.tick - 12;
    const names = encodeURIComponent(JSON.stringify(["甲方脚本", "乙方脚本"]));
    const shot = await openPage(browser, `${server.url}?tick=${start}&paused=1&cinema=1&names=${names}`, { width: WIDTH, height: HEIGHT });
    const click = async (selector) => {
        const [x, y] = await shot.evaluate(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
        await shot.click(x, y);
    };
    const finish = async () => {
        await shot.waitFor(`window.snwPlayer?.state().time === ${start} && !window.snwPlayer.state().waiting`, 30000, "定位到回放尾部");
        assert.equal(await shot.evaluate("document.querySelector('#result').hidden"), true);
        await shot.send("Input.dispatchKeyEvent", { type: "keyDown", code: "Space", key: " " });
        await shot.send("Input.dispatchKeyEvent", { type: "keyUp", code: "Space", key: " " });
        await shot.waitFor("!document.querySelector('#result').hidden", 5000, "弹出结算");
    };
    try {
        await finish();
        const text = await shot.evaluate("document.querySelector('#result').innerText");
        assert.ok(text.includes("甲方脚本") && text.includes("乙方脚本"), text);
        assert.match(text, facts.result.winner_team === null ? /平局/ : /(甲方脚本|乙方脚本) 获胜/);
        assert.equal(await shot.evaluate("document.title"), "甲方脚本 对 乙方脚本 · 补给网战争");
        assert.equal(await shot.evaluate("document.querySelector('#rematch').hidden"), true, "单独打开时不能再打一场");
        await click("#dismiss");
        await sleep(300);
        assert.equal(await shot.evaluate("document.querySelector('#result').hidden"), true);
        await shot.send("Input.dispatchKeyEvent", { type: "keyDown", code: "ArrowLeft", key: "ArrowLeft" });
        await shot.send("Input.dispatchKeyEvent", { type: "keyUp", code: "ArrowLeft", key: "ArrowLeft" });
        await shot.waitFor(`window.snwPlayer.state().time < ${start} && !window.snwPlayer.state().waiting`, 10000, "后退");
        await shot.evaluate("window.snwPlayer.state().paused");
        await shot.send("Input.dispatchKeyEvent", { type: "keyDown", code: "Space", key: " " });
        await shot.send("Input.dispatchKeyEvent", { type: "keyUp", code: "Space", key: " " });
        await shot.waitFor("!document.querySelector('#result').hidden", 20000, "再次播到末尾又弹出结算");
        await click("#again");
        await shot.waitFor("window.snwPlayer.state().time > 0 && window.snwPlayer.state().time < 60 && !window.snwPlayer.state().paused && document.querySelector('#result').hidden", 5000, "重看一遍");
        assert.deepEqual(shot.problems, []);
    } finally {
        await shot.close();
    }
});

test("窗口窄时视野、图层和帧率收进下拉，按 Esc 收起；从开打看起时定位到第一场大规模交战之前", async () => {
    const small = await openPage(browser, `${server.url}?start=action&quality=low`, { width: 412, height: 760 });
    try {
        await small.waitFor("window.snwPlayer?.state().time > 0 && !window.snwPlayer.state().waiting && document.querySelector('#notice').hidden", 40000, "开始播放");
        const { time, ticksPerSecond } = await small.evaluate("window.snwPlayer.state()");
        const battle = await small.evaluate("window.snwPlayer.markers().find(marker => marker.kind === 'battle')?.tick");
        if (battle !== undefined) assert.ok(time >= battle - 12 * ticksPerSecond && time <= battle, `从 ${time} 看起，第一场大规模交战在 ${battle}`);
        const shown = "document.querySelector('#perspective').getBoundingClientRect().height > 0";
        assert.equal(await small.evaluate(shown), false);
        await small.evaluate("document.querySelector('#more').click()");
        assert.equal(await small.evaluate(shown), true);
        await small.waitFor("document.querySelector('#fps').textContent !== ''", 5000, "下拉里的帧率");
        const inside = await small.evaluate("['#perspective', '#renderer', '#layer-supply', '#director', '#fps'].every(id => { const b = document.querySelector(id).getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.height > 0; })");
        assert.ok(inside, "下拉里的控件都在窗口内");
        await small.send("Input.dispatchKeyEvent", { type: "keyDown", code: "Escape", key: "Escape" });
        await small.send("Input.dispatchKeyEvent", { type: "keyUp", code: "Escape", key: "Escape" });
        assert.equal(await small.evaluate(shown), false);
        assert.deepEqual(small.problems, []);
    } finally {
        await small.close();
    }
});

test("载入无效文件后可重新选择本地回放，小窗电影视角仍会显示校验错误", async () => {
    const broken = join(dir, "broken.jsonl");
    const lines = readFileSync(replay, "utf8").trimEnd().split("\n");
    const at = lines.findIndex((s, index) => index > 200 && s.includes('"checksum"'));
    const row = JSON.parse(lines[at]);
    row.checksum = row.checksum.replace(/^./, digit => digit === "0" ? "1" : "0");
    lines[at] = JSON.stringify(row);
    writeFileSync(broken, lines.join("\n") + "\n");
    const small = await openPage(browser, `${server.url}?replay=style.css&cinema=1&quality=low`, { width: 740, height: 470 });
    try {
        await small.waitFor("!document.querySelector('#picker').hidden", 10000, "显示文件选择");
        const { root } = await small.send("DOM.getDocument", {});
        const { nodeId } = await small.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#file" });
        await small.send("DOM.setFileInputFiles", { nodeId, files: [broken] });
        await small.waitFor("window.snwPlayer?.state().lens.cinematic && window.snwPlayer.state().scout === 'failed' && document.querySelector('#problem').offsetHeight > 0", 25000, "显示校验错误");
        const text = await small.evaluate("document.querySelector('#problem').textContent");
        assert.ok(text.includes(`tick ${row.tick}`), text);
        assert.deepEqual(small.problems, []);
    } finally {
        await small.close();
    }
});

test("八人全图上空载车辆经过时，中部地形在高画质泛光下保持可见", async (t) => {
    const group = ["b0_balanced", "b1_rush", "b3_hold", "b5_raid"];
    const file = recordMatch(dir, { players: [...group, ...group], seed: 7, maxMinutes: 30 });
    const game = await startView(file);
    let overview;
    try {
        overview = await openPage(browser, `${game.url}?renderer=three&quality=high&tick=5450&paused=1`, { width: 1280, height: 810 });
        await overview.waitFor("window.snwPlayer?.state().time === 5450 && !window.snwPlayer.state().waiting && document.querySelector('#notice').hidden", 60000, "载入八人局");
        await overview.send("Input.dispatchKeyEvent", { type: "keyDown", code: "Home", key: "Home" });
        await overview.send("Input.dispatchKeyEvent", { type: "keyUp", code: "Home", key: "Home" });
        await sleep(350);
        const info = await overview.evaluate("window.snwPlayer.state()");
        assert.equal(info.error, null);
        assert.equal(info.extent, 512000);
        const board = await overview.evaluate("(() => { const { left, right, bottom } = document.querySelector('#score').getBoundingClientRect(); return { left, right, bottom, caption: document.querySelector('#story').getBoundingClientRect().top }; })()");
        assert.ok(board.left >= 0 && board.right <= 1280 && board.caption >= board.bottom, `八队的比分牌排在一行里，不压住字幕：${JSON.stringify(board)}`);
        assert.ok(info.camera.span >= info.extent);
        assert.equal(await overview.evaluate("document.querySelector('#stage canvas.renderer').dataset.bloom"), "on");
        const clip = { x: 400, y: 165, width: 480, height: 450, scale: 1 };
        const { data } = await overview.send("Page.captureScreenshot", { format: "png", fromSurface: true, clip });
        const image = decodePng(Buffer.from(data, "base64"));
        const stats = regionStats(image, { left: 0, top: 0, right: image.width, bottom: image.height });
        t.diagnostic(`八人全图中央的平均亮度 ${stats.luminance.toFixed(2)}，颜色数 ${stats.colors}`);
        assert.ok(stats.luminance > 35 && stats.colors > 40);
        await checkTerrain(overview, true);
        assert.deepEqual(overview.problems, []);
    } finally {
        await overview?.close();
        game.stop();
    }
});

test("缩小窗口再恢复时，战场、播放控件和时间线适配视口及设备像素比", async () => {
    const view = await openPage(browser, `${server.url}?renderer=three&quality=high&paused=1&tick=250`, { width: WIDTH, height: HEIGHT });
    try {
        await view.waitFor("window.snwPlayer?.state().time === 250 && !window.snwPlayer.state().waiting && document.querySelector('#notice').hidden", 30000, "载入缩放场景");
        for (const [width, height, deviceScaleFactor] of [[WIDTH, HEIGHT, 1], [WIDTH, HEIGHT, 1.5], [740, 470, 1], [412, 760, 2], [960, 600, 1.5], [WIDTH, HEIGHT, 1]]) {
            await view.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
            await sleep(300);
            const result = await view.evaluate(`(() => {
                const stage = document.querySelector("#stage");
                const gl = stage.querySelector("canvas.renderer").getContext("webgl2");
                const clipped = ["#stats", "#cinema", "#fit", "#play", "#timeline", "#speeds button:last-child"].filter(selector => {
                    const el = document.querySelector(selector);
                    const b = el.getBoundingClientRect();
                    const center = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
                    return b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight || !el.contains(center);
                });
                return { clipped, closed: document.querySelector("#panel").hidden, width: stage.clientWidth, height: stage.clientHeight, pixels: [gl.drawingBufferWidth, gl.drawingBufferHeight] };
            })()`);
            assert.equal(result.width, width);
            assert.equal(result.closed, true);
            assert.deepEqual(result.clipped, []);
            assert.deepEqual(result.pixels, [Math.floor(width * deviceScaleFactor), Math.floor(result.height * deviceScaleFactor)]);
            assert.equal(await view.evaluate("window.snwPlayer.state().time"), 250);
        }
        assert.deepEqual(view.problems, []);
    } finally {
        await view.close();
    }
});

test("同步播放偶尔补帧时跳过 GPU 栅栏，持续快速提交时限制帧队列", async () => {
    await page.waitFor("window.snwPlayer && document.querySelector('#stage canvas.renderer') !== null", 30000, "渲染器就绪");
    const result = await page.evaluate(`(async () => {
        const { WebGLRenderer } = await import("three");
        const { FrameQueue } = await import("./scene3d/post.js");
        const renderer = new WebGLRenderer();
        renderer.setSize(16, 16, false);
        const gl = renderer.getContext();
        const queue = new FrameQueue(renderer);
        try {
            const fences = [100, 103, 107, 124, 127, 130, 134, 143, 1200, 1209, 1218, 1228, 1240, 2300].map(now => {
                queue.begin(now);
                renderer.clear();
                queue.end();
                return queue.fence !== null && gl.isSync(queue.fence);
            });
            return { fences, error: gl.getError(), lost: gl.isContextLost() };
        } finally {
            queue.dispose();
            renderer.dispose();
        }
    })()`);
    assert.deepEqual(result, { fences: [false, false, false, false, false, false, true, true, false, false, false, true, true, false], error: 0, lost: false });
});

test("全程没有页面错误，稳定播放时帧率不低于下限", () => {
    assert.deepEqual(page.problems, []);
    assert.equal(measured.length, 3);
    for (const sample of measured) {
        assert.ok(sample.fps >= MIN_FPS, `${sample.speed} 倍速时帧率 ${sample.fps.toFixed(1)}`);
    }
});
