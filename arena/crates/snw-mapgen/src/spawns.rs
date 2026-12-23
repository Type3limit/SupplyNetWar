use std::cmp::Ordering;

use snw_geometry::fixed::isqrt;
use snw_geometry::grid::Grid;
use snw_protocol::Rules;
use snw_protocol::rng::Rng;

use crate::lattice::{Lattice, d2};

const RING_MARGIN: i32 = 8;
const JITTER_DIVISOR: i64 = 16;

pub fn clockwise(a: Lattice, b: Lattice) -> Ordering {
    let half = |p: Lattice| u8::from(!(p.1 > 0 || (p.1 == 0 && p.0 > 0)));
    let cross = i64::from(a.0) * i64::from(b.1) - i64::from(a.1) * i64::from(b.0);
    half(a).cmp(&half(b)).then_with(|| 0.cmp(&cross)).then_with(|| (a.1, a.0).cmp(&(b.1, b.0)))
}

fn ring(radius: i32) -> Vec<Lattice> {
    let low = i64::from(2 * radius - 1).pow(2);
    let high = i64::from(2 * radius + 1).pow(2);
    let mut points = Vec::new();
    for b in -radius - 1..=radius + 1 {
        for a in -radius - 1..=radius + 1 {
            let quad = 4 * (i64::from(a) * i64::from(a) + i64::from(b) * i64::from(b));
            if (low..=high).contains(&quad) {
                points.push((a, b));
            }
        }
    }
    points.sort_by(|a, b| clockwise(*a, *b));
    points
}

fn nearest_along(along: &[i64], total: i64, position: i64) -> usize {
    let mut best = (i64::MAX, 0);
    for (index, value) in along.iter().enumerate() {
        let gap = (value - position).abs();
        let circular = gap.min(total - gap);
        if circular < best.0 {
            best = (circular, index);
        }
    }
    best.1
}

pub fn place(rules: &Rules, grid: Grid, team_sizes: &[u32], rng: &mut Rng) -> Option<Vec<Vec<Lattice>>> {
    let middle = grid.side / 2;
    let radius = middle - rules.map.home_clear_radius as i32 - RING_MARGIN;
    let points = ring(radius);
    let count = points.len();
    if count < 2 {
        return None;
    }
    let mut along = Vec::with_capacity(count);
    let mut total = 0_i64;
    for index in 0..count {
        along.push(total);
        total += isqrt(d2(points[index], points[(index + 1) % count]) * 1_000_000);
    }
    let teams = team_sizes.len() as i64;
    let jitter = total / (JITTER_DIVISOR * teams);
    let phase = i64::from(rng.below(total as u32));
    let spacing = i64::from(rng.range(rules.map.teammate_spawn_min, rules.map.teammate_spawn_max));
    let at = |index: usize| (middle + points[index].0, middle + points[index].1);
    let mut groups = Vec::with_capacity(team_sizes.len());
    for (team, size) in team_sizes.iter().enumerate() {
        let offset = i64::from(rng.range(0, 2 * jitter as u32)) - jitter;
        let position = (phase + team as i64 * total / teams + offset).rem_euclid(total);
        let mut index = nearest_along(&along, total, position);
        let mut members = vec![at(index)];
        while members.len() < *size as usize {
            let previous = *members.last()?;
            let mut steps = 0;
            while d2(at(index), previous) < spacing * spacing {
                index = (index + 1) % count;
                steps += 1;
                if steps > count {
                    return None;
                }
            }
            members.push(at(index));
        }
        groups.push(members);
    }
    valid(rules, &groups).then_some(groups)
}

fn valid(rules: &Rules, groups: &[Vec<Lattice>]) -> bool {
    let near = i64::from(rules.map.teammate_spawn_min);
    let far = i64::from(rules.map.teammate_spawn_max);
    let apart = 2 * i64::from(rules.map.home_clear_radius);
    for (team, members) in groups.iter().enumerate() {
        for (index, core) in members.iter().enumerate() {
            let nearest_mate =
                members.iter().enumerate().filter(|(other, _)| *other != index).map(|(_, mate)| d2(*core, *mate)).min();
            if nearest_mate.is_some_and(|value| value < near * near || value > far * far) {
                return false;
            }
            let crowded = groups
                .iter()
                .enumerate()
                .filter(|(other, _)| *other != team)
                .flat_map(|(_, enemies)| enemies.iter())
                .any(|enemy| d2(*core, *enemy) <= apart * apart);
            if crowded {
                return false;
            }
        }
    }
    true
}
