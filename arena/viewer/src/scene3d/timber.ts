import { Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, Quaternion, Vector3, type BufferGeometry, type Object3D } from "three";
import { foliageTint, species, type Forest } from "./flora.js";
import type { GroundUniforms } from "./ground.js";
import { groundAt, hash, type Heights } from "./heights.js";
import { ease } from "./motion.js";
import type { Puffs } from "./sprites.js";
import { POWDER } from "./trails.js";

const up = new Vector3(0, 1, 0);

function batch(world: Object3D, source: InstancedMesh, shape: BufferGeometry, capacity: number): InstancedMesh {
    const mesh = new InstancedMesh(shape, source.material, capacity);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(DynamicDrawUsage);
    mesh.customDepthMaterial = source.customDepthMaterial;
    mesh.receiveShadow = true;
    world.add(mesh);
    return mesh;
}

export class Timber {
    private readonly batches: InstancedMesh[];
    private readonly pose = new Matrix4();
    private readonly turn = new Quaternion();
    private readonly tilt = new Quaternion();
    private readonly position = new Vector3();
    private readonly axis = new Vector3();
    private readonly size = new Vector3();
    private readonly tone = new Color();

    constructor(world: Object3D, forest: Forest, private readonly winter: boolean, capacity: number) {
        this.batches = forest.stands.flatMap(({ mesh, distant }) => [
            batch(world, mesh, mesh.geometry, capacity),
            batch(world, mesh, distant, capacity),
        ]);
    }

    begin(shadows: boolean): void {
        for (const mesh of this.batches) {
            mesh.count = 0;
            mesh.castShadow = shadows;
        }
    }

    add(id: number, x: number, y: number, z: number, pixels: number, fade: number, fall: number, heights: Heights): boolean {
        const broad = hash(id, 864) > 0.69;
        const mesh = this.batches[2 * species(broad, hash(id, 868), 1) + (pixels < 19 ? 1 : 0)]!;
        if (mesh.count === mesh.instanceMatrix.count) return false;
        const width = 0.96 + 0.31 * hash(id, 861);
        const height = width * (0.94 + 0.19 * hash(id, 862));
        this.position.set(x, y, z);
        this.turn.setFromAxisAngle(up, hash(id, 865) * 2 * Math.PI);
        this.size.set(width, height, width);
        if (fall > 0) this.topple(heights, id, fall);
        this.pose.compose(this.position, this.turn, this.size);
        foliageTint(this.tone, broad, hash(id, 863), this.winter).multiplyScalar(fade);
        mesh.setMatrixAt(mesh.count, this.pose);
        mesh.setColorAt(mesh.count++, this.tone);
        return true;
    }

    private topple(heights: Heights, id: number, t: number): void {
        const { x, y, z } = this.position;
        const a = hash(id, 866) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const length = 2.28 * this.size.y;
        const reach = 0.63 * length;
        const rise = groundAt(heights, x + reach * c, z + reach * s) - y;
        const tilt = Math.PI / 2 - Math.atan2(0.31 + rise, reach);
        const hit = 0.63 + 0.24 * hash(id, 867);
        const dt = Math.max(0, t - hit);
        const angle = tilt * Math.min(1, (t / hit) ** 2.17) - 0.119 * Math.abs(Math.sin(dt * 12)) * Math.exp(-4.8 * dt);
        this.turn.premultiply(this.tilt.setFromAxisAngle(this.axis.set(-s, 0, c), angle));
        this.position.y += 0.121 * ease(t / hit) - 1.43 * ease((t - 5.9) / 1.32);
    }

    commit(uniforms: GroundUniforms, puffs: Puffs): void {
        for (let i = 0; i < this.batches.length; i++) {
            const mesh = this.batches[i]!;
            mesh.visible = mesh.count > 0;
            if (!mesh.visible) continue;
            for (const buffer of [mesh.instanceMatrix, mesh.instanceColor!]) {
                buffer.clearUpdateRanges();
                buffer.addUpdateRange(0, mesh.count * buffer.itemSize);
                buffer.needsUpdate = true;
            }
            if (mesh.material === this.batches[0]!.material && i % 2 === 0 && uniforms.winter.value && uniforms.gustCount.value) this.shed(mesh, uniforms, puffs);
        }
    }

    private shed(mesh: InstancedMesh, uniforms: GroundUniforms, puffs: Puffs): void {
        for (let i = 0; i < mesh.count; i++) {
            mesh.getMatrixAt(i, this.pose);
            const m = this.pose.elements;
            const x = m[12];
            const z = m[14];
            for (let j = 0; j < uniforms.gustCount.value; j++) {
                const wave = uniforms.gusts.value[j]!;
                const dx = x - wave.x;
                const dz = z - wave.y;
                const d = Math.hypot(dx, dz);
                const r = d / wave.z;
                if (r > 3.12) continue;
                const t = wave.w - r * 0.146;
                const force = ease((3.12 - r) / 2.64);
                for (let k = 0; k < 8; k++) {
                    const seed = hash(Math.floor(x) + k, Math.floor(z));
                    const age = t - 0.21 * seed;
                    if (age <= 0 || age >= 0.84) continue;
                    const drift = age * force * 1.85 / Math.max(d, 0.15);
                    const a = k * 2.4 + seed;
                    const h = (0.67 + 1.4 * seed) * m[5] - 3.75 * age * age;
                    const opacity = ease(age * 11) * ease((0.84 - age) * 2.2) * ease(h * 3);
                    if (opacity <= 0) continue;
                    puffs.add(x + 0.52 * Math.cos(a) + dx * drift, m[13] + h, z + 0.52 * Math.sin(a) + dz * drift,
                        0.193 + 0.51 * age, POWDER, 0.62 * force * opacity, seed, age, 0, h);
                }
            }
        }
    }
}

