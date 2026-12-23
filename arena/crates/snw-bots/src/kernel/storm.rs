use snw_protocol::{Point, StructureKind};

use crate::geometry::{d2, within};
use crate::kernel::Kernel;
use crate::kernel::network::Step;
use crate::orders::Orders;
use crate::situation::{Situation, site_of};

const BRACE_MS: u32 = 60_000;
const TRIES: usize = 6;
// Why: 枢纽和采集站每秒各产 1 胜利点、2 能量，按产出相当折算。
const VP_ENERGY: u32 = 2;
// 保住的收入至少是造价的百分之几才补。
const WORTH_PCT: u32 = 100;

struct Stop {
    at: Point,
    // 磁暴里每秒会少的收入，折成能量再乘 100。
    income: u32,
    // 从核心连过来要补的塔数，和路上第一条会断的线。
    towers: u32,
    gap: Option<(Point, Point)>,
}

// Why: 磁暴里连线上限从 16 格缩到 10 格（规则 10.3），平时连得上的长线这时全断，采集站和枢纽二三十秒没有产出。时间表开局就公布，开始前一分钟起在会断的长线中间补中继塔。
// 见线就补反而吃亏：同一个流派对打，补的一方只赢四成，因为塔要花钱，造完还一直要维护费。所以只为保住的收入抵得上造价的采集站和枢纽补。
pub fn brace(kernel: &Kernel, situation: &mut Situation, orders: &mut Orders) {
    let memory = situation.memory;
    let now = situation.state.time_ms;
    let Some(storm) = memory.storms.iter().find(|storm| storm.start_ms > now) else {
        return;
    };
    if situation.state.storm.active || storm.start_ms > now + BRACE_MS {
        return;
    }
    let rules = &memory.rules;
    let limit = rules.storm.link_range as i32;
    let dark_s = (storm.end_ms - storm.start_ms + rules.network.reboot_ms) / 1000;
    let cost = rules.structures[StructureKind::Relay].cost.unwrap_or(u32::MAX);
    let mut waiting: Vec<Stop> = stops(kernel, situation);
    let mut wanted: Vec<(u32, Point, Point)> = Vec::new();
    while let Some(index) = nearest(memory.home, &waiting) {
        let stop = waiting.swap_remove(index);
        if let Some((near, far)) = stop.gap {
            let share = stop.income * dark_s / (stop.towers * cost);
            if share >= WORTH_PCT {
                wanted.push((share, near, far));
            }
        }
        for other in &mut waiting {
            let towers = stop.towers + u32::from(!within(stop.at, other.at, limit));
            if towers < other.towers && within(stop.at, other.at, 2 * limit) && memory.link_clear(stop.at, other.at) {
                other.towers = towers;
                other.gap = stop.gap.or((towers > stop.towers).then_some((stop.at, other.at)));
            }
        }
    }
    wanted.sort_by_key(|(share, near, _)| (std::cmp::Reverse(*share), d2(memory.home, *near)));
    for (_, near, far) in wanted.into_iter().take(TRIES) {
        let middle = Point::new((near.x + far.x) / 2, (near.y + far.y) / 2);
        let bridges =
            |site: Point| [near, far].iter().all(|end| within(*end, site, limit) && memory.link_clear(*end, site));
        if kernel.network.place(situation, orders, StructureKind::Relay, middle, bridges) != Step::Stuck {
            return;
        }
    }
}

fn stops(kernel: &Kernel, situation: &Situation) -> Vec<Stop> {
    let memory = situation.memory;
    let rules = &memory.rules;
    let grid = &kernel.own_grid;
    let lit = (0..grid.len()).filter(|index| grid.powered(*index)).map(|index| &grid.nodes[index]);
    let built = lit.map(|node| Stop {
        at: node.at,
        income: match node.kind {
            StructureKind::Extractor => rules.economy.extractor_income * 100,
            StructureKind::Hubstation => rules.economy.hub_vp * memory.worth(node.at) * VP_ENERGY,
            _ => 0,
        },
        towers: if node.kind == StructureKind::Core { 0 } else { u32::MAX },
        gap: None,
    });
    let sites = situation.my_structures().filter(|s| !s.built && s.kind == StructureKind::Relay);
    built.chain(sites.map(|site| Stop { at: site_of(site), income: 0, towers: u32::MAX, gap: None })).collect()
}

fn nearest(home: Point, waiting: &[Stop]) -> Option<usize> {
    let reached = (0..waiting.len()).filter(|index| waiting[*index].towers < u32::MAX);
    reached.min_by_key(|index| (waiting[*index].towers, d2(home, waiting[*index].at)))
}
