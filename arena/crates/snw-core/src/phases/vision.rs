use snw_geometry::body::{Body, point_within};
use snw_geometry::grid::{BitGrid, CELL, Grid, Point};
use snw_geometry::passability::CellRect;
use snw_geometry::sight::{Run, Sightlines};
use snw_geometry::spatial::Entry;
use snw_protocol::StructureKind;

use crate::mechanisms::overdrive;
use crate::view::structure_view;
use crate::world::{World, footprint, team_bit};

// 山边的视野按观察者所在的格子缓存；攒够这么多就清空重来，免得一局里越积越多。
const MAX_VIEWS: usize = 20_000;

#[derive(Clone, Copy)]
struct Spread {
    bit: u64,
    low: Point,
    high: Point,
}

impl Spread {
    fn reaches(&self, center: Point, reach: i32) -> bool {
        self.low.x <= center.x + reach
            && center.x - reach <= self.high.x
            && self.low.y <= center.y + reach
            && center.y - reach <= self.high.y
    }
}

// Why: 一队的观察者都在它的包围盒里；目标的查询框碰不到这个盒子，这一队就不可能看到目标。
fn spreads(world: &World, watching: u64) -> Vec<Spread> {
    let mut spreads: Vec<Spread> = Vec::new();
    let positions = world.units.iter().map(|unit| (unit.team, unit.pos));
    for (team, pos) in positions.chain(world.structures.iter().map(|structure| (structure.team, structure.pos))) {
        let bit = team_bit(team);
        if watching & bit == 0 {
            continue;
        }
        match spreads.iter_mut().find(|spread| spread.bit == bit) {
            Some(spread) => {
                spread.low = Point::new(spread.low.x.min(pos.x), spread.low.y.min(pos.y));
                spread.high = Point::new(spread.high.x.max(pos.x), spread.high.y.max(pos.y));
            }
            None => spreads.push(Spread { bit, low: pos, high: pos }),
        }
    }
    spreads
}

#[derive(Clone, Copy)]
struct Observer {
    pos: Point,
    vision: u32,
    team: u32,
    high: bool,
    aloft: bool,
}

// Why: 规则 10.2：第 10 步算的是下一个 tick 的局面，视野按下一个 tick 是不是磁暴 tick 缩小。
pub fn run(world: &mut World) {
    tick_timers(world);
    if world.rules.features.overdrive {
        overdrive::tick(world);
    }
    refresh(world, world.tick + 1);
    if !world.is_over() && world.is_decision_tick(world.tick + 1) {
        prepare_decision(world, world.tick + 1);
    }
}

fn tick_timers(world: &mut World) {
    let elapsed = world.rules.game.tick_ms;
    let reload: Vec<u32> = world.units.iter().map(|unit| world.suppressed(unit, elapsed)).collect();
    for (unit, reload) in world.units.iter_mut().zip(reload) {
        unit.attack_cd = unit.attack_cd.saturating_sub(reload);
        unit.expose_ms = unit.expose_ms.saturating_sub(elapsed);
        unit.suppressed_ms = unit.suppressed_ms.saturating_sub(elapsed);
    }
    for structure in &mut world.structures {
        structure.attack_cd = structure.attack_cd.saturating_sub(elapsed);
        structure.reboot_ms = structure.reboot_ms.saturating_sub(elapsed);
        structure.expose_ms = structure.expose_ms.saturating_sub(elapsed);
    }
}

// Why: 规则 5.9：占住的雷达站给全队一大片视野，越过山看，也看得见高地。
fn radars(world: &World, state_tick: u32) -> Vec<Observer> {
    let Some(rules) = world.rules.facilities else { return Vec::new() };
    let vision = world.storm_vision(rules.radar_vision, world.is_storm_tick(state_tick));
    world
        .structures
        .iter()
        .filter(|structure| structure.kind == StructureKind::RadarStation && structure.holder != 0)
        .map(|radar| Observer {
            pos: radar.pos,
            vision,
            team: world.player(radar.holder).team,
            high: true,
            aloft: true,
        })
        .collect()
}

fn observers(world: &World, state_tick: u32) -> Vec<Observer> {
    let storm = world.is_storm_tick(state_tick);
    let active = |team: u32| team != 0 && world.team(team).eliminated_tick.is_none();
    let units = world.units.iter().filter(|unit| active(unit.team)).map(|unit| Observer {
        pos: unit.pos,
        vision: world.vision_of_unit(unit, storm),
        team: unit.team,
        high: world.is_unit_raised(unit),
        aloft: world.flies(unit.kind),
    });
    let structures = world.structures.iter().filter(|structure| active(structure.team)).map(|structure| Observer {
        pos: structure.pos,
        vision: world.vision_of_structure(structure, storm),
        team: structure.team,
        high: structure.high,
        aloft: false,
    });
    units.chain(structures).chain(radars(world, state_tick)).collect()
}

struct Sight {
    range: Vec<u32>,
    high: Vec<bool>,
    aloft: Vec<bool>,
}

#[derive(Clone, Copy)]
struct Quarry<'a> {
    body: Body,
    team: u32,
    hidden: bool,
    cap: u32,
    lines: Option<&'a Sightlines>,
}

// Why: 规则 14.1、14.1：没在暴露的高地目标只有高地上的观察者看得见；地面单位之间还要没有岩壁挡着。
fn spot(mut bits: u64, goal: u64, quarry: Quarry, observers: &[Entry], sight: &Sight) -> u64 {
    for observer in observers {
        let index = observer.index as usize;
        if goal & !bits & observer.tag != 0
            && (!quarry.hidden || sight.high[index])
            && point_within(observer.pos, quarry.body, sight.range[index].min(quarry.cap))
            && (sight.aloft[index]
                || quarry.lines.is_none_or(|lines| lines.clear(observer.pos.cell(), quarry.body.center.cell())))
        {
            bits |= observer.tag;
        }
    }
    bits
}

// Why: 按目标找观察者，跳过只有己方或已看到它的队伍的桶；密集交战时远少于逐个观察者扫描。
pub(crate) fn refresh(world: &mut World, state_tick: u32) {
    let storm = world.is_storm_tick(state_tick);
    world.refresh_unit_index();
    world.refresh_structure_index();
    let watching =
        world.teams.iter().filter(|team| team.eliminated_tick.is_none()).fold(0, |bits, team| bits | team_bit(team.id));
    let unit_sight = Sight {
        range: world.units.iter().map(|unit| world.vision_of_unit(unit, storm)).collect(),
        high: world.units.iter().map(|unit| world.is_unit_raised(unit)).collect(),
        aloft: world.units.iter().map(|unit| world.flies(unit.kind)).collect(),
    };
    let structure_sight = Sight {
        range: world.structures.iter().map(|structure| world.vision_of_structure(structure, storm)).collect(),
        high: world.structures.iter().map(|structure| structure.high).collect(),
        aloft: vec![false; world.structures.len()],
    };
    let spreads = spreads(world, watching);
    let radars = radars(world, state_tick);
    let sighted = |quarry: Quarry| -> u64 {
        let body = quarry.body;
        let own = team_bit(quarry.team);
        let reach = world.largest_vision + body.extent();
        let near = spreads
            .iter()
            .filter(|spread| spread.reaches(body.center, reach))
            .fold(0, |bits, spread| bits | spread.bit);
        let goal = near & !own;
        let mut bits = radars
            .iter()
            .filter(|radar| point_within(radar.pos, body, radar.vision.min(quarry.cap)))
            .fold(own, |bits, radar| bits | team_bit(radar.team));
        for (mask, entries) in world.unit_buckets_near(body.center, reach) {
            if goal & !bits == 0 {
                return bits;
            }
            if mask & goal & !bits != 0 {
                bits = spot(bits, goal, quarry, entries, &unit_sight);
            }
        }
        for (mask, entries) in world.structure_buckets_near(body.center, reach) {
            if goal & !bits == 0 {
                return bits;
            }
            if mask & goal & !bits != 0 {
                bits = spot(bits, goal, quarry, entries, &structure_sight);
            }
        }
        bits
    };
    let unit_bits: Vec<(u64, bool)> = world
        .units
        .iter()
        .zip(&unit_sight.aloft)
        .map(|(unit, aloft)| {
            if unit.is_sheltered() {
                (team_bit(unit.team), false)
            } else {
                let cover = world.rules.tactics.filter(|r| {
                    if unit.kind != snw_protocol::UnitKind::Infantry || unit.step != (0, 0) || unit.expose_ms > 0 {
                        return false;
                    }
                    let mut hidden = false;
                    world.each_structure_near(unit.pos, r.cover_radius as i32 + world.largest_half, |entry| {
                        let s = &world.structures[entry.index as usize];
                        hidden |= s.kind == StructureKind::Tree && point_within(unit.pos, s.body(), r.cover_radius);
                    });
                    hidden
                });
                let quarry = Quarry {
                    body: unit.body(),
                    team: unit.team,
                    hidden: world.is_unit_high(unit) && unit.expose_ms == 0,
                    cap: cover.map_or(u32::MAX, |r| r.detect_radius),
                    lines: world.lines.as_ref().filter(|_| !aloft),
                };
                (sighted(quarry), cover.is_some())
            }
        })
        .collect();
    let structure_bits: Vec<u64> = world
        .structures
        .iter()
        .map(|structure| {
            // Why: 规则 5.9、5.10：中立设施和建成的发射井所有人都看得见，对手才来得及应对。
            if structure.kind.is_facility() || structure.kind == StructureKind::Silo && structure.built {
                return watching | team_bit(structure.team);
            }
            sighted(Quarry {
                body: structure.body(),
                team: structure.team,
                hidden: structure.high && structure.expose_ms == 0,
                cap: u32::MAX,
                lines: world.lines.as_ref(),
            })
        })
        .collect();
    for (unit, (bits, concealed)) in world.units.iter_mut().zip(unit_bits) {
        unit.concealed = concealed;
        unit.seen_by = bits;
    }
    for (structure, bits) in world.structures.iter_mut().zip(structure_bits) {
        structure.seen_by = bits;
    }
}

pub(crate) fn stamp_disc(bits: &mut BitGrid, grid: Grid, center: Point, radius: u32) {
    disc_rows(grid, center, radius, |j, first, last| bits.set_span(j as usize, first as usize, last as usize));
}

// 圆里只留 runs 列出的格子；两边都按行号从小到大排。
fn stamp_view(bits: &mut BitGrid, grid: Grid, center: Point, radius: u32, runs: &[Run]) {
    let mut next = 0;
    disc_rows(grid, center, radius, |j, first, last| {
        next += runs[next..].iter().take_while(|run| i64::from(run.j) < j).count();
        for run in runs[next..].iter().take_while(|run| i64::from(run.j) == j) {
            let (low, high) = (i64::from(run.first).max(first), i64::from(run.last).min(last));
            if low <= high {
                bits.set_span(j as usize, low as usize, high as usize);
            }
        }
    });
}

// Why: 一行里圆内的列 {i : dx² ≤ r² − dy²} 从上一行的两端逐列增减得到，不必每行开方。
fn disc_rows(grid: Grid, center: Point, radius: u32, mut visit: impl FnMut(i64, i64, i64)) {
    let radius = i64::from(radius);
    let half = i64::from(CELL / 2);
    let cell = i64::from(CELL);
    let last = i64::from(grid.side - 1);
    let (cx, cy) = (i64::from(center.x), i64::from(center.y));
    let first_row = (-(-(cy - radius - half)).div_euclid(cell)).max(0);
    let last_row = (cy + radius - half).div_euclid(cell).min(last);
    let nearest = cx.div_euclid(cell);
    let (mut left, mut right) = (nearest, nearest);
    for j in first_row..=last_row {
        let dy = j * cell + half - cy;
        let room = radius * radius - dy * dy;
        let inside = |i: i64| {
            let dx = i * cell + half - cx;
            dx * dx <= room
        };
        if !inside(nearest) {
            continue;
        }
        right = right.max(nearest);
        while inside(right + 1) {
            right += 1;
        }
        while !inside(right) {
            right -= 1;
        }
        left = left.min(nearest);
        while inside(left - 1) {
            left -= 1;
        }
        while !inside(left) {
            left += 1;
        }
        let (first, last_column) = (left.max(0), right.min(last));
        if first <= last_column {
            visit(j, first, last_column);
        }
    }
}

pub(crate) fn prepare_decision(world: &mut World, state_tick: u32) {
    let observers = observers(world, state_tick);
    let grid = world.grid;
    if world.views.len() > MAX_VIEWS {
        world.views.clear();
    }
    let mut lowland = BitGrid::new(grid.side as usize);
    for team in &mut world.teams {
        team.visible.clear();
        lowland.clear();
        for observer in observers.iter().filter(|observer| observer.team == team.id) {
            let target = if observer.high { &mut team.visible } else { &mut lowland };
            let (cell, reach) = (observer.pos.cell(), observer.vision.div_ceil(CELL as u32));
            let hemmed = world.lines.as_ref().filter(|lines| !observer.aloft && !lines.open_around(cell, reach as i32));
            if let Some(lines) = hemmed {
                let key = (grid.index(cell.0, cell.1) as u32, reach);
                let runs = world.views.entry(key).or_insert_with(|| lines.view(cell, reach as i32));
                stamp_view(target, grid, observer.pos, observer.vision, runs);
            } else {
                stamp_disc(target, grid, observer.pos, observer.vision);
            }
        }
        lowland.subtract(&world.high);
        team.visible.union_with(&lowland);
    }
    let mut fresh = Vec::new();
    for team in &mut world.teams {
        fresh.clear();
        team.visible.for_each_new(&team.explored, |cell| fresh.push(cell));
        for cell in &fresh {
            team.explored.set(*cell);
            team.explored_tick[*cell] = state_tick;
        }
    }
    see_ores(world, &observers);
    remember(world, state_tick);
}

fn see_ores(world: &mut World, observers: &[Observer]) {
    for ore in &mut world.ores {
        ore.seen_by = 0;
    }
    let lines = world.lines.as_ref();
    for observer in observers {
        for ore in world.ores.iter_mut().filter(|ore| observer.high || !ore.high) {
            let line = observer.aloft || lines.is_none_or(|lines| lines.clear(observer.pos.cell(), ore.center.cell()));
            if line && point_within(observer.pos, Body::square(ore.center, ore.half), observer.vision) {
                ore.seen_by |= team_bit(observer.team);
            }
        }
    }
}

fn remember(world: &mut World, state_tick: u32) {
    let seen_ms = (state_tick - 1) * world.rules.game.tick_ms;
    let grid = world.grid;
    for team_index in 0..world.teams.len() {
        let team_id = world.teams[team_index].id;
        if world.teams[team_index].eliminated_tick.is_some() {
            continue;
        }
        let bit = team_bit(team_id);
        let sighted: Vec<_> = world
            .structures
            .iter()
            .filter(|structure| structure.team != team_id && structure.seen_by & bit != 0)
            .map(|structure| structure_view(world, structure, false, seen_ms))
            .collect();
        let team = &mut world.teams[team_index];
        // Why: 岩壁挡视线时看不看得见一座建筑只查它的中心，忘不忘记也按中心那一格，否则露出一角的建筑会从记忆里消失。
        let by_center = world.lines.is_some();
        team.memory.retain(|_, view| {
            let center = Point::new(view.x, view.y);
            let half = if by_center { 0 } else { world.rules.structures[view.kind].half_extent() };
            let (i, j) = center.cell();
            let rect = if by_center { CellRect { i0: i, j0: j, i1: i, j1: j } } else { footprint(center, half) };
            !rect.cells().any(|(i, j)| grid.contains(i, j) && team.visible.get(grid.index(i, j)))
        });
        for view in sighted {
            team.memory.insert(view.id, view);
        }
    }
}
