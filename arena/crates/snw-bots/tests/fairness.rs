use std::fs;
use std::path::PathBuf;

use snw_bots::geometry::{cells, snap};
use snw_bots::kernel::travel::Field;
use snw_bots::memory::MapMemory;
use snw_protocol::{InitMsg, Point, Terrain, TerrainRun};

const WALL_CELLS: u32 = 22;

// 空地图上只有一堵横着的墙，(i, j) 是它西北角那一格；墙厚两格。
fn memory(home: Point, i: u32, j: u32) -> MapMemory {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supply-net-war/examples/init.json");
    let text = fs::read_to_string(&path).unwrap_or_else(|error| panic!("读不到 {}：{error}", path.display()));
    let mut init: InitMsg = serde_json::from_str(&text).expect("示例能读出来");
    for core in &mut init.cores {
        (core.x, core.y) = (home.x, home.y);
    }
    let cells = vec![Terrain::Wall; WALL_CELLS as usize];
    init.map.terrain = [j, j + 1].map(|j| TerrainRun { i, j, cells: cells.clone() }).into();
    init.map.high.clear();
    MapMemory::from_init(&init)
}

// Why: 路程一样时、点落在格子边上时都要挑一个，挑法只看编号的话，西北一方的塔偏向家里，东南一方的偏向前线。
#[test]
fn both_sides_of_the_map_pick_mirrored_sites() {
    let home = Point::new(57_000, 199_000);
    let near = memory(home, 46, 160);
    let side = near.side as u32;
    let turned = |p: Point| Point::new(near.side * 1000 - p.x, near.side * 1000 - p.y);
    let far = memory(turned(home), side - 46 - WALL_CELLS, side - 160 - 2);
    // 第一个目标在墙的正后方，从两头绕过去一样远。
    for target in [(57_000, 120_000), (128_000, 128_000), (90_000, 60_000), (150_500, 201_000), (30_000, 172_000)] {
        let target = Point::new(target.0, target.1);
        let there = Field::toward(&near, target, &[home]);
        let back = Field::toward(&far, turned(target), &[turned(home)]);
        for length in 1..160 {
            let site = there.descend(home, cells(length)).expect("绕过墙哪里都走得到");
            assert_eq!(back.descend(turned(home), cells(length)), Some(turned(site)), "去 {target:?} 走 {length} 格");
        }
    }
    for point in [(80_500, 90_500), (80_000, 90_499), (57_500, 210_500)] {
        let point = Point::new(point.0, point.1);
        assert_eq!(snap(turned(point), turned(home)), turned(snap(point, home)), "{point:?} 取整");
    }
}
