use snw_geometry::deck::strip;
use snw_geometry::fixed::isqrt;
use snw_geometry::passability::CellRect;
use snw_protocol::rng::Rng;
use snw_protocol::{StructureKind, Terrain};

use crate::MapStyle;
use crate::draft::Draft;
use crate::lattice::{Lattice, block_cells, d2, disc};
use crate::spawns::clockwise;

// 这个文件里的坐标、长度和角度都以千分之一格、千分之一弧度计。
const UNIT: i64 = 1000;
type Spot = (i64, i64);

const NOISE_SPAN: i32 = 64;
const RANGE_LENGTH_MIN: u32 = 26;
const RANGE_LENGTH_MAX: u32 = 78;
const CREST_MIN: u32 = 5_000;
const CREST_MAX: u32 = 10_500;
const SPUR_EVERY_MIN: u32 = 7;
const SPUR_EVERY_MAX: u32 = 13;
const STRIKE_SPREAD: u32 = 550;
const KNOLL_SHARE: usize = 10;
const RAGGED: i64 = 3_200;
const SITE_TRIES: usize = 5;
// 分界山脉由一段段首尾重叠的短山脊连成：每段的间隔和重叠，和给河让路时往一侧挪的步子。
const LEG: i64 = 16_000;
const LEG_OVERLAP: i64 = 12_000;
const LEG_CREST: (u32, u32) = (5_000, 8_000);
const DODGE_STEP: i64 = 4_000;
const DODGE_TRIES: i64 = 6;
// 隘口两侧留空的纵深；中央隘口的边离地图中心多远，和分界线多时每条要多让的距离。
const PASS_DEPTH: i64 = 30_000;
const CENTRAL_PASS: i64 = 16_000;
const FRONTIER_ROOM: i64 = 4_000;
// Why: 《引擎实现说明》第 5 节：两座山之间不足 5 格的窄缝既走不了大部队也不好看，填起来并成一座。
const FUSE_REACH: i32 = 2;
const SMOOTH_ROUNDS: usize = 2;
const COURSE_TRIES: usize = 24;
const COURSE_CLEAR: i64 = 5;
const MEANDER: i64 = 15_000;
const RIPPLE: i64 = 4_200;
const MEET_RADIUS: i32 = 10;
const CONFLUENCE: i64 = 26_000;
const FORD_VIEW: i32 = 7;
const CROSSING_GAP: i64 = 18;
const CROSSING_REACH: usize = 256;
// 浅滩离河道两头的距离，和桥占的中段，都按河道长度的百分比计。
const FORD_FROM_END: usize = 12;
const BRIDGE_FROM: usize = 30;
const BRIDGE_REACH: usize = 40;
const BRIDGE_SHIFT: i32 = 3;
const BRIDGEHEAD: i32 = 5;
const EMBANKMENT: i32 = 2;
const FORD_APPROACH: i32 = 4;
// 车辆走得过去的路至少 3 格宽，路中间离障碍不少于 2 格；连成片的地不足全图的 1 / LAND_SHARE 时算死角。
const LANE_ROOM: i32 = 2;
const LAND_SHARE: usize = 25;

// 方格噪声：每隔 period 格一个随机值，中间平滑过渡，取值 -1000 到 1000。
pub struct Noise(Vec<i64>);

impl Noise {
    pub fn new(rng: &mut Rng) -> Noise {
        Noise((0..NOISE_SPAN * NOISE_SPAN).map(|_| i64::from(rng.below(2001)) - UNIT).collect())
    }

    pub fn at(&self, x: i32, y: i32, period: i32) -> i64 {
        let value =
            |i: i32, j: i32| self.0[(j.rem_euclid(NOISE_SPAN) * NOISE_SPAN + i.rem_euclid(NOISE_SPAN)) as usize];
        let fade = |t: i32| {
            let t = i64::from(t) * UNIT / i64::from(period);
            t * t * (3 * UNIT - 2 * t) / (UNIT * UNIT)
        };
        let (i, j) = (x.div_euclid(period), y.div_euclid(period));
        let (u, v) = (fade(x.rem_euclid(period)), fade(y.rem_euclid(period)));
        let top = value(i, j) * (UNIT - u) + value(i + 1, j) * u;
        let bottom = value(i, j + 1) * (UNIT - u) + value(i + 1, j + 1) * u;
        (top * (UNIT - v) + bottom * v) / (UNIT * UNIT)
    }
}

fn length(v: Spot) -> i64 {
    isqrt(v.0 * v.0 + v.1 * v.1)
}

fn unit(v: Spot) -> Spot {
    let long = length(v).max(1);
    (v.0 * UNIT / long, v.1 * UNIT / long)
}

fn turned(heading: Spot, angle: i64) -> Spot {
    unit((heading.0 * UNIT - heading.1 * angle, heading.1 * UNIT + heading.0 * angle))
}

fn along(from: Spot, heading: Spot, distance: i64) -> Spot {
    (from.0 + heading.0 * distance / UNIT, from.1 + heading.1 * distance / UNIT)
}

fn spot(point: Lattice) -> Spot {
    (i64::from(point.0) * UNIT, i64::from(point.1) * UNIT)
}

fn cell(at: Spot) -> Lattice {
    (at.0.div_euclid(UNIT) as i32, at.1.div_euclid(UNIT) as i32)
}

fn swing(rng: &mut Rng, limit: u32) -> i64 {
    i64::from(rng.below(2 * limit + 1)) - i64::from(limit)
}

struct Ridge {
    from: Spot,
    heading: Spot,
    steps: i64,
    crest: i64,
}

pub struct Course {
    points: Vec<Spot>,
    width: i32,
}

// 一座放得下的桥：占地中心、桥面，和要填成路基的河面。
struct Span {
    site: Lattice,
    deck: CellRect,
    fill: Vec<usize>,
}

// 还没有过河点时，车辆在里面走得通的每一大片地；走不进去的格子和死角不算。
struct Lands {
    of: Vec<Option<usize>>,
    // 浅滩连起来的几片地同组。
    group: Vec<usize>,
}

impl Draft<'_> {
    // Why: 《引擎实现说明》第 5 节第 4 步：先定河道，再让山脉避开河岸，最后放水、开浅滩；河从山间的谷地穿过，不会把山切出直边。
    // 河上找不到开得了浅滩的地方时返回 None。
    pub fn shape_land(&mut self, rng: &mut Rng, style: &MapStyle, camps: &[Vec<Lattice>]) -> Option<()> {
        let noise = Noise::new(rng);
        let mut courses: Vec<Course> = Vec::new();
        for _ in 0..style.rivers {
            let course = self.trace_river(rng, &noise, courses.first());
            courses.push(course);
        }
        let mut water = vec![false; self.grid.cells()];
        for course in &courses {
            self.flood(course, &noise, &mut water);
        }
        let shore = self.distances(&water);
        let walled = self.rules.map.pass_width_max > 0 && !style.is_open(self.rules);
        let frontiers = if walled { frontiers(self.grid.side, camps) } else { Vec::new() };
        self.raise_ranges(rng, &noise, style.wall_pct, &frontiers, &shore);
        for (index, wet) in water.iter().enumerate() {
            if *wet && !self.home[index] {
                self.terrain[index] = Terrain::River;
            }
        }
        let mut lands = self.lands();
        for course in courses {
            self.cut_crossings(rng, &course, &mut lands)?;
        }
        self.noise = Some(noise);
        Some(())
    }

    // Why: 台地旁边的山和台地的断崖之间只剩窄缝时并成一体，台地就是山的一个台阶；坡道和坡道口外的通道留着。
    pub fn join_plateaus(&mut self) {
        self.fuse(FUSE_REACH, |draft, index| {
            !(draft.open_ground[index] || draft.occupied[index] || draft.high[index] || draft.lanes[index])
        });
    }

    fn raise_ranges(&mut self, rng: &mut Rng, noise: &Noise, wall_pct: u32, frontiers: &[Spot], shore: &[i32]) {
        let target = self.grid.cells() * wall_pct as usize / 100;
        let massive = target - target / KNOLL_SHARE;
        let mut peaks = self.raise_frontiers(rng, noise, frontiers, shore);
        let mut walls = self.terrain.iter().filter(|terrain| **terrain == Terrain::Wall).count();
        let start = (swing(rng, 1000), swing(rng, 1000));
        let strike = match frontiers.first() {
            Some(heading) => *heading,
            None if start == (0, 0) => (UNIT, 0),
            None => unit(start),
        };
        for _ in 0..self.grid.cells() {
            if walls >= target {
                break;
            }
            let big = walls < massive;
            let Some(peak) = self.pick_peak(rng, &peaks) else { continue };
            let lean = swing(rng, STRIKE_SPREAD);
            let heading = turned(strike, lean);
            let (steps, crest) = if big {
                let crest = i64::from(rng.range(CREST_MIN, CREST_MAX));
                let room = (target - walls) as i64 * UNIT / crest;
                (i64::from(rng.range(RANGE_LENGTH_MIN, RANGE_LENGTH_MAX)).min(room.max(12)), crest)
            } else {
                (i64::from(rng.range(4, 9)), i64::from(rng.range(3_200, 5_000)))
            };
            let ridge = Ridge { from: along(peak, heading, -steps * UNIT / 2), heading, steps, crest };
            walls += self.fold(rng, noise, ridge, big, shore);
            peaks.push(peak);
        }
        for _ in 0..SMOOTH_ROUNDS {
            self.smooth();
        }
        self.fuse(FUSE_REACH, |draft, index| !draft.open_ground[index] && shore[index] > 2);
    }

    // Why: 《引擎实现说明》第 5 节第 4 步：山多的图先沿相邻两队的分界线排山脉，中央和每条分界线的中段留出隘口。
    // 去对手那边都要过隘口，守哪一个、绕哪一个才值得想；隘口里不再铺山，也不放台地。返回各段山脊的位置。
    fn raise_frontiers(&mut self, rng: &mut Rng, noise: &Noise, frontiers: &[Spot], shore: &[i32]) -> Vec<Spot> {
        let (narrow, wide) = (self.rules.map.pass_width_min, self.rules.map.pass_width_max);
        let middle = spot((self.grid.side / 2, self.grid.side / 2));
        let start = CENTRAL_PASS.max(frontiers.len() as i64 * FRONTIER_ROOM);
        let passes = (self.grid.side as usize).div_ceil(CROSSING_REACH) as i64;
        let mut peaks = Vec::new();
        let mut legs = Vec::new();
        for heading in frontiers {
            let end = self.to_edge(middle, *heading) + LEG_OVERLAP / 2;
            let side = if rng.chance_pct(50) { (-heading.1, heading.0) } else { (heading.1, -heading.0) };
            let mut from = start;
            for pass in 1..=passes + 1 {
                let half = i64::from(rng.range(narrow, wide)) * UNIT / 2;
                let nominal = start + (end - start) * (100 * pass + swing(rng, 15)) / (100 * (passes + 1));
                let last = pass > passes;
                let to = if last { end } else { nominal - half };
                let count = ((to - from) / LEG).max(1);
                for leg in 0..count {
                    let at = along(middle, *heading, from + (to - from) * (2 * leg + 1) / (2 * count));
                    legs.push((at, *heading, side, (to - from) / count + LEG_OVERLAP));
                }
                if !last {
                    self.keep_open(along(middle, *heading, nominal), *heading, half);
                    from = nominal + half;
                }
            }
        }
        for (at, heading, side, long) in legs {
            let crest = i64::from(rng.range(LEG_CREST.0, LEG_CREST.1));
            let clear = |at: &Spot| {
                let (i, j) = cell(*at);
                !self.grid.contains(i, j) || i64::from(shore[self.grid.index(i, j)]) * UNIT > crest + DODGE_STEP
            };
            let peak = (0..DODGE_TRIES).map(|step| along(at, side, step * DODGE_STEP)).find(clear).unwrap_or(at);
            let lean = swing(rng, STRIKE_SPREAD / 3);
            let heading = turned(heading, lean);
            let ridge = Ridge { from: along(peak, heading, -long / 2), heading, steps: long / UNIT, crest };
            self.fold(rng, noise, ridge, true, shore);
            peaks.push(peak);
        }
        peaks
    }

    // 横穿分界线的一条路，宽 2 × half，向两侧各伸出 PASS_DEPTH，不准铺山。
    fn keep_open(&mut self, at: Spot, frontier: Spot, half: i64) {
        for index in 0..self.grid.cells() {
            let here = spot(self.grid.cell(index));
            let away = (here.0 - at.0, here.1 - at.1);
            let forward = (away.0 * frontier.0 + away.1 * frontier.1) / UNIT;
            let aside = (away.0 * frontier.1 - away.1 * frontier.0) / UNIT;
            if forward.abs() <= half && aside.abs() <= PASS_DEPTH {
                self.open_ground[index] = true;
            }
        }
    }

    // 从图里一点朝 heading 走到地图边缘的距离。
    fn to_edge(&self, from: Spot, heading: Spot) -> i64 {
        let extent = i64::from(self.grid.side) * UNIT;
        let reach = |at: i64, way: i64| match way {
            0 => i64::MAX,
            1.. => (extent - at) * UNIT / way,
            _ => -at * UNIT / way,
        };
        reach(from.0, heading.0).min(reach(from.1, heading.1))
    }

    // Why: 从几个随机位置里取离已有的山最远的一个，山在全图铺得开，又不至于排得均匀。
    fn pick_peak(&self, rng: &mut Rng, peaks: &[Spot]) -> Option<Spot> {
        (0..SITE_TRIES)
            .filter_map(|_| {
                let index = rng.below(self.grid.cells() as u32) as usize;
                (!self.open_ground[index]).then(|| spot(self.grid.cell(index)))
            })
            .max_by_key(|site| peaks.iter().map(|peak| length((peak.0 - site.0, peak.1 - site.1))).min().unwrap_or(0))
    }

    // 沿着弯曲的山脊铺出山体：中段宽、两头窄，宽窄起伏，隔一段向侧面伸出一条支脉。返回新铺的格数。
    fn fold(&mut self, rng: &mut Rng, noise: &Noise, ridge: Ridge, spurs: bool, shore: &[i32]) -> usize {
        let mut painted = 0;
        let (mut at, mut heading, mut bend) = (ridge.from, ridge.heading, 0);
        let mut next_spur = i64::from(rng.range(SPUR_EVERY_MIN / 2, SPUR_EVERY_MIN));
        let mut side = if rng.chance_pct(50) { 1 } else { -1 };
        let mut branches = Vec::new();
        for step in 0..=ridge.steps {
            bend = (bend * 7 + swing(rng, 170)) / 8;
            heading = turned(heading, bend);
            at = along(at, heading, UNIT);
            let near_end = step.min(ridge.steps - step);
            let taper = isqrt(near_end * 2 * UNIT * UNIT / ridge.steps.max(1)).min(UNIT);
            let (i, j) = cell(at);
            let swell = UNIT + noise.at(i + 97, j - 41, 11) * 3 / 10;
            let width = (ridge.crest * taper / UNIT * swell / UNIT).min(self.gap_to_homes(at));
            painted += self.pile(noise, at, width, shore);
            if spurs && step == next_spur {
                next_spur += i64::from(rng.range(SPUR_EVERY_MIN, SPUR_EVERY_MAX));
                let angle = i64::from(rng.range(800, 1_500)) * side;
                side = if rng.chance_pct(75) { -side } else { side };
                branches.push(Ridge {
                    from: at,
                    heading: turned(heading, angle),
                    steps: width / UNIT + i64::from(rng.range(5, 15)),
                    crest: width * i64::from(rng.range(45, 70)) / 100,
                });
            }
        }
        for branch in branches {
            painted += self.fold(rng, noise, branch, false, shore);
        }
        painted
    }

    fn gap_to_homes(&self, at: Spot) -> i64 {
        let reach = i64::from(self.open_reach()) * UNIT;
        self.cores
            .iter()
            .map(|core| length((at.0 - spot(*core).0, at.1 - spot(*core).1)) - reach)
            .min()
            .unwrap_or(i64::MAX)
    }

    fn pile(&mut self, noise: &Noise, at: Spot, width: i64, shore: &[i32]) -> usize {
        if width < UNIT {
            return 0;
        }
        let mut painted = 0;
        let reach = ((width + RAGGED) / UNIT + 1) as i32;
        let (ci, cj) = cell(at);
        for j in (cj - reach).max(0)..=(cj + reach).min(self.grid.side - 1) {
            for i in (ci - reach).max(0)..=(ci + reach).min(self.grid.side - 1) {
                let index = self.grid.index(i, j);
                if self.terrain[index] == Terrain::Wall || self.open_ground[index] {
                    continue;
                }
                let ragged = (noise.at(i, j, 7) * 22 + noise.at(i + 31, j + 17, 3) * 10) / 10;
                let edge = width + ragged.min(width / 2).max(-width / 2);
                let (dx, dy) = (i64::from(i) * UNIT + UNIT / 2 - at.0, i64::from(j) * UNIT + UNIT / 2 - at.1);
                let bank = 2_100 + noise.at(i - 55, j + 23, 9) * 13 / 10;
                if dx * dx + dy * dy <= edge * edge && i64::from(shore[index]) * UNIT >= bank {
                    self.terrain[index] = Terrain::Wall;
                    painted += 1;
                }
            }
        }
        painted
    }

    // 每格到最近的标记格的步数，八邻接。
    fn distances(&self, marked: &[bool]) -> Vec<i32> {
        let side = self.grid.side;
        let mut distance: Vec<i32> = marked.iter().map(|hit| if *hit { 0 } else { side }).collect();
        for forward in [true, false] {
            for step in 0..self.grid.cells() {
                let index = if forward { step } else { self.grid.cells() - 1 - step };
                let (i, j) = self.grid.cell(index);
                let way = if forward { -1 } else { 1 };
                for (di, dj) in [(way, 0), (-1, way), (0, way), (1, way)] {
                    if self.grid.contains(i + di, j + dj) {
                        distance[index] = distance[index].min(distance[self.grid.index(i + di, j + dj)] + 1);
                    }
                }
            }
        }
        distance
    }

    // 闭运算：岩壁先向外长 reach 格，再收回同样多；留下来的是两边都够得着的窄缝。
    pub fn fuse(&mut self, reach: i32, allowed: impl Fn(&Draft, usize) -> bool) {
        let offsets = disc(reach);
        let near = |marks: &[bool], index: usize, wanted: bool| {
            let (i, j) = self.grid.cell(index);
            offsets
                .iter()
                .any(|(di, dj)| self.grid.contains(i + di, j + dj) && marks[self.grid.index(i + di, j + dj)] == wanted)
        };
        let walls: Vec<bool> = self.terrain.iter().map(|terrain| *terrain == Terrain::Wall).collect();
        let grown: Vec<bool> = (0..walls.len()).map(|index| walls[index] || near(&walls, index, true)).collect();
        let filled: Vec<usize> = (0..walls.len())
            .filter(|index| {
                grown[*index]
                    && self.terrain[*index] == Terrain::Plain
                    && allowed(self, *index)
                    && !near(&grown, *index, false)
            })
            .collect();
        for index in filled {
            self.terrain[index] = Terrain::Wall;
        }
    }

    // Why: 《引擎实现说明》第 5 节第 4 步：第一条河从一边流到对边，后面的河从侧面汇进来；河道在噪声里来回摆，碰到出生区就绕开，不会断在半路。
    fn trace_river(&self, rng: &mut Rng, noise: &Noise, main: Option<&Course>) -> Course {
        let map = &self.rules.map;
        let width = rng.range(crate::draft::RIVER_WIDTH_MIN, crate::draft::RIVER_WIDTH_MAX) as i32;
        let keep = i64::from(map.home_clear_radius) * UNIT + i64::from(width) * UNIT / 2 + COURSE_CLEAR * UNIT;
        let mut best: Option<((bool, i64), Vec<Spot>)> = None;
        for _ in 0..COURSE_TRIES {
            let bends = match main {
                None => self.across(rng),
                Some(main) => self.into(rng, main),
            };
            let clear = self.clearance(&bends) - keep;
            // Why: 主河把各家分在两岸，谁进攻都得过河，桥和浅滩才值得争。
            let parting = main.is_some() || self.parts_cores(&bends);
            let score = (parting && clear > 0, clear);
            let good = parting && clear > MEANDER / 2;
            if best.as_ref().is_none_or(|(most, _)| score > *most) {
                best = Some((score, bends));
            }
            if good {
                break;
            }
        }
        let bends = best.map(|(_, bends)| bends).unwrap_or_default();
        let phase = rng.below(4096) as i32;
        let mut points = resampled(&bends);
        let count = points.len();
        let straight = points.clone();
        for (step, point) in points.iter_mut().enumerate() {
            let ahead = straight[(step + 1).min(count - 1)];
            let behind = straight[step.saturating_sub(1)];
            let heading = unit((ahead.0 - behind.0, ahead.1 - behind.1));
            let ends = (step.min(count - 1 - step) as i64 * UNIT / 24).min(UNIT);
            let sway = noise.at(phase + step as i32, phase, 34) * MEANDER / UNIT
                + noise.at(step as i32, phase + 9, 13) * RIPPLE / UNIT;
            *point = along(*point, (-heading.1, heading.0), sway * ends / UNIT);
        }
        for _ in 0..4 {
            points = relaxed(&points, 5);
            for point in &mut points {
                for core in &self.cores {
                    let away = (point.0 - spot(*core).0, point.1 - spot(*core).1);
                    if length(away) < keep {
                        *point = along(spot(*core), unit(away), keep);
                    }
                }
            }
            points = resampled(&points);
        }
        Course { points: relaxed(&points, 2), width }
    }

    fn across(&self, rng: &mut Rng) -> Vec<Spot> {
        let side = self.grid.side;
        let first = rng.below(4);
        let mut edge = |edge: u32| {
            let along = rng.below(side as u32) as i32;
            spot(match edge {
                0 => (along, 0),
                1 => (side, along),
                2 => (along, side),
                _ => (0, along),
            })
        };
        let (from, to) = (edge(first), edge((first + 2) % 4));
        let offsets = disc(MEET_RADIUS);
        let offset = offsets[rng.below(offsets.len() as u32) as usize];
        vec![from, spot((side / 2 + offset.0, side / 2 + offset.1)), to]
    }

    // 支流：从地图边上来，斜着汇进主流的中段。
    fn into(&self, rng: &mut Rng, main: &Course) -> Vec<Spot> {
        let count = main.points.len() as u32;
        let joint = rng.range(count * 3 / 10, count * 7 / 10) as usize;
        let to = main.points[joint];
        let flow = unit((
            main.points[joint + 1].0 - main.points[joint - 1].0,
            main.points[joint + 1].1 - main.points[joint - 1].1,
        ));
        let bank = if rng.chance_pct(50) { (-flow.1, flow.0) } else { (flow.1, -flow.0) };
        let last = along(to, unit((bank.0 - flow.0, bank.1 - flow.1)), CONFLUENCE);
        let lean = swing(rng, 500);
        let heading = turned(bank, lean);
        vec![along(last, heading, self.to_edge(last, heading)), last, to]
    }

    // 河道两边的核心一样多，单数时差一个。
    fn parts_cores(&self, bends: &[Spot]) -> bool {
        let (from, to) = (bends[0], bends[bends.len() - 1]);
        let left = |core: &&Lattice| {
            let at = spot(**core);
            (to.0 - from.0) * (at.1 - from.1) > (to.1 - from.1) * (at.0 - from.0)
        };
        let count = self.cores.iter().filter(left).count();
        count.abs_diff(self.cores.len() - count) <= self.cores.len() % 2
    }

    fn clearance(&self, bends: &[Spot]) -> i64 {
        resampled(bends)
            .iter()
            .flat_map(|point| {
                self.cores.iter().map(move |core| length((point.0 - spot(*core).0, point.1 - spot(*core).1)))
            })
            .min()
            .unwrap_or(0)
    }

    fn flood(&self, course: &Course, noise: &Noise, water: &mut [bool]) {
        for (step, at) in course.points.iter().enumerate() {
            let wide = i64::from(course.width) * UNIT / 2;
            let half = (wide + noise.at(step as i32, course.width * 7, 15) * 6 / 10).clamp(1_400, 3_000);
            let (ci, cj) = cell(*at);
            for j in (cj - 4).max(0)..=(cj + 4).min(self.grid.side - 1) {
                for i in (ci - 4).max(0)..=(ci + 4).min(self.grid.side - 1) {
                    let (dx, dy) = (i64::from(i) * UNIT + UNIT / 2 - at.0, i64::from(j) * UNIT + UNIT / 2 - at.1);
                    if dx * dx + dy * dy <= half * half {
                        water[self.grid.index(i, j)] = true;
                    }
                }
            }
        }
    }

    // Why: 桥架在河的中段，是两家之间最近的路；浅滩开在两头，绕得远但炸不掉，所以桥值得守也值得炸。没有桥的地图把浅滩等分。
    // 定好的位置再在附近挪到两岸没有山的地方，过了河迎面就是岩壁的浅滩没有用；那一段河岸架不了桥就改开浅滩。
    fn cut_crossings(&mut self, rng: &mut Rng, course: &Course, lands: &mut Lands) -> Option<()> {
        let map = &self.rules.map;
        // Why: 河的长度跟着地图边长涨，有桥的大地图把桥和浅滩按倍数加，不然多人局里总有一家过不了河。
        let stretch = if map.bridges.is_some() { (self.grid.side as usize).div_ceil(CROSSING_REACH) } else { 1 };
        let fords = rng.range(map.ford_count_min, map.ford_count_max) as usize * stretch;
        // 每处过河点在河道上的位置（百分比），和是不是桥。
        let mut plan: Vec<(usize, bool)> = (1..=fords).map(|t| (100 * t / (fords + 1), false)).collect();
        if let Some(bridges) = map.bridges {
            let count = rng.range(bridges.per_river_min, bridges.per_river_max) as usize * stretch;
            let far = rng.below(2) as usize;
            let ford = |t: usize| {
                let from_end = FORD_FROM_END * (t / 2 + 1);
                (if t % 2 == far { from_end } else { 100 - from_end }, false)
            };
            let bridge = |t: usize| (BRIDGE_FROM + BRIDGE_REACH * (2 * t + 1) / (2 * count), true);
            plan = (0..fords).map(ford).chain((0..count).map(bridge)).collect();
            plan.sort_unstable();
        }
        let mut cells: Vec<Lattice> =
            course.points.iter().map(|point| cell(*point)).filter(|at| self.grid.contains(at.0, at.1)).collect();
        cells.dedup();
        let view = disc(FORD_VIEW);
        let crowd = |at: Lattice| {
            view.iter()
                .filter(|(di, dj)| {
                    let (i, j) = (at.0 + di, at.1 + dj);
                    !self.grid.contains(i, j) || self.terrain[self.grid.index(i, j)] == Terrain::Wall
                })
                .count()
        };
        // 过河点两头通到的几片地。
        let Lands { of, group } = lands;
        let banks = disc(course.width / 2 + 1 + FORD_APPROACH);
        let joins = |at: Lattice| {
            let near = banks.iter().map(|(di, dj)| (at.0 + di, at.1 + dj)).filter(|(i, j)| self.grid.contains(*i, *j));
            let mut sides: Vec<usize> = near.filter_map(|(i, j)| of[self.grid.index(i, j)]).collect();
            sides.sort_unstable();
            sides.dedup();
            sides
        };
        let sites: Vec<Vec<usize>> = cells.iter().map(|at| joins(*at)).collect();
        let drift = cells.len() / (3 * (plan.len() + 1));
        let mut cut: Vec<Lattice> = Vec::new();
        let mut bridges: Vec<Span> = Vec::new();
        for (percent, spanned) in plan {
            let nominal = cells.len() * percent / 100;
            let window = nominal.saturating_sub(drift)..=(nominal + drift).min(cells.len() - 1);
            let bridge = window
                .clone()
                .filter(|_| spanned)
                .flat_map(|at| self.spans_near(cells[at]).into_iter().map(move |span| (at, span)))
                .filter(|(_, span)| joins(span.site).len() > 1)
                .min_by_key(|(at, span)| (crowd(span.site) + span.fill.len(), at.abs_diff(nominal), span.site));
            if let Some((_, span)) = bridge {
                bridges.push(span);
                continue;
            }
            // Why: 桥断了只剩浅滩，浅滩先要把还没连上的地连起来；附近没有这样的位置就沿河去找，都连上了再挑开阔的地方。
            let others: Vec<Lattice> = cut.iter().copied().chain(bridges.iter().map(|span| span.site)).collect();
            let free = |at: &usize| {
                sites[*at].len() > 1 && others.iter().all(|other| d2(*other, cells[*at]) > CROSSING_GAP * CROSSING_GAP)
            };
            let parted = |at: &usize| free(at) && sites[*at].iter().any(|land| group[*land] != group[sites[*at][0]]);
            let off = |at: &usize| at.abs_diff(nominal);
            let ease = |at: &usize| (crowd(cells[*at]), off(at));
            let at = (window.clone().filter(parted).min_by_key(ease))
                .or_else(|| (0..cells.len()).filter(parted).min_by_key(off))
                .or_else(|| window.filter(free).min_by_key(ease))
                .or_else(|| (0..cells.len()).filter(free).min_by_key(off))?;
            cut.push(cells[at]);
            for land in &sites[at] {
                let (from, to) = (group[*land], group[sites[at][0]]);
                group.iter_mut().filter(|group| **group == from).for_each(|group| *group = to);
            }
        }
        for (ci, cj) in &cut {
            self.clear_mouth(banks.iter().map(|(di, dj)| (ci + di, cj + dj)).collect());
        }
        self.open_fords(cut, course.width);
        for span in bridges {
            self.lay_bridge(span);
        }
        Some(())
    }

    // 浅滩口上的山脚清掉，车辆才出得来；这一圈和桥头一样只留给过河用。
    fn clear_mouth(&mut self, mouth: Vec<Lattice>) {
        for (i, j) in mouth.iter().filter(|(i, j)| self.grid.contains(*i, *j)) {
            let index = self.grid.index(*i, *j);
            if self.terrain[index] == Terrain::Wall {
                self.terrain[index] = Terrain::Plain;
            }
        }
        self.keep_lane(mouth.into_iter());
    }

    // Why: 桥面要横平竖直，斜着流的河段两头会有几格水伸到桥面外，填成引桥的路基；桥面中间每一排都还有水，河不会断。
    fn span(&self, site: Lattice, level: bool) -> Option<Span> {
        let bridges = self.rules.map.bridges?;
        let (i0, j0, i1, j1) = block_cells(site, self.size_of(StructureKind::Bridge));
        let inset = (i1 - i0 + 1 - bridges.deck_width as i32) / 2;
        let footprint = CellRect { i0, j0, i1, j1 };
        let deck = if level {
            CellRect { j0: j0 + inset, j1: j1 - inset, ..footprint }
        } else {
            CellRect { i0: i0 + inset, i1: i1 - inset, ..footprint }
        };
        let mut fill = Vec::new();
        for (i, j) in bridgeheads(deck).iter().flat_map(|head| head.cells()) {
            let index = self.grid.contains(i, j).then(|| self.grid.index(i, j)).filter(|index| !self.home[*index])?;
            let outside = (i0 - i).max(i - i1).max(j0 - j).max(j - j1);
            match self.terrain[index] {
                Terrain::Plain => {}
                Terrain::River if outside <= EMBANKMENT => fill.push(index),
                _ => return None,
            }
        }
        let is = |i: i32, j: i32, terrain: Terrain| {
            self.grid.contains(i, j) && {
                let index = self.grid.index(i, j);
                let now = if fill.contains(&index) { Terrain::Plain } else { self.terrain[index] };
                now == terrain
            }
        };
        let found = strip(
            footprint,
            bridges.deck_width as i32,
            |i, j| is(i, j, Terrain::Plain),
            |i, j| is(i, j, Terrain::River),
        );
        (found == Some(deck)).then_some(Span { site, deck, fill })
    }

    // 河道上这一点附近放得下桥的位置。
    fn spans_near(&self, at: Lattice) -> Vec<Span> {
        let shifts = -BRIDGE_SHIFT..=BRIDGE_SHIFT;
        let near = shifts.clone().flat_map(|dj| shifts.clone().map(move |di| (at.0 + di, at.1 + dj)));
        let taken: Vec<Lattice> = self.bridges.iter().chain(self.fords.iter().flatten()).copied().collect();
        near.filter(|site| taken.iter().all(|other| d2(*other, *site) > CROSSING_GAP * CROSSING_GAP))
            .flat_map(|site| [true, false].into_iter().filter_map(move |level| self.span(site, level)))
            .collect()
    }

    // 桥和桥头的路留给过河用：不放枢纽和晶矿，后面并山时也不填。
    fn lay_bridge(&mut self, span: Span) {
        for index in span.fill {
            self.terrain[index] = Terrain::Plain;
        }
        let (i0, j0, i1, j1) = block_cells(span.site, self.size_of(StructureKind::Bridge));
        let rects = bridgeheads(span.deck).into_iter().chain([CellRect { i0, j0, i1, j1 }]);
        self.keep_lane(rects.flat_map(|rect| rect.cells()));
        self.bridges.push(span.site);
    }

    fn keep_lane(&mut self, cells: impl Iterator<Item = Lattice>) {
        for (i, j) in cells.filter(|(i, j)| self.grid.contains(*i, *j)) {
            let index = self.grid.index(i, j);
            self.reserved[index] = true;
            self.lanes[index] = true;
        }
    }

    fn lands(&self) -> Lands {
        let blocked: Vec<bool> =
            self.terrain.iter().map(|terrain| matches!(terrain, Terrain::Wall | Terrain::River)).collect();
        let room = self.distances(&blocked);
        let mut of = vec![None; blocked.len()];
        let mut seen: Vec<bool> = room.iter().map(|room| *room < LANE_ROOM).collect();
        let mut count = 0;
        for start in 0..seen.len() {
            if std::mem::replace(&mut seen[start], true) {
                continue;
            }
            let mut land = vec![start];
            let mut next = 0;
            while let Some(index) = land.get(next).copied() {
                next += 1;
                let (i, j) = self.grid.cell(index);
                for (i, j) in [(i - 1, j), (i + 1, j), (i, j - 1), (i, j + 1)] {
                    if self.grid.contains(i, j) && !std::mem::replace(&mut seen[self.grid.index(i, j)], true) {
                        land.push(self.grid.index(i, j));
                    }
                }
            }
            if land.len() * LAND_SHARE >= seen.len() {
                for index in land {
                    of[index] = Some(count);
                }
                count += 1;
            }
        }
        Lands { of, group: (0..count).collect() }
    }
}

// 相邻两队的出生点之间的分界方向，从地图中心朝外。
fn frontiers(side: i32, camps: &[Vec<Lattice>]) -> Vec<Spot> {
    let middle = side / 2;
    let mut cores: Vec<(Lattice, usize)> = camps
        .iter()
        .enumerate()
        .flat_map(|(team, members)| members.iter().map(move |core| ((core.0 - middle, core.1 - middle), team)))
        .collect();
    cores.sort_by(|a, b| clockwise(a.0, b.0));
    (0..cores.len())
        .map(|k| (cores[k], cores[(k + 1) % cores.len()]))
        .filter(|(a, b)| a.1 != b.1)
        .map(|(a, b)| {
            let (a, b) = (unit(spot(a.0)), unit(spot(b.0)));
            unit((b.1 - a.1, a.0 - b.0))
        })
        .collect()
}

// 桥面两头各往外一段、两侧各宽一格的路。
fn bridgeheads(deck: CellRect) -> [CellRect; 2] {
    let CellRect { i0, j0, i1, j1 } = deck;
    if i1 - i0 > j1 - j0 {
        let (j0, j1) = (j0 - 1, j1 + 1);
        [CellRect { i0: i0 - BRIDGEHEAD, j0, i1: i0, j1 }, CellRect { i0: i1, j0, i1: i1 + BRIDGEHEAD, j1 }]
    } else {
        let (i0, i1) = (i0 - 1, i1 + 1);
        [CellRect { i0, j0: j0 - BRIDGEHEAD, i1, j1: j0 }, CellRect { i0, j0: j1, i1, j1: j1 + BRIDGEHEAD }]
    }
}

// 折线按每格一个点重新取样。
fn resampled(points: &[Spot]) -> Vec<Spot> {
    let mut found = vec![points[0]];
    let mut left = UNIT;
    for pair in points.windows(2) {
        let span = (pair[1].0 - pair[0].0, pair[1].1 - pair[0].1);
        let long = length(span);
        let mut at = left;
        while at <= long {
            found.push((pair[0].0 + span.0 * at / long, pair[0].1 + span.1 * at / long));
            at += UNIT;
        }
        left = at - long;
    }
    if let Some(last) = points.last() {
        found.push(*last);
    }
    found
}

// 每个点取前后 reach 个点的平均，两头不动。
fn relaxed(points: &[Spot], reach: usize) -> Vec<Spot> {
    let last = points.len() - 1;
    (0..=last)
        .map(|step| {
            let wide = reach.min(step).min(last - step);
            let window = &points[step - wide..=step + wide];
            let sum = window.iter().fold((0, 0), |sum, point| (sum.0 + point.0, sum.1 + point.1));
            (sum.0 / window.len() as i64, sum.1 / window.len() as i64)
        })
        .collect()
}
