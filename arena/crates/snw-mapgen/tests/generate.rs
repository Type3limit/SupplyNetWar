use std::collections::{BTreeSet, VecDeque};

use snw_geometry::deck::strip;
use snw_geometry::fixed::isqrt;
use snw_geometry::grid::{CELL, Grid, Point};
use snw_geometry::line::segment_enters;
use snw_geometry::passability::{CellRect, Mover, Passability, Tread};
use snw_geometry::route::{UNREACHABLE, path_costs};
use snw_mapgen::{GeneratedMap, Plateau, generate};
use snw_protocol::{Mobility, Rules, StructureKind, Terrain, UnitKind};

// Why: 河宽最多 6 格，浅滩切开以河道点为中心、半径为河宽一半加 1 的圆。
const FORD_REACH: i32 = 4;
// 自然地形里台地边缘向里、向外起伏不超过 3 格；坡道口外清出 6 格通道。
const RIM_SWAY: i32 = 3;
const CORRIDOR: i32 = 6;

fn pack_rules() -> Rules {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../supply-net-war/rules.json");
    Rules::from_json(&std::fs::read_to_string(path).unwrap()).unwrap()
}

// 没有自然地形、没有桥、所有单位都能涉水的规则，旧回放用的就是这一套。
fn former_rules() -> Rules {
    let mut rules = pack_rules();
    let map = &mut rules.map;
    map.natural_terrain = false;
    map.bridges = None;
    map.rival_hub_tolerance_pct = None;
    (map.river_count_min, map.ford_count_min, map.ford_count_max) = (0, 2, 3);
    (map.wall_pct_min, map.wall_pct_max) = (4, 14);
    rules.facilities = None;
    for kind in UnitKind::ALL {
        rules.units[*kind].mobility = None;
    }
    rules
}

fn block_terrain(map: &GeneratedMap, center: Point, size: u32) -> Vec<Terrain> {
    let grid = map.grid();
    let half = size as i32 / 2;
    let (ci, cj) = (center.x / CELL, center.y / CELL);
    let mut cells = Vec::new();
    for j in cj - half..cj + half {
        for i in ci - half..ci + half {
            cells.push(map.terrain[grid.index(i, j)]);
        }
    }
    cells
}

fn within(a: Point, b: Point, cells: i32) -> bool {
    a.d2(b) <= i64::from(cells * CELL) * i64::from(cells * CELL)
}

fn assert_guarantees(rules: &Rules, map: &GeneratedMap, team_sizes: &[u32]) {
    let grid: Grid = map.grid();
    let players: u32 = team_sizes.iter().sum();
    assert_eq!(map.side, rules.side_for(players).unwrap());
    assert_eq!(map.hubs.len() as u32, rules.hub_count(players));
    let radius = rules.map.home_clear_radius as i32;
    let cores = map.cores();
    for core in &cores {
        for (cell, terrain) in map.terrain.iter().enumerate() {
            if within(grid.center(cell), *core, radius) {
                assert!(matches!(terrain, Terrain::Plain | Terrain::Ore), "核心 {core:?} 的出生区有 {terrain:?}");
            }
        }
        let home_ores = map.ores.iter().filter(|ore| within(ore.center, *core, radius)).count();
        assert_eq!(home_ores as u32, rules.map.home_ore_count);
    }
    let outer = map.ores.iter().filter(|ore| cores.iter().all(|core| !within(ore.center, *core, radius))).count();
    assert_eq!(outer as u32, players * rules.map.outer_ore_per_player);
    for ore in &map.ores {
        assert!((rules.map.ore_reserve_min..=rules.map.ore_reserve_max).contains(&ore.reserve));
        let size = rules.structures[StructureKind::Extractor].size;
        assert!(block_terrain(map, ore.center, size).iter().all(|cell| *cell == Terrain::Ore));
    }
    for hub in &map.hubs {
        let size = rules.structures[StructureKind::Hubstation].size;
        assert!(block_terrain(map, *hub, size).iter().all(|cell| *cell == Terrain::Hub));
    }
    let walls: Vec<bool> = map.terrain.iter().map(|cell| *cell == Terrain::Wall).collect();
    let largest = *rules.unit_radii().last().unwrap();
    let pass = Passability::new(grid, &walls, &[largest]);
    let start = grid.index_of(cores[0]).unwrap();
    let costs = path_costs(&pass, 0, start);
    let targets = cores.iter().chain(map.hubs.iter()).chain(map.ores.iter().map(|ore| &ore.center));
    for target in targets {
        assert_ne!(costs[grid.index_of(*target).unwrap()], UNREACHABLE, "{target:?} 走不到");
    }
    let near = i64::from(rules.map.teammate_spawn_min * 1000);
    let far = i64::from(rules.map.teammate_spawn_max * 1000);
    for members in &map.spawn_groups {
        for core in members {
            let nearest = members.iter().filter(|mate| *mate != core).map(|mate| mate.d2(*core)).min();
            if let Some(d2) = nearest {
                assert!((near * near..=far * far).contains(&d2));
            }
        }
    }
}

#[test]
fn duel_maps_keep_every_guarantee_and_give_each_home_the_same_ore() {
    let rules = pack_rules();
    let radius = rules.map.home_clear_radius as i32;
    let mut retries = 0;
    for seed in 0..30_u64 {
        let map = generate(&rules, seed, &[1, 1]).unwrap();
        assert_guarantees(&rules, &map, &[1, 1]);
        let home_reserves: Vec<Vec<u32>> = map
            .cores()
            .iter()
            .map(|core| {
                let mut reserves: Vec<u32> =
                    map.ores.iter().filter(|ore| within(ore.center, *core, radius)).map(|ore| ore.reserve).collect();
                reserves.sort_unstable();
                reserves
            })
            .collect();
        assert_eq!(home_reserves[0], home_reserves[1]);
        retries += map.retries;
    }
    assert!(retries < 30 * 50, "平均每张图重试 {} 次", retries / 30);
}

#[test]
fn same_seed_gives_same_map_and_different_seeds_differ() {
    let rules = pack_rules();
    let first = generate(&rules, 7, &[1, 1]).unwrap();
    assert_eq!(first, generate(&rules, 7, &[1, 1]).unwrap());
    assert_ne!(first.terrain, generate(&rules, 8, &[1, 1]).unwrap().terrain);
}

#[test]
fn every_player_count_and_team_split_generates() {
    let rules = pack_rules();
    let splits: [&[u32]; 9] =
        [&[1, 1, 1], &[1, 1, 1, 1], &[2, 2], &[1, 2], &[1, 1, 1, 1, 1], &[2, 2, 2], &[3, 3], &[4, 4], &[1; 8]];
    for team_sizes in splits {
        for seed in 0..2_u64 {
            let map = generate(&rules, seed, team_sizes)
                .unwrap_or_else(|error| panic!("{team_sizes:?} 种子 {seed}：{error}"));
            assert_guarantees(&rules, &map, team_sizes);
            assert!(map.retries < 60, "{team_sizes:?} 种子 {seed} 重试 {} 次", map.retries);
        }
    }
}

// 从地图中心往外 20 格起，两家的分界线上有百分之几的位置，两侧 24 格以内横着山。
fn frontier_cover(map: &GeneratedMap) -> usize {
    let grid = map.grid();
    let cores = map.cores();
    let away = (i64::from(cores[1].x - cores[0].x), i64::from(cores[1].y - cores[0].y));
    let long = isqrt(away.0 * away.0 + away.1 * away.1);
    let middle = grid.side / 2;
    let (mut line, mut walled) = (BTreeSet::new(), BTreeSet::new());
    for (cell, terrain) in map.terrain.iter().enumerate() {
        let (i, j) = grid.cell(cell);
        let (x, y) = (i64::from(i - middle), i64::from(j - middle));
        let forward = (x * away.1 - y * away.0) / long;
        let aside = (x * away.0 + y * away.1) / long;
        if forward.abs() >= 20 && aside == 0 {
            line.insert(forward);
        }
        if *terrain == Terrain::Wall && aside.abs() <= 24 {
            walled.insert(forward);
        }
    }
    100 * line.intersection(&walled).count() / line.len()
}

// 山多的图河也多，山横在两家之间；山少的图相反。
#[test]
fn rugged_maps_bar_the_frontier_and_carry_more_rivers_than_open_ones() {
    let rules = pack_rules();
    let (fewest, most) = (rules.map.river_count_min, rules.map.river_count_max);
    let mut covers = [Vec::new(), Vec::new()];
    for seed in 0..40_u64 {
        let map = generate(&rules, seed, &[1, 1]).unwrap();
        let open = map.style.is_open(&rules);
        let twice = 2 * map.style.rivers;
        assert!(if open { twice <= fewest + most } else { twice >= fewest + most }, "种子 {seed}：{:?}", map.style);
        covers[usize::from(open)].push(frontier_cover(&map));
    }
    let [rugged, open] = covers;
    assert!(rugged.iter().all(|cover| *cover >= 70), "山多的图：{rugged:?}");
    assert!(open.iter().sum::<usize>() < 50 * open.len(), "山少的图：{open:?}");
}

#[test]
fn style_labels_cover_every_bucket() {
    let rules = pack_rules();
    let mut labels = std::collections::BTreeSet::new();
    for seed in 0..80_u64 {
        labels.insert(generate(&rules, seed, &[1, 1]).unwrap().style.label(&rules));
    }
    assert_eq!(labels.len(), 8, "{labels:?}");
}

// 格子中心相对格点 c 的坐标，按半格计。
fn offset(cell: (i32, i32), center: (i32, i32)) -> (i64, i64) {
    (i64::from(2 * cell.0 + 1 - 2 * center.0), i64::from(2 * cell.1 + 1 - 2 * center.1))
}

fn check_plateau(rules: &Rules, map: &GeneratedMap, plateau: &Plateau) -> usize {
    let map_rules = &rules.map;
    let grid = map.grid();
    let (r, w, h) = (plateau.radius, map_rules.cliff_width as i32, i64::from(map_rules.ramp_width));
    assert!((map_rules.plateau_radius_min as i32..=map_rules.plateau_radius_max as i32).contains(&r));
    assert!((map_rules.ramp_count_min as usize..=map_rules.ramp_count_max as usize).contains(&plateau.ramps.len()));
    let center = plateau.center;
    assert!(map.hubs.contains(&Point::new(center.0 * CELL, center.1 * CELL)), "台地中央是枢纽");
    let core = map.cores()[plateau.spawn];
    let (dx, dy) = (core.x / CELL - center.0, core.y / CELL - center.1);
    let toward = if dx.abs() >= dy.abs() { (dx.signum(), 0) } else { (0, dy.signum()) };
    assert_eq!(plateau.ramps[0], toward, "第一个坡道朝向出生点");
    if let [first, second] = plateau.ramps[..] {
        assert_eq!(second, (-first.0, -first.1));
    }
    let on_ramp = |rel: (i64, i64)| {
        plateau.ramps.iter().any(|(ui, uj)| {
            let along = rel.0 * i64::from(*ui) + rel.1 * i64::from(*uj);
            let across = (rel.0 * i64::from(*uj) - rel.1 * i64::from(*ui)).abs();
            along > 0 && across <= h
        })
    };
    let (inner, outer) = (4 * i64::from(r * r), 4 * i64::from((r + w) * (r + w)));
    let mut gaps = 0;
    for j in center.1 - r - w - 1..=center.1 + r + w {
        for i in center.0 - r - w - 1..=center.0 + r + w {
            let rel = offset((i, j), center);
            let d2 = rel.0 * rel.0 + rel.1 * rel.1;
            let cell = grid.index(i, j);
            if d2 <= inner {
                assert!(map.high[cell], "({i}, {j}) 在台地上");
                assert!(matches!(map.terrain[cell], Terrain::Plain | Terrain::Hub), "({i}, {j}) 台地上没有岩壁");
            } else if d2 <= outer {
                assert!(!map.high[cell]);
                let expected = if on_ramp(rel) { Terrain::Plain } else { Terrain::Wall };
                assert_eq!(map.terrain[cell], expected, "({i}, {j}) 岩壁圈和坡道");
                assert_eq!(
                    map.ramp_cells.binary_search(&cell).is_ok(),
                    expected == Terrain::Plain,
                    "({i}, {j}) 记成坡道格"
                );
                gaps += usize::from(expected == Terrain::Plain);
            }
        }
    }
    assert!(gaps > 0);
    gaps
}

fn relay_links_reach_everything(rules: &Rules, map: &GeneratedMap) {
    let grid = map.grid();
    let link = i64::from(rules.network.link_range);
    let wall = |i: i32, j: i32| grid.contains(i, j) && map.terrain[grid.index(i, j)] == Terrain::Wall;
    let sees = |a: Point, b: Point| a.d2(b) <= link * link && !segment_enters(a, b, wall);
    let half = rules.structures[StructureKind::Relay].size as i32 / 2;
    let core_half = rules.structures[StructureKind::Core].size as i32 / 2;
    let cores = map.cores();
    let in_core = |i: i32, j: i32| {
        cores.iter().any(|core| {
            let (ci, cj) = (core.x / CELL, core.y / CELL);
            (ci - core_half..ci + core_half).contains(&i) && (cj - core_half..cj + core_half).contains(&j)
        })
    };
    let fits = |(a, b): (i32, i32)| {
        let cells: Vec<usize> = (b - half..b + half)
            .flat_map(|j| (a - half..a + half).map(move |i| (i, j)))
            .filter(|(i, j)| grid.contains(*i, *j) && !in_core(*i, *j))
            .filter(|(i, j)| map.terrain[grid.index(*i, *j)] == Terrain::Plain)
            .map(|(i, j)| grid.index(i, j))
            .collect();
        cells.len() == (4 * half * half) as usize && cells.iter().all(|cell| map.high[*cell] == map.high[cells[0]])
    };
    let lattice = (0..=map.side as i32 / 4).flat_map(|b| (0..=map.side as i32 / 4).map(move |a| (4 * a, 4 * b)));
    let mouths = map.plateaus.iter().flat_map(|plateau| plateau.ramp_mouths());
    let mut nodes: Vec<(i32, i32)> = lattice.chain(mouths).filter(|node| fits(*node)).collect();
    nodes.sort_unstable();
    nodes.dedup();
    let points: Vec<Point> = nodes.iter().map(|(a, b)| Point::new(a * CELL, b * CELL)).collect();
    let origin = cores[0];
    let mut reached: Vec<bool> = points.iter().map(|point| sees(origin, *point)).collect();
    let mut queue: VecDeque<usize> = (0..points.len()).filter(|index| reached[*index]).collect();
    while let Some(index) = queue.pop_front() {
        for next in 0..points.len() {
            if !reached[next] && sees(points[index], points[next]) {
                reached[next] = true;
                queue.push_back(next);
            }
        }
    }
    let targets = cores.iter().chain(map.hubs.iter()).chain(map.ores.iter().map(|ore| &ore.center));
    for target in targets {
        let linked =
            sees(origin, *target) || (0..points.len()).any(|index| reached[index] && sees(*target, points[index]));
        assert!(linked, "{target:?} 连不到第一个核心");
    }
}

fn assert_terrain_guarantees(rules: &Rules, map: &GeneratedMap) {
    let players = map.cores().len() as u32;
    assert_eq!(map.plateaus.len() as u32, players * rules.map.high_hubs_per_player);
    let gaps: usize = map.plateaus.iter().map(|plateau| check_plateau(rules, map, plateau)).sum();
    assert_eq!(map.ramp_cells.len(), gaps, "坡道格只记岩壁圈上的缺口");
    let grid = map.grid();
    for (cell, high) in map.high.iter().enumerate() {
        let (i, j) = grid.cell(cell);
        let on_plateau = map.plateaus.iter().any(|plateau| {
            let rel = offset((i, j), plateau.center);
            rel.0 * rel.0 + rel.1 * rel.1 <= 4 * i64::from(plateau.radius * plateau.radius)
        });
        assert_eq!(*high, on_plateau, "({i}, {j}) 高地只出现在台地上");
    }
    check_fords(rules, map);
    relay_links_reach_everything(rules, map);
}

fn check_fords(rules: &Rules, map: &GeneratedMap) {
    let grid = map.grid();
    assert_eq!(map.fords.len() as u32, map.style.rivers);
    // 架不了桥的河段改开浅滩，所以浅滩最多能多出桥的数目；有桥的大地图把两样按倍数加。
    let (spare, stretch) = rules.map.bridges.map_or((0, 1), |b| (b.per_river_max, map.side.div_ceil(256)));
    let range = (rules.map.ford_count_min * stretch) as usize..=((rules.map.ford_count_max + spare) * stretch) as usize;
    for fords in &map.fords {
        assert!(range.contains(&fords.len()));
        for (ci, cj) in fords {
            for j in cj - 2..=cj + 2 {
                for i in ci - 2..=ci + 2 {
                    let near = (i - ci) * (i - ci) + (j - cj) * (j - cj) <= 4;
                    if near && grid.contains(i, j) {
                        assert_ne!(map.terrain[grid.index(i, j)], Terrain::River, "浅滩 ({ci}, {cj}) 附近没有河谷");
                    }
                }
            }
            assert!(map.ford_cells.binary_search(&grid.index(*ci, *cj)).is_ok(), "浅滩 ({ci}, {cj}) 的中心记成浅滩格");
        }
    }
    let centers: Vec<(i32, i32)> = map.fords.iter().flatten().copied().collect();
    for cell in &map.ford_cells {
        let (i, j) = grid.cell(*cell);
        assert!(map.terrain[*cell] == Terrain::Plain && !map.high[*cell], "浅滩格 ({i}, {j}) 是低地平地");
        let near = centers.iter().any(|(ci, cj)| (i - ci) * (i - ci) + (j - cj) * (j - cj) <= FORD_REACH * FORD_REACH);
        assert!(near, "浅滩格 ({i}, {j}) 在某处浅滩的范围里");
    }
}

// 自然地形的台地边缘有起伏，旁边的山和断崖连成一体，量不出一圈一圈的形状；这里只查对局靠得住的几条。
fn check_natural_plateau(rules: &Rules, map: &GeneratedMap, plateau: &Plateau) {
    let grid = map.grid();
    let (r, w, h) = (plateau.radius, rules.map.cliff_width as i32, i64::from(rules.map.ramp_width));
    let center = plateau.center;
    let core = i64::from(2 * (r - RIM_SWAY));
    let reach = r + w + CORRIDOR;
    for j in center.1 - reach..center.1 + reach {
        for i in center.0 - reach..center.0 + reach {
            let rel = offset((i, j), center);
            let cell = grid.index(i, j);
            if rel.0 * rel.0 + rel.1 * rel.1 <= core * core {
                assert!(map.high[cell], "({i}, {j}) 在台地上");
            }
            for (ui, uj) in &plateau.ramps {
                let along = rel.0 * i64::from(*ui) + rel.1 * i64::from(*uj);
                let across = (rel.0 * i64::from(*uj) - rel.1 * i64::from(*ui)).abs();
                if along > 0 && across <= h {
                    assert_ne!(map.terrain[cell], Terrain::Wall, "({i}, {j}) 从台地中央到坡道口外都走得通");
                }
            }
        }
    }
}

// 斜对角相接、两旁都是岩壁的两格之间走不过去，只看上下左右。
fn check_natural_cliffs(map: &GeneratedMap) {
    let grid = map.grid();
    for cell in (0..map.high.len()).filter(|cell| map.high[*cell]) {
        assert!(matches!(map.terrain[cell], Terrain::Plain | Terrain::Hub), "{:?} 台地上没有岩壁", grid.cell(cell));
        for near in neighbors(grid, cell, 1).filter(|near| !map.high[*near]) {
            let ramp = map.ramp_cells.binary_search(&near).is_ok();
            assert!(ramp || map.terrain[near] == Terrain::Wall, "{:?} 不经过坡道就能上台地", grid.cell(near));
        }
    }
}

// steps 为 1 时只取上下左右，为 2 时连斜角一起取。
fn neighbors(grid: Grid, cell: usize, steps: i32) -> impl Iterator<Item = usize> {
    let (i, j) = grid.cell(cell);
    let around = (-1..=1).flat_map(|dj: i32| (-1..=1).map(move |di: i32| (di, dj)));
    around
        .filter(move |(di, dj)| (1..=steps).contains(&(di.abs() + dj.abs())) && grid.contains(i + di, j + dj))
        .map(move |(di, dj)| grid.index(i + di, j + dj))
}

// 每条连着的河至少通到地图的两条边。
fn check_natural_rivers(map: &GeneratedMap) {
    let grid = map.grid();
    let last = grid.side - 1;
    let wet = |cell: usize| map.terrain[cell] == Terrain::River || map.ford_cells.binary_search(&cell).is_ok();
    let mut seen = vec![false; map.terrain.len()];
    for start in 0..map.terrain.len() {
        if seen[start] || !wet(start) {
            continue;
        }
        seen[start] = true;
        let mut edges = BTreeSet::new();
        let mut queue = VecDeque::from([start]);
        while let Some(cell) = queue.pop_front() {
            let (i, j) = grid.cell(cell);
            let sides = [(i == 0, "西"), (i == last, "东"), (j == 0, "北"), (j == last, "南")];
            edges.extend(sides.into_iter().filter(|(on, _)| *on).map(|(_, side)| side));
            for near in neighbors(grid, cell, 2) {
                if !seen[near] && wet(near) {
                    seen[near] = true;
                    queue.push_back(near);
                }
            }
        }
        assert!(edges.len() >= 2, "{:?} 起的河只通到 {edges:?}", grid.cell(start));
    }
}

// 桥跨得过河、桥头走得通；桥全塌了，车辆照样能从浅滩走到每座核心、枢纽和晶矿。
fn check_bridges(rules: &Rules, map: &GeneratedMap) {
    let grid = map.grid();
    let bridges = rules.map.bridges.unwrap();
    let crossings = map.bridges.len() + map.fords.iter().map(Vec::len).sum::<usize>();
    let rivers = map.style.rivers;
    let stretch = map.side.div_ceil(256);
    let fewest = rivers * stretch * (bridges.per_river_min + rules.map.ford_count_min);
    let most = rivers * stretch * (bridges.per_river_max + rules.map.ford_count_max);
    assert!((fewest..=most).contains(&(crossings as u32)), "{rivers} 条河有 {crossings} 处过河的地方");
    let cells = |wanted: Terrain| -> Vec<bool> { map.terrain.iter().map(|terrain| *terrain == wanted).collect() };
    let widest = UnitKind::ALL.iter().map(|kind| &rules.units[*kind]);
    let radius = widest.filter(|s| s.mobility == Some(Mobility::Vehicle)).map(|s| s.radius).max().unwrap();
    let vehicle = Mover { radius, tread: Tread::Dry };
    let mut pass = Passability::new(grid, &cells(Terrain::Wall), &[vehicle]).with_rivers(&cells(Terrain::River), 200);
    let players = map.cores().len() as u32;
    let wanted = rules.facilities.unwrap();
    assert_eq!(map.facilities.len() as u32, players * (wanted.plants_per_player + wanted.radars_per_player));
    for (kind, at) in &map.facilities {
        let half = rules.structures[*kind].half_extent() / CELL;
        let (i, j) = (at.x / CELL, at.y / CELL);
        let rect = CellRect { i0: i - half, j0: j - half, i1: i + half - 1, j1: j + half - 1 };
        for (i, j) in rect.grown(1).cells() {
            let cell = grid.index(i, j);
            assert!(map.terrain[cell] == Terrain::Plain && !map.high[cell], "{kind:?} ({i}, {j}) 放在低地平地上");
        }
        pass.set_footprint(rect, true);
    }
    let start = grid.index_of(map.cores()[0]).unwrap();
    let costs = path_costs(&pass, 0, start);
    let targets = map.cores().into_iter().chain(map.hubs.iter().copied()).chain(map.ores.iter().map(|ore| ore.center));
    for target in targets {
        assert_ne!(costs[grid.index_of(target).unwrap()], UNREACHABLE, "没有桥时车辆走不到 {target:?}");
    }
    let at = |i: i32, j: i32, wanted: Terrain| grid.contains(i, j) && map.terrain[grid.index(i, j)] == wanted;
    let half = rules.structures[StructureKind::Bridge].half_extent() / CELL;
    for bridge in &map.bridges {
        let (i, j) = (bridge.x / CELL, bridge.y / CELL);
        let rect = CellRect { i0: i - half, j0: j - half, i1: i + half - 1, j1: j + half - 1 };
        let land = |i, j| at(i, j, Terrain::Plain) && !map.high[grid.index(i, j)];
        let deck = strip(rect, bridges.deck_width as i32, land, |i, j| at(i, j, Terrain::River));
        pass.set_deck(deck.unwrap_or_else(|| panic!("{bridge:?} 没有跨过河")), true);
    }
    let shorter = path_costs(&pass, 0, start);
    for bridge in &map.bridges {
        let cell = grid.index_of(*bridge).unwrap();
        assert_ne!(shorter[cell], UNREACHABLE, "车辆上不了桥 {bridge:?}");
    }
}

#[test]
fn natural_plateaus_open_only_at_their_ramps_and_rivers_cross_the_map() {
    let rules = pack_rules();
    let duels = (0..24_u64).map(|seed| (seed, &[1, 1][..]));
    for (seed, team_sizes) in duels.chain([(3, &[2, 2][..]), (3, &[1, 1, 1]), (1, &[4, 4])]) {
        let map = generate(&rules, seed, team_sizes).unwrap();
        assert_eq!(map.plateaus.len() as u32, map.cores().len() as u32 * rules.map.high_hubs_per_player);
        for plateau in &map.plateaus {
            check_natural_plateau(&rules, &map, plateau);
        }
        check_natural_cliffs(&map);
        check_natural_rivers(&map);
        check_fords(&rules, &map);
        check_bridges(&rules, &map);
        if seed < 4 && map.side < 300 {
            relay_links_reach_everything(&rules, &map);
        }
    }
}

// Why: 回放只存种子和规则，播放旧回放要一格不差地重新生成当时的地图；这两个值由 draft.10 的引擎打印的地图算出。
#[test]
fn former_rules_still_give_the_former_maps() {
    let rules = former_rules();
    for (seed, team_sizes, expected) in [(7, [1, 1], 0xd99e_5c70_54ac_aa4a), (3, [2, 2], 0x79f8_13c4_11f5_9b14)] {
        let rows = generate(&rules, seed, &team_sizes).unwrap().rows().concat();
        let sum = rows
            .bytes()
            .fold(0xcbf2_9ce4_8422_2325, |sum: u64, byte| (sum ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3));
        assert_eq!(sum, expected, "种子 {seed}，分队 {team_sizes:?}");
    }
}

#[test]
fn plateaus_ramps_fords_and_wall_aware_links_follow_the_generator() {
    let rules = former_rules();
    let mut rivers = 0;
    for seed in 0..12_u64 {
        let map = generate(&rules, seed, &[1, 1]).unwrap();
        assert_terrain_guarantees(&rules, &map);
        rivers += map.style.rivers;
    }
    assert!(rivers > 0, "抽到的地图里有河谷");
    for team_sizes in [&[2, 2][..], &[1, 1, 1]] {
        let map = generate(&rules, 3, team_sizes).unwrap();
        assert_terrain_guarantees(&rules, &map);
    }
}

#[test]
#[ignore = "诊断用：打印各种分队下每一步被拒绝的次数"]
fn print_rejection_counts() {
    let rules = pack_rules();
    let splits: [&[u32]; 10] =
        [&[1, 1], &[1, 1, 1], &[1, 1, 1, 1], &[2, 2], &[1, 2], &[1, 1, 1, 1, 1], &[2, 2, 2], &[3, 3], &[4, 4], &[1; 8]];
    for team_sizes in splits {
        println!("{team_sizes:?}: {:?}", snw_mapgen::rejections(&rules, 1, team_sizes, 100));
    }
}

#[test]
#[ignore = "诊断用：打印各种人数下生成一张图的耗时和重试次数"]
#[allow(clippy::disallowed_types)]
fn print_generation_cost() {
    let rules = pack_rules();
    let splits: [&[u32]; 6] = [&[1, 1], &[1, 1, 1, 1], &[2, 2], &[1, 1, 1, 1, 1], &[4, 4], &[1; 8]];
    for team_sizes in splits {
        let started = std::time::Instant::now();
        let retries: Vec<u32> = (0..8_u64).map(|seed| generate(&rules, seed, team_sizes).unwrap().retries).collect();
        println!("{team_sizes:?}: 平均 {:?}/张，重试 {retries:?}", started.elapsed() / 8);
    }
}
