import { css, playerColor, type Rgb } from "../palette.js";
import { OUTAGE, type Power } from "../power.js";
import { SETTLE_TICKS } from "../pulses.js";
import { notices } from "../notices.js";
import { eachRecent, pointVisible, visibleTo, type View } from "../renderer.js";
import { playerName } from "../roles.js";
import { hubRate } from "../scene.js";

const RISE_TICKS = 30;
const DETAIL_PIXELS = 18;
const OUTAGE_LIFT_CELLS = 7;
const WARNING: Rgb = [1, 0.55, 0.12];

export interface Probe {
    at(x: number, y: number, lift: number): [number, number] | undefined;
    pixels(x: number, y: number, cells: number): number;
    top(index: number): number;
}

// Why: 文字画在叠在 3D 画布上的 2D 画布上，位置取对应的地面点或造型顶部在画布上的位置（《引擎实现说明》8.9）。
export class Labels {
    private width = 1;
    private height = 1;
    private ratio = 1;
    private readonly occupied: { x: number; y: number; half: number }[] = [];

    constructor(private readonly canvas: HTMLCanvasElement) {}

    resize(width: number, height: number, ratio: number): void {
        this.width = width;
        this.height = height;
        this.ratio = ratio;
        this.canvas.width = Math.round(width * ratio);
        this.canvas.height = Math.round(height * ratio);
    }

    private text(context: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
        context.strokeText(text, x, y);
        context.fillStyle = color;
        context.fillText(text, x, y);
    }

    private tag(ctx: CanvasRenderingContext2D, text: string, px: number, py: number, color: string, core: boolean): void {
        if (px < -5 || px > this.width + 5 || py < 0 || py > this.height + 30) return;
        const half = Math.ceil(Math.min(158, ctx.measureText(text).width) / 2) + 9;
        const x = Math.round(Math.max(half + 4, Math.min(this.width - half - 4, px)));
        const anchor = Math.round(py);
        let y = Math.min(this.height - 14, anchor - 22);
        const free = (at: number): boolean => at >= 13 && at <= this.height - 13 &&
            !this.occupied.some(box => Math.abs(box.y - at) < 23 && Math.abs(box.x - x) < box.half + half + 5);
        for (let i = 0; i < 5 && !free(y); i += 1) {
            y = anchor + (i % 2 === 0 ? 1 : -1) * (22 + 24 * Math.ceil(i / 2));
        }
        if (!free(y)) return;
        this.occupied.push({ x, y, half });
        ctx.fillStyle = "rgba(9, 16, 22, 0.89)";
        ctx.beginPath();
        ctx.roundRect(x - half, y - 10, half * 2, 20, 3);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.fillRect(x - half, y - 8, 3, 16);
        const dir = Math.sign(anchor - y);
        ctx.beginPath();
        ctx.moveTo(x - 4, y + dir * 10);
        ctx.lineTo(x + 4, y + dir * 10);
        ctx.lineTo(x, y + dir * 14);
        ctx.fill();
        ctx.fillStyle = core ? "#f2f7fb" : "#ecdfc3";
        ctx.fillText(text, x + 1, y + 4, half * 2 - 16);
    }

    draw(view: View, power: Power, probe: Probe): void {
        const context = this.canvas.getContext("2d");
        if (context === null) {
            return;
        }
        const scene = view.scene;
        context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        context.clearRect(0, 0, this.width, this.height);
        context.textAlign = "center";
        context.lineJoin = "round";
        context.lineWidth = 3;
        context.strokeStyle = "rgba(8, 10, 12, 0.75)";
        context.font = "600 12px Segoe UI, Microsoft YaHei UI, sans-serif";
        this.occupied.length = 0;
        const bases: { x: number; y: number; px: number; py: number }[] = [];
        const structures = view.next.structures;
        const core = scene.structure_kinds.indexOf("core");
        for (let index = 0; index < structures.rows; index += 1) {
            if (structures.kind[index] !== core || !visibleTo(structures.seen[index]!, structures.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const owner = structures.owner[index]!;
            const point = probe.at(structures.x[index]!, structures.y[index]!, probe.top(index) + 1);
            if (point !== undefined) {
                bases.push({ x: structures.x[index]!, y: structures.y[index]!, px: point[0], py: point[1] });
                this.tag(context, playerName(scene, owner), point[0], point[1], css(playerColor(scene, owner), 1), true);
            }
        }
        for (const notice of notices(view)) {
            const point = probe.at(notice.x, notice.y, notice.row < 0 ? 0 : probe.top(notice.row) + 1);
            if (point !== undefined) this.tag(context, notice.text, point[0], point[1], css(notice.color, 1), notice.row < 0);
        }
        for (const [player, marks] of view.notes.marks) {
            for (const mark of marks) {
                const point = mark.label === undefined ? undefined : probe.at(mark.x, mark.y, 0);
                if (point !== undefined && mark.label !== undefined) {
                    const base = bases.find(b => Math.hypot(mark.x - b.x, mark.y - b.y) < 4.5 * scene.map.cell);
                    this.tag(context, mark.label, base?.px ?? point[0], base === undefined ? point[1] : base.py - 24, css(playerColor(scene, player), 1), false);
                }
            }
        }
        context.font = "bold 13px system-ui, sans-serif";
        const hub = scene.structure_kinds.indexOf("hubstation");
        eachRecent(view, RISE_TICKS, (frame, age) => {
            if (frame.tick % SETTLE_TICKS !== 0) {
                return;
            }
            const s = frame.structures;
            for (let index = 0; index < s.rows; index += 1) {
                const points = hubRate(scene, frame, index);
                if (s.kind[index] !== hub || !points || !visibleTo(s.seen[index]!, s.owner[index]!, scene, view.perspective)) {
                    continue;
                }
                const point = probe.at(s.x[index]!, s.y[index]!, 4.6);
                if (point !== undefined) {
                    context.globalAlpha = 1 - age / RISE_TICKS;
                    this.text(context, `+${points}`, point[0], point[1] - 4 - age * 0.8, css(playerColor(scene, s.owner[index]!), 1));
                }
            }
        });
        context.globalAlpha = 1;
        context.strokeStyle = "rgba(8, 10, 12, 0.95)";
        context.lineWidth = 4;
        for (const outage of power.outages) {
            const point = pointVisible(view, outage.x, outage.y) ? probe.at(outage.x, outage.y, OUTAGE_LIFT_CELLS) : undefined;
            if (point !== undefined) {
                context.globalAlpha = Math.min(1, 2 * (1 - outage.age / OUTAGE.ticks));
                this.text(context, `断电 ${outage.count} 座`, point[0], point[1], "#c9d3ff");
            }
        }
        context.strokeStyle = "rgba(8, 10, 12, 0.75)";
        context.lineWidth = 3;
        context.globalAlpha = 1;
        if (!view.layers.network) {
            return;
        }
        context.font = "bold 11px system-ui, sans-serif";
        const cell = scene.map.cell;
        for (let index = 0; index < structures.rows; index += 1) {
            const cut = structures.cut[index]!;
            if (cut === 0 || !visibleTo(structures.seen[index]!, structures.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const x = structures.x[index]!;
            const y = structures.y[index]!;
            if (probe.pixels(x, y, (structures.half[index]! * 2) / cell) < DETAIL_PIXELS && cut < 5) {
                continue;
            }
            const point = probe.at(x, y, probe.top(index) + 1.2);
            if (point !== undefined) {
                this.text(context, `割点 ${cut}`, point[0], point[1] - 14, css(WARNING, 1));
            }
        }
    }

    dispose(): void {
        this.canvas.remove();
    }
}
