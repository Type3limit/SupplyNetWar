import type { Scene } from "./scene.js";

// Why: Okabe-Ito 色系对色弱友好，8 支队伍各取一个色相，队内按成员序号调深浅（《引擎实现说明》8.6 的配色）。
const TEAM_HUES: readonly [number, number, number][] = [
    [0.0, 0.45, 0.7],
    [0.9, 0.62, 0.0],
    [0.0, 0.62, 0.45],
    [0.8, 0.4, 0.0],
    [0.34, 0.71, 0.91],
    [0.8, 0.47, 0.65],
    [0.94, 0.89, 0.26],
    [0.85, 0.85, 0.85],
];

export type Rgb = readonly [number, number, number];

export function teamColor(team: number): Rgb {
    return TEAM_HUES[(team - 1) % TEAM_HUES.length]!;
}

export function playerColor(scene: Scene, player: number): Rgb {
    if (player === 0) return [0.71, 0.68, 0.55];
    const team = scene.teamOf.get(player) ?? 1;
    const base = teamColor(team);
    const members = scene.teams[team - 1]?.members ?? [player];
    const rank = members.indexOf(player);
    const shade = members.length <= 1 ? 1 : 1.15 - (0.35 * Math.max(rank, 0)) / (members.length - 1);
    return [Math.min(base[0] * shade, 1), Math.min(base[1] * shade, 1), Math.min(base[2] * shade, 1)];
}

export function css(color: Rgb, alpha: number): string {
    const [r, g, b] = color.map((value) => Math.round(value * 255));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
