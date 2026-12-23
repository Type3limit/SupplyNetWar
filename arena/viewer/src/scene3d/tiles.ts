import { Box3, DynamicDrawUsage, Frustum, Matrix4, Vector3, type PerspectiveCamera, type BufferAttribute, type BufferGeometry, InstancedMesh, InstancedBufferAttribute, type Mesh } from "three";

import { SUN } from "./ground.js";

const BLOCK = 32;

type Buffer = Float32Array | Uint32Array;

interface Stream {
    target: BufferAttribute;
    far: BufferAttribute | null;
    source: Buffer;
    stride: number;
}

interface Tile {
    box: Box3;
    visible: Box3;
    level: number;
    offset: number;
    count: number;
}

function stream(target: BufferAttribute, stride: number, far: BufferAttribute | null): Stream {
    const source = target.array.slice() as Buffer;
    target.setUsage(DynamicDrawUsage);
    far?.setUsage(DynamicDrawUsage);
    return { target, far, source, stride };
}

// Why: 共用整张网格的法线和顶点，只在镜头跨过分块边界时改写可见索引和实例，阴影与主画面用同一份缓冲。
class Tiles {
    private readonly bins: Tile[] = [];

    constructor(
        private readonly mesh: Mesh,
        private readonly streams: Stream[],
        count: number,
        point: (i: number) => number,
        positions: ArrayLike<number>,
        private readonly reach: number,
        private readonly distant: InstancedMesh | null,
        private readonly minPixels: number,
        private readonly detailRange: number,
    ) {
        const meadow = reach > 0;
        const span = meadow && distant && detailRange < 32 ? 8 : meadow || distant ? 16 : BLOCK;
        const ids = new Uint32Array(count);
        const lookup = new Map<number, number>();
        for (let i = 0; i < count; i += 1) {
            const at = point(i);
            const x = Math.floor(positions[at]! / span);
            const z = Math.floor(positions[at + 2]! / span);
            const key = (x << 16) | (z & 0xffff);
            let id = lookup.get(key);
            if (id === undefined) {
                id = this.bins.length;
                lookup.set(key, id);
                const margin = meadow ? 2 : 0;
                const min = new Vector3(x * span - margin, -2, z * span - margin);
                const max = new Vector3((x + 1) * span + margin, 7, (z + 1) * span + margin);
                const box = new Box3(min, max);
                this.bins.push({ box, visible: box, level: -1, offset: 0, count: 0 });
            }
            ids[i] = id;
            this.bins[id]!.count += 1;
        }
        let offset = 0;
        for (const tile of this.bins) {
            tile.offset = offset;
            offset += tile.count;
            tile.count = 0;
        }
        for (let i = 0; i < count; i += 1) {
            const tile = this.bins[ids[i]!]!;
            const k = tile.offset + tile.count++;
            for (const { target, source, stride } of this.streams) {
                for (let j = 0; j < stride; j += 1) {
                    source[k * stride + j] = target.array[i * stride + j]!;
                }
            }
        }
    }

    private static shadow(box: Box3): Box3 {
        const base = Math.min(-1.5, box.min.y);
        const span = (box.max.y - base) / SUN.y;
        box.min.y = base;
        return box.union(box.clone().translate(new Vector3(-SUN.x * span, 0, -SUN.z * span)));
    }

    static land(mesh: Mesh, outer: boolean): Tiles {
        const index = mesh.geometry.index!;
        const position = mesh.geometry.getAttribute("position").array;
        const triangles = stream(index, 3, null);
        const tiles = new Tiles(mesh, [triangles], index.count / 3, i => index.array[i * 3]! * 3, position, 0, null, 0, 0);

        // 远山网格越远越稀，单个三角形可能跨过多个分块。
        const vertex = new Vector3();
        for (const bin of tiles.bins) {
            bin.box.makeEmpty();
            const end = (bin.offset + bin.count) * 3;
            for (let i = bin.offset * 3; i < end; i += 1) {
                bin.box.expandByPoint(vertex.fromArray(position, triangles.source[i]! * 3));
            }
            if (!outer) Tiles.shadow(bin.box.expandByScalar(0.08));
        }
        return tiles;
    }

    static plants(mesh: InstancedMesh, reach: number, lod: Level | null): Tiles {
        const distant = lod ? new InstancedMesh(lod.geometry, mesh.material, mesh.count) : null;
        if (distant) {
            distant.frustumCulled = false;
            distant.count = 0;
            distant.receiveShadow = mesh.receiveShadow;
            distant.customDepthMaterial = mesh.customDepthMaterial;
            if (mesh.instanceColor) distant.instanceColor = new InstancedBufferAttribute(new Float32Array(mesh.count * 3), 3);
            mesh.parent!.add(distant);
        }
        const streams = [stream(mesh.instanceMatrix, 16, distant?.instanceMatrix ?? null)];
        if (mesh.instanceColor) streams.push(stream(mesh.instanceColor, 3, distant?.instanceColor ?? null));
        const tiles = new Tiles(mesh, streams, mesh.count, i => i * 16 + 12, mesh.instanceMatrix.array,
            reach, distant, lod?.minPixels ?? 0, lod?.range ?? 0);
        if (reach > 0) return tiles;
        mesh.geometry.computeBoundingBox();
        const shape = mesh.geometry.boundingBox!.clone();
        if (distant) {
            distant.geometry.computeBoundingBox();
            shape.union(distant.geometry.boundingBox!);
        }
        const m = new Matrix4();
        const instance = new Box3();
        const transforms = streams[0]!.source;
        for (const bin of tiles.bins) {
            const bound = new Box3();
            for (let i = bin.offset; i < bin.offset + bin.count; i++) {
                m.fromArray(transforms, i * 16);
                bound.union(instance.copy(shape).applyMatrix4(m));
            }
            const wind = 0.38 + 0.11 * (bound.max.y - bound.min.y);
            bin.visible = Tiles.shadow(bound.expandByScalar(wind));
        }
        return tiles;
    }

    update(frustum: Frustum, eye: Vector3, focal: number): void {
        if (this.distant) {
            this.distant.visible = this.mesh.visible;
            this.distant.castShadow = this.mesh.castShadow;
            this.distant.material = this.mesh.material;
        }
        if (!this.mesh.visible) return;
        let changed = false;
        const limit = this.distant ? Math.min(this.detailRange, focal / this.minPixels) : 0;
        const altitude = Math.max(eye.y - 3, 0);
        for (const bin of this.bins) {
            let level = frustum.intersectsBox(bin.visible) ? 1 : 0;
            if (level && (this.distant || this.reach > 0)) {
                const { min, max } = bin.box;
                const dx = Math.max(min.x - eye.x, eye.x - max.x, 0);
                const dz = Math.max(min.z - eye.z, eye.z - max.z, 0);
                const range = dx * dx + dz * dz;
                if (this.reach > 0 && range > this.reach * this.reach) level = 0;
                else if (this.distant && range + altitude * altitude > limit * limit) level = 2;
            }
            if (level !== bin.level) changed = true;
            bin.level = level;
        }
        if (!changed) return;
        let count = 0;
        let farCount = 0;
        for (const bin of this.bins) {
            if (bin.level === 0) continue;
            const near = bin.level === 1;
            const at = near ? count : farCount;
            for (const { target, far, source, stride } of this.streams) {
                (near ? target : far!).array.set(source.subarray(bin.offset * stride, (bin.offset + bin.count) * stride), at * stride);
            }
            if (near) count += bin.count;
            else farCount += bin.count;
        }
        if (this.mesh instanceof InstancedMesh) this.mesh.count = count;
        else this.mesh.geometry.setDrawRange(0, count * 3);
        if (this.distant) this.distant.count = farCount;
        for (const { target, far, stride } of this.streams) {
            if (count) this.upload(target, count * stride);
            if (far && farCount) this.upload(far, farCount * stride);
        }
    }

    private upload(target: BufferAttribute, size: number): void {
        target.clearUpdateRanges();
        target.addUpdateRange(0, size);
        target.needsUpdate = true;
    }
}

interface Level {
    geometry: BufferGeometry;
    minPixels: number;
    range: number;
}

export class LandscapeTiles {
    private readonly groups: Tiles[];
    private readonly frustum = new Frustum();
    private readonly transform = new Matrix4();

    constructor(terrain: Mesh, outer: Mesh) {
        this.groups = [Tiles.land(terrain, false), Tiles.land(outer, true)];
    }

    add(mesh: InstancedMesh, reach: number, lod: Level | null): void {
        this.groups.push(Tiles.plants(mesh, reach, lod));
    }

    update(camera: PerspectiveCamera, focal: number): void {
        this.transform.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        this.frustum.setFromProjectionMatrix(this.transform);
        for (const group of this.groups) group.update(this.frustum, camera.position, focal);
    }
}
