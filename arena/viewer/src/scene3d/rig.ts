import { MathUtils, PerspectiveCamera, Vector3, type InstancedMesh } from "three";
import type { Camera, Lens } from "../camera.js";
import { outerHeight } from "./environment.js";
import { GROUND, groundAt, referenceAt, SUMMIT, type Heights } from "./heights.js";

// Why: 数值取自《引擎实现说明》8.9 的镜头：垂直视场角 32 度，范围 30 格以内俯角 33 度、300 格以上 62 度，中间按对数插值。
export const FOV_Y = 32;
const NEAR_SPAN = 30;
const FAR_SPAN = 300;
const NEAR_PITCH = 33;
const FAR_PITCH = 62;

export interface Viewport {
    width: number;
    height: number;
}

export function pitchOf(spanCells: number): number {
    const t = (Math.log(spanCells) - Math.log(NEAR_SPAN)) / (Math.log(FAR_SPAN) - Math.log(NEAR_SPAN));
    return MathUtils.degToRad(NEAR_PITCH + (FAR_PITCH - NEAR_PITCH) * MathUtils.clamp(t, 0, 1));
}

export interface Placement {
    focus: Vector3;
    distance: number;
    pitch: number;
}

// Why: 分块裁剪前把树冠和山石的高度记在独立网格上，镜头避让不依赖上一帧可见的实例。
export class Clearance {
    private readonly stride: number;
    private readonly top: Float32Array;

    constructor(side: number, private readonly margin: number, meshes: InstancedMesh[]) {
        this.stride = side + 2 * margin + 1;
        this.top = new Float32Array(this.stride ** 2);
        for (const mesh of meshes) this.include(mesh, undefined);
    }

    include(mesh: InstancedMesh, heights: Heights | undefined): void {
        mesh.geometry.computeBoundingBox();
        const { x: wide, y: high } = mesh.geometry.boundingBox!.max;
        const m = mesh.instanceMatrix.array;
        const last = this.stride - 1;
        for (let k = 0; k < mesh.count * 16; k += 16) {
            const y = m[k + 13]! + m[k + 5]! * high;
            if (y < 1.3) continue;
            const i = Math.floor(m[k + 12]!);
            const j = Math.floor(m[k + 14]!);
            if (heights && i >= 0 && j >= 0 && i < heights.side && j < heights.side && heights.kinds[i + j * heights.side] === GROUND.low) continue;
            const x = m[k + 12]! + this.margin;
            const z = m[k + 14]! + this.margin;
            const radius = 0.35 + Math.hypot(m[k]!, m[k + 2]!) * Math.min(wide, 0.91);
            const reach = radius + 1.9;
            for (let j = Math.max(0, Math.ceil(z - reach)); j <= Math.min(z + reach, last); j++) {
                for (let i = Math.max(0, Math.ceil(x - reach)); i <= Math.min(x + reach, last); i++) {
                    const r = (i - x) ** 2 + (j - z) ** 2;
                    if (r >= reach * reach) continue;
                    const cover = 1 - MathUtils.smoothstep(r, radius * radius, reach * reach);
                    const idx = i + j * this.stride;
                    this.top[idx] = Math.max(this.top[idx]!, (y + 0.55) * cover);
                }
            }
        }
    }

    at(x: number, z: number): number {
        const u = x + this.margin;
        const v = z + this.margin;
        const i = Math.floor(u);
        const j = Math.floor(v);
        if (i < 0 || j < 0 || i + 1 >= this.stride || j + 1 >= this.stride) return 0;
        const a = i + j * this.stride;
        const b = a + this.stride;
        return MathUtils.lerp(
            MathUtils.lerp(this.top[a]!, this.top[a + 1]!, u - i),
            MathUtils.lerp(this.top[b]!, this.top[b + 1]!, u - i),
            v - j,
        );
    }
}

// Why: 低机位的视线会穿过场内岩壁和场外山脊，沿观察方向取所需的最大仰角。
function ridgePitch(heights: Heights, focus: Vector3, distance: number, angle: number, bearing: number, clearance: Clearance | undefined): number {
    const dx = Math.sin(bearing);
    const dz = Math.cos(bearing);
    const reach = distance * Math.cos(angle);
    let slope = Math.tan(angle);
    const steps = Math.max(1, Math.ceil((reach - 1.4) / 0.55));
    for (let k = 0; k <= steps; k += 1) {
        const r = Math.min(reach, 1.4 + 0.55 * k);
        if (r < 1) break;
        const x = focus.x + dx * r;
        const z = focus.z + dz * r;
        const edge = Math.max(-x, -z, x - heights.side, z - heights.side);
        if (edge <= 0 && r * slope + focus.y > SUMMIT) continue;
        const terrain = edge > 0 ? outerHeight(heights, x, z) : groundAt(heights, x, z);
        const trees = Math.max(MathUtils.smoothstep(terrain, 1.5, 3.5), MathUtils.smoothstep(edge, 0, 4));
        const margin = MathUtils.lerp(Math.min(1.6, 0.12 * r), Math.min(6.5, 0.25 * r), trees);
        slope = Math.max(slope, (terrain + margin - focus.y) / r);
        const top = clearance?.at(x, z) ?? 0;
        if (top <= focus.y + slope * r) continue;
        const front = Math.max(0.1, r - 0.4);
        const before = Math.sqrt(Math.max(0, distance * distance - front * front)) / front;
        slope = Math.max(slope, Math.min(before, (top - focus.y) / r));
    }
    return Math.min(Math.atan(slope), MathUtils.degToRad(72));
}

// 战术视角下看得见这一点的最小俯角；离开 40 格以外的地形在这个俯角下挡不到视线。
export function sightPitch(heights: Heights, x: number, z: number, clearance: Clearance | undefined): number {
    return ridgePitch(heights, new Vector3(x, groundAt(heights, x, z) + 0.5, z), 40, MathUtils.degToRad(NEAR_PITCH), 0, clearance);
}

// hover 是近景时焦点再抬高几格，拍飞着的直升机用。
export function place(camera: PerspectiveCamera, view: Camera, cell: number, viewport: Viewport, heights: Heights, lens: Lens, clearance: Clearance | undefined, hover: number): Placement {
    const aspect = viewport.width / Math.max(viewport.height, 1);
    const span = view.span / cell;
    const focus = new Vector3(view.x / cell, 0, view.y / cell);
    focus.y = referenceAt(heights, focus.x, focus.z);
    const distance = span / 2 / (Math.tan(MathUtils.degToRad(FOV_Y / 2)) * aspect);
    const near = lens.cinematic ? 1 - MathUtils.smoothstep(span, 38, 190) : 0;
    if (near > 0) {
        const ground = groundAt(heights, focus.x, focus.z);
        const close = 1 - MathUtils.smoothstep(span, 10.5, 25);
        focus.y += close * Math.max(0, ground - focus.y);
        focus.y += near * MathUtils.lerp(0.64, 1.45, MathUtils.smoothstep(span, 6, 20));
        focus.y += hover * (1 - MathUtils.smoothstep(span, 14, 32)) + near * lens.rise;
    }
    const angle = lens.cinematic ? MathUtils.lerp(pitchOf(span), lens.elevation, near) : Math.max(pitchOf(span), lens.elevation);
    const bearing = lens.cinematic ? lens.bearing : 0;
    const pitch = near > 0 ? ridgePitch(heights, focus, distance, angle, bearing, clearance) : angle;
    camera.fov = FOV_Y;
    camera.aspect = aspect;
    camera.near = Math.max(0.5, distance * 0.05);
    camera.far = distance * 3 + heights.side * 2;
    const reach = distance * Math.cos(pitch);
    camera.position.set(focus.x + reach * Math.sin(bearing), focus.y + distance * Math.sin(pitch), focus.z + reach * Math.cos(bearing));
    camera.up.set(0, 1, 0);
    camera.lookAt(focus);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return { focus, distance, pitch };
}

export function rayThrough(camera: PerspectiveCamera, viewport: Viewport, px: number, py: number): { origin: Vector3; direction: Vector3 } {
    const ndc = new Vector3((px / viewport.width) * 2 - 1, 1 - (py / viewport.height) * 2, 0.5);
    const origin = camera.position.clone();
    return { origin, direction: ndc.unproject(camera).sub(origin).normalize() };
}

// Why: 参考平面是过焦点的水平面，拖动和缩放都按它换算，光标经过断崖时镜头不会跳（《引擎实现说明》8.9）。
export function onPlane(camera: PerspectiveCamera, viewport: Viewport, px: number, py: number, level: number): Vector3 {
    const { origin, direction } = rayThrough(camera, viewport, px, py);
    const down = Math.min(direction.y, -1e-3);
    return origin.addScaledVector(direction, (level - origin.y) / down);
}

export function toCanvas(camera: PerspectiveCamera, viewport: Viewport, point: Vector3): [number, number] {
    const ndc = point.clone().project(camera);
    return [((ndc.x + 1) / 2) * viewport.width, ((1 - ndc.y) / 2) * viewport.height];
}

const MARCH_STEP = 0.4;
const TOP = 9;

export function hitGround(heights: Heights, origin: Vector3, direction: Vector3): Vector3 {
    const down = Math.min(direction.y, -1e-3);
    const enter = Math.max((TOP - origin.y) / down, 0);
    const leave = (-1 - origin.y) / down;
    const at = (t: number): Vector3 => origin.clone().addScaledVector(direction, t);
    let previous = enter;
    for (let t = enter; t <= leave + MARCH_STEP; t += MARCH_STEP) {
        const point = at(t);
        if (point.y <= groundAt(heights, point.x, point.z)) {
            let low = previous;
            let high = t;
            for (let step = 0; step < 12; step += 1) {
                const middle = (low + high) / 2;
                const probe = at(middle);
                if (probe.y <= groundAt(heights, probe.x, probe.z)) {
                    high = middle;
                } else {
                    low = middle;
                }
            }
            return at(high);
        }
        previous = t;
    }
    return at(leave);
}
