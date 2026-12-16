mod common;

use common::*;
use snw_core::{Scenario, SetupError, World};
use snw_protocol::{Power, Stance, StructureKind, UnitKind};

fn load(text: &str) -> Result<World, SetupError> {
    let scenario: Scenario = serde_json::from_str(text).expect("场景 JSON 合法");
    World::from_scenario(rules(), &scenario)
}

fn rows_json(side: usize) -> String {
    serde_json::to_string(&plain(side)).unwrap_or_default()
}

#[test]
fn a_scenario_file_fills_in_defaults() {
    let text = format!(
        r#"{{
            "seed": "00000000000000ab",
            "rows": {},
            "ores": [{{"x": 30000, "y": 30000, "reserve": 500}}],
            "players": [{{"team": 1, "energy": 50}}, {{"team": 2}}],
            "structures": [
                {{"owner": 1, "kind": "core", "x": 8000, "y": 8000}},
                {{"owner": 2, "kind": "core", "x": 56000, "y": 56000}},
                {{"id": 77, "owner": 1, "kind": "relay", "x": 20000, "y": 8000, "built": false}}
            ],
            "units": [{{"owner": 1, "kind": "infantry", "x": 20000, "y": 20000, "stance": "passive"}}]
        }}"#,
        rows_json(SIDE)
    );
    let world = load(&text).expect("场景合法");
    let rules = rules();
    assert_eq!(world.seed, 0xab);
    assert_eq!(world.player(1).energy, 50);
    assert_eq!(world.player(2).energy, rules.game.start_energy);
    let site = structure(&world, 77);
    assert!(!site.built);
    assert_eq!(site.hp, rules.structures[StructureKind::Relay].hp * rules.network.site_hp_pct / 100);
    let infantry = &world.units[0];
    assert_eq!(infantry.stance, Stance::Passive);
    assert_eq!(Some(infantry.rations), rules.units[UnitKind::Infantry].rations);
    assert_eq!(world.ores[0].reserve, 500);
    assert_eq!(world.terrain[world.grid.index(29, 29)], snw_protocol::Terrain::Ore);
    assert_eq!(world.vp_goal, u32::MAX, "没有枢纽时不能靠胜利点获胜");
    assert!(
        world
            .structures
            .iter()
            .filter(|structure| structure.kind == StructureKind::Core)
            .all(|core| core.power == Power::Grid)
    );
}

#[test]
fn the_largest_entity_id_is_accepted() {
    let mut scenario = duel();
    scenario.units.push(place_unit(2_147_483_647, 1, UnitKind::Infantry, 31_500, 31_500));
    let world = World::from_scenario(rules(), &scenario).expect("编号上限 2147483647 可以使用");
    assert_eq!(world.units[0].id, 2_147_483_647);
}

#[test]
fn bad_scenarios_are_refused() {
    let base = duel();
    let mut not_square = base.clone();
    not_square.rows.pop();
    let mut ore_in_rows = base.clone();
    ore_in_rows.rows[0].replace_range(0..1, "o");
    let mut overlapping = base.clone();
    overlapping.structures.push(place_structure(9, 1, StructureKind::Relay, 10_000, 10_000));
    let mut coreless = base.clone();
    coreless.structures.remove(1);
    let mut in_wall = base.clone();
    paint(&mut in_wall.rows, block(30, 30, 33, 33), '#');
    in_wall.units.push(place_unit(10, 1, UnitKind::Infantry, 31_500, 31_500));
    let mut same_id = base.clone();
    same_id.units.push(place_unit(1, 1, UnitKind::Infantry, 31_500, 31_500));
    let mut unknown_owner = base.clone();
    unknown_owner.units.push(place_unit(10, 3, UnitKind::Infantry, 31_500, 31_500));
    let mut id_too_large = base.clone();
    id_too_large.units.push(place_unit(2_147_483_648, 1, UnitKind::Infantry, 31_500, 31_500));
    let mut id_zero = base.clone();
    id_zero.units.push(place_unit(0, 1, UnitKind::Infantry, 31_500, 31_500));
    for (name, scenario) in [
        ("不是正方形", not_square),
        ("rows 里写了矿脉", ore_in_rows),
        ("建筑重叠", overlapping),
        ("有一队没有核心", coreless),
        ("单位在岩壁里", in_wall),
        ("编号重复", same_id),
        ("没有这个选手", unknown_owner),
        ("编号超过上限", id_too_large),
        ("编号为 0", id_zero),
    ] {
        assert!(matches!(World::from_scenario(rules(), &scenario), Err(SetupError::Scenario(_))), "{name}");
    }
}
