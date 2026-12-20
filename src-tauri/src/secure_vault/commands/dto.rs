//! DTO 定义（自 secure_vault/commands.rs 35–257 行拆分）。

use super::*;

// ── DTO ───────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatusDto {
    pub state: RuntimeState,
    pub has_vault: bool,
    pub unlocked: bool,
    pub recovery_mode: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub record_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lock: Option<LockSettings>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub startup_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_lock_reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateVaultDto {
    pub vault_id: String,
    pub recovery_code: String,
    pub recovery_groups: Vec<String>,
    pub kdf: KdfInfo,
    pub created_at: String,
    pub unlocked: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockDto {
    pub state: RuntimeState,
    pub used_slot: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockCredential {
    /// password | recovery
    pub kind: String,
    pub value: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordListItem {
    pub id: String,
    pub rev: i64,
    #[serde(rename = "type")]
    pub record_type: String,
    pub title: String,
    pub username: String,
    pub email: String,
    pub url: String,
    pub platform: String,
    pub category_id: String,
    pub category_name: String,
    pub tag_ids: Vec<String>,
    pub tag_names: Vec<String>,
    pub favorite: bool,
    pub updated_at: String,
    pub last_used_at: Option<String>,
    pub field_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordFieldView {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub revealed: bool,
    pub value: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordDetailDto {
    pub id: String,
    pub rev: i64,
    #[serde(rename = "type")]
    pub record_type: String,
    pub title: String,
    pub username: String,
    pub email: String,
    pub url: String,
    pub platform: String,
    pub category_id: String,
    pub category_name: String,
    pub tag_ids: Vec<String>,
    pub tag_names: Vec<String>,
    pub favorite: bool,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
    pub last_used_at: Option<String>,
    pub fields: Vec<RecordFieldView>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordDraft {
    #[serde(rename = "type")]
    pub record_type: String,
    pub title: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub category_id: String,
    #[serde(default)]
    pub tag_ids: Vec<String>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub fields: Vec<SecretField>,
}

#[derive(Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RecordPatch {
    pub title: Option<String>,
    pub username: Option<String>,
    pub email: Option<String>,
    pub url: Option<String>,
    pub platform: Option<String>,
    pub category_id: Option<String>,
    pub tag_ids: Option<Vec<String>>,
    pub favorite: Option<bool>,
    pub note: Option<String>,
    pub fields: Option<Vec<SecretField>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdRevDto {
    pub id: String,
    pub rev: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryDto {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteCategoryDto {
    pub affected_records: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyReceiptDto {
    pub cleared_after_secs: u64,
    pub token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearResultDto {
    pub cleared: bool,
    pub reason: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEventDto {
    pub id: i64,
    pub at: String,
    pub event: String,
    pub outcome: String,
    pub reason_code: Option<String>,
    pub count: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummaryDto {
    pub path: String,
    pub size: u64,
    pub record_count: usize,
    pub sha256: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInspectDto {
    pub path: String,
    pub version: u32,
    pub vault_id: String,
    pub created_at: String,
    pub mode: String,
    pub record_count: usize,
    pub payload_len: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResultDto {
    pub imported: usize,
    pub skipped: usize,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UsageData {
    pub(super) last_used_at: String,
    pub(super) use_count: i64,
}

