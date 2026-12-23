use std::collections::BTreeMap;

use snw_geometry::line::segment_enters;
use snw_geometry::passability::CellRect;
use snw_protocol::{
    DeckView, Event, HighRun, InitMsg, Point, Rules, StateMsg, StormSpan, StructureKind, Terrain, TerrainRun,
};

use crate::geometry::{CELL, d2, distance};

pub const BLOCK_CELLS: i32 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ore {
    pub center: Point,
    pub reserve: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EnemyCore {
    pub id: u32,
    pub owner: u32,
    pub center: Point,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MapMemory {
    pub rules: Rules,
    pub side: i32,
    pub me: u32,
    pub team: u32,
    pub teams: u32,
    pub home: Point,
    pub friends: Vec<Point>,
    pub mates: Vec<u32>,
    pub hubs: Vec<Point>,
    hub_worth: Vec<u32>,
    pub storms: Vec<StormSpan>,
    pub vp_goal: u32,
    terrain: Vec<Option<Terrain>>,
    high: Vec<bool>,
    pub block_side: i32,
    pub block_open: Vec<bool>,
    pub block_wet: Vec<bool>,
    pub blocks_version: u32,
    ores: BTreeMap<(i32, i32), Option<u32>>,
    enemy_cores: BTreeMap<u32, EnemyCore>,
}

impl MapMemory {
    pub fn from_init(init: &InitMsg) -> MapMemory {
        let side = init.map.size as i32;
        let friends: Vec<Point> = init.cores.iter().map(|core| Point::new(core.x, core.y)).collect();
        let mut mates: Vec<u32> = init.cores.iter().map(|core| core.player).collect();
        mates.sort_unstable();
        let home = init
            .cores
            .iter()
            .find(|core| core.player == init.you)
            .map_or(Point::new(0, 0), |core| Point::new(core.x, core.y));
        let mut teams: Vec<u32> = init.players.iter().map(|player| player.team).collect();
        teams.sort_unstable();
        teams.dedup();
        let block_side = (side + BLOCK_CELLS - 1) / BLOCK_CELLS;
        let blocks = (block_side * block_side) as usize;
        let mut memory = MapMemory {
            rules: init.rules.clone(),
            side,
            me: init.you,
            team: init.team,
            teams: teams.len() as u32,
            home,
            friends,
            mates,
            hubs: init.map.hubs.clone(),
            hub_worth: init.map.hub_worth.clone(),
            storms: init.storms.clone(),
            vp_goal: init.vp_goal,
            terrain: vec![None; (side * side) as usize],
            high: vec![false; (side * side) as usize],
            block_side,
            block_open: vec![true; blocks],
            block_wet: vec![false; blocks],
            blocks_version: 0,
            ores: BTreeMap::new(),
            enemy_cores: BTreeMap::new(),
        };
        memory.learn(&init.map.terrain);
        memory.learn_heights(&init.map.high);
        memory
    }

    pub fn update(&mut self, state: &StateMsg) {
        self.learn(&state.terrain_new);
        self.learn_heights(&state.high_new);
        for ore in &state.ores {
            self.ores.insert((ore.y, ore.x), Some(ore.reserve));
        }
        for structure in state.structures.iter().filter(|structure| structure.team != self.team) {
            if structure.kind == StructureKind::Core {
                let core = EnemyCore {
                    id: structure.id,
                    owner: structure.owner,
                    center: Point::new(structure.x, structure.y),
                };
                self.enemy_cores.insert(structure.id, core);
            }
        }
        for event in &state.events {
            if let Event::Destroyed { id, .. } = event {
                self.enemy_cores.remove(id);
            }
        }
        let fallen: Vec<u32> =
            state.players.iter().filter(|player| !player.core_alive).map(|player| player.id).collect();
        self.enemy_cores.retain(|_, core| !fallen.contains(&core.owner));
    }

    fn learn(&mut self, runs: &[TerrainRun]) {
        let mut ore_cells = Vec::new();
        for run in runs {
            for (offset, terrain) in run.cells.iter().enumerate() {
                let (i, j) = (run.i as i32 + offset as i32, run.j as i32);
                if self.contains(i, j) {
                    self.terrain[(j * self.side + i) as usize] = Some(*terrain);
                    self.mark_block(i, j, *terrain);
                    if *terrain == Terrain::Ore {
                        ore_cells.push((i, j));
                    }
                }
            }
        }
        for (i, j) in ore_cells {
            self.find_ore_blocks(i, j);
        }
    }

    // Why: 地形不会改变，方块只会从能走变成不能走、从干变成有河；记一个版本号，路程场按版本号决定要不要重算。
    fn mark_block(&mut self, i: i32, j: i32, terrain: Terrain) {
        let block = ((j / BLOCK_CELLS) * self.block_side + i / BLOCK_CELLS) as usize;
        let changed = match terrain {
            Terrain::Wall => std::mem::replace(&mut self.block_open[block], false),
            Terrain::River => !std::mem::replace(&mut self.block_wet[block], true),
            _ => false,
        };
        if changed {
            self.blocks_version += 1;
        }
    }

    fn learn_heights(&mut self, runs: &[HighRun]) {
        for run in runs {
            for i in run.i as i32..(run.i + run.count) as i32 {
                if self.contains(i, run.j as i32) {
                    self.high[(run.j as i32 * self.side + i) as usize] = true;
                }
            }
        }
    }

    // Why: 矿脉要进了视野才在 state.ores 里出现，但开局就探明的地形已经能看出整块矿脉；规则 2.7 和生成器保证矿脉块互不相邻，所以全是矿脉的一个方块就是一整条矿脉。
    fn find_ore_blocks(&mut self, i: i32, j: i32) {
        let size = self.rules.structures[StructureKind::Extractor].size as i32;
        for j0 in j - size + 1..=j {
            for i0 in i - size + 1..=i {
                let full = (j0..j0 + size)
                    .all(|row| (i0..i0 + size).all(|column| self.terrain(column, row) == Some(Terrain::Ore)));
                if full {
                    let center = Point::new((i0 * 2 + size) * CELL / 2, (j0 * 2 + size) * CELL / 2);
                    self.ores.entry((center.y, center.x)).or_insert(None);
                }
            }
        }
    }

    pub fn contains(&self, i: i32, j: i32) -> bool {
        i >= 0 && j >= 0 && i < self.side && j < self.side
    }

    pub fn extent(&self) -> i32 {
        self.side * CELL
    }

    pub fn terrain(&self, i: i32, j: i32) -> Option<Terrain> {
        if self.contains(i, j) { self.terrain[(j * self.side + i) as usize] } else { None }
    }

    pub fn terrain_at(&self, point: Point) -> Option<Terrain> {
        self.terrain(point.x.div_euclid(CELL), point.y.div_euclid(CELL))
    }

    pub fn is_high(&self, i: i32, j: i32) -> bool {
        self.contains(i, j) && self.high[(j * self.side + i) as usize]
    }

    pub fn is_wall(&self, i: i32, j: i32) -> bool {
        self.terrain(i, j) == Some(Terrain::Wall)
    }

    fn footprint(&self, kind: StructureKind, center: Point) -> (i32, i32, i32, i32) {
        let half = self.half(kind);
        let (i0, j0) = ((center.x - half).div_euclid(CELL), (center.y - half).div_euclid(CELL));
        let (i1, j1) = ((center.x + half).div_euclid(CELL), (center.y + half).div_euclid(CELL));
        (i0, j0, i1, j1)
    }

    pub fn footprint_high(&self, kind: StructureKind, center: Point) -> bool {
        let (i0, j0, i1, j1) = self.footprint(kind, center);
        (j0..j1).all(|j| (i0..i1).all(|i| self.is_high(i, j)))
    }

    fn footprint_level(&self, kind: StructureKind, center: Point) -> bool {
        let (i0, j0, i1, j1) = self.footprint(kind, center);
        let first = self.is_high(i0, j0);
        (j0..j1).all(|j| (i0..i1).all(|i| self.is_high(i, j) == first))
    }

    // Why: 规则 4.1：中心之间的线段经过岩壁内部就连不上；没探明的格子按不是岩壁算。
    pub fn link_clear(&self, a: Point, b: Point) -> bool {
        let point = |p: Point| snw_geometry::grid::Point::new(p.x, p.y);
        !segment_enters(point(a), point(b), |i, j| self.is_wall(i, j))
    }

    pub fn link_limit(&self, kind: StructureKind, center: Point) -> i32 {
        let network = &self.rules.network;
        let high_relay = kind == StructureKind::Relay && self.footprint_high(kind, center);
        (if high_relay { network.high_relay_link_range } else { network.link_range }) as i32
    }

    pub fn explored(&self, point: Point) -> bool {
        self.terrain_at(point).is_some()
    }

    pub fn ores(&self) -> impl Iterator<Item = Ore> + '_ {
        self.ores.iter().map(|((y, x), reserve)| Ore { center: Point::new(*x, *y), reserve: *reserve })
    }

    pub fn is_ore(&self, center: Point) -> bool {
        self.ores.contains_key(&(center.y, center.x))
    }

    pub fn nearest_enemy_core(&self, from: Point) -> Option<EnemyCore> {
        self.enemy_cores.values().copied().min_by_key(|core| (d2(core.center, from), core.id))
    }

    pub fn enemy_core(&self, id: u32) -> Option<EnemyCore> {
        self.enemy_cores.get(&id).copied()
    }

    pub fn half(&self, kind: StructureKind) -> i32 {
        self.rules.structures[kind].half_extent()
    }

    // 枢纽的分值，普通枢纽是 100。
    pub fn worth(&self, hub: Point) -> u32 {
        self.hubs.iter().position(|at| *at == hub).and_then(|index| self.hub_worth.get(index)).copied().unwrap_or(100)
    }

    pub fn wet_block(&self, point: Point) -> bool {
        let size = BLOCK_CELLS * CELL;
        let (i, j) = (point.x.div_euclid(size), point.y.div_euclid(size));
        i >= 0
            && j >= 0
            && i < self.block_side
            && j < self.block_side
            && self.block_wet[(j * self.block_side + i) as usize]
    }

    // 桥架在这里时桥面盖住哪些格子；跨不过河就是 None。
    pub fn deck(&self, center: Point) -> Option<DeckView> {
        let bridges = self.rules.map.bridges?;
        let (i0, j0, i1, j1) = self.footprint(StructureKind::Bridge, center);
        let rect = CellRect { i0, j0, i1: i1 - 1, j1: j1 - 1 };
        let is = |i, j, wanted| self.terrain(i, j) == Some(wanted);
        let deck = snw_geometry::deck::strip(
            rect,
            bridges.deck_width as i32,
            |i, j| is(i, j, Terrain::Plain),
            |i, j| is(i, j, Terrain::River),
        )?;
        let span = |from: i32, to: i32| (to - from + 1) as u32;
        Some(DeckView { i: deck.i0 as u32, j: deck.j0 as u32, w: span(deck.i0, deck.i1), h: span(deck.j0, deck.j1) })
    }

    pub fn fits_terrain(&self, kind: StructureKind, center: Point) -> bool {
        if kind == StructureKind::Bridge {
            return self.footprint_level(kind, center) && self.deck(center).is_some();
        }
        let wanted = self.rules.structures[kind].terrain;
        let (i0, j0, i1, j1) = self.footprint(kind, center);
        let cells_fit = (j0..j1).all(|j| (i0..i1).all(|i| self.terrain(i, j) == Some(wanted)))
            && self.footprint_level(kind, center);
        let block_fits = match wanted {
            Terrain::Ore => self.is_ore(center),
            Terrain::Hub => self.hubs.contains(&center),
            _ => true,
        };
        cells_fit && block_fits
    }

    pub fn map_center(&self) -> Point {
        Point::new(self.extent() / 2, self.extent() / 2)
    }

    // Why: 同队的陪练在同一个决策 tick 往同一处下建造指令时两条都会被拒绝；按选手编号让队友轮流下建造指令，就不会撞在一起。
    pub fn my_build_turn(&self, tick: u32) -> bool {
        let decision = (tick.saturating_sub(1) / self.rules.game.decision_ticks.max(1)) as usize;
        let seat = self.mates.iter().position(|player| *player == self.me).unwrap_or(0);
        decision % self.mates.len().max(1) == seat
    }

    pub fn spawn_radius(&self) -> i32 {
        distance(self.home, self.map_center())
    }

    pub fn clamp(&self, point: Point, margin: i32) -> Point {
        Point::new(point.x.clamp(margin, self.extent() - margin), point.y.clamp(margin, self.extent() - margin))
    }

    pub fn near_friends(&self, point: Point, radius: i32) -> bool {
        self.friends.iter().any(|friend| d2(*friend, point) <= i64::from(radius) * i64::from(radius))
    }
}
