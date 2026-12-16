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
