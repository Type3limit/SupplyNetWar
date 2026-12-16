mod common;

use common::*;
use snw_core::World;
use snw_protocol::{Command, UnitKind};

fn crossing(terrain: char, gap: usize, kinds: &[UnitKind], rows: u32, reverse: bool) -> World {
    let mut scenario = duel();
    let axis = |x| if reverse { 96_000 - x } else { x };
    scenario.rows = plain(96);
    scenario.structures = vec![core(1, 1, 8_000, 8_000), core(2, 2, 88_000, 88_000)];
    let top = 48 - gap / 2;
    paint(&mut scenario.rows, block(45, 0, 51, top), terrain);
    paint(&mut scenario.rows, block(45, top + gap, 51, 96), terrain);
    for index in 0..rows * 6 {
        let kind = kinds[index as usize % kinds.len()];
        let x = 34_500 - (index % 6) as i32 * 2_200;
        let y = 48_500 + (index as i32 / 6 - rows as i32 / 2) * 2_200;
        scenario.units.push(place_unit(10 + index, 1, kind, axis(x), y));
    }
    let mut world = start(&scenario);
    let units = world.units.iter().map(|u| i64::from(u.id)).collect();
    let march = Command::Move { ids: units, x: i64::from(axis(80_500)), y: 48_500, queue: false };
    decide(&mut world, vec![(1, vec![march])]);
    world
}

#[test]
fn groups_clear_the_far_bank() {
    use UnitKind::*;
    let mixed = [Heavy, Infantry, Raider, Infantry, Truck, Siege];
    for (ground, gap, kinds) in [
        ('~', 3, &[Infantry][..]),
        ('~', 3, &mixed),
        ('~', 3, &[Heavy]),
        ('#', 3, &[Infantry]),
        ('#', 3, &mixed),
        ('#', 3, &[Heavy]),
        ('#', 4, &[Heavy]),
        ('#', 4, &mixed),
    ] {
        for (rows, reverse) in [(6, false), (6, true), (8, false), (8, true)] {
            let mut world = crossing(ground, gap, kinds, rows, reverse);
            let crossed = |x| if reverse { x <= 41_000 } else { x >= 55_000 };
            let limit = world.rules.ticks_for(30_000);
            for _ in 0..limit {
                if world.units.iter().all(|u| crossed(u.pos.x)) {
                    break;
                }
                assert!(
                    world.units.iter().all(|u| crossed(u.pos.x) || u.order.is_some()),
                    "提前停止 {ground} {gap} {kinds:?} {rows} {reverse}"
                );
                tick(&mut world);
            }
            assert!(world.units.iter().all(|u| crossed(u.pos.x)), "通行超时 {ground} {gap} {kinds:?} {rows} {reverse}");
        }
    }
}
