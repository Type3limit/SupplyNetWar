use std::collections::VecDeque;

use snw_geometry::route::{UNREACHABLE, step_allowed};
use snw_protocol::Terrain;

use crate::draft::{COMPASS, Draft, FAR_ORE, NEAR_ORE};
use crate::lattice::{Lattice, center_d2_quad, d2};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Metric {
    NearOre,
    FarOre,
    HubPath(usize),
    EnemyCorePath,
    Exits,
    BuildableArea,
}

#[derive(Clone, Debug, Default)]
struct Side {
    ratios: Vec<(Metric, u64)>,
    exits: u64,
    members: u64,
}

impl Side {
    fn add(&mut self, metric: Metric, value: u64) {
        match self.ratios.iter_mut().find(|(seen, _)| *seen == metric) {
            Some((_, total)) => *total += value,
            None => self.ratios.push((metric, value)),
        }
    }
}

fn compare(sides: &[Side], tolerance: impl Fn(Metric) -> u64) -> Result<(), Metric> {
    for (index, first) in sides.iter().enumerate() {
        for second in &sides[index + 1..] {
            for ((metric, a), (_, b)) in first.ratios.iter().zip(&second.ratios) {
                if !within_ratio(*a, first.members, *b, second.members, tolerance(*metric)) {
                    return Err(*metric);
                }
            }
            let exits_gap = (first.exits * second.members).abs_diff(second.exits * first.members);
            if exits_gap > first.members * second.members {
                return Err(Metric::Exits);
            }
        }
    }
    Ok(())
}

// Why: 三方以上混战时，自己那几座以外最近的枢纽多半是邻居的，路程本来就参差；照样卡 fairness_tolerance_pct 要重试几十次。
fn tolerance(draft: &Draft, sides: usize, metric: Metric) -> u64 {
    let map = &draft.rules.map;
    let tolerance = u64::from(map.fairness_tolerance_pct);
    match (metric, map.rival_hub_tolerance_pct) {
        (Metric::HubPath(rank), Some(loose)) if sides > 2 && rank >= map.hubs_per_player as usize => u64::from(loose),
        _ if map.paired_duel && draft.cores.len() == 2 => tolerance.div_ceil(2),
        _ => tolerance,
    }
}

pub(crate) fn check_homes(draft: &Draft, groups: &[Vec<Lattice>]) -> Result<(), Metric> {
    let mut sides = Vec::with_capacity(groups.len());
    for members in groups {
        let mut side = Side::default();
        for core in members {
            let (exits, buildable) = home_shape(draft, *core);
            side.exits += exits;
            side.add(Metric::BuildableArea, buildable);
            side.members += 1;
        }
        sides.push(side);
    }
    compare(&sides, |metric| tolerance(draft, groups.len(), metric))
}

pub(crate) fn check_resources(draft: &Draft, groups: &[Vec<Lattice>]) -> Result<(), Metric> {
    let ranks = (draft.rules.map.hubs_per_player + draft.rules.map.hubs_extra) as usize;
    let radius = i64::from(draft.rules.map.home_clear_radius);
    let grid = draft.grid;
    let mut sides = Vec::with_capacity(groups.len());
    let mut core = 0;
    for (team, members) in groups.iter().enumerate() {
        let mut side = Side::default();
        for _ in members {
            let costs = &draft.costs[core];
            let cost_at = |point: Lattice| costs[grid.index(point.0, point.1)];
            let own = draft.cores[core];
            let counted = draft
                .ores
                .iter()
                .enumerate()
                .filter(|(index, (center, _))| *index >= draft.home_ores || d2(*center, own) <= radius * radius);
            let (mut near, mut far) = (0, 0);
            for (_, (center, reserve)) in counted {
                let path = cost_at(*center);
                near += if path <= NEAR_ORE { u64::from(*reserve) } else { 0 };
                far += if path <= FAR_ORE { u64::from(*reserve) } else { 0 };
            }
            side.add(Metric::NearOre, near);
            side.add(Metric::FarOre, far);
            let mut hub_paths: Vec<u32> = draft.hubs.iter().map(|hub| cost_at(*hub)).collect();
            hub_paths.sort_unstable();
            for rank in 0..ranks {
                let path = *hub_paths.get(rank).ok_or(Metric::HubPath(rank))?;
                if path == UNREACHABLE {
                    return Err(Metric::HubPath(rank));
                }
                side.add(Metric::HubPath(rank), u64::from(path));
            }
            let enemy = groups
                .iter()
                .enumerate()
                .filter(|(other, _)| *other != team)
                .flat_map(|(_, enemies)| enemies.iter())
                .map(|enemy| cost_at(*enemy))
                .min()
                .unwrap_or(UNREACHABLE);
            if enemy == UNREACHABLE {
                return Err(Metric::EnemyCorePath);
            }
            side.add(Metric::EnemyCorePath, u64::from(enemy));
            side.members += 1;
            core += 1;
        }
        sides.push(side);
    }
    compare(&sides, |metric| tolerance(draft, groups.len(), metric))
}

fn home_shape(draft: &Draft, core: Lattice) -> (u64, u64) {
    let grid = draft.grid;
    let outer = i64::from(4 * draft.rules.map.home_clear_radius);
    let inner = outer - 2;
    let inside = |cell: usize| center_d2_quad(grid, cell, core) <= outer * outer;
    let start = grid.index(core.0, core.1);
    let mut reached = vec![start];
    let mut seen = std::collections::BTreeSet::from([start]);
    let mut queue = VecDeque::from([start]);
    while let Some(cell) = queue.pop_front() {
        let (i, j) = grid.cell(cell);
        for (di, dj) in COMPASS {
            if !step_allowed(&draft.pass, 0, i, j, di, dj) {
                continue;
            }
            let next = grid.index(i + di, j + dj);
            if inside(next) && seen.insert(next) {
                reached.push(next);
                queue.push_back(next);
            }
        }
    }
    let buildable = reached.iter().filter(|cell| draft.terrain[**cell] == Terrain::Plain).count();
    let ring: Vec<usize> =
        reached.iter().copied().filter(|cell| center_d2_quad(grid, *cell, core) > inner * inner).collect();
    (count_segments(draft, &ring), buildable as u64)
}

fn count_segments(draft: &Draft, ring: &[usize]) -> u64 {
    let grid = draft.grid;
    let mut sorted = ring.to_vec();
    sorted.sort_unstable();
    let mut seen = vec![false; sorted.len()];
    let mut segments = 0;
    for first in 0..sorted.len() {
        if seen[first] {
            continue;
        }
        segments += 1;
        seen[first] = true;
        let mut stack = vec![first];
        while let Some(current) = stack.pop() {
            let (i, j) = grid.cell(sorted[current]);
            for (di, dj) in COMPASS {
                if !grid.contains(i + di, j + dj) {
                    continue;
                }
                if let Ok(next) = sorted.binary_search(&grid.index(i + di, j + dj))
                    && !seen[next]
                {
                    seen[next] = true;
                    stack.push(next);
                }
            }
        }
    }
    segments
}

fn within_ratio(a_sum: u64, a_members: u64, b_sum: u64, b_members: u64, tolerance: u64) -> bool {
    let a_scaled = a_sum * b_members;
    let b_scaled = b_sum * a_members;
    let (larger, smaller) = if a_scaled >= b_scaled { (a_scaled, b_scaled) } else { (b_scaled, a_scaled) };
    larger * 100 <= smaller * (100 + tolerance)
}
