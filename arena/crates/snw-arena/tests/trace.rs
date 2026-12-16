use snw_core::{MatchSetup, Reply, ReplyLimits, Submission, World};
use snw_protocol::{Rules, Ruleset, TimeInfo};

fn rules() -> Rules {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../supply-net-war/rules.json");
    Rules::from_json(&std::fs::read_to_string(path).unwrap()).unwrap().with_ruleset(Ruleset::Basic)
}

#[test]
#[ignore = "调试用：打印对局过程"]
fn trace_match() {
    let names: Vec<String> =
        std::env::var("SNW_TRACE").unwrap_or("t11_rusher,t00_dummy".into()).split(',').map(str::to_owned).collect();
    let seed: u64 = std::env::var("SNW_SEED").ok().and_then(|text| text.parse().ok()).unwrap_or(11);
    let every: u32 = std::env::var("SNW_EVERY").ok().and_then(|text| text.parse().ok()).unwrap_or(50);
    let teams: Vec<Vec<usize>> = match std::env::var("SNW_TEAMS") {
        Ok(text) => {
            text.split('|').map(|team| team.split(',').map(|member| member.parse().unwrap()).collect()).collect()
        }
        Err(_) => (0..names.len()).map(|entrant| vec![entrant]).collect(),
    };
    let setup = MatchSetup { seed, teams, spawn_rotation: 0 };
    let mut world = World::new(rules(), &setup).unwrap();
    let mut bots: Vec<_> = names
        .iter()
        .map(|name| {
            let (name, level) = name.split_once('@').map_or((name.as_str(), None), |(name, level)| (name, Some(level)));
            let level = level.map(|text| snw_bots::Level::from_name(text).unwrap());
            snw_bots::find(name).unwrap().create_at(&[], level).unwrap()
        })
        .collect();
    let players: Vec<u32> = (0..bots.len()).map(|entrant| world.player_of_entrant(entrant)).collect();
    for (bot, player) in bots.iter_mut().zip(&players) {
        bot.on_init(&world.init_view(*player, "trace"));
    }
    let limits = world.rules.limits.clone();
    let bounds = ReplyLimits { limits: &limits, extent: world.grid.extent() };
    let mut last: Vec<Vec<snw_protocol::Command>> = vec![Vec::new(); bots.len()];
    while !world.is_over() {
        let tick = world.tick;
        let decision = world.decision_number();
        let mut submissions = vec![Submission::Silent; world.players.len()];
        for ((bot, player), name) in bots.iter_mut().zip(&players).zip(&names) {
            let delivery = world.take_delivery(*player);
            let state = world.state_view(*player, delivery, TimeInfo::default());
            let message = bot.on_state(&state);
            let seat = players.iter().position(|other| other == player).unwrap_or(0);
            for rejection in &state.rejected {
                let command = usize::try_from(rejection.index).ok().and_then(|index| last[seat].get(index));
                println!("t{tick} p{player} {name} rejected {:?}: {command:?}", rejection.reason);
            }
            last[seat] = message.commands.clone();
            if let Some(memo) = &message.memo {
                println!("t{tick} p{player} {name} memo：{memo}");
            }
            if every > 0 && (decision.is_multiple_of(every) || decision < 3) {
                let mine: Vec<String> = state
                    .units
                    .iter()
                    .filter(|unit| unit.owner == *player)
                    .map(|unit| {
                        format!(
                            "{}@{},{} r{:?} c{:?} o{:?}",
                            unit.kind.name(),
                            unit.x,
                            unit.y,
                            unit.rations,
                            unit.cargo,
                            unit.order
                        )
                    })
                    .collect();
                let built: Vec<String> = state
                    .structures
                    .iter()
                    .filter(|s| s.owner == *player)
                    .map(|s| {
                        format!("{}@{},{} hp{:?}{}", s.kind.name(), s.x, s.y, s.hp, if s.built { "" } else { "(site)" })
                    })
                    .collect();
                let enemy: Vec<String> = state
                    .structures
                    .iter()
                    .filter(|s| s.owner != *player)
                    .map(|s| format!("{}@{},{} vis={}", s.kind.name(), s.x, s.y, s.visible))
                    .collect();
                println!(
                    "t{tick} p{player} {name} e={} pop={} units={:?}\n   own={:?}\n   enemy={:?}\n   cmds={:?} rej={:?}",
                    state.me.energy, state.me.pop, mine, built, enemy, message.commands, state.rejected
                );
            }
            submissions[*player as usize - 1] = Reply::from_message(message, tick, bounds).submission;
        }
        world.run_decision(&submissions);
    }
    println!("{:?}", world.outcome);
}
