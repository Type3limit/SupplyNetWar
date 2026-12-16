use snw_geometry::grid::CELL;
use snw_mapgen::generate;
use snw_protocol::Rules;

#[test]
fn paired_starting_mines_keep_the_seeded_terrain_and_hidden_spawn_offset() {
    let raw =
        std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../supply-net-war/rules.json")).unwrap();
    let mut rules = Rules::from_json(&raw).unwrap();
    rules.map.paired_duel = true;
    let radius = i64::from(rules.map.home_clear_radius) * i64::from(CELL);
    let mut asymmetry = false;
    let mut varied = false;
    for seed in [9, 110, 889, 92001, 172001, 346001] {
        let map = generate(&rules, seed, &[1, 1]).unwrap();
        let cores = map.cores();
        let mine = |slot: usize, direction: i32| {
            let center = cores[slot];
            let mut deposits: Vec<_> = map
                .ores
                .iter()
                .filter(|o| o.center.d2(center) <= radius * radius)
                .map(|o| ((o.center.x - center.x) * direction, (o.center.y - center.y) * direction, o.reserve))
                .collect();
            deposits.sort_unstable();
            deposits
        };
        assert_eq!(mine(0, 1).len(), rules.map.home_ore_count as usize);
        assert_eq!(mine(0, 1), mine(1, -1));
        asymmetry |= map.terrain.iter().ne(map.terrain.iter().rev());
        varied |= cores[0].x + cores[1].x != map.grid().extent() || cores[0].y + cores[1].y != map.grid().extent();
    }
    assert!(asymmetry && varied);
    let mut old = rules.clone();
    old.map.paired_duel = false;
    assert_eq!(generate(&rules, 25, &[2, 2]), generate(&old, 25, &[2, 2]));
}
