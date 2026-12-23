use std::path::PathBuf;

use serde_json::Value;
use snw_protocol::{EngineMessage, EngineMessageRef, Rules, ScriptMessage};

fn pack_file(relative: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../supply-net-war").join(relative);
    std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("读不到 {}：{error}", path.display()))
}

fn json(text: &str) -> Value {
    serde_json::from_str(text).expect("资料包里的 JSON 应当合法")
}

#[test]
fn rules_json_round_trips_through_typed_rules() {
    let text = pack_file("rules.json");
    let rules = Rules::from_json(&text).expect("资料包的 rules.json 应当通过校验");
    assert_eq!(serde_json::to_value(&rules).unwrap(), json(&text));
}

#[test]
fn engine_message_examples_round_trip() {
    for name in ["init", "state", "end"] {
        let text = pack_file(&format!("examples/{name}.json"));
        let message: EngineMessage = serde_json::from_str(&text).unwrap_or_else(|error| panic!("{name}：{error}"));
        let borrowed = match &message {
            EngineMessage::Init(init) => EngineMessageRef::Init(init),
            EngineMessage::State(state) => EngineMessageRef::State(state),
            EngineMessage::End(end) => EngineMessageRef::End(end),
        };
        assert_eq!(serde_json::to_value(borrowed).unwrap(), json(&text), "{name}");
    }
}

#[test]
fn script_message_examples_round_trip() {
    for name in ["ready", "commands"] {
        let text = pack_file(&format!("examples/{name}.json"));
        let message: ScriptMessage = serde_json::from_str(&text).unwrap_or_else(|error| panic!("{name}：{error}"));
        assert_eq!(serde_json::to_value(&message).unwrap(), json(&text), "{name}");
    }
}

fn rules_with(edit: impl FnOnce(&mut Value)) -> Result<Rules, String> {
    let mut value = json(&pack_file("rules.json"));
    edit(&mut value);
    Rules::from_json(&value.to_string()).map_err(|error| error.to_string())
}

#[test]
fn rules_reject_missing_unknown_and_inconsistent_values() {
    let missing = rules_with(|value| {
        value["match"].as_object_mut().unwrap().remove("start_energy");
    });
    assert!(missing.unwrap_err().contains("start_energy"));

    let unknown = rules_with(|value| {
        value["economy"]["bonus"] = Value::from(1);
    });
    assert!(unknown.unwrap_err().contains("bonus"));

    let storm_count = rules_with(|value| {
        value["storm"]["count"] = Value::from(5);
    });
    assert!(storm_count.unwrap_err().contains("storm.count"));

    let fractional = rules_with(|value| {
        value["economy"]["core_income"] = Value::from(2.5);
    });
    assert!(fractional.is_err());

    let half_weapon = rules_with(|value| {
        value["units"]["raider"].as_object_mut().unwrap().remove("min_range");
    });
    assert!(half_weapon.unwrap_err().contains("units.raider"));

    let ragged_duration = rules_with(|value| {
        value["units"]["infantry"]["train_ms"] = Value::from(12_010);
    });
    assert!(ragged_duration.unwrap_err().contains("units.infantry.train_ms"));

    let odd_size = rules_with(|value| {
        value["structures"]["relay"]["size"] = Value::from(3);
    });
    assert!(odd_size.unwrap_err().contains("structures.relay.size"));
}

#[test]
fn command_structure_checks_catch_bad_ids_and_coordinates() {
    use snw_protocol::{Command, Reason, StructureKind};
    let duplicate = Command::Hold { ids: vec![7, 7], queue: false };
    assert_eq!(duplicate.structural_problem(), Some(Reason::BadFormat));
    let empty = Command::Stop { ids: vec![] };
    assert_eq!(empty.structural_problem(), Some(Reason::BadFormat));
    let ragged = Command::Build { kind: StructureKind::Relay, x: 70_500, y: 184_000 };
    assert_eq!(ragged.structural_problem(), Some(Reason::BadFormat));
    let fine = Command::Build { kind: StructureKind::Relay, x: 70_000, y: 184_000 };
    assert_eq!(fine.structural_problem(), None);
}

#[test]
fn old_rules_without_walls_round_trip_and_disable_construction() {
    let mut old = json(&pack_file("rules.json"));
    old["structures"].as_object_mut().unwrap().remove("wall");
    old["movement"].as_object_mut().unwrap().remove("waypoint_radius");
    old["movement"].as_object_mut().unwrap().remove("squeeze_range");
    old["movement"].as_object_mut().unwrap().remove("walls_before_corners");
    old["movement"].as_object_mut().unwrap().remove("queue_wait_ms");
    let rules = Rules::from_json(&old.to_string()).unwrap();
    assert!(!rules.structures[snw_protocol::StructureKind::Wall].buildable);
    assert_eq!(serde_json::to_value(rules).unwrap(), old);
}
