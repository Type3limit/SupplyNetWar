import { findIndex } from "./frame.js";
import type { Scene } from "./scene.js";
import { CODES, type Frame } from "./schema.js";

const NAMES: Record<string, string> = {
    core: "核心",
    relay: "中继塔",
    extractor: "采集站",
    hubstation: "枢纽站",
    factory: "兵工厂",
    turret: "炮塔",
    depot: "储能站",
    battery: "重炮台",
    outpost: "野战节点",
    wall: "墙体",
    tree: "树木",
    house: "民居",
    bunker: "速射堡",
    lance: "重击塔",
    fort: "野战工事",
    supply_station: "补给站",
    scout: "侦察车",
    sapper: "工兵",
    infantry: "步兵",
    raider: "游骑",
    heavy: "重甲",
    siege: "攻城炮",
    truck: "补给车",
    pioneer: "前进车",
    grid: "在网",
    island: "孤岛",
    none: "无电",
};

const ORDER_NAME = ["待命", "移动", "攻击移动", "巡逻", "攻击", "跟随", "原地驻守", "夺取", "进入驻地", "驻守中", "清障"];

export function named(identifier: string | undefined): string {
    return identifier === undefined ? "?" : (NAMES[identifier] ?? identifier);
}

export function playerName(scene: Scene, id: number): string {
    if (id === 0) return "中立";
    return scene.players.find((player) => player.id === id)?.name ?? `选手 ${id}`;
}

function cells(value: number | undefined): string {
    return `${Number(((value ?? 0) / 1000).toFixed(2))} 格`;
}

function seconds(ms: number | undefined): string {
    return `${Number(((ms ?? 0) / 1000).toFixed(2))} 秒`;
}

// Why: 作用里的数值取自场景里的 rules.json，规则改了说明跟着变（《引擎实现说明》8.6）。
export function roleOf(scene: Scene, kind: string): string {
    const rules = scene.rules;
    const spec = rules.units[kind] ?? rules.structures[kind];
    const weapon = `攻击 ${spec?.attack ?? 0}，每 ${seconds(spec?.cooldown_ms)}一次`;
    switch (kind) {
        case "core":
            return `电网的源头，每秒产 ${rules.economy.core_income} 点能量，能训练步兵和补给车；${weapon}，射程 ${cells(spec?.range)}；被毁的选手出局`;
        case "relay":
            return `延伸电网：${cells(rules.network.link_range)}以内的本队建筑自动连线`;
        case "extractor":
            return `建在矿脉上，在网工作时每秒采 ${rules.economy.extractor_income} 点能量，采完为止`;
        case "hubstation":
            return `建在枢纽上，在网工作时每秒给队伍 ${rules.economy.hub_vp} 点胜利点`;
        case "factory":
            return `训练${(spec?.trains ?? []).map(named).join("、")}`;
        case "turret":
            return `自动攻击 ${cells(spec?.range)}以内的敌人，${weapon}`;
        case "depot":
            return `在网工作时每秒充 ${spec?.charge_rate ?? 0} 点电，最多 ${spec?.charge_max ?? 0} 点；和核心断开后给所在的孤岛供电`;
        case "battery":
            return `远程炮台，射程 ${cells(spec?.min_range)}到 ${cells(spec?.range)}，${weapon}`;
        case "tree":
            return "阻挡双方通行和建造，指定攻击可清除";
        case "house":
            return `步兵驻守时射程增加 ${cells(rules.map.garrison_range_bonus)}，耐久降至 ${rules.map.evacuate_hp_pct}% 时撤离`;
        case "scout":
            return `无武装侦察车，视野 ${cells(spec?.vision)}，速度 ${cells(spec?.speed)}/秒`;
        case "sapper":
            if (rules.engineering) return `清理中立树木和空民居，可在 ${cells(rules.engineering.build_range)}内修筑工事或补给站`;
            return `短程清障，建筑伤害倍率 ${spec?.structure_damage_pct}%`;
        case "fort":
            return `可驻守 ${rules.engineering?.fort_capacity} 名步兵。每次受击时，一名驻守者承受 ${rules.engineering?.fort_damage_pct}% 的伤害。耐久降至 ${rules.map.evacuate_hp_pct}% 时撤离`;
        case "supply_station":
            return `只接收友方补给车运输的口粮，供应半径 ${cells(rules.engineering?.station_range)}，每车每秒最多卸载 ${rules.engineering?.unload_rate} 份`;
        case "bunker":
            return `近距速射，射程 ${cells(spec?.range)}，${weapon}`;
        case "lance":
            return `远距重击，射程 ${cells(spec?.min_range)} 至 ${cells(spec?.range)}，${weapon}`;
        case "wall":
            return "阻挡双方移动，可绕行或摧毁。远程攻击可越墙。";
        case "outpost":
            return `前进车展开而成，像储能站一样存电，可以作为建造的依托`;
        case "infantry":
            return `基础兵种，${weapon}，射程 ${cells(spec?.range)}，速度 ${cells(spec?.speed)}/秒`;
        case "raider":
            return `快速袭扰，速度 ${cells(spec?.speed)}/秒，打建筑的伤害是 ${spec?.structure_damage_pct ?? 100}%`;
        case "heavy":
            return `重甲，生命 ${spec?.hp ?? 0}，护甲 ${spec?.armor ?? 0}，${weapon}`;
        case "siege":
            return `攻城炮，射程 ${cells(spec?.min_range)}到 ${cells(spec?.range)}，${weapon}`;
        case "truck":
            return `在补给范围内装货，给 ${cells(rules.supply.truck_range)}以内缺口粮的友方单位送口粮`;
        case "pioneer":
            return `展开成野战节点`;
        default:
            return "";
    }
}

export interface Description {
    title: string;
    owner: number;
    role: string;
    lines: string[];
}

export function describeObject(scene: Scene, frame: Frame, id: number, perspective: number): Description | undefined {
    const unit = findIndex(frame.units.id, frame.units.rows, id);
    if (unit >= 0) {
        const u = frame.units;
        const kind = scene.unit_kinds[u.kind[unit]!] ?? "";
        const lines = [`生命 ${u.hp[unit]} / ${u.hp_max[unit]}`, `指令 ${ORDER_NAME[u.order[unit]!] ?? "?"}`];
        lines.push(`碰撞半径 ${cells(scene.rules.units[kind]?.radius)}`);
        if (u.rations_max[unit]! > 0) {
            const starved = (u.state[unit]! & CODES.unit_state.starved) !== 0;
            lines.push(`口粮 ${u.rations[unit]} / ${u.rations_max[unit]}${starved ? "（断粮）" : ""}`);
        }
        const cargo = scene.rules.units[kind]?.cargo ?? 0;
        if (cargo > 0) {
            lines.push(`货量 ${u.cargo[unit]} / ${cargo}`);
        }
        return { title: `${named(kind)} #${id}`, owner: u.owner[unit]!, role: roleOf(scene, kind), lines };
    }
    const structure = findIndex(frame.structures.id, frame.structures.rows, id);
    if (structure < 0) {
        return undefined;
    }
    const s = frame.structures;
    const kind = scene.structure_kinds[s.kind[structure]!] ?? "";
    const state = s.state[structure]!;
    const built = (state & CODES.structure_state.built) !== 0;
    const lines = [`生命 ${s.hp[structure]} / ${s.hp_max[structure]}`];
    if (!built) {
        lines.push(`施工 ${Math.round(s.progress[structure]! / 10)}%`);
    } else if (kind === "house" || kind === "fort") {
        let count = 0;
        const u = frame.units;
        for (let i = 0; i < u.rows; i++) {
            if (u.order[i] === CODES.order.sheltered && u.order_x[i] === id) count++;
        }
        const closed = s.hp[structure]! * 100 <= s.hp_max[structure]! * (scene.rules.map.evacuate_hp_pct ?? 0);
        const owner = s.owner[structure]!;
        const enemy = perspective !== 0 && owner !== 0 && scene.teamOf.get(owner) !== perspective;
        const capacity = kind === "fort" ? scene.rules.engineering?.fort_capacity : scene.rules.map.garrison_capacity;
        lines.push(closed ? "耐久过低，禁止驻守" : enemy ? (kind === "fort" ? "敌方工事" : "敌方驻守") : `驻守 ${count} / ${capacity}`);
    } else if (kind === "supply_station") {
        if (perspective === 0 || scene.teamOf.get(s.owner[structure]!) === perspective) {
            lines.push(`口粮 ${s.charge[structure]} / ${scene.rules.engineering?.station_capacity}`);
            if (!s.charge[structure]) lines.push("等待补给车卸货");
        }
    } else if (kind === "wall" || kind === "tree") {
        lines.push("无需供电");
    } else {
        const status = (state & CODES.structure_state.rebooting) !== 0 ? "，重启中" : (state & CODES.structure_state.working) !== 0 ? "，工作中" : "，不工作";
        lines.push(`供电 ${named(scene.power_names[s.power[structure]!])}${status}`);
    }
    const charge = scene.rules.structures[kind]?.charge_max ?? 0;
    if (built && charge > 0) {
        lines.push(`电量 ${s.charge[structure]} / ${charge}`);
    }
    if (s.training[structure] !== CODES.no_training) {
        lines.push(`训练 ${named(scene.unit_kinds[s.training[structure]!])} ${Math.round(s.training_progress[structure]! / 10)}%`);
    }
    if (s.cut[structure]! > 0) {
        lines.push(`割点：被毁后 ${s.cut[structure]} 座建筑离网`);
    }
    return { title: `${named(kind)} #${id}${built ? "" : "（工地）"}`, owner: s.owner[structure]!, role: roleOf(scene, kind), lines };
}
