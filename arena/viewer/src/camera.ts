export interface Camera {
    x: number;
    y: number;
    span: number;
}

// rise 是电影视角里画面中心离地抬高的格数，拍天上的东西时用。
export interface Lens {
    cinematic: boolean;
    bearing: number;
    elevation: number;
    rise: number;
}

export const CINEMA_ELEVATION = (15 * Math.PI) / 180;

export interface Shot {
    camera: Camera;
    bearing: number;
    elevation: number;
}

export function readShot(value: string | null): Shot | undefined {
    if (!value) return;
    const parts = value.split(",");
    if (parts.length !== 5 || parts.some(v => !v.trim())) return;
    const [x, y, span, turn, tilt] = parts.map(Number) as [number, number, number, number, number];
    if (![x, y, span, turn, tilt].every(Number.isFinite) || x < 0 || y < 0 || span <= 0 || tilt < 5 || tilt > 60) return;
    return { camera: { x, y, span }, bearing: (turn % 360) * Math.PI / 180, elevation: tilt * Math.PI / 180 };
}

export interface Viewport {
    width: number;
    height: number;
}

const MIN_SPAN_CELLS = 20;
const CINEMA_MIN_SPAN_CELLS = 4.5;

export function clampCamera(camera: Camera, extent: number, cell: number, cinematic: boolean): Camera {
    const min = cinematic ? CINEMA_MIN_SPAN_CELLS : MIN_SPAN_CELLS;
    const span = Math.min(Math.max(camera.span, min * cell), extent * 4);
    return {
        x: Math.min(Math.max(camera.x, 0), extent),
        y: Math.min(Math.max(camera.y, 0), extent),
        span,
    };
}

export function zoomAt(camera: Camera, point: { x: number; y: number }, factor: number): Camera {
    return {
        x: point.x + (camera.x - point.x) * factor,
        y: point.y + (camera.y - point.y) * factor,
        span: camera.span * factor,
    };
}

export function toScreen(camera: Camera, viewport: Viewport, x: number, y: number): [number, number] {
    const scale = viewport.width / camera.span;
    return [(x - camera.x) * scale + viewport.width / 2, (y - camera.y) * scale + viewport.height / 2];
}

export function toWorld(camera: Camera, viewport: Viewport, px: number, py: number): [number, number] {
    const scale = camera.span / viewport.width;
    return [(px - viewport.width / 2) * scale + camera.x, (py - viewport.height / 2) * scale + camera.y];
}
