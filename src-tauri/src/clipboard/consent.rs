//! 剪贴板采集授权（版本化 consent）。
//!
//! 与 `clipboard_enabled` / `clipboard_paused` 的区别：
//! - `consent` 回答「用户是否被告知并同意本机采集」，是隐私前置条件；
//! - `enabled` 是用户对模块的总开关意图；
//! - `paused` 是临时暂停。
//! 三者正交：任意一项不成立都不得读取剪贴板正文或写入历史。
//!
//! 设计约束（对应 `docs/clipboard/security-governance/04-privacy-consent.md`）：
//! - 全新安装默认不采集：`PendingNew` 只是「尚未决定」，不等于同意；
//! - 旧版本用户升级必须一次性确认：`PendingUpgrade` 期间停止新采集，但
//!   **不改写**用户已有设置，确认后按原有偏好恢复；
//! - 图片需要单独授权；`scopes.images` 与 `clipboard_capture_images` 双向对齐，
//!   后端拒绝在未授权图片时重新打开图片采集；
//! - 记录损坏、版本不认识、数据库读失败一律 fail-closed（按未授权处理）；
//! - 本模块只存「决定与范围」，不存任何剪贴板正文。

use serde::{Deserialize, Serialize};

use crate::db::{Db, Settings};
use crate::error::{AppError, AppResult};

/// 设置键：授权记录（JSON）。与 `clipboard_config_origin` 一样属于内部状态键。
pub const CONSENT_KEY: &str = "clipboard_consent";
/// 授权模型版本。隐私口径或范围语义变化时递增，旧版本记录会重新要求确认
/// （`parse_record` 对任何不等于当前版本的记录返回错误，由调用方 fail-closed）。
pub const CONSENT_VERSION: u32 = 1;

/// 授权状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConsentState {
    /// 全新安装，尚未做出任何决定。
    PendingNew,
    /// 旧版本升级：已有采集配置/历史，需要一次性确认。
    PendingUpgrade,
    /// 已授权（仍受 enabled/paused 与范围约束）。
    Granted,
    /// 用户明确拒绝授权。
    Declined,
    /// 曾授权后主动撤回。
    Revoked,
}

impl ConsentState {
    pub fn as_str(self) -> &'static str {
        match self {
            ConsentState::PendingNew => "pending_new",
            ConsentState::PendingUpgrade => "pending_upgrade",
            ConsentState::Granted => "granted",
            ConsentState::Declined => "declined",
            ConsentState::Revoked => "revoked",
        }
    }

    /// 是否放行采集（只有 Granted 放行）。
    pub fn permits_capture(self) -> bool {
        matches!(self, ConsentState::Granted)
    }

    /// 是否需要用户在界面上做出（或重新做出）决定。
    pub fn needs_decision(self) -> bool {
        !matches!(self, ConsentState::Granted)
    }
}

/// 采集范围。`text` 覆盖纯文本/链接/URL 家族；`html` 是网页富文本；
/// `images` 与 `files` 是高敏范围，必须分别勾选。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConsentScopes {
    pub text: bool,
    pub images: bool,
    pub html: bool,
    pub files: bool,
}

impl ConsentScopes {
    /// 最小范围：只记录文本/链接。
    pub fn text_only() -> Self {
        Self {
            text: true,
            images: false,
            html: false,
            files: false,
        }
    }

    pub fn full() -> Self {
        Self {
            text: true,
            images: true,
            html: true,
            files: true,
        }
    }

    pub fn any(&self) -> bool {
        self.text || self.images || self.html || self.files
    }

    /// 是否放行某个条目类型。未知类型按文本口径处理（只受 `text` 控制）。
    /// HTML/富文本是独立范围，不能因为允许文本就顺带放行。
    pub fn allows(&self, kind: &str) -> bool {
        match kind {
            super::KIND_IMAGE => self.images,
            super::KIND_FILES => self.files,
            super::KIND_HTML | "rich_text" => self.html,
            _ => self.text,
        }
    }
}

/// 升级前保存的采集偏好，仅用于在确认界面预填「恢复原有偏好」的勾选。
///
/// 只含布尔开关，不含任何历史内容；确认后不再使用（保留用于审计展示）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsentPrior {
    pub enabled: bool,
    pub paused: bool,
    pub scopes: ConsentScopes,
}

/// 授权记录（持久化 JSON）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsentRecord {
    pub version: u32,
    pub state: ConsentState,
    pub scopes: ConsentScopes,
    /// 做出决定的时间；未决定为 None。
    #[serde(default)]
    pub decided_at: Option<String>,
    /// 记录来源：fresh_default / existing / legacy_upgrade_paused / missing / user。
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub prior: Option<ConsentPrior>,
}

impl ConsentRecord {
    pub fn permits_capture(&self) -> bool {
        self.state.permits_capture()
    }
}

/// 解析授权记录。`None` 表示键缺失；结构/版本不合法返回错误（调用方 fail-closed）。
pub fn parse_record(raw: Option<&str>) -> AppResult<Option<ConsentRecord>> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let mut record: ConsentRecord = serde_json::from_str(raw)
        .map_err(|_| AppError::Validation("剪贴板授权记录损坏，已按未授权处理".into()))?;
    if record.version != CONSENT_VERSION {
        let reason = if record.version > CONSENT_VERSION {
            "版本高于当前程序"
        } else {
            "版本过旧，需要重新确认"
        };
        return Err(AppError::Validation(format!(
            "剪贴板授权记录{reason}，已按未授权处理"
        )));
    }
    if !record.state.permits_capture() && record.scopes.any() {
        // 未授权状态下不得残留可用范围，否则撤回后仍可能被旧字段放行。
        record.scopes = ConsentScopes::default();
    }
    if record.state.permits_capture() && !record.scopes.text {
        // 文本是所有其他类型的基础：只有文本放行才谈得上已授权采集。
        return Err(AppError::Validation(
            "剪贴板授权范围缺少文本项，已按未授权处理".into(),
        ));
    }
    Ok(Some(record))
}

/// 从设置推导范围（升级预填/确认时恢复原有偏好）。
pub fn scopes_from_settings(settings: &Settings) -> ConsentScopes {
    ConsentScopes {
        text: true,
        images: settings.clipboard_capture_images,
        html: settings.clipboard_capture_html,
        files: settings.clipboard_capture_files,
    }
}

/// 构造「待确认」记录：来源与预填范围都来自真实配置，不猜测。
pub fn pending_record(settings: &Settings, origin: Option<&str>, decided_at: Option<String>) -> ConsentRecord {
    let origin = origin.unwrap_or(crate::db::CLIPBOARD_ORIGIN_MISSING);
    let state = if origin == crate::db::CLIPBOARD_ORIGIN_FRESH {
        ConsentState::PendingNew
    } else {
        ConsentState::PendingUpgrade
    };
    // 全新安装给最小范围预填；升级用户预填其原有偏好（确认后可原样恢复）。
    let scopes = if state == ConsentState::PendingNew {
        ConsentScopes::text_only()
    } else {
        scopes_from_settings(settings)
    };
    ConsentRecord {
        version: CONSENT_VERSION,
        state,
        scopes,
        decided_at,
        source: origin.to_string(),
        prior: Some(ConsentPrior {
            enabled: settings.clipboard_enabled,
            paused: settings.clipboard_paused,
            scopes: scopes_from_settings(settings),
        }),
    }
}

pub fn load(db: &Db) -> AppResult<Option<ConsentRecord>> {
    let raw = db.get_setting_raw(CONSENT_KEY)?;
    parse_record(raw.as_deref())
    // 记录损坏时调用方必须停止采集；这里保留错误而不是静默回退默认。
}

pub fn save(db: &Db, record: &ConsentRecord) -> AppResult<()> {
    db.set_setting(CONSENT_KEY, serde_json::json!(record))
}

/// 仅用于状态展示/日志：绝不包含正文或路径。
pub fn describe(record: Option<&ConsentRecord>) -> String {
    match record {
        Some(r) => format!(
            "state={} v={} scopes=text:{} html:{} images:{} files:{}",
            r.state.as_str(),
            r.version,
            r.scopes.text,
            r.scopes.html,
            r.scopes.images,
            r.scopes.files
        ),
        None => "state=missing".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings_with(images: bool, files: bool, html: bool) -> Settings {
        let mut s = Settings::default();
        s.clipboard_capture_images = images;
        s.clipboard_capture_files = files;
        s.clipboard_capture_html = html;
        s
    }

    #[test]
    fn unknown_state_or_version_is_refused_not_treated_as_granted() {
        assert!(parse_record(Some(
            r#"{"version":1,"state":"granted_forever","scopes":{"text":true,"images":false,"html":false,"files":false}}"#
        ))
        .is_err());
        assert!(parse_record(Some(
            r#"{"version":9,"state":"granted","scopes":{"text":true,"images":false,"html":false,"files":false}}"#
        ))
        .is_err());
        assert!(
            parse_record(Some(
                r#"{"version":0,"state":"granted","scopes":{"text":true,"images":false,"html":false,"files":false}}"#
            ))
            .is_err(),
            "旧版本记录必须重新确认，不得继续放行"
        );
        assert!(parse_record(Some("not-json")).is_err());
    }

    #[test]
    fn granted_requires_text_scope() {
        let bad = r#"{"version":1,"state":"granted","scopes":{"text":false,"images":true,"html":false,"files":false}}"#;
        assert!(parse_record(Some(bad)).is_err());
        let ok = r#"{"version":1,"state":"granted","scopes":{"text":true,"images":false,"html":false,"files":false}}"#;
        assert_eq!(
            parse_record(Some(ok)).unwrap().unwrap().state,
            ConsentState::Granted
        );
    }

    #[test]
    fn non_granted_records_drop_stale_scopes() {
        let raw = r#"{"version":1,"state":"revoked","scopes":{"text":true,"images":true,"html":true,"files":true}}"#;
        let record = parse_record(Some(raw)).unwrap().unwrap();
        assert!(!record.permits_capture());
        assert!(!record.scopes.any(), "撤回后不得保留可用范围");
    }

    #[test]
    fn scope_mapping_matches_kind_families() {
        let s = ConsentScopes::text_only();
        assert!(s.allows(super::super::KIND_TEXT));
        assert!(s.allows(super::super::KIND_URL));
        assert!(!s.allows(super::super::KIND_IMAGE));
        assert!(!s.allows(super::super::KIND_FILES));
        assert!(!s.allows(super::super::KIND_HTML));
        assert!(ConsentScopes::full().allows(super::super::KIND_HTML));
    }

    #[test]
    fn fresh_install_starts_pending_with_minimal_scope() {
        let record = pending_record(
            &settings_with(true, true, true),
            Some(crate::db::CLIPBOARD_ORIGIN_FRESH),
            None,
        );
        assert_eq!(record.state, ConsentState::PendingNew);
        assert_eq!(record.scopes, ConsentScopes::text_only());
        assert!(!record.permits_capture(), "全新安装默认不采集");
        // 预填范围仍记录原有默认值，供界面展示「原本会采集什么」。
        assert_eq!(record.prior.unwrap().scopes, ConsentScopes::full());
    }

    #[test]
    fn legacy_upgrade_keeps_user_preferences_in_prior() {
        let mut settings = settings_with(false, true, false);
        settings.clipboard_enabled = true;
        settings.clipboard_paused = true;
        let record = pending_record(
            &settings,
            Some(crate::db::CLIPBOARD_ORIGIN_EXISTING),
            None,
        );
        assert_eq!(record.state, ConsentState::PendingUpgrade);
        let prior = record.prior.unwrap();
        assert!(prior.enabled);
        assert!(prior.paused);
        assert!(!prior.scopes.images);
        assert!(prior.scopes.files);
        assert!(!record.permits_capture(), "升级确认前停止新采集");
    }

    #[test]
    fn granted_record_survives_json_roundtrip() {
        let record = ConsentRecord {
            version: CONSENT_VERSION,
            state: ConsentState::Granted,
            scopes: ConsentScopes {
                text: true,
                images: false,
                html: true,
                files: true,
            },
            decided_at: Some("2026-11-28T02:00:00Z".into()),
            source: "user".into(),
            prior: None,
        };
        let raw = serde_json::to_string(&record).unwrap();
        assert_eq!(parse_record(Some(&raw)).unwrap().unwrap(), record);
        // 前端契约：字段 camelCase、状态 snake_case。
        assert!(raw.contains("\"decidedAt\""));
        assert!(!raw.contains("\"pending_upgrade\""));
    }
}
