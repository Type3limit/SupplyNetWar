import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { Matrix4, MeshBasicMaterial, Object3D, Vector3 } from "three";
import { distDir, recordMatch, removeDir, requireDist, tempDir } from "./support.mjs";

requireDist();
const { Engine } = await import("../dist/wasm.js");
const { parseScene } = await import("../dist/scene.js");
const { decode, findIndex } = await import("../dist/frame.js");
const { CODES } = await import("../dist/schema.js");
const { emptyMotion, interpolateUnits } = await import("../dist/interpolate.js");
const { eachRecent, visibleTo, visibleUnit, pointVisible } = await import("../dist/renderer.js");
const { FrameStore } = await import("../dist/store.js");
const { Surface } = await import("../dist/scene3d/surface.js");
const { onDeck } = await import("../dist/scene3d/deck.js");
const { groundProps } = await import("../dist/scene3d/terrain.js");
const { Trampling } = await import("../dist/scene3d/trample.js");
const { COURSE_TICKS, courseAt, drives, follow, wrap } = await import("../dist/course.js");
const { heightsOf, groundAt, grassHeight, submerged, LEVEL, SAMPLES_PER_CELL } = await import("../dist/scene3d/heights.js");
const { Actors, pose } = await import("../dist/scene3d/actors.js");
const { Impulses, InfantryMotion } = await import("../dist/scene3d/behavior.js");
const { crystalField, updateCrystals } = await import("../dist/scene3d/minerals.js");
const { Foundations } = await import("../dist/scene3d/foundations.js");
const { groundUniforms } = await import("../dist/scene3d/ground.js");
const { Decals } = await import("../dist/scene3d/decals.js");
const { dragMarks, wheelMarks } = await import("../dist/scene3d/trails.js");
const { Downed } = await import("../dist/scene3d/downed.js");
const { Debris } = await import("../dist/scene3d/debris.js");
const { Crash } = await import("../dist/scene3d/crash.js");
const { collectReactions, killFlight, REST_TICKS } = await import("../dist/scene3d/impacts.js");
const { Travel } = await import("../dist/scene3d/motion.js");
const { Gunnery, swivels } = await import("../dist/scene3d/gunnery.js");
const { powerOf } = await import("../dist/power.js");
const { wheelRoll, RADII, TIRE, chassisScale } = await import("../dist/scene3d/vehicles.js");
const { fractured, Collapse } = await import("../dist/scene3d/ruins.js");
const { closeModel, unitModel, structureModel } = await import("../dist/scene3d/models.js");
const { fieldKit } = await import("../dist/scene3d/infantry.js");
const { Footprints } = await import("../dist/scene3d/footwork.js");
const { cadence, PALM, phaseAt, shoulderWidth, stepRate, stepTime, swayOf } = await import("../dist/scene3d/stride.js");
const { Ripples, Wakes } = await import("../dist/scene3d/ripples.js");
const { Ribbons } = await import("../dist/scene3d/ribbons.js");

const dir = tempDir("motion");
const material = new MeshBasicMaterial();
const actors = new Actors(new Object3D(), { body: material, team: material, light: material }, true);
const tints = { body: [1, 1, 1], team: [1, 1, 1], light: [1, 1, 1], burn: 0 };
after(() => {
    actors.dispose();
    material.dispose();
    removeDir(dir);
});

// Why: 涉水、雪地、夹道互射都要凑在一局里，旧地图的这一局样样齐全。
const file = recordMatch(dir, { players: ["b0_balanced:silo_s=656", "b5_raid"], seed: 15, maxMinutes: 20, formerMap: true });
const engine = await Engine.load(readFileSync(join(distDir, "snw_viewer.wasm")));
const game = engine.open(new Uint8Array(readFileSync(file)));
assert.ok(game.ok, game.error);
const scene = parseScene(game.scene);
const surface = new Surface(scene, heightsOf(scene));
after(() => surface.dispose());
const { heights } = surface;
const cell = scene.map.cell;
let status = "running";
while (status === "running") status = engine.scout(1500);
assert.equal(status, "done");

function* views(first, last, perspective) {
    const start = Math.max(0, first - 161 - COURSE_TICKS);
    assert.ok(engine.seek(start, perspective));
    const store = new FrameStore();
    const frame = tick => store.get(tick)?.frame;
    let units = emptyMotion();
    const alpha = 0.5;
    let tick = first;
    for (;;) {
        const batch = engine.produce(96);
        for (const next of decode(batch.buffer, scene.layout)) store.add([next], false);
        // Why: 和播放器一样等后面 COURSE_TICKS 份画面都备好才显示，车辆的行车路线才与实际播放一致。
        for (; tick <= last && store.has(Math.min(tick + COURSE_TICKS, scene.last_tick)); tick += 1) {
            const previous = frame(tick - 1);
            const next = frame(tick);
            units = interpolateUnits(previous, next, alpha, units);
            const view = { scene, frame, next, previous, units, tick, alpha, perspective, time: tick - 1 + alpha };
            follow(view);
            yield view;
            store.trim(tick - 160 - COURSE_TICKS);
        }
        if (tick > last || batch.count < 96) return;
    }
}

function pool(kind) {
    return actors.pool(kind, () => closeModel(kind, scene), 2);
}

function matrices(model, where) {
    model.begin();
    model.add(where, tints);
    return model.meshes.map(mesh => {
        const matrix = mesh.instanceMatrix.array.slice(0, 16);
        assert.ok(matrix.every(Number.isFinite));
        return matrix;
    });
}

function point(a, p) {
    return new Vector3(...p).applyMatrix4(new Matrix4().fromArray(a));
}

const events = new Map();
const samples = new Map();
const mover = new InfantryMotion();
const impulses = new Impulses();
const drive = new Travel();

function observe(view) {
    const shots = new Map();
    impulses.reset();
    eachRecent(view, 38, (frame, age) => {
        collectReactions(impulses, frame, view, age);
        for (const id of frame.shots.shooter) shots.set(id, age / scene.ticksPerSecond);
    });
    return shots;
}

function position(view, i) {
    const where = pose();
    where.x = view.units.x[i] / cell;
    where.z = view.units.y[i] / cell;
    where.y = groundAt(heights, where.x, where.z);
    return where;
}

function walk(view, i, shots) {
    const id = view.next.units.id[i];
    const pace = scene.rules.units.infantry.speed;
    const where = position(view, i);
    where.width = 0.921 + id % 7 * 0.008;
    where.rise = 0.998 + id % 13 * 0.006;
    mover.update(view, i, heights, impulses, shots.get(id) ?? Infinity, pace, cadence(pace / cell, where.width));
    where.gait = mover.gait;
    where.yaw = -mover.heading;
    where.sway = swayOf(id, view.time / scene.ticksPerSecond);
    where.stride = mover.stride;
    where.gesture = mover.gesture;
    return where;
}

for (const view of views(0, scene.last_tick, 0)) {
    const { units, events: e } = view.next;
    for (let i = 0; i < e.rows; ++i) {
        if (e.what[i] !== CODES.what.vanished || e.class[i] !== CODES.class.unit) continue;
        const kind = scene.unit_kinds[e.kind[i]];
        if (kind !== "infantry" && !RADII[kind]) continue;
        const id = e.id[i];
        const before = view.previous.units;
        const j = findIndex(before.id, before.rows, id);
        if (j < 0) continue;
        const old = view.frame(view.tick - 2)?.units;
        const k = old ? findIndex(old.id, old.rows, id) : -1;
        const travel = k < 0 ? 0 : Math.hypot(before.x[j] - old.x[k], before.y[j] - old.y[k]);
        if (travel > 25 && !events.has(kind)) events.set(kind, { tick: view.tick, id, kind });
    }
    if (samples.size < 3) {
        for (let i = 0; i < units.rows; ++i) {
            const kind = scene.unit_kinds[units.kind[i]];
            if (!RADII[kind]) continue;
            drive.sample(view, i, scene.rules.units[kind].speed, true);
            const key = Math.abs(drive.steering) > 0.2 ? "bend" : drive.acceleration < -0.25 ? "brake" : drive.acceleration > 0.25 ? "drive" : "";
            if (key && !samples.has(key)) samples.set(key, { tick: view.tick, id: units.id[i], kind });
        }
    }
    if (events.has("infantry") && [...events.keys()].some(kind => RADII[kind]) && samples.size === 3) break;
}

test("步兵在同一回放里采用不同姿势，地面约束生效，跳转可重现关节变换", () => {
    const event = events.get("infantry");
    assert.ok(event);
    const model = pool("infantry");
    const captured = new Map();
    const boots = model.model.pieces.flatMap((p, i) => p.motion === "foot" ? [[i, p.pivot[2]]] : []);
    assert.equal(boots.length, 2);
    for (const view of views(Math.max(0, event.tick - 380), event.tick + 490, 0)) {
        const shots = observe(view);
        const u = view.next.units;
        for (let i = 0; i < u.rows; i++) {
            if (scene.unit_kinds[u.kind[i]] !== "infantry") continue;
            const at = walk(view, i, shots);
            const g = at.gesture;
            for (const value of [g.wave, g.listen, g.crouch, g.prone, g.check, g.sprint, g.guard, g.wade, g.winded, at.gait]) assert.ok(value >= 0 && value <= 1);
            if (g.listen > 0) assert.ok(u.id[i] % 6 < 2);
            if (g.wave > 0) assert.ok(mover.contacts.company > 0);
            const action = at.gait > 0.97 ? "run" : g.crouch > 0.8 ? "kneel" : g.wave > 0.65 ? "signal" : g.listen > 0.65 ? "listen" : "";
            if (action && !captured.has(action)) {
                const transforms = matrices(model, at);
                captured.set(action, { transforms, tick: view.tick, id: u.id[i] });
                for (const [j, side] of boots) {
                    for (const x of [-0.046, 0.11]) {
                        const q = point(transforms[j], [x, 0, side]);
                        assert.ok(q.y >= groundAt(heights, q.x, q.z) - 0.018);
                    }
                }
            }
        }
        if (captured.size === 4) break;
    }
    assert.deepEqual([...captured.keys()].sort(), ["kneel", "listen", "run", "signal"]);
    for (const { transforms, tick, id } of [...captured.values()].reverse()) {
        const [v] = views(tick, tick, 0);
        const u = v.next.units;
        assert.deepEqual(matrices(model, walk(v, findIndex(u.id, u.rows, id), observe(v))), transforms);
    }
});

test("稳定奔跑的支撑脚保持地面落点，侧步时大腿、膝盖和踝关节连续连接", () => {
    const model = pool("infantry");
    const legs = [-1, 1].map(side => {
        const index = key => model.model.pieces.findIndex(p => p.motion === key && Math.sign(p.pivot[2]) === side);
        return { side, thigh: index("thigh"), shin: index("shin"), foot: index("foot") };
    });
    const tick = events.get("infantry").tick;
    const slip = [];
    let lateral = 0;
    for (const view of views(Math.max(1, tick - 420), tick + 420, 0)) {
        const u = view.next.units;
        const steps = new Map();
        for (const alpha of [1 / 3, 2 / 3, 1]) {
            const units = interpolateUnits(view.previous, view.next, alpha, emptyMotion());
            const v = { ...view, units, alpha, time: view.tick - 1 + alpha };
            const shots = observe(v);
            for (let i = 0; i < u.rows; i++) {
                if (scene.unit_kinds[u.kind[i]] !== "infantry") continue;
                const at = walk(v, i, shots);
                if (at.gait < 0.96) continue;
                const g = at.gesture;
                const lateralStep = Math.abs(g.lateral) > 0.42;
                if (!lateralStep && Math.abs(g.stance) < 0.999) continue;
                const matricesAt = matrices(model, at);
                if (lateralStep) lateral++;
                for (const { side, thigh, shin, foot } of legs) {
                    const knee = model.model.pieces[shin].pivot;
                    const ankle = model.model.pieces[foot].pivot;
                    assert.ok(point(matricesAt[thigh], knee).distanceTo(point(matricesAt[shin], knee)) < 0.0001);
                    assert.ok(point(matricesAt[shin], ankle).distanceTo(point(matricesAt[foot], ankle)) < 0.0001);
                    if (g.forward < 0.99 || g.stance * side < 0.999) continue;
                    const sole = point(matricesAt[foot], [0.036, 0, ankle[2]]);
                    if (Math.abs(sole.y - groundAt(heights, sole.x, sole.z)) > 0.006) continue;
                    const prior = steps.get(i);
                    if (prior?.side === side && alpha - prior.alpha < 0.34) slip.push(Math.hypot(sole.x - prior.x, sole.z - prior.z));
                    steps.set(i, { x: sole.x, z: sole.z, alpha, side });
                }
            }
        }
        if (slip.length >= 250 && lateral > 0) break;
    }
    assert.ok(slip.length >= 100 && lateral > 0);
    slip.sort((a, b) => a - b);
    assert.ok(slip[Math.floor(slip.length * 0.95)] < 0.015);
});

test("急停折返先屈膝再伸臂找平衡，回退后重现同一组关节变换", () => {
    const model = pool("infantry");
    const speed = scene.rules.units.infantry.speed / scene.ticksPerSecond;
    const pending = new Map();
    const observed = new Map();
    for (const v of views(2, scene.last_tick, 0)) {
        const u = v.next.units;
        const a = v.previous.units;
        const b = v.frame(v.tick - 2).units;
        let shots;
        for (let i = 0; i < u.rows; i++) {
            if (scene.unit_kinds[u.kind[i]] !== "infantry" || !visibleUnit(u, i, scene, 0)) continue;
            const id = u.id[i];
            const j = findIndex(a.id, a.rows, id);
            const k = findIndex(b.id, b.rows, id);
            if (j < 0 || k < 0) continue;
            const dot = (u.x[i] - a.x[j]) * (a.x[j] - b.x[k]) + (u.y[i] - a.y[j]) * (a.y[j] - b.y[k]);
            if (dot >= -0.84 * speed * speed && !pending.has(id)) continue;
            const where = walk(v, i, shots ??= observe(v));
            if (!pending.has(id)) {
                if (mover.counterbalance === 0 && mover.braking > 0.11 && where.gait > 0.9) {
                    pending.set(id, { tick: v.tick, brace: where.gesture.brace });
                }
                continue;
            }
            const start = pending.get(id);
            if (v.tick - start.tick < 3) continue;
            pending.delete(id);
            if (where.gesture.counter < 0.25 || where.gesture.brace < start.brace + 0.026) continue;
            assert.ok(mover.counterbalance > 0 && mover.counterbalance <= 1);
            assert.ok(where.gesture.step < 0.91);
            observed.set(id, { tick: v.tick, transforms: matrices(model, where) });
        }
        if (observed.size >= 2) break;
    }
    assert.ok(observed.size >= 2);
    for (const [id, sample] of [...observed].reverse()) {
        const [v] = views(sample.tick, sample.tick, 0);
        const where = walk(v, v.next.units.id.indexOf(id), observe(v));
        assert.deepEqual(matrices(model, where), sample.transforms);
    }
});

test("转向的落脚时间、靴底朝向和印迹与同一次承重的骨骼位置一致", () => {
    const model = pool("infantry");
    const marks = new Footprints();
    const first = events.get("infantry").tick;
    const hz = scene.ticksPerSecond;
    const pace = scene.rules.units.infantry.speed;
    const planted = [];
    let turns = 0;
    let repeated;
    for (const view of views(Math.max(1, first - 310), scene.last_tick, 0)) {
        const u = view.next.units;
        for (let i = 0; i < u.rows; i++) {
            if (scene.unit_kinds[u.kind[i]] !== "infantry") continue;
            const id = u.id[i];
            const rate = stepRate(id, cadence(pace / cell, shoulderWidth(id)));
            const step = Math.floor(phaseAt(id, view.tick / hz, rate) / Math.PI);
            const time = stepTime(id, step, rate) * hz;
            const alpha = time - view.tick + 1;
            if (alpha <= 0) continue;
            assert.ok(alpha <= 1.000001);
            assert.ok(Math.abs(phaseAt(id, time / hz, rate) - step * Math.PI) < 1e-7);
            const units = interpolateUnits(view.previous, view.next, alpha, emptyMotion());
            const v = { ...view, alpha, time, units };
            const at = walk(v, i, observe(v));
            const g = at.gesture;
            if (at.gait < 0.96 || Math.abs(g.stance) < 0.999 || Math.abs(g.slope) > 0.04) continue;
            const mark = marks.at(v, heights, v.next, i, step, rate, alpha);
            // 身子已经走远、脚跟抬起来的那一步不留印。
            if (g.release * Math.abs(g.stance) > 0.32) {
                assert.equal(mark, null);
                continue;
            }
            assert.ok(mark && mark.pressure > 0.99);
            const index = model.model.pieces.findIndex(p => p.motion === "foot" && p.pivot[2] * g.stance > 0);
            const m = matrices(model, at)[index];
            const sole = point(m, [0.035, 0, model.model.pieces[index].pivot[2]]);
            const delta = Math.hypot(mark.x - sole.x, mark.z - sole.z);
            planted.push(delta);
            const cosine = (mark.forwardX * m[0] + mark.forwardZ * m[2]) / Math.hypot(m[0], m[2]);
            assert.ok(cosine > 0.999);
            if (Math.abs(g.plantTurn) > 0.03) {
                turns++;
                repeated = { tick: view.tick, id, step, rate, alpha, mark };
            }
        }
        if (turns >= 12 && planted.length >= 256) break;
    }
    assert.ok(planted.length >= 256 && turns >= 12, JSON.stringify({ samples: planted.length, turns }));
    planted.sort((a, b) => a - b);
    const p95 = planted[Math.floor(planted.length * 0.95)];
    assert.ok(p95 < 0.003, String(p95));
    const { tick, id, step, rate, alpha, mark } = repeated;
    const [view] = views(tick, tick, 0);
    const i = view.next.units.id.indexOf(id);
    assert.deepEqual(marks.at(view, heights, view.next, i, step, rate, alpha), mark);
});

test("附近的冲击引发不同的躲避动作，背负物保持在肩部，重播时姿势一致", () => {
    const model = pool("infantry");
    const radio = actors.pool("radio", () => fieldKit(true), 1);
    const chest = model.model.pieces.findIndex(p => p.motion === "torso");
    const first = events.get("infantry").tick;
    const seen = new Map();
    const sample = at => {
        const body = matrices(model, at);
        radio.begin();
        radio.carry(model, mover.loadPose(true), tints);
        const gear = radio.meshes[0].instanceMatrix.array.slice(0, 16);
        const anchor = [-0.12, 0.79, 0];
        assert.ok(point(gear, anchor).distanceTo(point(body[chest], anchor)) < 0.033);
        assert.notDeepEqual(gear, body[chest]);
        return [gear, ...body];
    };
    for (const v of views(Math.max(1, first - 50), scene.last_tick, 0)) {
        const u = v.next.units;
        const shots = observe(v);
        for (let i = 0; i < u.rows; i++) {
            if (scene.unit_kinds[u.kind[i]] !== "infantry") continue;
            const at = walk(v, i, shots);
            const g = at.gesture;
            for (const weight of [g.guard, g.counter, g.catchStep, g.catchLift, g.urge, g.sweep]) {
                assert.ok(weight >= 0 && weight <= 1.000001);
            }
            const action = g.urge > 0.4 ? "urge" : g.counter > 0.5 ? "balance" : g.catchStep > 0.11 ? "step" : g.guard > 0.6 ? "shield" : "";
            if (!action || seen.has(action)) continue;
            if (action === "urge") assert.ok(mover.contacts.company > 0 && impulses.signals.call > 0);
            seen.set(action, { tick: v.tick, id: u.id[i], pose: sample(at) });
        }
        if (seen.size >= 4) break;
    }
    assert.deepEqual([...seen.keys()].sort(), ["balance", "shield", "step", "urge"]);
    for (const { tick, id, pose } of [...seen.values()].reverse()) {
        const [v] = views(tick, tick, 0);
        assert.deepEqual(sample(walk(v, v.next.units.id.indexOf(id), observe(v))), pose);
    }
});

test("倒地擦痕在接地后出现，回退及重新计算后只保留当时的痕迹", () => {
    const { tick, id } = events.get("infantry");
    const [view] = views(tick, tick, 0);
    const row = view.next.events.id.indexOf(id);
    const create = () => new Downed().at(view, view.next, row, heights, pool("infantry").model);
    const decals = new Decals(1024);
    const marks = (body, seconds) => {
        body.sample(seconds, 0);
        const { x, z } = body.center;
        decals.begin(x - 6, z - 6, x + 6, z + 6);
        dragMarks(body, decals, surface.season === "winter", 1);
        const { count, arrays } = decals.fills;
        for (let i = 0; i < count; i++) {
            assert.ok(body.scuffs[i].time <= seconds);
            assert.ok(!submerged(heights, arrays.spot[4 * i], arrays.spot[4 * i + 1]));
            assert.ok(!submerged(heights, arrays.shape[4 * i + 2], arrays.shape[4 * i + 3]));
        }
        return Array.from(arrays.spot.slice(0, count * 4));
    };
    try {
        const body = create();
        const final = marks(body, 2.2);
        assert.ok(final.length > 0);
        assert.deepEqual(marks(body, 0), []);
        const t = body.scuffs[0].time;
        assert.deepEqual(marks(body, t - 0.001), []);
        assert.deepEqual(marks(body, t), marks(create(), t));
        assert.deepEqual(marks(body, 2.2), final);
    } finally {
        decals.dispose();
    }
});

test("原地换步有支点，俯身撑地时手掌触地，停步后动作由行进经历决定", () => {
    const model = pool("infantry");
    const pieces = model.model.pieces;
    const fore = pieces.findIndex(p => p.motion === "elbow" && p.pivot[2] < 0);
    const feet = pieces.flatMap((p, i) => p.motion === "foot" ? [[i, p.pivot[2]]] : []);
    const seen = new Map();
    const last = new Map();
    const record = (name, view, id, transforms) => {
        if (!seen.has(name)) seen.set(name, { tick: view.tick, id, transforms });
    };
    let supported = 0;
    let planted = 0;
    const supporting = new Map();
    const first = events.get("infantry").tick;
    for (const view of views(Math.max(40, first - 1300), scene.last_tick, 0)) {
        const u = view.next.units;
        const shots = observe(view);
        for (let i = 0; i < u.rows; i++) {
            if (scene.unit_kinds[u.kind[i]] !== "infantry") continue;
            const id = u.id[i];
            const at = walk(view, i, shots);
            const g = at.gesture;
            for (const value of [g.palmDown, g.leftLift, g.rightLift, g.recover, g.adjust]) assert.ok(value >= 0 && value <= 1);
            assert.equal(Math.min(g.leftLift, g.rightLift), 0);
            if (g.recover > 0.9 && !seen.has("rest")) {
                const past = view.frame(view.tick - 23).units;
                const j = past.id.indexOf(id);
                assert.ok(j >= 0 && at.gait < 0.33 && g.guard < 0.1 && !g.touch);
                assert.ok(Math.hypot(at.x - past.x[j] / cell, at.z - past.y[j] / cell) > 1);
                record("rest", view, id, matrices(model, at));
            }
            if (g.adjust > 0.82 && !seen.has("strap")) record("strap", view, id, matrices(model, at));
            if (g.palmDown > 0.98 && !g.obstacles.length) {
                const transforms = matrices(model, at);
                const q = point(transforms[fore], PALM);
                const height = q.y - groundAt(heights, q.x, q.z);
                assert.ok(height >= 0.024 && height < 0.09, String(height));
                assert.ok(q.distanceTo(g.target) < 0.058);
                if (!supporting.has(id)) supporting.set(id, { tick: view.tick, id, transforms });
                supported++;
            }
            // 首个撑地的单位可能阵亡，用同一名步兵的完整撑地、起身过程验证回放。
            if (g.palmDown === 0 && supporting.has(id) && !seen.has("hand")) seen.set("hand", supporting.get(id));
            if (at.gait || g.prone || Math.max(g.leftLift, g.rightLift) < 0.09 || g.obstacles.length) continue;
            const transforms = matrices(model, at);
            const contact = feet.flatMap(([index, side]) => [-0.054, 0.123].map(x => point(transforms[index], [x, 0, side])));
            const clearance = contact.map(q => q.y - groundAt(heights, q.x, q.z));
            assert.ok(Math.min(...clearance) < 0.015 && Math.min(...clearance) > -0.015);
            const previous = last.get(id);
            if (previous?.tick === view.tick - 1 && Math.hypot(previous.x - at.x, previous.z - at.z) < 0.001) {
                if (contact.some((q, j) => Math.abs(clearance[j]) < 0.006 && q.distanceTo(previous.contact[j]) < 0.005)) planted++;
            }
            last.set(id, { tick: view.tick, x: at.x, z: at.z, contact });
            record("pivot", view, id, transforms);
        }
        if (seen.size === 4 && supported >= 4 && planted >= 3) break;
    }
    assert.deepEqual([...seen.keys()].sort(), ["hand", "pivot", "rest", "strap"]);
    assert.ok(supported >= 4 && planted >= 3 && seen.has("hand"));
    for (const { tick, id, transforms } of [...seen.values()].reverse()) {
        const [v] = views(tick, tick, 0);
        const i = v.next.units.id.indexOf(id);
        assert.deepEqual(matrices(model, walk(v, i, observe(v))), transforms);
    }
});

test("草叶仅在步兵手掌接触草梢后弯折，重新定位到同一时刻时形变一致", () => {
    const foundations = new Foundations(heights.side);
    const uniforms = groundUniforms(heights.side, surface, foundations.map);
    const { stones } = JSON.parse(readFileSync(join(distDir, "models/rocks.json"), "utf8"));
    const props = groundProps(scene, heights, uniforms, material, surface, stones);
    const pressure = new Trampling();
    const hand = new Vector3();
    const model = pool("infantry");
    const { data } = pressure.map.image;
    const reach = where => {
        model.begin();
        model.add(where, tints);
        model.palm(hand);
        pressure.begin(heights, where.x, where.z, 6, true);
        pressure.brush(heights, hand, -where.yaw, where.gesture.brush);
        pressure.commit();
        return groundAt(heights, hand.x, hand.z) + grassHeight(heights, hand.x, hand.z) - hand.y;
    };
    try {
        for (const mesh of [props.tufts, props.herbs, props.crops, props.reeds]) {
            const root = mesh.geometry.getAttribute("stemRoot");
            assert.equal(root.count, mesh.geometry.getAttribute("position").count);
            assert.ok(root.array.every(Number.isFinite));
        }
        let contact;
        let above = false;
        let stationary = false;
        for (const v of views(1, scene.last_tick, 0)) {
            const u = v.next.units;
            let shots;
            for (let i = 0; i < u.rows; ++i) {
                if (scene.unit_kinds[u.kind[i]] !== "infantry" || !visibleUnit(u, i, scene, 0)) continue;
                if (grassHeight(heights, v.units.x[i] / cell, v.units.y[i] / cell) < 0.05) continue;
                const where = walk(v, i, shots ??= observe(v));
                const weight = where.gesture.brush;
                if (!where.gait) {
                    assert.equal(weight, 0);
                    stationary = true;
                }
                if (weight <= 0.1) continue;
                const depth = reach(where);
                if (depth < 0) {
                    assert.ok(!data.some(Boolean));
                    above = true;
                } else if (depth > 0.05 && grassHeight(heights, hand.x, hand.z) > 0 && !contact) {
                    assert.ok(data.some(Boolean));
                    contact = { tick: v.tick, id: u.id[i], sample: data.slice(), hand: hand.clone() };
                }
            }
            if (stationary && contact && above) break;
        }
        assert.ok(stationary && contact && above);
        const [again] = views(contact.tick, contact.tick, 0);
        reach(walk(again, again.next.units.id.indexOf(contact.id), observe(again)));
        assert.deepEqual(hand, contact.hand);
        assert.deepEqual(data, contact.sample);
    } finally {
        heights.growth.fill(0);
        pressure.map.dispose();
        pressure.bed.dispose();
        foundations.map.dispose();
        uniforms.grainMap.value.dispose();
        uniforms.fowMap.value.dispose();
        for (const { mesh, distant } of props.rocks) {
            mesh.dispose();
            mesh.geometry.dispose();
            distant.dispose();
        }
        for (const mesh of [props.tufts, props.herbs, props.crops, props.reeds]) {
            mesh.dispose();
            mesh.geometry.dispose();
            mesh.material.dispose();
        }
    }
});

test("近景压痕固定在世界坐标上，桥面、远景及视野外的单位不产生压痕", () => {
    const pressure = new Trampling();
    const { map, rect, bed } = pressure;
    const { data, width } = map.image;
    const apply = (v, i, shift, distance, grass) => {
        const x = v.units.x[i] / cell;
        const z = v.units.y[i] / cell;
        pressure.begin(heights, x + shift, z, distance, grass);
        pressure.sweep(v, heights, i, 0.51, v.units.angle[i]);
        pressure.commit();
        const density = width * rect.z;
        const at = Math.floor((z - rect.y) * density) * width + Math.floor((x - rect.x) * density);
        return data.slice(at * 4 - 24, at * 4 + 24);
    };
    try {
        let deck = false;
        let hidden = false;
        for (const v of views(1, scene.last_tick, 0)) {
            const u = v.next.units;
            for (let i = 0; i < u.rows; ++i) {
                if (!visibleUnit(u, i, scene, 0)) continue;
                const x = v.units.x[i] / cell;
                const z = v.units.y[i] / cell;
                if ((onDeck(heights.bridges, x, z) ?? -1) >= 0) {
                    if (deck) continue;
                    apply(v, i, 0, 6, true);
                    assert.ok(!data.some(Boolean));
                    deck = true;
                } else if (!hidden && !visibleUnit(u, i, scene, 1)) {
                    const stamp = apply(v, i, 0, 6, true);
                    assert.ok(stamp.some(Boolean));
                    const row = (Math.floor(z) - rect.y) * SAMPLES_PER_CELL;
                    const col = (Math.floor(x) - rect.x) * SAMPLES_PER_CELL;
                    const offset = (Math.floor(z) * heights.stride + Math.floor(x)) * SAMPLES_PER_CELL;
                    assert.equal(bed.image.data[row * bed.image.width + col], heights.samples[offset]);
                    assert.deepEqual(apply(v, i, 0.8, 6, true), stamp);
                    const version = map.version;
                    apply(v, i, 0, 6, false);
                    assert.equal(rect.w, 0);
                    apply(v, i, 0, 110, true);
                    assert.equal(rect.w, 0);
                    assert.equal(version, map.version);
                    apply({ ...v, perspective: 1 }, i, 0, 6, true);
                    assert.ok(!data.some(Boolean));
                    assert.deepEqual(apply(v, i, 0, 6, true), stamp);
                    hidden = true;
                }
            }
            if (deck && hidden) break;
        }
        assert.ok(deck && hidden);
    } finally {
        map.dispose();
        bed.dispose();
    }
});

test("涉水步兵分别收臂和伸臂，水波随实际位移，重新定位可复现", () => {
    const root = new Object3D();
    const rings = new Ripples(root);
    const drops = new Ribbons(root, false, 3, 1, false);
    const wakes = new Wakes(rings, drops);
    const model = pool("infantry");
    const sample = (view, i) => {
        rings.reset();
        wakes.bow(view, i, heights, 0.22);
        rings.commit();
        if (rings.count === 0) return;
        const geometry = rings.mesh.geometry;
        const flow = geometry.getAttribute("flow").array.slice(0, 2);
        const spot = geometry.getAttribute("spot").array.slice(0, 4);
        const swell = geometry.getAttribute("swell").array.slice(0, 2);
        assert.ok(Math.abs(Math.hypot(...flow) - 1) < 0.00001);
        assert.ok(Math.abs(spot[0] - view.units.x[i] / cell) < 0.0001);
        assert.ok(Math.abs(spot[1] - view.units.y[i] / cell) < 0.0001);
        assert.ok(swell[0] > 0 && swell[0] <= 1);
        const at = walk(view, i, observe(view));
        return { flow, spot, swell, arm: at.gesture.wade, transforms: matrices(model, at) };
    };
    try {
        let pair;
        const event = events.get("infantry");
        for (const view of views(Math.max(3, event.tick - 1600), scene.last_tick, 0)) {
            const u = view.next.units;
            const wet = [];
            for (let i = 0; i < u.rows; i++) {
                if (scene.unit_kinds[u.kind[i]] !== "infantry") continue;
                const x = view.units.x[i] / cell;
                const z = view.units.y[i] / cell;
                if (!submerged(heights, x, z)) continue;
                const motion = sample(view, i);
                if (motion) wet.push({ id: u.id[i], tick: view.tick, motion });
            }
            const low = wet.find(p => p.motion.arm < 0.14);
            const high = wet.find(p => p.motion.arm > 0.84);
            if (!low || !high) continue;
            pair = [low, high];
            break;
        }
        assert.ok(pair);
        for (const { id, tick, motion } of pair.reverse()) {
            const [v] = views(tick, tick, 0);
            const u = v.next.units;
            const i = findIndex(u.id, u.rows, id);
            assert.deepEqual(sample(v, i), motion);
        }
    } finally {
        drops.dispose();
        rings.dispose();
    }
});

test("水面波纹留在涉水落点，水滴落回河面产生小波纹，停下和桥面无新增水花", () => {
    const root = new Object3D();
    const rings = new Ripples(root);
    const lines = new Ribbons(root, false, 3, 1, false);
    const wakes = new Wakes(rings, lines);
    const deck = heights.bridges[0];
    assert.ok(deck);
    const cellAt = scene.map.ford_cells.find(k => {
        const x = k % heights.side + 0.5;
        const z = Math.floor(k / heights.side) + 0.5;
        return submerged(heights, x, z) && groundAt(heights, x, z) < LEVEL.water - 0.085;
    });
    assert.ok(cellAt !== undefined);
    const x = cellAt % heights.side + 0.5;
    const z = Math.floor(cellAt / heights.side) + 0.5;
    const sample = (x, z, speed, age) => {
        rings.reset();
        lines.reset();
        wakes.contact(heights, x, z, speed, 0, 0.17, age, cellAt, true);
        rings.commit();
        lines.commit();
        const geometry = rings.mesh.geometry;
        const locations = geometry.getAttribute("spot").array.slice(0, rings.count * 4);
        const direction = geometry.getAttribute("flow").array.slice(0, rings.count * 2);
        const drops = root.children.find(child => child !== rings.mesh).geometry;
        const vertices = drops.getAttribute("finish").array.slice(0, drops.instanceCount * 3);
        for (let i = 1; i < vertices.length; i += 3) assert.ok(vertices[i] > LEVEL.water - 1e-5);
        return { locations, direction, vertices };
    };
    try {
        const first = sample(x, z, 5, 0.11);
        assert.equal(first.locations.length, 4);
        assert.equal(first.vertices.length, 24);
        assert.deepEqual([...first.direction], [1, 0]);
        const later = Array.from({ length: 25 }, (_, index) => sample(x, z, 5, 0.16 + 0.01 * index));
        assert.ok(later.some(t => t.locations.length > 4));
        for (const t of later) {
            assert.deepEqual([...t.locations.slice(0, 2)], [x, z]);
            assert.ok(t.locations[2] > first.locations[2]);
        }
        for (const empty of [sample(deck.x, deck.z, 5, 0.1), sample(x, z, 0, 0.1), sample(x, z, 5, 1)]) {
            assert.equal(empty.locations.length + empty.vertices.length, 0);
        }
        assert.deepEqual(sample(x, z, 5, 0.11), first);
    } finally {
        lines.dispose();
        rings.dispose();
    }
});

test("步兵退场后各关节受地面约束，连续采样、切换视角和回退后重算结果一致", () => {
    const { tick, id } = events.get("infantry");
    const model = pool("infantry");
    const down = new Downed();
    const read = (view, bodies) => {
        const e = view.next.events;
        const row = e.id.indexOf(id);
        assert.ok(row >= 0);
        const body = bodies.at(view, view.next, row, heights, model.model);
        const at = pose();
        at.fallen = body;
        const sample = t => {
            body.sample(t, 0);
            return matrices(model, at);
        };
        return { body, sample };
    };
    const [world] = views(tick, tick, 0);
    const { body, sample } = read(world, down);
    const initial = sample(0);
    const mid = sample(0.28);
    for (let k = 18; k <= 117; k++) sample(k / 60);
    const final = sample(2.18);
    assert.ok(body.landed > 0 && body.landed < 1.6);
    const { x, z } = body.center;
    const floor = groundAt(heights, x, z);
    assert.ok(body.supportAt(x, z, floor) > floor);
    assert.notDeepEqual(initial, mid);
    assert.notDeepEqual(mid, final);
    assert.deepEqual(sample(0), initial);
    assert.equal(body.supportAt(x, z, floor), floor);
    assert.deepEqual(sample(0.28), mid);
    assert.deepEqual(read(world, new Downed()).sample(2.18), final);
    const [own] = views(tick, tick, scene.teamOf.get(world.next.events.owner[world.next.events.id.indexOf(id)]));
    const player = read(own, down);
    assert.notEqual(body, player.body);
    assert.deepEqual(player.sample(0.28), read(own, new Downed()).sample(0.28));
    const [again] = views(tick, tick, 0);
    assert.deepEqual(read(again, down).sample(2.18), final);
    assert.deepEqual(sample(3), final);
});

test("同伴从侧面托起倒地步兵时关节受约束，松手和回退后重现原姿势", () => {
    const { tick, id } = events.get("infantry");
    const [view] = views(tick, tick, 0);
    const model = pool("infantry");
    const down = new Downed();
    const row = view.next.events.id.indexOf(id);
    const body = down.at(view, view.next, row, heights, model.model);
    const where = pose();
    where.fallen = body;
    body.sample(1.15, 0);
    const before = matrices(model, where);
    const target = new Vector3();
    const x = body.center.x + 0.46;
    const z = body.center.z - 0.24;
    body.nearSide(x, z, target);
    const lift = () => {
        body.support(target, x, z, 1);
        const palm = new Vector3();
        body.nearSide(x, z, palm);
        assert.ok(body.hoist > 0.04 && body.hoist <= 0.19);
        assert.ok(Math.abs(palm.y - target.y - body.hoist) < 0.00001);
        const raised = matrices(model, where);
        assert.notDeepEqual(raised, before);
        for (const [j, piece] of model.model.pieces.entries()) {
            if (piece.motion !== "foot") continue;
            const ankle = point(raised[j], piece.pivot);
            assert.ok(ankle.y >= groundAt(heights, ankle.x, ankle.z) - 0.001);
        }
        return raised;
    };
    const first = lift();
    body.sample(2, 0);
    assert.equal(body.hoist, 0);
    body.sample(1.15, 0);
    assert.deepEqual(matrices(model, where), before);
    assert.deepEqual(lift(), first);
});

function settle(view, down, model) {
    const shots = observe(view);
    eachRecent(view, REST_TICKS, (frame, age) => {
        const e = frame.events;
        for (let j = 0; j < e.rows; j++) {
            if (e.what[j] !== CODES.what.vanished || e.class[j] !== CODES.class.unit || scene.unit_kinds[e.kind[j]] !== "infantry") continue;
            if (!pointVisible(view, e.x[j], e.y[j])) continue;
            const elapsed = (age - killFlight(scene, frame, e.id[j])) / scene.ticksPerSecond;
            const t = Math.max(0, (age - REST_TICKS + 19) / 19);
            down.place(view, frame, j, heights, model, impulses, elapsed, 0.57 * t * t * (3 - 2 * t));
        }
    });
    return shots;
}

test("托扶由同队步兵实际接触触发，抬起、放手和重新跳转的姿势一致", () => {
    const model = pool("infantry");
    const basic = unitModel("infantry", scene);
    const elbow = model.model.pieces.findIndex(p => p.motion === "elbow" && p.pivot[2] < 0);
    const first = Math.max(1, events.get("infantry").tick - REST_TICKS);
    const read = (v, down) => {
        const shots = settle(v, down, basic);
        const u = v.next.units;
        const samples = [];
        if (!impulses.bodies.length) return samples;
        const held = new Set();
        for (let i = 0; i < u.rows; i++) {
            if (scene.unit_kinds[u.kind[i]] !== "infantry" || !visibleUnit(u, i, scene, v.perspective)) continue;
            const at = walk(v, i, shots);
            const other = impulses.companion;
            if (!other) continue;
            assert.equal(scene.teamOf.get(u.owner[i]), scene.teamOf.get(other.owner));
            assert.ok(!held.has(other.id));
            held.add(other.id);
            const helper = matrices(model, at);
            const target = new Vector3();
            other.nearSide(at.x, at.z, target);
            const gap = point(helper[elbow], PALM).distanceTo(target);
            const hand = {};
            model.attachment(hand);
            const active = shots.get(u.id[i]) < 0.19 && impulses.alert(u.id[i]) > 0.93;
            const clearance = hand.y - target.y;
            const where = pose();
            where.fallen = other;
            samples.push({ id: u.id[i], other: other.id, tick: v.tick, gap, active, clearance, touch: at.gesture.touch, lift: other.hoist, helper, body: matrices(model, where) });
        }
        return samples;
    };
    const down = new Downed();
    const series = new Map();
    let chosen;
    for (const v of views(first, scene.last_tick, 0)) {
        for (const s of read(v, down)) {
            const seq = series.get(s.other) ?? [];
            const last = seq.at(-1);
            seq.push(s);
            series.set(s.other, seq);
            if (last?.lift > 0 && s.lift === 0 && seq.some(row => row.lift > 0.05)) chosen = seq;
        }
        if (chosen) break;
    }
    assert.ok(chosen);
    assert.equal(chosen[0].lift, 0);
    assert.equal(chosen.at(-1).lift, 0);
    // 松手的那个 tick 身体靠惯性还会再抬一点。
    const released = (s, i) => s.touch < 0.8 && chosen[i - 1].touch > 0.8;
    const contact = chosen.filter((s, i) => i && s.lift > chosen[i - 1].lift + 0.001 && !released(s, i));
    assert.ok(contact.length >= 3);
    for (const s of contact) {
        assert.ok(s.touch > 0.8 && s.gap < 0.051, JSON.stringify([s.tick, s.touch, s.gap]));
        assert.equal(chosen[0].id, s.id);
    }
    const overlap = contact.filter(s => s.active && s.touch > 0.93);
    assert.ok(overlap.length > 0);
    for (const s of overlap) assert.ok(s.clearance > 0.19, JSON.stringify([s.tick, s.clearance]));
    for (const sample of [chosen.at(-1), contact.at(-1), contact[0], chosen[0]]) {
        const [v] = views(sample.tick, sample.tick, 0);
        for (const replay of [new Downed(), down]) {
            assert.deepEqual(read(v, replay).find(s => s.other === sample.other), sample);
        }
    }
    for (const piece of basic.pieces) piece.geometry.dispose();
});

test("落地静止后受到后续冲击会再度滑移，回退到冲击前不会带入位移或擦痕", () => {
    const down = new Downed();
    const model = pool("infantry");
    const first = events.get("infantry").tick;
    const history = new Map();
    const sample = (v, body) => {
        const at = pose();
        at.fallen = body;
        return { id: body.id, tick: v.tick, center: body.center.clone(), scuffs: body.visibleScuffs, joints: matrices(model, at) };
    };
    let resting;
    let displaced;
    for (const v of views(first, scene.last_tick, 0)) {
        settle(v, down, model.model);
        for (const body of impulses.bodies) {
            if (body.contact !== 1 || body.hoist > 0) continue;
            const prior = history.get(body.id);
            if (!prior || prior.tick + 1 !== v.tick) {
                history.set(body.id, { tick: v.tick, rest: sample(v, body) });
                continue;
            }
            const shift = body.center.distanceTo(prior.rest.center);
            if (shift > 0.13 && prior.stopped && body.visibleScuffs > prior.rest.scuffs) {
                resting = prior.rest;
                displaced = sample(v, body);
                break;
            }
            if (shift > 0.001 && !prior.stopped) prior.rest = sample(v, body);
            else if (shift <= 0.001 && prior.rest.tick + 9 < v.tick) prior.stopped = true;
            prior.tick = v.tick;
        }
        if (displaced) break;
    }
    assert.ok(displaced && resting);
    for (const reference of [displaced, resting, displaced]) {
        const [v] = views(reference.tick, reference.tick, 0);
        for (const replay of [down, new Downed()]) {
            settle(v, replay, model.model);
            assert.deepEqual(sample(v, impulses.bodies.find(b => b.id === reference.id)), reference);
        }
    }
});

test("车辆转向和制动时逐轮接地，离场按真实速度滑移并停稳", () => {
    assert.equal(samples.size, 3);
    for (const [key, { tick, id, kind }] of samples) {
        const [view] = views(tick, tick, 0);
        const u = view.next.units;
        const i = findIndex(u.id, u.rows, id);
        const where = position(view, i);
        observe(view);
        drive.sample(view, i, scene.rules.units[kind].speed, true);
        drive.react(impulses, id, where.x, where.z);
        where.yaw = -drive.heading;
        drive.place(heights, kind, where.x, where.y, where.z, where.yaw);
        where.y += drive.bounce;
        where.drive = drive;
        where.suspension = drive.bounce;
        where.travel = wheelRoll(view, i, TIRE[kind] * chassisScale(scene, kind));
        const model = pool(kind);
        const state = matrices(model, where);
        const front = [];
        const rear = [];
        for (const [j, part] of model.model.pieces.entries()) {
            if (part.motion !== "roll") continue;
            const q = point(state[j], part.pivot);
            assert.ok(Math.abs(q.y - groundAt(heights, q.x, q.z) - part.pivot[1]) < 0.0001);
            (part.pivot[0] > 0 ? front : rear).push(new Vector3().fromArray(state[j], 8));
        }
        assert.equal(front.length, 2);
        assert.ok(rear.length >= 2);
        if (key === "bend") {
            assert.ok(front[0].angleTo(rear[0]) > 0.12);
            assert.ok(front[0].angleTo(front[1]) > 0.001);
        }
    }
    const { tick, id, kind } = [...events.values()].find(e => RADII[e.kind]);
    const [view] = views(tick, tick, 0);
    const before = view.previous.units;
    const i = findIndex(before.id, before.rows, id);
    assert.ok(visibleTo(before.seen[i], before.owner[i], scene, 0));
    const wreck = new Crash();
    const sample = seconds => {
        const where = pose();
        where.x = before.x[i] / cell;
        where.z = before.y[i] / cell;
        wreck.sample(view, tick, id, kind, heights, where, seconds, 0);
        return matrices(pool(kind), where);
    };
    const start = sample(0);
    const end = sample(1.89);
    assert.ok(wreck.slide > 0);
    assert.notDeepEqual(start, end);
    assert.deepEqual(sample(0), start);
    assert.deepEqual(sample(1.89), end);
});

test("倒车轮转与车身朝向一致，两档车型的轮心与外廓均在占地范围内", () => {
    for (const [kind, tire] of Object.entries(TIRE)) {
        const radius = tire * chassisScale(scene, kind);
        const half = scene.rules.units[kind].radius / cell;
        for (const build of [closeModel, unitModel]) {
            const model = build(kind, scene);
            for (const p of model.pieces) {
                p.geometry.computeBoundingBox();
                assert.ok(p.geometry.boundingBox.min.x >= -half && p.geometry.boundingBox.max.x <= half);
                if (p.motion === "roll") {
                    assert.equal(p.pivot[1], radius);
                    assert.ok(Math.abs(p.rate * radius - 1) < 1e-6);
                }
                p.geometry.dispose();
            }
        }
    }
    for (const v of views(1, scene.last_tick, 0)) {
        const u = v.next.units;
        const old = v.previous.units;
        const now = courseAt(v, v.tick);
        const before = courseAt(v, v.tick - 1);
        for (let i = 0; i < u.rows; i++) {
            const kind = scene.unit_kinds[u.kind[i]];
            const radius = TIRE[kind] * chassisScale(scene, kind);
            if (!radius) continue;
            const j = findIndex(old.id, old.rows, u.id[i]);
            if (j < 0) continue;
            const facing = before.angle[j] + wrap(now.angle[i] - before.angle[j]) / 2;
            const distance = ((now.x[i] - before.x[j]) * Math.cos(facing) + (now.y[i] - before.y[j]) * Math.sin(facing)) / cell;
            if (!(distance < -0.11)) continue;
            const at = alpha => wheelRoll({ ...v, alpha }, i, radius);
            assert.ok(at(1) < at(0));
            assert.ok(Math.abs(at(1) - at(0) - distance) <= Math.PI * radius / 5 + 1e-9);
            assert.ok(Math.abs(at(0.5) - (at(1) + at(0)) * 0.5) < 1e-9);
            const [again] = views(v.tick, v.tick, 0);
            assert.equal(wheelRoll(again, i, radius), at(0.5));
            return;
        }
    }
    assert.fail("未观察到车辆反向移动");
});

// 新工地盖在头上时，模拟里一个 tick 就把车挪到工地外面，能有五六格远，画面只能赶过去。
function evicted(v, id) {
    const place = tick => {
        const units = v.frame(tick)?.units;
        const i = units === undefined ? -1 : findIndex(units.id, units.rows, id);
        return i < 0 ? undefined : [units.x[i], units.y[i]];
    };
    for (let tick = v.tick - COURSE_TICKS; tick < v.tick + COURSE_TICKS; ++tick) {
        const [from, to] = [place(tick), place(tick + 1)];
        if (from && to && Math.hypot(to[0] - from[0], to[1] - from[1]) > 2 * cell) return true;
    }
    return false;
}

test("行车路线的起停和掉头有过程，不离开模拟里的位置，重新跳转后仍是同一条", () => {
    const born = new Map();
    const turned = new Map();
    let jerk = 0;
    let about = 0;
    let spins = 0;
    let sample;
    for (const v of views(2, scene.last_tick, 0)) {
        const [u, old, older] = [0, 1, 2].map(ago => v.frame(v.tick - ago).units);
        const [now, before, first] = [0, 1, 2].map(ago => courseAt(v, v.tick - ago));
        for (let i = 0; i < u.rows; ++i) {
            const kind = scene.unit_kinds[u.kind[i]];
            if (!drives(kind)) continue;
            const id = u.id[i];
            const at = `${kind} ${id} tick ${v.tick}`;
            assert.ok(Math.hypot(now.x[i] - u.x[i], now.y[i] - u.y[i]) <= 2 * cell || evicted(v, id), `${at} 离模拟位置太远`);
            const j = findIndex(old.id, old.rows, id);
            if (j < 0) {
                born.set(id, v.tick);
                continue;
            }
            const turn = Math.abs(wrap(now.angle[i] - before.angle[j]));
            assert.ok(turn < 1, `${at} 一个 tick 转了 ${turn.toFixed(2)} 弧度`);
            // Why: 模拟里刚造好的车头一个 tick 总是朝着默认方向，照着画就会在厂门口先甩一次头。
            if (v.tick - (born.get(id) ?? -Infinity) < 6) assert.ok(turn < 0.4, `${at} 刚出厂就甩头 ${turn.toFixed(2)} 弧度`);
            // Why: 边打边退的车每隔几个 tick 就掉一次头，画成一直往同一侧转就是原地打转。
            const recent = turned.get(id) ?? [];
            recent.push((recent.at(-1) ?? 0) + wrap(now.angle[i] - before.angle[j]));
            turned.set(id, recent.slice(-1.5 * scene.ticksPerSecond));
            if (Math.abs(recent.at(-1) - recent[0]) > 1.75 * Math.PI) {
                spins += 1;
                turned.delete(id);
            }
            const swing = Math.abs(wrap(Math.atan2(u.dir_y[i], u.dir_x[i]) - Math.atan2(old.dir_y[j], old.dir_x[j])));
            if (swing > 2.9) {
                about += 1;
                sample ??= { tick: v.tick, id };
            }
            const k = findIndex(older.id, older.rows, id);
            if (k < 0) continue;
            const pace = scene.rules.units[kind].speed / scene.ticksPerSecond;
            const change = Math.hypot(now.x[i] - 2 * before.x[j] + first.x[k], now.y[i] - 2 * before.y[j] + first.y[k]) / pace;
            assert.ok(change < 0.4 || evicted(v, id), `${at} 一个 tick 里速度变了 ${change.toFixed(2)} 倍`);
            jerk = Math.max(jerk, Math.hypot(u.x[i] - 2 * old.x[j] + older.x[k], u.y[i] - 2 * old.y[j] + older.y[k]) / pace);
        }
    }
    assert.ok(about > 0 && jerk > 1.9, "这一局里有原地掉头和急停，才验得到上面几条");
    assert.ok(spins < 0.05 * about, `${about} 次掉头里有 ${spins} 次画成了原地打转`);
    const place = view => {
        const i = findIndex(view.next.units.id, view.next.units.rows, sample.id);
        return [view.units.x[i], view.units.y[i], view.units.angle[i]];
    };
    let played;
    for (const v of views(sample.tick - 300, sample.tick, 0)) played = place(v);
    const [again] = views(sample.tick, sample.tick, 0);
    assert.deepEqual(place(again), played);
});

test("开火那一刻炮口正对目标，停火后慢慢转回，重新跳转后指向相同", () => {
    const gunnery = new Gunnery();
    const seen = new Map();
    const last = new Map();
    // 朝向相对车头；建筑固定不动，相对正东。
    const each = (v, visit) => {
        const { units: u, structures: s } = v.next;
        const power = powerOf(v, scene);
        gunnery.collect(v, () => undefined);
        for (let i = 0; i < u.rows; ++i) {
            const kind = scene.unit_kinds[u.kind[i]];
            if (!swivels(kind)) continue;
            const [x, y, facing] = [v.units.x[i], v.units.y[i], v.units.angle[i]];
            gunnery.aim(v, u.id[i], kind, x, y, facing, null);
            visit(u.id[i], kind, x, y, facing);
        }
        for (let i = 0; i < s.rows; ++i) {
            const kind = scene.structure_kinds[s.kind[i]];
            if (!swivels(kind)) continue;
            gunnery.aim(v, s.id[i], kind, s.x[i], s.y[i], 0, power);
            visit(s.id[i], kind, s.x[i], s.y[i], 0);
        }
    };
    // 开火的那一刻：第 tick 份画面里的炮弹在显示时刻 tick − 1 出膛。
    const fired = v => {
        const units = interpolateUnits(v.previous, v.next, 0, emptyMotion());
        const at = { ...v, alpha: 0, time: v.tick - 1, units };
        follow(at);
        return at;
    };
    let sample;
    for (const v of views(1, scene.last_tick, 0)) {
        const { shots } = v.next;
        each(fired(v), (id, kind, x, y, facing) => {
            const was = last.get(id);
            const turn = was?.tick === v.tick - 1 ? Math.abs(wrap(gunnery.turn - facing - was.turn)) : 0;
            last.set(id, { tick: v.tick, turn: gunnery.turn - facing });
            // 相对车头算，车身自己也在转。直升机整架跟着武器转，从弹着点头顶飞过时也不能甩过去。
            // 速射堡每 4 个 tick 打一发，留给转动的只有 3 个，目标换到背后时一个 tick 最多转四分之一圈。
            const limit = { gunship: 0.45, bunker: Math.PI / 2 + 0.01 }[kind] ?? 1.2;
            assert.ok(turn < limit, `${kind} ${id} tick ${v.tick} 的炮塔一个 tick 转了 ${turn.toFixed(2)} 弧度`);
            const row = shots.shooter.indexOf(id);
            if (row < 0) return;
            const off = Math.abs(wrap(gunnery.turn - Math.atan2(shots.to_y[row] - y, shots.to_x[row] - x)));
            // 核心每 9 个 tick 打一发，升级过的炮塔每 8 个，都比转动用的 10 个 tick 短，目标又在跑，允许差一点点。
            assert.ok(off < (["core", "turret"].includes(kind) ? 0.05 : 1e-6), `${kind} ${id} tick ${v.tick} 开火时偏了 ${off.toFixed(3)} 弧度`);
            seen.set(kind, (seen.get(kind) ?? 0) + 1);
            if (kind === "heavy") sample ??= { tick: v.tick + 60, id };
        });
    }
    for (const kind of ["heavy", "raider", "siege", "turret", "core"]) assert.ok(seen.get(kind) > 0, `${kind} 开过火`);
    const aimed = v => {
        let result;
        each(v, (id) => {
            if (id === sample.id) result = [gunnery.turn, gunnery.raise];
        });
        return result;
    };
    let played;
    for (const v of views(sample.tick - 200, sample.tick, 0)) played = aimed(v);
    assert.ok(played !== undefined);
    const [again] = views(sample.tick, sample.tick, 0);
    assert.deepEqual(aimed(again), played);
});

test("碎块在桥面、河岸与坡面连续反弹或入水，倒放和重新求解一致", () => {
    const spans = heights.bridges;
    assert.ok(spans.length > 0);
    const deck = spans[0];
    const debris = new Debris();
    const again = new Debris();
    const p = pose();
    const sites = [[deck.x, deck.z], ...scene.map.ford_cells.slice(0, 10).map(k => [k % heights.side + 0.5, Math.floor(k / heights.side) + 0.5])];
    let dry = 0;
    let wet = 0;
    let rebound = 0;
    for (const [id, [x, z]] of sites.entries()) {
        const h = groundAt(heights, x, z) + 0.65;
        const set = debris.at(heights, id, x, h, z, 1.48, 12);
        const fresh = again.at(heights, id, x, h, z, 1.48, 12);
        for (const [index, shard] of set.entries()) {
            const sample = (a, time) => {
                a.sample(p, debris.pivot, time, 0);
                return [p.x, p.y, p.z, p.yaw, ...debris.pivot.matrix.elements];
            };
            const origin = sample(shard, 0);
            assert.ok(shard.landing.t > 0 && shard.end.t >= shard.landing.t);
            const hit = sample(shard, shard.landing.t);
            assert.notDeepEqual(hit, origin);
            if (shard.water) {
                wet++;
                assert.ok(submerged(heights, shard.end.x, shard.end.z));
            } else {
                dry++;
                if (shard.end.t > shard.landing.t) rebound++;
                const settled = sample(shard, 2.87);
                const stopped = sample(shard, 3.32);
                assert.ok(Math.hypot(stopped[0] - settled[0], stopped[1] - settled[1], stopped[2] - settled[2]) < 0.005);
                assert.ok(stopped[1] - groundAt(heights, stopped[0], stopped[2]) < shard.width);
            }
            for (let k = 1; k <= 132; k++) {
                const time = k / 60;
                if (shard.water && time >= shard.end.t) break;
                const pos = sample(shard, time);
                assert.ok(pos[1] >= groundAt(heights, pos[0], pos[2]));
            }
            assert.deepEqual(sample(shard, 0), origin);
            assert.deepEqual(sample(fresh[index], shard.landing.t), hit);
        }
    }
    assert.ok(dry > 0 && wet > 0 && rebound > 0);
});

test("倒塌碎块在河岸和桥面按最低支点着地，扬尘接触点与坡面一致", () => {
    const model = structureModel("factory", scene.rules.structures.factory.size);
    const ruins = fractured(model);
    const fall = new Collapse();
    const matrix = new Float32Array(16);
    const point = new Vector3();
    const transform = new Matrix4();
    const where = pose();
    where.rubble = heights;
    where.fall = 2;
    const span = heights.bridges[0];
    const positions = [span, ...scene.map.ford_cells.slice(0, 10).map(c => ({ x: c % heights.side + 0.5, z: Math.floor(c / heights.side) + 0.5 }))];
    let supported = 0;
    let edges = 0;
    try {
        for (const { x, z } of positions) {
            where.x = x;
            where.z = z;
            where.y = groundAt(heights, x, z);
            where.sway = Math.sin(x * 0.59 + z * 0.47);
            for (const piece of ruins.pieces) {
                fall.write(matrix, 0, piece, where);
                transform.fromArray(matrix);
                assert.equal(fall.contactY, groundAt(heights, fall.contactX, fall.contactZ));
                if (Math.abs(fall.contactY - groundAt(heights, fall.x, fall.z)) > 0.08) edges++;
                const p = piece.geometry.getAttribute("position");
                let lowest = Infinity;
                for (let i = 0; i < p.count; i++) {
                    point.fromBufferAttribute(p, i).applyMatrix4(transform);
                    if (Math.hypot(point.x - fall.contactX, point.z - fall.contactZ) > 0.0001) continue;
                    lowest = Math.min(lowest, point.y - fall.contactY);
                }
                assert.ok(lowest < 0.001 && lowest > -0.29, String(lowest));
                supported++;
            }
        }
        assert.ok(supported >= 20 && edges > 0);
    } finally {
        for (const p of [...ruins.pieces, ...model.pieces]) p.geometry.dispose();
    }
});

test("手势和点头发生在邻近队友之间，跳转后手指、手腕和上身姿势一致", () => {
    const model = pool("infantry");
    const pieces = model.model.pieces;
    const finger = pieces.findIndex(p => p.motion === "fingers");
    const elbow = pieces.findIndex(p => p.motion === "elbow" && p.pivot[2] < 0);
    assert.ok(finger >= 0 && elbow >= 0);
    const joint = pieces[finger].pivot;
    const read = view => {
        const shots = observe(view);
        const u = view.next.units;
        const senders = [];
        const answers = [];
        for (let i = 0; i < u.rows; i++) {
            if (scene.unit_kinds[u.kind[i]] !== "infantry") continue;
            const where = walk(view, i, shots);
            const { nod, answer } = mover.contacts;
            const { wave, touch } = where.gesture;
            assert.ok(nod >= 0 && nod <= answer && answer <= 1 && touch >= 0 && touch <= 1);
            if (wave < 0.3 && nod < 0.22) continue;
            const transforms = matrices(model, where);
            assert.ok(point(transforms[finger], joint).distanceTo(point(transforms[elbow], joint)) < 0.0001);
            const data = { id: u.id[i], x: where.x, z: where.z, team: scene.teamOf.get(u.owner[i]), transforms, wave, nod };
            if (wave >= 0.3) senders.push(data);
            if (nod >= 0.22) answers.push(data);
        }
        for (const a of answers) {
            const b = senders.find(b => b.id !== a.id && b.team === a.team && Math.hypot(a.x - b.x, a.z - b.z) < 4.6);
            if (b) return [a, b];
        }
    };
    for (const view of views(60, scene.last_tick, 0)) {
        const pair = read(view);
        if (!pair) continue;
        const [again] = views(view.tick, view.tick, 0);
        assert.deepEqual(read(again), pair);
        return;
    }
    assert.fail("未观察到邻近步兵手势回应");
});

test("擦肩时收臂和转身只跟随可见邻居，重新跳转时姿态一致", () => {
    const model = pool("infantry");
    const sample = (view, i, shots) => {
        const where = walk(view, i, shots);
        const { close, avoid, glance, company } = mover.contacts;
        return { close, avoid, glance, company, transforms: matrices(model, where) };
    };
    const target = events.get("infantry").tick;
    for (const view of views(Math.max(0, target - 580), target + 580, 0)) {
        const shots = observe(view);
        const u = view.next.units;
        for (let i = 0; i < u.rows; i++) {
            if (scene.unit_kinds[u.kind[i]] !== "infantry") continue;
            walk(view, i, shots);
            const { close, avoid } = mover.contacts;
            if (close < 0.1 || Math.abs(avoid) < 0.05) continue;
            const contact = sample(view, i, shots);
            const [again] = views(view.tick, view.tick, 0);
            const j = findIndex(again.next.units.id, again.next.units.rows, u.id[i]);
            assert.deepEqual(sample(again, j, observe(again)), contact);
            return;
        }
    }
    assert.fail("未观察到擦肩动作");
});

test("雪地车辙在车辆离场后保留，回退时重建，超出历史窗口后消失", () => {
    const { tick, id, kind } = [...events.values()].find(e => RADII[e.kind]);
    const [view] = views(tick, tick, 0);
    const u = view.previous.units;
    const j = findIndex(u.id, u.rows, id);
    const x = u.x[j] / cell;
    const z = u.y[j] / cell;
    const decals = new Decals(2048);
    const tracks = time => {
        const [v] = views(time, time, 0);
        decals.begin(x - 72, z - 72, x + 72, z + 72);
        wheelMarks(v, heights, decals, surface.season === "winter", id, kind, x, z, tick - 1);
        if (decals.empty()) return [];
        const { count, arrays } = decals.fills;
        assert.ok(count > 0 && count % 2 === 0);
        return Object.values(arrays).map(a => a.slice(0, count * 4));
    };
    try {
        const a = tracks(tick + 63);
        assert.ok(a.length > 0);
        assert.deepEqual(tracks(tick + 149), []);
        assert.deepEqual(tracks(tick + 63), a);
    } finally {
        decals.dispose();
    }
});

test("矿脉晶体尺寸由当前可见储量决定，快进和倒回后与连续播放相同", () => {
    const foundations = new Foundations(heights.side);
    const uniforms = groundUniforms(heights.side, surface, foundations.map);
    const crystals = crystalField(scene, heights, uniforms);
    const mesh = crystals.mesh;
    const snapshot = () => mesh.instanceMatrix.array.slice(0, mesh.count * 16);
    try {
        let target = 0;
        for (const v of views(0, scene.last_tick, 0)) {
            updateCrystals(crystals, v);
            if (v.next.ores.reserve.some((value, i) => value > 0 && value < scene.map.ores[i].reserve * 0.95)) {
                target = v.tick;
                break;
            }
        }
        assert.ok(target > 0 && target + 200 < scene.last_tick);
        const before = snapshot();
        const [future] = views(target + 200, target + 200, 0);
        updateCrystals(crystals, future);
        assert.notDeepEqual(snapshot(), before);
        const [again] = views(target, target, 0);
        updateCrystals(crystals, again);
        assert.deepEqual(snapshot(), before);
        scene.map.ores.forEach((ore, i) => {
            const left = again.next.ores.reserve[i];
            assert.equal(crystals.shown[i], left ? Math.fround(0.35 + 0.65 * (left / ore.reserve)) : 0);
        });
    } finally {
        mesh.dispose();
        mesh.geometry.dispose();
        mesh.material.dispose();
        foundations.map.dispose();
        uniforms.grainMap.value.dispose();
        uniforms.fowMap.value.dispose();
    }
});
