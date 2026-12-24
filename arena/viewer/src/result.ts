import { teamColor } from "./palette.js";
import type { Scene } from "./scene.js";
import type { Frame } from "./schema.js";
import { element, formatTime, ink, places, swatch, teamLabel, type Place } from "./ui.js";

export interface Ranked {
    team: number;
    rank: number;
}

function reasonText(scene: Scene, reason: string, rows: readonly Place[]): string {
    if (reason === "vp") return `胜利点先到 ${scene.vp_goal} 分`;
    if (reason === "core_kill") return "摧毁了所有对手的核心";
    if (reason === "time") return rows.length > 1 && rows[0]!.vp === rows[1]!.vp ? "时间用完时胜利点打平，靠净资产更高" : "时间用完时胜利点最高";
    return "比赛结束";
}

// 播到最后一刻时的结算：谁赢了、怎么赢的、各队的名次和胜利点。
export class Result {
    private dismissed = false;

    // ranking 是站点给出的正式名次，没有时按画面上的胜利点和净资产排。
    constructor(
        private readonly node: HTMLElement,
        private readonly scene: Scene,
        private readonly ranking: readonly Ranked[],
    ) {}

    dismiss(): void {
        this.dismissed = true;
        this.node.hidden = true;
    }

    // 刚出现的那一帧返回真。
    update(frame: Frame, finished: boolean): boolean {
        if (!finished) {
            this.dismissed = false;
            if (!this.node.hidden) this.node.hidden = true;
            return false;
        }
        if (!this.node.hidden || this.dismissed) return false;
        this.render(frame);
        this.node.hidden = false;
        return true;
    }

    private render(frame: Frame): void {
        const { scene, node } = this;
        const outcome = scene.result;
        const official = (team: number): number => this.ranking.find((entry) => entry.team === team)?.rank ?? Infinity;
        const won = (team: number): number => Number(team === outcome?.winner_team);
        const rows = places(frame).sort((a, b) => (official(a.team) === official(b.team) ? won(b.team) - won(a.team) : official(a.team) - official(b.team)));
        const title = node.querySelector("h2")!;
        const verdict = node.querySelector("p")!;
        const length = formatTime(scene, outcome?.tick ?? scene.last_tick);
        const winner = rows.find((row) => row.team === outcome?.winner_team);
        if (winner !== undefined) {
            const name = element("b", teamLabel(scene, winner.team), "");
            name.style.color = ink(teamColor(winner.team));
            title.replaceChildren(name, " 获胜");
            verdict.textContent = `${reasonText(scene, outcome!.reason, rows)}，全场 ${length}。`;
        } else {
            title.textContent = outcome === null ? "回放结束" : "平局";
            verdict.textContent = outcome === null ? "这份回放没有记录比赛结果。" : `胜利点和净资产都一样，全场 ${length}。`;
        }
        node.querySelector("ol")!.replaceChildren(
            ...rows.map((row, index) => {
                const item = element("li", "", "");
                const rank = official(row.team);
                item.append(element("span", String(Number.isFinite(rank) ? rank : index + 1), "rank"), swatch(ink(teamColor(row.team)), "swatch"), element("span", teamLabel(scene, row.team), "name"));
                if (row.out) item.append(element("small", "核心被毁", ""));
                item.append(element("b", String(row.vp), ""));
                return item;
            }),
        );
    }
}
