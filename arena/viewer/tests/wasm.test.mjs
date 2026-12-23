import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { annotate, distDir, recordMatch, removeDir, replayFacts, requireDist, tempDir } from "./support.mjs";

requireDist();
const load = (name) => import(pathToFileURL(join(distDir, name)).href);
const { Engine } = await load("wasm.js");
const { decode, findIndex } = await load("frame.js");
const { emptyMotion, interpolateUnits } = await load("interpolate.js");
const { powerOf, isLit } = await load("power.js");
const { Travel } = await load("scene3d/motion.js");
const { heightsOf, groundAt } = await load("scene3d/heights.js");
const { Machinery } = await load("scene3d/machinery.js");
const { Actors, pose } = await load("scene3d/actors.js");
const { closeModel } = await load("scene3d/models.js");
const { siteModel } = await load("scene3d/industry.js");
const { MeshBasicMaterial, Object3D } = await import("three");
const { COURSE_TICKS, courseAt, follow, wrap } = await load("course.js");
const { RADII, wheelRoll } = await load("scene3d/vehicles.js");
const { parseScene, objectiveAt, hubRate, hubWorth } = await load("scene.js");
const { describeObject } = await load("roles.js");
const { FrameStore } = await load("store.js");
const { CODES } = await load("schema.js");
const { supplyRadius, visibleTo, visibleUnit } = await load("renderer.js");

const dir = tempDir("wasm");
after(() => removeDir(dir));
const replayPath = recordMatch(dir, { players: ["b3_hold:factory_s=300,hub_turrets=1", "b1_rush"], seed: 381001, maxMinutes: 20, strategy: true });
annotate(replayPath, 25);
const replay = new Uint8Array(readFileSync(replayPath));
const facts = replayFacts(replayPath);
const wasm = readFileSync(join(distDir, "snw_viewer.wasm"));
const BATCH = 64;

async function open() {
    const engine = await Engine.load(wasm);
    const opened = engine.open(replay);
    assert.ok(opened.ok, opened.ok ? "" : opened.error);
    return { engine, scene: parseScene(opened.scene) };
}

function scoutAll(engine) {
    let state = "running";
    while (state === "running") {
        state = engine.scout(1000);
    }
    return state;
}

test("固守脚本派步兵入屋，首次从屋内开火时只有己方和全图视角能看到人数", async () => {
    const { engine, scene } = await open();
    assert.equal(scoutAll(engine), "done");
    assert.ok(engine.seek(0, 0));
    let shot;
    for (const { frame } of produceAll(engine, scene, Infinity)) {
        const { units: u, structures: s, shots } = frame;
        for (const shooter of shots.shooter) {
            const i = findIndex(u.id, u.rows, shooter);
            if (i < 0 || u.order[i] !== CODES.order.sheltered) continue;
            const id = u.order_x[i];
            const j = findIndex(s.id, s.rows, id);
            assert.ok(j >= 0);
            assert.equal(scene.structure_kinds[s.kind[j]], "house");
            assert.equal(scene.unit_kinds[u.kind[i]], "infantry");
            assert.equal(u.owner[i], s.owner[j]);
            assert.equal(u.x[i], s.x[j]);
            assert.equal(u.y[i], s.y[j]);
            const team = scene.teamOf.get(s.owner[j]);
            const enemy = scene.teams.find(t => t.id !== team).id;
            assert.ok(!visibleTo(u.seen[i], u.owner[i], scene, enemy));
            for (const side of [0, team, enemy]) assert.equal(visibleUnit(u, i, scene, side), false);
            const own = describeObject(scene, frame, id, team);
            assert.deepEqual(own, describeObject(scene, frame, id, 0));
            assert.ok(own.lines.some(line => /^驻守 [1-4] \/ 4$/.test(line)));
            const other = describeObject(scene, frame, id, enemy);
            assert.ok(other.lines.includes("敌方驻守"));
            assert.ok(!other.lines.some(line => line.startsWith("驻守 ")));
            shot = frame.tick;
            break;
        }
        if (shot) break;
    }
    assert.ok(shot > 0);
});

test("工兵建造工事和补给站，驻守者与补给库存仅对己方和全图公开", async () => {
    const path = recordMatch(dir, { players: ["b3_hold:factory_s=60", "b5_raid"], seed: 381117, maxMinutes: 20, strategy: true });
    const engine = await Engine.load(wasm);
    const opened = engine.open(new Uint8Array(readFileSync(path)));
    assert.ok(opened.ok, opened.ok ? "" : opened.error);
    const scene = parseScene(opened.scene);
    assert.equal(scoutAll(engine), "done");
    assert.ok(engine.seek(0, 0));
    const seen = new Set();
    const previous = new Map();
    let occupied = false;
    let unloaded = false;
    let consumed = false;
    let tower = false;
    let upgrade = false;
    let boostedHub = false;
    let drops = false;
    let zone = false;
    for (const { frame } of produceAll(engine, scene, Infinity)) {
        const { units: u, structures: s } = frame;
        for (let i = 0; i < u.rows; i++) seen.add(scene.unit_kinds[u.kind[i]]);
        for (let i = 0; i < s.rows; i++) {
            const kind = scene.structure_kinds[s.kind[i]];
            if (s.upgrade[i] && !upgrade) {
                assert.ok(scene.upgrade_names[s.upgrade[i] - 1]);
                assert.ok(describeObject(scene, frame, s.id[i], 0).lines.some(line => line.startsWith("升级")));
                upgrade = true;
            }
            if (kind === "hubstation" && scene.upgrade_names[s.upgrade[i] - 1] === "yield"
                && scene.power_names[s.power[i]] === "grid" && (s.state[i] & CODES.structure_state.working) && !(s.state[i] & CODES.structure_state.overdrive)) {
                const worth = hubWorth(scene, frame.tick, s.x[i], s.y[i]);
                assert.equal(hubRate(scene, frame, i), scene.rules.economy.hub_vp * worth / 100 * scene.rules.tactics.yield_pct / 100);
                boostedHub = true;
            }
            if (kind === "watchtower" && (s.state[i] & CODES.structure_state.built) && !tower) {
                assert.equal(supplyRadius({scene, next: frame, perspective: 0}, i), 0);
                assert.ok(describeObject(scene, frame, s.id[i], 0).title.startsWith("观察哨"));
                tower = true;
            }
            if (!["fort", "supply_station"].includes(kind) || !(s.state[i] & CODES.structure_state.built)) continue;
            const id = s.id[i];
            const team = scene.teamOf.get(s.owner[i]);
            const enemy = scene.teams.find(t => t.id !== team).id;
            if (kind === "fort") {
                if (occupied) continue;
                const own = describeObject(scene, frame, id, team);
                if (!own.lines.includes("驻守 3 / 3")) continue;
                assert.ok(describeObject(scene, frame, id, enemy).lines.includes("敌方工事"));
                occupied = true;
                continue;
            }
            const branch = scene.upgrade_names[s.upgrade[i] - 1];
            const radius = scene.rules.engineering.station_range + (branch === "radius" ? scene.rules.tactics.station_bonus : 0);
            const capacity = scene.rules.engineering.station_capacity + (branch === "storage" ? scene.rules.tactics.stock_bonus : 0);
            const stock = s.charge[i];
            if (!previous.has(id)) assert.equal(stock, 0);
            assert.equal(supplyRadius({scene, next: frame, perspective: team}, i), stock ? radius : 0);
            assert.equal(supplyRadius({scene, next: frame, perspective: enemy}, i), 0);
            if (stock > 0 && !unloaded) {
                assert.ok(seen.has("truck"));
                assert.ok(describeObject(scene, frame, id, team).lines.includes(`口粮 ${stock} / ${capacity}`));
                assert.ok(!describeObject(scene, frame, id, enemy).lines.some(line => line.startsWith("口粮")));
                unloaded = true;
            }
            if (stock < previous.get(id)) consumed = true;
            previous.set(id, stock);
        }
        if (frame.wrecks.rows) {
            assert.ok(frame.wrecks.energy[0] + frame.wrecks.rations[0] > 0);
            drops = true;
        }
        const objective = objectiveAt(scene, frame);
        if (objective) {
            assert.equal(objective.rate, scene.rules.strategy.vp_per_second * frame.objectives.reward_pct[0] / 100);
            assert.ok(scene.map.hubs.some(h => h.x === objective.at.x && h.y === objective.at.y));
            zone = true;
        }
        if (occupied && unloaded && consumed && tower && drops && upgrade && boostedHub && zone) break;
    }
    assert.ok(seen.has("sapper") && occupied && unloaded && consumed);
    assert.ok(boostedHub);
    assert.deepEqual({tower, drops, upgrade, zone}, {tower: true, drops: true, upgrade: true, zone: true});
});

test("按行车路线的位移插值轮位，转向和重新定位不引起跳动", async () => {
    const { engine, scene } = await open();
    assert.equal(scoutAll(engine), "done");
    let turns = 0;
    let straight = 0;
    let sample;
    const cell = scene.map.cell;
    for (const view of views(engine, scene, 1, scene.last_tick, 0.35)) {
        const units = view.next.units;
        const old = view.previous.units;
        const now = courseAt(view, view.tick);
        const before = courseAt(view, view.tick - 1);
        for (let i = 0; i < units.rows; ++i) {
            const radius = RADII[scene.unit_kinds[units.kind[i]]];
            if (!radius) continue;
            const j = findIndex(old.id, old.rows, units.id[i]);
            if (j < 0) continue;
            const turn = wrap(now.angle[i] - before.angle[j]);
            const facing = before.angle[j] + turn / 2;
            const distance = ((now.x[i] - before.x[j]) * Math.cos(facing) + (now.y[i] - before.y[j]) * Math.sin(facing)) / cell;
            if (Math.abs(distance) < 0.1) continue;
            const at = alpha => wheelRoll({ ...view, alpha }, i, radius);
            const start = at(0);
            const end = at(1);
            assert.ok(Math.abs(at(0.5) - (start + end) / 2) < 1e-9);
            assert.ok(Math.abs(end - start - distance) <= Math.PI * radius / 5 + 1e-9);
            if (Math.abs(turn) < 1e-4) {
                straight++;
            } else {
                turns++;
                sample ??= { tick: view.tick, i, radius, value: at(0.35) };
            }
        }
    }
    assert.ok(turns > 0 && straight > 0);
    const [again] = views(engine, scene, sample.tick, sample.tick, 0.35);
    assert.equal(wheelRoll(again, sample.i, sample.radius), sample.value);
});

function* views(engine, scene, first, last, alpha) {
    const start = Math.max(0, first - 161 - COURSE_TICKS);
    assert.ok(engine.seek(start, 0));
    const store = new FrameStore();
    const frame = tick => store.get(tick)?.frame;
    let units = emptyMotion();
    let tick = first;
    // Why: 和播放器一样等后面 COURSE_TICKS 份画面都备好才显示，车辆的行车路线才与实际播放一致。
    for (const { frame: later } of produceAll(engine, scene, last + COURSE_TICKS - start + 1)) {
        store.add([later], false);
        for (; tick <= last && store.has(Math.min(tick + COURSE_TICKS, scene.last_tick)); tick += 1) {
            const previous = frame(tick - 1);
            const next = frame(tick);
            units = interpolateUnits(previous, next, alpha, units);
            const view = { time: tick - 1 + alpha, tick, alpha, previous, next, frame, units, scene, perspective: 0 };
            follow(view);
            yield view;
            store.trim(tick - 160 - COURSE_TICKS);
        }
    }
}

function model(t, build) {
    const material = new MeshBasicMaterial();
    const actors = new Actors(new Object3D(), { body: material, team: material, light: material }, true);
    const pool = actors.pool("motion", build, 1);
    const tints = { body: [1, 1, 1], team: [1, 1, 1], light: [1, 1, 1], burn: 0 };
    t.after(() => { actors.dispose(); material.dispose(); });
    return where => {
        pool.begin();
        pool.add(where, tints);
        pool.commit();
        return pool.model.pieces.flatMap(({ motion, pivot }, i) => {
            const mesh = pool.meshes[i];
            if (!mesh.visible) return [];
            const matrix = mesh.instanceMatrix.array.slice(0, 16);
            assert.ok(matrix.every(Number.isFinite));
            return [{ motion, pivot, matrix }];
        });
    };
}

test("车辆起停和转弯带动车身，车轮保持接地，跳转后各部件变换一致", async t => {
    const { engine, scene } = await open();
    assert.equal(scoutAll(engine), "done");
    const heights = heightsOf(scene);
    const travel = new Travel();
    const render = model(t, () => closeModel("truck"));
    const readings = new Map();
    const sample = (view, i) => {
        const x = view.units.x[i] / scene.map.cell;
        const z = view.units.y[i] / scene.map.cell;
        travel.sample(view, i, scene.rules.units.truck.speed, true);
        const yaw = -travel.heading;
        const ground = groundAt(heights, x, z);
        travel.place(heights, "truck", x, ground, z, yaw);
        return render({ ...pose(), x, z, yaw, y: ground + travel.bounce, suspension: travel.bounce, drive: travel, travel: wheelRoll(view, i, RADII.truck) });
    };
    for (const view of views(engine, scene, 0, scene.last_tick, 0.35)) {
        const rows = view.next.units;
        for (let i = 0; i < rows.rows; ++i) {
            if (scene.unit_kinds[rows.kind[i]] !== "truck") continue;
            travel.sample(view, i, scene.rules.units.truck.speed, true);
            const event = Math.abs(travel.turnRate) > 0.42 ? "turn"
                : travel.acceleration > 0.2 ? "start" : travel.acceleration < -0.2 ? "stop" : "";
            if (!event || readings.has(event)) continue;
            const parts = sample(view, i);
            const wheels = parts.filter(part => part.motion === "roll");
            assert.ok(wheels.length >= 2);
            for (const { pivot: [x, y, z], matrix: m } of wheels) {
                const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
                const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
                const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
                assert.ok(Math.abs(wy - groundAt(heights, wx, wz) - y) < 0.015);
            }
            const expected = event === "turn" ? -Math.sin(travel.roll) : Math.sin(travel.pitch) * Math.cos(travel.roll);
            assert.ok(Math.abs(expected) > 0.005);
            const body = parts.find(p => p.motion === "fixed").matrix;
            assert.ok(Math.abs(body[event === "turn" ? 9 : 1] - expected) < 1e-5);
            readings.set(event, { tick: view.tick, id: rows.id[i], parts });
        }
        if (readings.size === 3) break;
    }
    assert.deepEqual([...readings.keys()].sort(), ["start", "stop", "turn"]);
    for (const { tick, id, parts } of [...readings.values()].reverse()) {
        const [view] = views(engine, scene, tick, tick, 0.35);
        const rows = view.next.units;
        assert.deepEqual(sample(view, findIndex(rows.id, rows.rows, id)), parts);
    }
});

test("生产进度驱动厂门开合和货盘进出，回退后重现厂房动作", async t => {
    const path = recordMatch(dir, { players: ["b0_balanced", "b5_raid"], seed: 2, maxMinutes: 20 });
    const engine = await Engine.load(wasm);
    const opened = engine.open(readFileSync(path));
    assert.ok(opened.ok);
    const scene = parseScene(opened.scene);
    assert.equal(scoutAll(engine), "done");
    const machine = new Machinery();
    const render = model(t, () => siteModel("factory"));
    const frames = new Map();
    let id;
    function sample(view) {
        const s = view.next.structures;
        id ??= s.id[s.kind.indexOf(scene.structure_kinds.indexOf("factory"))];
        const i = findIndex(s.id, s.rows, id);
        if (i < 0) return;
        machine.update(view, i, "factory", isLit(view, powerOf(view, scene), i));
        return render({ ...pose(), machine });
    }
    let last = 0;
    let openedAt;
    let stagger = 0;
    for (const view of views(engine, scene, 600, 2000, 0.5)) {
        const parts = sample(view);
        if (!parts) continue;
        const doors = parts.filter(p => p.motion === "door").map(p => p.matrix[12]);
        assert.equal(doors.length, 4);
        assert.equal(doors[0] + doors[1], 0);
        assert.equal(doors[2] + doors[3], 0);
        stagger = Math.max(stagger, Math.abs(doors[0] - doors[2]));
        assert.ok(Math.abs(machine.opening - last) < 0.21);
        last = machine.opening;
        const cargo = parts.filter(p => p.motion === "dock").map(p => p.matrix[14]);
        assert.equal(cargo.length, 2);
        for (let i = 0; i < cargo.length; ++i) {
            if (cargo[i] >= 0.54) assert.ok(2 * Math.abs(doors[2 * i]) > 0.79);
        }
        if (last === 0 || last === 1) {
            if (last === 1) openedAt ??= view.tick;
            assert.ok(cargo.every(offset => (offset > 0.7) === (last === 1)));
            frames.set(view.tick, parts);
        }
        if (openedAt && last === 0) break;
    }
    assert.ok(stagger > 0.09);
    assert.ok(openedAt && frames.keys().next().value < openedAt && last === 0);
    for (const tick of [openedAt, frames.keys().next().value, [...frames.keys()].at(-1)]) {
        const [view] = views(engine, scene, tick, tick, 0.5);
        assert.deepEqual(sample(view), frames.get(tick));
    }
});

function hash(...parts) {
    const digest = createHash("sha256");
    for (const part of parts) {
        digest.update(typeof part === "string" ? part : new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
    }
    return digest.digest("hex");
}

// Why: 跳转后的第一份画面总带着完整的探明格和 memo，比较时把这两段和帧头里的流编号、开始标记分开核对。
function fingerprint(frame, bytes, scene) {
    const parts = [String(frame.tick), String(frame.flags & CODES.flag.over)];
    for (const section of scene.layout.sections) {
        if (section.name === "explored" || section.name === "notes") {
            continue;
        }
        parts.push(section.name, String(frame[section.name].rows));
        for (const column of section.columns) {
            parts.push(frame[section.name][column.name]);
        }
    }
    const whole = bytes.slice();
    const header = new DataView(whole.buffer);
    header.setUint32(8, 0, true);
    header.setUint32(12, frame.flags & ~CODES.flag.start, true);
    return { core: hash(...parts), whole: hash(whole) };
}

function canonicalNotes(notes) {
    const memos = [...notes.memos].sort((a, b) => a[0] - b[0]);
    const marks = [...notes.marks].sort((a, b) => a[0] - b[0]);
    return JSON.stringify({ memos, marks });
}

function* produceAll(engine, scene, limit) {
    let produced = 0;
    while (produced < limit) {
        const asked = Math.min(BATCH, limit - produced);
        const { count, buffer } = engine.produce(asked);
        let start = 0;
        for (const frame of decode(buffer, scene.layout)) {
            const length = new DataView(buffer).getUint32(start, true);
            yield { frame, bytes: new Uint8Array(buffer, start, length) };
            start += length;
        }
        produced += count;
        if (count < asked) {
            return;
        }
    }
}

function playThrough(engine, scene, perspective) {
    assert.ok(engine.seek(0, perspective));
    const store = new FrameStore();
    const ticks = [];
    let explored = "";
    let notes = "";
    let previousNotes;
    for (const { frame, bytes } of produceAll(engine, scene, Infinity)) {
        assert.equal(frame.tick, ticks.length, "顺序播放的画面逐 tick 连续");
        assert.equal((frame.flags & CODES.flag.start) !== 0, frame.tick === 0, `只有第一份画面带开始标记，tick ${frame.tick}`);
        store.add([frame], false);
        const stored = store.get(frame.tick);
        if (frame.explored.rows > 0 || explored === "") {
            explored = hash(stored.explored);
        }
        if (stored.notes !== previousNotes) {
            previousNotes = stored.notes;
            notes = canonicalNotes(stored.notes);
        }
        ticks.push({ ...fingerprint(frame, bytes, scene), explored, notes, over: (frame.flags & CODES.flag.over) !== 0 });
        store.trim(frame.tick - 1);
    }
    return ticks;
}

test("固守对快攻的回放包含完工墙体，步兵与重甲按各自的冷却间隔开火", async t => {
    const { engine, scene } = await open();
    assert.equal(scoutAll(engine), "done");
    assert.ok(engine.seek(0, 0));
    const walls = new Set();
    const hitWalls = new Set();
    const last = new Map();
    const fastest = new Map();
    for (const { frame } of produceAll(engine, scene, Infinity)) {
        const { structures, shots } = frame;
        for (let i = 0; i < structures.rows; ++i) {
            if (scene.structure_kinds[structures.kind[i]] === "wall" && structures.state[i] & CODES.structure_state.built) {
                walls.add(structures.id[i]);
            }
        }
        for (let i = 0; i < shots.rows; ++i) {
            if (walls.has(shots.target[i])) hitWalls.add(shots.target[i]);
            if (shots.class[i] !== CODES.class.unit) continue;
            const kind = scene.unit_kinds[shots.kind[i]];
            const id = shots.shooter[i];
            if (last.has(id)) {
                const ms = (frame.tick - last.get(id)) * scene.tick_ms;
                fastest.set(kind, Math.min(fastest.get(kind) ?? Infinity, ms));
            }
            last.set(id, frame.tick);
        }
    }
    t.diagnostic(`完工墙体 ${walls.size} 段，受到攻击 ${hitWalls.size} 段，最短开火间隔（毫秒）${JSON.stringify(Object.fromEntries(fastest))}`);
    assert.ok(walls.size > 0 && hitWalls.size > 0);
    for (const kind of ["infantry", "heavy"]) {
        assert.equal(fastest.get(kind), scene.rules.units[kind].cooldown_ms);
    }
});

test("wasm 重算的局面校验值、时间线和结果与原生引擎的记录一致", async (t) => {
    const { engine, scene } = await open();
    const started = performance.now();
    assert.equal(scoutAll(engine), "done", JSON.parse(engine.timeline(0, 0, 0)).error ?? "");
    const timeline = JSON.parse(engine.timeline(0, 0, 0));
    t.diagnostic(`预读 ${scene.last_tick} tick 用时 ${(performance.now() - started).toFixed(0)} ms，关键帧 ${timeline.keyframes} 个共 ${(timeline.keyframe_bytes / 1048576).toFixed(1)} MB`);
    assert.equal(timeline.verified, facts.checksums);
    assert.equal(timeline.verified, Math.ceil(scene.last_tick / (scene.decision_ticks * 10)));
    assert.equal(timeline.scouted, scene.last_tick);
    assert.equal(scene.last_tick, facts.result.tick);
    assert.equal(scene.result.winner_team, facts.result.winner_team);
    assert.equal(scene.result.reason, facts.result.reason);
    assert.ok(timeline.markers.some((marker) => marker.kind === "core"), "核心被毁记入时间线");
    assert.equal(timeline.samples.at(-1).teams.length, scene.teams.length);
    assert.ok(timeline.keyframes >= Math.floor(scene.last_tick / scene.keyframe_ticks), "每 10 秒一个关键帧");
});

test("解说数据：曲线带收入和兵力，事件流记下核心被毁，镜头热点都归入看点，分批取回与一次取回一致", async () => {
    const { engine, scene } = await open();
    assert.equal(scoutAll(engine), "done");
    const whole = JSON.parse(engine.timeline(0, 0, 0));
    const last = whole.samples.at(-1).teams;
    assert.ok(last.every((team) => Number.isInteger(team.income) && Number.isInteger(team.army)), "每队的采样有收入和兵力");
    assert.ok(whole.samples.some((sample) => sample.teams.some((team) => team.income > 0)), "收入曲线不全是 0");
    assert.ok(whole.samples.some((sample) => sample.teams.some((team) => team.army > 0)), "兵力曲线不全是 0");
    const core = whole.markers.find((marker) => marker.kind === "core");
    const coreKind = scene.structure_kinds.indexOf("core");
    const lost = whole.feed.find((item) => item.kind === "destroyed" && item.subject === coreKind);
    assert.ok(lost !== undefined, "事件流里有核心被毁");
    assert.equal(lost.tick, core.tick);
    assert.deepEqual(lost.at, [core.x, core.y]);
    assert.ok(whole.feed.some((item) => item.kind === "built"), "事件流里有建成");
    assert.ok(whole.feed.some((item) => item.kind === "first_unit"), "事件流里有首次出兵");
    assert.ok(whole.hotspots.length > 0, "有镜头热点");
    whole.hotspots.forEach((hotspot, index) => {
        assert.equal(hotspot.tick % 20, 0, `热点 ${index} 的时刻是窗口的开头`);
        assert.ok(index === 0 || hotspot.tick >= whole.hotspots[index - 1].tick, `热点 ${index} 按窗口先后排列`);
        const highlight = whole.highlights[hotspot.highlight];
        assert.ok(highlight !== undefined && hotspot.tick >= highlight.from && hotspot.tick <= highlight.to, `热点 ${index} 落在它所属看点的时段里`);
        assert.ok(hotspot.x >= 0 && hotspot.y >= 0 && hotspot.x < scene.map.side * scene.map.cell && hotspot.y < scene.map.side * scene.map.cell, `热点 ${index} 在地图内`);
        assert.ok(hotspot.score > 0 || highlight.kind === "zone", `热点 ${index} 有分数`);
    });
    for (const [index, highlight] of whole.highlights.entries()) {
        assert.ok(highlight.from <= highlight.peak && highlight.peak <= highlight.to, `看点 ${index} 的最高潮在时段内`);
        // 没有部队过去的据点只有看点，没有热点。
        assert.ok(highlight.kind === "zone" || whole.hotspots.some((hotspot) => hotspot.highlight === index), `看点 ${index} 有热点`);
    }
    const rule = scene.rules.strategy;
    const zones = whole.highlights.filter((highlight) => highlight.kind === "zone" && highlight.to <= scene.last_tick - 20);
    assert.ok(zones.length > 0, "有据点看点");
    for (const zone of zones) {
        assert.equal((zone.peak - zone.from) * scene.tick_ms, rule.notice_ms, "据点从预告时开始");
        assert.equal((zone.to - zone.peak) * scene.tick_ms, rule.window_ms, "最高潮是开放的时刻，到关闭为止");
    }
    const finale = whole.highlights.find((highlight) => highlight.kind === "fight" && highlight.from <= core.tick && core.tick <= highlight.to && highlight.place === "core");
    assert.ok(finale !== undefined, "核心被毁落在一场主基地交战里");
    assert.equal(finale.subject, coreKind);
    const from = { samples: 7, feed: Math.floor(whole.feed.length / 2), hotspots: Math.floor(whole.hotspots.length / 3) };
    const part = JSON.parse(engine.timeline(from.samples, from.feed, from.hotspots));
    assert.equal(part.samples_from, from.samples);
    assert.equal(part.feed_from, from.feed);
    assert.equal(part.hotspots_from, from.hotspots);
    assert.deepEqual(part.samples, whole.samples.slice(from.samples));
    assert.deepEqual(part.feed, whole.feed.slice(from.feed));
    assert.deepEqual(part.hotspots, whole.hotspots.slice(from.hotspots));
    assert.deepEqual(part.highlights, whole.highlights, "看点会随后面的热点改写，每次都整份取回");
});

test("跳转后的画面与顺序播放逐字节一致，探明格和 memo 与顺序累积的结果一致", async (t) => {
    const { engine, scene } = await open();
    assert.equal(scoutAll(engine), "done");
    for (const perspective of [0, 1]) {
        const started = performance.now();
        const ticks = playThrough(engine, scene, perspective);
        const elapsed = performance.now() - started;
        t.diagnostic(`视角 ${perspective}：顺序产出 ${ticks.length} 份画面，${((ticks.length / elapsed) * 1000).toFixed(0)} 份/秒`);
        assert.equal(ticks.length, scene.last_tick + 1);
        assert.ok(ticks.at(-1).over, "最后一份画面带结束标记");
        assert.ok(ticks.slice(0, -1).every((tick) => !tick.over));
        const last = scene.last_tick;
        for (const target of [0, 1, 3, 4, 5, 199, 200, 201, 1999, 4321, Math.floor(last * 0.85), last - 1, last]) {
            assert.ok(engine.seek(target, perspective), `跳到 ${target}`);
            const store = new FrameStore();
            let index = 0;
            for (const { frame, bytes } of produceAll(engine, scene, 24)) {
                const tick = target + index;
                const expected = ticks[tick];
                const actual = fingerprint(frame, bytes, scene);
                assert.equal(frame.tick, tick);
                assert.equal(actual.core, expected.core, `视角 ${perspective} 跳到 ${target} 后的 tick ${tick}`);
                store.add([frame], false);
                const stored = store.get(tick);
                assert.equal(canonicalNotes(stored.notes), expected.notes, `tick ${tick} 的 memo 和标记`);
                if (index === 0) {
                    assert.ok((frame.flags & CODES.flag.start) !== 0);
                    if (perspective !== 0) {
                        assert.ok(frame.explored.rows > 0, "跳转后第一份画面带完整的探明格");
                    }
                } else {
                    assert.equal(actual.whole, expected.whole, `视角 ${perspective} 跳到 ${target} 后的 tick ${tick} 逐字节相同`);
                }
                if (perspective !== 0) {
                    assert.equal(hash(stored.explored), expected.explored, `tick ${tick} 的探明格`);
                }
                index += 1;
            }
            assert.equal(index, Math.min(24, last - target + 1));
        }
    }
});

test("回放有缺陷时报出出错的 tick", async () => {
    const text = new TextDecoder().decode(replay);
    const lines = text.trim().split("\n");
    const index = lines.findIndex((line, at) => at > 300 && line.includes('"checksum"'));
    const line = JSON.parse(lines[index]);
    line.checksum = line.checksum.replace(/^./, (digit) => (digit === "0" ? "1" : "0"));
    lines[index] = JSON.stringify(line);
    const engine = await Engine.load(wasm);
    const opened = engine.open(new TextEncoder().encode(lines.join("\n") + "\n"));
    assert.ok(opened.ok);
    assert.equal(scoutAll(engine), "failed");
    const timeline = JSON.parse(engine.timeline(0, 0, 0));
    assert.match(timeline.error, new RegExp(`tick ${line.tick}\\b`));
    const broken = await Engine.load(wasm);
    const refused = broken.open(new TextEncoder().encode('{"type":"tick","tick":1}\n'));
    assert.equal(refused.ok, false);
});
