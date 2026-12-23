use snw_protocol::{Command, Reason, Rules, StructureKind, UnitKind};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Spend {
    Economy,
    Defense,
    Army,
}

impl Spend {
    pub const ALL: [Spend; 3] = [Spend::Economy, Spend::Defense, Spend::Army];

    pub const fn of_structure(kind: StructureKind) -> Spend {
        match kind {
            StructureKind::Turret
            | StructureKind::Bunker
            | StructureKind::Lance
            | StructureKind::Fort
            | StructureKind::Watchtower
            | StructureKind::SupplyStation
            | StructureKind::Battery
            | StructureKind::Depot
            | StructureKind::Silo
            | StructureKind::Wall => Spend::Defense,
            StructureKind::Factory | StructureKind::Airfield => Spend::Army,
            _ => Spend::Economy,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Spend::Economy => "经济",
            Spend::Defense => "防守建筑",
            Spend::Army => "部队",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Ledger {
    discounts: Vec<i64>,
    by_spend: [u32; 3],
    by_structure: [u32; StructureKind::ALL.len()],
    by_unit: [u32; UnitKind::ALL.len()],
    built: [u32; StructureKind::ALL.len()],
    trained: [u32; UnitKind::ALL.len()],
}

impl Ledger {
    pub fn charge(&mut self, situation: &crate::situation::Situation, commands: &[Command]) {
        let rules = &situation.memory.rules;
        self.discounts.clear();
        if commands.iter().any(|c| matches!(c, Command::Train { .. })) {
            self.discounts.extend(
                situation
                    .my_structures()
                    .filter(|s| s.upgrade == Some(snw_protocol::Upgrade::Economy))
                    .map(|s| i64::from(s.id)),
            );
        }
        for command in commands {
            self.book(rules, command, true);
        }
    }

    pub fn refund(&mut self, rules: &Rules, rejected: &[(Command, Reason)]) {
        for (command, _) in rejected {
            self.book(rules, command, false);
        }
    }

    fn book(&mut self, rules: &Rules, command: &Command, charge: bool) {
        let (spend, cost, slot, count) = match command {
            Command::Build { kind, .. } => {
                let cost = rules.structures[*kind].cost.unwrap_or(0);
                (
                    Spend::of_structure(*kind),
                    cost,
                    &mut self.by_structure[*kind as usize],
                    &mut self.built[*kind as usize],
                )
            }
            Command::Upgrade { branch, .. } => {
                let group = Spend::of_structure(branch.building());
                let cost = rules.tactics.map_or(0, |r| r.upgrade_cost);
                let total = &mut self.by_spend[group as usize];
                *total = if charge { *total + cost } else { total.saturating_sub(cost) };
                return;
            }
            Command::Train { kind, at } => {
                let cost =
                    rules.train_cost(*kind, self.discounts.contains(at).then_some(snw_protocol::Upgrade::Economy));
                (Spend::Army, cost, &mut self.by_unit[*kind as usize], &mut self.trained[*kind as usize])
            }
            _ => return,
        };
        let total = &mut self.by_spend[spend as usize];
        if charge {
            *slot += cost;
            *count += 1;
            *total += cost;
        } else {
            *slot = slot.saturating_sub(cost);
            *count = count.saturating_sub(1);
            *total = total.saturating_sub(cost);
        }
    }

    pub fn spent(&self, spend: Spend) -> u32 {
        self.by_spend[spend as usize]
    }

    pub fn total(&self) -> u32 {
        self.by_spend.iter().sum()
    }

    pub fn share_pct(&self, spend: Spend) -> u32 {
        self.spent(spend) * 100 / self.total().max(1)
    }

    pub fn unit_spent(&self, kind: UnitKind) -> u32 {
        self.by_unit[kind as usize]
    }

    pub fn structure_spent(&self, kind: StructureKind) -> u32 {
        self.by_structure[kind as usize]
    }

    pub fn built(&self, kind: StructureKind) -> u32 {
        self.built[kind as usize]
    }

    pub fn trained(&self, kind: UnitKind) -> u32 {
        self.trained[kind as usize]
    }

    // Why: 一类花费的占比只有在总花费足够大时才有意义；开局第一笔花费总是占百分之百。
    pub fn would_exceed(&self, spend: Spend, cost: u32, cap_pct: u32, floor: u32) -> bool {
        let total = self.total() + cost;
        total > floor && (self.spent(spend) + cost) * 100 > total * cap_pct
    }
}
