const GOLDEN_GAMMA: u64 = 0x9E37_79B9_7F4A_7C15;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stream {
    Map,
    Storm,
    EntityId,
    Numbering,
    Bot,
}

impl Stream {
    const fn tag(self) -> u64 {
        match self {
            Stream::Map => 1,
            Stream::Storm => 2,
            Stream::EntityId => 3,
            Stream::Numbering => 4,
            Stream::Bot => 5,
        }
    }
}

fn splitmix64(state: &mut u64) -> u64 {
    *state = state.wrapping_add(GOLDEN_GAMMA);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rng {
    state: [u64; 4],
}

impl Rng {
    pub fn from_seed(seed: u64) -> Rng {
        let mut mixer = seed;
        let state = [splitmix64(&mut mixer), splitmix64(&mut mixer), splitmix64(&mut mixer), splitmix64(&mut mixer)];
        Rng { state }
    }

    pub fn derive(seed: u64, stream: Stream, index: u64) -> Rng {
        let mut mixer = seed;
        let stream_seed = splitmix64(&mut mixer) ^ stream.tag().wrapping_mul(GOLDEN_GAMMA);
        let mut mixer = stream_seed;
        let index_seed = splitmix64(&mut mixer) ^ index;
        Rng::from_seed(index_seed)
    }

    pub fn next_u64(&mut self) -> u64 {
        let result = self.state[1].wrapping_mul(5).rotate_left(7).wrapping_mul(9);
        let shifted = self.state[1] << 17;
        self.state[2] ^= self.state[0];
        self.state[3] ^= self.state[1];
        self.state[1] ^= self.state[2];
        self.state[0] ^= self.state[3];
        self.state[2] ^= shifted;
        self.state[3] = self.state[3].rotate_left(45);
        result
    }

    fn next_u32(&mut self) -> u32 {
        (self.next_u64() >> 32) as u32
    }

    pub fn below(&mut self, bound: u32) -> u32 {
        assert!(bound > 0, "below 的上界必须大于 0");
        let mut product = u64::from(self.next_u32()) * u64::from(bound);
        let mut low = product as u32;
        if low < bound {
            let threshold = bound.wrapping_neg() % bound;
            while low < threshold {
                product = u64::from(self.next_u32()) * u64::from(bound);
                low = product as u32;
            }
        }
        (product >> 32) as u32
    }

    pub fn range(&mut self, low: u32, high: u32) -> u32 {
        assert!(low <= high, "range 的下界大于上界");
        match (high - low).checked_add(1) {
            Some(span) => low + self.below(span),
            None => self.next_u32(),
        }
    }

    pub fn chance_pct(&mut self, pct: u32) -> bool {
        self.below(100) < pct
    }

    pub fn shuffle<T>(&mut self, items: &mut [T]) {
        for last in (1..items.len()).rev() {
            let pick = self.below(last as u32 + 1) as usize;
            items.swap(last, pick);
        }
    }

    pub fn pick<'a, T>(&mut self, items: &'a [T]) -> Option<&'a T> {
        if items.is_empty() {
            return None;
        }
        Some(&items[self.below(items.len() as u32) as usize])
    }
}
