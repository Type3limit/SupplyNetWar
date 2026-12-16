use snw_geometry::fixed::isqrt;
use snw_protocol::rng::Rng;
use snw_protocol::{StructureKind, Terrain};

use crate::draft::Draft;
use crate::lattice::{Lattice, Prefix, center_d2_quad};

// Why: 《引擎实现说明》第 5 节：坡道外清出 6 格通道，坡道口不会被岩壁团堵死。
pub const CORRIDOR: i32 = 6;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plateau {
    pub center: Lattice,
    pub radius: i32,
    pub ramps: Vec<(i32, i32)>,
    pub spawn: usize,
}

impl Plateau {
    pub fn ramp_mouths(&self) -> impl Iterator<Item = Lattice> + '_ {
        let reach = self.radius + 2;
        self.ramps.iter().map(move |(ui, uj)| (self.center.0 + ui * reach, self.center.1 + uj * reach))
    }
}

// 圆内每一行的格子：(行偏移, 列偏移下限, 列偏移上限)，格子中心到格点的距离不超过 reach。
fn disc_rows(reach: i32) -> Vec<(i32, i32, i32)> {
    let limit = 4 * i64::from(reach) * i64::from(reach);
    (-reach - 1..=reach)
        .filter_map(|dj| {
            let dy = i64::from(2 * dj + 1);
            let room = limit - dy * dy;
            (room >= 0).then(|| {
                let span = isqrt(room) as i32;
                (dj, -((span + 1) / 2), (span - 1).div_euclid(2))
            })
        })
        .filter(|(_, low, high)| low <= high)
        .collect()
}

fn plateau_fits(blockers: &Prefix, rows: &[(i32, i32, i32)], center: Lattice) -> bool {
    rows.iter().all(|(dj, low, high)| blockers.clear((center.0 + low, center.1 + dj, center.0 + high, center.1 + dj)))
}

// Why: 坡道只开在四个轴向上，坡道口的中继塔正好放得进坡道、连到台地中央的线沿着格线走。
fn axis_toward(from: Lattice, to: Lattice) -> (i32, i32) {
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    if dx.abs() >= dy.abs() { (dx.signum(), 0) } else { (0, dy.signum()) }
}

struct Ring {
    radius: i64,
    cliff: i64,
    ramp_width: i64,
}

impl Ring {
    // 坐标都按半格计：rel 是格子中心相对台地中心的两倍。
    fn on_ramp(&self, rel: (i64, i64), ramps: &[(i32, i32)], start: i64, end: i64, width: i64) -> bool {
        ramps.iter().any(|(ui, uj)| {
            let along = rel.0 * i64::from(*ui) + rel.1 * i64::from(*uj);
            let across = (rel.0 * i64::from(*uj) - rel.1 * i64::from(*ui)).abs();
            along > start && along <= end && across <= width
        })
    }
}

impl Draft<'_> {
    fn zone(&self, radius: i32) -> i32 {
        radius + self.rules.map.cliff_width as i32 + CORRIDOR
    }

    fn plateau_blockers(&self) -> Prefix {
        Prefix::new(self.grid, |cell| {
            self.terrain[cell] == Terrain::River || self.open_ground[cell] || self.reserved[cell] || self.occupied[cell]
        })
    }

    // Why: 《引擎实现说明》第 5 节：台地枢纽只在抬得起来的位置里选，放完立刻抬起，后面的枢纽和矿脉都按抬起后的路程来配平。
    pub fn place_high_hubs(&mut self, rng: &mut Rng, spread_pct: u32) -> Option<()> {
        let size = self.size_of(StructureKind::Hubstation);
        let map = &self.rules.map;
        for _ in 0..map.high_hubs_per_player {
            let radius = rng.range(map.plateau_radius_min, map.plateau_radius_max) as i32;
            let ramps = rng.range(map.ramp_count_min, map.ramp_count_max);
            let band = i64::from(self.zone(radius));
            let rows = disc_rows(self.zone(radius));
            let blockers = self.plateau_blockers();
            let allowed = move |draft: &Draft, core: usize, center: Lattice| {
                draft.hub_in_band(core, center, spread_pct, band) && plateau_fits(&blockers, &rows, center)
            };
            let spacing = 2 * self.zone(radius) + 2;
            let hubs = self.place_matched(rng, size, Terrain::Hub, 0, &allowed, |_| 0, spacing)?;
            for (spawn, hub) in hubs.into_iter().enumerate() {
                self.raise(hub, radius, ramps, spawn);
            }
            self.fill_unreachable()?;
            self.build_passability();
            self.measure_paths()?;
        }
        Some(())
    }

    fn raise(&mut self, center: Lattice, radius: i32, ramp_count: u32, spawn: usize) {
        let toward = axis_toward(center, self.cores[spawn]);
        let ramps = if ramp_count >= 2 { vec![toward, (-toward.0, -toward.1)] } else { vec![toward] };
        let ring = Ring {
            radius: 2 * i64::from(radius),
            cliff: 2 * i64::from(self.rules.map.cliff_width),
            ramp_width: i64::from(self.rules.map.ramp_width),
        };
        let edge = ring.radius + ring.cliff;
        let cells = disc_rows(self.zone(radius))
            .into_iter()
            .flat_map(|(dj, low, high)| (low..=high).map(move |di| (center.0 + di, center.1 + dj)));
        for (i, j) in cells {
            let index = self.grid.index(i, j);
            let rel = (i64::from(2 * i + 1 - 2 * center.0), i64::from(2 * j + 1 - 2 * center.1));
            let d2 = center_d2_quad(self.grid, index, center);
            self.reserved[index] = true;
            if d2 <= ring.radius * ring.radius {
                self.high[index] = true;
                if self.terrain[index] == Terrain::Wall {
                    self.terrain[index] = Terrain::Plain;
                }
            } else if d2 <= edge * edge {
                let gap = ring.on_ramp(rel, &ramps, 0, i64::MAX, ring.ramp_width);
                self.terrain[index] = if gap { Terrain::Plain } else { Terrain::Wall };
                if gap {
                    self.ramp_cells.push(index);
                }
            } else if self.terrain[index] == Terrain::Wall
                && ring.on_ramp(rel, &ramps, edge, edge + 2 * i64::from(CORRIDOR), ring.ramp_width + 2)
            {
                self.terrain[index] = Terrain::Plain;
            }
        }
        self.plateaus.push(Plateau { center, radius, ramps, spawn });
    }
}
