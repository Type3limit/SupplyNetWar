import { Matrix4, Vector3, type BufferGeometry } from "three";
import type { Pose } from "./actors.js";
import { groundAt, hash } from "./heights.js";
import { Builder } from "./kit.js";
import type { BrokenPiece, Model, Piece } from "./parts.js";

type Point = [number, number, number];

export interface Fragment {
    axis: Vector3;
    angle: number;
    spin: number;
    dx: number;
    dz: number;
    bottom: number;
    supports: Vector3[];
    delay: number;
    kick: number;
    spring: number;
}

function slice(poly: Point[], axis: 0 | 1 | 2, edge: number, sign: number): Point[] {
    const out: Point[] = [];
    for (let i = 0; i < poly.length; ++i) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        const u = (a[axis] - edge) * sign;
        const v = (b[axis] - edge) * sign;
        if (u >= 0) out.push(a);
        if (u * v >= 0) continue;
        const t = u / (u - v);
        out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
    }
    return out;
}

type Axis = 0 | 1 | 2;
type Polygon = { points: Point[]; color: Point; metal: number; rough: number };

function solids(geometry: BufferGeometry): Polygon[][] {
    const p = geometry.getAttribute("position");
    const color = geometry.getAttribute("color");
    const finish = geometry.getAttribute("finish");
    const parents = new Int32Array(p.count / 3);
    const shared = new Map<number, number>();
    const root = (index: number): number => {
        while (parents[index] !== index) index = parents[index]!;
        return index;
    };
    for (let i = 0; i < parents.length; i++) {
        parents[i] = i;
        for (let j = 3 * i; j < 3 * i + 3; j++) {
            const key = (Math.round(p.getX(j) * 4096) * 131072 + Math.round(p.getY(j) * 4096)) * 131072 + Math.round(p.getZ(j) * 4096);
            const other = shared.get(key);
            if (other === undefined) shared.set(key, i);
            else parents[root(i)] = root(other);
        }
    }
    const parts = new Map<number, Polygon[]>();
    const point = (i: number): Point => [p.getX(i), p.getY(i), p.getZ(i)];
    for (let i = 0; i < p.count; i += 3) {
        const key = root(i / 3);
        const part = parts.get(key) ?? [];
        part.push({ points: [point(i), point(i + 1), point(i + 2)], color: [color.getX(i), color.getY(i), color.getZ(i)],
            metal: finish.getX(i), rough: Math.max(0.61, finish.getY(i)) });
        parts.set(key, part);
    }
    return [...parts.values()];
}

function perimeter(points: Point[], axis: Axis): Point[] {
    const x = ((axis + 1) % 3) as Axis;
    const y = ((axis + 2) % 3) as Axis;
    const turn = (a: Point, b: Point, c: Point): number =>
        (b[x] - a[x]) * (c[y] - a[y]) - (b[y] - a[y]) * (c[x] - a[x]);
    points.sort((a, b) => a[x] - b[x] || a[y] - b[y]);
    const outline: Point[] = [];
    for (let k = 0; k < 2; k++) {
        const start = outline.length;
        for (const p of points) {
            while (outline.length - start > 1 && turn(outline[outline.length - 2]!, outline[outline.length - 1]!, p) < 1e-8) outline.pop();
            outline.push(p);
        }
        outline.pop();
        points.reverse();
    }
    return outline;
}

function split(faces: Polygon[], axis: Axis, boundary: number): [Polygon[], Polygon[]] {
    const low: Polygon[] = [];
    const high: Polygon[] = [];
    const rim: Point[] = [];
    for (const face of faces) {
        let lo = false;
        let hi = false;
        for (const p of face.points) {
            if (p[axis] < boundary) lo = true;
            if (p[axis] > boundary) hi = true;
        }
        if (!hi) low.push(face);
        else if (!lo) high.push(face);
        else {
            const points = slice(face.points, axis, boundary, -1);
            for (const p of points) if (Math.abs(p[axis] - boundary) < 1e-7) rim.push(p);
            low.push({ ...face, points });
            high.push({ ...face, points: slice(face.points, axis, boundary, 1) });
        }
    }
    if (rim.length < 3) return [low, high];
    const points = perimeter(rim, axis);
    if (points.length >= 3) {
        const cap = { points, color: [0.285, 0.233, 0.188] as Point, metal: 0.064, rough: 0.98 };
        low.push(cap);
        high.push({ ...cap, points: points.slice().reverse() });
    }
    return [low, high];
}

function emit(faces: Polygon[], builder: Builder): void {
    for (const { points, color, metal, rough } of faces) {
        builder.paint(color).finish(metal, rough, -1);
        const a = points[0]!;
        for (let j = 2; j < points.length; j++) {
            const b = points[j - 1]!;
            const c = points[j]!;
            const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
            const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
            const area = (uy * vz - uz * vy) ** 2 + (uz * vx - ux * vz) ** 2 + (ux * vy - uy * vx) ** 2;
            if (area > 1e-16) builder.triangle(a, b, c);
        }
    }
}

function cut(geometry: BufferGeometry, pieces: Builder[], floors: number, step: number, quadrants: number): void {
    // 分开切割连通构件，避免切面横跨原有的门窗和构件间隙。
    for (let part of solids(geometry)) {
        for (let j = 0; j < floors && part.length; j++) {
            const [floor, rest] = j + 1 === floors ? [part, []] : split(part, 1, step * (j + 1));
            part = rest;
            if (!floor.length) continue;
            const halves = split(floor, 0, 0.116 * Math.sin(0.6 + 2.4 * j));
            for (let i = 0; i < 2; i++) {
                const at = j * quadrants + i;
                if (quadrants === 2) {
                    emit(halves[i]!, pieces[at]!);
                    continue;
                }
                const [front, back] = split(halves[i]!, 2, 0.31 * Math.cos(1.93 * j));
                emit(front, pieces[at]!);
                emit(back, pieces[at + 2]!);
            }
        }
    }
}

function fragment(geometry: BufferGeometry, i: number, quadrants: number): BrokenPiece {
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    const center = box.getCenter(new Vector3());
    const { x, y, z } = center;
    const level = Math.floor(i / quadrants);
    const sx = i % 2 === 0 ? -1 : 1;
    const sz = quadrants === 2 ? 0 : i % 4 >= 2 ? 1 : -1;
    const heading = Math.atan2(sz, sx) + 1.04 * (hash(i, 835) - 0.5);
    const axis = new Vector3(Math.sin(heading), 0, -Math.cos(heading));
    const radius = Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
    const angle = level === 0 ? 0.075 + hash(i, 576) * 0.12 : Math.min(1.44, (0.53 + 1.25 * hash(i, 416)) / Math.max(radius, 1.07));
    const rotation = new Matrix4().makeRotationAxis(axis, angle);
    const p = geometry.getAttribute("position");
    const samples = Array.from({ length: 9 }, () => new Vector3(0, Infinity, 0));
    const point = new Vector3();
    const border = radius * 0.16;
    const region = (t: number): number => t < -border ? 0 : t > border ? 2 : 1;
    let low = Infinity;
    for (let j = 0; j < p.count; j++) {
        point.fromBufferAttribute(p, j).sub(center).applyMatrix4(rotation);
        const foot = samples[region(point.x) + 3 * region(point.z)]!;
        if (point.y < foot.y) foot.copy(point);
        low = Math.min(low, point.y);
    }
    const supports = samples.filter(p => Number.isFinite(p.y));
    for (const p of supports) p.y -= low;
    geometry.translate(-x, -y, -z);
    const finish = geometry.getAttribute("finish");
    const extent = Math.max(0.22, geometry.boundingSphere!.radius);
    for (let j = 0; j < finish.count; j++) finish.setZ(j, -extent);
    const reach = (0.16 + Math.max(0, y) * 0.43) * (0.73 + 0.68 * hash(i, 522));
    const motion: Fragment = {
        axis, angle, spin: (hash(i, 983) - 0.5) * (level ? 1.36 : 0.41),
        dx: reach * Math.cos(heading), dz: reach * Math.sin(heading),
        supports, bottom: -low - 0.11 - 0.17 * hash(i, 488),
        delay: 0.034 * level + 0.073 * hash(i, 376),
        kick: 0.58 + 1.13 * hash(i, 832),
        spring: 0.117 + 0.128 * hash(i, 273),
    };
    return { geometry, tint: "body", motion: "fall", pivot: [x, y, z], rate: 0, fragment: motion };
}

export function fractured(source: Model): Model {
    const floors = Math.min(5, Math.max(2, Math.ceil(source.height / 1.06)));
    const step = source.height / floors;
    const quadrants = source.pieces.some(piece => {
        piece.geometry.computeBoundingBox();
        const box = piece.geometry.boundingBox!;
        return box.max.z - box.min.z > 3.6;
    }) ? 4 : 2;
    const builders = Array.from({ length: floors * quadrants }, () => new Builder());
    for (const part of source.pieces) if (part.tint !== "light") cut(part.geometry, builders, floors, step, quadrants);
    const pieces: Piece[] = [];
    builders.forEach((builder, i) => {
        if (!builder.empty()) pieces.push(fragment(builder.build(), i, quadrants));
    });
    return { pieces, height: source.height, anchor: source.anchor };
}

const GRAVITY = 21.8;

export class Collapse {
    private readonly matrix = new Matrix4();
    private readonly spin = new Matrix4();
    x = 0;
    y = 0;
    z = 0;
    hit = 0;
    contactX = 0;
    contactY = 0;
    contactZ = 0;

    landing(piece: BrokenPiece, site: Pose): void {
        const { dx, dz, bottom, delay, kick } = piece.fragment;
        const [x, y, z] = piece.pivot;
        const dirt = site.rubble;
        const influence = site.sway;
        this.x = site.x + x + dx - 0.38 * influence * dz;
        this.z = site.z + z + dz + 0.38 * influence * dx;
        this.y = this.contactY = site.y;
        this.contactX = this.x;
        this.contactZ = this.z;
        if (dirt) {
            const turn = piece.fragment.spin + influence * 0.36;
            const c = Math.cos(turn);
            const s = Math.sin(turn);
            const offset = site.y - groundAt(dirt, site.x, site.z);
            this.y = -Infinity;
            for (const p of piece.fragment.supports) {
                const px = this.x + c * p.x + s * p.z;
                const pz = this.z - s * p.x + c * p.z;
                const ground = groundAt(dirt, px, pz);
                if (offset + ground - p.y <= this.y) continue;
                this.y = offset + ground - p.y;
                this.contactX = px;
                this.contactY = ground;
                this.contactZ = pz;
            }
        }
        const drop = Math.max(0, site.y + y - this.y - bottom);
        this.hit = delay + (kick + Math.sqrt(kick * kick + 2 * GRAVITY * drop)) / GRAVITY;
    }

    write(buffer: Float32Array, at: number, piece: BrokenPiece, site: Pose): void {
        this.landing(piece, site);
        const { angle, axis, spin, bottom, delay, kick, spring } = piece.fragment;
        const [x, y, z] = piece.pivot;
        const duration = this.hit - delay;
        const elapsed = Math.max(0, site.fall - delay);
        const t = Math.min(1, elapsed / duration);
        const impact = GRAVITY * duration - kick;
        let time = elapsed - duration;
        let bounce = 0;
        if (time > 0) {
            let up = impact * spring;
            for (let n = 0; n < 2; n++) {
                const height = time * (up - 0.5 * GRAVITY * time);
                if (height > 0) {
                    bounce = height;
                    break;
                }
                time -= 2 * up / GRAVITY;
                up *= spring;
            }
        }
        const slide = t * (1.26 - 0.26 * t);
        const friction = Math.min(1, Math.max(0, elapsed - duration) / (0.057 + 0.49 * spring));
        const travel = 0.87 * slide + 0.13 * friction * (2 - friction);
        const rotation = t * t * (2 - t);
        const rest = this.y + bottom;
        const launch = site.y + y;
        const height = launch + (rest - launch) * t * t + kick * duration * t * (1 - t) + bounce;
        const tx = site.x + x + (this.x - site.x - x) * travel;
        const tz = site.z + z + (this.z - site.z - z) * travel;
        const m = this.matrix.makeRotationAxis(axis, angle * (rotation - 0.55 * bounce));
        m.premultiply(this.spin.makeRotationY((spin + site.sway * 0.36) * travel));
        m.setPosition(tx, height, tz);
        m.toArray(buffer, at);
    }
}
