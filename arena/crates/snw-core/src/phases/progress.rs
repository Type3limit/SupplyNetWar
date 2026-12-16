use snw_geometry::grid::Point;
use snw_protocol::{Event, Power};

use crate::mechanisms::{capture, overdrive};
use crate::placement::spawn_point;
use crate::world::{Notice, World};

// Why: 规则 16 第 5 步：先推进施工和训练，再推进夺取的引导。
pub fn run(world: &mut World) {
    advance_sites(world);
    advance_training(world);
    if world.rules.features.capture {
        capture::advance(world);
    }
}

fn supported(world: &World, index: usize, found: &mut Vec<u32>) -> bool {
    let site = &world.structures[index];
    let reach = world.rules.network.build_range;
    let reach2 = i64::from(reach) * i64::from(reach);
    world.structures_near(site.pos, reach as i32, found);
    found.iter().any(|other| {
        let other = &world.structures[*other as usize];
        other.team == site.team && World::is_powered(other) && other.pos.d2(site.pos) <= reach2
    })
}

fn advance_sites(world: &mut World) {
    world.refresh_structure_index();
    let tick = world.tick;
    let tick_ms = world.rules.game.tick_ms;
    let mut found = std::mem::take(&mut world.scratch.found);
    let mut builders = Vec::new();
    for index in 0..world.structures.len() {
        let site = &world.structures[index];
        if site.built || world.player(site.owner).brownout {
            continue;
        }
        if site.kind.is_fieldwork() {
            let Some(worker) = crate::mechanisms::engineering::worker(world, site.owner, site.pos, &builders) else {
                continue;
            };
            builders.push(worker);
        } else if !supported(world, index, &mut found) {
            continue;
        }
        let build_ms = world.rules.structures[site.kind].build_ms.unwrap_or(0);
        let max_hp = world.structure_max_hp(site.kind, site.owner);
        let site = &mut world.structures[index];
        site.progress_ms += tick_ms;
        if site.progress_ms < build_ms {
            continue;
        }
        site.built = true;
        site.hp = max_hp.saturating_sub(site.damage_taken).max(1);
        site.joined_grid = false;
        let notice = Notice::Owner { player: site.owner, event: Event::Completed { tick, id: site.id } };
        world.scratch.notices.push(notice);
        world.grid_dirty = true;
    }
    world.scratch.found = found;
}

fn advance_training(world: &mut World) {
    world.refresh_unit_index();
    let tick = world.tick;
    let tick_ms = world.rules.game.tick_ms;
    let mut fresh: Vec<(Point, i32)> = Vec::new();
    let mut born = Vec::new();
    for index in 0..world.structures.len() {
        let trainer = &world.structures[index];
        let Some(mut training) = trainer.training else {
            continue;
        };
        if !training.waiting {
            let running =
                World::is_working(trainer) && trainer.power == Power::Grid && !world.player(trainer.owner).brownout;
            if running {
                training.done_ms += tick_ms * overdrive::output_pct(world, trainer) / 100;
            }
            training.waiting = training.done_ms >= world.rules.units[training.kind].train_ms;
        }
        let radius = world.rules.units[training.kind].radius as i32;
        let spot = training.waiting.then(|| spawn_point(world, trainer.pos, trainer.half, radius, &fresh)).flatten();
        let (owner, at) = (trainer.owner, trainer.id);
        world.structures[index].training = if spot.is_some() { None } else { Some(training) };
        let Some(spot) = spot else {
            continue;
        };
        fresh.push((spot, radius));
        born.push(world.new_unit(training.unit_id, training.kind, owner, spot));
        let notice = Notice::Owner { player: owner, event: Event::Trained { tick, id: training.unit_id, at } };
        world.scratch.notices.push(notice);
    }
    for unit in born {
        world.insert_unit(unit);
    }
}
