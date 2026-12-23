import assert from "node:assert/strict";
import { DoubleSide, InstancedMesh, Matrix4, MeshBasicMaterial, PerspectiveCamera, Raycaster } from "three";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { distDir, recordMatch, removeDir, requireDist, tempDir } from "./support.mjs";

requireDist();
const load = (name) => import(pathToFileURL(join(distDir, name)).href);
const { Engine } = await load("wasm.js");
const { parseScene } = await load("scene.js");
const { groundAt, heightsOf, LEVEL, SUMMIT } = await load("scene3d/heights.js");
const { place, Clearance } = await load("scene3d/rig.js");
const { plant } = await load("scene3d/flora.js");
const { carve } = await load("scene3d/cliffs.js");
const { outerHeight } = await load("scene3d/environment.js");

const dir = tempDir("heights");
after(() => removeDir(dir));
const wasm = readFileSync(join(distDir, "snw_viewer.wasm"));
const shapes = (name) => JSON.parse(readFileSync(join(distDir, "models", name + ".json"), "utf8"));
const MATCHES = [
    { players: ["t00_dummy", "t00_dummy"], seed: 7 },
    { players: ["t00_dummy", "t00_dummy"], seed: 11 },
    { players: ["t00_dummy", "t00_dummy", "t00_dummy", "t00_dummy"], seed: 5 },
];
const EPSILON = 1e-4;

async function sceneOf(match) {
    const path = recordMatch(dir, { ...match, maxMinutes: 1 });
    const engine = await Engine.load(wasm);
    const opened = engine.open(new Uint8Array(readFileSync(path)));
    assert.ok(opened.ok, opened.ok ? "" : opened.error);
    return parseScene(opened.scene);
}

const scenes = await Promise.all(MATCHES.map(sceneOf));

test("在边缘旋转低机位时，电影镜头高于外围地形，近处山脊不遮住中心视线", () => {
    const camera = new PerspectiveCamera();
    for (const scene of scenes) {
        const heights = heightsOf(scene);
        const side = heights.side;
        const cell = scene.map.cell;
        for (const x of [0, 5, side - 5, side]) {
            for (const z of [0, 5, side / 2, side - 5, side]) {
                for (const span of [4.5, 7.25, 10.5, 20, 29, 48, 64, 85, 145]) {
                    for (let turn = 0; turn < 16; turn += 1) {
                        const lens = { cinematic: true, bearing: Math.PI * turn / 8, elevation: Math.PI / 36, rise: 0 };
                        const { focus } = place(camera, { x: x * cell, y: z * cell, span: span * cell }, cell, { width: 1920, height: 1080 }, heights, lens, undefined, 0);
                        const eye = camera.position;
                        for (const t of [0.6, 0.8, 1]) {
                            const px = x + (eye.x - x) * t;
                            const pz = z + (eye.z - z) * t;
                            const h = px < 0 || pz < 0 || px > side || pz > side ? outerHeight(heights, px, pz) : groundAt(heights, px, pz);
                            assert.ok(focus.y + (eye.y - focus.y) * t > h, `焦点 (${x}, ${z})，范围 ${span}，方位 ${turn}/16`);
                        }
                    }
                }
            }
        }
    }
});

test("河从地图角上流出去时，地图外接着一条河道，两侧是岸，不是一整片水面", () => {
    const [scene] = scenes;
    const { side, terrain_names: names } = scene.map;
    const terrain = scene.terrain.map((_, cell) => names.indexOf(Math.abs((cell % side) + Math.floor(cell / side) - side + 1) <= 3 ? "river" : "plain"));
    const heights = heightsOf({ ...scene, terrain });
    // 从西南角往外走 out 格，再往河道一侧偏 aside 格。
    const outside = (out, aside) => outerHeight(heights, (-out - aside) * Math.SQRT1_2, side + (out - aside) * Math.SQRT1_2);
    // 河道出图以后左右摆动，沿垂直河道的一条线找水。
    for (let out = 1; out <= 50; out += 1) {
        const across = Array.from({ length: 53 }, (_, k) => outside(out, (k - 26) / 2));
        assert.ok(across.some((height) => height < LEVEL.water), `离开地图 ${out} 格，河道断了`);
        assert.ok(across.filter((height) => height < LEVEL.water).length <= 24, `离开地图 ${out} 格，河道散成了一整片水面`);
    }
    for (let out = 14; out <= 50; out += 1) {
        for (const aside of [-22, 22]) assert.ok(outside(out, aside) > LEVEL.water, `离开地图 ${out} 格，河道一侧 ${aside} 格还是水`);
    }
});

test("电影镜头避开近处树冠和山石，切换实例可见范围后仍能恢复原镜头", () => {
    const scene = scenes[0];
    const heights = heightsOf(scene);
    const cell = scene.map.cell;
    const camera = new PerspectiveCamera();
    const lens = { cinematic: true, bearing: 0, elevation: Math.PI / 36, rise: 0 };
    const view = { x: 0, y: 0, span: cell * 7.25 };
    const move = clearance => place(camera, view, cell, { width: 1920, height: 1080 }, heights, lens, clearance, 0);
    const ray = new Raycaster();
    const visible = (mesh, shot) => {
        ray.set(camera.position, shot.focus.clone().sub(camera.position).normalize());
        ray.far = shot.distance;
        return ray.intersectObject(mesh, false).length === 0;
    };
    const location = heights.cells.findIndex((value, i) => {
        const x = i % heights.side;
        const y = Math.floor(i / heights.side);
        if (value !== 0 || x < 8 || y < 8 || x + 8 >= heights.side || y + 8 >= heights.side) return false;
        view.x = (x + 0.5) * cell;
        view.y = (y + 0.5) * cell;
        return Math.abs(move(undefined).pitch - lens.elevation) < EPSILON;
    });
    assert.ok(location >= 0);
    const material = new MeshBasicMaterial({ side: DoubleSide });
    const { needles, leaves } = shapes("flora");
    for (const geometry of [plant(needles.spruce, false), plant(leaves.oak, false), carve(shapes("rocks").stones[0].near)]) {
        const mesh = new InstancedMesh(geometry, material, 1);
        const first = move(undefined);
        const matrix = new Matrix4().makeScale(1.3, 1.3, 1.3);
        matrix.setPosition(first.focus.x, first.focus.y + 0.3, first.focus.z + 4.75);
        mesh.setMatrixAt(0, matrix);
        assert.equal(visible(mesh, first), false);
        const clearance = new Clearance(heights.side, 8, [mesh]);
        const clear = move(clearance);
        assert.ok(clear.pitch > first.pitch);
        assert.equal(visible(mesh, clear), true);
        mesh.count = 0;
        assert.deepEqual(move(clearance), clear);
        mesh.dispose();
        geometry.dispose();
    }
    material.dispose();
});

function terrainOf(scene) {
    const wall = scene.map.terrain_names.indexOf("wall");
    const river = scene.map.terrain_names.indexOf("river");
    const side = scene.map.side;
    const { high, cliff, ramp, ford } = scene.relief;
    const walkable = (cell) => scene.terrain[cell] !== wall && scene.terrain[cell] !== river;
    const center = (cell) => heightsOf(scene).cells[cell];
    return { side, wall, river, high, cliff, ramp, ford, walkable, center };
}

function eachNeighbor(side, cell, visit) {
    const i = cell % side;
    const j = (cell - i) / side;
    for (let nj = Math.max(j - 1, 0); nj <= Math.min(j + 1, side - 1); nj += 1) {
        for (let ni = Math.max(i - 1, 0); ni <= Math.min(i + 1, side - 1); ni += 1) {
            if (ni !== i || nj !== j) {
                visit(nj * side + ni);
            }
        }
    }
}

test("格子中心的高度：台地 3、低地 0、河谷 −0.9、浅滩 −0.5，断崖在 2.1 到 4.9，山体从平地升起、不高过 SUMMIT，坡道在 0 到 3", () => {
    const counts = { 台地: 0, 低地: 0, 河谷: 0, 浅滩: 0, 断崖: 0, 山体: 0, 山坡: 0, 坡道: 0 };
    for (const scene of scenes) {
        const { side, wall, river, high, cliff, ramp, ford, walkable, center } = terrainOf(scene);
        for (let cell = 0; cell < side * side; cell += 1) {
            const height = center(cell);
            const where = `${scene.map.label} 格子 (${cell % side}, ${Math.floor(cell / side)})`;
            if (scene.terrain[cell] === wall) {
                if (cliff[cell] === 1) {
                    assert.ok(height >= 2.1 && height <= 4.9, `${where} 断崖高 ${height}`);
                    counts.断崖 += 1;
                } else {
                    assert.ok(height >= -EPSILON && height < SUMMIT, `${where} 山体高 ${height}`);
                    counts.山体 += 1;
                    if (height > 1.5) counts.山坡 += 1;
                }
            } else if (scene.terrain[cell] === river) {
                assert.ok(Math.abs(height + 0.9) < EPSILON, `${where} 河谷高 ${height}`);
                counts.河谷 += 1;
            } else if (ford[cell] === 1) {
                assert.ok(Math.abs(height + 0.5) < EPSILON, `${where} 浅滩高 ${height}`);
                counts.浅滩 += 1;
            } else if (ramp[cell] === 1) {
                assert.ok(height >= -EPSILON && height <= 3 + EPSILON, `${where} 坡道高 ${height}`);
                counts.坡道 += 1;
            } else if (high[cell] === 1) {
                assert.ok(Math.abs(height - 3) < EPSILON, `${where} 台地高 ${height}`);
                counts.台地 += 1;
            } else {
                assert.ok(walkable(cell) && Math.abs(height) < EPSILON, `${where} 低地高 ${height}`);
                counts.低地 += 1;
            }
        }
    }
    for (const [name, count] of Object.entries(counts)) {
        assert.ok(count > 0, `几张地图里有${name}格子`);
    }
    assert.ok(counts.山坡 > 0.25 * counts.山体, "山体大半不能是平的");
});

test("每个台地都有一条沿 8 邻能走格子从低地走上台地的路，相邻两格中心的高度差不超过 1 格", () => {
    for (const scene of scenes) {
        const { side, high, ramp, ford, walkable, center } = terrainOf(scene);
        const reached = new Uint8Array(side * side);
        let frontier = [];
        for (let cell = 0; cell < side * side; cell += 1) {
            if (walkable(cell) && high[cell] === 0 && ramp[cell] === 0 && ford[cell] === 0) {
                reached[cell] = 1;
                frontier.push(cell);
            }
        }
        while (frontier.length > 0) {
            const next = [];
            for (const cell of frontier) {
                eachNeighbor(side, cell, (near) => {
                    if (reached[near] === 0 && walkable(near) && Math.abs(center(near) - center(cell)) <= 1 + EPSILON) {
                        reached[near] = 1;
                        next.push(near);
                    }
                });
            }
            frontier = next;
        }
        const plateau = new Int32Array(side * side).fill(-1);
        let plateaus = 0;
        for (let start = 0; start < side * side; start += 1) {
            if (high[start] === 0 || !walkable(start) || plateau[start] >= 0) {
                continue;
            }
            const cells = [start];
            plateau[start] = plateaus;
            for (let at = 0; at < cells.length; at += 1) {
                eachNeighbor(side, cells[at], (near) => {
                    if (high[near] === 1 && walkable(near) && plateau[near] < 0) {
                        plateau[near] = plateaus;
                        cells.push(near);
                    }
                });
            }
            assert.ok(
                cells.some((cell) => reached[cell] === 1),
                `${scene.map.label} 的台地 ${plateaus + 1}（从格子 (${start % side}, ${Math.floor(start / side)}) 起）走不上去`,
            );
            plateaus += 1;
        }
        assert.ok(plateaus > 0, `${scene.map.label} 里有台地`);
    }
});

test("地面在能走格子中心的高度等于这格的高度；能走格子的 8 邻都是同高的能走格子（不是浅滩）时整格等高", () => {
    for (const scene of scenes) {
        const { side, ford, walkable } = terrainOf(scene);
        const heights = heightsOf(scene);
        let checked = 0;
        for (let cell = 0; cell < side * side; cell += 1) {
            if (!walkable(cell)) {
                continue;
            }
            const i = cell % side;
            const j = (cell - i) / side;
            const level = heights.cells[cell];
            const middle = groundAt(heights, i + 0.5, j + 0.5);
            assert.ok(Math.abs(middle - level) < EPSILON, `${scene.map.label} 格子 (${i}, ${j}) 中心的地面高 ${middle}，这格高 ${level}`);
            let same = ford[cell] === 0;
            eachNeighbor(side, cell, (other) => {
                same &&= walkable(other) && ford[other] === 0 && heights.cells[other] === level;
            });
            if (!same) {
                continue;
            }
            for (let v = 0; v <= 1; v += 0.125) {
                for (let u = 0; u <= 1; u += 0.125) {
                    const height = groundAt(heights, i + u, j + v);
                    assert.ok(Math.abs(height - level) < EPSILON, `${scene.map.label} 格子 (${i}, ${j}) 的 (${u}, ${v}) 处高 ${height}，这格高 ${level}`);
                }
            }
            checked += 1;
        }
        assert.ok(checked > side * side * 0.3, `${scene.map.label} 检查了 ${checked} 个平地格`);
    }
});
