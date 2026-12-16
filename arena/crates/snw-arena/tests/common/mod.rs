use std::path::PathBuf;
use std::process::{Command, Output};

pub fn arena() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_arena"))
}

pub fn pack() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supply-net-war")
}

pub fn checked(output: Output) -> String {
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    assert!(output.status.success(), "命令失败：{stdout}\n{}", String::from_utf8_lossy(&output.stderr));
    stdout
}

pub fn arena_json(args: &[&str]) -> serde_json::Value {
    let mut command = Command::new(arena());
    command.args(args).arg("--rules").arg(pack().join("rules.json")).args(["--ruleset", "basic"]);
    serde_json::from_str(&checked(command.output().expect("启动 arena"))).expect("JSON")
}
