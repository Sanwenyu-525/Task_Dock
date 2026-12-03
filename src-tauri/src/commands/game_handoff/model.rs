//! 交接域纯数据：输入/输出 DTO、清洗与幂等指纹；不接触 SQLite 或 Tauri。
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};

pub(super) const MAX_TEXT: usize = 4000;
pub(super) const MAX_SUMMARY: usize = 2000;
pub(super) const MAX_LIST_ITEMS: usize = 30;
pub(super) const MAX_LIST_ITEM_CHARS: usize = 500;
pub(super) const MAX_REF_IDS: usize = 30;
pub(super) const MAX_REPORTS: i64 = 200;

pub(super) fn now_iso() -> String {
    crate::agents::now_iso()
}

pub(super) fn validation(message: impl Into<String>) -> AppError {
    AppError::Validation(message.into())
}

pub(super) fn clean_required(value: &str, label: &str, max: usize) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(validation(format!("{label}不能为空")));
    }
    if value.chars().count() > max {
        return Err(validation(format!("{label}超过 {max} 字符")));
    }
    Ok(value.to_string())
}

pub(super) fn clean_optional(value: Option<&str>, label: &str, max: usize) -> AppResult<String> {
    let value = value.unwrap_or("").trim();
    if value.chars().count() > max {
        return Err(validation(format!("{label}超过 {max} 字符")));
    }
    Ok(value.to_string())
}

pub(super) fn clean_list(
    items: &[String],
    label: &str,
    max_items: usize,
) -> AppResult<Vec<String>> {
    if items.len() > max_items {
        return Err(validation(format!("{label}最多 {max_items} 条")));
    }
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let value = item.trim();
        if value.chars().count() > MAX_LIST_ITEM_CHARS {
            return Err(validation(format!(
                "{label}单条超过 {MAX_LIST_ITEM_CHARS} 字符"
            )));
        }
        if !value.is_empty() {
            out.push(value.to_string());
        }
    }
    Ok(out)
}

pub(super) fn parse_list(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

pub(super) fn parse_ref_ids(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

pub(super) fn request_hash<T: Serialize>(operation: &str, payload: &T) -> AppResult<String> {
    use sha2::{Digest, Sha256};
    let raw = serde_json::to_string(&json!({
        "operation": operation,
        "payload": payload,
    }))?;
    let digest = Sha256::digest(raw.as_bytes());
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoffCreateInput {
    pub project_id: String,
    pub object_id: String,
    /// UI 当前看到的对象 revision；服务端在事务内复核，过期返回 Conflict。
    pub object_revision: i64,
    pub task_item_id: String,
    pub design_version_id: Option<String>,
    pub target_agent_id: Option<String>,
    pub summary: String,
    #[serde(default)]
    pub goals: Vec<String>,
    #[serde(default)]
    pub non_goals: Vec<String>,
    #[serde(default)]
    pub allowed_scope: Vec<String>,
    #[serde(default)]
    pub authorized_ref_ids: Vec<String>,
    #[serde(default)]
    pub acceptance_criteria: Vec<String>,
    #[serde(default)]
    pub forbidden_actions: Vec<String>,
    pub context_budget: Option<i64>,
    pub request_id: String,
    #[serde(default)]
    pub created_by: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoffCancelInput {
    pub project_id: String,
    pub handoff_id: String,
    pub expected_revision: i64,
    pub reason: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDeliveryCreateInput {
    pub project_id: String,
    pub handoff_id: String,
    pub expected_handoff_revision: i64,
    pub result: String,
    pub summary: String,
    #[serde(default)]
    pub completed_items: Vec<String>,
    #[serde(default)]
    pub changed_files: Vec<String>,
    #[serde(default)]
    pub commit_refs: Vec<String>,
    #[serde(default)]
    pub test_commands: Vec<String>,
    #[serde(default)]
    pub test_results: Vec<String>,
    #[serde(default)]
    pub evidence: Vec<String>,
    #[serde(default)]
    pub unverified_scope: String,
    #[serde(default)]
    pub deviations: String,
    #[serde(default)]
    pub risks: String,
    #[serde(default)]
    pub rollback_plan: String,
    pub submitted_by: String,
    pub request_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDeliveryVerifyInput {
    pub project_id: String,
    pub report_id: String,
    pub expected_handoff_revision: i64,
    pub outcome: String,
    pub note: String,
    pub verified_by: String,
    pub request_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoffAuthorizedRef {
    pub link_id: String,
    pub asset_id: String,
    pub kind: String,
    pub name: String,
    pub role: String,
    pub relative_path: String,
    pub note: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoff {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub object_name: String,
    pub object_type: String,
    pub object_revision: i64,
    pub object_current_revision: i64,
    pub object_archived: bool,
    pub object_revision_stale: bool,
    pub design_version_id: Option<String>,
    pub design_version_no: Option<i64>,
    pub task_item_id: Option<String>,
    pub task_title: Option<String>,
    pub task_item_exists: bool,
    pub target_agent_id: String,
    pub status: String,
    pub summary: String,
    pub goals: Vec<String>,
    pub non_goals: Vec<String>,
    pub allowed_scope: Vec<String>,
    pub authorized_refs: Vec<GameHandoffAuthorizedRef>,
    pub acceptance_criteria: Vec<String>,
    pub forbidden_actions: Vec<String>,
    pub context_budget: i64,
    pub context_snapshot: Value,
    pub request_id: String,
    pub created_by: String,
    pub revision: i64,
    pub cancelled_at: Option<String>,
    pub cancel_reason: String,
    pub created_at: String,
    pub updated_at: String,
    pub report_count: i64,
    pub latest_report_id: Option<String>,
    pub latest_report_result: Option<String>,
    pub latest_verification_outcome: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDeliveryReport {
    pub id: String,
    pub project_id: String,
    pub handoff_id: String,
    pub object_id: String,
    pub base_object_revision: i64,
    pub design_version_id: Option<String>,
    pub result: String,
    pub summary: String,
    pub completed_items: Vec<String>,
    pub changed_files: Vec<String>,
    pub commit_refs: Vec<String>,
    pub test_commands: Vec<String>,
    pub test_results: Vec<String>,
    pub evidence: Vec<String>,
    pub unverified_scope: String,
    pub deviations: String,
    pub risks: String,
    pub rollback_plan: String,
    pub submitted_by: String,
    pub source: String,
    pub request_id: String,
    pub created_at: String,
    pub verification_id: Option<String>,
    pub verification_outcome: Option<String>,
    pub verification_note: Option<String>,
    pub verified_by: Option<String>,
    pub verified_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDeliveryVerification {
    pub id: String,
    pub project_id: String,
    pub report_id: String,
    pub handoff_id: String,
    pub outcome: String,
    pub note: String,
    pub verified_by: String,
    pub request_id: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameHandoffOverview {
    pub handoffs: Vec<GameHandoff>,
    pub reports: Vec<GameDeliveryReport>,
    pub verifications: Vec<GameDeliveryVerification>,
    pub total: i64,
    pub offset: i64,
    pub limit: i64,
}

pub(super) struct ObjectMeta {
    pub(super) name: String,
    pub(super) object_type: String,
    pub(super) summary: String,
    pub(super) lifecycle: String,
    pub(super) revision: i64,
    pub(super) parent_object_id: Option<String>,
}

pub(super) struct TaskMeta {
    pub(super) title: String,
    pub(super) status: String,
    pub(super) stage: String,
}

pub(super) struct DesignMeta {
    pub(super) version_no: i64,
    pub(super) status: String,
    pub(super) summary: String,
    pub(super) content_hash: String,
}
