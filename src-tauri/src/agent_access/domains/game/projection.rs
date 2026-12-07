//! 桌面证据快照保留原值，Agent 只得到不含本机文件定位信息的领域投影。

use serde_json::{json, Value};

fn local_file_reference(value: &str) -> bool {
    let value = value.trim();
    let bytes = value.as_bytes();
    value.starts_with(['/', '\\'])
        || value.to_ascii_lowercase().starts_with("file:")
        || (bytes.len() > 2
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'/' | b'\\'))
}

pub(crate) fn for_agent(mut value: Value) -> Value {
    match &mut value {
        Value::Object(object) => {
            for key in [
                "evidenceAssetPath",
                "artifactPath",
                "logPath",
                "projectRoot",
            ] {
                object.remove(key);
            }
            if let Some(asset) = object
                .get_mut("evidenceAsset")
                .and_then(Value::as_object_mut)
            {
                asset.remove("path");
            }
            if object
                .get("artifactRef")
                .and_then(Value::as_str)
                .is_some_and(local_file_reference)
            {
                object.insert("artifactRef".into(), json!("本机文件引用（路径已隐藏）"));
            }
            if matches!(
                object.get("label").and_then(Value::as_str),
                Some("构建产物" | "发行产物")
            ) && object
                .get("value")
                .and_then(Value::as_str)
                .is_some_and(local_file_reference)
            {
                object.insert("value".into(), json!("本机文件引用（路径已隐藏）"));
            }
            for entry in object.values_mut() {
                *entry = for_agent(std::mem::take(entry));
            }
        }
        Value::Array(items) => {
            for entry in items {
                *entry = for_agent(std::mem::take(entry));
            }
        }
        _ => {}
    }
    value
}
