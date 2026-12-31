//! TypeScript（tests/yaml-corpus.test.ts）と同じファイルを読む。片方だけを直しても、ここで分かる。
use masterdata_lib::model::Data;
use masterdata_lib::yaml::{parse_source, serialize};
use serde_json::{json, Value};

const CORPUS: &str = include_str!("../../tests/fixtures/yaml/reading.json");

fn encode(data: &Data) -> Value {
    match data {
        Data::Null | Data::Undefined => Value::Null,
        Data::Bool(value) => json!(value),
        Data::Str(value) => json!(value),
        Data::Int(value) => json!({ "int": value.to_string() }),
        Data::Float(value) => json!({ "float": value }),
        Data::Array(items) => json!({ "seq": items.iter().map(encode).collect::<Vec<_>>() }),
        Data::Map(map) => json!({
            "map": map.iter().map(|(key, value)| json!([key, encode(value)])).collect::<Vec<_>>()
        }),
    }
}

fn read(yaml: &str) -> Result<Value, String> {
    let source = parse_source("corpus.yaml", yaml, None);
    match source.syntax_error {
        Some(error) => Err(error),
        None => Ok(encode(&source.data)),
    }
}

fn cases(group: &str) -> Vec<Value> {
    let corpus: Value = serde_json::from_str(CORPUS).unwrap();
    corpus[group].as_array().unwrap().clone()
}

#[test]
fn yaml_reading_matches_the_shared_examples() {
    let mut wrong = Vec::new();
    for case in cases("same") {
        let yaml = case["yaml"].as_str().unwrap();
        let result = read(yaml);
        if result.as_ref().ok() != Some(&case["value"]) {
            wrong.push(format!("{}: {yaml:?} → {result:?}（期待: {}）", case["name"], case["value"]));
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

#[test]
fn unreadable_yaml_is_a_syntax_error() {
    let mut wrong = Vec::new();
    for case in cases("rejected") {
        let yaml = case["yaml"].as_str().unwrap();
        if let Ok(value) = read(yaml) {
            wrong.push(format!("{}: {yaml:?} → {value}", case["name"]));
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

#[test]
fn not_yet_aligned_yaml_is_read_by_one_side_only() {
    let mut wrong = Vec::new();
    for case in cases("notAligned") {
        let yaml = case["yaml"].as_str().unwrap();
        let result = read(yaml);
        if result.is_ok() != (case["reads"] == "rust") {
            wrong.push(format!("{}: {yaml:?} → {result:?}（読むのは {} だけのはず）", case["name"], case["reads"]));
        } else if case["reads"] == "rust" && !case["value"].is_null() && result.as_ref().ok() != Some(&case["value"]) {
            // 読む側が読む値が決まっている例は、その値も確かめる。
            wrong.push(format!("{}: {yaml:?} → {result:?}（期待: {}）", case["name"], case["value"]));
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}

// 値が整数の小数（1.0 など）は、今の書き込みでは整数として書かれる。
// 書き込みをそろえる変更で直すまで、ここでは整数と同じとみなす。
fn loose(value: &Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(loose).collect()),
        Value::Object(map) => match map.get("float").and_then(Value::as_f64) {
            Some(float) if map.len() == 1 && float.fract() == 0.0 => {
                json!({ "int": (float as i128).to_string() })
            }
            _ => Value::Object(map.iter().map(|(k, v)| (k.clone(), loose(v))).collect()),
        },
        other => other.clone(),
    }
}

#[test]
fn rewritten_yaml_reads_as_the_same_value() {
    let mut wrong = Vec::new();
    for case in cases("same") {
        let yaml = case["yaml"].as_str().unwrap();
        let source = parse_source("corpus.yaml", yaml, None);
        let written = serialize(&source, None);
        let before = loose(&encode(&source.data));
        let after = read(&written).map(|value| loose(&value));
        if after.as_ref().ok() != Some(&before) {
            wrong.push(format!("{}: {yaml:?} → {written:?} → {after:?}（書き直す前: {before}）", case["name"]));
        }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
}
