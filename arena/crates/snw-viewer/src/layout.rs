use serde::Serialize;

pub trait Put: Copy {
    const TYPE: &'static str;
    fn put(self, out: &mut Vec<u8>);
}

impl Put for u8 {
    const TYPE: &'static str = "u8";
    fn put(self, out: &mut Vec<u8>) {
        out.push(self);
    }
}

impl Put for u16 {
    const TYPE: &'static str = "u16";
    fn put(self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.to_le_bytes());
    }
}

impl Put for u32 {
    const TYPE: &'static str = "u32";
    fn put(self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.to_le_bytes());
    }
}

impl Put for i32 {
    const TYPE: &'static str = "i32";
    fn put(self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.to_le_bytes());
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct ColumnInfo {
    pub name: &'static str,
    #[serde(rename = "type")]
    pub kind: &'static str,
}

#[derive(Clone, Debug, Serialize)]
pub struct SectionInfo {
    pub name: &'static str,
    pub columns: Vec<ColumnInfo>,
}

pub trait Section: Sized {
    const NAME: &'static str;
    fn info() -> SectionInfo;
    fn write(rows: &[Self], out: &mut Vec<u8>);
}

pub fn pad(out: &mut Vec<u8>) {
    while !out.len().is_multiple_of(4) {
        out.push(0);
    }
}

// Why: 列名、类型和写出顺序只在这里定义一次，场景里的列布局由它生成，主线程按布局解码（《引擎实现说明》8.3）。
macro_rules! section {
    ($row:ident, $name:literal { $($field:ident: $ty:ty),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
        pub struct $row {
            $(pub $field: $ty),+
        }

        impl Section for $row {
            const NAME: &'static str = $name;

            fn info() -> SectionInfo {
                SectionInfo { name: $name, columns: vec![$(ColumnInfo { name: stringify!($field), kind: <$ty as Put>::TYPE }),+] }
            }

            fn write(rows: &[Self], out: &mut Vec<u8>) {
                $(
                    for row in rows {
                        row.$field.put(out);
                    }
                    pad(out);
                )+
            }
        }
    };
}

section!(PlayerRow, "players" { id: u8, team: u8, state: u8, energy: u32, income: u32, pop: u32 });
section!(TeamRow, "teams" { id: u8, vp: u32, worth: u32 });
section!(OreRow, "ores" { reserve: u32, seen: u32 });
section!(UnitRow, "units" {
    id: u32,
    kind: u8,
    owner: u8,
    state: u16,
    x: i32,
    y: i32,
    dir_x: i32,
    dir_y: i32,
    hp: u32,
    hp_max: u32,
    rations: u32,
    rations_max: u32,
    cargo: u32,
    fired_at: u32,
    order: u8,
    order_x: i32,
    order_y: i32,
    seen: u32,
    kills: u16,
});
section!(StructureRow, "structures" {
    id: u32,
    kind: u8,
    owner: u8,
    state: u16,
    x: i32,
    y: i32,
    half: i32,
    hp: u32,
    hp_max: u32,
    progress: u16,
    power: u8,
    training: u8,
    training_progress: u16,
    charge: u32,
    upgrade: u8,
    emergency_seconds: u32,
    fired_at: u32,
    aim_x: i32,
    aim_y: i32,
    toward: u32,
    cut: u16,
    seen: u32,
    deck: u8,
    arm: u16,
    holder: u8,
    claimant: u8,
    claim: u16,
});
section!(LinkRow, "links" { a: u32, b: u32, ax: i32, ay: i32, bx: i32, by: i32 });
section!(ShotRow, "shots" { shooter: u32, target: u32, class: u8, kind: u8, owner: u8, from_x: i32, from_y: i32, to_x: i32, to_y: i32 });
section!(EventRow, "events" { what: u8, class: u8, kind: u8, owner: u8, id: u32, x: i32, y: i32, value: u32 });
section!(GhostRow, "ghosts" { id: u32, kind: u8, owner: u8, built: u8, x: i32, y: i32, hp: u32, hp_max: u32, deck: u8 });
section!(VisibleRow, "visible" { word: u32 });
section!(ExploredRow, "explored" { word: u32 });
section!(OccupationRow, "occupations" { x: i32, y: i32, team: u8, held_ms: u32 });
section!(WreckRow, "wrecks" { x: i32, y: i32, energy: u32, rations: u32, recovered_ms: u32, remaining_ms: u32 });
section!(ObjectiveRow, "objectives" { x: i32, y: i32, starts_in_ms: u32, remaining_ms: u32, controller: u8, decisive: u8, reward_pct: u32 });
section!(StrikeRow, "strikes" { x: i32, y: i32, from_x: i32, from_y: i32, by: u8, left_ms: u32, id: u32 });
section!(NoteRow, "notes" { byte: u8 });

pub const HEADER: [&str; 4] = ["length", "tick", "stream", "flags"];

pub fn sections() -> Vec<SectionInfo> {
    vec![
        PlayerRow::info(),
        TeamRow::info(),
        OreRow::info(),
        UnitRow::info(),
        StructureRow::info(),
        LinkRow::info(),
        ShotRow::info(),
        EventRow::info(),
        GhostRow::info(),
        VisibleRow::info(),
        ExploredRow::info(),
        OccupationRow::info(),
        WreckRow::info(),
        ObjectiveRow::info(),
        StrikeRow::info(),
        NoteRow::info(),
    ]
}
