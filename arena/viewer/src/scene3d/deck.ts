export interface Crossing {
    x: number;
    z: number;
    dx: number;
    dz: number;
    half: number;
    width: number;
}

export const APPROACH = 2.05;
export const DECK = 0.32;
export const BANK = 1.42;
export const DROP = 1.41;

export function deckLevel(b: Crossing, along: number): number {
    return DECK * Math.min(1, Math.max(0, (b.half - Math.abs(along)) / APPROACH));
}

export function onDeck(spans: readonly Crossing[], x: number, z: number): number | undefined {
    for (let i = 0; i < spans.length; i++) {
        const b = spans[i]!;
        const u = x - b.x;
        const v = z - b.z;
        if (Math.abs(u) > 10 || Math.abs(v) > 10 || Math.abs(v * b.dx - u * b.dz) > b.width + BANK) continue;
        const along = u * b.dx + v * b.dz;
        const end = Math.max(0, Math.abs(along) - b.half);
        const edge = Math.max(0, Math.abs(v * b.dx - u * b.dz) - b.width);
        if (edge + end > BANK) continue;
        return deckLevel(b, along) - (edge + end) * DROP / BANK;
    }
    return undefined;
}
