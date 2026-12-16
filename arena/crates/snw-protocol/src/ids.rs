use serde::de::{self, Deserializer};
use serde::{Deserialize, Serialize, Serializer};

macro_rules! named_enum {
    ($name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
        pub enum $name {
            $($variant),+
        }

        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$variant),+];

            pub const fn name(self) -> &'static str {
                match self {
                    $($name::$variant => $text),+
                }
            }

            pub fn from_name(text: &str) -> Option<Self> {
                match text {
                    $($text => Some($name::$variant),)+
                    _ => None,
                }
            }

            pub const fn index(self) -> usize {
                self as usize
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.name())
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                $name::from_name(&text).ok_or_else(|| de::Error::unknown_variant(&text, &[$($text),+]))
            }
        }
    };
}

named_enum!(StructureKind {
    Core => "core",
    Relay => "relay",
    Extractor => "extractor",
    Hubstation => "hubstation",
    Factory => "factory",
    Turret => "turret",
    Depot => "depot",
    Battery => "battery",
    Outpost => "outpost",
    Wall => "wall",
    Tree => "tree",
    House => "house",
    Bunker => "bunker",
    Lance => "lance",
    Fort => "fort",
    SupplyStation => "supply_station",
});

named_enum!(UnitKind {
    Infantry => "infantry",
    Raider => "raider",
    Heavy => "heavy",
    Siege => "siege",
    Truck => "truck",
    Pioneer => "pioneer",
    Scout => "scout",
    Sapper => "sapper",
});

named_enum!(Doctrine {
    Mobile => "mobile",
    Fortress => "fortress",
    Infiltration => "infiltration",
});

named_enum!(Terrain {
    Plain => "plain",
    Wall => "wall",
    River => "river",
    Ore => "ore",
    Hub => "hub",
});

named_enum!(Power {
    Grid => "grid",
    Island => "island",
    Unpowered => "none",
});

named_enum!(Status {
    Building => "building",
    Paralyzed => "paralyzed",
    Dark => "dark",
    Rebooting => "rebooting",
    Overheated => "overheated",
    Overdrive => "overdrive",
    Island => "island",
    Online => "online",
});

named_enum!(Heat {
    Overdrive => "overdrive",
    Overheated => "overheated",
    Cool => "none",
});

named_enum!(Stance {
    Auto => "auto",
    Passive => "passive",
});

named_enum!(Reason {
    BadFormat => "bad_format",
    UnknownOp => "unknown_op",
    FeatureOff => "feature_off",
    NoSuchEntity => "no_such_entity",
    NotOwner => "not_owner",
    NotAllowed => "not_allowed",
    Duplicate => "duplicate",
    Limit => "limit",
    Busy => "busy",
    NotReady => "not_ready",
    OutOfRange => "out_of_range",
    BadTerrain => "bad_terrain",
    NoAnchor => "no_anchor",
    NoEnergy => "no_energy",
    Blocked => "blocked",
});

named_enum!(EntityKind {
    Unit => "unit",
    Structure => "structure",
    Site => "site",
    Cable => "cable",
});

named_enum!(Signal {
    Attack => "attack",
    Defend => "defend",
    Help => "help",
    NeedEnergy => "need_energy",
    Rally => "rally",
    Custom => "custom",
});

named_enum!(ChannelOp {
    Capture => "capture",
    Hack => "hack",
});

named_enum!(EndReason {
    CoreKill => "core_kill",
    Vp => "vp",
    Time => "time",
    Eliminated => "eliminated",
});

named_enum!(Ruleset {
    Full => "full",
    Basic => "basic",
});

named_enum!(Op {
    Build => "build",
    Scrap => "scrap",
    Train => "train",
    Move => "move",
    AttackMove => "attack_move",
    Patrol => "patrol",
    Attack => "attack",
    Follow => "follow",
    Hold => "hold",
    Stop => "stop",
    Stance => "stance",
    Capture => "capture",
    Hack => "hack",
    Deploy => "deploy",
    Overdrive => "overdrive",
    Cable => "cable",
    Research => "research",
    Give => "give",
    Radar => "radar",
    Repair => "repair",
    Garrison => "garrison",
    Clear => "clear",
});

impl StructureKind {
    pub fn is_fieldwork(self) -> bool {
        matches!(self, Self::Fort | Self::SupplyStation)
    }

    pub fn is_landmark(self) -> bool {
        matches!(self, Self::House | Self::Tree)
    }
}

impl Terrain {
    pub const fn symbol(self) -> char {
        match self {
            Terrain::Plain => '.',
            Terrain::Wall => '#',
            Terrain::River => '~',
            Terrain::Ore => 'o',
            Terrain::Hub => 'H',
        }
    }

    pub const fn from_symbol(symbol: char) -> Option<Self> {
        match symbol {
            '.' => Some(Terrain::Plain),
            '#' => Some(Terrain::Wall),
            '~' => Some(Terrain::River),
            'o' => Some(Terrain::Ore),
            'H' => Some(Terrain::Hub),
            _ => None,
        }
    }

    pub const fn walkable(self) -> bool {
        !matches!(self, Terrain::Wall)
    }
}

impl Op {
    pub const fn takes_unit_slot(self) -> bool {
        matches!(
            self,
            Op::Move
                | Op::AttackMove
                | Op::Patrol
                | Op::Attack
                | Op::Follow
                | Op::Hold
                | Op::Stop
                | Op::Capture
                | Op::Hack
                | Op::Deploy
        )
    }
}
