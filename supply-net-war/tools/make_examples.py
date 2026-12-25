#!/usr/bin/env python3
"""按 rules.json 生成 examples/ 下的消息示例（init、ready、state、commands、end）。

示例是一局 2 人对战开局 2 分钟时的片段。场面是写死的，凡是由规则数值决定的字段
（生命值、口粮、收入、维护费、人口、胜利点门槛、磁暴时间表、出厂位置、速度等）都从 rules.json 计算，
所以调完数值后重新运行一次，示例就和规则一致。

用法： python3 tools/make_examples.py          （之后再运行 tools/render_docs.py）
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # 不在资料包里留下 __pycache__
sys.path.insert(0, str(Path(__file__).resolve().parent))
import render_docs  # noqa: E402  同目录下的渲染脚本

EXAMPLES_DIR = render_docs.ROOT / "examples"
LINE_WIDTH = 110
SHORT_ITEM_WIDTH = 32
COORDS_PER_CELL = 1000

# ---- 场面：地图（坐标以 1/1000 格计，格子以列号、行号计） ----
MAP_SIZE = 256
CORE = (57000, 199000)
HUBS = [(128000, 128000), (84000, 170000), (70000, 140000), (172000, 86000), (186000, 116000)]
CENTER_HUB, HIGH_HUBS = HUBS[0], (HUBS[2], HUBS[4])
ORES = [(45000, 189000), (70000, 190000), (52000, 214000)]
WALL_CELLS = {(i, j) for i in range(34, 37) for j in range(188, 192)} | {(89, 162), (90, 162)}
RIVER_CELLS = {(i, j) for i in range(50, 65) for j in (221, 222)}
NEW_CELLS = {(i, j) for i in range(87, 91) for j in (162, 163)}
PLATEAU, PLATEAU_RADIUS = (70000, 140000), 9
STORM_INTERVAL_PCT = [45, 55, 62, 70, 36, 55, 15, 68, 35]

# ---- 场面：这个决策 tick ----
SCENE_TIME_MS = 120000
ME, MY_TEAM, ENEMY, ENEMY_TEAM = 1, 1, 2, 2
CORE_ID, RELAY_ID, EXTRACTOR_A_ID, EXTRACTOR_B_ID, SITE_ID = 483920117, 1730044812, 96611270, 2001948333, 754190026
INFANTRY_A, INFANTRY_B, INFANTRY_C, NEW_INFANTRY, TRUCK = 1288405561, 310077642, 1902233410, 1544003217, 667120948
ENEMY_RAIDER, ENEMY_RELAY = 829915003, 1163300492
RELAY = (66000, 187000)
SITE = (76000, 176000)
ENEMY_RELAY_AT = (150000, 100000)
INFANTRY_A_AT, INFANTRY_B_AT, INFANTRY_C_AT = (75200, 179200), (73100, 180900), (63500, 192200)
TRUCK_AT, ENEMY_RAIDER_AT, ENEMY_RAIDER_GOAL = (73500, 183500), (79400, 175600), (90000, 168000)
SITE_TICKS_DONE = 47
TICKS_SINCE_INFANTRY_A_FIRED = 7
TRUCK_CARGO_USED = 20
INFANTRY_A_RATIONS_LOST = 3
ENERGY = 212
ENEMY_VP = 36
ORE_RESERVES = [1296, 1384, 1650]
END_SECOND = 842


def scene_tick(rules: dict) -> int:
    """场面时刻所在的决策 tick。"""
    match = rules["match"]
    decision_span_ms = match["tick_ms"] * match["decision_ticks"]
    return SCENE_TIME_MS // decision_span_ms * match["decision_ticks"] + 1


def tick_start_ms(rules: dict, tick: int) -> int:
    return (tick - 1) * rules["match"]["tick_ms"]


def footprint_cells(centre: tuple[int, int], size: int) -> set[tuple[int, int]]:
    left, top = centre[0] // COORDS_PER_CELL - size // 2, centre[1] // COORDS_PER_CELL - size // 2
    return {(i, j) for i in range(left, left + size) for j in range(top, top + size)}


def terrain_char(rules: dict, cell: tuple[int, int]) -> str:
    structures = rules["structures"]
    if any(cell in footprint_cells(hub, structures["hubstation"]["size"]) for hub in HUBS):
        return "H"
    if any(cell in footprint_cells(ore, structures["extractor"]["size"]) for ore in ORES):
        return "o"
    if cell in WALL_CELLS:
        return "#"
    return "~" if cell in RIVER_CELLS else "."


def terrain_segments(rules: dict, cells: set[tuple[int, int]]) -> list[list]:
    """接口手册 4.7 的地形分段：每行里连续的格子合成一段。"""
    segments = []
    for row in sorted({j for _, j in cells}):
        columns = sorted(i for i, j in cells if j == row)
        runs, start = [], columns[0]
        for previous, current in zip(columns, columns[1:] + [None]):
            if current != previous + 1:
                runs.append((start, previous))
                start = current
        segments += [[first, row, "".join(terrain_char(rules, (i, row)) for i in range(first, last + 1))]
                     for first, last in runs]
    return segments


def is_high(cell: tuple[int, int]) -> bool:
    """示例里只有一块台地：以一个枢纽为中心、按格子中心算的圆。"""
    half = COORDS_PER_CELL // 2
    dx, dy = cell[0] * COORDS_PER_CELL + half - PLATEAU[0], cell[1] * COORDS_PER_CELL + half - PLATEAU[1]
    return dx * dx + dy * dy <= (PLATEAU_RADIUS * COORDS_PER_CELL) ** 2 and cell not in WALL_CELLS | RIVER_CELLS


def high_runs(cells: set[tuple[int, int]]) -> list[list[int]]:
    """接口手册 4.7 的高地分段：每行里连续的高地格子合成一段。"""
    high = sorted((j, i) for i, j in cells if is_high((i, j)))
    runs: list[list[int]] = []
    for j, i in high:
        if runs and runs[-1][1] == j and runs[-1][0] + runs[-1][2] == i:
            runs[-1][2] += 1
        else:
            runs.append([i, j, 1])
    return runs


def initially_known_cells(rules: dict) -> set[tuple[int, int]]:
    """规则书 2.9：核心附近按格子中心算的一片，加上全部枢纽的格子。"""
    radius = rules["map"]["init_reveal_radius"] * COORDS_PER_CELL
    half = COORDS_PER_CELL // 2
    near_core = {(i, j) for i in range(MAP_SIZE) for j in range(MAP_SIZE)
                 if (i * COORDS_PER_CELL + half - CORE[0]) ** 2 + (j * COORDS_PER_CELL + half - CORE[1]) ** 2
                 <= radius ** 2}
    hub_size = rules["structures"]["hubstation"]["size"]
    return near_core.union(*(footprint_cells(hub, hub_size) for hub in HUBS))


def storms(rules: dict) -> list[dict]:
    storm, tick_ms = rules["storm"], rules["match"]["tick_ms"]
    span = storm["interval_max_ms"] - storm["interval_min_ms"]
    schedule, start = [], 0
    for index, duration in enumerate(storm["durations_ms"]):
        pct = STORM_INTERVAL_PCT[index % len(STORM_INTERVAL_PCT)]
        start += storm["interval_min_ms"] + span * pct // 100 // tick_ms * tick_ms
        schedule.append({"start_ms": start, "end_ms": start + duration})
    return schedule


def hub_worth(rules: dict, hub: tuple[int, int]) -> int:
    worth = rules["economy"]["hub_worth"]
    if hub == CENTER_HUB:
        return worth["center_pct"]
    return worth["high_pct"] if hub in HIGH_HUBS else 100


def build_init(rules: dict) -> dict:
    return {
        "type": "init",
        "protocol_version": rules["protocol_version"],
        "match_id": "m-000042",
        "you": ME,
        "team": MY_TEAM,
        "players": [{"id": ME, "team": MY_TEAM}, {"id": ENEMY, "team": ENEMY_TEAM}],
        "map": {"size": MAP_SIZE, "terrain": terrain_segments(rules, initially_known_cells(rules)),
                "high": high_runs(initially_known_cells(rules)),
                "hubs": [{"x": x, "y": y} for x, y in HUBS],
                "hub_worth": [hub_worth(rules, hub) for hub in HUBS],
                "kind": "choke"},
        "cores": [{"id": CORE_ID, "player": ME, "x": CORE[0], "y": CORE[1]}],
        "storms": storms(rules),
        "vp_goal": render_docs.vp_goal(rules, players=2, teams=2),
        "max_time_ms": rules["match"]["max_time_ms_by_players"]["2"],
        "rules": rules,
    }


def divide_toward_zero(numerator: int, denominator: int) -> int:
    quotient = abs(numerator) // abs(denominator)
    return quotient if (numerator >= 0) == (denominator > 0) else -quotient


def velocity(rules: dict, unit_type: str, position: tuple[int, int], goal: tuple[int, int]) -> tuple[int, int]:
    """引擎实现说明第 4 节的缩放：这个 tick 朝目标走满一步时的速度，单位 1/1000 格每秒。"""
    tick_ms = rules["match"]["tick_ms"]
    step = rules["units"][unit_type]["speed"] * tick_ms // 1000
    dx, dy = goal[0] - position[0], goal[1] - position[1]
    length = math.isqrt(dx * dx + dy * dy)
    if length == 0:
        return 0, 0
    per_tick = (divide_toward_zero(dx * step, length), divide_toward_zero(dy * step, length))
    return per_tick[0] * 1000 // tick_ms, per_tick[1] * 1000 // tick_ms


def spawn_point(rules: dict, trainer: tuple[int, int], trainer_type: str, unit_type: str) -> tuple[int, int]:
    """引擎实现说明 6.7 的第一个候选位置：外扩后的正方形上离地图中心最近的点。"""
    reach = (rules["structures"][trainer_type]["size"] * COORDS_PER_CELL // 2
             + rules["units"][unit_type]["radius"] + 250)
    centre = MAP_SIZE * COORDS_PER_CELL // 2
    return (min(max(centre, trainer[0] - reach), trainer[0] + reach),
            min(max(centre, trainer[1] - reach), trainer[1] + reach))


def own_structure(rules: dict, tick: int, entity_id: int, kind: str, at: tuple[int, int], **extra) -> dict:
    hp = rules["structures"][kind]["hp"]
    base = {"id": entity_id, "type": kind, "owner": ME, "team": MY_TEAM, "x": at[0], "y": at[1], "hp": hp,
            "max_hp": hp, "built": True, "power": "grid", "status": "online", "heat": "none", "visible": True,
            "seen_ms": tick_start_ms(rules, tick), "comp": 1}
    return {**base, **extra}


def raider_hit_on_structure(rules: dict) -> int:
    raider = rules["units"]["raider"]
    return max(rules["combat"]["min_damage"], raider["attack"] * raider["structure_damage_pct"] // 100)


def relay_site(rules: dict, tick: int) -> dict:
    """施工中的中继塔，被敌方游骑打了一下。"""
    relay = rules["structures"]["relay"]
    hp = relay["hp"] * rules["network"]["site_hp_pct"] // 100 - raider_hit_on_structure(rules)
    return {"id": SITE_ID, "type": "relay", "owner": ME, "team": MY_TEAM, "x": SITE[0], "y": SITE[1],
            "hp": max(1, hp), "max_hp": relay["hp"], "built": False, "power": "none", "status": "building",
            "heat": "none", "visible": True, "seen_ms": tick_start_ms(rules, tick),
            "progress": {"done": SITE_TICKS_DONE * rules["match"]["tick_ms"], "total": relay["build_ms"]}}


def remembered_enemy_relay(rules: dict, tick: int) -> dict:
    hp = rules["structures"]["relay"]["hp"]
    seen_tick = tick - 120 * rules["match"]["decision_ticks"]
    return {"id": ENEMY_RELAY, "type": "relay", "owner": ENEMY, "team": ENEMY_TEAM,
            "x": ENEMY_RELAY_AT[0], "y": ENEMY_RELAY_AT[1], "hp": hp, "max_hp": hp, "built": True, "power": "grid",
            "status": "online", "heat": "none", "visible": False, "seen_ms": tick_start_ms(rules, seen_tick)}


def own_infantry(rules: dict, entity_id: int, at: tuple[int, int], order: dict | None,
                 speed: tuple[int, int] = (0, 0), attack_cd: int = 0, rations_lost: int = 0) -> dict:
    stats = rules["units"]["infantry"]
    return {"id": entity_id, "type": "infantry", "owner": ME, "team": MY_TEAM, "x": at[0], "y": at[1],
            "vx": speed[0], "vy": speed[1], "hp": stats["hp"], "max_hp": stats["hp"], "starved": False,
            "channel": None, "order": order, "queue": [], "attack_cd": attack_cd, "stance": "auto",
            "rations": stats["rations"] - rations_lost, "max_rations": stats["rations"]}


def own_truck(rules: dict) -> dict:
    """跟着前线步兵的补给车，已经送出过一点货。"""
    stats = rules["units"]["truck"]
    return {"id": TRUCK, "type": "truck", "owner": ME, "team": MY_TEAM, "x": TRUCK_AT[0], "y": TRUCK_AT[1],
            "vx": 0, "vy": 0, "hp": stats["hp"], "max_hp": stats["hp"], "starved": False, "channel": None,
            "order": {"op": "follow", "target": INFANTRY_A}, "queue": [],
            "cargo": max(0, stats["cargo"] - TRUCK_CARGO_USED), "max_cargo": stats["cargo"]}


def enemy_raider(rules: dict) -> dict:
    hp = rules["units"]["raider"]["hp"]
    vx, vy = velocity(rules, "raider", ENEMY_RAIDER_AT, ENEMY_RAIDER_GOAL)
    return {"id": ENEMY_RAIDER, "type": "raider", "owner": ENEMY, "team": ENEMY_TEAM,
            "x": ENEMY_RAIDER_AT[0], "y": ENEMY_RAIDER_AT[1], "vx": vx, "vy": vy,
            "hp": hp, "max_hp": hp, "starved": False, "channel": None}


def scene_units(rules: dict) -> list[dict]:
    infantry = rules["units"]["infantry"]
    cooldown = max(0, infantry["cooldown_ms"] - TICKS_SINCE_INFANTRY_A_FIRED * rules["match"]["tick_ms"])
    front = HUBS[1]
    return [
        own_infantry(rules, INFANTRY_A, INFANTRY_A_AT, {"op": "attack", "target": ENEMY_RAIDER},
                     attack_cd=cooldown, rations_lost=INFANTRY_A_RATIONS_LOST),
        own_infantry(rules, INFANTRY_B, INFANTRY_B_AT, {"op": "attack_move", "x": front[0], "y": front[1]},
                     speed=velocity(rules, "infantry", INFANTRY_B_AT, front)),
        own_infantry(rules, INFANTRY_C, INFANTRY_C_AT, {"op": "hold"}),
        own_infantry(rules, NEW_INFANTRY, spawn_point(rules, CORE, "core", "infantry"), None),
        own_truck(rules),
        enemy_raider(rules),
    ]


def my_account(rules: dict, tick: int, units: list[dict]) -> dict:
    economy, match, structures = rules["economy"], rules["match"], rules["structures"]
    my_units = [unit for unit in units if unit["owner"] == ME]
    upkeep = structures["relay"]["upkeep"] + 2 * structures["extractor"]["upkeep"]
    upkeep += sum(rules["units"][unit["type"]]["upkeep"] for unit in my_units)
    period = match["upkeep_period_ms"]
    return {"id": ME, "team": MY_TEAM, "energy": ENERGY,
            "income": economy["core_income"] + 2 * economy["extractor_income"],
            "upkeep_due": upkeep, "next_upkeep_ms": (tick_start_ms(rules, tick) // period + 1) * period,
            "brownout": False, "doctrine": None, "research": None,
            "pop": sum(rules["units"][unit["type"]]["pop"] for unit in my_units), "pop_cap": match["pop_cap"],
            "cables": 0}


def build_state(rules: dict) -> dict:
    tick = scene_tick(rules)
    now = tick_start_ms(rules, tick)
    units = scene_units(rules)
    next_storm = min(storm["start_ms"] for storm in storms(rules) if storm["start_ms"] > now)
    state = {
        "type": "state",
        "tick": tick,
        "time_ms": now,
        "storm": {"active": False, "next_change_ms": next_storm},
        "me": my_account(rules, tick, units),
        "allies": [],
        "teams": [{"id": MY_TEAM, "vp": 0, "eliminated": False},
                  {"id": ENEMY_TEAM, "vp": ENEMY_VP, "eliminated": False}],
        "players": [{"id": ME, "team": MY_TEAM, "core_alive": True, "doctrine": None},
                    {"id": ENEMY, "team": ENEMY_TEAM, "core_alive": True, "doctrine": None}],
        "structures": [
            own_structure(rules, tick, CORE_ID, "core", CORE, attack_cd=0, target=None, training=None),
            own_structure(rules, tick, RELAY_ID, "relay", RELAY),
            own_structure(rules, tick, EXTRACTOR_A_ID, "extractor", ORES[0]),
            own_structure(rules, tick, EXTRACTOR_B_ID, "extractor", ORES[1]),
            relay_site(rules, tick),
            remembered_enemy_relay(rules, tick),
        ],
        "units": units,
        "cables": [],
        "ores": [{"x": x, "y": y, "reserve": reserve} for (x, y), reserve in zip(ORES, ORE_RESERVES)],
        "terrain_new": terrain_segments(rules, NEW_CELLS),
        "high_new": high_runs(NEW_CELLS),
        "events": [
            {"type": "damaged", "tick": tick - rules["match"]["decision_ticks"], "id": SITE_ID,
             "amount": raider_hit_on_structure(rules),
             "hit": {"kind": "site", "entity_type": "relay", "x": SITE[0], "y": SITE[1],
                     "hp": relay_site(rules, tick)["hp"], "source": "weapon", "direction": "e", "attacker": ENEMY_RAIDER}},
            {"type": "trained", "tick": tick - 2, "id": NEW_INFANTRY, "at": CORE_ID},
        ],
        "inbox": [],
        "rejected": [{"index": 1, "op": "build", "reason": "no_anchor"}],
        "time": {"reserve_ms": rules["limits"]["reserve_ms"] - 125, "last_ms": 14, "timeouts": 0},
    }
    if rules["features"].get("strategy"):
        state["field"] = {
            "zone": None, "controller": None, "starts_in_ms": 0, "remaining_ms": 0,
            "scan": None, "decoy": None, "contacts": [], "signal_cd_ms": 0, "repair_cd_ms": 0,
        }
    return state


def build_commands(rules: dict) -> dict:
    front = HUBS[1]
    return {
        "type": "commands",
        "tick": scene_tick(rules),
        "commands": [
            {"op": "build", "type": "turret", "x": 70000, "y": 184000},
            {"op": "train", "at": CORE_ID, "type": "infantry"},
            {"op": "attack", "ids": [INFANTRY_A, INFANTRY_B], "target": ENEMY_RAIDER},
            {"op": "move", "ids": [NEW_INFANTRY], "x": 74000, "y": 181000},
            {"op": "attack_move", "ids": [NEW_INFANTRY], "x": front[0], "y": front[1], "queue": True},
            {"op": "stance", "ids": [INFANTRY_C], "mode": "passive"},
        ],
        "say": {"signal": "help", "x": SITE[0], "y": SITE[1]},
        "memo": "前线工地被游骑骚扰，步兵回防",
        "marks": [{"x": SITE[0], "y": SITE[1], "label": "回防"}],
    }


def build_end(rules: dict) -> dict:
    goal = render_docs.vp_goal(rules, players=2, teams=2)
    end_tick = END_SECOND * (1000 // rules["match"]["tick_ms"])
    return {
        "type": "end",
        "reason": "vp",
        "tick": end_tick,
        "time_ms": tick_start_ms(rules, end_tick),
        "winner_team": ENEMY_TEAM,
        "ranking": [
            {"team": ENEMY_TEAM, "rank": 1, "vp": goal, "net_worth": 6480, "eliminated_ms": None},
            {"team": MY_TEAM, "rank": 2, "vp": goal * 3 // 4, "net_worth": 4150, "eliminated_ms": None},
        ],
        "seed": "9f3c6a1be07d2254",
        "map_generator_version": "2.0",
    }


def build_examples(rules: dict) -> dict[str, dict]:
    """文件名（不含扩展名）到消息内容。"""
    return {
        "init": build_init(rules),
        "ready": {"type": "ready"},
        "state": build_state(rules),
        "commands": build_commands(rules),
        "end": build_end(rules),
    }


def one_line(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(", ", ": "))


def packed_lines(items: list[tuple[str, bool]], pad: str) -> list[str]:
    """排版一个容器的各项：短项尽量多地排进一行，其余各占一行。

    items 的每一项是（文本，是否短项）。
    """
    lines, current = [], ""
    for index, (text, is_short) in enumerate(items):
        piece = text + ("," if index < len(items) - 1 else "")
        if is_short and current and len(pad) + len(current) + 1 + len(piece) <= LINE_WIDTH:
            current += " " + piece
            continue
        if current:
            lines.append(pad + current)
        current = piece if is_short else ""
        if not is_short:
            lines.append(pad + piece)
    return lines + ([pad + current] if current else [])


def is_short_item(child: object) -> bool:
    """单个数值算短项；嵌套的对象、列表和长字符串（比如一段地形）不算。"""
    return not isinstance(child, (dict, list)) and len(one_line(child)) <= SHORT_ITEM_WIDTH


def pretty(value: object, indent: int = 0) -> str:
    """一行放得下就放一行，放不下才换行。结果仍是合法 JSON，只是便于阅读。"""
    line = one_line(value)
    if not isinstance(value, (dict, list)) or not value or indent + len(line) <= LINE_WIDTH:
        return line
    pad = " " * (indent + 2)
    is_dict = isinstance(value, dict)
    children = list(value.values()) if is_dict else value
    labels = [f"{json.dumps(key, ensure_ascii=False)}: " for key in value] if is_dict else [""] * len(children)
    items = [(label + pretty(child, indent + 2), is_short_item(child)) for label, child in zip(labels, children)]
    opening, closing = ("{", "}") if is_dict else ("[", "]")
    return opening + "\n" + "\n".join(packed_lines(items, pad)) + "\n" + " " * indent + closing


def format_example(document: dict) -> str:
    text = pretty(document) + "\n"
    assert json.loads(text) == document
    return text


def main() -> int:
    rules = json.loads((render_docs.ROOT / "rules.json").read_text(encoding="utf-8"))
    for name, document in build_examples(rules).items():
        render_docs.write_lf(EXAMPLES_DIR / f"{name}.json", format_example(document))
    print("已生成 examples/ 下的消息示例；接着运行 tools/render_docs.py 更新文档")
    return 0


if __name__ == "__main__":
    sys.exit(main())
