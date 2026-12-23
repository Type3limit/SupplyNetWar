use snw_geometry::body::{Body, edge_within, overlaps};
use snw_geometry::deck::strip;
use snw_geometry::grid::{Grid, Point, cell_center};
use snw_geometry::line::{segment_clear, segment_enters, segment_walkable};
use snw_geometry::passability::{CellRect, Mover, Passability, Tread, river_weight};
use snw_geometry::perimeter::Perimeter;
use snw_geometry::route::{
    FlowField, Route, Router, Search, UNREACHABLE, goal_cell, path_costs, start_cell, step_allowed, step_mask,
};
use snw_geometry::sight::Sightlines;
use snw_geometry::slide::{slide, touches_blocked};
use snw_geometry::spatial::{Entry, SpatialHash};
use snw_geometry::steer::next_waypoint;
use snw_geometry::{isqrt, scale_away_from_zero, scale_toward_zero};

fn open_map(side: i32, walls: &[(i32, i32)]) -> Passability {
    let grid = Grid::new(side);
    let mut cells = vec![false; grid.cells()];
    for (i, j) in walls {
        cells[grid.index(*i, *j)] = true;
    }
    Passability::new(grid, &cells, &[750, 1000])
}

fn route_cost(grid: Grid, cells: &[u32]) -> u32 {
    cells
        .windows(2)
        .map(|pair| {
            let (a, b) = (grid.cell(pair[0] as usize), grid.cell(pair[1] as usize));
            if a.0 != b.0 && a.1 != b.1 { 1414 } else { 1000 }
        })
        .sum()
}

#[test]
fn integer_square_root_is_the_floor() {
    for value in (0..200_000_i64).chain([i64::from(u32::MAX), (1 << 62) - 1, 1 << 62]) {
        let root = isqrt(value);
        assert!(root * root <= value && (root + 1) * (root + 1) > value, "{value}");
    }
}

#[test]
fn scaling_stays_within_the_requested_length_and_push_rounds_outward() {
    for (dx, dy) in [(3, 4), (-7, 2), (1000, -1), (-1, -1), (12_345, 678)] {
        let (x, y) = scale_toward_zero(dx, dy, 300);
        assert!(i64::from(x) * i64::from(x) + i64::from(y) * i64::from(y) <= 300 * 300);
        let (x, y) = scale_away_from_zero(dx, dy, 301);
        assert!(i64::from(x) * i64::from(x) + i64::from(y) * i64::from(y) >= 301 * 301);
    }
    assert_eq!(scale_toward_zero(0, 0, 500), (0, 0));
}

#[test]
fn edge_distance_counts_footprints_and_radii() {
    let core = Body::square(Point::new(10_000, 10_000), 4_000);
    let unit = Body::circle(Point::new(10_000, 20_750), 750);
    assert!(edge_within(core, unit, 6_000));
    assert!(!edge_within(core, unit, 5_999));
    assert!(overlaps(Body::circle(Point::new(0, 0), 750), Body::circle(Point::new(1_499, 0), 750)));
    assert!(!overlaps(Body::circle(Point::new(0, 0), 750), Body::circle(Point::new(1_500, 0), 750)));
}

#[test]
fn passability_keeps_clearance_and_updates_incrementally() {
    let mut pass = open_map(20, &[(10, 10)]);
    for (i, j) in [(9, 9), (10, 9), (11, 11), (9, 11)] {
        assert!(!pass.passable(0, i, j));
    }
    assert!(pass.passable(0, 8, 10));
    assert!(!pass.passable(0, 0, 5), "地图边缘外的一圈算阻挡");
    let rect = CellRect { i0: 3, j0: 3, i1: 4, j1: 4 };
    let version = pass.version();
    pass.set_footprint(rect, true);
    assert_eq!(pass.version(), version + 1);
    assert!(!pass.passable(0, 5, 5));
    assert!(pass.was_newly_blocked(0, pass.grid().index(5, 5)));
    pass.clear_newly_blocked();
    pass.set_footprint(rect, false);
    let rebuilt = open_map(20, &[(10, 10)]);
    for index in 0..pass.grid().cells() {
        assert_eq!(pass.passable_index(1, index), rebuilt.passable_index(1, index));
    }
}

#[test]
fn line_of_passage_counts_corner_touches() {
    let pass = open_map(30, &[(15, 15)]);
    assert!(!segment_clear(&pass, 0, cell_center(10, 10), cell_center(20, 20)));
    assert!(segment_clear(&pass, 0, cell_center(5, 5), cell_center(25, 5)));
    assert!(segment_clear(&pass, 0, cell_center(5, 20), cell_center(25, 20)));
    assert!(!segment_clear(&pass, 0, Point::new(12_000, 18_000), Point::new(18_000, 12_000)));
}

#[test]
fn astar_prefers_cheapest_path_without_corner_cutting() {
    let wall: Vec<(i32, i32)> = (0..16).map(|j| (10, j)).collect();
    let pass = open_map(24, &wall);
    let grid = pass.grid();
    let mut search = Search::new(grid);
    let start = grid.index(3, 10);
    let goal = grid.index(17, 10);
    let route = search.route(&pass, 1, start, goal, grid.center(goal));
    assert!(route.reached_goal);
    assert!(route.cells.iter().any(|cell| grid.cell(*cell as usize) == (10, 17)));
    assert_eq!(route.cells.first(), Some(&(start as u32)));
    assert_eq!(route.cells.last(), Some(&(goal as u32)));
    for pair in route.cells.windows(2) {
        let (a, b) = (grid.cell(pair[0] as usize), grid.cell(pair[1] as usize));
        assert!(pass.passable(1, b.0, b.1));
        if a.0 != b.0 && a.1 != b.1 {
            assert!(pass.passable(1, b.0, a.1) && pass.passable(1, a.0, b.1));
        }
    }
    let again = search.route(&pass, 1, start, goal, grid.center(goal));
    assert_eq!(route, again);
}

#[test]
fn unreachable_goal_falls_back_to_nearest_explored_cell() {
    let mut walls = Vec::new();
    for k in 0..20 {
        walls.push((10, k));
    }
    let pass = open_map(20, &walls);
    let grid = pass.grid();
    let mut search = Search::new(grid);
    let start = grid.index(3, 3);
    let target = cell_center(15, 8);
    let goal = goal_cell(&pass, 1, target).unwrap();
    let route = search.route(&pass, 1, start, goal, target);
    assert!(!route.reached_goal);
    assert_eq!(grid.cell(*route.cells.last().unwrap() as usize), (8, 8));
}

#[test]
fn start_and_goal_cells_pick_the_nearest_passable_cell() {
    let pass = open_map(20, &[(10, 10)]);
    let grid = pass.grid();
    assert_eq!(goal_cell(&pass, 0, cell_center(10, 10)).map(|cell| grid.cell(cell)), Some((10, 8)));
    assert_eq!(start_cell(&pass, 0, Point::new(9_100, 10_500)).map(|cell| grid.cell(cell)), Some((8, 10)));
}

#[test]
fn flow_field_matches_astar_costs_and_resumes_identically() {
    let walls: Vec<(i32, i32)> =
        (0..40).filter(|j| *j != 20).map(|j| (20, j)).chain((5..35).map(|i| (i, 30))).collect();
    let pass = open_map(48, &walls);
    let grid = pass.grid();
    let goal = grid.index(40, 40);
    let starts: Vec<u32> = [(2, 2), (5, 10), (10, 25), (15, 15), (3, 40), (8, 8), (12, 36), (17, 5)]
        .iter()
        .map(|(i, j)| grid.index(*i, *j) as u32)
        .collect();
    let mut once = FlowField::new(&pass, 1, goal);
    once.settle(&pass, &starts);
    let mut resumed = FlowField::new(&pass, 1, goal);
    resumed.settle(&pass, &starts[..3]);
    resumed.settle(&pass, &starts);
    let mut search = Search::new(grid);
    for start in &starts {
        let from_field = once.path_from(*start as usize).unwrap();
        assert_eq!(from_field, resumed.path_from(*start as usize).unwrap());
        assert_eq!(once.rank(*start as usize), resumed.rank(*start as usize), "分几次搜时出队序号不变");
        let astar = search.route(&pass, 1, *start as usize, goal, grid.center(goal));
        assert_eq!(route_cost(grid, &from_field), route_cost(grid, &astar.cells));
        assert_eq!(once.cost(*start as usize), Some(route_cost(grid, &astar.cells)));
    }
    let mut router = Router::new(grid);
    let first = router.route_group(&pass, 1, &starts, goal, grid.center(goal));
    let cached = router.route_group(&pass, 1, &starts, goal, grid.center(goal));
    assert_eq!(first, cached, "缓存命中时路线和工作量都和第一次相同");
    let farthest = starts.iter().filter_map(|start| once.rank(*start as usize)).max().unwrap();
    assert_eq!(first.work, u64::from(farthest) + 1);
}

struct Lcg(u64);

impl Lcg {
    fn below(&mut self, bound: u32) -> i32 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 33) % u64::from(bound)) as i32
    }
}

fn walled_map(side: i32, rng: &mut Lcg) -> Passability {
    let mut walls = Vec::new();
    for _ in 0..side / 4 {
        let (ci, cj, radius) = (rng.below(side as u32), rng.below(side as u32), 1 + rng.below(3));
        for j in cj - radius..=cj + radius {
            for i in ci - radius..=ci + radius {
                walls.push((i, j));
            }
        }
    }
    for _ in 0..2 {
        let (i0, j0, size) = (rng.below(side as u32 - 12), rng.below(side as u32 - 12), 7 + rng.below(5));
        for k in 0..=size {
            walls.extend([(i0 + k, j0), (i0 + k, j0 + size), (i0, j0 + k), (i0 + size, j0 + k)]);
        }
    }
    walls.retain(|(i, j)| (0..side).contains(i) && (0..side).contains(j));
    open_map(side, &walls)
}

fn random_point(side: i32, rng: &mut Lcg) -> Point {
    Point::new(rng.below((side * 1000) as u32), rng.below((side * 1000) as u32))
}

fn reference_group(pass: &Passability, class: usize, starts: &[u32], goal: usize, target: Point) -> Vec<Route> {
    let mut search = Search::new(pass.grid());
    let mut field = FlowField::new(pass, class, goal);
    field.settle(pass, starts);
    starts
        .iter()
        .map(|start| match field.path_from(*start as usize) {
            Some(cells) => Route { cells, reached_goal: true },
            None => search.route(pass, class, *start as usize, goal, target),
        })
        .collect()
}

#[test]
fn step_mask_matches_step_allowed_in_every_direction() {
    const DIRECTIONS: [(i32, i32); 8] = [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)];
    let mut rng = Lcg(11);
    let pass = walled_map(40, &mut rng);
    for class in 0..2 {
        for j in 0..40 {
            for i in 0..40 {
                let mask = step_mask(&pass, class, i, j);
                for (bit, (di, dj)) in DIRECTIONS.into_iter().enumerate() {
                    assert_eq!(
                        mask >> bit & 1 == 1,
                        step_allowed(&pass, class, i, j, di, dj),
                        "({i}, {j}) 往 ({di}, {dj})"
                    );
                }
            }
        }
    }
}

#[test]
fn router_matches_the_reference_search_around_enclosed_areas() {
    let mut rng = Lcg(7);
    let mut unreachable = 0;
    let mut stranded_in_groups = 0;
    for _ in 0..8 {
        let side = 40;
        let mut pass = walled_map(side, &mut rng);
        let grid = pass.grid();
        let mut router = Router::new(grid);
        let mut search = Search::new(grid);
        for round in 0..2 {
            if round == 1 {
                let (i0, j0) = (rng.below(30), rng.below(30));
                pass.set_footprint(CellRect { i0, j0, i1: i0 + 3, j1: j0 + 3 }, true);
            }
            for _ in 0..120 {
                let class = rng.below(2) as usize;
                let target = random_point(side, &mut rng);
                let (Some(start), Some(goal)) =
                    (start_cell(&pass, class, random_point(side, &mut rng)), goal_cell(&pass, class, target))
                else {
                    continue;
                };
                let reference = search.route(&pass, class, start, goal, target);
                unreachable += usize::from(!reference.reached_goal);
                assert_eq!(router.route(&pass, class, start, goal, target), reference);
            }
            for _ in 0..10 {
                let class = rng.below(2) as usize;
                let target = random_point(side, &mut rng);
                let Some(goal) = goal_cell(&pass, class, target) else {
                    continue;
                };
                let starts: Vec<u32> = (0..12)
                    .filter_map(|_| start_cell(&pass, class, random_point(side, &mut rng)))
                    .map(|cell| cell as u32)
                    .collect();
                if starts.len() < 8 {
                    continue;
                }
                let reference = reference_group(&pass, class, &starts, goal, target);
                stranded_in_groups += reference.iter().filter(|route| !route.reached_goal).count();
                assert_eq!(router.route_group(&pass, class, &starts, goal, target).routes, reference);
            }
        }
    }
    assert!(unreachable > 20, "用例里要有足够多走不到的目标，实际 {unreachable} 个");
    assert!(stranded_in_groups > 5, "编组里要有走不到目标的起点，实际 {stranded_in_groups} 个");
}

#[test]
fn waypoint_skips_ahead_along_clear_route() {
    let pass = open_map(40, &[]);
    let grid = pass.grid();
    let cells: Vec<u32> = (2..30).map(|i| grid.index(i, 5) as u32).collect();
    assert_eq!(next_waypoint(&pass, 0, cell_center(2, 5), &cells, 0), 16);
    assert_eq!(next_waypoint(&pass, 0, cell_center(18, 5), &cells, 16), 27);
}

#[test]
fn wall_slide_pushes_circles_clear_of_blocked_cells() {
    let pass = open_map(20, &[(10, 10)]);
    for start in
        [Point::new(9_600, 10_500), Point::new(10_200, 10_300), Point::new(11_400, 11_400), Point::new(400, 7_000)]
    {
        for walls_first in [false, true] {
            let result = slide(&pass, 0, start, walls_first).unwrap();
            assert!(!touches_blocked(&pass, 0, result), "{start:?} -> {result:?}");
        }
    }
}

// 贴着一堵横墙朝斜里走，每一步都会压进墙里：往东走和往西走应当一样快。
#[test]
fn hugging_a_wall_is_as_fast_westward_as_eastward() {
    let wall: Vec<(i32, i32)> = (0..40).map(|i| (i, 10)).collect();
    let pass = open_map(40, &wall);
    let walk = |way: i32, walls_first: bool| {
        let start = Point::new(20_000, 10_000 - pass.class_radius(0));
        let end = (0..40).fold(start, |at, _| slide(&pass, 0, at.offset(way * 240, 90), walls_first).unwrap());
        (end.x - start.x).abs()
    };
    assert_eq!((walk(1, true), walk(-1, true)), (9_600, 9_600));
    assert!(walk(-1, false) < walk(1, false), "旧规则往西走要慢一截");
}

#[test]
fn spatial_hash_returns_every_point_in_the_box() {
    let entries: Vec<Entry> = (0..500_u32)
        .map(|k| Entry {
            index: k,
            extent: 750,
            pos: Point::new((k * 7919 % 64_000) as i32, (k * 104_729 % 64_000) as i32),
            tag: 1 << (k % 3),
        })
        .collect();
    let mut hash = SpatialHash::new(64_000, 8_000);
    hash.rebuild(&entries);
    let (low, high) = (Point::new(10_000, 20_000), Point::new(30_500, 41_000));
    let mut found = Vec::new();
    hash.query(low, high, |entry| found.push(*entry));
    let center = Point::new(20_250, 30_500);
    let mut tagged = Vec::new();
    for (mask, items) in hash.buckets_around(center, 10_500) {
        assert_eq!(mask, items.iter().fold(0, |bits, entry| bits | entry.tag));
        tagged.extend_from_slice(items);
    }
    for entry in &entries {
        let point = entry.pos;
        let inside = point.x >= low.x && point.x <= high.x && point.y >= low.y && point.y <= high.y;
        if inside {
            assert!(found.contains(entry));
            assert!(tagged.contains(entry));
        }
    }
}

#[test]
fn bucket_path_costs_match_astar() {
    let walls: Vec<(i32, i32)> = (0..30).filter(|j| *j < 12 || *j > 16).map(|j| (15, j)).collect();
    let pass = open_map(32, &walls);
    let grid = pass.grid();
    let start = grid.index(3, 3);
    let costs = snw_geometry::route::path_costs(&pass, 1, start);
    let mut search = Search::new(grid);
    for (i, j) in [(28, 28), (20, 3), (3, 28), (16, 14)] {
        let goal = grid.index(i, j);
        let route = search.route(&pass, 1, start, goal, grid.center(goal));
        assert_eq!(costs[goal], route_cost(grid, &route.cells), "({i}, {j})");
    }
}

#[test]
fn perimeter_walks_clockwise_from_the_nearest_point() {
    let square = Perimeter { center: Point::new(10_000, 10_000), half: 2_000 };
    assert_eq!(square.length(), 16_000);
    let corners: Vec<Point> = [0, 4_000, 8_000, 12_000, 16_000].iter().map(|position| square.at(*position)).collect();
    assert_eq!(
        corners,
        vec![
            Point::new(8_000, 8_000),
            Point::new(12_000, 8_000),
            Point::new(12_000, 12_000),
            Point::new(8_000, 12_000),
            Point::new(8_000, 8_000)
        ]
    );
    assert_eq!(square.nearest(Point::new(20_000, 10_500)), Point::new(12_000, 10_500));
    assert_eq!(
        square.nearest(Point::new(10_000, 10_000)),
        Point::new(10_000, 8_000),
        "在里面时取最近的边，相同时取 y 小的"
    );
    let walk: Vec<Point> = square.walk(Point::new(20_000, 10_500), 1_750).collect();
    assert_eq!(walk.len(), 10);
    assert_eq!(
        &walk[..3],
        &[Point::new(12_000, 10_500), Point::new(11_750, 12_000), Point::new(10_000, 12_000)],
        "沿周长计距离，拐角处接着走"
    );
}

// 线段和格线的交点把它分成若干段，每段内部落在同一个开格子或同一条开边上；逐个检查交点和相邻交点的中点。
fn probe_enters(a: Point, b: Point, wall: &dyn Fn(i64, i64) -> bool) -> bool {
    let (ax, ay, dx, dy) = (i64::from(a.x), i64::from(a.y), i64::from(b.x - a.x), i64::from(b.y - a.y));
    let den = 4 * dx.abs().max(1) * dy.abs().max(1);
    let cell = 1000_i64;
    let mut marks = vec![0, den];
    for (start, delta) in [(ax, dx), (ay, dy)] {
        if delta == 0 {
            continue;
        }
        let (low, high) = (start.min(start + delta), start.max(start + delta));
        for line in low.div_euclid(cell)..=high.div_euclid(cell) {
            let at = line * cell;
            if (low..=high).contains(&at) {
                marks.push((at - start) * (den / delta));
            }
        }
    }
    marks.sort_unstable();
    marks.dedup();
    let middles: Vec<i64> = marks.windows(2).map(|pair| (pair[0] + pair[1]) / 2).collect();
    marks.into_iter().chain(middles).any(|m| {
        let (x, y) = (ax * den + m * dx, ay * den + m * dy);
        let size = cell * den;
        let (i, j) = (x.div_euclid(size), y.div_euclid(size));
        match (x.rem_euclid(size) == 0, y.rem_euclid(size) == 0) {
            (false, false) => wall(i, j),
            (true, false) => wall(i - 1, j) && wall(i, j),
            (false, true) => wall(i, j - 1) && wall(i, j),
            (true, true) => wall(i - 1, j - 1) && wall(i, j - 1) && wall(i - 1, j) && wall(i, j),
        }
    })
}

#[test]
fn links_cross_walls_only_through_their_interior() {
    let walls = [(5, 5), (6, 5), (5, 6), (6, 6), (9, 2)];
    let wall = |i: i32, j: i32| walls.contains(&(i, j));
    let at = |i: i32, j: i32| Point::new(i * 1000, j * 1000);
    assert!(segment_enters(at(6, 1), at(6, 9), wall), "沿两个岩壁格子共有的边");
    assert!(!segment_enters(at(5, 1), at(5, 4), wall), "只到岩壁的边为止");
    assert!(!segment_enters(at(1, 5), at(4, 5), wall));
    assert!(!segment_enters(at(1, 7), at(9, 7), wall), "沿岩壁外侧的边擦过");
    assert!(!segment_enters(at(9, 0), at(9, 9), wall), "沿一侧是岩壁的边");
    assert!(segment_enters(at(3, 3), at(9, 9), wall), "对角穿过四格岩壁的公共角");
    assert!(segment_enters(at(4, 8), at(8, 4), wall), "斜穿岩壁团");
    assert!(!segment_enters(at(5, 9), at(9, 5), wall), "只碰到岩壁团的一个角");
    assert!(!segment_enters(at(7, 4), at(11, 0), wall), "擦过单个岩壁格子的角");
    let mut rng = Lcg(7);
    let side = 16;
    for _ in 0..40 {
        let mut cells = vec![false; (side * side) as usize];
        for _ in 0..60 {
            cells[(rng.below(side as u32) * side + rng.below(side as u32)) as usize] = true;
        }
        let blocked =
            |i: i32, j: i32| (0..side).contains(&i) && (0..side).contains(&j) && cells[(j * side + i) as usize];
        let probe = |i: i64, j: i64| blocked(i as i32, j as i32);
        for round in 0..200 {
            let pick = |rng: &mut Lcg| match round % 3 {
                0 => Point::new(rng.below(side as u32 + 1) * 1000, rng.below(side as u32 + 1) * 1000),
                1 => Point::new(rng.below(side as u32) * 1000 + 500, rng.below(side as u32 + 1) * 1000),
                _ => Point::new(rng.below((side * 1000) as u32), rng.below((side * 1000) as u32)),
            };
            let (a, b) = (pick(&mut rng), pick(&mut rng));
            if a == b {
                continue;
            }
            assert_eq!(segment_enters(a, b, blocked), probe_enters(a, b, &probe), "{a:?} → {b:?}");
        }
    }
}

fn river_map(side: i32, rivers: &[(i32, i32)], speed_pct: u32) -> Passability {
    let grid = Grid::new(side);
    let mut cells = vec![false; grid.cells()];
    for (i, j) in rivers {
        cells[grid.index(*i, *j)] = true;
    }
    Passability::new(grid, &vec![false; grid.cells()], &[750]).with_rivers(&cells, river_weight(speed_pct))
}

#[test]
fn river_steps_cost_more_and_routes_take_the_ford() {
    let ford = 20;
    let river: Vec<(i32, i32)> = (0..32).filter(|j| *j != ford).flat_map(|j| [(15, j), (16, j)]).collect();
    let pass = river_map(32, &river, 50);
    let grid = pass.grid();
    let (bank, water) = (grid.index(14, 3), grid.index(15, 3));
    assert_eq!(pass.step_cost(bank, water, 1000), 1500, "岸边到河里取两端权重的平均");
    assert_eq!(pass.step_cost(water, grid.index(16, 3), 1000), 2000);
    assert_eq!(pass.step_cost(water, grid.index(16, 4), 1414), 2828);
    let start = grid.index(10, 3);
    let costs = path_costs(&pass, 0, start);
    let mut search = Search::new(grid);
    for (i, j) in [(22, 3), (22, 28), (16, 10), (29, 20)] {
        let goal = grid.index(i, j);
        let route = search.route(&pass, 0, start, goal, grid.center(goal));
        let cost: u32 = route
            .cells
            .windows(2)
            .map(|pair| {
                let (a, b) = (grid.cell(pair[0] as usize), grid.cell(pair[1] as usize));
                let base = if a.0 != b.0 && a.1 != b.1 { 1414 } else { 1000 };
                pass.step_cost(pair[0] as usize, pair[1] as usize, base)
            })
            .sum();
        assert_eq!(costs[goal], cost, "({i}, {j})");
        assert_ne!(costs[goal], UNREACHABLE);
    }
    let crosses_at = |route: &Route| {
        route.cells.iter().map(|cell| grid.cell(*cell as usize)).find(|(i, _)| *i == 15).map(|(_, j)| j)
    };
    let near = grid.index(22, ford + 1);
    let route = search.route(&pass, 0, grid.index(10, ford + 1), near, grid.center(near));
    assert_eq!(crosses_at(&route), Some(ford), "离浅滩近时绕到浅滩过河");
    let far = grid.index(22, 28);
    let route = search.route(&pass, 0, grid.index(10, 28), far, grid.center(far));
    assert_eq!(crosses_at(&route), Some(28), "离浅滩远时直接蹚水");
    let slow = river_map(32, &river, 1);
    let route = search.route(&slow, 0, grid.index(10, 3), grid.index(22, 3), grid.center(grid.index(22, 3)));
    assert!(
        route.cells.iter().all(|cell| !slow.is_river(grid.cell(*cell as usize).0, grid.cell(*cell as usize).1)),
        "河里慢到绕远也划算时走浅滩"
    );
}

#[test]
fn straight_shortcuts_do_not_wade_into_rivers() {
    let river: Vec<(i32, i32)> = (0..32).map(|j| (15, j)).collect();
    let pass = river_map(32, &river, 50);
    let center = |i: i32, j: i32| Point::new(i * 1000 + 500, j * 1000 + 500);
    assert!(segment_clear(&pass, 0, center(10, 5), center(20, 5)));
    assert!(!segment_walkable(&pass, 0, center(10, 5), center(20, 5)), "两端都在河外时不抄近路过河");
    assert!(segment_walkable(&pass, 0, center(15, 5), center(20, 5)), "从河里出发时可以直接上岸");
    assert!(segment_walkable(&pass, 0, center(10, 5), center(15, 9)), "转向点在河里时可以直接走进去");
    assert!(segment_walkable(&pass, 0, center(10, 5), center(14, 30)));
}

#[test]
fn vehicles_need_a_deck_and_flyers_need_nothing() {
    let grid = Grid::new(32);
    let river: Vec<bool> = (0..grid.cells()).map(|cell| (14..18).contains(&grid.cell(cell).0)).collect();
    let rock: Vec<bool> = (0..grid.cells()).map(|cell| grid.cell(cell) == (5, 5)).collect();
    let [foot, vehicle, air] = [Tread::Wade, Tread::Dry, Tread::Fly].map(|tread| Mover { radius: 750, tread });
    let mut pass = Passability::new(grid, &rock, &[foot, vehicle, air]).with_rivers(&river, river_weight(50));
    let [foot, vehicle, air] = [foot, vehicle, air].map(|mover| pass.class_of(mover));
    let center = |i: i32, j: i32| cell_center(i, j);
    assert!(pass.passable(foot, 15, 10) && !pass.passable(vehicle, 15, 10) && pass.passable(air, 15, 10));
    assert!(!pass.passable(vehicle, 13, 10), "车身会伸进水里的格子也不能停");
    assert!(!pass.passable(foot, 5, 5) && pass.passable(air, 5, 5));
    assert!(segment_walkable(&pass, air, center(3, 3), center(25, 9)) && !pass.passable(air, 0, 9));
    assert_eq!(slide(&pass, air, center(5, 5), true), Some(center(5, 5)));
    assert_eq!(slide(&pass, vehicle, Point::new(13_350, 10_500), true), Some(Point::new(13_250, 10_500)));
    let (start, goal) = (grid.index(8, 10), grid.index(24, 10));
    assert_eq!(path_costs(&pass, vehicle, start)[goal], UNREACHABLE);
    let deck = CellRect { i0: 12, j0: 8, i1: 19, j1: 11 };
    let version = pass.version();
    pass.set_deck(deck, true);
    assert_ne!(pass.version(), version, "通行变了，算过的路线要重算");
    assert_ne!(path_costs(&pass, vehicle, start)[goal], UNREACHABLE);
    assert!(pass.passable(vehicle, 15, 9) && !pass.passable(vehicle, 15, 8), "桥边一格放不下整个车身");
    assert!(!pass.is_river(15, 9) && pass.is_river(15, 12), "桥面上不减速");
    pass.clear_newly_blocked();
    pass.set_deck(deck, false);
    assert!(pass.was_newly_blocked(vehicle, grid.index(15, 9)) && !pass.was_newly_blocked(foot, grid.index(15, 9)));
    assert!(pass.is_river(15, 9) && !pass.passable(vehicle, 15, 9));
}

#[test]
fn a_deck_spans_the_water_between_two_banks() {
    let place = |water: &dyn Fn(i32, i32) -> bool| {
        let rect = CellRect { i0: 10, j0: 10, i1: 17, j1: 17 };
        strip(rect, 4, |i, j| !water(i, j), water)
    };
    assert_eq!(place(&|i, _| (12..16).contains(&i)), Some(CellRect { i0: 10, j0: 12, i1: 17, j1: 15 }));
    assert_eq!(place(&|_, j| (11..17).contains(&j)), Some(CellRect { i0: 12, j0: 10, i1: 15, j1: 17 }));
    assert_eq!(place(&|i, _| i < 14), None, "一头还在水里");
    assert_eq!(place(&|i, j| (12..16).contains(&i) && j < 14), None, "没有横跨整条河");
    assert_eq!(place(&|_, _| false), None, "没有水的地方不用架桥");
}

#[test]
fn sightlines_agree_with_the_exact_segment_test() {
    let grid = Grid::new(40);
    let mut seed = 7_u32;
    let mut next = |limit: u32| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 16) % limit
    };
    for density in [3, 12, 30] {
        let opaque: Vec<bool> = (0..grid.cells()).map(|_| next(100) < density).collect();
        let sight = Sightlines::new(grid, &opaque);
        let mut blocked = 0;
        for _ in 0..4_000 {
            let mut cell = || (next(40) as i32, next(40) as i32);
            let (a, b) = (cell(), cell());
            let hides = |i: i32, j: i32| grid.contains(i, j) && (i, j) != a && (i, j) != b && opaque[grid.index(i, j)];
            let exact = !segment_enters(cell_center(a.0, a.1), cell_center(b.0, b.1), hides);
            assert_eq!(sight.clear(a, b), exact, "{a:?} → {b:?}");
            assert_eq!(sight.clear(b, a), exact, "{b:?} → {a:?}");
            blocked += i32::from(!exact);
        }
        assert!(blocked > 100, "密度 {density}% 只挡住 {blocked} 次");
        let from = (17, 23);
        let runs = sight.view(from, 9);
        for j in 14..=32 {
            for i in 8..=26 {
                let seen = runs.iter().any(|run| run.j == j && (run.first..=run.last).contains(&i));
                assert_eq!(seen, opaque[grid.index(i, j)] || sight.clear(from, (i, j)), "({i}, {j})");
            }
        }
        let open = (0..grid.cells()).map(|cell| grid.cell(cell)).filter(|cell| sight.open_around(*cell, 3));
        for (i, j) in open {
            assert!((-3..=3).all(|dj| (-3..=3).all(|di| !sight.is_opaque(i + di, j + dj))));
        }
    }
}
