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
const { eachRecent, visibleTo } = await import("../dist/renderer.js");
const { FrameStore } = await import("../dist/store.js");
const { Surface } = await import("../dist/scene3d/surface.js");
const { heightsOf, groundAt, submerged, LEVEL } = await import("../dist/scene3d/heights.js");
const { Actors, pose } = await import("../dist/scene3d/actors.js");
const { Impulses, InfantryMotion } = await import("../dist/scene3d/behavior.js");
const { crystalField, updateCrystals } = await import("../dist/scene3d/minerals.js");
const { Foundations } = await import("../dist/scene3d/foundations.js");
const { groundUniforms } = await import("../dist/scene3d/ground.js");
const { Decals } = await import("../dist/scene3d/decals.js");
const { wheelMarks } = await import("../dist/scene3d/trails.js");
const { Downed } = await import("../dist/scene3d/downed.js");
const { Debris } = await import("../dist/scene3d/debris.js");
const { Crash } = await import("../dist/scene3d/crash.js");
const { collectReactions } = await import("../dist/scene3d/impacts.js");
const { Travel } = await import("../dist/scene3d/motion.js");
const { wheelRoll, RADII, TIRE, chassisScale } = await import("../dist/scene3d/vehicles.js");
const { fractured, Collapse } = await import("../dist/scene3d/ruins.js");
const { closeModel, unitModel, structureModel } = await import("../dist/scene3d/models.js");
const { cadence, PALM } = await import("../dist/scene3d/stride.js");
const { Ripples, Wakes } = await import("../dist/scene3d/ripples.js");
const { Ribbons } = await import("../dist/scene3d/ribbons.js");

const dir = tempDir("motion");
const material = new MeshBasicMaterial();
const actors = new Actors(new Object3D(), { body: material, team: material, light: material }, true);
const tints = { body: [1, 1, 1], team: [1, 1, 1], light: [1, 1, 1] };
after(() => {
    actors.dispose();
    material.dispose();
    removeDir(dir);
});

const file = recordMatch(dir, { players: ["b0_balanced", "b5_raid"], seed: 2, maxMinutes: 20 });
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
    const start = Math.max(0, first - 160);
    assert.ok(engine.seek(start, perspective));
    const store = new FrameStore();
    const frame = tick => store.get(tick)?.frame;
    let units = emptyMotion();
    const alpha = 0.5;
    for (;;) {
        const batch = engine.produce(96);
        for (const next of decode(batch.buffer, scene.layout)) {
            store.add([next], false);
            const tick = next.tick;
            if (tick > last) return;
            if (tick < first) continue;
            const previous = frame(tick - 1);
            units = interpolateUnits(previous, next, alpha, units);
            yield { scene, frame, next, previous, units, tick, alpha, perspective, time: tick - 1 + alpha };
            store.trim(tick - 160);
        }
        if (batch.count < 96) return;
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
            if (g.palmDown > 0.98 && !g.obstacle) {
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
            if (at.gait || g.prone || Math.max(g.leftLift, g.rightLift) < 0.09 || g.obstacle) continue;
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
        for (let i = 0; i < u.rows; i++) {
            const kind = scene.unit_kinds[u.kind[i]];
            const radius = TIRE[kind] * chassisScale(scene, kind);
            if (!radius) continue;
            const j = findIndex(old.id, old.rows, u.id[i]);
            if (j < 0) continue;
            const x = u.dir_x[i] + old.dir_x[j];
            const z = u.dir_y[i] + old.dir_y[j];
            const distance = ((u.x[i] - old.x[j]) * x + (u.y[i] - old.y[j]) * z) / (cell * Math.hypot(x, z));
            if (!(distance < -0.11)) continue;
            const at = alpha => wheelRoll({ ...v, alpha }, i, radius);
            assert.ok(at(1) < at(0));
            assert.ok(Math.abs(at(1) - at(0) - distance) <= Math.PI * radius / 10 + 1e-9);
            assert.ok(Math.abs(at(0.5) - (at(1) + at(0)) * 0.5) < 1e-9);
            const [again] = views(v.tick, v.tick, 0);
            assert.equal(wheelRoll(again, i, radius), at(0.5));
            return;
        }
    }
    assert.fail("未观察到车辆反向移动");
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
