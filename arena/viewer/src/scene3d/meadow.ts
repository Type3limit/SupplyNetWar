import { Float32BufferAttribute, InstancedBufferAttribute, InstancedMesh, type BufferGeometry, type Material, type Matrix4 } from "three";
import { hash } from "./heights.js";
import { Builder, linear, shade, type Rgb } from "./kit.js";

export class Stems extends Builder {
    private readonly roots: number[] = [];

    anchor(x: number, z: number): void {
        while (this.roots.length < this.vertexCount * 2) this.roots.push(x, z);
    }

    override build(): BufferGeometry {
        if (this.roots.length !== this.vertexCount * 2) throw new Error("植被顶点缺少茎秆根部坐标");
        return super.build().setAttribute("stemRoot", new Float32BufferAttribute(this.roots, 2));
    }
}

export interface Clump {
    matrix: Matrix4;
    color: Rgb;
}

export function meadow(geometry: BufferGeometry, material: Material, instances: Clump[]): InstancedMesh {
    const capacity = Math.max(instances.length, 1);
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.count = instances.length;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    instances.forEach(({ matrix, color }, i) => {
        mesh.setMatrixAt(i, matrix);
        mesh.instanceColor!.setXYZ(i, color[0], color[1], color[2]);
    });
    return mesh;
}

export function tuftGeometry(detail: boolean): BufferGeometry {
    const grass = new Stems();
    const count = detail ? 52 : 23;
    for (let k = 0; k < count; k++) {
        const a = k * 2.39996;
        const radius = Math.sqrt(hash(k, 8)) * 0.54;
        const x = Math.cos(a) * radius;
        const z = Math.sin(a) * radius;
        const width = (0.003 + 0.008 * hash(k, 31)) * (detail ? 1 : 1.92);
        const direction = hash(k, 16) * Math.PI;
        const dx = width * Math.cos(direction);
        const dz = width * Math.sin(direction);
        const size = (0.29 - radius * 0.206) * (0.41 + 0.79 * hash(k, 87));
        const bent = hash(k, 402);
        const bend = size * (0.39 + 0.59 * bent);
        const angle = a + (hash(k, 191) - 0.5) * 1.28;
        const bx = Math.cos(angle) * bend + 0.049;
        const bz = Math.sin(angle) * bend - 0.027;
        const tip = [x + bx, size * (1.01 - 0.51 * bent * bent), z + bz];
        const l = [x - dx, 0, z - dz];
        const r = [x + dx, 0, z + dz];
        const hue = hash(k, 268);
        grass.paint(shade([0.76 + 0.58 * hue, 1, 0.78 - 0.16 * hue], 0.55 + hash(k, 25) * 0.88));
        if (!detail) {
            grass.triangle(l, r, tip);
            grass.anchor(x, z);
            continue;
        }
        const midX = x + 0.29 * bx;
        const midZ = z + 0.28 * bz;
        const midY = size * 0.6;
        const left = [midX - dx * 0.77, midY, midZ - dz * 0.77];
        const right = [midX + dx * 0.77, midY, midZ + dz * 0.77];
        grass.quad(l, r, right, left).triangle(left, right, tip);
        grass.anchor(x, z);
    }
    return grass.build();
}

function leaves(builder: Stems, x: number, z: number, spread: number, count: number): void {
    const olive = linear(0x748043);
    const viridian = linear(0x475c2b);
    for (let k = 0; k < count; k++) {
        const yaw = k * 2.39996;
        const length = spread * (0.49 + hash(k, 267) * 0.55);
        const width = 0.092 * length;
        const h = length * (0.51 + 0.66 * hash(k, 837));
        const mid = [0.48 * length, h * 0.87, 0];
        const a = [length * 0.49, h * 0.74, -width];
        const b = [length * 0.45, h * 0.8, width];
        const tip = [length, h * (0.69 + hash(k, 221) * 0.44), width * 0.56];
        builder.at(x, 0, z, yaw);
        const tone = hash(k, 995) > 0.57 ? olive : viridian;
        builder.paint(tone).triangle([0, 0, 0], mid, a).triangle(a, mid, tip);
        builder.paint(shade(tone, 1.39)).triangle([0, 0, 0], b, mid).triangle(mid, b, tip);
        builder.pop();
    }
    builder.anchor(x, z);
}

export function herbs(): BufferGeometry {
    const field = new Stems();
    const stalk = linear(0x878345);
    const seed = linear(0xb6a068);
    const petals = linear(0xece5c3);
    leaves(field, 0, 0, 0.24, 13);
    leaves(field, -0.28, 0.23, 0.14, 8);
    for (let k = 0; k < 14; k++) {
        const t = k * 2.39996;
        const spread = hash(k, 809);
        const height = 0.17 + hash(k, 783) * 0.26;
        const dx = (0.052 + spread * 0.06) * Math.cos(t);
        const dz = (0.031 + spread * 0.06) * Math.sin(t);
        const end = [dx, height, dz];
        field.at(dx * 3.2, 0, dz * 3.8, t);
        field.paint(stalk).quad([-0.004, 0, 0], [0.004, 0, 0], [dx + 0.002, height, dz], [dx - 0.002, height, dz]);
        if (k % 4 === 0) {
            field.paint(linear(0xcf8821)).gem(dx, height, dz, 0.012, 0.012, 0.013, 4, 0);
            field.at(dx, height, dz, 0);
            for (let petal = 0; petal < 5; petal++) {
                field.at(0, 0, 0, petal * 1.257).paint(petals);
                field.triangle([0, 0, 0], [0.028, 0.006, 0.011], [0.026, 0.008, -0.011]).pop();
            }
            field.pop();
        } else {
            const high = [dx * 1.43, height + 0.085, dz * 1.22];
            field.paint(shade(seed, 0.66 + spread * 0.6));
            field.triangle(end, [dx * 1.13 + 0.012, height + 0.034, dz * 1.12], high);
            field.triangle(end, [dx * 1.13, height + 0.042, dz * 1.12 + 0.014], high);
        }
        field.pop();
        field.anchor(dx * 3.2, dz * 3.8);
    }
    return field.build();
}

export function rushes(detail: boolean): BufferGeometry {
    const reeds = new Stems();
    const cane = linear(0x9c8e58);
    const husk = linear(0x765031);
    for (let k = 0; k < 17; k++) {
        const a = k * 2.4;
        const r = Math.sqrt(hash(k, 374)) * 0.51;
        const height = 0.38 + 0.38 * hash(k, 375);
        const stem = 0.052 + 0.06 * hash(k, 39);
        const color = shade(cane, 0.54 + hash(k, 986) * 0.65);
        reeds.at(Math.cos(a) * r, 0, Math.sin(a) * r, -a);
        const w = detail ? 0.0048 : 0.008;
        const bend = stem * (0.22 + 0.14 * hash(k, 378));
        const top = height * 0.91;
        if (detail) {
            const mid = height * 0.54;
            reeds.paint(color).quad([0, 0, -w], [0, 0, w], [bend, mid, w], [bend, mid, -w]);
            reeds.paint(shade(color, 1.29)).quad([bend, mid, -w], [bend, mid, w],
                [stem, height, w * 0.75], [stem, height, -w * 0.75]);
        } else {
            reeds.paint(color).quad([0, 0, -w], [0, 0, w], [stem, height, w * 0.71], [stem, height, -w * 0.71]);
        }
        for (const side of [-1, 1]) {
            const size = hash(k, 813 + side);
            const tip = 0.111 + 0.225 * size;
            const rise = height * (0.66 + 0.29 * hash(k, 511 + side));
            const width = 0.0079 + 0.0061 * hash(k + side, 132);
            const droop = 1 - 0.43 * size * size;
            reeds.at(0, 0, 0, side * (0.88 + 0.57 * hash(k, 222)));
            const leaf = shade(color, 0.87 + 0.17 * side);
            const left = [tip * 0.23, rise * 0.65, -width];
            const right = [tip * 0.23, rise * 0.65, width];
            reeds.paint(leaf).quad([0, 0, -width], [0, 0, width], right, left);
            if (detail) {
                const u = [tip * 0.56, rise * 0.93, -width * 0.49];
                const v = [tip * 0.56, rise * 0.94, width * 0.62];
                reeds.paint(shade(leaf, 1.17)).quad(left, right, v, u);
                reeds.paint(shade(leaf, 1.36)).triangle(u, v, [tip, rise * droop, width * 1.98]);
            } else reeds.triangle(left, right, [tip, rise * droop, width * 1.98]);
            reeds.pop();
        }
        if (k % 3 === 0) {
            const high = height + 0.041 + 0.051 * hash(k, 527);
            const start = [stem * 0.86, top, 0];
            const end = [stem * 1.28, high, 0];
            reeds.paint(shade(husk, 0.58 + 0.42 * hash(k, 731))).beam(start, end, 0.024, detail ? 6 : 3);
            if (detail) {
                reeds.paint(shade(cane, 0.914)).gem(end[0]!, high, 0, 0.009, 0.014, 0.009, 4, 0);
                reeds.triangle([end[0]! - 0.003, high, 0], [end[0]! + 0.003, high, 0], [stem * 1.45, high + 0.052, 0]);
            }
        }
        reeds.pop();
        reeds.anchor(Math.cos(a) * r, Math.sin(a) * r);
    }
    return reeds.build();
}
