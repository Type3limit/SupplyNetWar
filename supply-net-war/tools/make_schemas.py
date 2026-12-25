#!/usr/bin/env python3
"""按 rules.json 生成 schema/ 下的四份 JSON Schema（init、state、commands、end）。

消息的结构写在这个文件里；只有少数上限（选手数、地图边长、队内消息长度等）取自 rules.json。
改了消息格式或这些上限之后重新运行： python3 tools/make_schemas.py

说明：
  - 引擎发给脚本的消息不禁止多余字段（以后可能加字段）；脚本发给引擎的消息禁止多余字段。
  - maxLength 按字符数算，只是一个上界；引擎实际按 UTF-8 字节数检查（接口手册第 5 节）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # 不在资料包里留下 __pycache__
sys.path.insert(0, str(Path(__file__).resolve().parent))
import render_docs  # noqa: E402  同目录下的渲染脚本

SCHEMA_DIR = render_docs.ROOT / "schema"
DRAFT = "https://json-schema.org/draft/2020-12/schema"
COORDS_PER_CELL = 1000

POWER = ["grid", "island", "none"]
STATUS = ["building", "paralyzed", "dark", "rebooting", "overheated", "overdrive", "island", "online"]
HEAT = ["none", "overdrive", "overheated"]
# 顺序就是接口手册 5.3 的检查顺序
REASONS = ["bad_format", "unknown_op", "feature_off", "no_such_entity", "not_owner", "not_allowed", "duplicate",
           "limit", "busy", "not_ready", "out_of_range", "bad_terrain", "no_anchor", "no_energy", "blocked"]
SIGNALS = ["attack", "defend", "help", "need_energy", "rally", "custom"]
EVENTS = ["completed", "trained", "destroyed", "captured", "power_changed", "hacked", "channel_broken",
          "storm_start", "storm_end", "doctrine_known", "cable_found", "brownout", "core_lost", "team_eliminated",
          "research_done", "flanked", "damaged", "launched", "struck", "intercepted", "claimed"]
END_REASONS = ["core_kill", "vp", "time", "eliminated"]
STANCES = ["auto", "passive"]
CHANNEL_OPS = ["capture", "hack"]
ORDER_OPS = ["move", "attack_move", "patrol", "attack", "follow", "hold", "capture", "hack", "garrison", "sheltered", "clear"]
TIMERS = ["reboot", "overdrive", "overheat", "paralysis", "immunity"]
TERRAIN_PATTERN = "^[.#~oH]+$"

NAT = {"type": "integer", "minimum": 0}
POS = {"type": "integer", "minimum": 1}
INT = {"type": "integer"}
ENTITY_ID = {"type": "integer", "minimum": 1, "maximum": 2147483647}
BOOL = {"type": "boolean"}
TEXT = {"type": "string"}
PROGRESS = {"type": "object", "properties": {"done": NAT, "total": POS}, "required": ["done", "total"]}


def enum(values: list) -> dict:
    return {"enum": list(values)}


def const(value: object) -> dict:
    return {"const": value}


def nullable(schema: dict) -> dict:
    return {"anyOf": [schema, {"type": "null"}]}


def obj(required: dict, optional: dict | None = None, strict: bool = False) -> dict:
    schema = {"type": "object", "properties": {**required, **(optional or {})}, "required": list(required)}
    if strict:
        schema["additionalProperties"] = False
    return schema


def arr(items: dict, **extra) -> dict:
    return {"type": "array", "items": items, **extra}


class Vocabulary:
    """从 rules.json 取出的名称表和上限。"""

    def __init__(self, rules: dict):
        structures, limits = rules["structures"], rules["limits"]
        sides = list(rules["map"]["side_by_players"].values())
        self.structure_types = list(structures)
        self.buildable_types = [name for name, stats in structures.items() if stats["buildable"]]
        self.unit_types = list(rules["units"])
        self.doctrines = [name for name, value in rules["doctrine"].items() if isinstance(value, dict)]
        self.min_players = rules["match"]["min_players"]
        self.max_players = rules["match"]["max_players"]
        self.min_side, self.max_side = min(sides), max(sides)
        self.coord = {"type": "integer", "minimum": 0, "maximum": self.max_side * COORDS_PER_CELL}
        self.grid_coord = {**self.coord, "multipleOf": COORDS_PER_CELL}
        self.cell = {"type": "integer", "minimum": 0, "maximum": self.max_side - 1}
        self.ids = {"type": "array", "items": ENTITY_ID, "minItems": 1, "uniqueItems": True}
        self.max_queue = rules["movement"]["max_queue"]
        self.max_commands = limits["max_commands"]
        self.say_chars = limits["say_bytes"]
        self.memo_chars = limits["memo_bytes"]
        self.mark_label_chars = limits["mark_label_bytes"]
        self.max_marks = limits["max_marks"]

    def terrain_segments(self) -> dict:
        chars = {"type": "string", "pattern": TERRAIN_PATTERN, "maxLength": self.max_side}
        return arr({"type": "array", "prefixItems": [self.cell, self.cell, chars], "minItems": 3, "maxItems": 3})

    def high_runs(self) -> dict:
        length = {"type": "integer", "minimum": 1, "maximum": self.max_side}
        return arr({"type": "array", "prefixItems": [self.cell, self.cell, length], "minItems": 3, "maxItems": 3})


def init_schema(v: Vocabulary) -> dict:
    return {
        "$schema": DRAFT, "$id": "init.schema.json", "title": "init：开局消息（引擎 → 脚本）",
        **obj({
            "type": const("init"),
            "protocol_version": TEXT,
            "match_id": TEXT,
            "you": POS, "team": POS,
            "players": arr(obj({"id": POS, "team": POS}), minItems=v.min_players, maxItems=v.max_players),
            "map": obj({
                "size": {"type": "integer", "minimum": v.min_side, "maximum": v.max_side},
                "terrain": v.terrain_segments(),
                "high": v.high_runs(),
                "hubs": arr(obj({"x": v.grid_coord, "y": v.grid_coord})),
            }, {"hub_worth": arr(POS), "kind": enum(["open", "choke"])}),
            "cores": arr(obj({"id": ENTITY_ID, "player": POS, "x": v.grid_coord, "y": v.grid_coord})),
            "storms": arr(obj({"start_ms": POS, "end_ms": POS})),
            "vp_goal": POS, "max_time_ms": POS,
            "rules": {"type": "object"},
        }),
    }


UPGRADES = ["reach", "reinforced", "yield", "reserve", "speed", "economy", "rapid", "impact",
            "capacity", "cover", "radius", "storage"]


def structure_schema(v: Vocabulary) -> dict:
    timers = obj({}, {name: POS for name in TIMERS})
    training = nullable(obj({"type": enum(v.unit_types), "done": NAT, "total": POS, "waiting": BOOL}))
    deck = obj({"i": v.cell, "j": v.cell, "w": POS, "h": POS})
    claim = obj({"holder": NAT, "claimant": NAT, "held_ms": NAT})
    return obj(
        {"id": ENTITY_ID, "type": enum(v.structure_types), "owner": NAT, "team": NAT,
         "x": v.grid_coord, "y": v.grid_coord, "hp": POS, "max_hp": POS, "built": BOOL, "power": enum(POWER),
         "status": enum(STATUS), "heat": enum(HEAT), "visible": BOOL, "seen_ms": NAT},
        {"comp": NAT, "progress": PROGRESS, "attack_cd": NAT, "target": nullable(ENTITY_ID), "charge": NAT,
         "max_charge": NAT, "stock": NAT, "upgrade": enum(UPGRADES), "emergency_seconds": NAT, "timers": timers, "training": training,
         "arming": PROGRESS, "deck": deck, "claim": claim},
    )


def order_schema(v: Vocabulary) -> dict:
    return obj({"op": enum(ORDER_OPS)},
               {"x": v.coord, "y": v.coord, "target": ENTITY_ID, "from_x": v.coord, "from_y": v.coord})


def unit_schema(v: Vocabulary) -> dict:
    channel = nullable(obj({"op": enum(CHANNEL_OPS), "target": ENTITY_ID}, {"done": NAT, "total": POS}))
    return obj(
        {"id": ENTITY_ID, "type": enum(v.unit_types), "owner": POS, "team": POS, "x": v.coord, "y": v.coord,
         "vx": INT, "vy": INT, "hp": POS, "max_hp": POS, "starved": BOOL, "channel": channel},
        {"order": nullable(order_schema(v)), "queue": arr(order_schema(v), maxItems=v.max_queue),
         "attack_cd": NAT, "stance": enum(STANCES), "rations": NAT, "max_rations": POS,
         "cargo": NAT, "max_cargo": POS, "concealed": BOOL, "flanked": BOOL, "suppressed": BOOL},
    )


def cable_schema(v: Vocabulary) -> dict:
    return obj({"id": ENTITY_ID, "owner": POS, "team": POS, "a": ENTITY_ID, "b": ENTITY_ID,
                "ax": v.grid_coord, "ay": v.grid_coord, "bx": v.grid_coord, "by": v.grid_coord, "built": BOOL},
               {"progress": PROGRESS})


def event_schema(v: Vocabulary) -> dict:
    hit = obj({"kind": enum(["unit", "structure", "site"]), "entity_type": enum(v.unit_types + v.structure_types),
               "x": v.coord, "y": v.coord, "hp": NAT, "source": enum(["weapon", "missile"])},
              {"direction": enum(["n", "ne", "e", "se", "s", "sw", "w", "nw"]), "attacker": ENTITY_ID})
    return obj({"type": enum(EVENTS), "tick": POS},
               {"id": ENTITY_ID, "at": ENTITY_ID, "hit": hit, "kind": enum(["unit", "structure", "site", "cable"]),
                "entity_type": TEXT, "owner": NAT, "x": v.coord, "y": v.coord, "from": POS, "to": POS,
                "power": enum(POWER), "by": POS, "by_player": POS, "op": enum(CHANNEL_OPS), "player": POS,
                "team": POS, "doctrine": enum(v.doctrines), "active": BOOL, "amount": POS, "paid": NAT})


def inbox_item_schema(v: Vocabulary) -> dict:
    return obj({"from": POS, "sent_tick": POS, "signal": enum(SIGNALS)},
               {"x": v.coord, "y": v.coord, "id": ENTITY_ID, "amount": POS, "text": TEXT})


def account_schema(v: Vocabulary) -> dict:
    research = nullable(obj({"doctrine": enum(v.doctrines), "done": NAT, "total": POS}))
    return obj({"id": POS, "team": POS, "energy": NAT, "income": NAT, "upkeep_due": NAT, "next_upkeep_ms": POS,
                "brownout": BOOL, "doctrine": nullable(enum(v.doctrines)), "research": research,
                "pop": NAT, "pop_cap": POS, "cables": NAT})


def state_schema(v: Vocabulary) -> dict:
    doctrine = nullable(enum(v.doctrines))
    rejected = obj({"index": {"type": "integer", "minimum": -1}, "op": nullable(TEXT), "reason": enum(REASONS)})
    return {
        "$schema": DRAFT, "$id": "state.schema.json", "title": "state：每个决策 tick 的局面（引擎 → 脚本）",
        **obj({
            "type": const("state"),
            "tick": POS,
            "time_ms": NAT,
            "storm": obj({"active": BOOL, "next_change_ms": nullable(POS)}),
            "me": account_schema(v),
            "allies": arr(obj({"id": POS, "energy": NAT, "brownout": BOOL})),
            "teams": arr(obj({"id": POS, "vp": NAT, "eliminated": BOOL})),
            "players": arr(obj({"id": POS, "team": POS, "core_alive": BOOL, "doctrine": doctrine})),
            "structures": arr(structure_schema(v)),
            "units": arr(unit_schema(v)),
            "cables": arr(cable_schema(v)),
            "ores": arr(obj({"x": v.grid_coord, "y": v.grid_coord, "reserve": NAT})),
            "terrain_new": v.terrain_segments(),
            "high_new": v.high_runs(),
            "events": arr(event_schema(v)),
            "inbox": arr(inbox_item_schema(v)),
            "rejected": arr(rejected),
            "time": obj({"reserve_ms": NAT, "last_ms": NAT, "timeouts": NAT}),
        }, {"occupations": arr(obj({"at": obj({"x": v.coord, "y": v.coord}), "team": POS, "held_ms": NAT})),
            "wrecks": arr(obj({"id": ENTITY_ID, "at": obj({"x": v.coord, "y": v.coord}), "energy": NAT,
                               "rations": NAT, "remaining_ms": NAT, "recovered_ms": NAT})),
            "strikes": arr(obj({"by": POS, "x": v.coord, "y": v.coord, "lands_in_ms": POS},
                               {"id": ENTITY_ID, "hp": POS})),
            "field": obj({
            "zone": nullable(obj({"x": v.coord, "y": v.coord})), "controller": nullable(POS),
            "starts_in_ms": NAT, "remaining_ms": NAT, "signal_cd_ms": NAT, "repair_cd_ms": NAT,
            "scan": nullable(obj({"x": v.coord, "y": v.coord})), "decoy": nullable(obj({"x": v.coord, "y": v.coord})),
            "contacts": arr(obj({"x": v.coord, "y": v.coord})),
        }, {"reward_pct": POS, "decisive": BOOL})}),
    }


def command_variants(v: Vocabulary) -> list[dict]:
    point = {"x": v.coord, "y": v.coord}
    queued = {"queue": BOOL}
    fields_by_op: dict[str, tuple[dict, dict]] = {
        "build": ({"type": enum(v.buildable_types), "x": v.grid_coord, "y": v.grid_coord}, {}),
        "scrap": ({"id": ENTITY_ID}, {}),
        "train": ({"at": ENTITY_ID, "type": enum(v.unit_types)}, {}),
        "move": ({"ids": v.ids, **point}, queued),
        "attack_move": ({"ids": v.ids, **point}, queued),
        "patrol": ({"ids": v.ids, **point}, queued),
        "attack": ({"ids": v.ids, "target": ENTITY_ID}, queued),
        "follow": ({"ids": v.ids, "target": ENTITY_ID}, queued),
        "hold": ({"ids": v.ids}, queued),
        "stop": ({"ids": v.ids}, {}),
        "stance": ({"ids": v.ids, "mode": enum(STANCES)}, {}),
        "garrison": ({"ids": v.ids, "target": ENTITY_ID}, queued),
        "clear": ({"ids": v.ids, "target": ENTITY_ID}, queued),
        "capture": ({"ids": v.ids, "target": ENTITY_ID}, queued),
        "hack": ({"ids": v.ids, "target": ENTITY_ID}, queued),
        "deploy": ({"id": ENTITY_ID}, {}),
        "overdrive": ({"id": ENTITY_ID}, {}),
        "radar": ({**point, "decoy": BOOL}, {}),
        "upgrade": ({"at": ENTITY_ID, "branch": enum(UPGRADES)}, {}),
        "launch": ({"at": ENTITY_ID, **point}, {}),
        "repair": ({"at": ENTITY_ID, "target": ENTITY_ID}, {}),
        "cable": ({"a": ENTITY_ID, "b": ENTITY_ID}, {}),
        "research": ({"doctrine": enum(v.doctrines)}, {}),
        "give": ({"to": POS, "amount": POS}, {}),
    }
    return [obj({"op": const(op), **required}, optional, strict=True)
            for op, (required, optional) in fields_by_op.items()]


def commands_schema(v: Vocabulary) -> dict:
    say = obj({"signal": enum(SIGNALS)},
              {"x": v.coord, "y": v.coord, "id": ENTITY_ID, "amount": POS,
               "text": {"type": "string", "maxLength": v.say_chars}},
              strict=True)
    mark = obj({"x": v.coord, "y": v.coord}, {"label": {"type": "string", "maxLength": v.mark_label_chars}},
               strict=True)
    commands = arr({"oneOf": command_variants(v)}, maxItems=v.max_commands)
    reply = obj({"type": const("commands"), "tick": POS, "commands": commands},
                {"say": say, "memo": {"type": "string", "maxLength": v.memo_chars},
                 "marks": arr(mark, maxItems=v.max_marks)},
                strict=True)
    return {
        "$schema": DRAFT, "$id": "commands.schema.json", "title": "ready 和 commands：脚本 → 引擎",
        "oneOf": [obj({"type": const("ready")}, strict=True), reply],
    }


def end_schema(v: Vocabulary) -> dict:
    ranking_item = obj({"team": POS, "rank": POS, "vp": NAT, "net_worth": NAT, "eliminated_ms": nullable(NAT)})
    return {
        "$schema": DRAFT, "$id": "end.schema.json", "title": "end：结束消息（引擎 → 脚本）",
        **obj({"type": const("end"), "reason": enum(END_REASONS), "tick": POS, "time_ms": NAT},
              {"winner_team": nullable(POS), "ranking": arr(ranking_item),
               "seed": TEXT, "map_generator_version": TEXT}),
    }


def build_schemas(rules: dict) -> dict[str, dict]:
    """文件名（不含 .schema.json）到 schema。"""
    vocabulary = Vocabulary(rules)
    return {
        "init": init_schema(vocabulary),
        "state": state_schema(vocabulary),
        "commands": commands_schema(vocabulary),
        "end": end_schema(vocabulary),
    }


def format_schema(schema: dict) -> str:
    return json.dumps(schema, ensure_ascii=False, indent=2) + "\n"


def main() -> int:
    rules = json.loads((render_docs.ROOT / "rules.json").read_text(encoding="utf-8"))
    for name, schema in build_schemas(rules).items():
        render_docs.write_lf(SCHEMA_DIR / f"{name}.schema.json", format_schema(schema))
    print("已生成 schema/ 下的四份格式定义")
    return 0


if __name__ == "__main__":
    sys.exit(main())
