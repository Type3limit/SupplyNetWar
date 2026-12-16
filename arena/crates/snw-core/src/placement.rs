use snw_geometry::grid::Point;
use snw_geometry::perimeter::Perimeter;
use snw_geometry::slide::{Square, push_out_of, touches_blocked};

use crate::world::World;

// Why: candidate points sit this far outside a footprint so a placed unit never grazes the edge it was measured from.
pub const CLEARANCE: i32 = 250;

fn overlaps_unit(world: &World, point: Point, radius: i32, fresh: &[(Point, i32)], found: &mut Vec<u32>) -> bool {
    let touching = |other: Point, other_radius: i32| {
        let reach = i64::from(radius + other_radius);
        point.d2(other) < reach * reach
    };
    world.units_near(point, radius + world.largest_radius, found);
    found.iter().any(|index| {
        let unit = &world.units[*index as usize];
        touching(unit.pos, unit.radius)
    }) || fresh.iter().any(|(other, other_radius)| touching(*other, *other_radius))
}

pub(crate) fn spawn_point(
    world: &World,
    center: Point,
    half: i32,
    radius: i32,
    fresh: &[(Point, i32)],
) -> Option<Point> {
    let ring = Perimeter { center, half: half + radius + CLEARANCE };
    let mut found = Vec::new();
    ring.walk(world.grid.map_center(), 2 * radius + CLEARANCE).find(|point| {
        !touches_blocked(&world.pass, *point, radius) && !overlaps_unit(world, *point, radius, fresh, &mut found)
    })
}

pub(crate) fn clear_sites(world: &mut World, sites: &[u32]) {
    let mut sites = sites.to_vec();
    sites.sort_unstable();
    for id in sites {
        let Some(site) = world.structure(id) else {
            continue;
        };
        let (center, half, team) = (site.pos, site.half, site.team);
        let square = Square::around(center, half);
        for index in 0..world.units.len() {
            let unit = &world.units[index];
            if unit.team != team || !square.hit_by(unit.pos, unit.radius) {
                continue;
            }
            let (start, radius) = (unit.pos, unit.radius);
            let pushed = push_out_of(start, radius, square);
            let settled = if touches_blocked(&world.pass, pushed, radius) {
                let ring = Perimeter { center, half: half + radius + CLEARANCE };
                ring.walk(start, CLEARANCE)
                    .find(|point| !touches_blocked(&world.pass, *point, radius))
                    .unwrap_or(pushed)
            } else {
                pushed
            };
            world.units[index].pos = settled;
        }
    }
}
