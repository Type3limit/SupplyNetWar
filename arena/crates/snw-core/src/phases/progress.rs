use snw_geometry::passability::Tread;
use snw_protocol::{Event, Power, StructureKind};

use crate::mechanisms::{capture, engineering, overdrive};
use crate::placement::{Newborn, spawn_point};
use crate::world::{Notice, World, mover};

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
    let reach = world.max_build_range();
    world.structures_near(site.pos, reach as i32, found);
    found.iter().any(|other| {
        let other = &world.structures[*other as usize];
        other.team == site.team
            && World::is_powered(other)
            && other.pos.d2(site.pos) <= i64::from(world.build_range(other)).pow(2)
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
        if site.kind.is_fieldwork() || !supported(world, index, &mut found) {
            if !site.kind.is_fieldwork() && !engineering::wall_build(world, site.owner, site.kind, site.pos) {
                continue;
            }
            let Some(worker) = engineering::worker(world, site.owner, site.pos, &builders) else { continue };
            builders.push(worker);
        }
        let fortified = matches!(site.kind, StructureKind::Fort | StructureKind::Watchtower)
            && engineering::near_wall(world, site.owner, site.pos);
        let build_ms = world.rules.structures[site.kind].build_ms.unwrap_or(0);
        let max_hp = world.structure_max_hp(site.kind, site.owner);
        let site = &mut world.structures[index];
        site.progress_ms += if fortified { 2 * tick_ms } else { tick_ms };
        if site.progress_ms < build_ms {
            continue;
        }
        site.built = true;
        if site.kind == StructureKind::Silo {
            site.arm_ms = world.rules.strike.and_then(|s| s.initial_charge_ms).unwrap_or(0);
        }
        site.hp = max_hp.saturating_sub(site.damage_taken).max(1);
        site.joined_grid = false;
        let notice = Notice::Owner { player: site.owner, event: Event::Completed { tick, id: site.id } };
        world.scratch.notices.push(notice);
        world.grid_dirty = true;
        if site.kind == StructureKind::Bridge {
            open_bridge(world, index);
        }
    }
    world.scratch.found = found;
}

// Why: 规则 5.5：桥架好就是中立的，谁都能走；没有哪一方会自动朝它开火。
fn open_bridge(world: &mut World, index: usize) {
    let bridge = &mut world.structures[index];
    bridge.owner = 0;
    bridge.team = 0;
    let bridge = bridge.clone();
    world.mark_ground(&bridge, true);
    world.index.structures_dirty = true;
}

fn advance_training(world: &mut World) {
    world.refresh_unit_index();
    let tick = world.tick;
    let tick_ms = world.rules.game.tick_ms;
    let mut fresh: Vec<Newborn> = Vec::new();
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
                let speed = if trainer.upgrade == Some(snw_protocol::Upgrade::Speed) {
                    world.rules.tactics.map_or(100, |t| t.train_pct)
                } else {
                    100
                };
                training.done_ms += tick_ms * overdrive::output_pct(world, trainer) * speed / 10000;
            }
            training.waiting = training.done_ms >= world.rules.units[training.kind].train_ms;
        }
        let class = world.pass.class_of(mover(&world.rules.units[training.kind]));
        let spot = training.waiting.then(|| spawn_point(world, trainer.pos, trainer.half, class, &fresh)).flatten();
        let (owner, at) = (trainer.owner, trainer.id);
        world.structures[index].training = if spot.is_some() { None } else { Some(training) };
        let Some(spot) = spot else {
            continue;
        };
        fresh.push(Newborn {
            pos: spot,
            radius: world.pass.class_radius(class),
            flies: world.pass.tread(class) == Tread::Fly,
        });
        born.push(world.new_unit(training.unit_id, training.kind, owner, spot));
        let notice = Notice::Owner {
            player: owner,
            event: Event::Trained { tick, id: training.unit_id, at, paid: world.rules.tactics.map(|_| training.paid) },
        };
        world.scratch.notices.push(notice);
    }
    for unit in born {
        world.insert_unit(unit);
    }
}
