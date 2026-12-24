import { mapTitle } from "./roles.js";
import type { Scene } from "./scene.js";
import { teamColor } from "./palette.js";
import { element, ink, teamLabel } from "./ui.js";

const STAY_MS = 2100;
const LEAVE_MS = 600;

export interface Side {
    name: string;
    color: string;
}

export function sidesOf(scene: Scene): Side[] {
    return scene.teams.map((team) => ({ name: teamLabel(scene, team.id), color: ink(teamColor(team.id)) }));
}

function matchup(scene: Scene): string {
    const alone = scene.teams.every((team) => team.members.length === 1);
    if (scene.teams.length === 2 && alone) return "一对一";
    return alone ? `${scene.players.length} 人混战` : `${scene.teams.length} 队 ${scene.players.length} 人`;
}

// 载入时报对阵和地图，战场出来以后多留两秒再退下。
export class Opening {
    constructor(private readonly node: HTMLElement) {}

    announce(sides: readonly Side[], scene: Scene | undefined): void {
        const title = element("h2", "", "");
        sides.forEach((side, index) => {
            if (index > 0) title.append(element("span", "对", "versus"));
            const name = element("b", side.name, "");
            name.style.color = side.color;
            title.append(name);
        });
        this.node.replaceChildren(title);
        if (scene !== undefined) this.node.append(element("p", `${mapTitle(scene.map.label)} · ${scene.map.side}×${scene.map.side} · ${matchup(scene)}`, ""));
        this.node.hidden = false;
    }

    // linger 为假时立刻退下：链接指定了暂停或机位，是要看固定的画面。
    leave(linger: boolean): void {
        this.node.classList.add("live");
        window.setTimeout(() => this.node.classList.add("leaving"), linger ? STAY_MS : 0);
        window.setTimeout(() => (this.node.hidden = true), linger ? STAY_MS + LEAVE_MS : 0);
    }
}
