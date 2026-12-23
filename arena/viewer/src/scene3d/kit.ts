import { BufferGeometry, Color, Float32BufferAttribute, Matrix4, Quaternion, Vector3 } from "three";

export type Rgb = readonly [number, number, number];

// Why: 颜色按 sRGB 写，Three.js 在线性空间里算光照，这里统一换算。
export function linear(hex: number): Rgb {
    const color = new Color(hex);
    return [color.r, color.g, color.b];
}

export function shade(color: Rgb, factor: number): Rgb {
    return [color[0] * factor, color[1] * factor, color[2] * factor];
}

const UP = new Vector3(0, 1, 0);
export const STRAIGHT = 8;

export class Builder {
    private readonly positions: number[] = [];
    private readonly normals: number[] = [];
    private readonly colors: number[] = [];
    private readonly finishes: number[] = [];
    private readonly gears: { from: number; gear: Rgb }[] = [];
    private readonly stack: Matrix4[] = [];
    private matrix = new Matrix4();
    private color: Rgb = [1, 1, 1];
    private metal = 0;
    private fabric = 0;
    private rough = 0.8;
    private readonly a = new Vector3();
    private readonly b = new Vector3();
    private readonly c = new Vector3();
    private readonly normal = new Vector3();

    paint(color: Rgb): this {
        this.color = color;
        return this;
    }

    // Why: 金属度和粗糙度跟颜色一起记在顶点上，同一个部件里钢板、油漆、橡胶、玻璃反光各不相同。
    finish(metal: number, rough: number, fabric: number): this {
        this.fabric = fabric;
        this.metal = metal;
        this.rough = rough;
        return this;
    }

    // Why: 负重轮和履带跟着行驶距离转，每种车只有一个部件，转动写在顶点上由着色器算：轮子是圆心 x、y 和半径，直线段上的链节是前进方向和 STRAIGHT；第三个数的符号分左右两侧。
    gear(x: number, y: number, reach: number): this {
        this.gears.push({ from: this.vertexCount, gear: [x, y, reach] });
        return this;
    }

    push(transform: Matrix4): this {
        this.stack.push(this.matrix);
        this.matrix = this.matrix.clone().multiply(transform);
        return this;
    }

    pop(): this {
        this.matrix = this.stack.pop() ?? new Matrix4();
        return this;
    }

    at(x: number, y: number, z: number, yaw: number): this {
        return this.push(new Matrix4().makeTranslation(x, y, z).multiply(new Matrix4().makeRotationY(yaw)));
    }

    scale(factor: number): this {
        return this.push(new Matrix4().makeScale(factor, factor, factor));
    }

    tilt(pitch: number): this {
        return this.push(new Matrix4().makeRotationZ(pitch));
    }

    triangle(a: readonly number[], b: readonly number[], c: readonly number[]): this {
        this.a.set(a[0]!, a[1]!, a[2]!).applyMatrix4(this.matrix);
        this.b.set(b[0]!, b[1]!, b[2]!).applyMatrix4(this.matrix);
        this.c.set(c[0]!, c[1]!, c[2]!).applyMatrix4(this.matrix);
        this.normal.subVectors(this.c, this.b).cross(new Vector3().subVectors(this.a, this.b)).normalize();
        this.corner(this.a, a[0]!);
        this.corner(this.b, b[0]!);
        this.corner(this.c, c[0]!);
        return this;
    }

    private corner(vertex: Vector3, localX: number): void {
        this.positions.push(vertex.x, vertex.y, vertex.z);
        this.normals.push(this.normal.x, this.normal.y, this.normal.z);
        this.colors.push(this.color[0], this.color[1], this.color[2]);
        const flex = this.fabric === 2 ? localX : 0;
        this.finishes.push(this.metal, this.rough, this.fabric + flex);
    }

    quad(a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[]): this {
        return this.triangle(a, b, c).triangle(a, c, d);
    }

    loft(x: number, z: number, profile: readonly (readonly [number, number, number, number])[], sides: number): this {
        const points = profile.map(([y, rx, rz, dx]) => Array.from({ length: sides }, (_, k) => {
            const a = k * Math.PI * 2 / sides;
            return new Vector3(x + dx + Math.cos(a) * rx, y, z + Math.sin(a) * rz);
        }));
        const normals = points.map((ring, i) => ring.map((_, k) => {
            const before = points[Math.max(0, i - 1)]!;
            const after = points[Math.min(i + 1, points.length - 1)]!;
            const up = this.b.subVectors(after[k]!, before[k]!);
            const across = this.c.subVectors(ring[(k + 1) % sides]!, ring[(k + sides - 1) % sides]!);
            return new Vector3().crossVectors(up, across).transformDirection(this.matrix);
        }));
        const emit = (i: number, k: number): void => {
            this.a.copy(points[i]![k]!).applyMatrix4(this.matrix);
            const n = normals[i]![k]!;
            this.positions.push(this.a.x, this.a.y, this.a.z);
            this.normals.push(n.x, n.y, n.z);
            this.colors.push(...this.color);
            this.finishes.push(this.metal, this.rough, this.fabric);
        };
        for (let k = 0; k < sides; k += 1) {
            const next = (k + 1) % sides;
            for (let i = 1; i < points.length; i += 1) {
                emit(i - 1, k);
                emit(i, k);
                emit(i, next);
                emit(i - 1, k);
                emit(i, next);
                emit(i - 1, next);
            }
            const top = points.length - 1;
            const low = profile[0]!;
            const high = profile[top]!;
            this.triangle([x + low[3], low[0], z], points[0]![k]!.toArray(), points[0]![next]!.toArray());
            this.triangle([x + high[3], high[0], z], points[top]![next]!.toArray(), points[top]![k]!.toArray());
        }
        return this;
    }

    oval(x: number, y: number, z: number, rx: number, ry: number, rz: number, sides: number): this {
        const emit = (ring: number, spoke: number): void => {
            const a = (Math.PI * ring) / 4;
            const b = (Math.PI * 2 * spoke) / sides;
            const u = Math.sin(a) * Math.cos(b);
            const v = -Math.cos(a);
            const w = Math.sin(a) * Math.sin(b);
            this.a.set(x + rx * u, y + ry * v, z + rz * w).applyMatrix4(this.matrix);
            this.normal.set(u / rx, v / ry, w / rz).transformDirection(this.matrix);
            this.positions.push(this.a.x, this.a.y, this.a.z);
            this.normals.push(this.normal.x, this.normal.y, this.normal.z);
            this.colors.push(this.color[0], this.color[1], this.color[2]);
            this.finishes.push(this.metal, this.rough, this.fabric);
        };
        for (let j = 0; j < 4; j += 1) {
            for (let i = 0; i < sides; i += 1) {
                if (j < 3) {
                    emit(j, i);
                    emit(j + 1, i);
                    emit(j + 1, i + 1);
                }
                if (j > 0) {
                    emit(j, i);
                    emit(j + 1, i + 1);
                    emit(j, i + 1);
                }
            }
        }
        return this;
    }

    box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): this {
        this.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]);
        this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
        this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
        this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
        this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
        return this.quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]);
    }

    // Why: 四条竖边和四条顶边切成斜面的块，棱上接得住高光，比直角方块更像钢板和混凝土。
    slab(x: number, y: number, z: number, width: number, height: number, depth: number, cut: number): this {
        const hx = width / 2;
        const hz = depth / 2;
        const c = Math.min(cut, hx * 0.45, hz * 0.45, height * 0.45);
        const ring = (inset: number, level: number): number[][] => [
            [x + hx - c - inset, level, z - hz + inset],
            [x + hx - inset, level, z - hz + c + inset],
            [x + hx - inset, level, z + hz - c - inset],
            [x + hx - c - inset, level, z + hz - inset],
            [x - hx + c + inset, level, z + hz - inset],
            [x - hx + inset, level, z + hz - c - inset],
            [x - hx + inset, level, z - hz + c + inset],
            [x - hx + c + inset, level, z - hz + inset],
        ];
        const bottom = ring(0, y);
        const side = ring(0, y + height - c);
        const top = ring(c * 0.7, y + height);
        for (let k = 0; k < 8; k += 1) {
            const n = (k + 1) % 8;
            this.quad(bottom[k]!, side[k]!, side[n]!, bottom[n]!);
            this.quad(side[k]!, top[k]!, top[n]!, side[n]!);
        }
        for (let k = 1; k + 1 < 8; k += 1) {
            this.triangle(top[0]!, top[k + 1]!, top[k]!);
            this.triangle(bottom[0]!, bottom[k]!, bottom[k + 1]!);
        }
        return this;
    }

    block(x: number, y: number, z: number, width: number, height: number, depth: number): this {
        return this.box(x - width / 2, y, z - depth / 2, x + width / 2, y + height, z + depth / 2);
    }

    prism(x: number, y: number, z: number, bottom: number, top: number, height: number, sides: number, phase: number): this {
        const ring = (radius: number, level: number, k: number): number[] => {
            const angle = phase + (2 * Math.PI * k) / sides;
            return [x + radius * Math.cos(angle), level, z + radius * Math.sin(angle)];
        };
        for (let k = 0; k < sides; k += 1) {
            const b0 = ring(bottom, y, k);
            const b1 = ring(bottom, y, k + 1);
            if (top <= 0) {
                this.triangle(b0, [x, y + height, z], b1);
                continue;
            }
            const t0 = ring(top, y + height, k);
            const t1 = ring(top, y + height, k + 1);
            this.quad(b0, t0, t1, b1);
            this.triangle([x, y + height, z], t1, t0);
            if (bottom > 0) {
                this.triangle([x, y, z], b0, b1);
            }
        }
        return this;
    }

    gem(x: number, y: number, z: number, radius: number, rise: number, sink: number, sides: number, phase: number): this {
        for (let k = 0; k < sides; k += 1) {
            const a0 = phase + (2 * Math.PI * k) / sides;
            const a1 = phase + (2 * Math.PI * (k + 1)) / sides;
            const p0 = [x + radius * Math.cos(a0), y, z + radius * Math.sin(a0)];
            const p1 = [x + radius * Math.cos(a1), y, z + radius * Math.sin(a1)];
            this.triangle(p0, [x, y + rise, z], p1);
            this.triangle(p1, [x, y - sink, z], p0);
        }
        return this;
    }

    // Why: 斜撑、塔腿、炮管都是两点之间的方杆，按两点算出方向比逐个写旋转少出错。
    along(from: readonly number[], to: readonly number[]): number {
        const start = new Vector3(from[0]!, from[1]!, from[2]!);
        const direction = new Vector3(to[0]!, to[1]!, to[2]!).sub(start);
        const length = direction.length();
        const turn = new Quaternion().setFromUnitVectors(UP, direction.normalize());
        this.push(new Matrix4().compose(start, turn, new Vector3(1, 1, 1)));
        return length;
    }

    beam(from: readonly number[], to: readonly number[], thickness: number, sides: number): this {
        const length = this.along(from, to);
        this.prism(0, 0, 0, thickness / 2, thickness / 2, length, sides, Math.PI / sides);
        return this.pop();
    }

    // Why: 屋顶、楔形车头这类截面不变的形状，按 (z, y) 平面上的凸多边形沿 x 方向拉伸。
    // Why: 截面按 (z, y) 平面上逆时针的顺序拉伸，顺序反了的截面先倒过来，三角形的正面始终朝外。
    extrude(points: readonly (readonly [number, number])[], x0: number, x1: number): this {
        let area = 0;
        for (let k = 0; k < points.length; k += 1) {
            const [za, ya] = points[k]!;
            const [zb, yb] = points[(k + 1) % points.length]!;
            area += za * yb - zb * ya;
        }
        const outline = area < 0 ? [...points].reverse() : points;
        const count = outline.length;
        for (let k = 0; k < count; k += 1) {
            const [z0, y0] = outline[k]!;
            const [z1, y1] = outline[(k + 1) % count]!;
            this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z1], [x0, y1, z1]);
        }
        for (let k = 1; k + 1 < count; k += 1) {
            const [za, ya] = outline[0]!;
            const [zb, yb] = outline[k]!;
            const [zc, yc] = outline[k + 1]!;
            this.triangle([x1, ya, za], [x1, yc, zc], [x1, yb, zb]);
            this.triangle([x0, ya, za], [x0, yb, zb], [x0, yc, zc]);
        }
        return this;
    }

    // Why: 炮塔这类俯视是多边形、上小下大的块，按俯视轮廓 (x, z) 从下往上连接，上下两个轮廓的点一一对应。
    taper(bottom: readonly (readonly [number, number])[], y0: number, top: readonly (readonly [number, number])[], y1: number): this {
        let area = 0;
        for (let k = 0; k < bottom.length; k += 1) {
            const [xa, za] = bottom[k]!;
            const [xb, zb] = bottom[(k + 1) % bottom.length]!;
            area += xa * zb - xb * za;
        }
        const order = bottom.map((_, k) => (area < 0 ? bottom.length - 1 - k : k));
        const low = order.map((k) => [bottom[k]![0], y0, bottom[k]![1]]);
        const high = order.map((k) => [top[k]![0], y1, top[k]![1]]);
        for (let k = 0; k < low.length; k += 1) {
            const n = (k + 1) % low.length;
            this.quad(low[k]!, high[k]!, high[n]!, low[n]!);
        }
        for (let k = 1; k + 1 < low.length; k += 1) {
            this.triangle(high[0]!, high[k + 1]!, high[k]!);
            this.triangle(low[0]!, low[k]!, low[k + 1]!);
        }
        return this;
    }

    get vertexCount(): number {
        return this.positions.length / 3;
    }

    empty(): boolean {
        return this.positions.length === 0;
    }

    build(): BufferGeometry {
        const geometry = new BufferGeometry();
        geometry.setAttribute("position", new Float32BufferAttribute(this.positions, 3));
        geometry.setAttribute("normal", new Float32BufferAttribute(this.normals, 3));
        geometry.setAttribute("color", new Float32BufferAttribute(this.colors, 3));
        geometry.setAttribute("finish", new Float32BufferAttribute(this.finishes, 3));
        if (this.gears.length > 0) {
            const gears = new Float32Array(this.positions.length);
            this.gears.forEach(({ from, gear }, i) => {
                const to = this.gears[i + 1]?.from ?? this.vertexCount;
                for (let k = from; k < to; k += 1) gears.set(gear, k * 3);
            });
            geometry.setAttribute("gear", new Float32BufferAttribute(gears, 3));
        }
        geometry.computeBoundingSphere();
        return geometry;
    }
}
