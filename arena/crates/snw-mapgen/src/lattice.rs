use snw_geometry::grid::Grid;

pub type Lattice = (i32, i32);

pub fn d2(a: Lattice, b: Lattice) -> i64 {
    let dx = i64::from(a.0 - b.0);
    let dy = i64::from(a.1 - b.1);
    dx * dx + dy * dy
}

pub fn center_d2_quad(grid: Grid, cell: usize, point: Lattice) -> i64 {
    let (i, j) = grid.cell(cell);
    let dx = i64::from(2 * i + 1 - 2 * point.0);
    let dy = i64::from(2 * j + 1 - 2 * point.1);
    dx * dx + dy * dy
}

pub fn within_cells(grid: Grid, cell: usize, point: Lattice, radius: i32) -> bool {
    let reach = i64::from(2 * radius);
    center_d2_quad(grid, cell, point) <= reach * reach
}

pub fn disc(radius: i32) -> Vec<(i32, i32)> {
    let limit = i64::from(radius) * i64::from(radius);
    let mut offsets = Vec::new();
    for dy in -radius..=radius {
        for dx in -radius..=radius {
            if i64::from(dx * dx + dy * dy) <= limit {
                offsets.push((dx, dy));
            }
        }
    }
    offsets
}

pub fn block_cells(center: Lattice, size: i32) -> (i32, i32, i32, i32) {
    let half = size / 2;
    (center.0 - half, center.1 - half, center.0 + half - 1, center.1 + half - 1)
}

#[derive(Clone, Debug)]
pub struct Prefix {
    side: i32,
    sums: Vec<u32>,
}

impl Prefix {
    pub fn new(grid: Grid, marked: impl Fn(usize) -> bool) -> Prefix {
        let side = grid.side;
        let width = (side + 1) as usize;
        let mut sums = vec![0_u32; width * width];
        for j in 0..side {
            let mut row = 0;
            for i in 0..side {
                row += u32::from(marked(grid.index(i, j)));
                let at = (j as usize + 1) * width + i as usize + 1;
                sums[at] = sums[at - width] + row;
            }
        }
        Prefix { side, sums }
    }

    pub fn clear(&self, rect: (i32, i32, i32, i32)) -> bool {
        self.count(rect) == Some(0)
    }

    pub fn count(&self, rect: (i32, i32, i32, i32)) -> Option<u32> {
        let (i0, j0, i1, j1) = rect;
        if i0 < 0 || j0 < 0 || i1 >= self.side || j1 >= self.side {
            return None;
        }
        let width = (self.side + 1) as usize;
        let at = |i: i32, j: i32| self.sums[j as usize * width + i as usize];
        Some(at(i1 + 1, j1 + 1) + at(i0, j0) - at(i0, j1 + 1) - at(i1 + 1, j0))
    }
}
