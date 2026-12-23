use crate::world::{Order, World};

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

struct Fnv(u64);

impl Fnv {
    fn bytes(&mut self, bytes: &[u8]) {
        for byte in bytes {
            self.0 ^= u64::from(*byte);
            self.0 = self.0.wrapping_mul(FNV_PRIME);
        }
    }

    fn number(&mut self, value: u32) {
        self.bytes(&value.to_le_bytes());
    }

    fn signed(&mut self, value: i32) {
        self.bytes(&value.to_le_bytes());
    }

    fn flag(&mut self, value: bool) {
        self.bytes(&[u8::from(value)]);
    }
}

fn order_code(order: Option<Order>) -> u32 {
    match order {
        None => 0,
        Some(Order::Move { .. }) => 1,
        Some(Order::AttackMove { .. }) => 2,
        Some(Order::Patrol { .. }) => 3,
        Some(Order::Attack { .. }) => 4,
        Some(Order::Follow { .. }) => 5,
        Some(Order::Hold) => 6,
        Some(Order::Capture { .. }) => 7,
        Some(Order::Garrison { .. }) => 8,
        Some(Order::Sheltered { .. }) => 9,
        Some(Order::Clear { .. }) => 10,
    }
}

impl World {
    // Why: 机制带来的字段只在对应开关打开时计入，入门规则的回放校验值和加入这些机制之前相同。
    pub fn checksum(&self) -> u64 {
        let mut hash = Fnv(FNV_OFFSET);
        hash.number(self.tick);
        for player in &self.players {
            if self.rules.features.strategy {
                hash.number(player.repair_ready_ms);
                hash.flag(player.pulse.is_some());
                if let Some(pulse) = player.pulse {
                    hash.signed(pulse.at.x);
                    hash.signed(pulse.at.y);
                    hash.number(pulse.start);
                    hash.flag(pulse.decoy);
                }
            }
            hash.number(player.energy);
            hash.number(player.income);
            hash.flag(player.brownout);
            hash.flag(player.core_alive);
            hash.flag(player.eliminated);
            if self.rules.movement.route_credit_per_tick > 0 {
                hash.signed(player.route_credit);
            }
        }
        for team in &self.teams {
            hash.number(team.vp);
            if self.rules.tactics.is_some() {
                hash.number(team.vp_fraction);
            }
            hash.number(team.eliminated_tick.unwrap_or(u32::MAX));
        }
        for structure in &self.structures {
            for value in [
                structure.id,
                structure.kind.index() as u32,
                structure.owner,
                structure.hp,
                structure.progress_ms,
                structure.damage_taken,
                structure.power.index() as u32,
                structure.reboot_ms,
                structure.attack_cd,
                structure.charge,
                structure.assigned.unwrap_or(0),
                structure.engaged.unwrap_or(0),
                structure.expose_ms,
            ] {
                hash.number(value);
            }
            if structure.kind == snw_protocol::StructureKind::SupplyStation {
                hash.number(structure.stock);
            }
            if self.rules.tactics.is_some() {
                hash.number(structure.upgrade.map_or(0, |v| v.index() as u32 + 1));
                hash.number(structure.emergency_seconds);
            }
            hash.signed(structure.pos.x);
            hash.signed(structure.pos.y);
            hash.flag(structure.built);
            if let Some(training) = structure.training {
                if self.rules.tactics.is_some() {
                    hash.number(training.paid);
                }
                hash.number(training.kind.index() as u32);
                hash.number(training.unit_id);
                hash.number(training.done_ms);
                hash.flag(training.waiting);
            }
            if self.rules.features.overdrive {
                hash.number(structure.overdrive_ms);
                hash.number(structure.overheat_ms);
            }
            if self.rules.strike.is_some() {
                hash.number(structure.arm_ms);
            }
            if self.rules.combat.core_loss.is_some() {
                hash.number(structure.lost);
            }
            if self.rules.facilities.is_some() {
                hash.number(structure.holder);
                hash.number(structure.claimant);
                hash.number(structure.claim_ms);
            }
        }
        for unit in &self.units {
            for value in [
                unit.id,
                unit.kind.index() as u32,
                unit.owner,
                unit.hp,
                unit.rations,
                unit.cargo,
                unit.attack_cd,
                unit.stance.index() as u32,
                order_code(unit.order),
                unit.queue.len() as u32,
                unit.engaged.unwrap_or(0),
                unit.stall_ms,
                unit.expose_ms,
            ] {
                hash.number(value);
            }
            if let Some(Order::Garrison { target } | Order::Sheltered { target } | Order::Clear { target }) = unit.order
            {
                hash.number(target);
            }
            for value in [unit.pos.x, unit.pos.y, unit.rest.x, unit.rest.y] {
                hash.signed(value);
            }
            if self.rules.tactics.is_some() {
                hash.number(unit.occupying.map_or(0, |i| i as u32 + 1));
                hash.number(unit.held_ms);
                hash.flag(unit.concealed);
            }
            hash.number(unit.abandoned.len() as u32);
            for id in &unit.abandoned {
                hash.number(*id);
            }
            if self.rules.features.flank {
                hash.flag(unit.flanked);
                for press in &unit.presses {
                    hash.number(press.by);
                    hash.number(press.tick);
                }
            }
            if self.rules.combat.suppress.is_some() {
                hash.number(unit.suppressed_ms);
            }
            if self.rules.features.capture {
                let channel =
                    unit.channel.map_or([0, 0, 0], |channel| [channel.target, channel.owner, channel.done_ms]);
                for value in channel {
                    hash.number(value);
                }
            }
        }
        for ore in &self.ores {
            hash.number(ore.reserve);
        }
        for w in &self.wrecks {
            for n in [w.id, w.energy, w.rations, w.remaining_ms, w.worker, w.recovered_ms] {
                hash.number(n);
            }
            hash.signed(w.pos.x);
            hash.signed(w.pos.y);
        }
        for strike in &self.strikes {
            hash.number(strike.by);
            hash.number(strike.left_ms);
            hash.signed(strike.at.x);
            hash.signed(strike.at.y);
            // 旧规则的导弹没有编号，照当时的字段算。
            if strike.id != 0 {
                hash.number(strike.id);
                hash.number(strike.hp);
            }
        }
        hash.0
    }
}
