#!/usr/bin/env python3
"""把 docs-src/*.tmpl.md 按 rules.json 渲染成最终文档。

模板语法：
  {{a.b.c}}        替换为 rules.json 中 a.b.c 的值
  {{a.b.c!}}       替换为 "值（`a.b.c`）"，正文里第一次提到一个数值时用
  {{a.b.c@s}}      把毫秒换算成秒并带上单位，例如 1500 写成 "1.5 秒"；@min 换算成分钟，@cell 把 1/1000 格换算成格
  {{a.b.c@s!}}     同上，再附上键名
  {{table:NAME}}   替换为一张由 rules.json 生成的表，NAME 见 TABLE_RENDERERS
  {{include:PATH}} 原样插入资料包里的一个文件（相对资料包根目录），用于把校验过的示例放进文档

用法： python3 tools/render_docs.py          （在资料包根目录运行）
调完 rules.json 后重新运行一次，规则书里的数字就和引擎读到的一致。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "docs-src"
PLACEHOLDER = re.compile(r"\{\{([A-Za-z0-9_.:/-]+)(@[a-z]+)?(!?)\}\}")
UNIT_SCALES = {"@s": (1000, "秒"), "@min": (60000, "分钟"), "@cell": (1000, "格")}

STRUCTURE_NAMES = {
    "core": "核心", "relay": "中继塔", "extractor": "采集站", "hubstation": "枢纽站",
    "factory": "兵工厂", "turret": "炮塔", "depot": "储能站",
    "battery": "重炮台", "outpost": "野战节点", "wall": "墙体",
    "tree": "树木", "house": "民居", "bunker": "速射堡", "lance": "重击塔",
    "fort": "野战工事", "supply_station": "补给站", "watchtower": "观察哨", "bridge": "桥",
    "airfield": "机场", "silo": "导弹发射井", "power_plant": "电厂", "radar_station": "雷达站",
}
UNIT_NAMES = {
    "infantry": "步兵", "raider": "游骑", "heavy": "重甲", "siege": "攻城炮",
    "truck": "补给车", "pioneer": "前进车", "scout": "侦察车", "sapper": "工兵", "gunship": "武装直升机",
    "flak": "防空车",
    "destroyer": "歼击车",
    "assault": "突击兵",
}
MOBILITY_NAMES = {"foot": "徒步", "vehicle": "车辆", "air": "飞行"}
WEAPON_TRAITS = {"anti_air": "能对空", "air_only": "打不了地面", "vehicle_only": "只打车辆",
                 "indirect": "曲射", "pierce": "无视护甲", "suppresses": "压制"}
TERRAIN_NAMES = {"plain": "平地", "ore": "矿脉", "hub": "枢纽", "river": "跨过河谷"}
DOCTRINE_NAMES = {"mobile": "机动", "fortress": "筑垒", "infiltration": "渗透"}


class RenderError(Exception):
    """模板里引用了 rules.json 中不存在的键、表或文件。"""


def lookup(rules: dict, dotted_key: str) -> Any:
    node: Any = rules
    for part in dotted_key.split("."):
        if not isinstance(node, dict) or part not in node:
            raise RenderError(f"rules.json 中没有键 {dotted_key}")
        node = node[part]
    return node


def decimal_text(value: int, scale: int) -> str:
    whole, rest = divmod(value, scale)
    if rest == 0:
        return str(whole)
    digits = len(str(scale)) - 1
    return f"{whole}.{rest:0{digits}d}".rstrip("0")


def format_value(value: Any, unit: str | None = None) -> str:
    if isinstance(value, dict):
        raise RenderError("占位符只能指向单个数值或列表")
    if unit is not None:
        if unit not in UNIT_SCALES:
            raise RenderError(f"没有单位 {unit}")
        scale, word = UNIT_SCALES[unit]
        items = value if isinstance(value, list) else [value]
        return "、".join(decimal_text(item, scale) for item in items) + f" {word}"
    if isinstance(value, bool):
        return "开" if value else "关"
    if isinstance(value, list):
        return "、".join(str(item) for item in value)
    return str(value)


def seconds(ms: int) -> str:
    return format_value(ms, "@s")


def cells(length: int) -> str:
    return format_value(length, "@cell")


def markdown_table(headers: list[str], rows: list[list[str]]) -> str:
    lines = ["| " + " | ".join(headers) + " |", "| " + " | ".join("---" for _ in headers) + " |"]
    lines += ["| " + " | ".join(row) + " |" for row in rows]
    return "\n".join(lines)


def weapon_text(stats: dict) -> str:
    if "attack" not in stats:
        return "无"
    text = f"{stats['attack']}，每 {seconds(stats['cooldown_ms'])}一次，射程 {cells(stats['range'])}"
    if stats.get("min_range", 0) > 0:
        text += f"，{cells(stats['min_range'])}内打不到"
    return "，".join([text] + [name for key, name in WEAPON_TRAITS.items() if stats.get(key)])


def doctrine_text(stats: dict) -> str:
    return DOCTRINE_NAMES[stats["doctrine"]] if "doctrine" in stats else "无"


def upkeep_header(rules: dict) -> str:
    return f"维护费（每 {seconds(rules['match']['upkeep_period_ms'])}）"


def structures_table(rules: dict) -> str:
    headers = ["建筑", "标识", "造价", "施工时间", "生命", upkeep_header(rules), "占地", "地形", "武器", "所需学说"]
    rows = []
    for key, stats in rules["structures"].items():
        rows.append([
            STRUCTURE_NAMES[key], f"`{key}`",
            str(stats["cost"]) if stats["buildable"] else "不可建造",
            seconds(stats["build_ms"]) if stats["buildable"] else "无",
            str(stats["hp"]), str(stats["upkeep"]), f"{stats['size']}×{stats['size']} 格",
            TERRAIN_NAMES[stats["terrain"]], weapon_text(stats), doctrine_text(stats),
        ])
    return markdown_table(headers, rows)


def units_table(rules: dict) -> str:
    headers = ["单位", "标识", "走法", "造价", "训练时间", "人口", upkeep_header(rules), "口粮上限", "所需学说"]
    rows = []
    for key, stats in rules["units"].items():
        rows.append([
            UNIT_NAMES[key], f"`{key}`", MOBILITY_NAMES[stats["mobility"]], str(stats["cost"]),
            seconds(stats["train_ms"]), str(stats["pop"]),
            str(stats["upkeep"]), str(stats["rations"]) if "rations" in stats else "无（不会断粮）",
            doctrine_text(stats),
        ])
    return markdown_table(headers, rows)


def unit_combat_table(rules: dict) -> str:
    headers = ["单位", "生命", "护甲", "武器", "打建筑的伤害", "速度", "半径", "视野"]
    rows = []
    for key, stats in rules["units"].items():
        rows.append([
            UNIT_NAMES[key], str(stats["hp"]), str(stats["armor"]), weapon_text(stats),
            f"{stats['structure_damage_pct']}%" if "attack" in stats else "无",
            f"{cells(stats['speed'])}/秒", cells(stats["radius"]), cells(stats["vision"]),
        ])
    return markdown_table(headers, rows)


def trainable_unit_text(rules: dict, unit: str) -> str:
    stats = rules["units"][unit]
    suffix = f"（需要{DOCTRINE_NAMES[stats['doctrine']]}学说）" if "doctrine" in stats else ""
    return UNIT_NAMES[unit] + suffix


def trainers_table(rules: dict) -> str:
    rows = [[STRUCTURE_NAMES[key], "、".join(trainable_unit_text(rules, unit) for unit in stats["trains"])]
            for key, stats in rules["structures"].items() if "trains" in stats]
    return markdown_table(["建筑", "能训练的单位"], rows)


def hub_worths(rules: dict, players: int) -> list[int]:
    """规则书 5.8 的枢纽分值，按中央、台地、普通的顺序列出。"""
    world, worth = rules["map"], rules["economy"]["hub_worth"]
    high = players * world["high_hubs_per_player"]
    plain = players * world["hubs_per_player"] - high
    return [worth["center_pct"]] * world["hubs_extra"] + [worth["high_pct"]] * high + [100] * plain


def vp_goal(rules: dict, players: int, teams: int) -> int:
    """规则书第 17 节的胜利点门槛。"""
    return rules["match"]["vp_goal_factor_by_teams"][str(teams)] * sum(hub_worths(rules, players)) // 100 // teams


def map_sizes_table(rules: dict) -> str:
    rows = []
    for players, side in rules["map"]["side_by_players"].items():
        count = int(players)
        hubs = count * rules["map"]["hubs_per_player"] + rules["map"]["hubs_extra"]
        team_counts = [teams for teams in range(2, count + 1) if count % teams == 0]
        goals = "；".join(f"{teams} 队时 {vp_goal(rules, count, teams)}" for teams in team_counts)
        limit = format_value(rules["match"]["max_time_ms_by_players"][players], "@min")
        rows.append([players, f"{side}×{side} 格", str(hubs), limit, goals])
    return markdown_table(["选手数", "地图", "枢纽数", "时间上限", "胜利点门槛（队伍人数相同时）"], rows)


TABLE_RENDERERS: dict[str, Callable[[dict], str]] = {
    "structures": structures_table,
    "units": units_table,
    "unit_combat": unit_combat_table,
    "trainers": trainers_table,
    "map_sizes": map_sizes_table,
}


def include_file(relative_path: str) -> str:
    path = (ROOT / relative_path).resolve()
    if ROOT not in path.parents or not path.is_file():
        raise RenderError(f"资料包里没有文件 {relative_path}")
    return path.read_text(encoding="utf-8").rstrip("\n")


def render(template: str, rules: dict) -> str:
    def substitute(match: re.Match) -> str:
        key, unit, with_key_name = match.group(1), match.group(2), match.group(3) == "!"
        if key.startswith("table:"):
            name = key.split(":", 1)[1]
            if name not in TABLE_RENDERERS:
                raise RenderError(f"没有名为 {name} 的表")
            return TABLE_RENDERERS[name](rules)
        if key.startswith("include:"):
            return include_file(key.split(":", 1)[1])
        text = format_value(lookup(rules, key), unit)
        return f"{text}（`{key}`）" if with_key_name else text

    return PLACEHOLDER.sub(substitute, template)


def write_lf(path: Path, text: str) -> None:
    # 按字节写入，避免 Windows 上的换行转换让生成的文件随平台变化
    path.write_bytes(text.encode("utf-8"))


def build_agent_handbook(rendered: dict[str, str]) -> str:
    """参赛者交给 agent 的单文件：规则书加接口手册。"""
    intro = ("<!-- 本文件由 tools/render_docs.py 生成：RULES.md 和 API.md 的合并版，请勿手改。 -->\n\n"
             "> 给 agent 的说明：本文件包含补给网战争的完整规则（第一部分）和接口手册（第二部分）。"
             "读完后即可按接口手册写出参赛脚本。\n\n")
    return intro + rendered["RULES"] + "\n\n---\n\n" + rendered["API"]


def main() -> int:
    rules = json.loads((ROOT / "rules.json").read_text(encoding="utf-8"))
    rendered: dict[str, str] = {}
    try:
        for template_path in sorted(SRC_DIR.glob("*.tmpl.md")):
            name = template_path.name.removesuffix(".tmpl.md")
            rendered[name] = render(template_path.read_text(encoding="utf-8"), rules)
    except RenderError as error:
        print(f"渲染失败：{error}", file=sys.stderr)
        return 1
    for name, text in rendered.items():
        write_lf(ROOT / f"{name}.md", text)
    written = [f"{name}.md" for name in rendered]
    if {"RULES", "API"} <= rendered.keys():
        write_lf(ROOT / "AGENT.md", build_agent_handbook(rendered))
        written.append("AGENT.md")
    print("已生成：" + "、".join(written))
    return 0


if __name__ == "__main__":
    sys.exit(main())
