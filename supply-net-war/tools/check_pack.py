#!/usr/bin/env python3
"""检查资料包是否自洽。改完 rules.json 或模板后运行：python3 tools/check_pack.py

检查九件事：
  1. rules.json 的数值都是整数；游戏时间的时长是 tick 的正整数倍；速度、占地和 tick 之间的整除关系
  2. rules.json 里《数值调优标准》要求保持的数值关系
  3. rules.json 的每个数值都在文档里出现过（没有文档没提到的隐藏数值）
  4. schema/ 里的格式定义和 rules.json 一致
  5. examples/ 里的消息示例和 rules.json 一致
  6. 已生成的文档和模板、rules.json 一致，没有残留的占位符
  7. AGENT.md 和规则书、接口手册一致
  8. examples/ 里的消息示例符合 schema/ 里的格式定义
  9. 入门脚本能在示例消息上运行，输出合法的回复
第 8、9 项需要 Python 包 jsonschema，没有安装时跳过并提示。
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Callable, Iterator

sys.dont_write_bytecode = True  # 不在资料包里留下 __pycache__
sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_examples  # noqa: E402  同目录下的生成脚本
import make_schemas  # noqa: E402
import render_docs  # noqa: E402

ROOT = render_docs.ROOT
EXAMPLE_SCHEMAS = {"init": "init", "ready": "commands", "state": "state", "commands": "commands", "end": "end"}
# 由表格渲染的列：这些键不需要在模板里逐个写占位符
STRUCTURE_TABLE_KEYS = {"buildable", "terrain", "size", "cost", "build_ms", "hp", "upkeep", "attack", "cooldown_ms",
                        "range", "min_range", "anti_air", "indirect", "pierce", "suppresses", "doctrine", "trains"}
# 由“地图大小”表格渲染的按人数分列的表
PER_COUNT_TABLES = ("map.side_by_players.", "match.vp_goal_factor_by_teams.", "match.max_time_ms_by_players.")
UNIT_TABLE_KEYS = {"mobility", "cost", "train_ms", "pop", "hp", "armor", "attack", "cooldown_ms", "range", "min_range",
                   "structure_damage_pct", "anti_air", "air_only", "vehicle_only", "indirect", "speed", "radius", "rations", "upkeep", "vision",
                   "doctrine"}
UNDOCUMENTED_OK = {"note", "ruleset"}
COORDS_PER_CELL = 1000
MS_PER_SECOND = 1000
# limits 下的时长是真实时间，不按 tick 计
REAL_TIME_PREFIX = "limits."
DURATION_SUFFIX = "_ms"
DURATION_COLLECTIONS = ("storm.durations_ms[", "match.max_time_ms_by_players.")


def load_json(relative_path: str) -> dict:
    return json.loads((ROOT / relative_path).read_text(encoding="utf-8"))


def leaf_keys(node: object, prefix: str = "") -> Iterator[str]:
    if isinstance(node, dict):
        for key, value in node.items():
            yield from leaf_keys(value, f"{prefix}.{key}" if prefix else key)
    else:
        yield prefix


def numeric_leaves(node: object, prefix: str = "") -> Iterator[tuple[str, object]]:
    if isinstance(node, dict):
        for key, value in node.items():
            yield from numeric_leaves(value, f"{prefix}.{key}" if prefix else key)
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from numeric_leaves(value, f"{prefix}[{index}]")
    elif isinstance(node, (int, float)) and not isinstance(node, bool):
        yield prefix, node


def is_game_duration(key: str) -> bool:
    if key.startswith(REAL_TIME_PREFIX):
        return False
    return key.rsplit(".", 1)[-1].endswith(DURATION_SUFFIX) or key.startswith(DURATION_COLLECTIONS)


def check_integers(rules: dict) -> list[str]:
    tick_ms = rules["match"]["tick_ms"]
    problems = []
    for key, value in numeric_leaves(rules):
        if not isinstance(value, int):
            problems.append(f"数值不是整数：{key} = {value}")
        elif is_game_duration(key) and (value < 1 or value % tick_ms != 0):
            problems.append(f"时长不是 match.tick_ms 的正整数倍：{key} = {value}")
    return problems


def check_time_and_space(rules: dict) -> list[str]:
    """《数值调优标准》第 3 节“保持整数”一条里的整除关系。"""
    match, structures = rules["match"], rules["structures"]
    tick_ms = match["tick_ms"]
    speeds = {f"units.{name}.speed": stats["speed"] for name, stats in rules["units"].items()}
    speeds["doctrine.mobile.truck_speed"] = rules["doctrine"]["mobile"]["truck_speed"]
    relations = [
        ("match.tick_ms 能整除 1000", tick_ms > 0 and MS_PER_SECOND % tick_ms == 0),
        ("match.decision_ticks >= 1", match["decision_ticks"] >= 1),
        ("match.upkeep_period_ms 是 1000 的倍数", match["upkeep_period_ms"] % MS_PER_SECOND == 0),
        ("match.max_time_ms_by_players 的每一项是 1000 的倍数",
         all(limit % MS_PER_SECOND == 0 for limit in match["max_time_ms_by_players"].values())),
    ]
    relations += [(f"{key} × match.tick_ms 能被 1000 整除", speed * tick_ms % MS_PER_SECOND == 0)
                  for key, speed in speeds.items()]
    relations += [(f"structures.{name}.size 是正偶数", stats["size"] > 0 and stats["size"] % 2 == 0)
                  for name, stats in structures.items()]
    return [f"数值关系不成立：{text}" for text, holds in relations if not holds]


def check_relations(rules: dict) -> list[str]:
    """《数值调优标准》第 3 节列出的必须保持的关系。"""
    net, storm, over, cable = rules["network"], rules["storm"], rules["overdrive"], rules["cable"]
    doctrine, units, economy, match = rules["doctrine"], rules["units"], rules["economy"], rules["match"]
    infiltration = doctrine["infiltration"]
    team_counts = {str(count) for count in range(2, match["max_players"] + 1)}
    player_counts = {str(count) for count in range(match["min_players"], match["max_players"] + 1)}
    armed = [(name, stats) for group in ("structures", "units") for name, stats in rules[group].items()
             if "attack" in stats]
    largest_footprint = max(stats["size"] for stats in rules["structures"].values()) * COORDS_PER_CELL
    world = rules["map"]
    strike, flak = rules["strike"], units["flak"]
    flak_burst = flak["attack"] * (strike["intercept"]["window_ms"] // flak["cooldown_ms"])
    relations = [
        ("storm.interval_min_ms <= storm.interval_max_ms", storm["interval_min_ms"] <= storm["interval_max_ms"]),
        ("map.ore_reserve_min <= map.ore_reserve_max", world["ore_reserve_min"] <= world["ore_reserve_max"]),
        ("map.teammate_spawn_min <= map.teammate_spawn_max",
         world["teammate_spawn_min"] <= world["teammate_spawn_max"]),
        ("map.wall_pct_min <= map.wall_pct_max < 100", world["wall_pct_min"] <= world["wall_pct_max"] < 100),
        ("map.pass_width_min <= map.pass_width_max", world["pass_width_min"] <= world["pass_width_max"]),
        ("map.river_count_min <= map.river_count_max", world["river_count_min"] <= world["river_count_max"]),
        ("map.hub_spread_pct_min <= map.hub_spread_pct_max <= 100",
         world["hub_spread_pct_min"] <= world["hub_spread_pct_max"] <= 100),
        ("map.ford_count_min <= map.ford_count_max", world["ford_count_min"] <= world["ford_count_max"]),
        ("map.plateau_radius_min <= map.plateau_radius_max",
         world["plateau_radius_min"] <= world["plateau_radius_max"]),
        ("1 <= map.ramp_count_min <= map.ramp_count_max <= 2",
         1 <= world["ramp_count_min"] <= world["ramp_count_max"] <= 2),
        ("1 <= map.cliff_width", 1 <= world["cliff_width"]),
        ("map.high_hubs_per_player <= map.hubs_per_player", world["high_hubs_per_player"] <= world["hubs_per_player"]),
        ("map.ramp_width 是偶数并且不小于 structures.relay.size",
         world["ramp_width"] % 2 == 0 and world["ramp_width"] >= rules["structures"]["relay"]["size"]),
        ("(map.plateau_radius_max + 2) × 1000 <= network.link_range",
         (world["plateau_radius_max"] + 2) * COORDS_PER_CELL <= net["link_range"]),
        ("network.link_range <= network.high_relay_link_range <= overdrive.relay_link_range",
         net["link_range"] <= net["high_relay_link_range"] <= over["relay_link_range"]),
        ("1 <= movement.river_speed_pct <= 100", 1 <= rules["movement"]["river_speed_pct"] <= 100),
        ("movement.route_credit_per_tick <= movement.route_credit_cap",
         rules["movement"]["route_credit_per_tick"] <= rules["movement"]["route_credit_cap"]),
        ("storm.link_range < network.link_range", storm["link_range"] < net["link_range"]),
        ("network.link_range <= overdrive.relay_link_range", net["link_range"] <= over["relay_link_range"]),
        ("overdrive.relay_link_range <= cable.max_range", over["relay_link_range"] <= cable["max_range"]),
        ("overdrive.overheat_relay_link_range <= storm.link_range",
         over["overheat_relay_link_range"] <= storm["link_range"]),
        ("overdrive.overheat_relay_link_range >= 最大的建筑占地边长 × 1000",
         over["overheat_relay_link_range"] >= largest_footprint),
        ("network.build_range <= network.link_range", net["build_range"] <= net["link_range"]),
        ("supply.range <= network.link_range", rules["supply"]["range"] <= net["link_range"]),
        ("vision.dark_structure <= vision.structure",
         rules["vision"]["dark_structure"] <= rules["vision"]["structure"]),
        ("doctrine.fortress.reboot_ms < network.reboot_ms",
         doctrine["fortress"]["reboot_ms"] < net["reboot_ms"]),
        ("capture.channel_ms < min(storm.durations_ms)",
         rules["capture"]["channel_ms"] < min(storm["durations_ms"])),
        ("capture.channel_ms < doctrine.infiltration.hack_paralysis_ms",
         rules["capture"]["channel_ms"] < infiltration["hack_paralysis_ms"]),
        ("doctrine.infiltration.stealth_unit_range < 所有单位的 vision",
         all(infiltration["stealth_unit_range"] < stats["vision"] for stats in units.values())),
        ("doctrine.infiltration.stealth_structure_range <= vision.structure",
         infiltration["stealth_structure_range"] <= rules["vision"]["structure"]),
        ("cable.detect_range < doctrine.infiltration.cable_detect_range",
         cable["detect_range"] < infiltration["cable_detect_range"]),
        ("doctrine.mobile.truck_speed > units.truck.speed",
         doctrine["mobile"]["truck_speed"] > units["truck"]["speed"]),
        ("doctrine.mobile.rations_pct > 100", doctrine["mobile"]["rations_pct"] > 100),
        ("doctrine.fortress.structure_hp_pct > 100", doctrine["fortress"]["structure_hp_pct"] > 100),
        ("economy.give_efficiency_pct <= 100", economy["give_efficiency_pct"] <= 100),
        ("economy.brownout_attack_pct <= 100", economy["brownout_attack_pct"] <= 100),
        ("1 <= supply.starved_speed_pct <= 100", 1 <= rules["supply"]["starved_speed_pct"] <= 100),
        ("flank.damage_pct >= 100", rules["flank"]["damage_pct"] >= 100),
        ("overdrive.overheat_damage_pct >= 100", over["overheat_damage_pct"] >= 100),
        ("overdrive.output_pct 的每一项 >= 100", all(pct >= 100 for pct in over["output_pct"].values())),
        ("每种武器 min_range < range", all(stats.get("min_range", 0) < stats["range"] for _, stats in armed)),
        ("0 < strike.initial_charge_ms < strike.charge_ms", 0 < strike["initial_charge_ms"] < strike["charge_ms"]),
        ("strike.intercept.window_ms <= strike.flight_ms", strike["intercept"]["window_ms"] <= strike["flight_ms"]),
        ("一辆防空车在 strike.intercept.window_ms 里打得光一枚导弹，打不光两枚",
         strike["intercept"]["hp"] <= flak_burst < 2 * strike["intercept"]["hp"]),
        ("storm.interval_min_ms >= max(storm.durations_ms)",
         storm["interval_min_ms"] >= max(storm["durations_ms"])),
        ("storm.count == len(storm.durations_ms)", storm["count"] == len(storm["durations_ms"])),
        ("match.vp_goal_factor_by_teams 覆盖 2 到 match.max_players 的每个队伍数",
         set(match["vp_goal_factor_by_teams"]) == team_counts),
        ("map.side_by_players 覆盖 match.min_players 到 match.max_players 的每个选手数",
         set(world["side_by_players"]) == player_counts),
        ("match.max_time_ms_by_players 覆盖 match.min_players 到 match.max_players 的每个选手数",
         set(match["max_time_ms_by_players"]) == player_counts),
    ]
    return [f"数值关系不成立：{text}" for text, holds in relations if not holds]


def is_table_covered(key: str) -> bool:
    parts = key.split(".")
    if parts[0] == "structures" and len(parts) == 3:
        return parts[2] in STRUCTURE_TABLE_KEYS
    if parts[0] == "units" and len(parts) == 3:
        return parts[2] in UNIT_TABLE_KEYS
    return key.startswith(PER_COUNT_TABLES)


def check_documented(rules: dict) -> list[str]:
    """每个数值都要在模板里出现（占位符或直接写出键名），或者由表格渲染。"""
    templates = "\n".join(path.read_text(encoding="utf-8") for path in render_docs.SRC_DIR.glob("*.tmpl.md"))
    return [f"文档没有提到 rules.json 的键：{key}" for key in leaf_keys(rules)
            if key not in UNDOCUMENTED_OK and not is_table_covered(key) and key not in templates]


def stale_files(expected: dict[Path, str], tool: str) -> list[str]:
    """expected：文件路径到应有内容。返回和磁盘上不一致的文件。"""
    return [f"{path.relative_to(ROOT)} 不是最新的，请运行 tools/{tool}"
            for path, text in expected.items()
            if not path.is_file() or path.read_bytes() != text.encode("utf-8")]


def check_schemas_current(rules: dict) -> list[str]:
    expected = {make_schemas.SCHEMA_DIR / f"{name}.schema.json": make_schemas.format_schema(schema)
                for name, schema in make_schemas.build_schemas(rules).items()}
    return stale_files(expected, "make_schemas.py")


def check_examples_current(rules: dict) -> list[str]:
    expected = {make_examples.EXAMPLES_DIR / f"{name}.json": make_examples.format_example(document)
                for name, document in make_examples.build_examples(rules).items()}
    return stale_files(expected, "make_examples.py")


def check_rendered(rules: dict) -> list[str]:
    problems = []
    for template_path in sorted(render_docs.SRC_DIR.glob("*.tmpl.md")):
        name = template_path.name.removesuffix(".tmpl.md")
        output_path = ROOT / f"{name}.md"
        expected = render_docs.render(template_path.read_text(encoding="utf-8"), rules)
        if "{{" in expected:
            problems.append(f"{name}.md 里有没替换掉的占位符")
        if not output_path.is_file() or output_path.read_bytes() != expected.encode("utf-8"):
            problems.append(f"{name}.md 不是最新的，请运行 tools/render_docs.py")
    return problems


def check_agent_handbook(rules: dict) -> list[str]:
    rendered = {name: render_docs.render((render_docs.SRC_DIR / f"{name}.tmpl.md").read_text(encoding="utf-8"), rules)
                for name in ("RULES", "API")}
    return stale_files({ROOT / "AGENT.md": render_docs.build_agent_handbook(rendered)}, "render_docs.py")


def schema_errors(validator_class, schema_name: str, document: dict) -> list[str]:
    validator = validator_class(load_json(f"schema/{schema_name}.schema.json"))
    return [error.message[:160] for error in validator.iter_errors(document)]


def check_examples(validator_class) -> list[str]:
    problems = []
    for example, schema_name in EXAMPLE_SCHEMAS.items():
        for message in schema_errors(validator_class, schema_name, load_json(f"examples/{example}.json")):
            problems.append(f"examples/{example}.json 不符合 {schema_name}.schema.json：{message}")
    return problems


def check_quickstart_bot(validator_class) -> list[str]:
    messages = [load_json(f"examples/{name}.json") for name in ("init", "state", "end")]
    stdin = "".join(json.dumps(message, ensure_ascii=False) + "\n" for message in messages)
    problems = []
    for name in ("quickstart_bot.py", "advanced_bot.py"):
        result = subprocess.run([sys.executable, "-X", "utf8", str(ROOT / "examples" / name)], input=stdin,
                                capture_output=True, encoding="utf-8", timeout=30)
        # 进阶示例出错不退出，只写到 stderr。
        if result.returncode != 0 or result.stderr:
            problems.append(f"{name} 运行出错：{result.stderr.strip()[:300]}")
            continue
        replies = [json.loads(line) for line in result.stdout.splitlines()]
        if [reply.get("type") for reply in replies] != ["ready", "commands"]:
            problems.append(f"{name} 应当先回 ready，再回一条 commands")
        problems += [f"{name} 的回复不符合格式：{message}"
                     for reply in replies for message in schema_errors(validator_class, "commands", reply)]
    return problems


def run_check(check: Callable[[], list[str]]) -> list[str]:
    """前面的检查没过时，后面的检查可能因为缺键而做不下去；这时报告原因，不中断整个自检。"""
    try:
        return check()
    except (KeyError, TypeError, ValueError, ZeroDivisionError, render_docs.RenderError) as error:
        return [f"这项检查没能做完，请先解决前面的问题（{type(error).__name__}：{error}）"]


def main() -> int:
    rules = load_json("rules.json")
    checks: list[tuple[str, Callable[[], list[str]]]] = [
        ("整数和时长", lambda: check_integers(rules) + check_time_and_space(rules)),
        ("数值关系", lambda: check_relations(rules)),
        ("数值都有文档", lambda: check_documented(rules)),
        ("格式定义是最新的", lambda: check_schemas_current(rules)),
        ("示例是最新的", lambda: check_examples_current(rules)),
        ("文档是最新的", lambda: check_rendered(rules)),
        ("AGENT.md 是最新的", lambda: check_agent_handbook(rules)),
    ]
    try:
        from jsonschema import Draft202012Validator
    except ImportError:
        print("提示：没有安装 jsonschema，跳过示例和入门脚本的格式检查（pip install jsonschema）")
    else:
        checks += [
            ("示例符合格式定义", lambda: check_examples(Draft202012Validator)),
            ("入门脚本", lambda: check_quickstart_bot(Draft202012Validator)),
        ]
    failed = False
    for title, check in checks:
        problems = run_check(check)
        print(f"[{'通过' if not problems else '不通过'}] {title}")
        for problem in problems:
            print(f"    {problem}")
        failed = failed or bool(problems)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
