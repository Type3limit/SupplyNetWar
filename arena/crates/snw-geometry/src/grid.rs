pub const CELL: i32 = 1000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Point {
        Point { x, y }
    }

    pub const fn d2(self, other: Point) -> i64 {
        let dx = (self.x - other.x) as i64;
        let dy = (self.y - other.y) as i64;
        dx * dx + dy * dy
    }

    pub const fn offset(self, dx: i32, dy: i32) -> Point {
        Point { x: self.x + dx, y: self.y + dy }
    }

    pub const fn cell(self) -> (i32, i32) {
        (self.x.div_euclid(CELL), self.y.div_euclid(CELL))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Grid {
    pub side: i32,
}

impl Grid {
    pub const fn new(side: i32) -> Grid {
        Grid { side }
    }

    pub const fn cells(self) -> usize {
        (self.side * self.side) as usize
    }

    pub const fn extent(self) -> i32 {
        self.side * CELL
    }

    pub const fn contains(self, i: i32, j: i32) -> bool {
        i >= 0 && j >= 0 && i < self.side && j < self.side
    }

    pub const fn index(self, i: i32, j: i32) -> usize {
        (j * self.side + i) as usize
    }

    pub const fn cell(self, index: usize) -> (i32, i32) {
        let index = index as i32;
        (index % self.side, index / self.side)
    }

    pub const fn center(self, index: usize) -> Point {
        let (i, j) = self.cell(index);
        cell_center(i, j)
    }

    pub fn index_of(self, point: Point) -> Option<usize> {
        let (i, j) = point.cell();
        self.contains(i, j).then(|| self.index(i, j))
    }

    pub const fn map_center(self) -> Point {
        Point::new(self.side * CELL / 2, self.side * CELL / 2)
    }
}

pub const fn cell_center(i: i32, j: i32) -> Point {
    Point::new(i * CELL + CELL / 2, j * CELL + CELL / 2)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BitGrid {
    side: usize,
    words_per_row: usize,
    words: Vec<u64>,
}

impl BitGrid {
    pub fn new(side: usize) -> BitGrid {
        let words_per_row = side.div_ceil(64);
        BitGrid { side, words_per_row, words: vec![0; words_per_row * side] }
    }

    pub fn side(&self) -> usize {
        self.side
    }

    pub fn words_per_row(&self) -> usize {
        self.words_per_row
    }

    pub fn words(&self) -> &[u64] {
        &self.words
    }

    pub fn words_mut(&mut self) -> &mut [u64] {
        &mut self.words
    }

    pub fn clear(&mut self) {
        self.words.fill(0);
    }

    fn slot(&self, cell: usize) -> (usize, u32) {
        let (x, y) = (cell % self.side, cell / self.side);
        (y * self.words_per_row + x / 64, (x % 64) as u32)
    }

    pub fn get(&self, cell: usize) -> bool {
        let (word, bit) = self.slot(cell);
        self.words[word] >> bit & 1 == 1
    }

    pub fn set(&mut self, cell: usize) {
        let (word, bit) = self.slot(cell);
        self.words[word] |= 1 << bit;
    }

    pub fn unset(&mut self, cell: usize) {
        let (word, bit) = self.slot(cell);
        self.words[word] &= !(1 << bit);
    }

    pub fn copy_from(&mut self, other: &BitGrid) {
        self.words.copy_from_slice(&other.words);
    }

    pub fn subtract(&mut self, other: &BitGrid) {
        for (word, removed) in self.words.iter_mut().zip(&other.words) {
            *word &= !removed;
        }
    }

    pub fn union_with(&mut self, other: &BitGrid) {
        for (word, extra) in self.words.iter_mut().zip(&other.words) {
            *word |= *extra;
        }
    }

    pub fn set_span(&mut self, y: usize, first: usize, last: usize) {
        let row = y * self.words_per_row;
        let mut x = first;
        while x <= last {
            let word = x / 64;
            let low = x % 64;
            let high = if last / 64 == word { last % 64 } else { 63 };
            let width = high - low + 1;
            let mask = if width == 64 { u64::MAX } else { ((1_u64 << width) - 1) << low };
            self.words[row + word] |= mask;
            x = (word + 1) * 64;
        }
    }

    pub fn for_each_new(&self, seen: &BitGrid, mut visit: impl FnMut(usize)) {
        for y in 0..self.side {
            for word in 0..self.words_per_row {
                let index = y * self.words_per_row + word;
                let mut fresh = self.words[index] & !seen.words[index];
                while fresh != 0 {
                    let bit = fresh.trailing_zeros() as usize;
                    visit(y * self.side + word * 64 + bit);
                    fresh &= fresh - 1;
                }
            }
        }
    }

    pub fn count(&self) -> u32 {
        self.words.iter().map(|word| word.count_ones()).sum()
    }
}
