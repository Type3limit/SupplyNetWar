#!/usr/bin/env python3
"""补给网战争进阶示例：一个能直接参赛的单文件脚本，规则里的每种机制各用一个函数写出来。

怎么用这份文件：
- 可以整个拿去改，也可以只抄其中几个函数。World 是局面和几何判断，Bot 的每个方法管一种机制。
- Bot.step 里的先后就是优先级：排在前面的先挑单位。一个单位一个决策只归一个方法管，管过的记在 self.busy 里。
- 花钱都经过 shop：能量按 SHARES 的比例分给扩张、部队、防御和高级建筑，买不起就攒着。
- 数值全部从 init.rules 读，规则改了不用改脚本；打法上的取舍写在下面几个大写常量里。
"""
import heapq
import json
import math
import sys

CELL = 1000  # 坐标以 1/1000 格计
PLAIN, RIVER, ROCK, UNKNOWN = b".~#?"
GROUND = {"plain": b".", "ore": b"o", "hub": b"H"}
FIELDWORK = {"fort", "supply_station", "watchtower", "bridge"}  # 工兵修的，不进电网
FACILITIES = {"power_plant", "radar_station"}
LANDMARKS = FACILITIES | {"house"}  # 地图上的中立物，占着也夺不了、修不了
ARMED = {"infantry", "raider", "heavy", "siege", "gunship", "assault", "destroyer"}
OPENING = {"grow": 6, "army": 4, "tech": 1}  # 开局 OPENING_MS 以内能量怎么分
SHARES = {"grow": 3, "army": 5, "tech": 2}  # 以后怎么分
ALARM = {"grow": 2, "army": 5, "tech": 4}  # 看见的敌军比自己多时怎么分，tech 这份先拿去补塔
OPENING_MS = 240_000
FIRST_MINES = 3  # 先盖满这么多座采集站再花别的钱：早一分钟到位就多一分钟收入
ATTACK_WORTH = 300  # 主力至少值多少能量才出击；看见的敌军更多就等到比它多两成
GARRISON_PCT = 25  # 最多拿百分之几的步兵去驻守
# 种类、要几个、从第几分钟起：先配齐的单位，和按时间表造的建筑。
CREW = (("scout", 1, 0), ("infantry", 3, 0), ("truck", 1, 3), ("sapper", 1, 3.5), ("truck", 2, 7))
WORKS = (("factory", 1, 0), ("turret", 1, 2.2), ("factory", 2, 4), ("silo", 1, 4.5),
         ("airfield", 1, 5), ("depot", 1, 5.5), ("factory", 3, 9))


def d2(a, b):
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2


def at(thing):
    return thing["x"], thing["y"]


def toward(a, b, cells):
    """从 a 朝 b 走 cells 格（负数是反方向）。"""
    length = math.dist(a, b) or 1
    return int(a[0] + (b[0] - a[0]) * cells * CELL / length), int(a[1] + (b[1] - a[1]) * cells * CELL / length)


def snap(point):
    return round(point[0] / CELL) * CELL, round(point[1] / CELL) * CELL


def centre(units):
    return sum(u["x"] for u in units) // len(units), sum(u["y"] for u in units) // len(units)


class World:
    """局面：记住的地形、双方的建筑和单位，加上各种机制都要用的几何判断。"""

    def __init__(self, init):
        self.rules = init["rules"]
        self.me, self.team = init["you"], init["team"]
        self.side_of = {p["id"]: p["team"] for p in init["players"]}
        self.size = init["map"]["size"]
        self.kind = init["map"]["kind"]  # 开阔图是 open，隘口图是 choke（规则 2.8）
        self.ground = [bytearray(b"?" * self.size) for _ in range(self.size)]
        self.high = [bytearray(self.size) for _ in range(self.size)]
        # 算路程时两格并成一块；最外一圈当作不通，省去越界判断。
        self.blocks = self.size // 2
        self.rock = bytearray(self.blocks * self.blocks)
        self.wet = bytearray(self.blocks * self.blocks)
        for k in range(self.blocks):
            for edge in (k, k * self.blocks, (k + 1) * self.blocks - 1, (self.blocks - 1) * self.blocks + k):
                self.rock[edge] = 1
        self.fields = {}
        self.hubs = [at(hub) for hub in init["map"]["hubs"]]
        self.worth = dict(zip(self.hubs, init["map"]["hub_worth"]))
        self.home = at(next(core for core in init["cores"] if core["player"] == self.me))
        # 敌方核心的位置不公开。各队大致均匀地围着地图中心：先猜最可能的方向，看过去没有就换下一个。
        middle, teams = self.size * CELL // 2, len(set(self.side_of.values()))
        dx, dy = self.home[0] - middle, self.home[1] - middle
        turns = [math.tau / teams + math.radians(off) for off in (0, 15, -15, 30, -30)]
        self.guesses = [(int(middle + dx * math.cos(t) - dy * math.sin(t)), int(middle + dx * math.sin(t) + dy * math.cos(t)))
                        for t in turns]
        self.enemy_home = self.guesses[0]
        self.storms, self.vp_goal = init["storms"], init["vp_goal"]
        self.ores = {}
        self.learn(init["map"]["terrain"], init["map"]["high"])

    def learn(self, terrain, high):
        for i, j, cells in terrain:
            self.ground[j][i:i + len(cells)] = cells.encode()
            for offset, char in enumerate(cells):
                if char in "#~":
                    (self.rock if char == "#" else self.wet)[j // 2 * self.blocks + (i + offset) // 2] = 1
        for i, j, count in high:
            self.high[j][i:i + count] = b"\1" * count

    def update(self, state):
        self.learn(state["terrain_new"], state["high_new"])
        self.state, self.now, self.energy = state, state["time_ms"], state["me"]["energy"]
        self.structures = state["structures"]
        self.mine = [s for s in self.structures if s["owner"] == self.me]
        self.theirs = [s for s in self.structures if s["team"] not in (0, self.team)]
        self.live = [s for s in self.mine if s["built"] and s["power"] == "grid" and s["status"] in ("online", "overdrive")]
        self.units = [u for u in state["units"] if u["owner"] == self.me]
        self.foes = [u for u in state["units"] if u["team"] != self.team]
        for ore in state["ores"]:
            self.ores[at(ore)] = ore["reserve"]
        sight = lambda u: (self.rules["units"][u["type"]]["vision"] - 4 * CELL) ** 2
        self.guesses = [g for g in self.guesses if not any(d2(at(u), g) <= sight(u) for u in self.units)] or self.guesses
        cores = [at(s) for s in self.theirs if s["type"] == "core"]
        self.enemy_home = min(cores, key=lambda core: d2(core, self.home), default=self.guesses[0])
        self.field_info = state.get("field") or {}
        self.solid = None

    def half(self, kind):
        return self.rules["structures"][kind]["size"] // 2

    def count(self, kind):
        """有几个，连同在建的和在训练的。"""
        training = sum((s.get("training") or {}).get("type") == kind for s in self.mine)
        return sum(t["type"] == kind for t in self.mine + self.units) + training

    def near(self, things, point, cells):
        reach = (cells * CELL) ** 2
        return [t for t in things if (t["x"] - point[0]) ** 2 + (t["y"] - point[1]) ** 2 <= reach]

    def danger(self, point, cells):
        """这个点附近看得见的敌方武力值多少能量。"""
        return worth_of(self, [u for u in self.near(self.foes, point, cells) if u["type"] in ARMED])

    def fits(self, kind, x, y):
        """占地都探明了、地形对、高度一致，也没有别的建筑（规则 4.4）。"""
        half, i, j = self.half(kind), x // CELL, y // CELL
        if not (half <= i <= self.size - half and half <= j <= self.size - half):
            return False
        want, span = GROUND[self.rules["structures"][kind]["terrain"]] * (2 * half), slice(i - half, i + half)
        if any(self.ground[row][span] != want for row in range(j - half, j + half)):
            return False
        if sum(sum(self.high[row][span]) for row in range(j - half, j + half)) not in (0, 4 * half * half):
            return False
        return self.vacant(kind, x, y)

    def vacant(self, kind, x, y, lane=0):
        """没压着别的建筑，四周还空着 lane 格。"""
        if self.solid is None:
            self.solid = [(s["x"], s["y"], self.half(s["type"]) * CELL) for s in self.structures]
        half = (self.half(kind) + lane) * CELL
        return not any(abs(sx - x) < half + size and abs(sy - y) < half + size for sx, sy, size in self.solid)

    def clear(self, a, b):
        """两点之间的线段没有穿过岩壁，电线才接得上（规则 4.1），直射武器才打得到（规则 7.9）。按列找线段经过的格子。"""
        (ax, ay), (bx, by) = sorted((a, b))
        rock = lambda i, j: 0 <= i < self.size and 0 <= j < self.size and self.ground[j][i] == ROCK
        dx, dy = bx - ax, by - ay
        # 正好沿着格子边走的线，两侧都是岩壁才算穿过。
        if dx == 0:
            i, beside = ax // CELL, 1 if ax % CELL == 0 else 0
            return not any(rock(i, j) and rock(i - beside, j) for j in range(min(ay, by) // CELL, -(-max(ay, by) // CELL)))
        if dy == 0:
            j, beside = ay // CELL, 1 if ay % CELL == 0 else 0
            return not any(rock(i, j) and rock(i, j - beside) for i in range(ax // CELL, -(-bx // CELL)))
        for i in range(ax // CELL, -(-bx // CELL)):
            low, high = sorted(ay * dx + (x - ax) * dy for x in (max(ax, i * CELL), min(bx, (i + 1) * CELL)))
            if any(rock(i, j) for j in range(low // (CELL * dx), -(-high // (CELL * dx)))):
                return False
        return True

    def field(self, *goals, drive=False):
        """从 goals 往外铺开的路程表（格）。drive=True 按车辆算：河谷只能走桥和浅滩（规则 2.4）。"""
        self.fields = {key: kept for key, kept in self.fields.items() if self.now - kept[0] < 20_000}
        if (goals, drive) in self.fields:
            return self.fields[(goals, drive)][1]
        n, shut = self.blocks, bytearray(self.rock)
        if drive:
            merged = int.from_bytes(shut, "little") | int.from_bytes(self.wet, "little")
            shut = bytearray(merged.to_bytes(n * n, "little"))
            for deck in (s["deck"] for s in self.structures if s["type"] == "bridge" and s["built"]):
                for j in range(deck["j"], deck["j"] + deck["h"]):
                    for i in range(deck["i"], deck["i"] + deck["w"]):
                        shut[j // 2 * n + i // 2] = 0
        table = [-1] * (n * n)
        frontier, cost = [self.block(goal) for goal in goals], 0
        for k in frontier:
            table[k] = 0
        while frontier:
            cost += 2
            reached = []
            for k in frontier:
                for m in (k - 1, k + 1, k - n, k + n):
                    if table[m] < 0 and not shut[m]:
                        table[m] = cost
                        reached.append(m)
            frontier = reached
        self.fields[(goals, drive)] = (self.now, table)
        return table

    def block(self, point):
        last = self.blocks - 2
        return min(max(point[1] // (2 * CELL), 1), last) * self.blocks + min(max(point[0] // (2 * CELL), 1), last)

    def explored(self, point):
        i, j = point[0] // CELL, point[1] // CELL
        return 0 <= i < self.size and 0 <= j < self.size and self.ground[j][i] != UNKNOWN

    def bridge_sites(self):
        """已探明的河上放得下桥的位置（规则 5.5），返回 (桥的中心, 一头的岸, 另一头的岸)。
        占地正中桥面那几排，每排两头都是低处的平地，中间只有平地和河，至少有一格是河；占地里不能有矿脉和枢纽。"""
        half, width = self.half("bridge"), self.rules["map"]["bridges"]["deck_width"] // 2
        deck, sites = range(half - width, half + width), []

        def spans(line):
            return line[0] == PLAIN == line[-1] and RIVER in line and not line.strip(b".~")

        for j in range(half, self.size - half):
            for i in range(half, self.size - half):
                if self.ground[j][i] != RIVER:
                    continue
                span = slice(i - half, i + half)
                rows = [self.ground[row][span] for row in range(j - half, j + half)]
                if any(cell in row for row in rows for cell in b"?oH"):
                    continue
                if any(any(self.high[row][span]) for row in range(j - half, j + half)):
                    continue
                x, y, out = i * CELL, j * CELL, half * CELL
                if all(spans(rows[k]) for k in deck):
                    sites.append(((x, y), (x - out, y), (x + out, y)))
                elif all(spans(bytes(row[k] for row in rows)) for k in deck):
                    sites.append(((x, y), (x, y - out), (x, y + out)))
        return [site for site in sites if self.vacant("bridge", *site[0])]

    def find_space(self, kind, point, cells):
        """离 point 最近、放得下 kind 的位置。"""
        x, y = snap(point)
        spots = sorted((i * i + j * j, i, j) for i in range(-cells, cells + 1, 2) for j in range(-cells, cells + 1, 2))
        return next(((x + i * CELL, y + j * CELL) for _, i, j in spots if self.fits(kind, x + i * CELL, y + j * CELL)), None)


def worth_of(world, units):
    return sum(world.rules["units"][u["type"]]["cost"] * u["hp"] // u["max_hp"] for u in units)


class Bot:
    def __init__(self, init):
        self.w = World(init)
        self.spent = dict.fromkeys(SHARES, 0)
        self.last = []  # 上一条回复里的指令，用来对照 rejected
        self.refused = {}  # 被拒绝过的建造位置，到什么时候再试
        self.tired = set()  # 正在回去补给的单位
        self.jobs = {}  # 工兵编号 → 手上的活
        self.visited = {}  # 侦察点 → 上次去的时间
        self.wing = (0, set())  # 正在迂回的单位和迂回到什么时候
        self.attacking = False
        self.surveyed, self.site = -60_000, None  # 上次勘察桥址的时间和结果
        self.spot = None  # 攻城炮要侦察车看着的位置
        self.sighted = {}  # 敌方作战单位的编号 → (最近看见的时间, 种类, 值多少能量)
        self.said, self.marked = None, []
        self.aim = None  # 正在往哪儿铺中继塔
        self.shy = 0  # 游骑躲到什么时候
        self.saving = 0  # 给导弹留的能量
        self.hired = {}  # 辅助兵种 → 上次训练的时间
        self.crossed = {}  # 桥的编号 → 上次看见敌方车辆在桥上的时间
        self.denied = []  # 最近五分钟被拦下的导弹：(时间, 原定的落点)

    def step(self, state):
        w = self.w
        w.update(state)
        for refusal in state["rejected"]:
            command = self.last[refusal["index"]] if 0 <= refusal["index"] < len(self.last) else {}
            if command.get("op") == "build":
                self.refused[(command["x"], command["y"])] = w.now + 15_000
        # 敌军走出视野还在，看见它被打掉才划掉。
        gone = {event["id"] for event in state["events"] if event["type"] == "destroyed"}
        self.sighted = {key: seen for key, seen in self.sighted.items() if w.now - seen[0] < 150_000 and key not in gone}
        self.sighted |= {u["id"]: (w.now, u["type"], worth_of(w, [u])) for u in w.foes if u["type"] in ARMED}
        self.denied = [strike for strike in self.denied if w.now - strike[0] < 300_000]
        self.denied += [(w.now, at(e)) for e in state["events"] if e["type"] == "intercepted" and e["by"] != w.me]
        self.commands, self.marks, self.news = [], [], []
        self.busy = {u["id"] for u in w.units if u["channel"]}  # 引导夺取时别打断它
        self.wing = (self.wing[0], self.wing[1] if w.now < self.wing[0] else set())
        self.busy |= self.wing[1]
        for action in (
            self.dodge_missiles, self.resupply, self.reinforce, self.capture, self.claim_facilities, self.garrison, self.engineers,
            self.scouts, self.air_defence, self.gunships, self.raiders, self.artillery, self.trucks, self.main_army,
            self.launch_missile, self.overdrive, self.repair, self.radar, self.shop,
        ):
            try:
                action()
            except Exception as error:  # 一种机制出错，别的照常
                print(f"t{state['tick']} {action.__name__}: {error!r}", file=sys.stderr)
        self.last = self.commands[:w.rules["limits"]["max_commands"]]
        reply = {"type": "commands", "tick": state["tick"], "commands": self.last}
        # 播放器一直显示最近一次的备注和标记，内容变了才发。
        memo = "；".join(text for _, text in sorted(dict.fromkeys(self.news))[:3])
        while len(memo.encode()) > w.rules["limits"]["memo_bytes"]:
            memo = memo[:-1]
        if memo and memo != self.said:
            reply["memo"] = self.said = memo
        if self.marks != self.marked:
            reply["marks"] = self.marked = self.marks[:w.rules["limits"]["max_marks"]]
        return reply

    # ---- 下指令的公用办法 ----

    def give(self, units, op, queue=False, **fields):
        """给单位下指令。已经在做同一件事的不重复下，重复下只会重新算路、浪费寻路额度（规则 6.2）。"""
        ids = [u["id"] for u in units if queue or not self.same(u, op, fields)]
        self.busy.update(u["id"] for u in units)
        if ids:
            self.commands.append({"op": op, "ids": ids, **fields, **({"queue": True} if queue else {})})

    @staticmethod
    def same(unit, op, fields):
        order = unit["order"]
        if order is None or order["op"] != op:
            return False
        if "x" not in fields:
            return all(order.get(key) == value for key, value in fields.items())
        # 目标点只挪了一点就不改，远处的放得更宽。
        goal, slack = (fields["x"], fields["y"]), 2 * CELL + math.dist(at(unit), (fields["x"], fields["y"])) / 6
        return math.dist((order["x"], order["y"]), goal) <= slack

    def go(self, units, op, point, queue=False):
        limit = self.w.size * CELL
        self.give(units, op, queue, x=min(max(int(point[0]), 0), limit), y=min(max(int(point[1]), 0), limit))

    def free(self, *kinds):
        return [u for u in self.w.units if u["type"] in kinds and u["id"] not in self.busy]

    def nearest(self, units, point, count):
        return sorted(units, key=lambda u: d2(at(u), point))[:count]

    def tell(self, text, point=None, label=None, rank=5):
        """写给观众：一句话进备注，地图上插一个标记（《接口手册》第 5 节）。备注只放得下三件事，rank 小的排前面。"""
        self.news.append((rank, text))
        if point:
            self.marks.append({"x": int(point[0]), "y": int(point[1]), "label": label or text[:10]})

    def seen(self, *kinds):
        """最近看见过的这几种敌方作战单位一共值多少能量，不写种类就是全部。"""
        return sum(worth for _, kind, worth in self.sighted.values() if not kinds or kind in kinds)

    def shortfall(self):
        """看见的敌军比自己的多出多少能量。"""
        return self.seen() - worth_of(self.w, [u for u in self.w.units if u["type"] in ARMED])

    def outposts(self):
        """要守的地方：核心、枢纽站和采集站。"""
        return [s for s in self.w.mine if s["type"] in ("core", "hubstation", "extractor")]

    def front(self):
        """集结点：离敌人最近的己方枢纽站，没有枢纽就在家门口。"""
        w = self.w
        hubs = [at(s) for s in w.live if s["type"] == "hubstation"]
        base = min(hubs, key=lambda hub: d2(hub, w.enemy_home), default=w.home)
        return toward(base, w.enemy_home, 8)

    # ---- 单位 ----

    def dodge_missiles(self):
        """躲导弹（规则 5.10）：落点公开，飞 12 秒，走出圈子就没事。防空车不躲，留下来拦。"""
        w = self.w
        safe = w.rules["strike"]["radius"] // CELL + 2
        fleeing = set()
        for point in dict.fromkeys(map(at, w.state.get("strikes", []))):
            for unit in w.near(w.units, point, safe):
                if unit["type"] == "flak" or unit["id"] in fleeing:
                    continue
                fleeing.add(unit["id"])
                direction = at(unit) if at(unit) != point else w.home
                self.go([unit], "move", toward(point, direction, safe + 1))
                self.tell("躲导弹", rank=1)

    def resupply(self):
        """断粮的单位不能打也走不快（规则 8）：口粮见底就回最近的供电建筑，吃饱再出来。"""
        w = self.w
        alive = {u["id"] for u in w.units}
        self.tired &= alive
        trucks = [u for u in w.units if u["type"] == "truck" and u["cargo"] > 60]
        for unit in w.units:
            if "rations" not in unit or unit["id"] in self.busy:
                continue
            if unit["rations"] * 100 >= unit["max_rations"] * 85:
                self.tired.discard(unit["id"])
            elif unit["rations"] * 100 <= unit["max_rations"] * 25 and not w.near(trucks, at(unit), 6):
                self.tired.add(unit["id"])
            if unit["id"] in self.tired and w.live:
                base = min(w.live, key=lambda s: d2(at(s), at(unit)))
                self.go([unit], "move", toward(at(base), at(unit), 6))

    def capture(self):
        """夺取（规则 9）：熄灭的敌方建筑，步兵走过去站 6 秒就归自己。切断一座中继塔，下游整片都能夺。"""
        w = self.w
        if not w.rules["features"]["capture"]:
            return
        prey = [s for s in w.theirs if s["visible"] and s["status"] == "dark"
                and s["type"] not in FIELDWORK | LANDMARKS | {"core", "wall"}]
        for target in prey[:4]:
            crew = self.nearest(w.near(self.free("infantry"), at(target), 45), at(target), 2)
            if crew and w.danger(at(target), 10) <= worth_of(w, crew):
                self.give(crew, "capture", target=target["id"])
                self.tell("夺取断电的建筑", at(target), "夺取", rank=2)

    def claim_facilities(self):
        """占电厂和雷达站（规则 5.9）：步兵在边上站 8 秒就是自己的，人走了也还是。电厂顶一座采集站，雷达站看得见一大片。"""
        w = self.w
        soldiers = self.free("infantry")
        if len(soldiers) < 3:
            return
        targets = [s for s in w.structures if s["type"] in FACILITIES and w.side_of.get(s["claim"]["holder"]) != w.team]
        for target in sorted(targets, key=lambda s: d2(at(s), w.home))[:2]:
            point = at(target)
            if d2(point, w.home) > d2(point, w.enemy_home) or w.danger(point, 20):
                continue
            crew = self.nearest(self.free("infantry"), point, 2)
            self.go(crew, "move", toward(point, at(crew[0]), w.half(target["type"]) + 2) if crew else point)
            name = "占电厂" if target["type"] == "power_plant" else "占雷达站"
            self.tell("派步兵" + name, point, name)

    def garrison(self):
        """驻守民居和工事（规则第 5 节“民居驻守”）：射程加 3 格，敌人只能打房子。12 个步兵守 3 栋，几乎无损打赢同造价的步兵。"""
        w = self.w
        soldiers = [u for u in w.units if u["type"] == "infantry"]
        quota = len(soldiers) * GARRISON_PCT // 100
        slots = {"house": w.rules["map"]["garrison_capacity"], "fort": w.rules["engineering"]["fort_capacity"]}
        guarded = [at(s) for s in w.mine if s["type"] in ("hubstation", "turret", "lance", "bunker")] or [self.front()]
        posts = [
            s for s in w.structures
            if s["type"] in slots and s["built"] and s["visible"] and s["team"] in (0, w.team)
            and s["hp"] * 100 > s["max_hp"] * (w.rules["map"]["evacuate_hp_pct"] + 10)
            and any(d2(at(s), point) <= (15 * CELL) ** 2 for point in guarded)
        ]
        for post in sorted(posts, key=lambda s: d2(at(s), w.enemy_home)):
            inside = [u for u in soldiers if u["order"] and u["order"].get("target") == post["id"] and u["id"] not in self.busy]
            wanted = min(slots[post["type"]], quota)
            crew = inside[:wanted]
            if len(crew) < wanted:
                spare = [u for u in self.free("infantry") if u not in crew and not u["starved"]]
                crew += self.nearest(w.near(spare, at(post), 40), at(post), wanted - len(crew))
            quota -= len(crew)
            # 进屋以后指令会变成 sheltered，不用再下。
            self.busy.update(u["id"] for u in crew if u["order"] and u["order"]["op"] == "sheltered")
            self.give([u for u in crew if u["id"] not in self.busy], "garrison", target=post["id"])
            if crew:
                self.tell("步兵进屋守枢纽", at(post), "驻守", rank=8)
            if quota <= 0:
                break

    def engineers(self):
        """工兵（规则第 5 节“野外施工”）：先架桥，再在前线枢纽旁修补给站、工事和观察哨，最后清掉那里的树，不给敌方步兵藏身。"""
        w = self.w
        reach = w.rules["engineering"]["build_range"]
        for worker in self.free("sapper"):
            job = self.jobs.get(worker["id"])
            if job is None or self.finished(job):
                job = self.jobs[worker["id"]] = self.next_job()
            if job is None:
                self.go([worker], "move", toward(self.front(), w.home, 14))
                continue
            kind, point = job[0], job[1]
            if kind == "clear":
                self.give([worker], "clear", target=job[2])
            elif d2(at(worker), point) > reach ** 2:
                self.go([worker], "move", job[2] if kind == "bridge" else toward(point, w.home, w.half(kind) + 1))
            else:
                # 离工地中心 build_range 以内才能干活，而且要停下来，走着的时候不施工。
                self.busy.add(worker["id"])
                started = any(at(s) == point and s["type"] == kind for s in w.mine)
                if worker["order"] is None and not started and self.due("tech") and self.build(kind, point):
                    self.spent["tech"] += w.rules["structures"][kind]["cost"]
            verb = {"wall": "修墙", "bridge": "架桥", "clear": "清障", "fort": "修工事", "watchtower": "搭观察哨", "supply_station": "建补给站"}
            self.tell("工兵" + verb[kind], point, rank=6)

    def finished(self, job):
        w = self.w
        if job[0] == "clear":
            return not any(s["id"] == job[2] and s["visible"] for s in w.structures)
        done = any(at(s) == job[1] and s["type"] == job[0] and s["built"] for s in w.structures)
        return done or self.refused.get(job[1], 0) > w.now or w.danger(job[1], 14) > 0

    def next_job(self):
        w = self.w
        if self.shortfall() > 100:
            return None  # 敌军比自己多，修在前线的东西多半是白送，能量先留给部队和塔
        taken = {job[1] for job in self.jobs.values() if job}
        walls = [s for s in w.near(w.theirs, self.front(), 16) if s["type"] == "wall" and s["visible"] and at(s) not in taken]
        if walls:
            target = min(walls, key=lambda s: d2(at(s), w.home))
            return "clear", at(target), target["id"]
        site = self.bridge_plan()
        if site and site[0] not in taken:
            return "bridge", site[0], site[1]
        front = self.front()
        for kind, ahead in (("supply_station", 0), ("wall", 8), ("fort", 5), ("watchtower", 12)):
            point = toward(front, w.enemy_home, ahead)
            if w.danger(point, 20) or any(s["type"] == kind and d2(at(s), point) <= (16 * CELL) ** 2 for s in w.mine):
                continue
            spot = w.find_space(kind, point, 6)
            if spot and spot not in taken:
                return kind, spot
        # 步兵贴着树不动就隐蔽，走到 5 格以内才看得见（规则第 5 节“观察哨与隐蔽”）。
        trees = [s for s in w.near(w.structures, front, 14) if s["type"] == "tree" and s["visible"]]
        tree = min(trees, key=lambda s: d2(at(s), front), default=None)
        return tree and ("clear", at(tree), tree["id"])

    def bridge_plan(self):
        """架桥（规则 5.5）：车辆过河只能走桥和浅滩。看架在哪儿能让车辆去敌人那边、去自己这半边的枢纽少走最多的路，
        省不到 20 格就不架。大图上原有的桥够用，值得架的不多，原来的桥被炸断以后才常有。"""
        w = self.w
        if w.now - self.surveyed < 20_000:
            return self.site
        self.surveyed, self.site = w.now, None
        ours, sites, best = w.field(w.home, drive=True), w.bridge_sites(), 20
        for goal in [w.enemy_home] + [hub for hub in w.hubs if d2(hub, w.home) < d2(hub, w.enemy_home)]:
            theirs, around = w.field(goal, drive=True), ours[w.block(goal)]
            for center, one, other in sites:
                for near, far in ((one, other), (other, one)):
                    a, b = ours[w.block(near)], theirs[w.block(far)]
                    saved = (around if around >= 0 else 9999) - (a + b + 8)
                    if a >= 0 and b >= 0 and saved > best:
                        best, self.site = saved, (center, near)
        return self.site

    def scouts(self):
        """侦察车：轮流去看敌人可能在的地方，隔一会儿到敌方家门口数一次兵。攻城炮开火要有人看着目标，先满足它。"""
        w = self.w
        places = w.hubs + list(w.ores) + [at(s) for s in w.structures if s["type"] in FACILITIES]
        places = [p for p in places if not w.near(w.theirs, p, 20)] + [w.enemy_home]
        for place in places:
            if w.near(w.units, place, 22 if place == w.enemy_home else 16):
                self.visited[place] = w.now
        for scout in self.free("scout"):
            threat = [u for u in w.near(w.foes, at(scout), 13) if u["type"] in ARMED]
            if threat:
                self.go([scout], "move", toward(at(scout), centre(threat), -12))
            elif self.spot:
                vision = w.rules["units"]["scout"]["vision"] // CELL
                self.go([scout], "move", toward(self.spot, at(scout), vision - 6))
                self.spot = None
            else:
                goal = min(places, key=lambda p: self.visited.get(p, -1e6) + math.dist(p, at(scout)))
                self.go([scout], "move", toward(goal, at(scout), 20 if goal == w.enemy_home else 10))  # 别进核心的射程

    def air_defence(self):
        """防空车（规则 5.11）：直升机和导弹都归它打，一辆拦得住一枚导弹。练几辆看 recruit，轮流停在核心和枢纽站背对前线的一侧。
        赶路也用攻击移动：普通移动的路上不开火。"""
        w = self.w
        posts = [w.home] + [at(s) for s in w.live if s["type"] == "hubstation"]
        for number, car in enumerate(self.free("flak")):
            post = posts[number % len(posts)]
            air = [u for u in w.near(w.foes, post, 30) if u["type"] == "gunship"]
            if air:
                self.go([car], "attack_move", at(self.nearest(air, at(car), 1)[0]))
                self.tell("防空车迎击直升机", post, "防空", rank=2)
            elif d2(at(car), post) > (11 * CELL) ** 2:
                self.go([car], "attack_move", toward(post, w.enemy_home, -7))

    def gunships(self):
        """武装直升机（规则 5.6）：飞过山和河，专打没人能对空的补给车、攻城炮、重甲，躲开核心、炮塔、防空车和成群的步兵。"""
        w = self.w
        flock = self.free("gunship")
        hurt = [u for u in flock if u["hp"] * 100 < u["max_hp"] * 45]
        self.go(hurt, "move", w.home)
        flock = [u for u in flock if u not in hurt]
        if len(flock) < 2:
            return
        guns = [s for s in w.theirs if s["type"] in ("core", "turret") and s["built"]]
        flaks = [u for u in w.foes if u["type"] == "flak"]
        rank = {"siege": 0, "truck": 0, "sapper": 1, "heavy": 2, "scout": 3, "raider": 3}

        def safe(point):
            infantry = [u for u in w.near(w.foes, point, 11) if u["type"] == "infantry"]
            return len(infantry) <= len(flock) and not w.near(guns, point, 16) and not w.near(flaks, point, 19)

        middle = centre(flock)
        prey = [u for u in w.foes if u["type"] in rank and safe(at(u))]
        if prey:
            target = min(prey, key=lambda u: rank[u["type"]] * 25 + math.dist(at(u), middle) / CELL)
            self.give(flock, "attack", target=target["id"])
            self.tell("直升机猎杀" + {"siege": "攻城炮", "truck": "补给车"}.get(target["type"], "落单的车"), at(target), "空袭", rank=3)
            return
        works = [s for s in w.theirs if s["type"] in ("relay", "extractor", "hubstation") and safe(at(s))]
        goal = min((at(s) for s in works), key=lambda p: d2(p, middle), default=self.front())
        self.go(flock, "attack_move", goal)

    def cut_points(self):
        """敌方电网的要害（规则 4）：逐座去掉中继塔，看会断开多少建筑，断得最多的排前面。"""
        w = self.w
        nodes = [s for s in w.theirs if s["built"] and s["type"] not in FIELDWORK | {"wall"}]
        if len(nodes) < 3:
            return []
        reach = w.rules["network"]["link_range"] ** 2
        links = [[k for k, b in enumerate(nodes) if k != i and d2(at(a), at(b)) <= reach] for i, a in enumerate(nodes)]
        root = min(range(len(nodes)), key=lambda i: d2(at(nodes[i]), w.enemy_home))

        def lit(gone):
            seen, stack = {root}, [root]
            while stack:
                fresh = [k for k in links[stack.pop()] if k != gone and k not in seen]
                seen.update(fresh)
                stack += fresh
            return len(seen)

        whole = lit(None)
        cuts = [(whole - 1 - lit(i), i) for i, s in enumerate(nodes) if s["type"] == "relay" and i != root]
        return [nodes[i] for loss, i in sorted(cuts, key=lambda cut: -cut[0]) if loss > 0]

    def raiders(self):
        """游骑断电（规则 4.2、9）：打掉要害的中继塔，下游整片熄灭，步兵再去夺。路上先打补给车和攻城炮。"""
        w = self.w
        gang = self.free("raider")
        if len(gang) < 3:
            self.go(gang, "move", self.front())
            return
        middle = centre(gang)
        prey = [u for u in w.near(w.foes, middle, 24) if u["type"] in ("truck", "siege", "sapper", "scout", "flak")]
        targets = [s for s in self.cut_points() if not any(
            t["type"] in ("turret", "bunker", "core") and t["built"] for t in w.near(w.theirs, at(s), 14))]
        if w.now < self.shy or w.danger(middle, 14) > worth_of(w, gang):
            self.shy = max(self.shy, w.now + 6000) if w.now >= self.shy else self.shy  # 打不过就先躲六秒，免得来回摇摆
            self.go(gang, "move", self.front())
        elif self.busy_bridge(gang, middle):
            pass
        elif prey:
            self.give(gang, "attack", target=self.nearest(prey, middle, 1)[0]["id"])
        elif targets:
            target = targets[0]
            if target["visible"]:
                self.give(gang, "attack", target=target["id"])
            else:
                self.go(gang, "attack_move", at(target))
            self.tell("游骑去切断中继塔", at(target), "切断电网", rank=3)

    def busy_bridge(self, gang, middle):
        """断敌军的路（规则 5.5）：防守的时候炸掉敌方车辆刚走过的桥，后面的援兵和补给车都得绕浅滩。游骑打建筑伤害高，几秒一座。"""
        w = self.w
        cars = [u for u in w.foes if u["type"] in ("raider", "heavy", "siege", "destroyer", "truck")]
        bridges = [s for s in w.structures if s["type"] == "bridge" and s["built"]]
        self.crossed |= {s["id"]: w.now for s in bridges if w.near(cars, at(s), 7)}
        guns = [s for s in w.theirs if s["type"] in ("turret", "bunker", "core")]
        paths = [s for s in w.near(bridges, middle, 60) if w.now - self.crossed.get(s["id"], -90_000) < 90_000
                 and not w.near(guns, at(s), 14) and w.danger(at(s), 14) < worth_of(w, gang)]
        if self.shortfall() <= 0 or not paths:
            return False
        bridge = self.nearest(paths, middle, 1)[0]
        if bridge["visible"]:
            self.give(gang, "attack", target=bridge["id"])
        else:
            self.go(gang, "move", at(bridge))
        self.tell("炸断敌军走的桥", at(bridge), "炸桥", rank=2)
        return True

    def reinforce(self):
        w = self.w
        impacts = [e["hit"] for e in w.state["events"] if e["type"] == "damaged" and e.get("hit")]
        sites = [hit for hit in impacts if hit["kind"] in ("structure", "site") and hit["hp"] > 0]
        if sites:
            target = min(sites, key=lambda hit: (hit["entity_type"] != "core", d2(at(hit), w.home)))
            point = at(target)
            guard = self.nearest(w.near(self.free("assault", "infantry"), point, 30), point, 3)
            if guard:
                self.go(guard, "attack_move", point)
                self.tell("增援受击建筑", point, "支援", rank=2)
        guns = self.free("destroyer")
        if guns:
            escort = self.near_army(centre(guns))
            self.go(guns, "attack_move", toward(centre(escort) if escort else self.front(), w.home, 9))

    def artillery(self):
        """攻城炮（规则 7.9）：曲射，唯一能隔着山打的单位；看不见目标，要侦察车、直升机或雷达站报点。"""
        w = self.w
        guns = self.free("siege")
        if not guns:
            return
        middle, reach = centre(guns), w.rules["units"]["siege"]["range"] // CELL
        value = {"lance": 0, "bunker": 0, "turret": 0, "silo": 0, "hubstation": 1, "factory": 1, "core": 3}
        targets = [s for s in w.theirs if s["type"] in value]
        escort = self.near_army(middle)
        if targets and self.attacking and escort:
            target = min(targets, key=lambda s: value[s["type"]] * 20 + math.dist(at(s), middle) / CELL)
            self.spot = at(target)
            if target["visible"] and math.dist(at(target), middle) < (reach + 25) * CELL:
                self.give(guns, "attack", target=target["id"])
                self.tell("攻城炮轰击工事", at(target), "炮击", rank=4)
                return
        self.go(guns, "attack_move", toward(centre(escort) if escort else self.front(), w.home, 6))

    def near_army(self, point):
        return self.w.near([u for u in self.w.units if u["type"] in ("infantry", "heavy", "assault")], point, 40)

    def trucks(self):
        """补给车（规则 8.5）：跟着主力送粮，货快没了回供电范围里装。"""
        w = self.w
        army = [u for u in w.units if u["type"] in ("infantry", "heavy", "assault") and u["id"] not in self.tired]
        for truck in self.free("truck"):
            if truck["cargo"] < 100 or not army or not self.attacking:
                base = min(w.live, key=lambda s: d2(at(s), self.front()), default=None)
                if truck["cargo"] < truck["max_cargo"] and base:
                    self.go([truck], "move", at(base))
                continue
            middle = centre(army)
            leader = self.nearest(army, middle, 1)[0]
            self.give([truck], "follow", target=leader["id"])

    def main_army(self):
        """主力：先解围，再抢临时据点，够强了就出击，其余时间在前线集结。"""
        w = self.w
        army = self.free("infantry", "heavy", "assault")
        if not army:
            return
        self.cut_bridge(army)
        army = self.free("infantry", "heavy", "assault")
        if not army:
            return
        strength, middle = worth_of(w, army), centre(army)
        shelter = toward(w.home, w.enemy_home, 7)  # 核心和家门口几座塔的射程里
        near_home = d2(middle, w.home) < (14 * CELL) ** 2
        if not near_home and w.danger(middle, 26) * 10 > strength * 11:
            self.go(army, "move", shelter)  # 迎面来的比自己多，趁还没接上火就退，边打边退只会一个个掉队
            self.tell("碰上大队敌军，退到塔下面", middle, "撤退", rank=0)
            return
        posts = [at(s) for s in self.outposts()]
        threats = [u for u in w.foes if u["type"] in ARMED and any(d2(at(u), p) <= (20 * CELL) ** 2 for p in posts)]
        if threats:
            target = min(threats, key=lambda u: d2(at(u), w.home) + d2(at(u), middle))
            if strength * 10 >= w.danger(at(target), 24) * 9:
                self.engage(army, at(target))
                self.tell("回防", at(target), rank=0)
            else:
                # 打不过就退到核心和炮塔跟前，站在塔的射程里等它来，不要迎出去。
                self.go(army, "attack_move" if near_home else "move", shelter)
                self.tell("收缩到家门口", w.home, "死守", rank=0)
            return
        if self.shortfall() > max(strength * 0.4, 150):
            # 正面打不过，就在自己的塔下面等它来，别在半路上单独碰上。
            self.go(army, "attack_move", shelter)
            self.tell("敌军比自己多，退到塔下面等", w.home, "设防", rank=1)
            return
        if self.hold_zone(army, strength):
            return
        needed = max(ATTACK_WORTH, self.seen() * 12 // 10)
        # 胜利点落后时等下去只会输，差得越多越敢打。
        scores = {team["id"]: team["vp"] for team in w.state["teams"]}
        gap = max(vp for team, vp in scores.items() if team != w.team) - scores[w.team]
        needed *= 1 - min(max(gap / w.vp_goal, 0), 0.4)
        self.attacking = strength >= needed * (0.6 if self.attacking else 1)
        if not self.attacking:
            self.go(army, "attack_move", self.front())
            return
        rank = {"silo": 0, "hubstation": 0, "power_plant": 9, "radar_station": 9, "core": 6}
        targets = [s for s in w.theirs if s["type"] not in FACILITIES]
        goal = min(targets, key=lambda s: rank.get(s["type"], 3) * 12 + math.dist(at(s), middle) / CELL, default=None)
        point = at(goal) if goal else w.enemy_home
        self.engage(army, point)
        self.tell("主力出击" + ("，去拔枢纽" if goal and goal["type"] == "hubstation" else ""), point, "进攻", rank=1)

    def engage(self, army, point):
        """朝 point 打过去；跟一群敌人接上火以后分兵夹击。"""
        if not army:
            return
        w = self.w
        middle = centre(army)
        crowd = [u for u in w.near(w.foes, middle, 24) if u["type"] in ARMED and u["type"] != "gunship"]
        # 分兵以后正面那一半要顶得住，人不够多就别分。
        if len(army) >= 6 and len(crowd) >= 2 and not self.wing[1] and worth_of(w, army) * 10 > worth_of(w, crowd) * 13:
            self.flank(army, middle, centre(crowd))
        else:
            self.go(army, "attack_move", point)

    def flank(self, army, middle, target):
        """夹击（规则 7.7）：同一个目标在 1 秒内挨到夹角超过 120° 的两处火力，护甲失效、伤害 1.5 倍，步兵也打得穿重甲。
        三分之一的人绕到背后再压回来，其余正面顶住；绕路期间不再管他们，用排队指令一次说完。"""
        w = self.w
        axis = (target[0] - middle[0], target[1] - middle[1])
        side = sorted(army, key=lambda u: (u["x"] - middle[0]) * -axis[1] + (u["y"] - middle[1]) * axis[0])
        wing, front = side[-len(army) // 3:], side[:-len(army) // 3]
        around = (target[0] - axis[1], target[1] + axis[0])
        corner, behind = toward(target, around, 13), toward(target, middle, -9)
        if self.w.near(self.w.theirs, behind, 13):
            self.go(army, "attack_move", target)  # 背后有敌方建筑，绕过去要挨打
            return
        self.go(front, "attack_move", target)
        self.go(wing, "move", corner)
        self.go(wing, "attack_move", behind, queue=True)
        self.go(wing, "attack_move", target, queue=True)
        self.wing = (w.now + 8000, {u["id"] for u in wing})
        self.tell("分兵绕后夹击", behind, "夹击", rank=2)

    def cut_bridge(self, army):
        """半渡而击（规则 5.5）：桥塌的时候，桥面上的车辆直接报废。敌方的车正在过桥就打桥。"""
        w = self.w
        cars = [u for u in w.foes if u["type"] in ("raider", "heavy", "siege", "destroyer", "truck")]
        for bridge in (s for s in w.structures if s["type"] == "bridge" and s["built"] and s["visible"]):
            crew = w.near(army, at(bridge), 16)
            if worth_of(w, w.near(cars, at(bridge), 7)) >= 90 and worth_of(w, crew) >= 150:
                self.give(crew, "attack", target=bridge["id"])
                self.tell("趁敌军过桥，炸桥", at(bridge), "炸桥", rank=1)

    def hold_zone(self, army, strength):
        """临时据点（规则 18.1）：每 3 分钟开一处，独占每秒 5 分，顶五座枢纽站。提前走过去，决胜据点一定要抢。"""
        w = self.w
        field = w.field_info
        if not field.get("zone"):
            return False
        zone = at(field["zone"])
        worth_it = field.get("decisive") or strength * 10 >= max(w.danger(zone, 18), 200) * 7
        if not worth_it or math.dist(centre(army), zone) > 110 * CELL:
            return False
        self.engage(army, zone)
        self.tell("抢临时据点", zone, "抢据点", rank=1)
        return True

    # ---- 不占用单位的机制 ----

    def salvo(self, point):
        """打 point 要几枚同时到（规则 5.11）：罩着它的防空车有几辆就多打几枚。看不见的那些，在这一带被拦下过几枚就当有几辆。"""
        reach = self.w.rules["units"]["flak"]["range"] // CELL + 1
        cars = [u for u in self.w.near(self.w.foes, point, reach) if u["type"] == "flak"]
        return 1 + max(len(cars), sum(math.dist(spot, point) <= reach * CELL for _, spot in self.denied))

    def launch_missile(self):
        """导弹（规则 5.10）：不分敌我，挑敌方建筑最密的地方打；单位会躲，按三成算；
        核心掉血有上限（规则 7.11），十枚才拆得掉，所以只算 60，不会专门去打它。能量不够就让 shop 先攒着。"""
        w = self.w
        rule = w.rules["strike"]
        self.saving = 0
        ready = [s for s in w.live if s["type"] == "silo" and s.get("arming") and s["arming"]["done"] >= s["arming"]["total"]]
        if not ready or w.state["me"]["brownout"]:
            return
        radius = rule["radius"] // CELL

        def value(point):
            total = 0
            for s in w.near(w.structures, point, radius + 2):
                price = 60 if s["type"] == "core" else w.rules["structures"][s["type"]].get("cost", 0)
                total += {0: 0, w.team: -2 * price}.get(s["team"], price)
            return total + worth_of(w, w.near(w.foes, point, radius)) * 3 // 10 - worth_of(w, w.near(w.units, point, radius))

        flying = [s for s in w.state.get("strikes", []) if s["by"] == w.me]
        points = [at(s) for s in w.theirs if w.explored(at(s))] + [at(u) for u in w.foes]
        points = [p for p in points if self.salvo(p) <= len(ready) and not w.near(flying, p, radius)]
        gain = lambda point: value(point) - 2 * rule["cost"] * self.salvo(point)  # 炸掉的东西要值发射费的两倍
        target = max(points, key=gain, default=None)
        if target is None or gain(target) < 0:
            return
        shots = self.salvo(target)
        if w.energy < shots * rule["cost"]:
            self.saving = shots * rule["cost"]
        else:
            w.energy -= shots * rule["cost"]
            self.commands += [{"op": "launch", "at": s["id"], "x": target[0], "y": target[1]} for s in ready[:shots]]
            self.tell("发射导弹" if shots == 1 else f"{shots} 枚导弹齐射", target, "导弹目标", rank=0)

    def overdrive(self):
        """超载（规则 11）：10 秒翻倍，之后 20 秒停工，平时用是亏的。值得用的时候：
        差一口气就到胜利点、建筑反正要丢了、炮塔正在挨打、敌人压到家门口要赶紧出兵。"""
        w = self.w
        rule = w.rules["overdrive"]
        if not w.rules["features"]["overdrive"]:
            return
        ready = [s for s in w.live if s["type"] in rule["output_pct"] and s["heat"] == "none"]
        hubs = [s for s in ready if s["type"] == "hubstation"]
        lead = next(team["vp"] for team in w.state["teams"] if team["id"] == w.team)
        burst = sum(w.worth[at(s)] for s in hubs) * rule["output_pct"]["hubstation"] // 10_000 * rule["active_ms"] // 1000
        finish = hubs if w.vp_goal - lead <= burst else []
        for s in ready:
            foes = [u for u in w.near(w.foes, at(s), 15) if u["type"] in ARMED]
            if s["type"] == "turret":
                push = worth_of(w, foes) >= 150
            elif s["type"] == "factory":
                push = bool(s["training"]) and w.danger(w.home, 35) >= 300
            else:
                push = bool(foes) and s["hp"] * 2 < s["max_hp"]
            if push or s in finish:
                self.commands.append({"op": "overdrive", "id": s["id"]})
                self.tell("超载" + ("冲刺" if s in finish else "应急"), at(s), "超载", rank=3)

    def repair(self):
        """维修（规则 18.1）：补给车或储能站修附近受伤的单位和建筑，每 5 秒一次。"""
        w = self.w
        if w.field_info.get("repair_cd_ms", 1) or w.energy < 40 or w.state["me"]["brownout"]:
            return
        reach = w.rules["supply"]["truck_range"] // CELL
        for truck in (u for u in w.units if u["type"] == "truck" and u["cargo"] >= 40):
            hurt = [t for t in w.near(w.units + [s for s in w.mine if s["built"] and s["type"] not in LANDMARKS], at(truck), reach)
                    if t["id"] != truck["id"] and t["max_hp"] - t["hp"] >= w.rules["strategy"]["repair_hp"]]
            if hurt:
                target = max(hurt, key=lambda t: (t["type"] in ("heavy", "gunship"), t["max_hp"] - t["hp"]))
                self.commands.append({"op": "repair", "at": truck["id"], "target": target["id"]})
                return

    def radar(self):
        """雷达（规则 18.1）：出击前扫一眼目标附近有没有伏兵；主力在一边打的时候，往另一边投个诱饵。"""
        w = self.w
        if w.field_info.get("signal_cd_ms", 1) or w.energy < 150 or w.now < 120_000:
            return
        army = [u for u in w.units if u["type"] in ("infantry", "heavy", "assault")]
        if self.attacking and army:
            far = max(w.hubs, key=lambda hub: d2(hub, centre(army)))
            self.commands.append({"op": "radar", "x": far[0], "y": far[1], "decoy": True})
            self.tell("在另一头投雷达诱饵", far, "诱饵", rank=4)
        else:
            away = [hub for hub in w.hubs if not w.near(w.mine, hub, 14)]
            spot = min(away, key=lambda hub: d2(hub, w.enemy_home), default=w.enemy_home)
            self.commands.append({"op": "radar", "x": spot[0], "y": spot[1], "decoy": False})
            self.tell("雷达扫描", spot, rank=7)

    # ---- 花钱 ----

    def build(self, kind, point):
        cost = self.w.rules["structures"][kind]["cost"]
        if self.w.energy < cost:
            return False
        self.w.energy -= cost
        self.commands.append({"op": "build", "type": kind, "x": point[0], "y": point[1]})
        # 当作已经开工，这个决策里后面的判断就不会再占这块地、再买一座。
        site = {"id": 0, "type": kind, "owner": self.w.me, "team": self.w.team, "x": point[0], "y": point[1],
                "hp": 1, "max_hp": 1, "built": False, "power": "none", "status": "building", "heat": "none", "visible": True}
        self.w.structures.append(site)
        self.w.mine.append(site)
        self.w.solid = None
        return True

    def shares(self):
        return ALARM if self.shortfall() > 100 else OPENING if self.w.now < OPENING_MS else SHARES

    def due(self, name):
        """这一份花得最少，轮到它花钱了。"""
        shares = self.shares()
        return min(shares, key=lambda other: self.spent[other] / shares[other]) == name

    def shop(self):
        """能量按 SHARES 分：谁花得最少就轮到谁，买不起就攒着，不让后面的把钱花掉。"""
        w = self.w
        shares = self.shares()
        due = self.saving + (w.state["me"]["upkeep_due"] if w.state["me"]["next_upkeep_ms"] - w.now < 3000 else 0)
        for _ in range(4):
            rush = w.now < OPENING_MS and w.count("extractor") < FIRST_MINES
            for name in sorted(shares, key=lambda name: (rush and name != "grow", self.spent[name] / shares[name])):
                wish = {"grow": self.grow, "army": self.recruit, "tech": self.invest}[name]()
                if wish is None:
                    continue
                cost, command = wish
                if cost + due > w.energy:
                    return
                self.spent[name] += cost
                if command["op"] == "build":
                    self.build(command["type"], (command["x"], command["y"]))
                else:
                    w.energy -= cost
                    self.commands.append(command)
                    if command["op"] == "train":
                        next(s for s in w.live if s["id"] == command["at"])["training"] = {"type": command["type"]}
                break
            else:
                return

    def order_of(self, kind, point):
        return self.w.rules["structures"][kind]["cost"], {"op": "build", "type": kind, "x": point[0], "y": point[1]}

    def grow(self):
        """扩张：先补磁暴会断开的连线，再把断电的建筑接回来，然后按性价比占矿脉和枢纽。"""
        w = self.w
        sites = [s for s in w.mine if not s["built"]]
        if len(sites) >= 4 or not w.live:
            return None
        weld = self.storm_gap()
        if weld:
            return self.order_of("relay", weld)
        goals = []
        if not w.state["storm"]["active"]:
            dark = [s for s in w.mine if s["built"] and s["power"] == "none" and s["type"] not in FIELDWORK | {"wall"}]
            goals = [(-1, "relay", at(s)) for s in dark]
        road = w.field(*(at(s) for s in w.live))
        for kind, points in (("extractor", [p for p, left in w.ores.items() if left > 200]), ("hubstation", w.hubs)):
            for point in points:
                if not w.vacant(kind, *point) or w.danger(point, 18) or w.near(w.theirs, point, 18):
                    continue
                relays = max(road[w.block(point)] - 12, 0) / 10  # 十来格一座，磁暴里也断不了
                price = w.rules["structures"][kind]["cost"] + w.rules["structures"]["relay"]["cost"] * relays
                # 前几座采集站几十秒就回本，够用以后胜利点更要紧。
                mine = 200 if w.count("extractor") < FIRST_MINES else 60
                goals.append((price / (mine if kind == "extractor" else 1.5 * w.worth[point]), kind, point))
        # 认准一个目标铺到底，不要两头各铺一半；钱多得花不完才同时铺第二处。
        goals.sort(key=lambda goal: (goal[1:] != self.aim, goal[0]))
        busy = [at(s) for s in sites if s["type"] == "relay"]
        for _, kind, point in goals[:1 if w.energy < 150 else 3]:
            if kind != "relay" and self.anchored(kind, point):
                return self.order_of(kind, point)
            # 上一座中继塔还没完工就别在旁边再铺一座。
            spot = self.relay_spot(point)
            if spot and not any(d2(spot, other) < (12 * CELL) ** 2 for other in busy):
                self.aim = kind, point
                return self.order_of("relay", spot)
        return None

    def anchored(self, kind, point):
        """在依托的建造范围里、连线也接得上（规则 4.1、4.4）。"""
        w = self.w
        reach = min(w.rules["network"]["build_range"], w.rules["network"]["link_range"]) ** 2
        ok = self.refused.get(point, 0) <= w.now and w.fits(kind, *point)
        return ok and any(d2(at(s), point) <= reach and w.clear(at(s), point) for s in w.live)

    def relay_spot(self, goal):
        """下一座中继塔放哪：从离目标最近的几座依托出发，在连得上的范围里挑路程上离目标最近的空地。"""
        w = self.w
        table = w.field(goal)
        cost = lambda point: table[w.block(point)] if table[w.block(point)] >= 0 else 9999
        reach = min(w.rules["network"]["build_range"], w.rules["network"]["link_range"]) // CELL
        for anchor in sorted((at(s) for s in w.live), key=cost)[:3]:
            here = cost(anchor)
            spots = []
            for i in range(-reach, reach + 1, 2):
                for j in range(-reach, reach + 1, 2):
                    point = (anchor[0] + i * CELL, anchor[1] + j * CELL)
                    if i * i + j * j <= reach * reach and 0 <= point[0] < w.size * CELL and 0 <= point[1] < w.size * CELL:
                        spots.append((cost(point), point))
            for ahead, point in sorted(spots)[:80]:
                if ahead >= here - 3:
                    break
                if self.refused.get(point, 0) <= w.now and w.fits("relay", *point) and w.clear(anchor, point):
                    return point
        return None

    def storm_gap(self):
        """磁暴预演（规则 10）：按磁暴时的连线上限重算一遍电网，在会断开的地方补中继塔。时间表开局就公布了。
        补塔要花钱，还要一直付维护费，见线就补反而吃亏；只为保住的产出抵得上造价的采集站和枢纽补。"""
        w = self.w
        storm = next((storm for storm in w.storms if storm["end_ms"] > w.now), None)
        if not w.rules["features"]["storm"] or storm is None or storm["start_ms"] - w.now > 70_000:
            return None
        nodes = {at(s): s["type"] for s in w.mine if s["power"] == "grid" or not s["built"] and s["type"] == "relay"}
        limit = w.rules["storm"]["link_range"]
        dark = (storm["end_ms"] - storm["start_ms"] + w.rules["network"]["reboot_ms"]) / 1000
        cost = w.rules["structures"]["relay"]["cost"]
        # 从核心往外走，先走要补的塔最少的；gap 是路上第一条会断的线。1 分胜利点按 2 能量算。
        queue, gaps = [(0, w.home, ())], []
        while queue:
            need, here, gap = heapq.heappop(queue)
            if here not in nodes:
                continue
            kind = nodes.pop(here)
            saved = dark * {"extractor": 2, "hubstation": 2 * w.worth.get(here, 0) / 100}.get(kind, 0)
            if need and saved >= need * cost:
                gaps.append((need * cost / saved, gap))
            for other in nodes:
                far = d2(here, other) > limit ** 2
                if d2(here, other) <= (2 * limit) ** 2 and w.clear(here, other):
                    heapq.heappush(queue, (need + far, other, gap or far and (here, other) or ()))
        for _, (a, b) in sorted(gaps)[:6]:
            spot = w.find_space("relay", ((a[0] + b[0]) // 2, (a[1] + b[1]) // 2), 4)
            if spot and self.refused.get(spot, 0) <= w.now and max(d2(spot, a), d2(spot, b)) <= limit ** 2:
                return spot
        return None

    def recruit(self):
        """出兵：先配齐侦察车、补给车和工兵，再按地图和见过的敌军搭配。没有哪种单位能一直赢（《规则书》第 7 节）。"""
        w = self.w
        minute = w.now / 60_000
        idle = [s for s in w.live if "training" in s and s["training"] is None]
        total = self.seen() or 1
        # 开阔图上游骑哪里都去得；隘口图上两边挤在几处路口，攻城炮隔着山就能打。
        raiders, guns = (3, 1) if w.kind == "open" else (1, 2)
        mix = {"infantry": 5, "heavy": 3, "siege": guns if minute > 4 else 0, "raider": raiders, "gunship": 1.5}
        mix["infantry"] += 4 * self.seen("heavy", "gunship") / total  # 步兵能夹击重甲，也能对空
        mix["heavy"] += 4 * self.seen("infantry", "assault") / total
        mix["assault"] = 1 + 3 * self.seen("siege", "destroyer") / total
        mix["destroyer"] = 4 * self.seen("heavy", "siege", "raider") / total
        mix["gunship"] += 2 * self.seen("heavy") / total
        # 辅助兵种刚练出来就没了，说明那边过不去，过一分半钟再补。
        rested = lambda kind: w.now - self.hired.get(kind, -90_000) >= 90_000 or kind in ARMED
        needs = [kind for kind, count, since in CREW if minute >= since and w.count(kind) < count and rested(kind)]
        # 防空车打不了地面，对手有几座发射井就练几辆，有直升机再加两辆。
        air = self.seen("gunship") > 0 or any(s["type"] == "airfield" for s in w.theirs)
        if w.count("flak") < sum(s["type"] == "silo" for s in w.theirs) + 2 * air:
            needs.insert(0, "flak")
        prices = w.rules["units"]
        army = sorted((k for k, share in mix.items() if share), key=lambda k: w.count(k) * prices[k]["cost"] / mix[k])
        for kind in needs + army:
            trainer = next((s for s in idle if kind in w.rules["structures"][s["type"]]["trains"]), None)
            if trainer and w.state["me"]["pop"] + prices[kind]["pop"] <= w.state["me"]["pop_cap"]:
                if prices[kind]["cost"] <= w.energy:
                    self.hired[kind] = w.now
                return prices[kind]["cost"], {"op": "train", "at": trainer["id"], "type": kind}
        return None

    def invest(self):
        """防御和高级建筑：兵工厂、按敌军选防御塔、机场、发射井、升级。
        储能站放在最前面的枢纽旁边：线被切断以后那一片还能亮一两分钟，也给附近的单位补粮（规则 4.3、18.1）。"""
        w = self.w
        minute = w.now / 60_000
        rear = toward(w.home, w.enemy_home, -8)
        towers = [s for s in w.mine if s["type"] in ("turret", "bunker", "lance")]
        # 敌军多出来的部分拿塔补：打下一座塔要花塔价一倍半到两倍的兵。等它到了家门口再盖就晚了。
        short = self.shortfall()
        if len(w.near(towers, w.home, 16)) < min(short // 150, 4):
            return self.place(self.tower(), toward(w.home, w.enemy_home, 9))
        if short > 100 and w.count("factory") >= 2:
            return None  # 塔够了，剩下的能量全给部队
        where = {"airfield": rear, "silo": rear, "depot": toward(self.front(), w.home, 13)}
        hubs = [at(s) for s in w.live if s["type"] == "hubstation"]
        bare = [hub for hub in hubs if not w.near(towers, hub, 14)]
        for kind, count, since in WORKS:
            if since >= 5 and bare:  # 枢纽先各配一座塔，再造贵的
                first = min(bare, key=lambda hub: d2(hub, w.enemy_home))
                wish = self.place(self.tower(), toward(first, w.enemy_home, 7))
                if wish:
                    return wish
            if kind == "silo":  # 导弹被拦下过就多造几座，攒够了一起打
                count = min(count + len(self.denied), w.rules["strike"]["max_per_player"])
            if minute >= since and w.count(kind) < count:
                wish = self.place(kind, where.get(kind) or toward(w.home, w.enemy_home, 9))
                if wish:
                    return wish
        return self.upgrade()

    def tower(self):
        """三种塔各管一样（规则第 5 节“三种防御塔”）：重击塔打重甲，速射堡压步兵和游骑，只有炮塔能对空。"""
        towers = [s for s in self.w.mine if s["type"] == "turret"]
        if self.seen("gunship") and len(towers) < 2:
            return "turret"
        soft = self.seen("infantry", "raider")
        if self.seen("heavy") > soft:
            return "lance"
        return "bunker" if soft else "turret"

    def place(self, kind, point):
        w = self.w
        reach = min(w.rules["network"]["build_range"], w.rules["network"]["link_range"]) // CELL
        anchor = min(w.live, key=lambda s: d2(at(s), point), default=None)
        if anchor is None:
            return None
        x, y = snap(point)
        steps = range(-reach, reach + 1, 2)
        spots = sorted((i * i + j * j, x + i * CELL, y + j * CELL) for i in steps for j in steps)
        # 车辆要三格宽的路（规则 6.2），挨得太近会把刚出厂的车堵在里面。
        spot = next((p for _, *p in spots if w.vacant(kind, *p, lane=3) and self.anchored(kind, tuple(p))), None)
        return self.order_of(kind, spot) if spot else None

    def upgrade(self):
        """升级（规则第 5 节“建筑升级”）：40 能量一次，每座只能选一条。先升一直在开工的。"""
        w = self.w
        branch = {"hubstation": "yield", "factory": "speed", "turret": "rapid",
                  "fort": "cover", "supply_station": "radius", "relay": "reinforced"}
        rank = list(branch)
        plain = [s for s in w.mine if s["type"] in branch and s["built"] and not s.get("upgrade")
                 and (s["status"] == "online" or s["type"] in FIELDWORK and s["status"] == "dark")]
        if not plain or w.now < 240_000:
            return None
        target = min(plain, key=lambda s: rank.index(s["type"]))
        if any(c["op"] == "upgrade" and c["at"] == target["id"] for c in self.commands):
            return None
        return w.rules["tactics"]["upgrade_cost"], {"op": "upgrade", "at": target["id"], "branch": branch[target["type"]]}


def main():
    bot = None
    for line in sys.stdin:
        message = json.loads(line)
        if message["type"] == "init":
            bot = Bot(message)
            reply = {"type": "ready"}
        elif message["type"] == "state":
            reply = bot.step(message)
        else:
            break
        sys.stdout.write(json.dumps(reply, ensure_ascii=False, separators=(",", ":")) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
