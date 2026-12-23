import { toScreen, toWorld, type Camera } from "../camera.js";
import { bit } from "../frame.js";
import { css, playerColor } from "../palette.js";
import { airborneSeconds, eachRecent, pickAt, pointVisible, unitRadius, visibleTo, supplyRadius, type Pick, type Renderer, type View } from "../renderer.js";
import { paletteKey, type Scene } from "../scene.js";
import { CODES } from "../schema.js";

// 没有电也照常起作用的建筑，断了电不变淡。
const UNPOWERED = new Set(["wall", "tree", "house", "fort", "supply_station", "watchtower", "bridge", "power_plant", "radar_station"]);

const TERRAIN_RGB: Record<string, [number, number, number]> = {
    plain: [34, 39, 46],
    wall: [92, 96, 104],
    river: [30, 74, 116],
    ore: [52, 96, 82],
    hub: [72, 62, 108],
    high: [56, 62, 67],
    cliff: [118, 100, 80],
    ramp: [128, 114, 84],
    ford: [88, 98, 90],
};

class CanvasRenderer implements Renderer {
    private readonly canvas = document.createElement("canvas");
    private readonly terrain = document.createElement("canvas");
    private readonly fog = document.createElement("canvas");
    private context: CanvasRenderingContext2D | undefined;
    private scene: Scene | undefined;
    private fogKey = "";
    private width = 1;
    private height = 1;
    private ratio = 1;
    private camera: Camera = { x: 0, y: 0, span: 1 };
    private last: View | undefined;

    mount(host: HTMLElement, scene: Scene): void {
        this.scene = scene;
        this.canvas.className = "renderer";
        host.append(this.canvas);
        this.context = this.canvas.getContext("2d") ?? undefined;
        const side = scene.map.side;
        for (const layer of [this.terrain, this.fog]) {
            layer.width = side;
            layer.height = side;
        }
        const painter = this.terrain.getContext("2d");
        if (painter === null) {
            return;
        }
        const image = painter.createImageData(side, side);
        for (let cell = 0; cell < side * side; cell += 1) {
            const rgb = TERRAIN_RGB[paletteKey(scene, cell)] ?? TERRAIN_RGB["plain"]!;
            image.data.set([...rgb, 255], cell * 4);
        }
        painter.putImageData(image, 0, 0);
    }

    resize(width: number, height: number, ratio: number): void {
        this.width = width;
        this.height = height;
        this.ratio = ratio;
        this.canvas.width = Math.round(width * ratio);
        this.canvas.height = Math.round(height * ratio);
    }

    private paintFog(view: View, scene: Scene): void {
        const key = `${view.perspective}:${view.tick}`;
        if (key === this.fogKey) {
            return;
        }
        this.fogKey = key;
        const painter = this.fog.getContext("2d");
        if (painter === null) {
            return;
        }
        const side = scene.map.side;
        const image = painter.createImageData(side, side);
        const visible = view.next.visible.word;
        const perRow = scene.map.words_per_row;
        for (let j = 0; j < side; j += 1) {
            for (let i = 0; i < side; i += 1) {
                const alpha = bit(visible, perRow, i, j) ? 0 : bit(view.explored, perRow, i, j) ? 130 : 225;
                image.data[(j * side + i) * 4 + 3] = alpha;
            }
        }
        painter.putImageData(image, 0, 0);
    }

    // Why: lighten 合成取各通道的最大值，补给范围重叠处不加深，和 WebGL 渲染器的 MAX 混合一致（《引擎实现说明》8.6）。
    private supply(view: View, scene: Scene, line: number): void {
        const context = this.context;
        if (context === undefined) {
            return;
        }
        const s = view.next.structures;
        context.globalCompositeOperation = "lighten";
        for (let index = 0; index < s.rows; index += 1) {
            const range = supplyRadius(view, index);
            if (range === 0) {
                continue;
            }
            const [r, g, b] = playerColor(scene, s.owner[index]!);
            context.fillStyle = css([r * 0.34, g * 0.34, b * 0.34], 1);
            context.beginPath();
            context.arc(s.x[index]!, s.y[index]!, range, 0, Math.PI * 2);
            context.fill();
        }
        context.globalCompositeOperation = "source-over";
        const u = view.next.units;
        const truck = scene.unit_kinds.indexOf("truck");
        context.lineWidth = 1.5 * line;
        context.setLineDash([6 * line, 6 * line]);
        for (let index = 0; index < u.rows; index += 1) {
            if (u.kind[index] !== truck || u.cargo[index] === 0 || !visibleTo(u.seen[index]!, u.owner[index]!, scene, view.perspective)) {
                continue;
            }
            context.strokeStyle = css(playerColor(scene, u.owner[index]!), 0.7);
            context.beginPath();
            context.arc(view.units.x[index]!, view.units.y[index]!, scene.rules.supply.truck_range, 0, Math.PI * 2);
            context.stroke();
        }
        context.setLineDash([]);
    }

    draw(view: View): void {
        const context = this.context;
        const scene = this.scene;
        if (context === undefined || scene === undefined) {
            return;
        }
        this.last = view;
        this.camera = view.camera;
        const extent = scene.extent;
        const scale = this.width / view.camera.span;
        context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
        context.fillStyle = "#0d1014";
        context.fillRect(0, 0, this.width, this.height);
        context.translate(this.width / 2, this.height / 2);
        context.scale(scale, scale);
        context.translate(-view.camera.x, -view.camera.y);
        context.imageSmoothingEnabled = false;
        context.drawImage(this.terrain, 0, 0, extent, extent);
        if (view.perspective !== 0) {
            this.paintFog(view, scene);
            context.drawImage(this.fog, 0, 0, extent, extent);
        }
        const line = 1 / scale;
        const next = view.next;
        if (view.layers.supply) {
            this.supply(view, scene, line);
        }
        context.lineWidth = 3 * line;
        for (let index = 0; index < next.links.rows; index += 1) {
            const owner = this.ownerOf(next, next.links.a[index]!);
            context.strokeStyle = css(playerColor(scene, owner), 0.55);
            context.beginPath();
            context.moveTo(next.links.ax[index]!, next.links.ay[index]!);
            context.lineTo(next.links.bx[index]!, next.links.by[index]!);
            context.stroke();
        }
        for (let index = 0; index < next.ghosts.rows; index += 1) {
            const [w, h] = this.halves(this.halfOf(scene, next.ghosts.kind[index]!), next.ghosts.deck[index]!);
            context.strokeStyle = css(playerColor(scene, next.ghosts.owner[index]!), 0.5);
            context.strokeRect(next.ghosts.x[index]! - w, next.ghosts.y[index]! - h, w * 2, h * 2);
        }
        const { occupations, wrecks } = next;
        for (let i = 0; i < occupations.rows; i++) {
            const player = scene.teams.find(team => team.id === occupations.team[i])?.members[0] ?? 0;
            context.strokeStyle = css(playerColor(scene, player), 1);
            context.lineWidth = 2 * line;
            context.beginPath();
            context.arc(occupations.x[i]!, occupations.y[i]!, scene.rules.tactics?.occupy_radius ?? 0, 0, 2 * Math.PI * occupations.held_ms[i]! / (scene.rules.tactics?.occupy_ms ?? 1));
            context.stroke();
        }
        for (let i = 0; i < wrecks.rows; i++) {
            context.fillStyle = wrecks.energy[i] ? "#ffcb55" : "#54efaa";
            context.fillRect(wrecks.x[i]! - 500, wrecks.y[i]! - 500, 1000, 1000);
        }
        const structures = next.structures;
        for (let index = 0; index < structures.rows; index += 1) {
            if (!visibleTo(structures.seen[index]!, structures.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const half = structures.half[index]!;
            const built = (structures.state[index]! & CODES.structure_state.built) !== 0;
            const powered = structures.power[index]! !== scene.power_names.indexOf("none");
            const kind = scene.structure_kinds[structures.kind[index]!];
            const passive = kind !== undefined && UNPOWERED.has(kind);
            const color = playerColor(scene, structures.owner[index]!);
            const [w, h] = this.halves(half, structures.deck[index]!);
            context.fillStyle = css(color, built ? (powered || passive ? 0.9 : 0.35) : 0.25);
            context.fillRect(structures.x[index]! - w, structures.y[index]! - h, w * 2, h * 2);
            context.strokeStyle = css(color, 1);
            context.lineWidth = 2 * line;
            context.strokeRect(structures.x[index]! - w, structures.y[index]! - h, w * 2, h * 2);
            // 发射井的充能和设施的占领进度，都从正上方顺时针走。
            const [share, by] = structures.claim[index]! > 0 ? [structures.claim[index]!, structures.claimant[index]!] : [structures.arm[index]!, 0];
            if (share > 0) {
                context.strokeStyle = by === 0 ? "#ff5c38" : css(playerColor(scene, by), 1);
                context.lineWidth = 3 * line;
                context.beginPath();
                context.arc(structures.x[index]!, structures.y[index]!, half * 1.5, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * share) / 1000);
                context.stroke();
            }
            if (kind === "fort" || kind === "supply_station") {
                context.fillStyle = "rgba(25,32,37,0.83)";
                const x = structures.x[index]!, y = structures.y[index]!;
                if (kind === "fort") context.fillRect(x - 0.65 * half, y - 0.65 * half, 1.3 * half, 1.3 * half);
                else for (const sign of [-1, 1]) context.fillRect(x + (sign * 0.4 - 0.22) * half, y - 0.65 * half, 0.44 * half, 1.3 * half);
            }
            if (view.layers.network && structures.cut[index]! > 0) {
                context.strokeStyle = "rgba(255, 140, 31, 0.9)";
                context.lineWidth = 2.5 * line;
                context.beginPath();
                context.arc(structures.x[index]!, structures.y[index]!, Math.max(half * 1.5, 8 * line), 0, Math.PI * 2);
                context.stroke();
            }
        }
        const units = next.units;
        for (let index = 0; index < units.rows; index += 1) {
            if (units.order[index] === CODES.order.sheltered || !visibleTo(units.seen[index]!, units.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const radius = unitRadius(scene, units.kind[index]!);
            const x = view.units.x[index]!;
            const y = view.units.y[index]!;
            const angle = view.units.angle[index]!;
            // 天上飞的画成空心圆。
            const aloft = scene.rules.units[scene.unit_kinds[units.kind[index]!]!]?.mobility === "air";
            context.fillStyle = css(playerColor(scene, units.owner[index]!), aloft ? 0.3 : 1);
            context.beginPath();
            context.arc(x, y, radius, 0, Math.PI * 2);
            context.fill();
            if (aloft) {
                context.strokeStyle = css(playerColor(scene, units.owner[index]!), 1);
                context.lineWidth = 3 * line;
                context.stroke();
            }
            context.strokeStyle = "#0d1014";
            context.lineWidth = 2 * line;
            context.beginPath();
            context.moveTo(x, y);
            context.lineTo(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius);
            context.stroke();
            if (units.id[index] === view.selected) {
                context.strokeStyle = "#ffffff";
                context.beginPath();
                context.arc(x, y, radius, 0, Math.PI * 2);
                context.stroke();
            }
        }
        const reach = scene.rules.strike?.radius ?? 0;
        context.strokeStyle = "#ff5c38";
        context.lineWidth = 2.5 * line;
        for (let index = 0; index < next.strikes.rows; index += 1) {
            const { x, y, from_x, from_y } = next.strikes;
            const progress = Math.max(airborneSeconds(view, index) * 1000 / (scene.rules.strike?.flight_ms ?? 1), 0);
            context.beginPath();
            context.arc(x[index]!, y[index]!, reach, 0, Math.PI * 2);
            context.moveTo(from_x[index]!, from_y[index]!);
            context.lineTo(from_x[index]! + (x[index]! - from_x[index]!) * progress, from_y[index]! + (y[index]! - from_y[index]!) * progress);
            context.stroke();
        }
        eachRecent(view, 4, (frame, age) => {
            context.lineWidth = 2 * line;
            for (let index = 0; index < frame.shots.rows; index += 1) {
                if (!pointVisible(view, frame.shots.from_x[index]!, frame.shots.from_y[index]!)) {
                    continue;
                }
                context.strokeStyle = `rgba(255, 236, 160, ${1 - age / 4})`;
                context.beginPath();
                context.moveTo(frame.shots.from_x[index]!, frame.shots.from_y[index]!);
                context.lineTo(frame.shots.to_x[index]!, frame.shots.to_y[index]!);
                context.stroke();
            }
        });
        eachRecent(view, 16, (frame, age) => {
            for (let index = 0; index < frame.events.rows; index += 1) {
                const struck = frame.events.what[index] === CODES.what.struck || frame.events.what[index] === CODES.what.intercepted;
                if ((!struck && frame.events.what[index] !== CODES.what.vanished) || !pointVisible(view, frame.events.x[index]!, frame.events.y[index]!)) {
                    continue;
                }
                context.strokeStyle = `rgba(255, 140, 60, ${1 - age / 16})`;
                context.lineWidth = 3 * line;
                context.beginPath();
                context.arc(frame.events.x[index]!, frame.events.y[index]!, struck ? reach * (0.4 + age / 16) : 600 + age * 120, 0, Math.PI * 2);
                context.stroke();
            }
        });
        context.setTransform(1, 0, 0, 1, 0, 0);
    }

    private ownerOf(frame: View["next"], id: number): number {
        const structures = frame.structures;
        for (let index = 0; index < structures.rows; index += 1) {
            if (structures.id[index] === id) {
                return structures.owner[index]!;
            }
        }
        return 0;
    }

    // 桥面只有占地的一半宽（规则 5.5）。
    private halves(half: number, deck: number): [number, number] {
        return deck === CODES.deck.across ? [half, half / 2] : deck === CODES.deck.down ? [half / 2, half] : [half, half];
    }

    private halfOf(scene: Scene, kind: number): number {
        const size = scene.rules.structures[scene.structure_kinds[kind]!]?.size ?? 4;
        return (size * scene.map.cell) / 2;
    }

    ground(camera: Camera, x: number, y: number): [number, number] {
        return toWorld(camera, { width: this.width, height: this.height }, x, y);
    }

    project(camera: Camera, x: number, y: number): [number, number] {
        return toScreen(camera, { width: this.width, height: this.height }, x, y);
    }

    pick(x: number, y: number): Pick {
        const [wx, wy] = toWorld(this.camera, { width: this.width, height: this.height }, x, y);
        return { x: wx, y: wy, id: this.last === undefined ? 0 : pickAt(this.last, wx, wy, (4 * this.camera.span) / this.width) };
    }

    dispose(): void {
        this.canvas.remove();
        this.context = undefined;
    }
}

export function create(): Renderer {
    return new CanvasRenderer();
}
