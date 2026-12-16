use crate::grid::Point;

// Why: 条目自带位置、大小和标记，扫描时读连续的小数组，不必逐个访问调用方的大结构体。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Entry {
    pub index: u32,
    pub extent: i32,
    pub pos: Point,
    pub tag: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SpatialHash {
    bucket: i32,
    columns: i32,
    rows: i32,
    starts: Vec<u32>,
    cursor: Vec<u32>,
    masks: Vec<u64>,
    items: Vec<Entry>,
    slots: Vec<u32>,
}

impl SpatialHash {
    pub fn new(extent: i32, bucket: i32) -> SpatialHash {
        let columns = extent.div_euclid(bucket) + 1;
        let rows = columns;
        let buckets = (columns * rows) as usize;
        SpatialHash {
            bucket,
            columns,
            rows,
            starts: vec![0; buckets + 1],
            cursor: Vec::new(),
            masks: vec![0; buckets],
            items: Vec::new(),
            slots: Vec::new(),
        }
    }

    fn bucket_of(&self, point: Point) -> usize {
        let column = point.x.div_euclid(self.bucket).clamp(0, self.columns - 1);
        let row = point.y.div_euclid(self.bucket).clamp(0, self.rows - 1);
        (row * self.columns + column) as usize
    }

    pub fn rebuild(&mut self, entries: &[Entry]) {
        self.starts.fill(0);
        self.masks.fill(0);
        self.slots.clear();
        for entry in entries {
            let slot = self.bucket_of(entry.pos);
            self.slots.push(slot as u32);
            self.starts[slot + 1] += 1;
            self.masks[slot] |= entry.tag;
        }
        for index in 1..self.starts.len() {
            self.starts[index] += self.starts[index - 1];
        }
        self.items.clear();
        self.items.extend_from_slice(entries);
        self.cursor.clone_from(&self.starts);
        for (entry, slot) in entries.iter().zip(&self.slots) {
            let position = &mut self.cursor[*slot as usize];
            self.items[*position as usize] = *entry;
            *position += 1;
        }
    }

    fn corners(&self, low: Point, high: Point) -> (i32, i32, i32, i32) {
        let c0 = low.x.div_euclid(self.bucket).clamp(0, self.columns - 1);
        let r0 = low.y.div_euclid(self.bucket).clamp(0, self.rows - 1);
        let c1 = high.x.div_euclid(self.bucket).clamp(0, self.columns - 1);
        let r1 = high.y.div_euclid(self.bucket).clamp(0, self.rows - 1);
        (c0, r0, c1, r1)
    }

    fn spans(&self, low: Point, high: Point) -> impl Iterator<Item = &[Entry]> {
        let (c0, r0, c1, r1) = self.corners(low, high);
        (r0..=r1).map(move |row| {
            let first = (row * self.columns + c0) as usize;
            let last = (row * self.columns + c1) as usize;
            &self.items[self.starts[first] as usize..self.starts[last + 1] as usize]
        })
    }

    pub fn query(&self, low: Point, high: Point, mut visit: impl FnMut(&Entry)) {
        for span in self.spans(low, high) {
            span.iter().for_each(&mut visit);
        }
    }

    pub fn query_around(&self, center: Point, reach: i32, visit: impl FnMut(&Entry)) {
        self.query(center.offset(-reach, -reach), center.offset(reach, reach), visit);
    }

    pub fn buckets_around(&self, center: Point, reach: i32) -> impl Iterator<Item = (u64, &[Entry])> {
        let (c0, r0, c1, r1) = self.corners(center.offset(-reach, -reach), center.offset(reach, reach));
        (r0..=r1).flat_map(move |row| {
            (c0..=c1).map(move |column| {
                let bucket = (row * self.columns + column) as usize;
                (self.masks[bucket], &self.items[self.starts[bucket] as usize..self.starts[bucket + 1] as usize])
            })
        })
    }
}
