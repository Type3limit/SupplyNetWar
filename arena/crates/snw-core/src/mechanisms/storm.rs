use snw_protocol::rng::{Rng, Stream};
use snw_protocol::{Event, Rules, StormSpan};

use crate::world::{Notice, World};

// Why: 规则 10.1：第一次的开始时刻和此后相邻两次开始时刻的间隔都在 [interval_min_ms, interval_max_ms] 里，取 tick 时长的倍数；持续时间按 durations_ms 依次取。
pub fn schedule(rules: &Rules, seed: u64) -> Vec<StormSpan> {
    if !rules.features.storm {
        return Vec::new();
    }
    let storm = &rules.storm;
    let step = rules.game.tick_ms;
    let mut rng = Rng::derive(seed, Stream::Storm, 0);
    let mut start = 0;
    let mut spans = Vec::with_capacity(storm.count as usize);
    for index in 0..storm.count as usize {
        start += rng.range(storm.interval_min_ms / step, storm.interval_max_ms / step) * step;
        let duration = storm.durations_ms[index.min(storm.durations_ms.len() - 1)];
        spans.push(StormSpan { start_ms: start, end_ms: start + duration });
    }
    spans
}

// Why: 规则 10.2 和《接口手册》4.1：没有磁暴时给下一次开始的时刻，磁暴中给这次结束的时刻，之后不再变化时为空。
pub fn next_change_ms(world: &World, tick: u32) -> Option<u32> {
    let time = (tick - 1) * world.rules.game.tick_ms;
    let horizon = world.max_time_ms;
    world
        .storms
        .iter()
        .find_map(|span| {
            if span.start_ms <= time && time < span.end_ms {
                Some(span.end_ms)
            } else if span.start_ms > time {
                Some(span.start_ms)
            } else {
                None
            }
        })
        .filter(|moment| *moment < horizon)
}

// Why: 规则 10.2：连线在磁暴第一个 tick 的第 6 步断开、在磁暴结束后第一个 tick 的第 6 步恢复，所以电网在这两个 tick 重算，同时广播开始和结束。
pub fn turn(world: &mut World) {
    let tick = world.tick;
    if world.storms.is_empty() || tick < 2 {
        return;
    }
    let now = world.is_storm_tick(tick);
    if now == world.is_storm_tick(tick - 1) {
        return;
    }
    world.grid_dirty = true;
    let event = if now { Event::StormStart { tick } } else { Event::StormEnd { tick } };
    world.scratch.notices.push(Notice::All(event));
}
