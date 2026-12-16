use snw_protocol::{Point, StructureKind};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Node {
    pub id: u32,
    pub team: u32,
    pub kind: StructureKind,
    pub at: Point,
    pub value: u32,
    pub reach: i32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GridMap {
    pub nodes: Vec<Node>,
    links: Vec<Vec<usize>>,
    pub hops: Vec<Option<u32>>,
    pub stranded: Vec<u32>,
}

struct Search<'a> {
    links: &'a [Vec<usize>],
    cores: &'a [usize],
    value: Vec<u32>,
    order: Vec<u32>,
    low: Vec<u32>,
    subtree: Vec<u32>,
    stranded: Vec<u32>,
    clock: u32,
}

impl Search<'_> {
    fn neighbors(&self, node: usize) -> Vec<usize> {
        let root = self.links.len();
        if node == root {
            return self.cores.to_vec();
        }
        let mut next = self.links[node].clone();
        if self.cores.contains(&node) {
            next.push(root);
        }
        next
    }

    // Why: 从一个连着全部核心的虚拟根出发做深度优先搜索，子树的 low 值到不了父节点之上时，父节点一倒这棵子树就和所有核心断开。
    fn visit(&mut self, node: usize, parent: Option<usize>) {
        self.clock += 1;
        self.order[node] = self.clock;
        self.low[node] = self.clock;
        self.subtree[node] = self.value[node];
        for next in self.neighbors(node) {
            if Some(next) == parent {
                continue;
            }
            if self.order[next] == 0 {
                self.visit(next, Some(node));
                self.low[node] = self.low[node].min(self.low[next]);
                self.subtree[node] += self.subtree[next];
                if self.low[next] >= self.order[node] {
                    self.stranded[node] += self.subtree[next];
                }
            } else {
                self.low[node] = self.low[node].min(self.order[next]);
            }
        }
    }
}

impl GridMap {
    // Why: 规则 4.1 和 11.4：两端上限不同时取较大的；clear 判断中心之间的线段是否穿过岩壁。
    pub fn build(nodes: Vec<Node>, clear: impl Fn(Point, Point) -> bool) -> GridMap {
        let count = nodes.len();
        let mut links = vec![Vec::new(); count];
        for a in 0..count {
            for b in a + 1..count {
                let (first, second) = (&nodes[a], &nodes[b]);
                let reach = i64::from(first.reach.max(second.reach));
                let (dx, dy) = (i64::from(first.at.x - second.at.x), i64::from(first.at.y - second.at.y));
                if first.team == second.team && dx * dx + dy * dy <= reach * reach && clear(first.at, second.at) {
                    links[a].push(b);
                    links[b].push(a);
                }
            }
        }
        let cores: Vec<usize> = (0..count).filter(|index| nodes[*index].kind == StructureKind::Core).collect();
        let hops = GridMap::hops(&links, &cores);
        let mut search = Search {
            links: &links,
            cores: &cores,
            value: nodes.iter().map(|node| node.value).chain([0]).collect(),
            order: vec![0; count + 1],
            low: vec![0; count + 1],
            subtree: vec![0; count + 1],
            stranded: vec![0; count + 1],
            clock: 0,
        };
        search.visit(count, None);
        let mut stranded = search.stranded;
        stranded.truncate(count);
        GridMap { nodes, links, hops, stranded }
    }

    fn hops(links: &[Vec<usize>], cores: &[usize]) -> Vec<Option<u32>> {
        let mut hops = vec![None; links.len()];
        let mut frontier: Vec<usize> = cores.to_vec();
        for core in cores {
            hops[*core] = Some(0);
        }
        let mut depth = 0;
        while !frontier.is_empty() {
            depth += 1;
            let mut next = Vec::new();
            for node in frontier {
                for other in &links[node] {
                    if hops[*other].is_none() {
                        hops[*other] = Some(depth);
                        next.push(*other);
                    }
                }
            }
            frontier = next;
        }
        hops
    }

    pub fn index_of(&self, id: u32) -> Option<usize> {
        self.nodes.iter().position(|node| node.id == id)
    }

    pub fn neighbors(&self, index: usize) -> &[usize] {
        &self.links[index]
    }

    pub fn powered(&self, index: usize) -> bool {
        self.hops[index].is_some()
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    pub fn upstream(&self, index: usize) -> Option<usize> {
        let depth = self.hops[index]?.checked_sub(1)?;
        self.links[index].iter().copied().filter(|other| self.hops[*other] == Some(depth)).min()
    }

    pub fn weakest(&self) -> Option<usize> {
        (0..self.len())
            .filter(|index| self.stranded[*index] > 0 && self.nodes[*index].kind != StructureKind::Core)
            .max_by_key(|index| (self.stranded[*index], std::cmp::Reverse(self.nodes[*index].id)))
    }
}
