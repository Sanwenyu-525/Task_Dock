//! Transactional layout preference CAS. Uses existing application_settings rows.
use std::collections::HashMap;

use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::db::Db;
use crate::error::{AppError, AppResult};
use super::desktop_layout::{
    builtin_catalog, decode_item_order, decode_view_prefs, edit_partition, parse_zone_document,
    DesktopPartition, DesktopPartitionMutation, DesktopViewPrefs,
    ITEM_ORDER_KEY, VIEW_PREFS_KEY, ZONE_OVERRIDES_KEY,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum LayoutKey { Zones, Order, View }

impl LayoutKey {
    pub(super) fn name(self) -> &'static str {
        match self { Self::Zones => ZONE_OVERRIDES_KEY, Self::Order => ITEM_ORDER_KEY, Self::View => VIEW_PREFS_KEY }
    }

    fn index(self) -> usize {
        match self { Self::Zones => 0, Self::Order => 1, Self::View => 2 }
    }

    fn managed(self) -> &'static [&'static str] {
        match self {
            Self::Zones => &["version", "zones"],
            Self::Order => &["version", "order"],
            Self::View => &["version", "auto_arrange", "snap_to_grid", "sort_by",
                "sort_desc", "icon_size", "show_icons"],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LayoutRevisions {
    // Null means that persisted key cannot be verified/updated safely. A missing
    // row is valid and has its own stable revision token.
    pub zone_overrides: Option<String>,
    pub item_order: Option<String>,
    pub view_prefs: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) struct StoredLayout {
    pub(super) overrides: HashMap<String, String>,
    pub(super) partition_catalog: Vec<DesktopPartition>,
    pub(super) zone_schema_version: Option<u8>,
    pub(super) order: Vec<String>,
    pub(super) view_prefs: DesktopViewPrefs,
    pub(super) revisions: LayoutRevisions,
}

pub(super) struct LayoutReceipt { pub(super) layout: StoredLayout, pub(super) changed: bool }

const NONCE: &str = "_layout_write_nonce";

fn revision(raw: Option<&str>) -> String {
    let mut digest = Sha256::new();
    match raw {
        Some(raw) => { digest.update([1u8]); digest.update(raw.as_bytes()); }
        None => digest.update([0u8]),
    }
    format!("{:x}", digest.finalize())
}

// serde_json::Value silently keeps the last value for duplicate object keys.
// Validate every nested object before converting to Value, including opaque
// metadata that mutations retain. The normal Value decoder remains authoritative
// for the actual values (not a second reimplementation of JSON coercion).
struct UniqueJsonKeys;

impl<'de> serde::Deserialize<'de> for UniqueJsonKeys {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::{self, MapAccess, SeqAccess, Visitor};

        struct UniqueVisitor;
        impl<'de> Visitor<'de> for UniqueVisitor {
            type Value = UniqueJsonKeys;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("JSON with unique keys in each object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut keys = std::collections::HashSet::new();
                while let Some(key) = map.next_key::<String>()? {
                    if !keys.insert(key) {
                        return Err(de::Error::custom("duplicate JSON object key"));
                    }
                    map.next_value::<UniqueJsonKeys>()?;
                }
                Ok(UniqueJsonKeys)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<UniqueJsonKeys>()?.is_some() {}
                Ok(UniqueJsonKeys)
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> { Ok(UniqueJsonKeys) }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> { Ok(UniqueJsonKeys) }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> { Ok(UniqueJsonKeys) }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> { Ok(UniqueJsonKeys) }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> { Ok(UniqueJsonKeys) }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> { Ok(UniqueJsonKeys) }
        }

        deserializer.deserialize_any(UniqueVisitor)
    }
}

struct RawLayout { rows: [Option<String>; 3] }

impl RawLayout {
    fn read(conn: &Connection) -> AppResult<Self> {
        let mut raw = Self { rows: [None, None, None] };
        let mut stmt = conn.prepare("SELECT key, value FROM application_settings WHERE key IN (?1, ?2, ?3)")?;
        let values = stmt.query_map(params![ZONE_OVERRIDES_KEY, ITEM_ORDER_KEY, VIEW_PREFS_KEY],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        for row in values {
            let (key, value) = row?;
            let kind = match key.as_str() {
                ZONE_OVERRIDES_KEY => LayoutKey::Zones,
                ITEM_ORDER_KEY => LayoutKey::Order,
                VIEW_PREFS_KEY => LayoutKey::View,
                _ => continue,
            };
            raw.rows[kind.index()] = Some(value);
        }
        Ok(raw)
    }

    fn token(&self, kind: LayoutKey) -> String { revision(self.rows[kind.index()].as_deref()) }

    fn value(&self, kind: LayoutKey) -> AppResult<Option<Value>> {
        let Some(raw) = &self.rows[kind.index()] else { return Ok(None) };
        if kind == LayoutKey::Zones {
            serde_json::from_str::<UniqueJsonKeys>(raw)
                .map_err(|_| AppError::Conflict("桌面分区布局设置损坏或包含重复字段，不能安全覆盖".into()))?;
        }
        let value: Value = serde_json::from_str(raw)
            .map_err(|_| AppError::Conflict("桌面布局设置损坏，不能安全覆盖".into()))?;
        if kind == LayoutKey::Zones {
            parse_zone_document(Some(&value))?;
            return Ok(Some(value));
        }
        if !value.is_object() || value.get("version").is_some_and(|v| v.as_u64() != Some(1)) {
            return Err(AppError::Conflict("桌面布局设置版本不兼容，不能安全覆盖".into()));
        }
        // Legacy shapes without version were already supported by existing decoders.
        // Explicit malformed containers are not silently reinterpreted as empty.
        let malformed = match kind {
            LayoutKey::Zones => unreachable!("zone documents were validated above"),
            LayoutKey::Order => value.get("order").is_some_and(|v| {
                v.as_array().is_none_or(|order| decode_item_order(Some(&value)).len() != order.len())
            }),
            LayoutKey::View => {
                ["auto_arrange", "snap_to_grid", "show_icons"].iter().any(|key| {
                    value.get(*key).is_some_and(|v| !v.is_boolean())
                }) || value.get("sort_by").is_some_and(|v| {
                    !matches!(v.as_str(), Some("name" | "type" | "date"))
                }) || value.get("icon_size").is_some_and(|v| {
                    !matches!(v.as_str(), Some("small" | "medium" | "large"))
                }) || value.get("sort_desc").is_some_and(|v| !v.is_boolean() && !v.is_null())
            }
        };
        if malformed {
            return Err(AppError::Conflict("桌面布局设置结构异常，不能安全覆盖".into()));
        }
        Ok(Some(value))
    }

    fn snapshot(&self) -> StoredLayout {
        // Preserve the existing read-only default fallback for an unavailable
        // preference, but expose an unavailable token so new callers cannot
        // overwrite it. Corruption in one key must not disable other keys or files.
        let zones = self.value(LayoutKey::Zones);
        let order = self.value(LayoutKey::Order);
        let prefs = self.value(LayoutKey::View);
        let revisions = LayoutRevisions {
            zone_overrides: zones.is_ok().then(|| self.token(LayoutKey::Zones)),
            item_order: order.is_ok().then(|| self.token(LayoutKey::Order)),
            view_prefs: prefs.is_ok().then(|| self.token(LayoutKey::View)),
        };
        let zone_doc = zones.ok().and_then(|value| parse_zone_document(value.as_ref()).ok());
        let (overrides, partition_catalog, zone_schema_version) = match zone_doc {
            Some(doc) => (doc.overrides, doc.catalog, Some(doc.version)),
            None => (HashMap::new(), builtin_catalog(), None),
        };
        StoredLayout {
            overrides, partition_catalog, zone_schema_version,
            order: decode_item_order(order.ok().flatten().as_ref()),
            view_prefs: decode_view_prefs(prefs.ok().flatten().as_ref()),
            revisions,
        }
    }
}

pub(super) fn read_layout(db: &Db) -> AppResult<StoredLayout> {
    // One SELECT reads all keys, independent from the later filesystem enumeration.
    db.with_conn(|conn| Ok(RawLayout::read(conn)?.snapshot()))
}

pub(super) fn replace_layout(
    db: &Db, key: LayoutKey, expected: Option<&str>, desired: Value,
) -> AppResult<LayoutReceipt> {
    db.with_transaction(|conn| replace_in_transaction(conn, key, expected, desired))
}

fn replace_in_transaction(
    conn: &Connection, key: LayoutKey, expected: Option<&str>, desired: Value,
) -> AppResult<LayoutReceipt> {
    let mut raw = RawLayout::read(conn)?;
    let token = raw.token(key);
    if expected.is_some_and(|expected| expected != token.as_str()) {
        return Err(AppError::Conflict("桌面布局已被修改，请刷新后重试".into()));
    }

    let previous = raw.value(key)?;
    // No generic or legacy whole-map write is allowed to downgrade V2.
    if key == LayoutKey::Zones && parse_zone_document(previous.as_ref())?.version == 2 {
        return Err(AppError::Conflict("旧版归类写入不支持自定义分区，请刷新客户端".into()));
    }
    replace_fields_in_raw(conn, raw, key, previous, desired)
}

fn replace_fields_in_raw(
    conn: &Connection, raw: RawLayout, key: LayoutKey,
    previous: Option<Value>, desired: Value,
) -> AppResult<LayoutReceipt> {
    let mut merged = previous.clone().unwrap_or_else(|| serde_json::json!({}));
    let current = merged.as_object_mut().ok_or_else(|| AppError::Conflict("桌面布局设置异常".into()))?;
    let next = desired.as_object().ok_or_else(|| AppError::Validation("无效的桌面布局数据".into()))?;
    // Preserve opaque compatible metadata. Replace managed fields, including
    // optional sort_desc deletion, rather than blindly merging the user's maps.
    for field in key.managed() {
        current.remove(*field);
        if let Some(value) = next.get(*field) {
            current.insert((*field).to_owned(), value.clone());
        }
    }

    write_document(conn, raw, key, previous, merged)
}

fn write_document(
    conn: &Connection, mut raw: RawLayout, key: LayoutKey,
    previous: Option<Value>, mut merged: Value,
) -> AppResult<LayoutReceipt> {
    if key == LayoutKey::Zones { parse_zone_document(Some(&merged))?; }
    if previous.as_ref() == Some(&merged) {
        return Ok(LayoutReceipt { layout: raw.snapshot(), changed: false });
    }

    merged[NONCE] = Value::String(uuid::Uuid::new_v4().to_string());
    let serialized = serde_json::to_string(&merged)?;
    conn.execute(
        "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key.name(), &serialized, crate::agents::now_iso()],
    )?;
    raw.rows[key.index()] = Some(serialized);
    Ok(LayoutReceipt { layout: raw.snapshot(), changed: true })
}


pub(super) struct PartitionMutationReceipt {
    pub(super) receipt: LayoutReceipt,
    pub(super) created_id: Option<String>,
    pub(super) affected_assignment_count: usize,
}

fn check_revision(raw: &RawLayout, key: LayoutKey, expected: Option<&str>) -> AppResult<()> {
    if expected.is_some_and(|expected| expected != raw.token(key).as_str()) {
        return Err(AppError::Conflict("桌面布局已被修改，请刷新后重试".into()));
    }
    Ok(())
}

pub(super) fn mutate_partition(
    db: &Db, expected: &str, operation: DesktopPartitionMutation,
) -> AppResult<PartitionMutationReceipt> {
    db.with_transaction(|conn| mutate_partition_in_transaction(conn, expected, operation))
}

fn mutate_partition_in_transaction(
    conn: &Connection, expected: &str, operation: DesktopPartitionMutation,
) -> AppResult<PartitionMutationReceipt> {
    let raw = RawLayout::read(conn)?;
    check_revision(&raw, LayoutKey::Zones, Some(expected))?;
    let previous = raw.value(LayoutKey::Zones)?;
    let edit = edit_partition(previous.as_ref(), operation)?;
    let receipt = write_document(conn, raw, LayoutKey::Zones, previous, edit.value)?;
    Ok(PartitionMutationReceipt {
        receipt, created_id: edit.created_id,
        affected_assignment_count: edit.affected_assignment_count,
    })
}

/// V2 membership and revision share one SQLite write transaction. Legacy clients
/// cannot overwrite an existing V2 document even if they carry the zone token.
pub(super) fn replace_zone_assignments(
    db: &Db, expected: Option<&str>, contract_version: Option<u8>,
    assignments: HashMap<String, String>,
) -> AppResult<LayoutReceipt> {
    db.with_transaction(|conn| {
        let raw = RawLayout::read(conn)?;
        check_revision(&raw, LayoutKey::Zones, expected)?;
        let previous = raw.value(LayoutKey::Zones)?;
        let doc = parse_zone_document(previous.as_ref())?;
        if contract_version.is_some_and(|version| version != 2)
            || (contract_version == Some(2) && expected.is_none())
            || (doc.version == 2 && contract_version != Some(2))
        {
            return Err(AppError::Conflict("归类客户端版本或分区版本不足，请刷新".into()));
        }
        if assignments.values().any(|id| !doc.catalog.iter().any(|p| p.id == *id)) {
            return Err(AppError::Conflict("目标桌面分区已变化，请刷新".into()));
        }
        let mut merged = previous.clone().unwrap_or_else(|| serde_json::json!({}));
        merged["version"] = serde_json::json!(doc.version);
        merged["zones"] = serde_json::json!(assignments);
        write_document(conn, raw, LayoutKey::Zones, previous, merged)
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ZoneOrderGuard { Legacy, Reset, ReorderOrRestore }

/// Immutable global path ranks remain independent from catalog CRUD.
pub(super) fn replace_order_with_zone_guard(
    db: &Db, expected: Option<&str>, expected_zone: Option<&str>,
    contract_version: Option<u8>, guard: ZoneOrderGuard, desired: Value,
) -> AppResult<LayoutReceipt> {
    db.with_transaction(|conn| {
        let raw = RawLayout::read(conn)?;
        check_revision(&raw, LayoutKey::Order, expected)?;
        if contract_version.is_some_and(|version| version != 2) {
            return Err(AppError::Conflict("未知桌面排序客户端版本".into()));
        }
        match raw.value(LayoutKey::Zones) {
            Ok(value) if parse_zone_document(value.as_ref())?.version == 2 => {
                if contract_version != Some(2) || expected.is_none() || guard == ZoneOrderGuard::Legacy {
                    return Err(AppError::Conflict("旧排序写入不支持自定义分区，请刷新客户端".into()));
                }
                if guard == ZoneOrderGuard::ReorderOrRestore && expected_zone.is_none() {
                    return Err(AppError::Conflict("缺少当前分区版本，请刷新后重排".into()));
                }
            }
            // Explicit reset remains usable if independent zone settings are corrupt.
            Err(_) if guard == ZoneOrderGuard::ReorderOrRestore && contract_version == Some(2) => {
                return Err(AppError::Conflict("分区配置无法确认，请刷新后重排".into()));
            }
            _ => {}
        }
        if guard == ZoneOrderGuard::ReorderOrRestore {
            check_revision(&raw, LayoutKey::Zones, expected_zone)?;
        }
        let previous = raw.value(LayoutKey::Order)?;
        replace_fields_in_raw(conn, raw, LayoutKey::Order, previous, desired)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::desktop_layout::{encode_zone_overrides, encode_item_order, encode_view_prefs};

    fn zones(pairs: &[(&str, &str)]) -> Value {
        encode_zone_overrides(&pairs.iter().map(|(p,z)| (p.to_string(),z.to_string())).collect())
    }

    #[test]
    fn desktop_layout_cas_conflicting_zone_write_preserves_first_commit() {
        let db = Db::open_in_memory().unwrap();
        let a = read_layout(&db).unwrap();
        let b = read_layout(&db).unwrap();
        let first = replace_layout(&db, LayoutKey::Zones, a.revisions.zone_overrides.as_deref(),
            zones(&[(r"c:\fixture\a.txt","docs")])).unwrap();
        assert!(first.changed);
        let second = replace_layout(&db, LayoutKey::Zones, b.revisions.zone_overrides.as_deref(),
            zones(&[(r"c:\fixture\b.txt","apps")]));
        assert!(matches!(second, Err(AppError::Conflict(_))));
        assert_eq!(read_layout(&db).unwrap().overrides, first.layout.overrides);
    }

    #[test]
    fn desktop_layout_cas_stale_undo_rejected_and_nonce_prevents_aba() {
        let db = Db::open_in_memory().unwrap();
        let first = replace_layout(&db, LayoutKey::Zones, None, zones(&[])).unwrap();
        let moved = replace_layout(&db, LayoutKey::Zones, first.layout.revisions.zone_overrides.as_deref(),
            zones(&[(r"c:\fixture\a.txt","docs")])).unwrap();
        let restored = replace_layout(&db, LayoutKey::Zones, moved.layout.revisions.zone_overrides.as_deref(), zones(&[])).unwrap();
        assert!(restored.layout.overrides.is_empty());
        assert_ne!(restored.layout.revisions.zone_overrides, first.layout.revisions.zone_overrides);
        assert!(matches!(replace_layout(&db, LayoutKey::Zones, moved.layout.revisions.zone_overrides.as_deref(),
            zones(&[(r"c:\fixture\b.txt","apps")])), Err(AppError::Conflict(_))));
    }

    #[test]
    fn desktop_layout_cas_independent_keys_and_noop() {
        let db = Db::open_in_memory().unwrap();
        let start = read_layout(&db).unwrap();
        let zone = replace_layout(&db, LayoutKey::Zones, start.revisions.zone_overrides.as_deref(),
            zones(&[(r"c:\fixture\a.txt","docs")])).unwrap();
        let order = replace_layout(&db, LayoutKey::Order, start.revisions.item_order.as_deref(),
            encode_item_order(&[r"c:\fixture\b.txt".to_owned()])).unwrap();
        assert_eq!(order.layout.revisions.zone_overrides, zone.layout.revisions.zone_overrides);
        let noop = replace_layout(&db, LayoutKey::Order, order.layout.revisions.item_order.as_deref(),
            encode_item_order(&order.layout.order)).unwrap();
        assert!(!noop.changed);
        assert_eq!(noop.layout.revisions.item_order, order.layout.revisions.item_order);
    }

    #[test]
    fn desktop_layout_cas_legacy_missing_token_invalidates_modern_snapshot() {
        let db = Db::open_in_memory().unwrap();
        db.set_setting(ZONE_OVERRIDES_KEY, zones(&[(r"c:\fixture\a.txt","docs")])).unwrap();
        let modern = read_layout(&db).unwrap();
        let old_client = replace_layout(&db, LayoutKey::Zones, None,
            zones(&[(r"c:\fixture\b.txt","apps")])).unwrap();
        assert!(old_client.changed); // compatibility; legacy has no CAS guarantee.
        assert!(matches!(replace_layout(&db, LayoutKey::Zones, modern.revisions.zone_overrides.as_deref(),
            zones(&[])), Err(AppError::Conflict(_))));
    }


    #[test]
    fn desktop_layout_cas_transaction_rolls_back_token_and_data_on_error() {
        let db = Db::open_in_memory().unwrap();
        let first = replace_layout(&db, LayoutKey::Zones, None, zones(&[(r"c:\fixture\a.txt","docs")])).unwrap();
        let before = first.layout.revisions.zone_overrides.clone();
        let result: AppResult<()> = db.with_transaction(|conn| {
            let write = replace_in_transaction(conn, LayoutKey::Zones, before.as_deref(),
                zones(&[(r"c:\fixture\b.txt","apps")]))?;
            assert!(write.changed);
            assert_ne!(write.layout.revisions.zone_overrides,before);
            // Inject failure inside the actual existing SQLite transaction.
            Err(AppError::Conflict("synthetic rollback".into()))
        });
        assert!(matches!(result,Err(AppError::Conflict(_))));
        let read = read_layout(&db).unwrap();
        assert_eq!(read.revisions.zone_overrides,before);
        assert_eq!(read.overrides,first.layout.overrides);
    }


    #[test]
    fn desktop_layout_cas_legacy_metadata_preserved_and_malformed_key_not_overwritten() {
        let db = Db::open_in_memory().unwrap();
        let legacy = serde_json::json!({"version":1, "zones":{"c:\\fixture\\a.txt":"docs"}, "extra":"keep"});
        db.set_setting(ZONE_OVERRIDES_KEY, legacy).unwrap();
        let before=read_layout(&db).unwrap();
        let changed=replace_layout(&db,LayoutKey::Zones,before.revisions.zone_overrides.as_deref(),
            zones(&[(r"c:\fixture\b.txt","apps")])).unwrap();
        let raw=db.get_setting(ZONE_OVERRIDES_KEY).unwrap().unwrap();
        assert_eq!(raw.get("extra").and_then(Value::as_str),Some("keep"));
        assert_ne!(changed.layout.revisions.zone_overrides,before.revisions.zone_overrides);
        let malformed=serde_json::json!({"version":1,"order":["c:\\fixture\\a.txt","c:\\fixture\\a.txt"]});
        db.set_setting(ITEM_ORDER_KEY,malformed.clone()).unwrap();
        let read=read_layout(&db).unwrap();
        assert!(read.revisions.item_order.is_none());
        assert!(matches!(replace_layout(&db,LayoutKey::Order,None,encode_item_order(&[])),Err(AppError::Conflict(_))));
        assert_eq!(db.get_setting(ITEM_ORDER_KEY).unwrap(),Some(malformed));
    }

    #[test]
    fn desktop_layout_cas_unknown_version_never_overwritten_and_sort_desc_removed() {
        let db = Db::open_in_memory().unwrap();
        let unknown = serde_json::json!({"version":9,"zones":{"c:\\fixture\\a.txt":"docs"}});
        db.set_setting(ZONE_OVERRIDES_KEY, unknown.clone()).unwrap();
        assert!(matches!(replace_layout(&db, LayoutKey::Zones, None, zones(&[])), Err(AppError::Conflict(_))));
        assert_eq!(db.get_setting(ZONE_OVERRIDES_KEY).unwrap(), Some(unknown.clone()));
        let read = read_layout(&db).unwrap();
        assert!(read.revisions.zone_overrides.is_none());
        assert!(read.revisions.item_order.is_some());
        let independent = replace_layout(&db, LayoutKey::Order, read.revisions.item_order.as_deref(),
            encode_item_order(&[r"c:\fixture\b.txt".to_owned()])).unwrap();
        assert!(independent.changed);
        assert!(independent.layout.revisions.zone_overrides.is_none());
        assert_eq!(db.get_setting(ZONE_OVERRIDES_KEY).unwrap(), Some(unknown));

        let clean = Db::open_in_memory().unwrap();
        let mut prefs = DesktopViewPrefs::default();
        prefs.sort_desc = Some(true);
        let first = replace_layout(&clean, LayoutKey::View, None, encode_view_prefs(&prefs)).unwrap();
        prefs.sort_desc = None;
        let next = replace_layout(&clean, LayoutKey::View, first.layout.revisions.view_prefs.as_deref(),
            encode_view_prefs(&prefs)).unwrap();
        assert_eq!(next.layout.view_prefs.sort_desc, None);
    }
}

#[cfg(test)]
mod partition_tests {
    use super::*;
    use super::super::desktop_layout::{encode_item_order, encode_zone_overrides, normalize_path_key};

    fn revision(layout: &StoredLayout) -> String {
        layout.revisions.zone_overrides.clone().expect("verified catalog")
    }
    fn create(db: &Db, name: &str) -> PartitionMutationReceipt {
        mutate_partition(db, &revision(&read_layout(db).unwrap()),
            DesktopPartitionMutation::Create { name: name.into() }).unwrap()
    }
    fn assignment(path: &str, zone: &str) -> HashMap<String, String> {
        [(path.to_owned(), zone.to_owned())].into_iter().collect()
    }
    fn private_root() -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("taskdock-partitions-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        root
    }

    #[test]
    fn desktop_partition_v2_migrates_and_reopens_without_losing_layout_state() {
        let root = private_root();
        let path = root.join("independent.sqlite");
        let db = Db::open(&path).unwrap();
        let original = serde_json::json!({
            "version":1, "zones":{"c:\\fixture\\old.md":"docs"},
            "opaque":{"remember":true}, "_layout_write_nonce":"legacy-nonce"
        });
        db.set_setting(ZONE_OVERRIDES_KEY, original).unwrap();
        db.set_setting(ITEM_ORDER_KEY, encode_item_order(&[r"c:\fixture\old.md".into()])).unwrap();
        let before = read_layout(&db).unwrap();
        let raw_before = db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap();
        let order_before = db.get_setting_raw(ITEM_ORDER_KEY).unwrap();
        let prefs_before = db.get_setting_raw(VIEW_PREFS_KEY).unwrap();
        assert_eq!(before.zone_schema_version, Some(1));
        assert_eq!(before.partition_catalog.len(), 4);
        assert_eq!(db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap(), raw_before);
        let created = create(&db, " 创作资料 ");
        let id = created.created_id.clone().unwrap();
        assert!(id.starts_with("custom-"));
        assert_eq!(created.receipt.layout.zone_schema_version, Some(2));
        assert_eq!(created.receipt.layout.overrides, before.overrides);
        assert_eq!(created.receipt.layout.order, before.order);
        let doc = db.get_setting(ZONE_OVERRIDES_KEY).unwrap().unwrap();
        assert_eq!(doc["opaque"], serde_json::json!({"remember":true}));
        assert_ne!(doc["_layout_write_nonce"], "legacy-nonce");
        let token = revision(&created.receipt.layout);
        let assigned = replace_zone_assignments(&db, Some(&token), Some(2),
            assignment(r"c:\fixture\old.md", &id)).unwrap();
        let token = revision(&assigned.layout);
        drop(db);
        let reopened = Db::open(&path).unwrap();
        let layout = read_layout(&reopened).unwrap();
        assert_eq!(revision(&layout), token);
        assert_eq!(layout.overrides.get(r"c:\fixture\old.md"), Some(&id));
        let custom = layout.partition_catalog.iter().find(|p| p.id == id).unwrap();
        assert_eq!(custom.name.as_deref(), Some("创作资料"));
        assert_eq!(custom.visible_scenes, vec!["daily","coding","writing"]);
        assert_eq!(db_removed_but_file_remains(&path), true);
        assert_eq!(reopened.get_setting_raw(ITEM_ORDER_KEY).unwrap(), order_before);
        assert_eq!(reopened.get_setting_raw(VIEW_PREFS_KEY).unwrap(), prefs_before);
    }

    fn db_removed_but_file_remains(path: &std::path::Path) -> bool { path.is_file() }

    #[test]
    fn desktop_partition_stale_cas_and_legacy_replace_cannot_overwrite_v2() {
        let db = Db::open_in_memory().unwrap();
        let before = read_layout(&db).unwrap();
        // V1 legacy whole-map write remains admitted.
        let legacy = replace_zone_assignments(&db, None, None, assignment(r"c:\fixture\a.txt","docs")).unwrap();
        assert_ne!(revision(&legacy.layout), revision(&before));
        let created = create(&db, "工作");
        let id = created.created_id.clone().unwrap();
        let initial = revision(&created.receipt.layout);
        let previous_raw = db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap();
        assert!(matches!(replace_zone_assignments(&db, Some(&initial), None, HashMap::new()), Err(AppError::Conflict(_))));
        assert!(matches!(replace_zone_assignments(&db, None, Some(2), HashMap::new()), Err(AppError::Conflict(_))));
        assert!(matches!(replace_zone_assignments(&db, Some(&initial), Some(2),
            assignment(r"c:\fixture\a.txt","custom-00000000-0000-0000-0000-000000000000")), Err(AppError::Conflict(_))));
        assert_eq!(db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap(), previous_raw);
        let renamed = mutate_partition(&db, &initial, DesktopPartitionMutation::Rename {id:id.clone(),name:"写作".into()}).unwrap();
        assert!(matches!(mutate_partition(&db, &initial,
            DesktopPartitionMutation::Delete {id:id.clone()}), Err(AppError::Conflict(_))));
        let restored = mutate_partition(&db, &revision(&renamed.receipt.layout),
            DesktopPartitionMutation::Rename {id:id.clone(),name:"工作".into()}).unwrap();
        assert_ne!(revision(&restored.receipt.layout),initial);
        assert_eq!(restored.receipt.layout.overrides,created.receipt.layout.overrides);
        let now = revision(&restored.receipt.layout);
        let noop = mutate_partition(&db,&now,DesktopPartitionMutation::Rename{id:id.clone(),name:"工作".into()}).unwrap();
        assert!(!noop.receipt.changed);
        assert_eq!(revision(&noop.receipt.layout),now);
        assert_eq!(noop.receipt.layout.partition_catalog.last().unwrap().id,id);
    }

    #[test]
    fn desktop_partition_delete_transfers_all_persisted_paths_not_files_or_ranks() {
        let root = private_root();
        let file = root.join("source.rs");
        std::fs::write(&file,b"synthetic code").unwrap();
        let file_key = normalize_path_key(&file.to_string_lossy());
        let hash = Sha256::digest(std::fs::read(&file).unwrap());
        let db = Db::open_in_memory().unwrap();
        let a = create(&db,"研发资料");
        let id = a.created_id.unwrap();
        let b = create(&db,"留存区");
        let other = b.created_id.unwrap();
        // Include >200 stored paths and an unavailable root; no directory scan decides deletion coverage.
        let mut map = HashMap::new();
        for i in 0..205 { map.insert(normalize_path_key(&root.join(format!("future-{i}.rs")).to_string_lossy()),id.clone()); }
        map.insert(file_key.clone(),id.clone());
        map.insert(r"z:\offline\unread.rs".into(),id.clone());
        map.insert(r"z:\offline\preserve.md".into(),other.clone());
        let count = map.values().filter(|zone| *zone == &id).count();
        let written = replace_zone_assignments(&db,Some(&revision(&b.receipt.layout)),Some(2),map).unwrap();
        let rank = vec![file_key.clone(),r"z:\offline\unread.rs".into()];
        db.set_setting(ITEM_ORDER_KEY,encode_item_order(&rank)).unwrap();
        let order_raw = db.get_setting_raw(ITEM_ORDER_KEY).unwrap();
        let delete = mutate_partition(&db,&revision(&written.layout),DesktopPartitionMutation::Delete{id:id.clone()}).unwrap();
        assert_eq!(delete.affected_assignment_count,count);
        assert_eq!(delete.receipt.layout.overrides.len(),count+1);
        assert_eq!(delete.receipt.layout.overrides.values().filter(|v| v.as_str()=="inbox").count(),count);
        assert_eq!(delete.receipt.layout.overrides.get(&file_key).map(String::as_str),Some("inbox"));
        assert_eq!(delete.receipt.layout.overrides.get(r"z:\offline\preserve.md"),Some(&other));
        assert!(delete.receipt.layout.partition_catalog.iter().all(|p|p.id!=id));
        assert_eq!(delete.receipt.layout.order,rank);
        assert_eq!(db.get_setting_raw(ITEM_ORDER_KEY).unwrap(),order_raw);
        assert_eq!(Sha256::digest(std::fs::read(&file).unwrap()),hash);
        let last = mutate_partition(&db,&revision(&delete.receipt.layout),DesktopPartitionMutation::Delete{id:other}).unwrap();
        assert_eq!(last.receipt.layout.partition_catalog.len(),4);
        assert_eq!(last.receipt.layout.zone_schema_version,Some(2));
    }

    #[test]
    fn desktop_partition_failed_transaction_keeps_exact_raw_token_and_assignments() {
        let db = Db::open_in_memory().unwrap();
        let created = create(&db,"档案");
        let id = created.created_id.unwrap();
        let assigned = replace_zone_assignments(&db,Some(&revision(&created.receipt.layout)),Some(2),
            assignment(r"c:\fixture\file.md",&id)).unwrap();
        let old = revision(&assigned.layout);
        let raw = db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap();
        let result: AppResult<()> = db.with_transaction(|conn| {
            let removed = mutate_partition_in_transaction(conn,&old,DesktopPartitionMutation::Delete{id:id.clone()})?;
            assert_eq!(removed.receipt.layout.overrides.values().next().unwrap(),"inbox");
            assert_ne!(revision(&removed.receipt.layout),old);
            Err(AppError::Conflict("synthetic rollback after catalog/assignment update".into()))
        });
        assert!(result.is_err());
        assert_eq!(db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap(),raw);
        let actual = read_layout(&db).unwrap();
        assert_eq!(revision(&actual),old);
        assert_eq!(actual.overrides,assigned.layout.overrides);
        assert_eq!(actual.partition_catalog,assigned.layout.partition_catalog);
    }

    #[test]
    fn desktop_partition_corrupt_or_future_catalog_is_not_reinterpreted_as_empty_write() {
        let db = Db::open_in_memory().unwrap();
        let malformed = [
            serde_json::json!({"version":99,"zones":{}}),
            serde_json::json!({"version":2,"zones":{}}),
            serde_json::json!({"version":2,"zones":{"c:\\fixture\\a.txt":"unknown"},"custom_partitions":[]}),
            serde_json::json!({"version":2,"zones":{"c:\\fixture\\a.txt":"docs","C:/fixture/a.txt":"apps"},"custom_partitions":[]}),
            serde_json::json!({"version":2,"zones":{},"custom_partitions":[{"id":"dev","name":"wrong","visible_scenes":["daily"]}]}),
        ];
        for value in malformed {
            db.set_setting(ZONE_OVERRIDES_KEY,value).unwrap();
            let raw = db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap();
            let layout = read_layout(&db).unwrap();
            assert!(layout.revisions.zone_overrides.is_none() && layout.zone_schema_version.is_none());
            assert_eq!(layout.partition_catalog.len(),4);
            assert!(replace_zone_assignments(&db,None,Some(2),HashMap::new()).is_err());
            assert!(mutate_partition(&db,"bad-token",DesktopPartitionMutation::Create{name:"不覆盖".into()}).is_err());
            assert_eq!(db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap(),raw);
            assert!(layout.revisions.item_order.is_some() && layout.revisions.view_prefs.is_some());
        }
    }

    fn put_raw_zone(db: &Db, raw: &str) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO application_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![ZONE_OVERRIDES_KEY, raw, crate::agents::now_iso()],
            )?;
            Ok(())
        }).unwrap();
    }

    #[test]
    fn desktop_partition_lexical_duplicate_keys_reject_without_rewriting_raw_document() {
        let db = Db::open_in_memory().unwrap();
        let malformed = [
            r#"{"version":2,"version":1,"zones":{}}"#,
            r#"{"version":1,"zones":{"C:/fixture/a.txt":"docs","C:/fixture/a.txt":"apps"}}"#,
            r#"{"version":1,"zones":{"C:/fixture/a.txt":"docs","\u0043:/fixture/a.txt":"apps"}}"#,
            r#"{"version":2,"zones":{},"custom_partitions":[{"id":"custom-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","name":"First","name":"Second","visible_scenes":["daily"]}]}"#,
            r#"{"version":1,"zones":{},"opaque":[{"nested":{"a":1,"a":2}}]}"#,
        ];
        for raw in malformed {
            put_raw_zone(&db, raw);
            let layout = read_layout(&db).unwrap();
            assert!(layout.zone_schema_version.is_none());
            assert!(layout.revisions.zone_overrides.is_none());
            assert!(layout.revisions.item_order.is_some());
            assert!(layout.revisions.view_prefs.is_some());
            assert!(replace_zone_assignments(&db,None,Some(2),HashMap::new()).is_err());
            assert!(mutate_partition(&db,&super::revision(Some(raw)),
                DesktopPartitionMutation::Create{name:"No rewrite".into()}).is_err());
            assert_eq!(db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap().as_deref(),Some(raw));
        }
    }

    #[test]
    fn desktop_partition_unique_raw_v1_v2_and_nested_metadata_remain_valid() {
        let db = Db::open_in_memory().unwrap();
        let raw = r#"{"version":1,"zones":{"C:/fixture/a.txt":"docs"},"opaque":[{"a":[1,-2,3.5,true,false,null,"unicode"]},{"a":"same key in a different object"}]}"#;
        put_raw_zone(&db, raw);
        let original = read_layout(&db).unwrap();
        assert_eq!(original.zone_schema_version,Some(1));
        assert_eq!(db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap().as_deref(),Some(raw));
        let created = create(&db,"A");
        assert_eq!(created.receipt.layout.zone_schema_version,Some(2));
        assert_eq!(created.receipt.layout.overrides,original.overrides);
        let persisted = db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap().unwrap();
        let before: Value = serde_json::from_str(raw).unwrap();
        let after: Value = serde_json::from_str(&persisted).unwrap();
        assert_eq!(after["opaque"],before["opaque"]);
        let reread = read_layout(&db).unwrap();
        assert_eq!(reread.zone_schema_version,Some(2));
        assert_eq!(revision(&reread),revision(&created.receipt.layout));
        assert_eq!(db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap().as_deref(),Some(persisted.as_str()));
    }

    #[test]
    fn desktop_partition_order_guard_rejects_old_zone_revision_with_unchanged_order_token() {
        let db = Db::open_in_memory().unwrap();
        let first = create(&db,"分区");
        let order = first.receipt.layout.revisions.item_order.clone().unwrap();
        let before = revision(&first.receipt.layout);
        let path = r"c:\fixture\a.txt".to_owned();
        let edited = mutate_partition(&db,&before,DesktopPartitionMutation::Rename{id:first.created_id.unwrap(),name:"新名称".into()}).unwrap();
        assert_eq!(edited.receipt.layout.revisions.item_order.as_deref(),Some(order.as_str()));
        assert!(replace_order_with_zone_guard(&db,Some(&order),Some(&before),Some(2),
            ZoneOrderGuard::ReorderOrRestore,encode_item_order(&[path.clone()])).is_err());
        assert!(replace_order_with_zone_guard(&db,Some(&order),None,None,ZoneOrderGuard::Legacy,
            encode_item_order(&[path.clone()])).is_err());
        let corrected = replace_order_with_zone_guard(&db,Some(&order),Some(&revision(&edited.receipt.layout)),Some(2),
            ZoneOrderGuard::ReorderOrRestore,encode_item_order(&[path.clone()])).unwrap();
        assert_eq!(corrected.layout.order,vec![path]);
        let reset = replace_order_with_zone_guard(&db,corrected.layout.revisions.item_order.as_deref(),None,Some(2),
            ZoneOrderGuard::Reset,encode_item_order(&[])).unwrap();
        assert!(reset.layout.order.is_empty());
        assert_eq!(reset.layout.partition_catalog,edited.receipt.layout.partition_catalog);
    }

    #[test]
    fn desktop_partition_builtin_and_invalid_names_cannot_be_modified() {
        let db = Db::open_in_memory().unwrap();
        let layout = read_layout(&db).unwrap();
        let rev = revision(&layout);
        for name in ["","dev","  shelf  ","a\nmore"] {
            assert!(mutate_partition(&db,&rev,DesktopPartitionMutation::Create{name:name.into()}).is_err());
        }
        for id in ["dev","docs","apps","inbox"] {
            assert!(mutate_partition(&db,&rev,DesktopPartitionMutation::Delete{id:id.into()}).is_err());
        }
        assert_eq!(revision(&read_layout(&db).unwrap()),rev);
        assert!(db.get_setting_raw(ZONE_OVERRIDES_KEY).unwrap().is_none());
        let first = create(&db,"Review");
        assert!(mutate_partition(&db,&revision(&first.receipt.layout),
            DesktopPartitionMutation::Create{name:" review ".into()}).is_err());
    }
}
