import { findIndex } from "./frame.js";
import { hubWorth, type Scene } from "./scene.js";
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
    wall: "围墙",
    tree: "树木",
    house: "民居",
    bunker: "速射堡",
    lance: "重击塔",
    fort: "野战工事",
    supply_station: "补给站",
    watchtower: "观察哨",
    bridge: "桥",
    airfield: "机场",
    silo: "导弹发射井",
    power_plant: "电厂",
    radar_station: "雷达站",
    reach: "延伸线路", reinforced: "加固中继", yield: "提高产分", reserve: "强化应急供电",
    speed: "加速生产", economy: "降低造价", rapid: "缩短攻击间隔", impact: "提高单次伤害",
    capacity: "增设驻军位", cover: "加强防护", radius: "扩大供应范围", storage: "增加库存",
    scout: "侦察车",
    sapper: "工兵",
    infantry: "步兵",
    assault: "突击兵",
    destroyer: "歼击车",
    raider: "游骑",
    heavy: "重甲",
    siege: "攻城炮",
    truck: "补给车",
    pioneer: "前进车",
    gunship: "武装直升机",
    flak: "防空车",
    grid: "在网",
    island: "孤岛",
    none: "无电",
};

const ORDER_NAME = ["待命", "移动", "攻击移动", "巡逻", "攻击", "跟随", "原地驻守", "夺取", "进入驻地", "驻守中", "清障"];

export function named(identifier: string | undefined): string {
    return identifier === undefined ? "?" : (NAMES[identifier] ?? identifier);
}

// Why: 内置陪练的名字后面带着一长串参数，放进字幕和事件里比内容还长。去掉参数后双方仍不重名就只显示前面的名字，完整的名字在战况面板上悬停可见。
export function playerName(scene: Scene, id: number): string {
    if (id === 0) return "中立";
    const name = scene.players.find((player) => player.id === id)?.name ?? `选手 ${id}`;
    const short = name.split(":")[0]!;
    const clear = short !== "" && scene.players.every((player) => player.id === id || player.name?.split(":")[0] !== short);
    return clear ? short : name;
}

// 生成器给的地图风格标签，写成看得懂的话；旧回放里别的写法原样显示。
const MAP_STYLES: Record<string, string> = { open: "开阔", choke: "隘口", rich: "富矿", poor: "贫矿", central: "集中", spread: "分散" };

export function mapTitle(label: string): string {
    return label.split("-").map((part) => MAP_STYLES[part] ?? part).join("·");
}

function cells(value: number | undefined): string {
    return `${Number(((value ?? 0) / 1000).toFixed(2))} 格`;
}

function seconds(ms: number | undefined): string {
    return `${Number(((ms ?? 0) / 1000).toFixed(2))} 秒`;
}

// 战果到几个时是几级军衔。
export const RANKS = [3, 6, 10] as const;

export function rankOf(kills: number): number {
    return RANKS.filter((least) => kills >= least).length;
}

// Why: 作用里的数值取自场景里的 rules.json，规则改了说明跟着变（《引擎实现说明》8.6）。
export function roleOf(scene: Scene, kind: string, branch?: string): string {
    const rules = scene.rules;
    const spec = rules.units[kind] ?? rules.structures[kind];
    const t = rules.tactics;
    const damage = Math.floor((spec?.attack ?? 0) * (branch === "impact" && t ? t.impact_pct : 100) / 100);
    const delay = Math.ceil((spec?.cooldown_ms ?? 0) * (branch === "rapid" && t ? t.cooldown_pct : 100) / 100);
    const weapon = `攻击 ${damage}，每 ${seconds(delay)}一次`;
    const wheels = rules.units[kind]?.mobility === "vehicle" ? "。过河只能走桥和浅滩" : "";
    const flak = Object.entries({ ...rules.structures, ...rules.units }).filter(([, other]) => other.anti_air).map(([name]) => named(name));
    const suppress = rules.combat.suppress;
    const loss = rules.combat.core_loss;
    const shield = rules.strike?.intercept;
    switch (kind) {
        case "core":
            return `电网的源头，每秒产 ${rules.economy.core_income} 点能量，能训练步兵和补给车；${weapon}，射程 ${cells(spec?.range)}${loss ? `，每 ${seconds(loss.window_ms)}最多掉 ${loss.hp} 点耐久` : ""}；被毁的选手出局`;
        case "relay":
            return `延伸电网：${cells(rules.network.link_range + (branch === "reach" && t ? t.relay_bonus : 0))}以内的本队建筑自动连线`;
        case "extractor":
            return `建在矿脉上，在网工作时每秒采 ${rules.economy.extractor_income} 点能量，采完为止`;
        case "hubstation":
            return `建在枢纽上，在网工作时每秒给队伍 ${rules.economy.hub_vp * (branch === "yield" && t ? t.yield_pct : 100) / 100} 点胜利点`;
        case "factory":
        case "airfield":
            return `训练${(spec?.trains ?? []).map(named).join("、")}`;
        case "turret":
            return `自动攻击 ${cells(spec?.range)}以内的敌人${spec?.anti_air ? "，也打得到空中" : ""}，${weapon}`;
        case "bridge":
            return "跨河的通路，架好后归中立，双方都能走，也都能炸断；工兵可以再架";
        case "silo":
            return `充能 ${seconds(rules.strike?.charge_ms)}后可以发射一枚导弹，飞行 ${seconds(rules.strike?.flight_ms)}，落点 ${cells(rules.strike?.radius)}以内造成 ${rules.strike?.damage} 点伤害。充能进度和落点双方都看得见${shield ? "，落点在防空车射程内会被拦截" : ""}`;
        case "power_plant":
            return `中立设施，步兵占领 ${seconds(rules.facilities?.claim_ms)}后每秒给占领方 ${rules.facilities?.plant_income} 点能量，打不坏`;
        case "radar_station":
            return `中立设施，步兵占领 ${seconds(rules.facilities?.claim_ms)}后给占领方 ${cells(rules.facilities?.radar_vision)}的视野，打不坏`;
        case "gunship":
            return `武装直升机，山和河都能飞越，只有${flak.join("、")}打得到它，${weapon}，射程 ${cells(spec?.range)}，打建筑的伤害是 ${spec?.structure_damage_pct ?? 100}%`;
        case "flak":
            return `防空车，只打空中，${weapon}，射程 ${cells(spec?.range)}${shield ? `。导弹落地前 ${seconds(shield.window_ms)}，落点在射程内就会开火拦截，打满 ${shield.hp} 点伤害拦下` : ""}${wheels}`;
        case "depot":
            return `在网工作时每秒充 ${spec?.charge_rate ?? 0} 点电，最多 ${spec?.charge_max ?? 0} 点；和核心断开后给所在的孤岛供电`;
        case "battery":
            return `远程炮台，射程 ${cells(spec?.min_range)}到 ${cells(spec?.range)}，${weapon}`;
        case "tree":
            return "阻挡双方通行和建造，指定攻击可清除";
        case "house":
            return `步兵驻守时射程增加 ${cells(rules.map.garrison_range_bonus)}，耐久降至 ${rules.map.evacuate_hp_pct}% 时撤离`;
        case "scout":
            return `无武装侦察车，视野 ${cells(spec?.vision)}，速度 ${cells(spec?.speed)}/秒${wheels}`;
        case "sapper":
            if (rules.engineering?.wall_support_range) return `可清障、拆敌墙、回收物资和修筑工事。在己方已完工围墙中心 ${cells(rules.engineering.wall_support_range)}内可修建防御塔，塔仍需供电`;
            if (rules.tactics) return "可清障，在 " + cells(rules.tactics.recover_radius) + " 内回收物资，修筑工事、补给站或观察哨";
            if (rules.engineering) return `清理中立树木和空民居，可在 ${cells(rules.engineering.build_range)}内修筑工事或补给站`;
            return `短程清障，建筑伤害倍率 ${spec?.structure_damage_pct}%`;
        case "fort":
            return `可驻守 ${(rules.engineering?.fort_capacity ?? 0) + (branch === "capacity" && t ? t.fort_slots : 0)} 名步兵。每次受击时，一名驻守者承受 ${branch === "cover" && t ? t.cover_damage_pct : rules.engineering?.fort_damage_pct}% 的伤害。耐久降至 ${rules.map.evacuate_hp_pct}% 时撤离`;
        case "watchtower":
            return "视野 " + cells(rules.tactics?.watch_radius) + "，全队共享，无需供电";
        case "supply_station":
            return `只接收友方补给车运输的口粮，供应半径 ${cells((rules.engineering?.station_range ?? 0) + (branch === "radius" && t ? t.station_bonus : 0))}，每车每秒最多卸载 ${rules.engineering?.unload_rate} 份`;
        case "bunker":
            return `近距速射，射程 ${cells(spec?.range)}，${weapon}${suppress ? `。打中步兵时，它周围 ${cells(suppress.radius)}的步兵移动和射击都减到 ${suppress.pct}%` : ""}`;
        case "lance":
            return `远距重击，无视护甲，射程 ${cells(spec?.min_range)} 至 ${cells(spec?.range)}，${weapon}`;
        case "wall":
            if (rules.engineering?.wall_support_range) return `零维护费，阻挡双方地面单位。工兵可拆墙，己方工兵在 ${cells(rules.engineering.wall_support_range)}内修筑工事和观察哨的速度加倍`;
            return "阻挡双方移动，可绕行或摧毁。远程攻击可越墙。";
        case "outpost":
            return `前进车展开而成，像储能站一样存电，可以作为建造的依托`;
        case "destroyer":
            return `直射车辆，射程 ${cells(spec?.min_range)}至 ${cells(spec?.range)}，视野 ${cells(spec?.vision)}，${weapon}${wheels}`;
        case "assault":
            return `近战步兵，可涉水，速度 ${cells(spec?.speed)}/秒，射程 ${cells(spec?.range)}，${weapon}，对建筑造成 ${spec?.structure_damage_pct}% 伤害`;
        case "infantry":
            return `基础兵种，${weapon}，射程 ${cells(spec?.range)}，速度 ${cells(spec?.speed)}/秒。能进民居、涉水、占领设施，也能打空中`;
        case "raider":
            return `快速袭扰，速度 ${cells(spec?.speed)}/秒，打建筑的伤害是 ${spec?.structure_damage_pct ?? 100}%${wheels}`;
        case "heavy":
            return `重甲，生命 ${spec?.hp ?? 0}，护甲 ${spec?.armor ?? 0}，${weapon}。被两面夹击时护甲失效${wheels}`;
        case "siege":
            return `攻城炮，射程 ${cells(spec?.min_range)}到 ${cells(spec?.range)}，${weapon}。炮弹越过山，要有友军报点${wheels}`;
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
        if (u.state[unit]! & CODES.unit_state.concealed) lines.push("林地隐蔽，开火或移动后暴露");
        if (u.state[unit]! & CODES.unit_state.flanked) lines.push("被两面夹击，护甲失效");
        if (u.state[unit]! & CODES.unit_state.suppressed) lines.push("被压制，移动和射击变慢");
        if (u.kills[unit]! > 0) lines.push(`战果 ${u.kills[unit]}`);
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
    const branch = scene.upgrade_names?.[s.upgrade?.[structure]! - 1];
    const t = scene.rules.tactics;
    const state = s.state[structure]!;
    const built = (state & CODES.structure_state.built) !== 0;
    const lines = [`生命 ${s.hp[structure]} / ${s.hp_max[structure]}`];
    if (branch) lines.push("升级 · " + named(branch));
    if (state & CODES.structure_state.overdrive) lines.push("超载中");
    if (t && branch === "speed") lines.push("训练速度 " + t.train_pct + "%");
    if (t && branch === "economy") lines.push("生产成本 " + t.cost_pct + "%");
    if (t && branch === "reinforced") lines.push("重启时间 " + t.reboot_pct + "%");
    if (kind === "hubstation") lines.push(`枢纽分值 ${hubWorth(scene, frame.tick, s.x[structure]!, s.y[structure]!)}%`);
    if (t && built && kind === "hubstation" && (!perspective || scene.teamOf.get(s.owner[structure]!) === perspective)) {
        lines.push("应急供电 " + s.emergency_seconds[structure] + " 秒 · 产分 " + (branch === "reserve" ? t.reserve_pct : t.island_pct) + "%");
    }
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
        const capacity = kind === "fort" ? (scene.rules.engineering?.fort_capacity ?? 0) + (branch === "capacity" ? t?.fort_slots ?? 0 : 0) : scene.rules.map.garrison_capacity;
        lines.push(closed ? "耐久过低，禁止驻守" : enemy ? (kind === "fort" ? "敌方工事" : "敌方驻守") : `驻守 ${count} / ${capacity}`);
    } else if (kind === "supply_station") {
        if (perspective === 0 || scene.teamOf.get(s.owner[structure]!) === perspective) {
            lines.push(`口粮 ${s.charge[structure]} / ${(scene.rules.engineering?.station_capacity ?? 0) + (branch === "storage" ? t?.stock_bonus ?? 0 : 0)}`);
            if (!s.charge[structure]) lines.push("等待补给车卸货");
        }
    } else if (kind === "power_plant" || kind === "radar_station") {
        const holder = s.holder[structure]!;
        lines.push(holder === 0 ? "无人占领" : `由 ${playerName(scene, holder)} 占领`);
        if (s.claim[structure]! > 0) lines.push(`正在被占领 ${Math.round(s.claim[structure]! / 10)}%`);
    } else if (kind === "wall" || kind === "tree" || kind === "watchtower" || kind === "bridge") {
        lines.push("无需供电");
    } else {
        const status = (state & CODES.structure_state.rebooting) !== 0 ? "，重启中" : (state & CODES.structure_state.working) !== 0 ? "，工作中" : "，不工作";
        lines.push(`供电 ${named(scene.power_names[s.power[structure]!])}${status}`);
    }
    if (built && kind === "silo") lines.push(s.arm[structure]! >= 1000 ? "充能完毕，可以发射" : `充能 ${Math.floor(s.arm[structure]! / 10)}%`);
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
    return { title: `${named(kind)} #${id}${built ? "" : "（工地）"}`, owner: s.owner[structure]!, role: roleOf(scene, kind, branch), lines };
}
