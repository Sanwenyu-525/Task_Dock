//! 剪贴板设置的键白名单、配置快照与 fail-closed 校验。
//!
//! 这里的校验只看结构与范围，不读取业务开关；授权与修复见 `db/repair.rs`
//! 与 `clipboard::consent`。

use std::collections::HashMap;

use serde::Serialize;

use super::Settings;
/// 剪贴板设置键白名单：安全读取、缺失兼容与显式修复都以此为准。
pub const CLIPBOARD_SETTING_KEYS: &[&str] = &[
    "clipboard_enabled",
    "clipboard_paused",
    "clipboard_capture_images",
    "clipboard_capture_files",
    "clipboard_capture_html",
    "clipboard_auto_group",
    "clipboard_group_window_secs",
    "clipboard_retention_days",
    "clipboard_export_retention_days",
    "clipboard_export_auto_purge",
    "clipboard_max_items",
    "clipboard_max_storage_mb",
    "clipboard_exclude_apps",
    "clipboard_paste_interval_ms",
    "clipboard_paste_interval_image_ms",
    "clipboard_paste_interval_html_ms",
    "clipboard_paste_interval_files_ms",
    "clipboard_sensitive_filter",
    "clipboard_encrypt_history",
    "clipboard_ocr_auto",
];

/// 剪贴板配置初始化来源（内部诊断标记，不出现在设置界面）。
///
/// 用来区分「首次安装默认值」「旧版本升级保守暂停」「已有配置」与
/// 「配置整体丢失」；只有后两者中的已有配置才谈得上用户授权。
pub const CLIPBOARD_ORIGIN_KEY: &str = "clipboard_config_origin";
pub const CLIPBOARD_ORIGIN_FRESH: &str = "fresh_default";
pub const CLIPBOARD_ORIGIN_LEGACY_PAUSED: &str = "legacy_upgrade_paused";
pub const CLIPBOARD_ORIGIN_EXISTING: &str = "existing";
pub const CLIPBOARD_ORIGIN_MISSING: &str = "missing";

/// 剪贴板配置读取失败的类别（只描述结构问题，不含任何设置值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClipboardConfigErrorKind {
    Database,
    /// 已初始化的配置缺少键：可能是用户配置丢失，不得按默认值自动开启。
    Missing,
    Json,
    Type,
    Range,
    /// 授权记录缺失/损坏/版本不认识：按未授权处理，需用户重新确认。
    Consent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardConfigError {
    pub kind: ClipboardConfigErrorKind,
    /// 只记录键名，绝不包含值（排除名单也可能含应用路径）。
    pub keys: Vec<String>,
}

impl ClipboardConfigError {
    pub fn message(&self) -> String {
        match self.kind {
            ClipboardConfigErrorKind::Database => {
                "无法读取剪贴板设置（数据库错误），已停止自动记录".into()
            }
            ClipboardConfigErrorKind::Json => format!(
                "剪贴板设置已损坏（{}），已停止自动记录",
                self.keys.join("、")
            ),
            ClipboardConfigErrorKind::Missing => format!(
                "剪贴板设置缺失（{}），无法确认用户授权，已停止自动记录",
                self.keys.join("、")
            ),
            ClipboardConfigErrorKind::Type => format!(
                "剪贴板设置类型错误（{}），已停止自动记录",
                self.keys.join("、")
            ),
            ClipboardConfigErrorKind::Range => format!(
                "剪贴板设置超出安全范围（{}），已停止自动记录",
                self.keys.join("、")
            ),
            ClipboardConfigErrorKind::Consent => {
                "剪贴板采集授权缺失或已损坏，已停止自动记录；请重新确认采集范围".into()
            }
        }
    }
}

/// 剪贴板配置的安全视图：任一相关键不可靠时 `capture_allowed=false`。
///
/// 授权记录（`consent`）是独立前置条件：只有 `Granted` 才允许采集，
/// 未授权/待确认/已撤回/记录损坏一律停止采集，但不删除历史、不影响粘贴。
#[derive(Debug, Clone)]
pub struct ClipboardConfig {
    pub settings: Settings,
    pub error: Option<ClipboardConfigError>,
    /// 初始化来源；缺失键被判定为异常时也保留来源用于诊断。
    pub origin: Option<String>,
    /// 版本化授权记录；缺失时读取路径按 `Consent` 异常 fail-closed。
    pub consent: Option<crate::clipboard::consent::ConsentRecord>,
}

impl ClipboardConfig {
    pub fn capture_allowed(&self) -> bool {
        self.error.is_none()
            && self.consent.as_ref().is_some_and(|c| c.permits_capture())
            && self.settings.clipboard_enabled
            && !self.settings.clipboard_paused
    }

    /// 用户是否已完成授权（只看授权记录，不含临时暂停、模块开关与设置损坏）。
    ///
    /// 这样界面才能把「未授权」与「设置异常」分开显示：设置损坏时授权可能仍然
    /// 有效，此时应显示配置异常，而不是要求用户重新同意采集。
    pub fn consent_granted(&self) -> bool {
        self.consent.as_ref().is_some_and(|c| c.permits_capture())
    }

    /// 某一条目类型是否在已授权范围内。未授权一律 false。
    pub fn kind_allowed(&self, kind: &str) -> bool {
        self.consent_granted() && self.consent.as_ref().is_some_and(|c| c.scopes.allows(kind))
    }
}

pub(super) fn clipboard_value<T: serde::de::DeserializeOwned>(
    raw: &HashMap<String, String>,
    key: &str,
    json_keys: &mut Vec<String>,
    type_keys: &mut Vec<String>,
) -> Option<T> {
    let text = raw.get(key)?;
    match serde_json::from_str::<serde_json::Value>(text) {
        Ok(value) => match serde_json::from_value::<T>(value) {
            Ok(parsed) => Some(parsed),
            Err(_) => {
                type_keys.push(key.to_string());
                None
            }
        },
        Err(_) => {
            json_keys.push(key.to_string());
            None
        }
    }
}

pub(super) fn clipboard_u32(
    raw: &HashMap<String, String>,
    key: &str,
    min: u32,
    max: u32,
    json_keys: &mut Vec<String>,
    type_keys: &mut Vec<String>,
    range_keys: &mut Vec<String>,
) -> Option<u32> {
    let value = clipboard_value::<u32>(raw, key, json_keys, type_keys)?;
    if !(min..=max).contains(&value) {
        range_keys.push(key.to_string());
        return None;
    }
    Some(value)
}

/// 反序列化失败时逐键定位类型不匹配的字段并剔除。
///
/// 只把真正损坏的键交给 serde 补默认值，其余合法设置原样保留；未知/内部键
/// （`window_rect`、`restore_commit_id` 等）会被 serde 忽略，不会被误删。
/// 返回被剔除的键名（不含值），由调用方记录诊断；本函数不写库。
pub(super) fn salvage_invalid_settings(
    obj: &mut serde_json::Map<String, serde_json::Value>,
) -> Vec<String> {
    let mut dropped = Vec::new();
    for key in obj.keys().cloned().collect::<Vec<_>>() {
        let Some(value) = obj.get(&key).cloned() else {
            continue;
        };
        let mut single = serde_json::Map::new();
        single.insert(key.clone(), value);
        // 用单键对象验证该字段能否独立反序列化：失败即该字段类型/结构损坏。
        if serde_json::from_value::<Settings>(serde_json::Value::Object(single)).is_err() {
            dropped.push(key);
        }
    }
    for key in &dropped {
        obj.remove(key);
    }
    dropped
}

/// 单个剪贴板键的 JSON 值是否可安全采用（供 `Settings::load` 剔除损坏字段）。
pub(super) fn clipboard_value_valid(key: &str, value: &serde_json::Value) -> bool {
    let boolean = matches!(
        key,
        "clipboard_enabled"
            | "clipboard_paused"
            | "clipboard_capture_images"
            | "clipboard_capture_files"
            | "clipboard_capture_html"
            | "clipboard_auto_group"
            | "clipboard_sensitive_filter"
            | "clipboard_encrypt_history"
            | "clipboard_export_auto_purge"
            | "clipboard_ocr_auto"
    );
    if boolean {
        return value.is_boolean();
    }
    if key == "clipboard_exclude_apps" {
        return value
            .as_str()
            .map(|v| {
                v.chars().count() <= 4096
                    && !v
                        .chars()
                        .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t')
            })
            .unwrap_or(false);
    }
    let range = match key {
        "clipboard_group_window_secs" => Some((5, 600)),
        "clipboard_retention_days" => Some((1, 3650)),
        "clipboard_export_retention_days" => Some((1, 365)),
        "clipboard_max_items" => Some((20, 50_000)),
        "clipboard_max_storage_mb" => Some((16, 102_400)),
        "clipboard_paste_interval_ms"
        | "clipboard_paste_interval_image_ms"
        | "clipboard_paste_interval_html_ms"
        | "clipboard_paste_interval_files_ms" => Some((100, 5_000)),
        _ => None,
    };
    match range {
        Some((min, max)) => value
            .as_u64()
            .map(|n| n <= u32::MAX as u64 && (min..=max).contains(&(n as u32)))
            .unwrap_or(false),
        None => true,
    }
}
