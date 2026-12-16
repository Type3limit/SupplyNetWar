import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { launchBrowser, openPage } from "./cdp.mjs";
import { arenaBinary, packDir, tempDir, removeDir, startView } from "./support.mjs";

test("战略局可从预告跳到据点，争夺和倒计时随回放定位更新", async () => {
    const dir = tempDir("field");
    const file = join(dir, "field.jsonl");
    let browser;
    let server;
    try {
        const result = spawnSync(arenaBinary(), ["run", "--rules", join(packDir, "rules.json"), "--player", "b0_balanced", "--player", "b5_raid", "--feature", "strategy", "--seed", "172007", "--no-time-limit", "--replay", file], { encoding: "utf8" });
        assert.equal(result.status, 0, result.stderr);
        const [header, ...ticks] = readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
        const { period_ms, window_ms, notice_ms } = header.rules.strategy;
        const tick = header.rules.match.tick_ms;
        assert.equal(header.rules.features.strategy, true);
        assert.ok(ticks.some(line => line.submissions?.some(item => item.commands?.slots?.some(slot => slot.command?.op === "radar"))));
        server = await startView(file);
        browser = await launchBrowser(join(dir, "profile"), ["--window-size=1280,800"]);
        const steps = [[period_ms - notice_ms, "据点预告"], [period_ms + 5000, "争夺据点"], [period_ms + window_ms, ""]];
        for (const [ms, label] of steps) {
            const page = await openPage(browser, server.url + "?renderer=three&tick=" + ms / tick + "&paused=1", { width: 1280, height: 800 });
            try {
                await page.waitFor("window.snwPlayer?.state().time === " + ms / tick + " && !window.snwPlayer.state().waiting && document.querySelector('#notice').hidden", 30000, "局面定位");
                const selector = "document.querySelector('#objective')";
                if (!label) {
                    await page.waitFor(selector + ".hidden", 5000, "结束争夺");
                } else {
                    await page.waitFor("!" + selector + ".hidden && " + selector + ".textContent.includes('" + label + "')", 5000, label);
                    const button = await page.evaluate(selector + ".getBoundingClientRect().toJSON()");
                    assert.ok(button.height > 0 && button.x >= 0);
                    await page.click(button.x + button.width / 2, button.y + button.height / 2);
                    const state = await page.evaluate("window.snwPlayer.state()");
                    assert.ok(state.paused && !state.director.enabled);
                    assert.equal(state.time, ms / tick);
                    if (process.env.SNW_SHOTS && label === "争夺据点") writeFileSync(join(process.env.SNW_SHOTS, "zone.png"), await page.screenshot());
                }
                assert.deepEqual(page.problems, []);
            } finally {
                await page.close();
            }
        }
    } finally {
        await browser?.close();
        server?.stop();
        removeDir(dir);
    }
});

