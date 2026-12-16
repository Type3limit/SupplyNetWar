use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ParamSpec {
    pub name: &'static str,
    pub default: i64,
    pub min: i64,
    pub max: i64,
    pub help: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ParamError {
    Unknown(String),
    OutOfRange { name: &'static str, value: i64, min: i64, max: i64 },
    Malformed(String),
    Level { bot: &'static str, level: &'static str },
}

impl fmt::Display for ParamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ParamError::Unknown(name) => write!(f, "没有参数 {name}"),
            ParamError::OutOfRange { name, value, min, max } => {
                write!(f, "参数 {name} 的值 {value} 不在 {min} 到 {max} 之间")
            }
            ParamError::Malformed(text) => write!(f, "参数写法应为 名字=整数，收到 {text}"),
            ParamError::Level { bot, level } => write!(f, "陪练 {bot} 没有 {level} 这一档内核"),
        }
    }
}

impl std::error::Error for ParamError {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Params {
    specs: &'static [ParamSpec],
    values: Vec<i64>,
}

impl Params {
    pub fn new(specs: &'static [ParamSpec], overrides: &[(String, i64)]) -> Result<Params, ParamError> {
        let mut values: Vec<i64> = specs.iter().map(|spec| spec.default).collect();
        for (name, value) in overrides {
            let index =
                specs.iter().position(|spec| spec.name == name).ok_or_else(|| ParamError::Unknown(name.clone()))?;
            let spec = &specs[index];
            if *value < spec.min || *value > spec.max {
                return Err(ParamError::OutOfRange { name: spec.name, value: *value, min: spec.min, max: spec.max });
            }
            values[index] = *value;
        }
        Ok(Params { specs, values })
    }

    pub fn get(&self, name: &str) -> i64 {
        let index = self.specs.iter().position(|spec| spec.name == name);
        self.values[index.unwrap_or_else(|| panic!("陪练没有声明参数 {name}"))]
    }

    pub fn count(&self, name: &str) -> u32 {
        u32::try_from(self.get(name)).unwrap_or(0)
    }

    pub fn parse_override(text: &str) -> Result<(String, i64), ParamError> {
        let (name, value) = text.split_once('=').ok_or_else(|| ParamError::Malformed(text.into()))?;
        let value = value.trim().parse::<i64>().map_err(|_| ParamError::Malformed(text.into()))?;
        Ok((name.trim().into(), value))
    }
}
