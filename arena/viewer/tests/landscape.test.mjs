import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { Frustum, Matrix4, MeshBasicMaterial, Object3D, PerspectiveCamera, Raycaster, Vector3 } from "three";
import { distDir, recordMatch, removeDir, requireDist, tempDir } from "./support.mjs";

requireDist();
const { Engine } = await import("../dist/wasm.js");
const { parseScene } = await import("../dist/scene.js");
const { decode } = await import("../dist/frame.js");
const { emptyMotion, interpolateUnits } = await import("../dist/interpolate.js");
const { visibleTo } = await import("../dist/renderer.js");
const { GROUND, LEVEL, heightsOf, groundAt, bedAt, submerged } = await import("../dist/scene3d/heights.js");
const { Surface, seasonOf } = await import("../dist/scene3d/surface.js");
const { terrainMesh } = await import("../dist/scene3d/terrain.js");
const { Bridges } = await import("../dist/scene3d/bridges.js");
const { FINISH } = await import("../dist/scene3d/weathering.js");
const { deckLevel, onDeck } = await import("../dist/scene3d/deck.js");
const { hitGround, place } = await import("../dist/scene3d/rig.js");
const { groundUniforms } = await import("../dist/scene3d/ground.js");
const { Foundations } = await import("../dist/scene3d/foundations.js");
const { Screening } = await import("../dist/scene3d/screening.js");
const { settlements, tileSettlements } = await import("../dist/scene3d/settlements.js");
const { LandscapeTiles } = await import("../dist/scene3d/tiles.js");
const { landscape } = await import("../dist/scene3d/environment.js");
const { ramparts } = await import("../dist/scene3d/cliffs.js");
const { homeKey } = await import("../dist/scene3d/rural.js");

const dir = tempDir("landscape");
after(() => removeDir(dir));
const wasm = readFileSync(join(distDir, "snw_viewer.wasm"));

async function game(seed, legacyMap) {
    const filename = recordMatch(dir, { players: ["t00_dummy", "t00_dummy"], seed, maxMinutes: 1, legacyMap });
    const engine = await Engine.load(wasm);
    const result = engine.open(new Uint8Array(readFileSync(filename)));
    assert.ok(result.ok, result.error);
    const scene = parseScene(result.scene);
    const base = heightsOf(scene);
    const surface = new Surface(scene, base);
    return { scene, engine, base, surface };
}

const { scene, engine, base, surface } = await game(2, true);
const { heights } = surface;
const foundations = new Foundations(base.side);
const uniforms = groundUniforms(base.side, surface, foundations.map);
after(() => {
    surface.dispose();
    foundations.map.dispose();
    uniforms.grainMap.value.dispose();
    uniforms.fowMap.value.dispose();
});

test("可破坏的树木和民居仅使用回放实体，每栋民居的门朝着村里的街", async () => {
    const current = await game(2, false);
    const { engine, scene, surface } = current;
    try {
        let state = "running";
        while (state === "running") state = engine.scout(1000);
        assert.equal(state, "done");
        assert.ok(engine.seek(0, 0));
        const [frame] = decode(engine.produce(1).buffer, scene.layout);
        const s = frame.structures;
        const houses = [];
        let trees = 0;
        for (let i = 0; i < s.rows; ++i) {
            const kind = scene.structure_kinds[s.kind[i]];
            if (kind !== "tree" && kind !== "house") continue;
            assert.equal(s.owner[i], 0);
            assert.equal(s.hp[i], scene.rules.structures[kind].hp);
            assert.equal(s.half[i] * 2, scene.rules.structures[kind].size * scene.map.cell);
            if (kind === "tree") trees++;
            else houses.push({ x: s.x[i], y: s.y[i] });
        }
        assert.equal(trees, scene.players.length * scene.rules.map.trees_per_player);
        assert.equal(houses.length, scene.players.length * scene.rules.map.houses_per_player);
        assert.deepEqual(scene.map.houses, houses);
        // 不能砍的树只长在走不过去的山上，不能驻守的房子一栋也不画。
        for (const tree of surface.trees) assert.equal(surface.heights.kinds[Math.floor(tree.z) * surface.heights.side + Math.floor(tree.x)], GROUND.rock);
        for (const lot of surface.rural.lots) assert.ok(!["apartment", "cottage", "house", "barn", "mill", "silo"].includes(lot.site), lot.site);
        const sites = new Set();
        for (const point of houses) {
            const [x, z] = [point.x / scene.map.cell, point.y / scene.map.cell];
            const home = surface.rural.homes.get(homeKey(x, z));
            assert.deepEqual([home.x, home.z], [x, z]);
            assert.ok(surface.distanceToRoad(x + 5.5 * Math.sin(home.yaw), z + 5.5 * Math.cos(home.yaw)) < 2, `(${x}, ${z}) 的民居门前没有路`);
            sites.add(home.site);
        }
        assert.ok(sites.size > 1, "民居不止一种样子");
    } finally {
        surface.dispose();
    }
});

test("秋冬场景由完整地图种子选择，加载相同回放时季节一致", async () => {
    const other = await game(3, true);
    try {
        assert.equal(scene.setup.seed, "0000000000000002");
        assert.equal(other.scene.setup.seed, "0000000000000003");
        assert.equal(surface.season, "winter");
        assert.equal(other.surface.season, "autumn");
        assert.equal(uniforms.winter.value, true);
        assert.equal(seasonOf(scene.setup.seed), surface.season);
        assert.equal(seasonOf("0000000200000002"), "autumn");
    } finally {
        other.surface.dispose();
    }
});

test("旧版有河和无河地图按公开地形生成村落与林地，重复构建保留相同布局、道路和地表", async () => {
    const dry = await game(1, true);
    const copy = new Surface(scene, base);
    try {
        assert.equal(dry.scene.map.ford_cells.length, 0);
        assert.equal(dry.surface.bridges.length, 0);
        for (const land of [surface, dry.surface]) {
            assert.ok(land.trees.some(tree => tree.broad) && land.trees.some(tree => !tree.broad));
            assert.ok(land.rural.lots.some(l => l.site === "mill" || l.site === "silo"));
            assert.ok(land.rural.lots.some(l => l.site === "cottage" || l.site === "house"));
            assert.ok(land.rural.mask.some((value, k) => k % 4 === 1 && value > 200));
            for (const tree of land.trees) {
                const k = Math.floor(tree.z) * land.heights.side + Math.floor(tree.x);
                if (land.heights.kinds[k] === GROUND.rock) continue;
                assert.equal(land.heights.kinds[k], GROUND.low);
                assert.ok(land.distanceToRoad(tree.x, tree.z) >= 1.92);
                assert.equal(land.rural.reserved[k], 0);
            }
            for (const lot of land.rural.lots) {
                const index = Math.floor(lot.z) * land.heights.side + Math.floor(lot.x);
                assert.equal(land.heights.kinds[index], GROUND.low);
                assert.equal(onDeck(land.bridges, lot.x, lot.z), undefined);
            }
        }
        assert.deepEqual(copy.bridges, surface.bridges);
        assert.deepEqual(copy.rural, surface.rural);
        assert.deepEqual(copy.roads.image.data, surface.roads.image.data);
        assert.deepEqual(copy.trees, surface.trees);
        assert.deepEqual(copy.heights.samples, heights.samples);
    } finally {
        dry.surface.dispose();
        copy.dispose();
    }
});

test("桥梁中线仅经过低地和浅滩，桥面几何、拾取和单位高度一致，保留可涉水的浅滩", () => {
    const parent = new Object3D();
    const built = new Bridges(parent, uniforms, undefined);
    for (const b of surface.bridges) built.show(b, false);
    const deck = parent.children;
    const ray = new Raycaster();
    const origin = new Vector3();
    const down = new Vector3(0, -1, 0);
    assert.ok(deck.length > 0);
    for (const [index, mesh] of deck.entries()) {
        mesh.updateMatrixWorld(true);
        const b = surface.bridges[index];
        const finish = mesh.geometry.getAttribute("finish");
        for (let i = -40; i <= 40; i++) {
            const u = b.half * i / 40;
            const x = b.x + u * b.dx;
            const z = b.z + u * b.dz;
            const k = Math.floor(z) * base.side + Math.floor(x);
            const type = base.kinds[k];
            assert.ok(type === GROUND.ford || type === GROUND.low);
            if (i === 0) assert.equal(type, GROUND.ford);
            if (Math.abs(i) === 40) {
                assert.equal(type, GROUND.low);
                continue;
            }
            const y = deckLevel(b, u);
            origin.set(x, 14, z);
            ray.set(origin, down);
            const hit = ray.intersectObject(mesh).find(p => finish.getZ(p.face.a) === FINISH.deck && p.face.normal.y > 0.9);
            assert.ok(hit, "中线上缺少桥面");
            assert.ok(Math.abs(hit.point.y - y) < 1e-5);
            assert.ok(Math.abs(hitGround(heights, origin, down).y - y) < 0.0002);
            assert.ok(Math.abs(groundAt(heights, x, z) - y) < 1e-5);
            assert.equal(submerged(heights, x, z), false);
            assert.equal(bedAt(heights, x, z), groundAt(base, x, z));
        }
        mesh.geometry.dispose();
    }
    assert.ok(scene.map.ford_cells.some(k => {
        const x = k % base.side + 0.5;
        const z = Math.floor(k / base.side) + 0.5;
        return groundAt(heights, x, z) === LEVEL.ford && submerged(heights, x, z);
    }));
    deck[0].material.dispose();
    deck[0].customDepthMaterial.dispose();
});

test("渲染地貌沿用原有地形网格，山丘与道路采样落在网格三角面上，村落远近切换后能复原", () => {
    const material = new MeshBasicMaterial();
    const original = terrainMesh(scene, base, material);
    const land = terrainMesh(scene, heights, material);
    const outer = landscape(heights, material);
    const group = new Object3D();
    const houses = settlements(heights, surface, uniforms, undefined);
    group.add(...houses.values());
    const tiles = new LandscapeTiles(land, outer);
    tileSettlements(tiles, houses);
    try {
        assert.equal(heightsOf(scene), base);
        assert.notEqual(heights.samples, base.samples);
        assert.deepEqual(land.geometry.index.array, original.geometry.index.array);
        const points = land.geometry.getAttribute("position");
        const indices = land.geometry.index;
        const point = new Vector3();
        const vertex = new Vector3();
        let hills = 0;
        for (let i = 0; i < indices.count; i += 33) {
            point.set(0, 0, 0);
            for (let j = 0; j < 3; j++) point.add(vertex.fromBufferAttribute(points, indices.getX(i + j)));
            point.multiplyScalar(1 / 3);
            const { x, y, z } = point;
            assert.ok(Math.abs(bedAt(heights, x, z) - y) < 0.00003);
            if (bedAt(base, x, z) === 0 && y > 0.25) hills++;
        }
        assert.ok(hills > 0);
        const mill = surface.rural.lots.find(lot => lot.site === "mill");
        const camera = new PerspectiveCamera();
        const move = span => {
            const view = { x: mill.x * scene.map.cell, y: mill.z * scene.map.cell, span: span * scene.map.cell };
            place(camera, view, scene.map.cell, { width: 1280, height: 720 }, heights,
                { cinematic: false, bearing: 0, elevation: 0.4, rise: 0 }, undefined, 0);
            tiles.update(camera, 1255);
            return group.children.map(mesh => mesh.instanceMatrix.array.slice(0, mesh.count * 16));
        };
        const close = move(17);
        assert.ok(houses.get("mill").count > 0);
        move(base.side * 2);
        assert.equal(houses.get("mill").count, 0);
        assert.ok(group.children.some(mesh => mesh.count > 0 && mesh.customDepthMaterial));
        assert.deepEqual(move(17), close);
    } finally {
        for (const mesh of group.children) {
            mesh.dispose();
            mesh.geometry.dispose();
            mesh.customDepthMaterial.dispose();
            mesh.material.dispose();
        }
        for (const mesh of [land, original, outer]) mesh.geometry.dispose();
        material.dispose();
    }
});

test("地形按分块裁剪后，从各个方向看过去，画面里的三角面一个不少", () => {
    const material = new MeshBasicMaterial();
    const land = terrainMesh(scene, heights, material);
    const outer = landscape(heights, material);
    const { index } = land.geometry;
    const points = land.geometry.getAttribute("position");
    const whole = index.array.slice();
    const tiles = new LandscapeTiles(land, outer);
    const camera = new PerspectiveCamera();
    const frustum = new Frustum();
    const corner = new Vector3();
    const center = new Vector3();
    const cell = scene.map.cell;
    const key = (indices, i) => indices[i] * points.count + indices[i + 1];
    try {
        // 焦点逐格扫过一整块（32 格），总有几次画面边上只露出某一块的一小条。
        for (let step = 0; step < 32; step++) {
            const [x, z] = [84 + step, 100 + step];
            for (const bearing of [0, 1.5, 3]) {
                place(camera, { x: x * cell, y: z * cell, span: 24 * cell }, cell, { width: 1280, height: 720 }, heights, { cinematic: true, bearing, elevation: 0.9, rise: 0 }, undefined, 0);
                tiles.update(camera, 1255);
                frustum.setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
                const drawn = new Set();
                for (let i = 0; i < land.geometry.drawRange.count; i += 3) drawn.add(key(index.array, i));
                assert.ok(drawn.size < whole.length / 6, "大部分地形在画面外，应当被裁掉");
                let missing = 0;
                for (let i = 0; i < whole.length; i += 3) {
                    center.set(0, 0, 0);
                    for (let j = 0; j < 3; j++) center.add(corner.fromBufferAttribute(points, whole[i + j]));
                    if (frustum.containsPoint(center.divideScalar(3)) && !drawn.has(key(whole, i))) missing++;
                }
                assert.equal(missing, 0, `焦点 (${x}, ${z})，方位 ${bearing}`);
            }
        }
    } finally {
        land.geometry.dispose();
        outer.geometry.dispose();
        material.dispose();
    }
});

test("崖壁上岩块开口的边埋在山体里，岩墙再窄也不悬在外面", () => {
    const { crags } = JSON.parse(readFileSync(join(distDir, "models/rocks.json"), "utf8"));
    const middle = new Vector3();
    let bare = 0;
    let total = 0;
    ramparts(heights, crags.length).forEach((places, shape) => {
        const { position, index } = crags[shape].near;
        // 只属于一个三角形的边就是开口；贴图接缝两边的顶点位置相同，按位置认。
        const edges = new Map();
        for (let i = 0; i < index.length; i += 3) {
            for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
                const ends = [index[i + a], index[i + b]].map(k => position.slice(3 * k, 3 * k + 3));
                const key = ends.map(String).sort().join(" ");
                edges.set(key, edges.has(key) ? undefined : ends.map(p => new Vector3(...p)));
            }
        }
        for (const ends of edges.values()) {
            if (ends === undefined) continue;
            for (const matrix of places) {
                middle.addVectors(...ends).multiplyScalar(0.5).applyMatrix4(matrix);
                total++;
                if (middle.y > groundAt(heights, middle.x, middle.z) + 0.06) bare++;
            }
        }
    });
    assert.ok(total > 5000, `只有 ${total} 条开口边`);
    assert.ok(bare / total < 0.15, `${bare}/${total} 条开口边露在地面以上`);
});

test("切换视角时隐藏建筑不触发景物淡出，同一画面不会重复上传遮挡贴图", () => {
    let state = "running";
    while (state === "running") state = engine.scout(1000);
    assert.equal(state, "done");
    const view = perspective => {
        assert.ok(engine.seek(0, perspective));
        const [next] = decode(engine.produce(1).buffer, scene.layout);
        const units = interpolateUnits(undefined, next, 1, emptyMotion());
        return { scene, next, units, perspective };
    };
    const all = view(0);
    const player = view(1);
    const screen = new Screening(base.side);
    const camera = new PerspectiveCamera();
    const focus = new Vector3(base.side / 2, 0, base.side / 2);
    const s = all.next.structures;
    const hidden = [];
    for (let i = 0; i < s.rows; i++) {
        if (visibleTo(s.seen[i], s.owner[i], scene, 1)) continue;
        const x = s.x[i] / scene.map.cell;
        const z = s.y[i] / scene.map.cell;
        screen.add(x, z, 0.55, 2.6, false);
        hidden.push(Math.floor(z) * base.side + Math.floor(x));
    }
    try {
        assert.ok(hidden.length > 0);
        const { texture } = screen;
        const read = frame => {
            screen.update(frame, camera, focus, false);
            return hidden.map(k => texture.image.data[k]);
        };
        assert.ok(read(all).every(value => value === 255));
        const first = texture.version;
        assert.ok(read(all).every(value => value === 255));
        assert.equal(texture.version, first);
        assert.ok(read(player).every(value => value === 0));
        assert.ok(texture.version > first);
        assert.ok(read(all).every(value => value === 255));
    } finally {
        screen.texture.dispose();
    }
});
