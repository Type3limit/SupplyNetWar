# 补给网战争：接口手册

规则版本 2.0.0-draft.14 · 协议版本 2.0

本文说明参赛脚本怎样和比赛引擎通信：收到什么、该回什么、各字段的含义和时间限制。比赛规则本身见《规则书》，本文引用它的章节时写作“规则 4.2”这样的形式。

## 1. 总览

- **一个选手一个进程：** 引擎为每个选手启动一个进程。组队时队友也是各自独立的进程。
- **通信方式：** 引擎把消息写到脚本的标准输入，脚本把回复写到标准输出。每条消息是一行 UTF-8 编码的 JSON 对象，以换行符结尾，对象内部不能有换行。本文的示例为了好读分成了多行。
- **记得刷新：** 每写完一行必须立刻刷新标准输出，否则引擎收不到。
- **标准错误：** 脚本写到标准错误的内容会存进这局的日志，引擎不解析，可以用来调试。
- **流程：** 引擎先发一条 `init`，脚本回 `ready`；之后每个决策 tick（规则 1.3）引擎发一条 `state`，脚本回一条 `commands`；对局结束或本队被淘汰时引擎发一条 `end`。两个决策 tick 之间，单位按已经下达的指令自己行动，脚本不用也不能干预。

| 方向 | 消息 | 什么时候 | 回复时限 |
| --- | --- | --- | --- |
| 引擎 → 脚本 | `init` | 开局一次 | 脚本须在 2000（`limits.init_ms`） 毫秒内回 `ready` |
| 脚本 → 引擎 | `ready` | 收到 `init` 之后 | |
| 引擎 → 脚本 | `state` | 每个决策 tick 一次，也就是游戏时间每 4 × 50 毫秒一次 | 脚本须在 100（`limits.decision_ms`） 毫秒内回 `commands` |
| 脚本 → 引擎 | `commands` | 每收到一条 `state` 回一条 | |
| 引擎 → 脚本 | `end` | 对局结束或本队被淘汰 | 脚本须在 2000（`limits.exit_ms`） 毫秒内退出 |

- **向前兼容：** 引擎发来的消息以后可能增加字段，脚本应当忽略不认识的字段。脚本发给引擎的消息不能带本文没有列出的字段：多余的字段在消息最外层时整条消息作废，在某条指令里时只拒绝那一条指令（5.3）。
- **机器可读的格式定义：** 资料包的 `schema/` 目录里有四份 JSON Schema，`examples/` 目录里有和本文相同的示例。示例和格式定义不一致时以 `schema/` 为准。只有一处例外：字符串的长度上限按字节算（见第 5 节），而 `schema/` 里的 `maxLength` 只能按字符数写，比实际的上限宽，这一项以本文为准。

## 2. 坐标、时间、编号和标识

- **坐标：** 整数 `x`、`y`，单位是 1/1000 格，原点在左上角，`x` 向右、`y` 向下，取值 0 到地图边长 × 1000。单位的坐标是它的圆心；建筑、工地、矿脉和枢纽的坐标是它们占地的中心，总是 1000 的倍数。距离的算法见规则 2.3。
- **格子：** 地形按格子给出。格子用列号 `i` 和行号 `j` 表示，取值 0 到地图边长减 1；格子 (i, j) 覆盖坐标 `i × 1000 ≤ x < (i + 1) × 1000`、`j × 1000 ≤ y < (j + 1) × 1000`。坐标换算成所在的格子就是各除以 1000 向下取整。
- **长度和速度：** `rules` 里的长度（射程、视野、半径等）和坐标同一个单位。速度的单位是 1/1000 格每秒。
- **时间：** 所有时长和时刻都以游戏时间的毫秒计。`tick` 是 tick 的编号，从 1 开始；第 `tick` 个 tick 开始时的游戏时间是 (`tick` − 1) × 50 毫秒。
- **编号：** 每个单位、建筑、工地和暗线有一个唯一的整数 `id`，整局不变（前进车展开成野战节点后沿用原编号）。编号不反映先后顺序。
- **选手和队伍：** 选手编号和队伍编号都是从 1 开始的整数，每局随机分配。对手是匿名的，引擎不提供对手的名字。
- **地形字符：** `.` 平地，`#` 岩壁，`~` 河谷，`o` 矿脉，`H` 枢纽。
- **高度：** 每个格子是低地或高地（规则 2.4）。高地的格子在地形之外另外列出，格式见 4.7。
- **建筑标识：** `core` 核心，`relay` 中继塔，`extractor` 采集站，`hubstation` 枢纽站，`factory` 兵工厂，`turret` 炮塔，`depot` 储能站，`battery` 重炮台，`outpost` 野战节点，`wall` 墙体，`tree` 树木，`house` 民居，`bunker` 速射堡，`lance` 重击塔，`fort` 野战工事，`supply_station` 补给站，`watchtower` 观察哨，`bridge` 桥，`airfield` 机场，`silo` 导弹发射井，`power_plant` 电厂，`radar_station` 雷达站。
- **单位标识：** `infantry` 步兵，`raider` 游骑，`heavy` 重甲，`siege` 攻城炮，`truck` 补给车，`pioneer` 前进车，`scout` 侦察车，`sapper` 工兵，`gunship` 武装直升机，`flak` 防空车，`destroyer` 歼击车，`assault` 突击兵。
- **走法标识：** `foot` 徒步，`vehicle` 车辆，`air` 飞行（规则 2.4）。
- **学说标识：** `mobile` 机动，`fortress` 筑垒，`infiltration` 渗透。

## 3. `init`：开局消息

```json
{
  "type": "init", "protocol_version": "2.0", "match_id": "m-000042", "you": 1, "team": 1,
  "players": [{"id": 1, "team": 1}, {"id": 2, "team": 2}],
  "map": {
    "size": 256,
    "terrain": [
      [169, 83, "HHHHHH"],
      [169, 84, "HHHHHH"],
      [169, 85, "HHHHHH"],
      [169, 86, "HHHHHH"],
      [169, 87, "HHHHHH"],
      [169, 88, "HHHHHH"],
      [183, 113, "HHHHHH"],
      [183, 114, "HHHHHH"],
      [183, 115, "HHHHHH"],
      [183, 116, "HHHHHH"],
      [183, 117, "HHHHHH"],
      [183, 118, "HHHHHH"],
      [125, 125, "HHHHHH"],
      [125, 126, "HHHHHH"],
      [125, 127, "HHHHHH"],
      [125, 128, "HHHHHH"],
      [125, 129, "HHHHHH"],
      [125, 130, "HHHHHH"],
      [67, 137, "HHHHHH"],
      [67, 138, "HHHHHH"],
      [67, 139, "HHHHHH"],
      [67, 140, "HHHHHH"],
      [67, 141, "HHHHHH"],
      [67, 142, "HHHHHH"],
      [81, 167, "HHHHHH"],
      [81, 168, "HHHHHH"],
      [81, 169, "HHHHHH"],
      [81, 170, "HHHHHH"],
      [81, 171, "HHHHHH"],
      [81, 172, "HHHHHH"],
      [52, 175, ".........."],
      [49, 176, "................"],
      [46, 177, "......................"],
      [45, 178, "........................"],
      [43, 179, "............................"],
      [42, 180, ".............................."],
      [41, 181, "................................"],
      [40, 182, ".................................."],
      [39, 183, "...................................."],
      [38, 184, "......................................"],
      [37, 185, "........................................"],
      [37, 186, "........................................"],
      [36, 187, ".......oooo..............................."],
      [35, 188, "##......oooo.....................oooo......."],
      [35, 189, "##......oooo.....................oooo......."],
      [35, 190, "##......oooo.....................oooo......."],
      [34, 191, "###...............................oooo........"],
      [34, 192, ".............................................."],
      [34, 193, ".............................................."],
      [33, 194, "................................................"],
      [33, 195, "................................................"],
      [33, 196, "................................................"],
      [33, 197, "................................................"],
      [33, 198, "................................................"],
      [33, 199, "................................................"],
      [33, 200, "................................................"],
      [33, 201, "................................................"],
      [33, 202, "................................................"],
      [33, 203, "................................................"],
      [34, 204, ".............................................."],
      [34, 205, ".............................................."],
      [34, 206, ".............................................."],
      [35, 207, "............................................"],
      [35, 208, "............................................"],
      [35, 209, "............................................"],
      [36, 210, ".........................................."],
      [37, 211, "........................................"],
      [37, 212, ".............oooo......................."],
      [38, 213, "............oooo......................"],
      [39, 214, "...........oooo....................."],
      [40, 215, "..........oooo...................."],
      [41, 216, "................................"],
      [42, 217, ".............................."],
      [43, 218, "............................"],
      [45, 219, "........................"],
      [46, 220, "......................"],
      [49, 221, ".~~~~~~~~~~~~~~~"],
      [52, 222, "~~~~~~~~~~"]
    ],
    "high": [[67, 137, 6], [67, 138, 6], [67, 139, 6], [67, 140, 6], [67, 141, 6], [67, 142, 6]],
    "hubs": [
      {"x": 128000, "y": 128000},
      {"x": 84000, "y": 170000},
      {"x": 70000, "y": 140000},
      {"x": 172000, "y": 86000},
      {"x": 186000, "y": 116000}
    ],
    "hub_worth": [200, 100, 75, 100, 75],
    "kind": "choke"
  },
  "cores": [{"id": 483920117, "player": 1, "x": 57000, "y": 199000}],
  "storms": [
    {"start_ms": 172500, "end_ms": 192500},
    {"start_ms": 350000, "end_ms": 370000},
    {"start_ms": 531000, "end_ms": 556000},
    {"start_ms": 716000, "end_ms": 741000},
    {"start_ms": 884000, "end_ms": 914000},
    {"start_ms": 1061500, "end_ms": 1091500},
    {"start_ms": 1219000, "end_ms": 1249000},
    {"start_ms": 1403000, "end_ms": 1433000},
    {"start_ms": 1570500, "end_ms": 1600500}
  ],
  "vp_goal": 1375, "max_time_ms": 1200000,
  "rules": {
    "rules_version": "2.0.0-draft.14", "protocol_version": "2.0", "ruleset": "full",
    "note": "时长以毫秒计，长度以 1/1000 格计，建筑占地和地图边长以格计。",
    "features": {
      "capture": true, "storm": true, "overdrive": true, "cable": false, "doctrine": false, "flank": true,
      "strategy": true
    },
    "match": {
      "min_players": 2, "max_players": 8, "tick_ms": 50, "decision_ticks": 4,
      "max_time_ms_by_players": {"2": 1200000, "3": 1200000, "4": 1200000, "5": 1800000, "6": 1800000, "7": 1800000, "8": 1800000},
      "start_energy": 300, "upkeep_period_ms": 10000,
      "vp_goal_factor_by_teams": {"2": 500, "3": 600, "4": 600, "5": 600, "6": 600, "7": 600, "8": 600},
      "pop_cap": 200
    },
    "map": {
      "side_by_players": {"2": 256, "3": 320, "4": 368, "5": 400, "6": 448, "7": 480, "8": 512},
      "hubs_per_player": 2, "hubs_extra": 1, "home_clear_radius": 20, "home_ore_count": 3,
      "outer_ore_per_player": 4, "ore_reserve_min": 1200, "ore_reserve_max": 2000, "init_reveal_radius": 24,
      "teammate_spawn_min": 48, "teammate_spawn_max": 80, "fairness_tolerance_pct": 15,
      "rival_hub_tolerance_pct": 40, "natural_terrain": true, "pass_width_min": 14, "pass_width_max": 22,
      "wall_pct_min": 3, "wall_pct_max": 20, "river_count_min": 0, "river_count_max": 2, "ford_count_min": 1,
      "ford_count_max": 2,
      "bridges": {"per_river_min": 1, "per_river_max": 2, "deck_width": 4},
      "hub_spread_pct_min": 40, "hub_spread_pct_max": 90, "high_hubs_per_player": 1, "plateau_radius_min": 9,
      "plateau_radius_max": 12, "cliff_width": 2, "ramp_count_min": 1, "ramp_count_max": 2, "ramp_width": 4,
      "trees_per_player": 48, "houses_per_player": 6, "garrison_capacity": 4, "evacuate_hp_pct": 35,
      "garrison_range_bonus": 3000
    },
    "economy": {
      "core_income": 4, "extractor_income": 2, "hub_vp": 1, "give_efficiency_pct": 90,
      "brownout_attack_pct": 50,
      "hub_worth": {"center_pct": 200, "high_pct": 75, "late_ms": 540000, "late_pct": 150}
    },
    "network": {
      "link_range": 16000, "high_relay_link_range": 20000, "build_range": 16000, "reboot_ms": 8000,
      "site_hp_pct": 25, "island_drain": 1
    },
    "engineering": {
      "build_range": 5000, "wall_support_range": 6000, "clear_range": 2000, "clear_damage": 48,
      "clear_cooldown_ms": 1000, "fort_capacity": 3, "fort_damage_pct": 40, "station_capacity": 600,
      "station_range": 16000, "unload_rate": 60
    },
    "tactics": {
      "island_seconds": 30, "island_pct": 50, "occupy_ms": 8000, "occupy_radius": 4000, "occupy_pct": 30,
      "recover_ms": 3000, "recover_radius": 3000, "wreck_ms": 90000, "recover_pct": 15, "watch_radius": 26000,
      "cover_radius": 2000, "detect_radius": 5000, "bonus_ms": 600000, "bonus_pct": 125,
      "accelerate_ms": 900000, "final_ms": 1080000, "upgrade_cost": 40, "relay_bonus": 4000, "relay_hp": 50,
      "reboot_pct": 50, "yield_pct": 115, "reserve_seconds": 45, "reserve_pct": 75, "train_pct": 120,
      "cost_pct": 90, "cooldown_pct": 80, "impact_pct": 125, "fort_slots": 2, "cover_damage_pct": 25,
      "station_bonus": 6000, "stock_bonus": 400
    },
    "supply": {
      "range": 12000, "regen": 5, "decay": 1, "starved_speed_pct": 50, "truck_range": 6000, "truck_give": 5,
      "truck_load": 20
    },
    "vision": {
      "structure": 14000, "dark_structure": 4000, "site": 4000, "starved_unit": 4000,
      "high_ground_reveal_ms": 2000, "rock_blocks": true
    },
    "movement": {
      "arrive_radius": 500, "waypoint_radius": 2400, "squeeze_range": 8000, "walls_before_corners": true,
      "stuck_ms": 2000, "queue_wait_ms": 5000, "follow_range": 3000, "max_queue": 16, "river_speed_pct": 50,
      "route_credit_per_tick": 16000, "route_credit_cap": 64000
    },
    "combat": {
      "min_damage": 1, "acquire_extra": 4000, "high_ground_range_bonus": 2000, "aim_while_reloading": true,
      "suppress": {"ms": 1000, "radius": 3000, "pct": 50},
      "core_loss": {"hp": 150, "window_ms": 3000}
    },
    "structures": {
      "core": {
        "buildable": false, "terrain": "plain", "size": 8, "hp": 1500, "upkeep": 0, "attack": 14,
        "cooldown_ms": 450, "range": 13000, "min_range": 0, "anti_air": true,
        "trains": ["infantry", "truck"]
      },
      "relay": {"buildable": true, "terrain": "plain", "size": 4, "cost": 30, "build_ms": 8000, "hp": 80, "upkeep": 1},
      "extractor": {"buildable": true, "terrain": "ore", "size": 4, "cost": 50, "build_ms": 15000, "hp": 120, "upkeep": 0},
      "hubstation": {"buildable": true, "terrain": "hub", "size": 6, "cost": 80, "build_ms": 25000, "hp": 200, "upkeep": 0},
      "factory": {
        "buildable": true, "terrain": "plain", "size": 6, "cost": 105, "build_ms": 25000, "hp": 300,
        "upkeep": 2,
        "trains": [
          "infantry", "raider", "heavy", "siege", "truck", "pioneer", "scout", "sapper", "flak", "destroyer",
          "assault"
        ]
      },
      "turret": {
        "buildable": true, "terrain": "plain", "size": 4, "cost": 70, "build_ms": 20000, "hp": 300,
        "upkeep": 2, "attack": 12, "cooldown_ms": 500, "range": 13000, "min_range": 0, "anti_air": true
      },
      "depot": {
        "buildable": true, "terrain": "plain", "size": 4, "cost": 100, "build_ms": 25000, "hp": 200,
        "upkeep": 2, "charge_max": 300, "charge_rate": 2
      },
      "battery": {
        "buildable": true, "terrain": "plain", "doctrine": "fortress", "size": 4, "cost": 140,
        "build_ms": 35000, "hp": 300, "upkeep": 3, "attack": 40, "cooldown_ms": 2000, "range": 26000,
        "min_range": 10000, "indirect": true
      },
      "outpost": {
        "buildable": false, "terrain": "plain", "doctrine": "mobile", "size": 4, "hp": 150, "upkeep": 2,
        "charge_max": 200, "charge_rate": 2
      },
      "wall": {"buildable": true, "terrain": "plain", "size": 2, "cost": 15, "build_ms": 5000, "hp": 135, "upkeep": 0},
      "tree": {"buildable": false, "terrain": "plain", "size": 2, "hp": 48, "upkeep": 0},
      "house": {"buildable": false, "terrain": "plain", "size": 4, "hp": 320, "upkeep": 0},
      "bunker": {
        "buildable": true, "terrain": "plain", "size": 4, "cost": 85, "build_ms": 18000, "hp": 360,
        "upkeep": 2, "attack": 6, "cooldown_ms": 200, "range": 9000, "min_range": 0, "suppresses": true
      },
      "lance": {
        "buildable": true, "terrain": "plain", "size": 4, "cost": 130, "build_ms": 30000, "hp": 260,
        "upkeep": 3, "attack": 150, "cooldown_ms": 2600, "range": 18000, "min_range": 5000, "pierce": true
      },
      "fort": {"buildable": true, "terrain": "plain", "size": 4, "cost": 45, "build_ms": 8000, "hp": 240, "upkeep": 0},
      "supply_station": {
        "buildable": true, "terrain": "plain", "size": 4, "cost": 70, "build_ms": 12000, "hp": 200,
        "upkeep": 0
      },
      "watchtower": {"buildable": true, "terrain": "plain", "size": 2, "cost": 30, "build_ms": 7000, "hp": 85, "upkeep": 0},
      "bridge": {
        "buildable": true, "terrain": "river", "size": 8, "cost": 50, "build_ms": 14000, "hp": 400,
        "upkeep": 0
      },
      "airfield": {
        "buildable": true, "terrain": "plain", "size": 6, "cost": 130, "build_ms": 28000, "hp": 260,
        "upkeep": 2,
        "trains": ["gunship"]
      },
      "silo": {
        "buildable": true, "terrain": "plain", "size": 6, "cost": 180, "build_ms": 30000, "hp": 400,
        "upkeep": 4
      },
      "power_plant": {"buildable": false, "terrain": "plain", "size": 10, "hp": 1000, "upkeep": 0},
      "radar_station": {"buildable": false, "terrain": "plain", "size": 8, "hp": 1000, "upkeep": 0}
    },
    "units": {
      "infantry": {
        "mobility": "foot", "cost": 30, "train_ms": 14000, "pop": 1, "hp": 60, "armor": 0, "attack": 3,
        "cooldown_ms": 300, "range": 9000, "min_range": 0, "structure_damage_pct": 75, "anti_air": true,
        "speed": 5200, "radius": 500, "rations": 60, "upkeep": 1, "vision": 18000
      },
      "raider": {
        "mobility": "vehicle", "cost": 45, "train_ms": 14000, "pop": 1, "hp": 60, "armor": 0, "attack": 7,
        "cooldown_ms": 500, "range": 6000, "min_range": 0, "structure_damage_pct": 175, "speed": 10000,
        "radius": 700, "rations": 240, "upkeep": 1, "vision": 22000
      },
      "heavy": {
        "mobility": "vehicle", "cost": 90, "train_ms": 22000, "pop": 2, "hp": 300, "armor": 5, "attack": 42,
        "cooldown_ms": 2100, "range": 7000, "min_range": 0, "structure_damage_pct": 90, "speed": 4400,
        "radius": 1000, "rations": 50, "upkeep": 3, "vision": 18000
      },
      "siege": {
        "mobility": "vehicle", "cost": 110, "train_ms": 27000, "pop": 3, "hp": 90, "armor": 0, "attack": 56,
        "cooldown_ms": 3000, "range": 19000, "min_range": 7000, "structure_damage_pct": 185, "indirect": true,
        "speed": 3800, "radius": 950, "rations": 55, "upkeep": 3, "vision": 18000
      },
      "truck": {
        "mobility": "vehicle", "cost": 60, "train_ms": 15000, "pop": 2, "hp": 100, "armor": 2, "speed": 6000,
        "radius": 800, "cargo": 600, "upkeep": 1, "vision": 18000
      },
      "pioneer": {
        "doctrine": "mobile", "mobility": "vehicle", "cost": 100, "train_ms": 25000, "pop": 2, "hp": 150,
        "armor": 0, "speed": 6000, "radius": 900, "upkeep": 2, "vision": 18000
      },
      "scout": {
        "mobility": "vehicle", "cost": 40, "train_ms": 10000, "pop": 1, "hp": 40, "armor": 0, "speed": 11400,
        "radius": 600, "rations": 150, "upkeep": 1, "vision": 30000
      },
      "sapper": {
        "mobility": "foot", "cost": 65, "train_ms": 18000, "pop": 2, "hp": 85, "armor": 1, "speed": 4800,
        "radius": 480, "rations": 80, "upkeep": 2, "vision": 15000
      },
      "gunship": {
        "mobility": "air", "cost": 130, "train_ms": 26000, "pop": 3, "hp": 120, "armor": 0, "attack": 30,
        "cooldown_ms": 1500, "range": 8000, "min_range": 0, "structure_damage_pct": 50, "speed": 9000,
        "radius": 850, "rations": 90, "upkeep": 4, "vision": 22000
      },
      "flak": {
        "mobility": "vehicle", "cost": 80, "train_ms": 18000, "pop": 2, "hp": 120, "armor": 0, "attack": 18,
        "cooldown_ms": 400, "range": 18000, "min_range": 0, "structure_damage_pct": 100, "anti_air": true,
        "air_only": true, "speed": 6000, "radius": 880, "rations": 60, "upkeep": 2, "vision": 20000
      },
      "destroyer": {
        "mobility": "vehicle", "cost": 105, "train_ms": 24000, "pop": 3, "hp": 100, "armor": 1, "attack": 50,
        "cooldown_ms": 2800, "range": 22000, "min_range": 8000, "structure_damage_pct": 0,
        "vehicle_only": true, "speed": 4200, "radius": 920, "rations": 50, "upkeep": 3, "vision": 16000
      },
      "assault": {
        "mobility": "foot", "cost": 45, "train_ms": 15000, "pop": 1, "hp": 75, "armor": 0, "attack": 9,
        "cooldown_ms": 400, "range": 5000, "min_range": 0, "structure_damage_pct": 25, "speed": 6600,
        "radius": 500, "rations": 55, "upkeep": 2, "vision": 16000
      }
    },
    "capture": {"channel_ms": 6000, "range": 2000},
    "storm": {
      "count": 9, "interval_min_ms": 150000, "interval_max_ms": 200000,
      "durations_ms": [20000, 20000, 25000, 25000, 30000, 30000, 30000, 30000, 30000],
      "link_range": 10000, "vision_penalty": 4000, "vision_min": 4000
    },
    "overdrive": {
      "active_ms": 10000, "overheat_ms": 20000,
      "output_pct": {"extractor": 200, "hubstation": 200, "factory": 200, "turret": 125, "battery": 200},
      "relay_link_range": 23000, "overheat_relay_link_range": 10000, "overheat_damage_pct": 150
    },
    "cable": {
      "cost": 40, "build_ms": 10000, "upkeep": 1, "max_range": 33000, "max_per_player": 4,
      "detect_range": 7000
    },
    "doctrine": {
      "research_cost": 150, "research_ms": 30000,
      "mobile": {"rations_pct": 150, "truck_speed": 9000},
      "fortress": {"structure_hp_pct": 125, "reboot_ms": 3000},
      "infiltration": {
        "stealth_unit_range": 6000, "stealth_structure_range": 13000, "stealth_reveal_ms": 5000,
        "cable_detect_range": 10000, "hack_channel_ms": 5000, "hack_paralysis_ms": 15000,
        "hack_immunity_ms": 30000, "hack_range": 2000
      }
    },
    "flank": {"damage_pct": 150, "window_ms": 1000},
    "strategy": {
      "period_ms": 180000, "notice_ms": 15000, "window_ms": 20000, "radius": 14000, "vp_per_second": 5,
      "reserve_range": 22000, "repair_cost": 3, "repair_hp": 8, "repair_stock": 4, "repair_cooldown_ms": 5000,
      "signal_cost": 6, "signal_cooldown_ms": 60000, "signal_ms": 12000, "scan_range": 30000,
      "contact_cell": 8000
    },
    "strike": {
      "charge_ms": 100000, "initial_charge_ms": 40000, "cost": 100, "flight_ms": 12000, "radius": 8000,
      "damage": 400, "core_damage_pct": 50, "max_per_player": 3,
      "intercept": {"hp": 180, "window_ms": 5000}
    },
    "facilities": {
      "plants_per_player": 1, "radars_per_player": 1, "range": 4000, "claim_ms": 8000, "plant_income": 2,
      "radar_vision": 36000
    },
    "limits": {
      "decision_ms": 100, "reserve_ms": 30000, "init_ms": 2000, "exit_ms": 2000, "memory_mb": 512,
      "max_line_bytes": 262144, "max_commands": 512, "say_bytes": 256, "memo_bytes": 200, "max_marks": 8,
      "mark_label_bytes": 32
    }
  }
}
```

| 字段 | 含义 |
| --- | --- |
| `protocol_version` | 协议版本。主版本号不同表示不兼容 |
| `match_id` | 这局比赛的标识，只用于日志 |
| `you`、`team` | 你的选手编号和队伍编号 |
| `players` | 所有选手和他们的队伍 |
| `map.size` | 地图边长，以格计 |
| `map.terrain` | 开局已知的地形，格式见 4.7。没有列出的格子都还没探明 |
| `map.high` | `map.terrain` 列出的格子里是高地的那些，格式见 4.7 |
| `map.hubs` | 全部枢纽的坐标（占地中心） |
| `map.hub_worth` | 和 `map.hubs` 一一对应的分值，百分数：100 是普通枢纽，中央枢纽更高，台地枢纽更低（规则 5.8） |
| `map.kind` | 这张图是哪一种：`open` 是开阔图，`choke` 是隘口图（规则 2.8） |
| `cores` | 你和队友的核心。敌方核心的位置不提供 |
| `storms` | 磁暴时间表。每一项的 `start_ms` 是开始时刻，`end_ms` 是结束时刻（不含），开始时间落在这一段里的 tick 是磁暴 tick；列出全部 `storm.count` 次，包括排在时间上限之后、不会发生的 |
| `vp_goal` | 胜利点门槛 |
| `max_time_ms` | 这局的时间上限 |
| `rules` | 这局实际使用的全部规则数值和开关，内容就是 `rules.json`。脚本应当从这里读数值 |

对局种子不在 `init` 里，对局结束后才公开。

`rules` 里各组数值的键名就是《规则书》括号里写的路径，比如 `rules.network.link_range`。建筑和单位的属性按下表取，不适用的属性没有这个键（比如补给车没有 `attack`，核心没有 `cost`）。

| 键 | 在哪里 | 含义 |
| --- | --- | --- |
| `cost`、`upkeep`、`hp` | 建筑和单位 | 造价、维护费、生命值上限 |
| `build_ms`、`train_ms` | 建筑、单位 | 施工、训练要多少毫秒 |
| `attack`、`cooldown_ms`、`range`、`min_range` | 有武器的建筑和单位 | 攻击力、冷却时间、射程、最小射程（边缘距离） |
| `size`、`buildable`、`terrain` | 建筑 | 占地的边长（格）；能不能用 `build` 建造；要建在什么地形上（`plain` 平地、`ore` 矿脉、`hub` 枢纽、`river` 跨过河谷，只有桥） |
| `anti_air`、`indirect`、`pierce`、`suppresses` | 有武器的建筑和单位 | 为 `true` 时表示能打飞行单位、曲射能越过岩壁、不扣护甲、会压制徒步单位（规则 7.8 到 7.10）；没有这个键就是不能 |
| `mobility`、`pop`、`armor`、`speed`、`radius`、`vision` | 单位 | 走法、人口、护甲、速度、半径、视野 |
| `rations`、`structure_damage_pct` | 有武器的单位 | 口粮上限、打建筑的伤害百分比 |
| `cargo` | 补给车 | 货量上限 |
| `trains` | 核心、兵工厂、机场 | 能训练的单位。单位自己带 `doctrine` 的，还要有对应的学说 |
| `charge_max`、`charge_rate` | 储能站、野战节点 | 电量上限、在网时每秒的充电量。孤岛放电不按它算，见规则 4.3 |
| `doctrine` | 学说专属的建筑和单位 | 需要哪种学说 |

两个容易漏看的上限不在建筑和单位的属性里：`combat.core_loss` 是核心一段时间里最多掉多少血（规则 7.11），`strike.max_per_player` 是每人最多造几座发射井（规则 5.10）。

收到 `init` 后回复：

```json
{"type": "ready"}
```

## 4. `state`：每个决策 tick 的局面

`state` 描述的是第 `tick` 个 tick 开始时你能知道的一切，这个 tick 是决策 tick。你回复的指令在这个 tick 里生效。

```json
{
  "type": "state", "tick": 2401, "time_ms": 120000,
  "storm": {"active": false, "next_change_ms": 172500},
  "me": {
    "id": 1, "team": 1, "energy": 212, "income": 8, "upkeep_due": 6, "next_upkeep_ms": 130000,
    "brownout": false, "doctrine": null, "research": null, "pop": 6, "pop_cap": 200, "cables": 0
  },
  "allies": [],
  "teams": [{"id": 1, "vp": 0, "eliminated": false}, {"id": 2, "vp": 36, "eliminated": false}],
  "players": [
    {"id": 1, "team": 1, "core_alive": true, "doctrine": null},
    {"id": 2, "team": 2, "core_alive": true, "doctrine": null}
  ],
  "structures": [
    {
      "id": 483920117, "type": "core", "owner": 1, "team": 1, "x": 57000, "y": 199000, "hp": 1500,
      "max_hp": 1500, "built": true, "power": "grid", "status": "online", "heat": "none", "visible": true,
      "seen_ms": 120000, "comp": 1, "attack_cd": 0, "target": null, "training": null
    },
    {
      "id": 1730044812, "type": "relay", "owner": 1, "team": 1, "x": 66000, "y": 187000, "hp": 80,
      "max_hp": 80, "built": true, "power": "grid", "status": "online", "heat": "none", "visible": true,
      "seen_ms": 120000, "comp": 1
    },
    {
      "id": 96611270, "type": "extractor", "owner": 1, "team": 1, "x": 45000, "y": 189000, "hp": 120,
      "max_hp": 120, "built": true, "power": "grid", "status": "online", "heat": "none", "visible": true,
      "seen_ms": 120000, "comp": 1
    },
    {
      "id": 2001948333, "type": "extractor", "owner": 1, "team": 1, "x": 70000, "y": 190000, "hp": 120,
      "max_hp": 120, "built": true, "power": "grid", "status": "online", "heat": "none", "visible": true,
      "seen_ms": 120000, "comp": 1
    },
    {
      "id": 754190026, "type": "relay", "owner": 1, "team": 1, "x": 76000, "y": 176000, "hp": 8, "max_hp": 80,
      "built": false, "power": "none", "status": "building", "heat": "none", "visible": true,
      "seen_ms": 120000,
      "progress": {"done": 2350, "total": 8000}
    },
    {
      "id": 1163300492, "type": "relay", "owner": 2, "team": 2, "x": 150000, "y": 100000, "hp": 80,
      "max_hp": 80, "built": true, "power": "grid", "status": "online", "heat": "none", "visible": false,
      "seen_ms": 96000
    }
  ],
  "units": [
    {
      "id": 1288405561, "type": "infantry", "owner": 1, "team": 1, "x": 75200, "y": 179200, "vx": 0, "vy": 0,
      "hp": 60, "max_hp": 60, "starved": false, "channel": null,
      "order": {"op": "attack", "target": 829915003},
      "queue": [],
      "attack_cd": 0, "stance": "auto", "rations": 57, "max_rations": 60
    },
    {
      "id": 310077642, "type": "infantry", "owner": 1, "team": 1, "x": 73100, "y": 180900, "vx": 3660,
      "vy": -3660, "hp": 60, "max_hp": 60, "starved": false, "channel": null,
      "order": {"op": "attack_move", "x": 84000, "y": 170000},
      "queue": [],
      "attack_cd": 0, "stance": "auto", "rations": 60, "max_rations": 60
    },
    {
      "id": 1902233410, "type": "infantry", "owner": 1, "team": 1, "x": 63500, "y": 192200, "vx": 0, "vy": 0,
      "hp": 60, "max_hp": 60, "starved": false, "channel": null,
      "order": {"op": "hold"},
      "queue": [],
      "attack_cd": 0, "stance": "auto", "rations": 60, "max_rations": 60
    },
    {
      "id": 1544003217, "type": "infantry", "owner": 1, "team": 1, "x": 61750, "y": 194250, "vx": 0, "vy": 0,
      "hp": 60, "max_hp": 60, "starved": false, "channel": null, "order": null,
      "queue": [],
      "attack_cd": 0, "stance": "auto", "rations": 60, "max_rations": 60
    },
    {
      "id": 667120948, "type": "truck", "owner": 1, "team": 1, "x": 73500, "y": 183500, "vx": 0, "vy": 0,
      "hp": 100, "max_hp": 100, "starved": false, "channel": null,
      "order": {"op": "follow", "target": 1288405561},
      "queue": [],
      "cargo": 580, "max_cargo": 600
    },
    {
      "id": 829915003, "type": "raider", "owner": 2, "team": 2, "x": 79400, "y": 175600, "vx": 8120,
      "vy": -5820, "hp": 60, "max_hp": 60, "starved": false, "channel": null
    }
  ],
  "cables": [],
  "ores": [
    {"x": 45000, "y": 189000, "reserve": 1296},
    {"x": 70000, "y": 190000, "reserve": 1384},
    {"x": 52000, "y": 214000, "reserve": 1650}
  ],
  "terrain_new": [[87, 162, "..##"], [87, 163, "...."]],
  "high_new": [],
  "events": [
    {
      "type": "damaged", "tick": 2397, "id": 754190026, "amount": 12,
      "hit": {
        "kind": "site", "entity_type": "relay", "x": 76000, "y": 176000, "hp": 8, "source": "weapon",
        "direction": "e", "attacker": 829915003
      }
    },
    {"type": "trained", "tick": 2399, "id": 1544003217, "at": 483920117}
  ],
  "inbox": [],
  "rejected": [{"index": 1, "op": "build", "reason": "no_anchor"}],
  "time": {"reserve_ms": 29875, "last_ms": 14, "timeouts": 0},
  "field": {
    "zone": null, "controller": null, "starts_in_ms": 0, "remaining_ms": 0, "scan": null, "decoy": null,
    "contacts": [],
    "signal_cd_ms": 0, "repair_cd_ms": 0
  }
}
```

### 4.1 顶层字段

| 字段 | 含义 |
| --- | --- |
| `tick` | 当前 tick |
| `time_ms` | 当前 tick 开始时的游戏时间 |
| `storm.active` | 这个 tick 是不是磁暴 tick |
| `storm.next_change_ms` | 磁暴状态下一次改变的时刻：没有磁暴时是下一次磁暴的开始时刻，磁暴中是这次磁暴的结束时刻；之后不再有磁暴时为 `null` |
| `me` | 你自己的账目，见 4.2 |
| `allies` | 每个队友的 `id`、能量 `energy` 和是否限电 `brownout` |
| `teams` | 每支队伍的胜利点 `vp` 和是否已被淘汰 `eliminated` |
| `players` | 每个选手的队伍、核心是否还在 `core_alive`、学说 `doctrine`。对敌方选手，`doctrine` 为 `null` 表示没有学说或者你们还没侦察到 |
| `structures` | 建筑和工地，见 4.3 |
| `units` | 单位，见 4.4 |
| `cables` | 暗线，见 4.5 |
| `ores` | 当前视野内每条矿脉的坐标（占地中心）和剩余储量 `reserve` |
| `terrain_new` | 上一条发给你的 `state` 之后新探明的格子，格式见 4.7 |
| `high_new` | `terrain_new` 列出的格子里是高地的那些，格式见 4.7 |
| `events` | 上一条发给你的 `state` 之后发生的、你能知道的事，见 4.6 |
| `inbox` | 上一条发给你的 `state` 之后队友发来的队内消息，见第 6 节 |
| `rejected` | 你上一条 `commands` 里被拒绝的指令，见 5.3 |
| `time` | 计时信息，见第 7 节 |

平时“上一条 `state` 之后”就是上一个决策 tick 之后的 4 个 tick。超时被跳过若干个决策 tick 之后（第 7 节），`terrain_new`、`high_new`、`events`、`inbox` 把中间漏掉的全部补上，按发生的先后排列。

`state.occupations` 返回可见的临时占领位置 `at`、队伍 `team` 和连续停留时间 `held_ms`。`state.wrecks` 返回可见物资的 `id`、`at`、`energy`、`rations`、`remaining_ms` 及可见的回收进度 `recovered_ms`。空数组可省略。建筑的 `upgrade` 表示升级分支，友方枢纽站的 `emergency_seconds` 表示应急剩余秒数。己方隐蔽单位带有 `concealed=true`，训练完成事件的 `paid` 记录实际花费。

`state.strikes` 列出飞行中的导弹，敌我双方的都有：编号 `id`、发射的选手 `by`、落点 `x`、`y`、还有多久落地 `lands_in_ms` 和剩下的耐久 `hp`（规则 5.11）。没有导弹在飞时省略。爆炸半径是 `rules.strike.radius`，不分敌我，看到落点离自己的单位近就该走开（规则 5.10）。

开启 `strategy` 后，`state.field` 的 `reward_pct` 表示据点奖励比例，`decisive=true` 表示决胜据点。`state.field` 提供据点坐标 `zone`、控制队 `controller`、开放倒计时 `starts_in_ms` 和剩余时间 `remaining_ms`。己方扫描中心 `scan`、诱饵中心 `decoy` 和扫描回波数组 `contacts` 使用 `{x,y}` 坐标。未生效的坐标和控制队为 `null`。雷达与维修剩余冷却为 `signal_cd_ms`、`repair_cd_ms`。

### 4.2 `me`

| 字段 | 含义 |
| --- | --- |
| `id`、`team` | 你的选手编号和队伍编号，和 `init` 里的 `you`、`team` 相同 |
| `energy` | 能量余额 |
| `income` | 最近一次每秒结算的能量收入 |
| `upkeep_due` | 按当前局面，下次收维护费时要付的金额 |
| `next_upkeep_ms` | 下次收维护费的时刻 |
| `brownout` | 是否处于限电 |
| `doctrine` | 已生效的学说，没有则为 `null` |
| `research` | 研究中的学说和进度 `done`/`total`（毫秒），没有则为 `null` |
| `pop`、`pop_cap` | 存活加训练中的单位占用的人口，以及上限 |
| `cables` | 已建成加施工中的暗线数 |

### 4.3 `structures`

列表里有四类建筑：友方的全部建筑和工地；当前视野内的敌方和中立建筑、工地；以前见过、现在不在视野内的敌方和中立建筑（`visible` 为 `false`，内容是最后一次看到时的样子）；所有人都看得见的中立设施和建成的发射井（规则 14.5）。中立的树木、民居、桥和设施，`owner` 与 `team` 都是 0。

| 字段 | 谁的建筑有 | 含义 |
| --- | --- | --- |
| `id`、`type`、`owner`、`team`、`x`、`y` | 全部 | 编号、建筑标识、主人、队伍、坐标（占地中心）。占地的边长按 `type` 从 `rules` 里取 |
| `hp`、`max_hp` | 全部 | 生命值和上限。工地的 `max_hp` 是它完工后的上限 |
| `built` | 全部 | `false` 表示还是工地 |
| `power` | 全部 | 供电状态：`grid` 在网，`island` 孤岛，`none` 无电。工地一律是 `none` |
| `status` | 全部 | 综合状态，见下表 |
| `heat` | 全部 | `overdrive` 超载中，`overheated` 过热中，`none` 都不是。单独给出是因为超载和过热在建筑熄灭或被瘫痪时照样在走，这时 `status` 显示的是别的状态 |
| `visible` | 全部 | 这个 tick 是否被本队看得见 |
| `seen_ms` | 全部 | 最后一次看到它的时刻；现在看得见时等于当前的 `time_ms` |
| `comp` | 友方已完工、正在导通的建筑 | 电网分量的标号。标号相同表示互相连通；标号本身没有含义，每个决策 tick 可能变化。墙体和被瘫痪的建筑没有这个字段 |
| `progress` | 友方工地 | 施工进度 `done`/`total`（毫秒） |
| `attack_cd`、`target` | 友方有武器的建筑 | 武器冷却还剩多少毫秒，0 表示现在就能开火；用 `attack` 指定的目标，没有时为 `null` |
| `charge`、`max_charge` | 友方储能站和野战节点 | 电量和容量 |
| `arming` | 建成的发射井，敌方的也有 | 充能进度 `done`/`total`（毫秒），相等时就能发射 |
| `deck` | 桥 | 桥面盖住的格子：左上角的格子 `i`、`j` 和宽 `w`、高 `h`。车辆从这里过河 |
| `claim` | 电厂和雷达站 | 现在归哪个选手 `holder`，哪支队伍正在占 `claimant`，已经占了多久 `held_ms`；0 表示没有（规则 5.9） |
| `stock` | 已建成的友方补给站 | 口粮库存，上限见 `engineering.station_capacity` |
| `timers` | 友方建筑 | 正在走的倒计时，可能有 `reboot`、`overdrive`、`overheat`、`paralysis`、`immunity`，数值是还剩多少毫秒，当前这个 tick 也算在内。没有倒计时在走时不带这个字段 |
| `training` | 友方能训练的建筑 | 训练中的单位 `type`、进度 `done`/`total`（毫秒）和是否在等空位 `waiting`；空闲时为 `null` |

`status` 按下表从上到下取第一个符合的。它只给出最要紧的一种状态，超载和过热另看 `heat`：

| `status` | 含义 | 是否在工作 |
| --- | --- | --- |
| `building` | 工地 | 否 |
| `paralyzed` | 被骇入瘫痪 | 否 |
| `dark` | 熄灭（无电） | 否 |
| `rebooting` | 重启中 | 否 |
| `overheated` | 过热中 | 否 |
| `overdrive` | 超载中 | 是 |
| `island` | 孤岛供电，正常工作 | 是（功能受限，见规则 4.2） |
| `online` | 在网，正常工作 | 是 |

### 4.4 `units`

列表里有友方的全部单位和本队这个 tick 看得见的敌方单位（规则 14.2）。敌方单位不再被看见后就不再出现。潜行的敌方游骑在视野内也不一定出现：它要离本队的单位或工作中的有武器建筑足够近，或者正处于显形期。它在显形期里打过或骇入过本队的东西时，即使不在视野内也会出现，并且可以被攻击（规则第 13 节）。

| 字段 | 谁的单位有 | 含义 |
| --- | --- | --- |
| `id`、`type`、`owner`、`team`、`x`、`y` | 全部 | 编号、单位标识、主人、队伍、坐标（圆心） |
| `vx`、`vy` | 全部 | 上一个 tick 的速度，单位是 1/1000 格每秒 |
| `hp`、`max_hp` | 全部 | 生命值和上限 |
| `starved` | 全部 | 是否断粮 |
| `channel` | 全部 | 正在引导时是 `{"op": "capture" 或 "hack", "target": 目标编号}`，友方单位还带进度 `done`/`total`（毫秒）；没有引导时为 `null` |
| `order`、`queue` | 友方 | 当前指令和排队的指令列表，格式见下文；待命时 `order` 为 `null`，`queue` 为空列表 |
| `attack_cd`、`stance` | 友方有武器的单位 | 武器冷却还剩多少毫秒；姿态 `auto` 或 `passive` |
| `rations`、`max_rations` | 友方有口粮的单位 | 口粮和上限 |
| `cargo`、`max_cargo` | 友方补给车 | 货量和上限 |
| `flanked`、`suppressed` | 全部 | 为 `true` 时表示正被夹击（规则 7.7）、正被压制（规则 7.8）；不是时省略 |

`order` 和 `queue` 里的每一项是一个对象，`op` 是指令标识，其余字段和下达这条指令时相同（不含 `ids` 和 `queue`），例如 `{"op": "move", "x": 120000, "y": 64000}`、`{"op": "attack", "target": 123456}`、`{"op": "hold"}`。巡逻的指令开始执行后多出 `from_x`、`from_y` 两个字段，是它往返的另一端。

### 4.5 `cables`

列表里有友方的全部暗线和本队已发现的敌方暗线。每项有 `id`、`owner`、`team`、两端建筑的编号 `a` 和 `b`、两端的坐标 `ax`、`ay`、`bx`、`by`、是否建成 `built`；友方施工中的暗线还带 `progress`（毫秒）。敌方暗线两端的建筑如果本队从没见过，就不在 `structures` 里，位置以这里的坐标为准。

### 4.6 `events`

`events` 是上一条 `state` 之后发生的事件，方便脚本不用自己比对前后两个局面。每项都有 `type` 和发生时的 `tick`，其余字段见下表。事件只是提示，局面以 `state` 的其他字段为准。

| `type` | 其余字段 | 含义 |
| --- | --- | --- |
| `completed` | `id` | 你的一座建筑或一条暗线完工 |
| `trained` | `id`、`at` | 你的一个单位出厂，`at` 是训练它的建筑 |
| `destroyed` | `id`、`kind`、`entity_type`、`owner`、`x`、`y` | 你的或本队视野内的一个单位、建筑、工地或暗线消失了（被摧毁、被拆除或随主人淘汰）。`kind` 是 `unit`、`structure`、`site`、`cable` 之一；暗线没有 `x`、`y` |
| `captured` | `id`、`from`、`to`、`x`、`y` | 一座建筑易主，从选手 `from` 到选手 `to`。你的建筑被夺、你夺了别人的、或发生在本队视野内时出现 |
| `power_changed` | `id`、`power` | 你的一座建筑的供电状态变了 |
| `hacked` | `id`、`by_player` | 你的一座建筑被骇入瘫痪 |
| `channel_broken` | `id`、`op` | 你的一个单位的引导被中断 |
| `storm_start`、`storm_end` | 无 | 磁暴开始、结束 |
| `doctrine_known` | `player`、`doctrine` | 本队刚侦察到一名敌方选手的学说（规则 13.3） |
| `cable_found` | `id` | 本队刚发现一条敌方暗线 |
| `brownout` | `active` | 你进入或解除限电 |
| `core_lost` | `player` | 一名选手的核心被毁，所有人都能收到 |
| `team_eliminated` | `team` | 一支队伍被淘汰，所有人都能收到 |
| `research_done` | `doctrine` | 你的学说研究完成 |
| `flanked` | `id` | 本队看得见的一个单位在这段时间里被夹击过，敌我双方的都有，`tick` 是最后一次 |
| `launched` | `id`、`by`、`x`、`y` | 选手 `by` 的发射井 `id` 朝 (x, y) 发射了导弹，所有人都能收到 |
| `struck` | `by`、`x`、`y` | 选手 `by` 的导弹在 (x, y) 落地，所有人都能收到 |
| `intercepted` | `id`、`by`、`x`、`y` | 飞往 (x, y) 的导弹 `id` 被选手 `by` 的防空车打了下来，所有人都能收到 |
| `claimed` | `id`、`by`、`x`、`y` | 中立设施 `id` 被选手 `by` 占下，所有人都能收到 |
| `damaged` | `id`、`amount`、`hit` | 己方单位、建筑或工地的累计伤害，`tick` 和 `hit` 对应最后一次命中 |

每个受伤目标在下一次决策的 `state.events` 中收到一条 `damaged`。`hit.kind` 为 `unit`、`structure` 或 `site`，`hit.entity_type` 是目标类型，`hit.x`、`hit.y` 是目标受击时的位置，`hit.hp` 是最后一次命中后的生命值，零表示当时已被摧毁。`hit.source` 为 `weapon` 或 `missile`。普通武器的 `hit.direction` 从目标指向射手，正北起顺时针依次为 `n`、`ne`、`e`、`se`、`s`、`sw`、`w`、`nw`，重合时省略。仅在开火时本队可见射手的情况下返回 `hit.attacker` 编号，反击前应检查当前视野。导弹不返回方向或射手。旧版事件可能没有 `hit`。

### 4.7 地形分段

`init.map.terrain` 和 `state.terrain_new` 用同一种格式：一个列表，每一项是 `[i, j, "字符串"]`，表示从格子 (i, j) 开始向右连续的若干个格子，字符串里第 k 个字符（从 0 起）是格子 (i + k, j) 的地形，字符见第 2 节。一段不跨行。每个格子只在第一次被本队探明时出现一次，之后地形不会再变。例如 `[60, 12, "..##~"]` 表示格子 (60, 12) 和 (61, 12) 是平地，(62, 12) 和 (63, 12) 是岩壁，(64, 12) 是河谷。

`init.map.high` 和 `state.high_new` 列出高地的格子，也是一个列表，每一项是 `[i, j, n]`，表示格子 (i, j) 到 (i + n − 1, j) 这 n 个格子是高地，一段不跨行。它们只覆盖同一条消息里 `map.terrain` 或 `terrain_new` 列出的格子，那些格子里没有出现在这里的都是低地。例如 `[70, 30, 12]` 表示格子 (70, 30) 到 (81, 30) 是高地。

## 5. `commands`：你的回复

```json
{
  "type": "commands", "tick": 2401,
  "commands": [
    {"op": "build", "type": "turret", "x": 70000, "y": 184000},
    {"op": "train", "at": 483920117, "type": "infantry"},
    {"op": "attack", "ids": [1288405561, 310077642], "target": 829915003},
    {"op": "move", "ids": [1544003217], "x": 74000, "y": 181000},
    {"op": "attack_move", "ids": [1544003217], "x": 84000, "y": 170000, "queue": true},
    {"op": "stance", "ids": [1902233410], "mode": "passive"}
  ],
  "say": {"signal": "help", "x": 76000, "y": 176000},
  "memo": "前线工地被游骑骚扰，步兵回防",
  "marks": [{"x": 76000, "y": 176000, "label": "回防"}]
}
```

| 字段 | 必填 | 含义 |
| --- | --- | --- |
| `type` | 是 | 固定为 `commands` |
| `tick` | 是 | 你回复的是哪个 tick 的 `state`，必须和它的 `tick` 相同 |
| `commands` | 是 | 指令列表，可以为空，最多 512（`limits.max_commands`） 条，多出的被拒绝 |
| `say` | 否 | 发给队友的一条队内消息，见第 6 节 |
| `memo` | 否 | 一句给观众看的话，不超过 200（`limits.memo_bytes`） 字节。两人对局时写在记分牌的名字下面，只放得下十几个字，先写现在想干什么；全文在战况面板里。对局面没有任何影响 |
| `marks` | 否 | 画在回放地图上的标记，最多 8（`limits.max_marks`） 个，每个有坐标 `x`、`y` 和可选的 `label`（不超过 32（`limits.mark_label_bytes`） 字节）。对局面没有任何影响 |

本文所有的长度上限都按 UTF-8 编码后的字节数算，一个汉字通常占 3 个字节。`say`、`memo`、`marks` 里格式不对或超长的那一个字段整个被丢弃（`marks` 里有一个标记不对，或者标记个数超过上限，整个 `marks` 都丢弃），不影响指令，也不出现在 `rejected` 里。

### 5.1 指令表

每条指令是一个对象，`op` 决定它是哪种指令。除了表里列出的字段，不能带别的字段。`ids` 是一组单位的编号，至少 1 个，不能重复；`queue` 可以省略，默认为 `false`。

| `op` | 其余字段 | 作用 | 规则 |
| --- | --- | --- | --- |
| `build` | `type`、`x`、`y` | 在坐标 (x, y) 开一个 `type` 建筑的工地，(x, y) 是占地中心，两个坐标都必须是 1000 的倍数 | 4.4 |
| `scrap` | `id` | 拆除自己的一座建筑、一个工地或一条暗线 | 5.4、12.3 |
| `train` | `at`、`type` | 让建筑 `at` 训练一个 `type` 单位 | 5.1 |
| `move` | `ids`、`x`、`y`、`queue` | 移动到坐标 (x, y)，途中不开火 | 6.1 |
| `attack_move` | `ids`、`x`、`y`、`queue` | 攻击移动到坐标 (x, y) | 6.1、7.6 |
| `patrol` | `ids`、`x`、`y`、`queue` | 在开始执行时的位置和 (x, y) 之间巡逻 | 6.1 |
| `attack` | `ids`、`target`、`queue` | 攻击 `target`。`ids` 里也可以有你的有武器的建筑，这时目标必须此刻就在它的射程内，`queue` 对建筑不起作用 | 6.1、第 7 节 |
| `follow` | `ids`、`target`、`queue` | 跟随单位 `target` | 6.1 |
| `garrison` | `ids`、`target`、`queue` | 步兵进入可见民居或友方工事 | 驻守 |
| `clear` | `ids`、`target`、`queue` | 工兵清理可见的中立树木、空民居或敌方围墙（含工地） | 清障 |
| `hold` | `ids`、`queue` | 原地驻守 | 6.1 |
| `stop` | `ids` | 清空指令，进入待命。`ids` 里也可以有你的有武器的建筑，这时清除它用 `attack` 指定的目标 | 6.1 |
| `stance` | `ids`、`mode` | 设置姿态，`mode` 是 `auto` 或 `passive` | 6.1 |
| `capture` | `ids`、`target`、`queue` | 让步兵走过去夺取建筑 `target` | 第 9 节 |
| `hack` | `ids`、`target`、`queue` | 让游骑走过去骇入建筑 `target` | 第 13 节 |
| `deploy` | `id` | 把前进车 `id` 原地展开成野战节点 | 第 13 节 |
| `radar` | `x`、`y`、`decoy` | 在地图内的指定坐标扫描，`decoy=true` 时投放诱饵 | 18.1 |
| `upgrade` | `at`、`branch` | 选择建筑升级分支，如 `{"op":"upgrade","at":23,"branch":"reach"}` | 建筑升级 |
| `launch` | `at`、`x`、`y` | 让充满能的发射井 `at` 朝 (x, y) 发射导弹，落点要在探明过的格子里；刚看见的大建筑，正中几格可能还没探明 | 5.10 |
| `repair` | `at`、`target` | 使用补给车或储能站 `at` 维修 `target` | 18.1 |
| `overdrive` | `id` | 让建筑 `id` 超载 | 第 11 节 |
| `cable` | `a`、`b` | 在自己的建筑 `a` 和 `b` 之间铺一条暗线 | 第 12 节 |
| `research` | `doctrine` | 在核心研究一种学说 | 第 13 节 |
| `give` | `to`、`amount` | 转给队友 `to` 共 `amount` 点能量（扣你 `amount`，对方到账按规则 15.4 打折） | 15.4 |

- **识别障碍物** 在 `state.structures` 中按 `type` 识别。中立树木和空屋的 `owner` 与 `team` 均为 0。只对可见目标下达指令。按 `{"op":"attack","ids":[10],"target":23}` 指定清障。
- **野外施工** 使用 `build` 指定 `type` 为 `fort`、`supply_station`、`watchtower` 或 `bridge`。系统按距离和编号选择己方待命或原地驻守的工兵。附近缺少可用工兵时返回 `no_anchor`。
- **架桥** 桥的坐标是占地中心，占地要正好横跨河谷：正中 `rules.map.bridges.deck_width` 格宽的一条，两头各一排格子是平地，中间每一排都有河谷。放不下时返回 `bad_terrain`。进阶示例（第 10 节）里的 `bridge_sites` 会列出一段河上放得下的位置。
- **炸桥** 对可见的桥用 `attack`。桥塌了以后它从 `structures` 里消失，车辆自己改走别处。
- **占领设施** 让步兵 `move` 到电厂或雷达站边上停住即可，不需要专门的指令，进度看 `claim`。
- **驻守与撤离** 使用 `{"op":"garrison","ids":[10,11],"target":23}`。途中为 `garrison`，进入后己方可读取 `{"op":"sheltered","target":23}`。驻守期间 `target` 指向民居或工事，敌方看不到驻守人数。对单位下达 `stop` 或新的非排队移动指令可离开。敌占屋拒绝进入，容量不足返回 `limit`，危房返回 `not_ready`。到达时重新检查归属、容量、耐久和口粮。
- **修筑围墙** 使用 `{"op":"build","type":"wall","x":24000,"y":16000}` 建造一段，普通建筑或工兵均可提供施工条件。工兵可依托己方已完工墙段修建 `turret`、`bunker`、`lance`，作用范围为 `engineering.wall_support_range`。塔仍需供电。墙体完工后 `built=true`、`power="none"`、`status="dark"`，仍然阻挡移动。地形中的 `wall` 指不可摧毁的岩壁。
- **一次下令，持续执行：** 单位按指令自己寻路、避让、开火，直到指令完成（规则 6.1）。建造、训练、研究、铺暗线下单一次即可，之后自动推进。脚本不需要每个决策 tick 重复同样的指令；重复下同一个移动指令会让单位重新算路线，并扣寻路额度（规则 6.2）。
- **编组：** 一条指令可以带一组单位。组里任何一个单位不合法，整条指令被拒绝，原因按 5.3 的表取第一个符合的。
- **替换和排队：** 不带 `queue` 或 `queue` 为 `false` 的指令替换单位的当前指令并清空它的列表；`queue` 为 `true` 时追加到列表末尾，列表最长 16 条，超出时整条指令被拒绝，原因是 `limit`。
- **一个单位一个决策 tick 的指令：** 一个单位在同一条 `commands` 里最多有一条不排队的指令（`move`、`attack_move`、`patrol`、`attack`、`follow`、`hold`、`stop`、`capture`、`garrison`、`clear`、`hack`、`deploy`），并且它必须排在这个单位的所有排队指令之前；违反时后面那条被拒绝，原因是 `duplicate`。排队的指令可以有多条，按列表顺序追加。`stance` 不占名额。
- **攻击可以不下指令：** 姿态为 `auto` 的单位在待命、驻守、攻击移动和巡逻时，以及所有有武器的建筑，会按规则 7.6 自己选目标开火。
- **打不到的目标：** `attack` 指定的目标之后跑出视野，这条指令就完成了（规则 6.1）。给建筑指定的目标离开射程或看不见后，建筑回到自己选目标。

### 5.2 校验的时机

引擎按 `commands` 列表的顺序逐条校验。

- **按 tick 开始时的局面判断的：** 位置、占用、地形、依托、射程、供电和工作状态。你这个 tick 的其他指令不会改变这些判断，比如这个 tick 下单的工地不能当作下一条 `build` 的依托。
- **受你排在前面、已被接受的指令影响的：** 能量余额，训练建筑和研究的占用，人口和暗线的名额，同一个单位这个 tick 已经下过的指令，已经下过建造单的占地。
- **移动类指令不检查路线：** `move`、`attack_move`、`patrol` 的目标点只要在地图内就接受；目标点在岩壁里或者走不到时，单位走到离它最近的能到的地方。`attack`、`follow`、`capture`、`garrison`、`clear`、`hack` 不检查距离，单位会自己走过去。
- **通过校验不等于成功：** 两个选手同一 tick 的建造占地重叠时都会失败并退款（出现在下一条 `state` 的 `rejected` 里，原因是 `blocked`）；夺取和骇入的目标在单位走到之前恢复供电时，指令直接完成，不开始引导。
- **一条指令有多处不合法时：** 只报一个原因，按 5.3 表里从上到下的顺序取第一个符合的。`blocked` 排在最后，所以用下建造单的办法试探一块占地上有没有看不见的东西，要先满足其他所有条件，包括付得起造价。

### 5.3 `rejected` 和拒绝原因

`state.rejected` 列出你上一条 `commands` 被拒绝的指令。`index` 是它在你那条 `commands` 列表里的位置，从 0 开始；`op` 是它的指令名；`reason` 是原因。上一个决策 tick 你没有回复（超时、迟到的回复被丢弃）时，`rejected` 为空，不重复更早那条 `commands` 的结果。

- **整条消息作废：** 这一行不是合法的 JSON 或不是对象；`type`、`tick`、`commands` 缺失、类型不对或 `tick` 对不上；最外层有本文没列出的字段；超过长度上限。这时 `rejected` 只有一项，`index` 为 -1，`op` 为 `null`，原因是 `bad_format`，这个决策 tick 按没有指令处理。
- **只拒绝一条指令：** 某条指令本身有问题时只拒绝它，其余指令照常校验。

下表同时是检查的先后顺序。

| `reason` | 含义 |
| --- | --- |
| `bad_format` | 指令不是对象、缺字段、字段类型不对或带了多余字段；枚举字段的值不在已知的集合里（例如 `build.type` 不是任何建筑的标识、`stance.mode` 不是 `auto` 或 `passive`）；`ids` 为空或有重复；`build` 的坐标不是 1000 的倍数；`give.amount` 小于 1；整条消息作废时也用这个原因 |
| `unknown_op` | 没有这种指令 |
| `feature_off` | 这局关闭了这个机制 |
| `no_such_entity` | 编号不存在，或者那个东西你现在看不见，包括 0 和负数 |
| `not_owner` | 那个单位或建筑不是你的（队友的也不行） |
| `not_allowed` | 这个东西不能做这件事。例如让游骑夺取、给补给车下攻击、让打不着天上的武器打飞行单位、让防空车打地面目标、攻击中立设施、跟随一座建筑、拆除核心、建造不能建造的建筑（`core`、`outpost`）、在不能训练这种单位的建筑上训练、没有对应学说、攻击或夺取友方、夺取或超载墙体、骇入核心或工地、核心被毁后研究学说、转账给不是队友的人 |
| `duplicate` | 同一个单位这个 tick 已经有不排队的指令，或者不排队的指令排在了它的排队指令后面；你这个 tick 已经下过和这块占地重叠的建造单；那两座建筑之间已经有暗线 |
| `limit` | 超过上限。例如人口、暗线数、发射井数、指令条数、排队列表的长度，或者已经选过学说 |
| `busy` | 那座建筑正在训练或研究，或者还有一个没出厂的单位 |
| `not_ready` | 现在还不能做。例如发射井没充满、建筑不在工作、建筑正在超载或过热、单位断粮时下夺取或骇入、夺取的目标还有电、骇入的目标没有电或在瘫痪和免疫期、暗线的一端不在网 |
| `out_of_range` | 距离不对。例如目标点或坐标在地图外、给建筑指定的目标不在射程内、在最小射程内或被山挡住、暗线太长 |
| `bad_terrain` | 地形不对。例如占地伸出地图、占地里有没探明的格子、建筑和地形不匹配、占地里既有低地又有高地、采集站或枢纽站没有正好盖住一整块矿脉或枢纽、桥没有正好跨过河谷、导弹的落点没探明、展开前进车的占地不全是平地 |
| `no_anchor` | 附近没有可依托的建筑或可施工的工兵（建造），或者和对方没有连在同一张电网上（转账） |
| `no_energy` | 能量不够 |
| `blocked` | 只用于 `build` 和 `deploy`：占地在 tick 开始时和建筑、工地或敌方单位重叠（包括看不见的潜行游骑），或者和别的选手同一 tick 的建造占地重叠 |

## 6. 队内消息

每个决策 tick 可以在 `commands` 里带一条 `say`，下一个决策 tick 出现在每个队友的 `inbox` 里。敌方收不到。混战时没有队友，`say` 被忽略。

| 字段 | 必填 | 含义 |
| --- | --- | --- |
| `signal` | 是 | 信号名，见下表 |
| `x`、`y` | 否 | 相关的坐标 |
| `id` | 否 | 相关的单位或建筑编号 |
| `amount` | 否 | 相关的数量 |
| `text` | 否 | 自定义内容，不超过 256（`limits.say_bytes`） 字节。队友的脚本未必看得懂 |

`inbox` 里的每一项多两个字段：`from` 是发送者的选手编号，`sent_tick` 是发送的 tick。

标准信号是所有脚本都应当认识的最小词汇，用来和素不相识的队友配合。收到信号后怎么做由脚本自己决定，引擎不强制。

| `signal` | 约定的意思 | 常带的字段 |
| --- | --- | --- |
| `attack` | 我要进攻这里，请配合 | `x`、`y`，或目标 `id` |
| `defend` | 我会守这里 | `x`、`y` |
| `help` | 这里需要支援 | `x`、`y` |
| `need_energy` | 请转给我这么多能量 | `amount` |
| `rally` | 在这里集合（比如磁暴前） | `x`、`y` |
| `custom` | 自定义，内容在 `text` 里 | `text` |

## 7. 时间和资源限制

- **每次决策的时限：** 从引擎写出 `state` 这一行，到读到你完整的一行回复，不超过 100 毫秒。
- **备用时间：** 每个脚本整局有 30000（`limits.reserve_ms`） 毫秒的备用时间。某次决策超过了时限，超出的部分从备用时间里扣，回复照常有效。
- **超时：** 备用时间扣完还没有回复，这个决策 tick 按没有指令处理，单位继续执行已有的指令。引擎会继续等这条迟到的回复，收到后丢弃；在此之前的每个决策 tick 你都按没有指令处理，也收不到新的 `state`。之后引擎把最新的 `state` 发给你，中间跳过的不补发，所以 `tick` 可能不连续；这条 `state` 的 `terrain_new`、`high_new`、`events`、`inbox` 包含被跳过的那些决策 tick 的内容（4.1）。
- **`time` 字段：** `reserve_ms` 是剩余的备用时间，`last_ms` 是你上一次回复用掉的毫秒数，`timeouts` 是你到目前为止超时的决策 tick 数。
- **开局：** `init` 的回复时限单独计算，不动用备用时间。超时没有回 `ready` 的脚本按每个决策 tick 都没有指令处理。
- **内存：** 不超过 512（`limits.memory_mb`） MB，超过时进程被结束，按崩溃处理（规则 19.2）。
- **网站上的对局更紧：** 双方脚本和引擎合用一个 CPU 和一份内存，整局的真实时间也有上限。数字见参赛包的 `runner-policy.json` 和 `AGENT_PROMPT.md` 的“交付要求”，以那里为准。
- **消息长度：** 脚本发出的每一行不超过 262144（`limits.max_line_bytes`） 字节，超过时整条消息作废。
- **环境：** 单核，不能访问网络，不能读写自己目录以外的文件，自己的目录只读。每局都是新进程，上一局的任何东西都带不过来。
- **随机数：** 脚本可以使用自己的随机数。回放记录的是每个决策 tick 实际生效的指令，所以重放不受影响。
- **本地调试：** 本地运行器可以关闭时间限制，方便单步调试；正式比赛不能。
- **本地计时：** 正式比赛每个脚本独占一个核，按真实时间计时。本地运行时同场的脚本可能比 CPU 的核多，本地运行器改按脚本进程消耗的 CPU 时间计时，时限和备用时间的数值不变。

## 8. `end`：结束消息

```json
{
  "type": "end", "reason": "vp", "tick": 16840, "time_ms": 841950, "winner_team": 2,
  "ranking": [
    {"team": 2, "rank": 1, "vp": 1375, "net_worth": 6480, "eliminated_ms": null},
    {"team": 1, "rank": 2, "vp": 1031, "net_worth": 4150, "eliminated_ms": null}
  ],
  "seed": "9f3c6a1be07d2254", "map_generator_version": "2.0"
}
```

| 字段 | 含义 |
| --- | --- |
| `reason` | `core_kill` 只剩一队有核心，或者剩下的队伍在同一 tick 全部失去核心；`vp` 胜利点到门槛；`time` 时间用完；`eliminated` 本队被淘汰而对局还在继续 |
| `tick`、`time_ms` | 结束时的 tick 和那个 tick 开始时的游戏时间 |
| `winner_team` | 获胜的队伍；平局时为 `null`。`reason` 为 `eliminated` 时没有这个字段 |
| `ranking` | 完整名次，含各队的胜利点 `vp`、净资产 `net_worth` 和被淘汰的时刻 `eliminated_ms`（被淘汰的那个 tick 开始时的游戏时间，没被淘汰时为 `null`）。`reason` 为 `eliminated` 时没有这个字段 |
| `seed`、`map_generator_version` | 这局的种子和地图生成器版本。用同一版本的引擎和同样的选手数、分队可以重新生成同一张地图。`reason` 为 `eliminated` 时没有这两个字段 |

收到 `end` 后脚本应当立刻退出。

## 9. 怎样提交和运行脚本

- **单文件：** 一个 `.py` 文件（用 `python3 -X utf8` 运行，标准流固定为 UTF-8）或一个 `.js` 文件（用 Node.js 运行）就是一个完整的参赛脚本。
- **目录：** 需要多个文件或别的语言时，提交一个目录，里面放一个 `bot.json`，写明启动命令，例如 `{"command": ["python3", "main.py"]}`。引擎在这个目录下执行该命令。
- **支持的语言和版本：** 以赛事公布的运行环境为准。只要能读标准输入、写标准输出，协议本身不限制语言。
- **复盘：** `arena` 是引擎的命令行程序，参赛包里就是 `practice/` 下的 `arena.exe` 和 `arena-linux-x64`。`arena run` 加 `--replay 文件` 会写出回放，`arena report 文件` 读它，列出每个选手用了哪些机制、哪些一次都没用到（附规则条目），再按分钟对比双方的胜利点、余额、收入、建筑、部队和损失。加 `--json` 输出同样内容的 JSON。

## 10. 入门脚本

下面是一个能完整跑通协议的最小 Python 脚本，也在资料包的 `examples/quickstart_bot.py`。它只会在核心附近的矿脉上盖采集站、朝枢纽铺中继塔、训练步兵，凑够一队后攻击移动到看得见的敌人那里，用来说明协议的用法，不代表任何推荐打法。

平台另外提供一份可选的 Python 范例，用不用都可以：

- **进阶示例** `examples/advanced_bot.py`：能直接参赛的单文件脚本，只用标准库。规则里的机制各用一个函数写出来：桥址、架桥和炸桥、夹击、驻守、夺取、占设施、断电的割点、磁暴预演、导弹齐射、防空、超载、武装直升机、三种防御塔、临时据点、雷达、维修和升级，每个函数都可以单独抄走。

平台的陪练也可以作为独立的脚本运行（命令 `arena bot <名字>`），用来和你的脚本对打。

```python
#!/usr/bin/env python3
"""补给网战争入门脚本。

只演示协议怎么用：在看得见的矿脉和枢纽上盖建筑，朝最近的空枢纽铺中继塔，
核心空闲就训练步兵；步兵凑够一队，或者敌人来到家门口时，一起攻击移动过去。没有任何高级战术。
岩壁挡住连线，选位置时避开和依托之间隔着岩壁的地方；占地不能一部分是高地、一部分是低地。
"""
import json
import sys

CELL = 1000  # 坐标以 1/1000 格计
WORKING = {"online", "overdrive"}
SYMBOL = {"plain": ".", "ore": "o", "hub": "H"}  # 建筑要求的地形在 terrain 里的写法
SQUAD_SIZE = 6
DEFEND_RADIUS = 40 * CELL
ENERGY_RESERVE = 100


def send(message):
    sys.stdout.write(json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def d2(ax, ay, bx, by):
    return (ax - bx) ** 2 + (ay - by) ** 2


class Bot:
    def __init__(self, init):
        self.me = init["you"]
        self.team = init["team"]
        self.rules = init["rules"]
        self.size = init["map"]["size"]
        self.terrain = [["?"] * self.size for _ in range(self.size)]
        self.high = set()
        self.learn(init["map"]["terrain"], init["map"]["high"])
        self.hubs = [(hub["x"], hub["y"]) for hub in init["map"]["hubs"]]
        self.core = next(core for core in init["cores"] if core["player"] == self.me)

    def learn(self, segments, high_runs):
        for i, j, cells in segments:
            for offset, char in enumerate(cells):
                self.terrain[j][i + offset] = char
        for i, j, count in high_runs:
            self.high.update((i + offset, j) for offset in range(count))

    def step(self, state):
        self.learn(state["terrain_new"], state["high_new"])
        self.energy = state["me"]["energy"]
        self.structures = list(state["structures"])
        mine = [s for s in self.structures if s["owner"] == self.me]
        anchors = [s for s in mine if s["built"] and s["power"] == "grid" and s["status"] in WORKING]
        commands = self.build(anchors, mine, state)
        commands += self.train(anchors)
        commands += self.fight(state)
        return commands

    def half_size(self, kind):
        return self.rules["structures"][kind]["size"] * CELL // 2

    def overlaps(self, kind, x, y):
        half = self.half_size(kind)
        return any(abs(s["x"] - x) < half + self.half_size(s["type"]) and
                   abs(s["y"] - y) < half + self.half_size(s["type"]) for s in self.structures)

    def wall(self, i, j):
        return 0 <= i < self.size and 0 <= j < self.size and self.terrain[j][i] == "#"

    def link_blocked(self, ax, ay, bx, by):
        """中心之间的线段经过岩壁内部就连不上（规则 4.1）。按列找线段经过的格子，算法同《引擎实现说明》6.10。"""
        if ax > bx:
            ax, ay, bx, by = bx, by, ax, ay
        if ax == bx:
            rows = range(min(ay, by) // CELL, -(-max(ay, by) // CELL))
            column = ax // CELL
            if ax % CELL == 0:
                return any(self.wall(column - 1, j) and self.wall(column, j) for j in rows)
            return any(self.wall(column, j) for j in rows)
        if ay == by:
            columns = range(ax // CELL, -(-bx // CELL))
            row = ay // CELL
            if ay % CELL == 0:
                return any(self.wall(i, row - 1) and self.wall(i, row) for i in columns)
            return any(self.wall(i, row) for i in columns)
        dx, dy = bx - ax, by - ay
        for i in range(ax // CELL, -(-bx // CELL)):
            left, right = max(ax, i * CELL), min(bx, (i + 1) * CELL)
            low, high = sorted(ay * dx + (x - ax) * dy for x in (left, right))
            rows = range(low // (CELL * dx), -(-high // (CELL * dx)))
            if left < right and any(self.wall(i, j) for j in rows):
                return True
        return False

    def linked_anchor(self, anchors, x, y):
        """要在依托的建造范围内，连线还不能穿过岩壁，否则建好也没有电。"""
        network = self.rules["network"]
        reach = min(network["build_range"], network["link_range"])
        return any(d2(a["x"], a["y"], x, y) <= reach * reach and not self.link_blocked(a["x"], a["y"], x, y)
                   for a in anchors)

    def build(self, anchors, mine, state):
        """每个决策 tick 最多下一个建造单：先矿脉和枢纽，再朝最近的空枢纽延伸一座中继塔。

        工地不能当依托，所以上一座中继塔完工之前不再铺下一座，免得在原地越铺越多。
        """
        sites = [("extractor", ore["x"], ore["y"]) for ore in state["ores"]]
        sites += [("hubstation", x, y) for x, y in self.hubs]
        for kind, x, y in sites:
            affordable = self.energy >= self.rules["structures"][kind]["cost"]
            if (affordable and self.fits(kind, x, y) and self.linked_anchor(anchors, x, y)
                    and not self.overlaps(kind, x, y)):
                return self.order_build(kind, x, y)
        relay_under_way = any(s["type"] == "relay" and not s["built"] for s in mine)
        free_hubs = [hub for hub in self.hubs if not self.overlaps("hubstation", *hub)]
        if relay_under_way or not anchors or not free_hubs:
            return []
        if self.energy < self.rules["structures"]["relay"]["cost"]:
            return []
        # 离得最近的枢纽被岩壁挡住、找不到位置时，换离它最近的另外两座依托，再换下一个枢纽。
        routes = [(hub, sorted(anchors, key=lambda a: d2(*hub, a["x"], a["y"]))[:3]) for hub in free_hubs]
        routes.sort(key=lambda route: d2(*route[0], route[1][0]["x"], route[1][0]["y"]))
        for hub, nearest in routes:
            for anchor in nearest:
                spot = self.relay_spot(anchor, hub, state["storm"]["active"])
                if spot:
                    return self.order_build("relay", *spot)
        return []

    def relay_spot(self, anchor, hub, storm):
        """依托建筑附近、离枢纽最近、放得下、和依托之间不隔岩壁的格点。磁暴时按磁暴的连线上限选，完工就能接上。"""
        network = self.rules["network"]
        link = self.rules["storm"]["link_range"] if storm else network["link_range"]
        reach = min(network["build_range"], link)
        best, best_d2 = None, d2(anchor["x"], anchor["y"], *hub)
        steps = reach // CELL
        for gy in range(anchor["y"] // CELL - steps, anchor["y"] // CELL + steps + 1):
            for gx in range(anchor["x"] // CELL - steps, anchor["x"] // CELL + steps + 1):
                x, y = gx * CELL, gy * CELL
                if d2(x, y, anchor["x"], anchor["y"]) > reach * reach or d2(x, y, *hub) >= best_d2:
                    continue
                if (self.fits("relay", x, y) and not self.overlaps("relay", x, y)
                        and not self.link_blocked(anchor["x"], anchor["y"], x, y)):
                    best, best_d2 = (x, y), d2(x, y, *hub)
        return best

    def fits(self, kind, x, y):
        """占地都已探明、地形符合这种建筑的要求，并且全是低地或全是高地。"""
        spec = self.rules["structures"][kind]
        half, gx, gy = spec["size"] // 2, x // CELL, y // CELL
        cells = [(i, j) for j in range(gy - half, gy + half) for i in range(gx - half, gx + half)]
        wanted = SYMBOL[spec["terrain"]]
        if not all(0 <= i < self.size and 0 <= j < self.size and self.terrain[j][i] == wanted for i, j in cells):
            return False
        return len({cell in self.high for cell in cells}) == 1

    def order_build(self, kind, x, y):
        self.energy -= self.rules["structures"][kind]["cost"]
        self.structures.append({"type": kind, "x": x, "y": y})
        return [{"op": "build", "type": kind, "x": x, "y": y}]

    def train(self, anchors):
        cost = self.rules["units"]["infantry"]["cost"]
        commands = []
        for trainer in anchors:
            idle = "training" in trainer and trainer["training"] is None
            if idle and self.energy >= cost + ENERGY_RESERVE:
                self.energy -= cost
                commands.append({"op": "train", "at": trainer["id"], "type": "infantry"})
        return commands

    def fight(self, state):
        """空闲的有武器单位凑够一队，或者敌人来到家门口时，一起攻击移动到离核心最近的敌人那里。"""
        idle = [u for u in state["units"]
                if u["owner"] == self.me and "stance" in u and u["order"] is None and u["channel"] is None]
        enemies = [e for e in state["structures"] + state["units"]
                   if e["team"] not in (0, self.team) and e.get("visible", True)]
        if not idle or not enemies:
            return []
        target = min(enemies, key=lambda e: d2(self.core["x"], self.core["y"], e["x"], e["y"]))
        threatened = d2(self.core["x"], self.core["y"], target["x"], target["y"]) <= DEFEND_RADIUS ** 2
        if len(idle) < SQUAD_SIZE and not threatened:
            return []
        return [{"op": "attack_move", "ids": [u["id"] for u in idle], "x": target["x"], "y": target["y"]}]


def main():
    bot = None
    for line in sys.stdin:
        message = json.loads(line)
        if message["type"] == "init":
            bot = Bot(message)
            send({"type": "ready"})
        elif message["type"] == "state":
            send({"type": "commands", "tick": message["tick"], "commands": bot.step(message)})
        elif message["type"] == "end":
            break


if __name__ == "__main__":
    main()
```

## 11. 常见错误

- **忘了刷新输出：** 写完一行不刷新，引擎一直等到超时。
- **回复里有换行：** 一条消息必须是一行。
- **`tick` 对不上：** 回复的 `tick` 必须等于刚收到的 `state` 的 `tick`。超时之后先把迟到的那条回复发完，再处理新的 `state`。
- **把格子和坐标混用：** 地形按格子的列号、行号给出，位置按 1/1000 格的坐标给出，换算时乘除 1000。
- **建造的坐标没对齐：** `build` 的坐标是占地中心，必须是 1000 的倍数。
- **把数值写死：** 数值会调整，要从 `init.rules` 里读。
- **每个决策 tick 重复下同样的移动指令：** 单位会一直重新算路线。指令会持续执行，看 `order` 就知道它在做什么。
- **以为一队单位会自己包抄：** 一队单位攻击同一个目标时，每个单位各走最近的路，会挤在同一侧。要包抄，就把它们分成两组，先用 `move` 走到两边，再用 `queue` 接上攻击。隔着河的目标，引擎挑路程最短的桥或浅滩；想走别处，先 `move` 到那一头。
- **反复往车辆过不去的缺口开：** 目标点在缺口后面时，车辆会默默绕远，或者停在离目标最近的地方。能不能过按规则 6.2 自己算。
- **把熄灭的建筑当成能用的：** 建造的依托、训练、超载都要求建筑在工作，先看 `power` 和 `status`。
- **把这个 tick 刚下单的东西当成已经存在：** 校验按 tick 开始时的局面，这个 tick 下单的工地要到完工后才能当依托。
- **忘了口粮：** 部队离开补给范围后口粮会掉，断粮的单位不能攻击。
- **忽略地形：** 低地上的单位看不见高地上的东西；台地四周的岩壁挡住连线，电网要从坡道接上台地；山后面的敌人看不见也打不到；河谷上步兵走得慢，车辆只能走桥和浅滩，桥断了要绕很远。
- **往标准输出打调试信息：** 调试信息要写到标准错误，写到标准输出会被当成一条格式错误的回复。
- **给队友的单位下指令：** 只能指挥自己的单位和建筑。
