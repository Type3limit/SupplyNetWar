import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const viewerDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const arenaDir = join(viewerDir, "..");
export const packDir = join(arenaDir, "..", "supply-net-war");
export const distDir = join(viewerDir, "dist");

export function requireDist() {
    for (const file of ["index.html", "main.js", "worker.js", "snw_viewer.wasm"]) {
        if (!existsSync(join(distDir, file))) {
            throw new Error(`dist 里缺少 ${file}：先在 arena 目录运行 cargo viewer-wasm，再在 arena/viewer 目录运行 npm run build`);
        }
    }
}

export function arenaBinary() {
    const path = process.env.SNW_ARENA ?? join(arenaDir, "target", "release", process.platform === "win32" ? "arena.exe" : "arena");
    if (!existsSync(path)) {
        throw new Error(`找不到 ${path}：先在 arena 目录运行 cargo build --release -p snw-arena，或用环境变量 SNW_ARENA 指定`);
    }
    return path;
}

export function tempDir(name) {
    return mkdtempSync(join(tmpdir(), `snw-viewer-${name}-`));
}

export function removeDir(dir) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

// legacyMap 是还没有树木、民居、工事和中立设施的规则，formerMap 只换回旧的地形生成，旧的生成器不架桥，车辆能涉水。
// endless 把胜利点门槛抬到够不着，对局打满时限。
export function recordMatch(dir, { players, teams, seed, maxMinutes, legacyMap, formerMap, strategy, endless }) {
    const rules = JSON.parse(readFileSync(join(packDir, "rules.json"), "utf8"));
    if (legacyMap) {
        for (const key of ["engineering", "tactics", "strike", "facilities"]) delete rules[key];
        delete rules.economy.hub_worth;
        for (const key of ["trees_per_player", "houses_per_player", "garrison_capacity", "garrison_range_bonus", "evacuate_hp_pct"]) delete rules.map[key];
        for (const kind of ["tree", "house", "bunker", "lance", "fort", "supply_station", "watchtower", "silo", "power_plant", "radar_station"]) delete rules.structures[kind];
    }
    if (legacyMap || formerMap) {
        delete rules.units.destroyer;
        delete rules.units.assault;
        rules.structures.factory.trains = rules.structures.factory.trains.filter(kind => rules.units[kind]);
        delete rules.map.natural_terrain;
        delete rules.map.bridges;
        delete rules.structures.bridge;
        for (const unit of Object.values(rules.units)) if (unit.mobility === "vehicle") delete unit.mobility;
        Object.assign(rules.map, { wall_pct_min: 4, wall_pct_max: 14, river_count_min: 0, ford_count_min: 2, ford_count_max: 3 });
    }
    for (const count of Object.keys(rules.match.max_time_ms_by_players)) {
        rules.match.max_time_ms_by_players[count] = maxMinutes * 60 * 1000;
    }
    if (endless) {
        for (const count of Object.keys(rules.match.vp_goal_factor_by_teams)) rules.match.vp_goal_factor_by_teams[count] *= 100;
    }
    const rulesPath = join(dir, "rules.json");
    writeFileSync(rulesPath, JSON.stringify(rules));
    const replay = join(dir, `seed-${seed}.jsonl`);
    const args = ["run", "--rules", rulesPath, "--seed", String(seed), "--no-time-limit", "--replay", replay];
    if (strategy) args.push("--feature", "strategy");
    for (const player of players) {
        args.push("--player", player);
    }
    if (teams !== undefined) {
        args.push("--teams", teams);
    }
    const run = spawnSync(arenaBinary(), args, { encoding: "utf8" });
    if (run.status !== 0) {
        throw new Error(`arena run 失败：${run.stdout}\n${run.stderr}`);
    }
    return replay;
}

export function annotate(path, every) {
    const lines = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const players = lines[0].setup.teams.flat().length;
    let decision = 0;
    for (const line of lines) {
        if (line.type !== "tick") {
            continue;
        }
        decision += 1;
        // Why: 陪练脚本自己也写 memo 和标记，只留这里写的，侧栏和画面上显示的内容才确定。
        delete line.memos;
        delete line.marks;
        if (decision % every === 1) {
            line.memos = Array.from({ length: players }, (_, index) => [index + 1, `第 ${decision} 次决策：选手 ${index + 1} 的计划`]);
            line.marks = [[1, [{ x: 64000 + decision * 10, y: 64000, label: `目标 ${decision}` }]]];
        }
    }
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
}

export function replayFacts(path) {
    const lines = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const checksums = lines.filter((line) => line.type === "tick" && line.checksum !== undefined).length;
    const result = lines.find((line) => line.type === "result");
    return { checksums, result, header: lines[0] };
}

export async function startView(replay) {
    const child = spawn(arenaBinary(), ["view", replay, "--viewer", distDir, "--no-open", "--port", "0"], { stdio: ["ignore", "pipe", "inherit"] });
    const lines = createInterface({ input: child.stdout });
    const first = await new Promise((resolve, reject) => {
        lines.once("line", resolve);
        child.once("exit", (code) => reject(new Error(`arena view 退出，代码 ${code}`)));
    });
    const url = first.slice(first.indexOf("http://")).trim();
    return {
        url,
        stop() {
            lines.close();
            child.kill();
        },
    };
}
