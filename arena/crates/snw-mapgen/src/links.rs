use std::collections::VecDeque;

use snw_geometry::grid::{CELL, Point};
use snw_geometry::line::segment_enters;
use snw_protocol::{StructureKind, Terrain};

use crate::draft::Draft;
use crate::lattice::{Lattice, Prefix, block_cells, d2};

const LINK_LATTICE: i32 = 4;

struct Nodes {
    points: Vec<Lattice>,
    bucket: i32,
    span: i32,
    buckets: Vec<Vec<usize>>,
}

impl Nodes {
    fn new(points: Vec<Lattice>, side: i32, bucket: i32) -> Nodes {
        let span = side / bucket + 1;
        let mut buckets = vec![Vec::new(); (span * span) as usize];
        for (index, point) in points.iter().enumerate() {
            buckets[(point.1 / bucket * span + point.0 / bucket) as usize].push(index);
        }
        Nodes { points, bucket, span, buckets }
    }

    fn around(&self, point: Lattice) -> impl Iterator<Item = usize> + '_ {
        let (bi, bj) = (point.0 / self.bucket, point.1 / self.bucket);
        (bj - 1..=bj + 1)
            .flat_map(move |j| (bi - 1..=bi + 1).map(move |i| (i, j)))
            .filter(|(i, j)| *i >= 0 && *j >= 0 && *i < self.span && *j < self.span)
            .flat_map(move |(i, j)| self.buckets[(j * self.span + i) as usize].iter().copied())
    }
}

fn to_point(lattice: Lattice) -> Point {
    Point::new(lattice.0 * CELL, lattice.1 * CELL)
}

impl Draft<'_> {
    fn sees(&self, a: Lattice, b: Lattice) -> bool {
        let link = i64::from(self.rules.network.link_range);
        let wall = |i: i32, j: i32| self.grid.contains(i, j) && self.terrain[self.grid.index(i, j)] == Terrain::Wall;
        d2(a, b) * i64::from(CELL) * i64::from(CELL) <= link * link && !segment_enters(to_point(a), to_point(b), wall)
    }

    // Why: 《引擎实现说明》第 5 节第 6 步：每隔 4 格的格点之外，坡道口另加一个节点，斜放的格点常常对不上 4 格宽的坡道。
    fn relay_sites(&self) -> Vec<Lattice> {
        let relay = self.size_of(StructureKind::Relay);
        let blocked = Prefix::new(self.grid, |cell| self.terrain[cell] != Terrain::Plain || self.occupied[cell]);
        let high = Prefix::new(self.grid, |cell| self.high[cell]);
        let area = (relay * relay) as u32;
        let fits = |point: &Lattice| {
            let rect = block_cells(*point, relay);
            blocked.clear(rect) && high.count(rect).is_some_and(|count| count == 0 || count == area)
        };
        let count = self.grid.side / LINK_LATTICE + 1;
        let lattice = (0..count).flat_map(|b| (0..count).map(move |a| (a * LINK_LATTICE, b * LINK_LATTICE)));
        let mouths = self.plateaus.iter().flat_map(|plateau| plateau.ramp_mouths());
        let mut sites: Vec<Lattice> = lattice.chain(mouths).filter(fits).collect();
        sites.sort_unstable();
        sites.dedup();
        sites
    }

    pub(crate) fn linked(&self, targets: &[Lattice]) -> bool {
        let bucket = (self.rules.network.link_range as i32 / CELL).max(1);
        let nodes = Nodes::new(self.relay_sites(), self.grid.side, bucket);
        let origin = self.cores[0];
        let mut reached = vec![false; nodes.points.len()];
        let mut queue: VecDeque<usize> =
            nodes.around(origin).filter(|index| self.sees(origin, nodes.points[*index])).collect();
        for index in &queue {
            reached[*index] = true;
        }
        while let Some(index) = queue.pop_front() {
            let point = nodes.points[index];
            for next in nodes.around(point) {
                if !reached[next] && self.sees(point, nodes.points[next]) {
                    reached[next] = true;
                    queue.push_back(next);
                }
            }
        }
        targets.iter().all(|target| {
            self.sees(*target, origin)
                || nodes.around(*target).any(|index| reached[index] && self.sees(*target, nodes.points[index]))
        })
    }
}
