import { PointLight, type Object3D, type PerspectiveCamera } from "three";
import type { Rgb } from "./kit.js";

const LIGHTS = 4;
const REACH = 12;
const INTENSITY = 7.5;
const LIFT = 0.62;

export class Flashes {
    private readonly lights: PointLight[] = [];
    private readonly priorities = new Float64Array(LIGHTS);

    constructor(parent: Object3D, private readonly camera: PerspectiveCamera) {
        for (let k = 0; k < LIGHTS; k++) {
            const light = new PointLight(0xffffff, 0, REACH, 2);
            this.lights.push(light);
            parent.add(light);
        }
    }

    reset(): void {
        this.priorities.fill(0);
        for (const light of this.lights) light.intensity = 0;
    }

    // Why: 大量小闪光可能先于近景火团提交，按当前镜头下的贡献选灯，重叠位置只保留最亮的一盏。
    add(x: number, y: number, z: number, power: number, color: Rgb): void {
        if (power <= 0 || !this.lights[0]!.visible) return;
        const view = this.camera.matrixWorldInverse.elements;
        const projection = this.camera.projectionMatrix.elements;
        y += LIFT;
        const dx = view[0] * x + view[4] * y + view[8] * z + view[12];
        const dy = view[1] * x + view[5] * y + view[9] * z + view[13];
        const depth = -(view[2] * x + view[6] * y + view[10] * z + view[14]);
        const gap = Math.max(Math.abs(dx) - depth / projection[0], Math.abs(dy) - depth / projection[5], -depth, 0);
        if (gap >= REACH) return;
        const priority = power * (1 - gap / REACH) / (64 + dx * dx + dy * dy + depth * depth);
        let slot = 0;
        for (let i = 0; i < LIGHTS; i++) {
            const point = this.lights[i]!.position;
            if (this.priorities[i]! > 0 && (point.x - x) ** 2 + (point.y - y) ** 2 + (point.z - z) ** 2 < 0.23) {
                slot = i;
                break;
            }
            if (this.priorities[i]! < this.priorities[slot]!) slot = i;
        }
        if (priority <= this.priorities[slot]!) return;
        this.priorities[slot] = priority;
        const light = this.lights[slot]!;
        light.position.set(x, y, z);
        light.color.setRGB(color[0], color[1], color[2]);
        light.intensity = power * INTENSITY;
    }

    setEnabled(on: boolean): void {
        for (const light of this.lights) light.visible = on;
    }
}
