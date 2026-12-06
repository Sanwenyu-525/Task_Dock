//! 备份列表展示与剪贴板迁移提示。

use super::*;

/// 未密封的备份是否携带剪贴板行：需要提示用户这是一次性明文→本机密文迁移。
///
/// 只看头部的全库计数，不解析正文；计数为 0 或缺失时视为没有剪贴板数据，不做误导性提示。
pub fn clipboard_legacy_needs_migration(header: &serde_json::Value) -> bool {
    if header
        .get("clipboard_sealed")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return false;
    }
    let Some(counts) = header.get("totals").and_then(|v| v.as_object()) else {
        return false;
    };
    BACKUP_TABLES
        .iter()
        .filter(|rule| rule.class == "clipboard")
        .any(|rule| counts.get(rule.table).and_then(|v| v.as_i64()).unwrap_or(0) > 0)
}

/// 读取首行元信息（备份列表展示用；不校验整个文件）。
pub fn bundle_meta(path: &Path) -> Option<serde_json::Value> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut line = Vec::new();
    read_line_limited(&mut reader, MAX_LINE_BYTES, 1, &mut line).ok()?;
    let value: serde_json::Value = serde_json::from_slice(&line).ok()?;
    if value.get("format").and_then(|v| v.as_str()) != Some(BUNDLE_FORMAT) {
        return None;
    }
    Some(serde_json::json!({
        "format": "bundle",
        "kind": value.get("backup_kind").cloned().unwrap_or(serde_json::Value::Null),
        "partial": value.get("partial").cloned().unwrap_or(serde_json::Value::Bool(true)),
        "partial_reasons": value.get("partial_reasons").cloned().unwrap_or(serde_json::Value::Null),
        "truncated_tables": value.get("truncated_tables").cloned().unwrap_or(serde_json::Value::Null),
        "counts": value.get("totals").cloned().unwrap_or(serde_json::Value::Null),
        "manifest_version": value.get("manifest_version").cloned().unwrap_or(serde_json::Value::Null),
        "extended_modules": value.get("extended_modules").cloned().unwrap_or(serde_json::Value::Bool(false)),
        // 可选用户配置（快捷键 / 语言 / 微件布局）；旧备份缺省即 false。
        "config_included": value.get("config_included").cloned().unwrap_or(serde_json::Value::Bool(false)),
        // 剪贴板段是否加密：true 时恢复必须输入备份口令。
        "clipboard_sealed": value.get("clipboard_sealed").cloned().unwrap_or(serde_json::Value::Bool(false)),
        "clipboard_recovery_slot": value.get("clipboard_recovery_slot").cloned().unwrap_or(serde_json::Value::Bool(false)),
        "clipboard_assets_sealed": value.get("clipboard_assets_sealed").cloned().unwrap_or(serde_json::Value::Bool(false)),
        // 未密封且确有剪贴板行：导入时需要一次性明文→本机密文迁移提示。
        "clipboard_migration_required": clipboard_legacy_needs_migration(&value),
        "exported_at": value.get("exported_at").cloned().unwrap_or(serde_json::Value::Null),
    }))
}
