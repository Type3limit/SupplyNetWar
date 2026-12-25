import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { distDir, requireDist } from "./support.mjs";

requireDist();
const load = (name) => import(pathToFileURL(join(distDir, name)).href);
const { Box3, Matrix4, MeshBasicMaterial, Object3D, Vector3 } = await import("three");
const { infantry, structureModel, unitModel, closeModel } = await load("scene3d/models.js");
const { siteModel } = await load("scene3d/industry.js");
const { fractured } = await load("scene3d/ruins.js");
const { pad, salvage } = await load("scene3d/outworks.js");
const { fieldKit } = await load("scene3d/infantry.js");
const { cadence, ARMS, Gesture } = await load("scene3d/stride.js");
const { Actors, pose } = await load("scene3d/actors.js");

const UNITS = ["infantry", "assault", "destroyer", "raider", "heavy", "siege", "truck", "pioneer", "scout", "sapper", "flak"];
const STRUCTURES = { core: 8, relay: 4, extractor: 4, hubstation: 6, factory: 6, turret: 4, battery: 4, depot: 4, outpost: 4, wall: 2, fort: 4, supply_station: 4, watchtower: 2, bunker: 4, lance: 4 };
// 这几种的细节都在造型里，没有另外的场地件。
const PLAIN = new Set(["fort", "supply_station", "watchtower", "bunker", "lance"]);
const TINTS = { body: [1, 1, 1], team: [1, 1, 1], light: [1, 1, 1], burn: 0 };
const EPSILON = 1e-5;
const MUZZLE_REACH = 0.25;
const MUZZLE_HEIGHT = 0.3;

function placed(pool, index) {
    return new Matrix4().fromArray(pool.meshes[index].instanceMatrix.array.slice(0, 16));
}

test("民居保持刚性，核心旗帜保留风动权重", () => {
    const house = structureModel("house", 4);
    let glass = 0;
    for (const piece of house.pieces) {
        const finish = piece.geometry.getAttribute("finish");
        for (let i = 0; i < finish.count; i++) {
            assert.equal(finish.getZ(i), 0);
            if (finish.getY(i) < 0.1) glass++;
        }
    }
    assert.ok(glass > 0);
    assert.ok(siteModel("core").pieces.some(({ geometry }) => {
        const finish = geometry.getAttribute("finish");
        for (let i = 0; i < finish.count; i++) if (finish.getZ(i) > 2) return true;
        return false;
    }));
});

test("每个步兵只有一套头、躯干和双腿，切换距离不改变骨架、足底接地和关节连接", () => {
    const mat = new MeshBasicMaterial();
    const actors = new Actors(new Object3D(), { body: mat, team: mat, light: mat }, true);
    const distant = actors.pool("far", () => unitModel("infantry"), 4);
    const close = actors.pool("near", () => infantry(true), 4);
    const rig = pool => pool.model.pieces.map(({ motion, pivot, tint }) => [motion, pivot, tint]);
    assert.equal(distant.model.height, close.model.height);
    assert.deepEqual(rig(distant), rig(close));
    for (const pool of [distant, close]) {
        const { pieces } = pool.model;
        const part = (motion, side) => {
            const items = pieces.filter(p => p.motion === motion && p.tint === "body" && Math.sign(p.pivot[2]) === side);
            assert.equal(items.length, 1, motion);
            const piece = items[0];
            const transform = () => placed(pool, pieces.indexOf(piece));
            const point = p => new Vector3(...p).applyMatrix4(transform());
            return { piece, transform, point, joint: () => point(piece.pivot) };
        };
        const head = part("head", 0);
        const chest = part("torso", 0);
        head.piece.geometry.computeBoundingBox();
        const face = head.piece.geometry.boundingBox;
        assert.ok(face.max.z - face.min.z < 0.28 && face.max.y - face.min.y < 0.32);
        for (const side of [-1, 1]) {
            const thigh = part("thigh", side);
            const shin = part("shin", side);
            const foot = part("foot", side);
            const boot = foot.piece.geometry.getAttribute("position");
            const point = new Vector3();
            const width = 0.952;
            const distance = 6 / cadence(6, width);
            for (const gait of [0, 0.25, 0.6, 1]) {
                let high = 0;
                let contact = 0;
                let planted;
                for (let i = 0; i < 128; i += 1) {
                    const phase = i / 128;
                    const yaw = 0.6 - gait * 2.4;
                    const travel = gait * distance * phase;
                    actors.begin();
                    pool.add({
                        ...pose(), x: Math.cos(yaw) * travel, z: -Math.sin(yaw) * travel, width, rise: 1.052,
                        stride: phase * Math.PI * 2, gait, yaw, sway: 0.75,
                    }, TINTS);
                    actors.commit();
                    for (const [a, b] of [[chest, head], [chest, thigh], [thigh, shin], [shin, foot]]) {
                        assert.ok(a.point(b.piece.pivot).distanceTo(b.joint()) < EPSILON, b.piece.motion);
                    }
                    const matrix = foot.transform();
                    let bottom = Infinity;
                    for (let k = 0; k < boot.count; k++) {
                        bottom = Math.min(bottom, point.fromBufferAttribute(boot, k).applyMatrix4(matrix).y);
                    }
                    assert.ok(bottom >= -EPSILON, `鞋底低于地面 ${bottom}, ${side}, ${gait}, ${i}`);
                    high = Math.max(high, bottom);
                    if (bottom > EPSILON) {
                        planted = undefined;
                        continue;
                    }
                    const sole = foot.point([0, 0, foot.piece.pivot[2]]);
                    planted ??= sole;
                    if (gait === 1) assert.ok(sole.distanceTo(planted) < 0.045, "支撑期滑步");
                    contact++;
                }
                if (gait === 0) assert.equal(contact, 128);
                if (gait === 1) assert.ok(high > 0.2 && contact >= 16 && contact <= 23, `${high} ${contact}`);
            }
        }
    }
    actors.dispose();
    mat.dispose();
});

test("车辆各轮轴按行驶距离旋转，悬架起伏时轮轴保持接地", () => {
    const material = new MeshBasicMaterial();
    const actors = new Actors(new Object3D(), { body: material, team: material, light: material }, false);
    let joints = 0;
    for (const [kind, make] of UNITS.flatMap(kind => [[kind, unitModel], [kind, closeModel]])) {
        const pool = actors.pool(kind + make.name, () => make(kind), 4);
        const where = pose();
        where.gait = 1;
        const samples = [];
        for (const [stride, travel] of [
            [0, 0],
            [Math.PI / 2, 0.3],
        ]) {
            actors.begin();
            where.stride = stride;
            where.travel = travel;
            where.suspension = where.y = 0.021 * Math.sin(stride);
            pool.add(where, TINTS);
            samples.push(pool.model.pieces.map((_, index) => placed(pool, index)));
        }
        pool.model.pieces.forEach((piece, index) => {
            if (piece.motion !== "roll") {
                return;
            }
            joints += 1;
            assert.equal(piece.pivot[2] !== 0, make === closeModel);
            const [before, after] = samples.map((matrices) => matrices[index]);
            const pivot = new Vector3(...piece.pivot);
            const far = new Vector3(piece.pivot[0], 0, piece.pivot[2]);
            assert.ok(pivot.clone().applyMatrix4(before).distanceTo(pivot.clone().applyMatrix4(after)) < EPSILON, `${kind} 的部件绕支点转时支点移动了`);
            assert.ok(far.clone().applyMatrix4(before).distanceTo(far.clone().applyMatrix4(after)) > 0.05, `${kind} 的部件没有随步伐或行驶距离转动`);
        });
    }
    assert.equal(joints, 21);
    actors.dispose();
    material.dispose();
});

test("有武器的造型登记的炮口在会后坐的炮管部件的前端附近", () => {
    const models = [...Object.entries(STRUCTURES).map(([kind, size]) => [kind, structureModel(kind, size)]), ...UNITS.map((kind) => [kind, unitModel(kind)])];
    let checked = 0;
    for (const [kind, model] of models) {
        const barrels = model.pieces.filter((piece) => piece.motion === "recoil");
        if (barrels.length === 0) {
            continue;
        }
        assert.ok(model.muzzle !== undefined, `${kind} 有炮管但没有登记炮口`);
        const box = new Box3();
        for (const piece of barrels) {
            piece.geometry.computeBoundingBox();
            box.union(piece.geometry.boundingBox);
        }
        const [reach, height] = model.muzzle;
        assert.ok(Math.abs(box.max.x - reach) < MUZZLE_REACH, `${kind} 的炮管前端在 ${box.max.x.toFixed(2)}，炮口登记在 ${reach}`);
        assert.ok(height >= box.min.y - MUZZLE_HEIGHT && height <= box.max.y + MUZZLE_HEIGHT, `${kind} 的炮口高 ${height}，炮管在 ${box.min.y.toFixed(2)} 到 ${box.max.y.toFixed(2)}`);
        checked += 1;
    }
    assert.ok(checked >= 5, `检查了 ${checked} 种有炮管的造型`);
});

test("空载和零蓄能时省略填充网格，混合载量、扩容与下一帧的实例位置和颜色一致", () => {
    const mat = new MeshBasicMaterial();
    const actors = new Actors(new Object3D(), { body: mat, team: mat, light: mat }, true);
    for (const kind of ["truck", "depot", "outpost"]) {
        const pool = actors.pool(kind, () => kind === "truck" ? unitModel(kind) : structureModel(kind, STRUCTURES[kind]), 1);
        const index = pool.model.pieces.findIndex(piece => piece.motion === "fill");
        assert.ok(index >= 0);
        for (const values of [[0, 0.5, 0, 0.25, 1], [0, 0], [1], []]) {
            actors.begin();
            values.forEach((fill, slot) => {
                const tint = [slot / 8, 1, 1];
                pool.add({ ...pose(), x: slot, fill }, { body: tint, team: tint, light: tint, burn: slot % 2 });
            });
            actors.commit();
            const mesh = pool.meshes[index];
            const active = values.flatMap((fill, slot) => fill > 0 ? [slot] : []);
            assert.equal(mesh.count, active.length, kind);
            assert.equal(mesh.visible, active.length > 0);
            assert.equal(pool.meshes[0].count, values.length);
            active.forEach((slot, i) => {
                const transform = new Matrix4();
                mesh.getMatrixAt(i, transform);
                assert.equal(transform.elements[12], slot);
                assert.equal(transform.determinant(), values[slot]);
                assert.equal(mesh.instanceColor.getX(i), slot / 8);
            });
            const burnt = pool.meshes[0].geometry.getAttribute("burnt");
            values.forEach((_, slot) => assert.equal(burnt.getX(slot), slot % 2, "烧焦只标在自己那一格"));
        }
    }
    actors.dispose();
    mat.dispose();
});

test("全部单位两档、背负物和全部建筑的顶点、材质、法线与实例变换有效", () => {
    const mat = new MeshBasicMaterial();
    const actors = new Actors(new Object3D(), { body: mat, team: mat, light: mat }, true);
    const check = (name, create) => {
        const pool = actors.pool(name, create, 1);
        assert.ok(pool.model.pieces.length > 0, name);
        actors.begin();
        for (const fill of [0, 0.5, 1]) pool.add({ ...pose(), x: 5, z: 17, gait: 0.77, fill, travel: 5.6, yaw: 0.74, stride: 2.85 }, TINTS);
        actors.commit();
        for (const [i, piece] of pool.model.pieces.entries()) {
            const mesh = pool.meshes[i];
            const geometry = mesh.geometry;
            assert.ok(geometry.boundingSphere.radius > 0 && geometry.boundingSphere.radius < 20, name);
            const vertices = geometry.getAttribute("position").count;
            for (const attribute of ["position", "normal", "color", "finish"]) {
                const values = geometry.getAttribute(attribute);
                assert.equal(values.count, vertices, name);
                assert.ok(values.array.every(Number.isFinite), name + " " + attribute);
            }
            const normal = geometry.getAttribute("normal");
            const n = new Vector3();
            for (let k = 0; k < vertices; k++) {
                const length = n.fromBufferAttribute(normal, k).length();
                assert.ok(Math.abs(length - 1) < EPSILON, name + " " + piece.motion + " 顶点 " + k + " 法线长度 " + length);
            }
            assert.equal(mesh.count, piece.motion === "fill" ? 2 : 3, name);
            for (let k = 0; k < mesh.count; ++k) {
                const matrix = new Matrix4();
                mesh.getMatrixAt(k, matrix);
                assert.ok(matrix.elements.every(Number.isFinite) && matrix.determinant() > 0, name);
            }
        }
        return pool.model;
    };
    for (const kind of UNITS) {
        const far = check(kind, () => unitModel(kind));
        const near = check(kind + "-detail", () => closeModel(kind));
        assert.equal(far.height, near.height);
        assert.equal(far.anchor, near.anchor);
        const count = model => model.pieces.reduce((sum, p) => sum + p.geometry.getAttribute("position").count, 0);
        assert.ok(count(near) > count(far), kind);
    }
    check("radio", () => fieldKit(true));
    check("bedroll", () => fieldKit(false));
    check("pad", () => pad(3));
    for (const rations of [false, true]) check("salvage:" + rations, () => salvage(rations));
    for (const [kind, size] of Object.entries(STRUCTURES)) {
        const original = check(kind, () => structureModel(kind, size));
        if (PLAIN.has(kind)) assert.equal(siteModel(kind).pieces.length, 0);
        else check("site:" + kind, () => siteModel(kind));
        check("ruin:" + kind, () => fractured(original));
    }
    actors.dispose();
    mat.dispose();
});

test("同一栋建筑的碎块在倒塌中保持尺寸、落地后稳定，倒退重放位置一致", () => {
    const mat = new MeshBasicMaterial();
    const actors = new Actors(new Object3D(), { body: mat, team: mat, light: mat }, true);
    const vertex = new Vector3();
    for (const [kind, size] of Object.entries(STRUCTURES)) {
        const source = actors.pool(kind, () => structureModel(kind, size), 1);
        const pool = actors.pool("r:" + kind, () => fractured(source.model), 1);
        assert.ok(pool.meshes.length >= 3, kind);
        const at = fall => {
            actors.begin();
            pool.add({ ...pose(), sway: 0.513, fall }, TINTS);
            actors.commit();
            return pool.meshes.map((mesh, i) => {
                const matrix = placed(pool, i);
                assert.ok(Math.abs(matrix.determinant() - 1) < EPSILON, kind);
                if (fall >= 1.5) {
                    const p = mesh.geometry.getAttribute("position");
                    let low = Infinity;
                    for (let k = 0; k < p.count; ++k) low = Math.min(low, vertex.fromBufferAttribute(p, k).applyMatrix4(matrix).y);
                    assert.ok(low <= 0.02 && low >= -0.51, kind + " 残骸最低点 " + low);
                }
                return matrix.elements;
            });
        };
        const first = at(0);
        const mid = at(0.53);
        assert.notDeepEqual(first, mid);
        assert.deepEqual(at(1.5), at(2.1));
        assert.deepEqual(at(0.53), mid);
        assert.deepEqual(at(0), first);
    }
    actors.dispose();
    mat.dispose();
});

// 每种颜色的面积；颜色取三位小数。
function areas(model) {
    const total = new Map();
    const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
    for (const { geometry } of model.pieces) {
        const p = geometry.getAttribute("position");
        const color = geometry.getAttribute("color");
        for (let i = 0; i < p.count; i += 3) {
            a.fromBufferAttribute(p, i);
            const area = b.fromBufferAttribute(p, i + 1).sub(a).cross(c.fromBufferAttribute(p, i + 2).sub(a)).length() / 2;
            const key = [color.getX(i), color.getY(i), color.getZ(i)].map((v) => v.toFixed(3)).join();
            total.set(key, (total.get(key) ?? 0) + area);
        }
    }
    return total;
}

test("塔架断开后仍是一根根杆件，厂房断开后露出掏空的内部", () => {
    const [masonry, soot] = ["0.285,0.233,0.188", "0.045,0.039,0.035"];
    const tower = areas(fractured(structureModel("relay", 4)));
    assert.ok(tower.get(masonry) > 0 && tower.get(masonry) < 6, `塔架断面共 ${tower.get(masonry)?.toFixed(2)} 平方格，几条腿之间不能连成实心板`);
    const hall = areas(fractured(structureModel("factory", 6)));
    assert.ok(hall.get(soot) > hall.get(masonry), `厂房内壁 ${hall.get(soot)?.toFixed(1)} 平方格，断面 ${hall.get(masonry)?.toFixed(1)}`);
});

test("单兵停步、转头、抬臂和低身时肩肘腕保持连接，双脚支撑且背包随上身移动", () => {
    const material = new MeshBasicMaterial();
    const actors = new Actors(new Object3D(), { body: material, team: material, light: material }, true);
    const gesture = new Gesture();
    const kit = actors.pool("pack", () => fieldKit(true), 1);
    for (const detail of [true, false]) {
        const unit = actors.pool("soldier" + detail, () => infantry(detail), 1);
        const part = (motion, sign) => {
            const i = unit.model.pieces.findIndex(p => p.motion === motion && p.tint === "body" && Math.sign(p.pivot[2]) === sign);
            assert.ok(i >= 0, motion);
            return { i, origin: new Vector3(...unit.model.pieces[i].pivot), matrix: () => placed(unit, i) };
        };
        const chest = part("torso", 0);
        const head = part("head", 0);
        const hands = part("hands", 0);
        const stance = pose();
        stance.gesture = gesture;
        stance.yaw = -0.865;
        stance.rise = 1.05;
        stance.width = 0.934;
        let maxTurn = 0;
        let minLift = Infinity;
        let maxLift = -Infinity;
        let lowest = Infinity;
        let highest = -Infinity;
        for (const sign of [-1, 1]) {
            const { wrist } = sign === 1 ? ARMS.right : ARMS.left;
            const upper = part("shoulder", sign);
            const lower = part("elbow", sign);
            const foot = part("foot", sign);
            for (let sample = 0; sample < 768; sample++) {
                const time = sample / 30;
                const gait = sample < 384 ? 0 : Math.min(1, (sample - 384) / 66);
                const brace = Math.max(0, Math.sin(3.19 * time));
                const focus = Math.max(0, Math.cos(2.27 * time));
                gesture.update(1471, time, gait, focus, brace);
                stance.stride = time * 14.5;
                stance.gait = gait;
                stance.sway = Math.sin(time * 1.69);
                actors.begin();
                unit.add(stance, TINTS);
                kit.add(stance, TINTS);
                actors.commit();
                const poseAt = part => part.origin.clone().applyMatrix4(part.matrix());
                for (const [from, to] of [[chest, head], [chest, upper], [upper, lower]]) {
                    const error = poseAt(to).distanceTo(to.origin.clone().applyMatrix4(from.matrix()));
                    assert.ok(error < EPSILON, "关节间距 " + error);
                }
                const hand = new Vector3(...wrist).applyMatrix4(hands.matrix());
                const elbow = new Vector3(...wrist).applyMatrix4(lower.matrix());
                assert.ok(elbow.distanceTo(hand) < EPSILON, "腕关节间距 " + elbow.distanceTo(hand));
                const local = hand.applyMatrix4(chest.matrix().invert());
                assert.ok(local.x > 0.113, "腕关节进入躯干 " + local.x);
                assert.deepEqual(chest.matrix().elements, placed(kit, 0).elements);
                if (gait > 0) continue;
                const sole = new Vector3(0, 0, foot.origin.z).applyMatrix4(foot.matrix());
                assert.ok(Math.abs(sole.y) < EPSILON);
                const level = poseAt(head).y;
                lowest = Math.min(lowest, level);
                highest = Math.max(highest, level);
                maxTurn = Math.max(maxTurn, Math.abs(gesture.look));
                minLift = Math.min(minLift, local.y);
                maxLift = Math.max(maxLift, local.y);
            }
        }
        assert.ok(maxTurn > 0.4 && highest - lowest > 0.08 && maxLift - minLift > 0.05);
    }
    actors.dispose();
    material.dispose();
});
