import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { decodePng, launchBrowser, openPage, regionStats } from "./cdp.mjs";
import { recordMatch, removeDir, requireDist, startView, tempDir } from "./support.mjs";

const width = Number(process.env.SNW_WIDTH ?? 1920);
const height = Number(process.env.SNW_HEIGHT ?? 1080);
const duration = Number(process.env.SNW_SAMPLE_MS ?? 10000);
const uncapped = process.argv.includes("--uncapped");
const group = ["b0_balanced", "b1_rush", "b3_hold", "b5_raid"];
const games = [
    { players: ["t11_rusher", "t21_expander"], speed: 8, seed: 3, maxMinutes: 20 },
    { players: [...group, ...group], speed: 4, seed: 7, maxMinutes: 30 },
];

async function click(page, selector) {
    const point = await page.evaluate(`(() => {
        const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    })()`);
    await page.click(...point);
}

async function battlefield(page) {
    const w = Math.min(width, 320);
    const h = Math.min(height, 200);
    const clip = { x: Math.floor((width - w) / 2), y: Math.floor((height - h) / 2), width: w, height: h, scale: 1 };
    const { data } = await page.send("Page.captureScreenshot", { format: "png", fromSurface: true, clip });
    const image = decodePng(Buffer.from(data, "base64"));
    const { luminance, colors } = regionStats(image, { left: 0, top: 0, right: image.width, bottom: image.height });
    return { luminance: +luminance.toFixed(2), colors };
}

async function sample(page, mode, game) {
    await sleep(2600);
    const result = await page.evaluate(`new Promise(resolve => {
        const canvas = document.querySelector("#stage canvas.renderer");
        const gl = canvas.getContext("webgl2");
        const debug = gl.getExtension("WEBGL_debug_renderer_info");
        const gpu = debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
        const gaps = [];
        let first, start, previous, waits = 0;
        const measure = now => {
            const state = window.snwPlayer.state();
            if (state.waiting) waits++;
            if (first === undefined) {
                first = now;
                start = state.time;
            } else {
                gaps.push(now - previous);
            }
            previous = now;
            const ms = now - first;
            if (ms < ${duration}) {
                requestAnimationFrame(measure);
                return;
            }
            gaps.sort((a, b) => a - b);
            const percentile = p => +gaps[Math.ceil(gaps.length * p) - 1].toFixed(2);
            resolve({
                width: gl.drawingBufferWidth, height: gl.drawingBufferHeight, gpu, tier: canvas.dataset.quality,
                fps: +(gaps.length * 1000 / ms).toFixed(2), p95: percentile(0.95), p99: percentile(0.99),
                ms: +ms.toFixed(1), frames: gaps.length, over20: gaps.filter(gap => gap > 20).length, waits,
                ticksPerSecond: +((state.time - start) * 1000 / ms).toFixed(2), state,
            });
        };
        requestAnimationFrame(measure);
    })`);
    const { state, ...timing } = result;
    const image = await battlefield(page);
    console.log(JSON.stringify({ players: game.players.length, speed: game.speed, mode, uncapped, ...timing, image }));
    assert.ok(image.luminance > 20 && image.colors > 20, `场景中心亮度 ${image.luminance}，颜色数 ${image.colors}`);
    assert.equal(state.error, null);
    assert.equal(state.scout, "done");
    assert.equal(state.renderer, "three");
    assert.equal(state.lens.cinematic, mode === "cinema");
    assert.equal(state.director.enabled, mode !== "overview");
    assert.equal(state.layers.supply && state.layers.network, mode !== "overview");
    assert.equal(timing.tier, "high");
    assert.equal(timing.waits, 0);
    assert.equal(state.speed, game.speed);
    assert.ok(Math.abs(timing.ticksPerSecond - game.speed * state.ticksPerSecond) < 1);
    assert.deepEqual(page.problems, []);
    return timing;
}

async function measureGame(browser, dir, game) {
    const server = await startView(recordMatch(dir, game));
    let page;
    try {
        page = await openPage(browser, `${server.url}?quality=high&renderer=three`, { width, height });
        await page.waitFor("window.snwPlayer && window.snwPlayer.state().scout === 'done' && window.snwPlayer.state().time > 4", 90000, "完成预读");
        await click(page, "#play");
        await click(page, `[data-speed='${game.speed}']`);
        const at = await page.evaluate(`(() => {
            const box = document.querySelector("#timeline").getBoundingClientRect();
            return [box.left + box.width * 0.29, box.bottom - 8];
        })()`);
        const results = [];
        for (const mode of ["overview", "director", "cinema"]) {
            await page.click(...at);
            await page.waitFor("!window.snwPlayer.state().waiting", 15000, "跳转完成");
            // 播放一开始导播就是打开的，量全图时先回到全图。
            if (mode === "overview") await click(page, "#fit");
            if (mode === "director") {
                for (const selector of ["#layer-supply", "#layer-network", "#director"]) await click(page, selector);
            }
            await click(page, "#play");
            if (mode === "cinema") await click(page, "#cinema");
            results.push(await sample(page, mode, game));
            if (mode !== "cinema") await click(page, "#play");
        }
        return results;
    } finally {
        server.stop();
        await page?.close();
    }
}

requireDist();
assert.ok(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 && Number.isFinite(duration) && duration >= 1000);
const dir = tempDir("performance");
const flags = [`--window-size=${width},${height}`, "--force-device-scale-factor=1", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"];
if (uncapped) flags.push("--disable-frame-rate-limit", "--disable-gpu-vsync");
const browser = await launchBrowser(join(dir, "profile"), flags);
try {
    const results = [];
    for (const game of games) results.push(...await measureGame(browser, dir, game));
    if (uncapped) {
        for (const result of results) assert.ok(result.fps >= 60, `解除限帧后实测 ${result.fps} fps`);
    }
} finally {
    await browser.close();
    removeDir(dir);
}
