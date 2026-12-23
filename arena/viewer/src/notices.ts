import { playerColor, type Rgb } from "./palette.js";
import { visibleTo, type View } from "./renderer.js";
import { named } from "./roles.js";
import { CODES } from "./schema.js";

// 写在战场上的短句。row 是说的哪座建筑，导弹的落点没有建筑，是 -1。
export interface Notice {
    row: number;
    x: number;
    y: number;
    text: string;
    color: Rgb;
}

export const DANGER: Rgb = [1, 0.36, 0.22];

// Why: 导弹、发射井和中立设施决定双方接下来往哪走，光看圈和环分不清是什么、还差多久，三套画面都把字写出来（规则 5.9、5.10）。
export function notices(view: View): Notice[] {
    const { scene } = view;
    const { strikes, structures: s } = view.next;
    const found: Notice[] = [];
    for (let i = 0; i < strikes.rows; i += 1) {
        found.push({ row: -1, x: strikes.x[i]!, y: strikes.y[i]!, text: `导弹 ${Math.ceil(strikes.left_ms[i]! / 1000)} 秒`, color: DANGER });
    }
    const facilities = new Set(scene.map.facilities.map((facility) => facility.kind));
    for (let i = 0; i < s.rows; i += 1) {
        const kind = scene.structure_kinds[s.kind[i]!]!;
        const facility = facilities.has(kind);
        if ((!facility && kind !== "silo") || !visibleTo(s.seen[i]!, s.owner[i]!, scene, view.perspective)) continue;
        if ((s.state[i]! & CODES.structure_state.built) === 0) continue;
        const claimed = s.claim[i]! > 0;
        const share = Math.floor((claimed ? s.claim[i]! : s.arm[i]!) / 10);
        const text = facility ? named(kind) + (claimed ? ` 占领 ${share}%` : "") : share >= 100 ? "导弹就绪" : `导弹充能 ${share}%`;
        found.push({ row: i, x: s.x[i]!, y: s.y[i]!, text, color: playerColor(scene, claimed ? s.claimant[i]! : s.owner[i]!) });
    }
    return found;
}
