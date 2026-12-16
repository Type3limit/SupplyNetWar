use std::collections::VecDeque;

use snw_geometry::grid::{CELL, Grid, Point};
use snw_geometry::line::segment_enters;
use snw_geometry::passability::Passability;
use snw_geometry::route::{UNREACHABLE, path_costs};
use snw_mapgen::{GeneratedMap, Plateau, generate};
use snw_protocol::{Rules, StructureKind, Terrain};

// Why: 河宽最多 6 格，浅滩切开以河道点为中心、半径为河宽一半加 1 的圆。
const FORD_REACH: i32 = 4;

fn pack_rules() -> Rules {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../supply-net-war/rules.json");
    Rules::from_json(&std::fs::read_to_string(path).unwrap()).unwrap()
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
        }
    }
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
    assert_eq!(map.fords.len() as u32, map.style.rivers);
    for fords in &map.fords {
        assert!((rules.map.ford_count_min as usize..=rules.map.ford_count_max as usize).contains(&fords.len()));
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
    relay_links_reach_everything(rules, map);
}

#[test]
fn plateaus_ramps_fords_and_wall_aware_links_follow_the_generator() {
    let rules = pack_rules();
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
