use std::cmp::Reverse;
use std::collections::BinaryHeap;

use snw_core::World;
use snw_protocol::StructureKind;

pub const NO_STRUCTURE: u32 = 0;
const UNVISITED: u32 = u32::MAX;

#[derive(Clone, Debug, Default)]
pub struct Network {
    toward: Vec<u32>,
    cut: Vec<u16>,
    local: Vec<u32>,
    nodes: Vec<usize>,
    start: Vec<usize>,
    edges: Vec<(u32, u64)>,
    degree: Vec<usize>,
    distance: Vec<u64>,
    heap: BinaryHeap<Reverse<(u64, u32)>>,
    disc: Vec<u32>,
    low: Vec<u32>,
    size: Vec<u32>,
    parent: Vec<u32>,
    stack: Vec<(u32, usize)>,
}

fn length(world: &World, a: usize, b: usize) -> u64 {
    world.structures[a].pos.d2(world.structures[b].pos).unsigned_abs().isqrt()
}

impl Network {
    pub fn toward(&self, index: usize) -> u32 {
        self.toward[index]
    }

    pub fn cut(&self, index: usize) -> u16 {
        self.cut[index]
    }

    // Why: 去核心的下一跳和割点数只用于画面（《引擎实现说明》8.3）；选了某支队伍的视角时只算这支队伍的，别的队伍的电网结构不外泄。
    pub fn analyse(&mut self, world: &World, links: &[(u32, u32)], perspective: u32) {
        let count = world.structures.len();
        self.toward.clear();
        self.toward.resize(count, NO_STRUCTURE);
        self.cut.clear();
        self.cut.resize(count, 0);
        for team in world.teams.iter().map(|team| team.id).filter(|team| perspective == 0 || *team == perspective) {
            self.analyse_team(world, links, team);
        }
    }

    fn index_of(world: &World, id: u32) -> Option<usize> {
        world.structures.binary_search_by_key(&id, |structure| structure.id).ok()
    }

    fn build_graph(&mut self, world: &World, links: &[(u32, u32)], team: u32) {
        self.local.clear();
        self.local.resize(world.structures.len(), UNVISITED);
        self.nodes.clear();
        for (index, structure) in world.structures.iter().enumerate() {
            if structure.team == team && structure.built {
                self.local[index] = self.nodes.len() as u32;
                self.nodes.push(index);
            }
        }
        let root = self.nodes.len();
        let pairs = || {
            links.iter().filter_map(|(a, b)| {
                let (a, b) = (Self::index_of(world, *a)?, Self::index_of(world, *b)?);
                (world.structures[a].team == team).then_some((a, b))
            })
        };
        self.degree.clear();
        self.degree.resize(root + 1, 0);
        for (a, b) in pairs() {
            self.degree[self.local[a] as usize] += 1;
            self.degree[self.local[b] as usize] += 1;
        }
        for node in 0..root {
            if world.structures[self.nodes[node]].kind == StructureKind::Core {
                self.degree[node] += 1;
                self.degree[root] += 1;
            }
        }
        self.start.clear();
        self.start.push(0);
        for node in 0..=root {
            let next = self.start[node] + self.degree[node];
            self.start.push(next);
        }
        self.edges.clear();
        self.edges.resize(self.start[root + 1], (0, 0));
        self.degree.iter_mut().for_each(|filled| *filled = 0);
        let mut add = |edges: &mut Vec<(u32, u64)>, from: usize, to: usize, length: u64| {
            edges[self.start[from] + self.degree[from]] = (to as u32, length);
            self.degree[from] += 1;
        };
        for (a, b) in pairs() {
            let (la, lb) = (self.local[a] as usize, self.local[b] as usize);
            let span = length(world, a, b);
            add(&mut self.edges, la, lb, span);
            add(&mut self.edges, lb, la, span);
        }
        for node in 0..root {
            if world.structures[self.nodes[node]].kind == StructureKind::Core {
                add(&mut self.edges, node, root, 0);
                add(&mut self.edges, root, node, 0);
            }
        }
        for node in 0..=root {
            self.edges[self.start[node]..self.start[node + 1]].sort_unstable();
        }
    }

    fn neighbours(&self, node: usize) -> &[(u32, u64)] {
        &self.edges[self.start[node]..self.start[node + 1]]
    }

    fn analyse_team(&mut self, world: &World, links: &[(u32, u32)], team: u32) {
        self.build_graph(world, links, team);
        let root = self.nodes.len();
        self.shortest_routes(root);
        for node in 0..root {
            let index = self.nodes[node];
            if self.distance[node] == u64::MAX || world.structures[index].kind == StructureKind::Core {
                continue;
            }
            let next = self
                .neighbours(node)
                .iter()
                .filter(|(other, span)| {
                    (*other as usize) < root
                        && self.distance[*other as usize].saturating_add(*span) == self.distance[node]
                })
                .map(|(other, _)| *other as usize)
                .min();
            if let Some(next) = next {
                self.toward[index] = world.structures[self.nodes[next]].id;
            }
        }
        self.articulation(world, root);
    }

    fn shortest_routes(&mut self, root: usize) {
        self.distance.clear();
        self.distance.resize(root + 1, u64::MAX);
        self.heap.clear();
        self.distance[root] = 0;
        self.heap.push(Reverse((0, root as u32)));
        while let Some(Reverse((distance, node))) = self.heap.pop() {
            let node = node as usize;
            if distance > self.distance[node] {
                continue;
            }
            for &(other, span) in &self.edges[self.start[node]..self.start[node + 1]] {
                let reached = distance + span;
                if reached < self.distance[other as usize] {
                    self.distance[other as usize] = reached;
                    self.heap.push(Reverse((reached, other)));
                }
            }
        }
    }

    // Why: 以一个连着本队所有核心的虚拟根做深度优先搜索，子树的 low 不早于父节点的发现序时，去掉父节点就把整棵子树和核心断开。
    fn articulation(&mut self, world: &World, root: usize) {
        let total = root + 1;
        self.disc.clear();
        self.disc.resize(total, UNVISITED);
        self.low.clear();
        self.low.resize(total, UNVISITED);
        self.size.clear();
        self.size.resize(total, 1);
        self.parent.clear();
        self.parent.resize(total, UNVISITED);
        self.stack.clear();
        self.disc[root] = 0;
        self.low[root] = 0;
        self.stack.push((root as u32, self.start[root]));
        let mut time = 1;
        while let Some(&(node, cursor)) = self.stack.last() {
            let node = node as usize;
            if cursor < self.start[node + 1] {
                self.stack.last_mut().expect("栈非空").1 += 1;
                let other = self.edges[cursor].0 as usize;
                if self.disc[other] == UNVISITED {
                    self.parent[other] = node as u32;
                    self.disc[other] = time;
                    self.low[other] = time;
                    time += 1;
                    self.stack.push((other as u32, self.start[other]));
                } else if other as u32 != self.parent[node] {
                    self.low[node] = self.low[node].min(self.disc[other]);
                }
                continue;
            }
            self.stack.pop();
            let Some(&(above, _)) = self.stack.last() else {
                continue;
            };
            let above = above as usize;
            self.low[above] = self.low[above].min(self.low[node]);
            self.size[above] += self.size[node];
            let index = self.nodes.get(above).copied();
            if let Some(index) = index.filter(|_| self.low[node] >= self.disc[above])
                && world.structures[index].kind != StructureKind::Core
            {
                self.cut[index] = self.cut[index].saturating_add(self.size[node] as u16);
            }
        }
    }
}
