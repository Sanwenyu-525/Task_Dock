//! Custom desktop partitions: versioned local layout catalog and pure mutations.
//! The existing zone-overrides document remains the sole authority.
use std::collections::{HashMap, HashSet};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use crate::error::{AppError, AppResult};
use super::{normalize_path_key, MAX_ZONE_OVERRIDES, ZONES};

pub const MAX_CUSTOM_PARTITIONS: usize = 20;
const MAX_NAME_CHARS: usize = 40;
const CUSTOM_PREFIX: &str = "custom-";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DesktopPartitionKind { Builtin, Custom }

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DesktopPartition {
    pub id: String,
    pub kind: DesktopPartitionKind,
    pub label_key: Option<String>,
    pub name: Option<String>,
    pub visible_scenes: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum DesktopPartitionMutation {
    Create { name: String },
    Rename { id: String, name: String },
    Delete { id: String },
}

pub(in crate::desktop_layer) struct ZoneDocument {
    pub version: u8,
    pub catalog: Vec<DesktopPartition>,
    pub overrides: HashMap<String, String>,
}

pub(in crate::desktop_layer) fn builtin_catalog() -> Vec<DesktopPartition> {
    ZONES.iter().map(|id| {
        let scenes: &[&str] = match *id {
            "dev" => &["daily", "coding"],
            "docs" => &["daily", "writing"],
            _ => &["daily", "coding", "writing"],
        };
        DesktopPartition {
            id: (*id).into(), kind: DesktopPartitionKind::Builtin,
            label_key: Some(format!("desktopLayer.cabin.zone.{id}")), name: None,
            visible_scenes: scenes.iter().map(|s| (*s).into()).collect(),
        }
    }).collect()
}

fn malformed() -> AppError {
    AppError::Conflict("桌面分区布局版本或结构异常，不能安全覆盖".into())
}
fn valid_custom_id(id: &str) -> bool {
    id.strip_prefix(CUSTOM_PREFIX).and_then(|raw| uuid::Uuid::parse_str(raw).ok())
        .is_some_and(|id_value| format!("{CUSTOM_PREFIX}{id_value}") == id)
}
fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.trim() == name && name.chars().count() <= MAX_NAME_CHARS
        && !name.chars().any(char::is_control)
        && !matches!(name.to_lowercase().as_str(), "dev"|"docs"|"apps"|"inbox"|"shelf"|"note")
}
fn edited_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if !valid_name(name) {
        return Err(AppError::Validation("分区名称不能为空、超过40字或包含保留名称/控制字符".into()));
    }
    Ok(name.to_owned())
}
fn valid_scenes(value: &Value) -> Option<Vec<String>> {
    let mut seen = HashSet::new();
    let mut scenes = Vec::new();
    for raw in value.as_array()? {
        let scene = raw.as_str()?;
        if !matches!(scene, "daily"|"coding"|"writing") || !seen.insert(scene) { return None; }
        scenes.push(scene.to_string());
    }
    // Daily is always a reachable management context.
    seen.contains("daily").then_some(scenes)
}

/// Strict read for the persistence contract. Invalid data is not an empty catalog.
pub(in crate::desktop_layer) fn parse_zone_document(value: Option<&Value>) -> AppResult<ZoneDocument> {
    let mut catalog = builtin_catalog();
    let mut overrides = HashMap::new();
    let Some(value) = value else { return Ok(ZoneDocument { version: 1, catalog, overrides }); };
    let object = value.as_object().ok_or_else(malformed)?;
    let version = match object.get("version") {
        None => 1,
        Some(value) => match value.as_u64() {
            Some(1) => 1,
            Some(2) => 2,
            _ => return Err(malformed()),
        },
    };
    let mut ids: HashSet<String> = catalog.iter().map(|p| p.id.clone()).collect();
    if version == 2 {
        let entries = object.get("custom_partitions").and_then(Value::as_array).ok_or_else(malformed)?;
        if entries.len() > MAX_CUSTOM_PARTITIONS { return Err(malformed()); }
        let mut names = HashSet::new();
        for entry in entries {
            let id = entry.get("id").and_then(Value::as_str).filter(|s| valid_custom_id(s)).ok_or_else(malformed)?;
            let name = entry.get("name").and_then(Value::as_str).filter(|s| valid_name(s)).ok_or_else(malformed)?;
            let scenes = entry.get("visible_scenes").and_then(valid_scenes).ok_or_else(malformed)?;
            if !ids.insert(id.to_owned()) || !names.insert(name.to_lowercase()) { return Err(malformed()); }
            catalog.push(DesktopPartition {
                id: id.to_owned(), kind: DesktopPartitionKind::Custom,
                name: Some(name.to_owned()), label_key: None, visible_scenes: scenes,
            });
        }
    }
    let map = match object.get("zones") {
        None if version == 1 => return Ok(ZoneDocument { version, catalog, overrides }),
        Some(value) => value.as_object().ok_or_else(malformed)?,
        _ => return Err(malformed()),
    };
    if map.len() > MAX_ZONE_OVERRIDES { return Err(malformed()); }
    for (raw, id) in map {
        let key = normalize_path_key(raw);
        let id = id.as_str().filter(|id| ids.contains(*id)).ok_or_else(malformed)?;
        if key.is_empty() || overrides.insert(key, id.to_owned()).is_some() { return Err(malformed()); }
    }
    Ok(ZoneDocument { version, catalog, overrides })
}

pub(in crate::desktop_layer) struct PartitionEdit {
    pub value: Value,
    pub created_id: Option<String>,
    pub affected_assignment_count: usize,
}

/// Only mutate a server-read document. Preserve unowned fields and all
/// assignments except those explicitly transferred out of the deleted partition.
pub(in crate::desktop_layer) fn edit_partition(previous: Option<&Value>, operation: DesktopPartitionMutation) -> AppResult<PartitionEdit> {
    let doc = parse_zone_document(previous)?;
    let mut value = previous.cloned().unwrap_or_else(|| json!({"version":1,"zones":{}}));
    let mut created_id = None;
    let mut affected_assignment_count = 0;
    let name_available = |name: &str, except: Option<&str>| {
        !doc.catalog.iter().any(|p| p.kind == DesktopPartitionKind::Custom
            && except != Some(p.id.as_str())
            && p.name.as_ref().is_some_and(|old| old.to_lowercase() == name.to_lowercase()))
    };
    match operation {
        DesktopPartitionMutation::Create { name } => {
            let name = edited_name(&name)?;
            if doc.catalog.len() - ZONES.len() >= MAX_CUSTOM_PARTITIONS {
                return Err(AppError::Validation(format!("最多创建 {MAX_CUSTOM_PARTITIONS} 个自定义分区")));
            }
            if !name_available(&name, None) { return Err(AppError::Conflict("分区名称已存在".into())); }
            if doc.version == 1 {
                // An old compatible opaque field must never be silently repurposed.
                if value.get("custom_partitions").is_some() { return Err(malformed()); }
                value["custom_partitions"] = json!([]);
                value["version"] = json!(2);
                if value.get("zones").is_none() { value["zones"] = json!({}); }
            }
            let id = format!("{CUSTOM_PREFIX}{}", uuid::Uuid::new_v4());
            value["custom_partitions"].as_array_mut().ok_or_else(malformed)?.push(json!({
                "id":id, "name":name, "visible_scenes":["daily","coding","writing"]
            }));
            created_id = Some(id);
        }
        DesktopPartitionMutation::Rename { id, name } => {
            let name = edited_name(&name)?;
            if doc.version != 2 || !valid_custom_id(&id) || !name_available(&name, Some(&id)) {
                return Err(AppError::Validation("分区不可重命名或名称重复".into()));
            }
            let entry = value.get_mut("custom_partitions").and_then(Value::as_array_mut)
                .and_then(|entries| entries.iter_mut().find(|entry| entry.get("id").and_then(Value::as_str) == Some(id.as_str())))
                .ok_or_else(|| AppError::Conflict("自定义分区已不存在，请刷新".into()))?;
            // Preserve opaque compatible metadata on the record.
            entry["name"] = Value::String(name);
        }
        DesktopPartitionMutation::Delete { id } => {
            if doc.version != 2 || !valid_custom_id(&id) { return Err(AppError::Validation("默认分区不能删除".into())); }
            let entries = value.get_mut("custom_partitions").and_then(Value::as_array_mut).ok_or_else(malformed)?;
            let index = entries.iter().position(|entry| entry.get("id").and_then(Value::as_str) == Some(id.as_str()))
                .ok_or_else(|| AppError::Conflict("自定义分区已不存在，请刷新".into()))?;
            entries.remove(index);
            // This is every persisted path, not a possibly truncated or offline directory scan.
            for target in value.get_mut("zones").and_then(Value::as_object_mut).ok_or_else(malformed)?.values_mut() {
                if target.as_str() == Some(id.as_str()) {
                    *target = json!("inbox");
                    affected_assignment_count += 1;
                }
            }
        }
    }
    parse_zone_document(Some(&value))?;
    Ok(PartitionEdit { value, created_id, affected_assignment_count })
}
