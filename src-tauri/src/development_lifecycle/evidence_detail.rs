//! Project-scoped lookup of original evidence; clients supply record IDs, never paths.

mod files;
pub mod comparison;
mod records;

use crate::{
    collab::{actor::{assert_workspace_scope, Actor}, model::MAX_EVIDENCE_BYTES},
    commands::development_workspace::{ensure_development_project, BuildCommitVerification},
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::PathBuf, sync::Arc};
use tauri::State;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EvidenceRequest {
    pub workspace_project_id: String,
    pub kind: String,
    pub id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceDetail {
    pub workspace_project_id: String,
    pub kind: String,
    pub id: String,
    pub title: String,
    pub available: bool,
    pub unavailable_reason: Option<String>,
    pub text: Option<String>,
    pub mime: Option<String>,
    pub preview_data_url: Option<String>,
    pub record: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub build_commit_verification: Option<BuildCommitVerification>,
}

impl EvidenceDetail {
    fn unavailable(&mut self, reason: &str) {
        self.available = false;
        self.unavailable_reason = Some(reason.into());
    }
}

/// Internal proof identity, never returned to the client. The caller has
/// already checked that the latest passing review cites this exact evidence
/// in the feature's direct scope. Use the existing root/subject record guard
/// rather than accepting a caller path or arbitrary evidence metadata.
#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) struct RequiredCollabProof {
    pub(super) id: String,
    // Bind the record's original DB identity, not merely equal file bytes.
    plan: String,
    subject_kind: String,
    subject_id: String,
    stored_root: String,
    path: PathBuf,
    sha: String,
    bytes: u64,
}

pub(super) fn required_collab_proof(
    conn: &Connection,
    root: &str,
    id: &str,
) -> AppResult<RequiredCollabProof> {
    let invalid = || AppError::Conflict("必需协作证据记录已变化或不属于当前项目，请重新核对".into());
    let record = records::load(conn, &EvidenceRequest {
        workspace_project_id: root.into(), kind: "collab".into(), id: id.into(),
    })?.ok_or_else(invalid)?;
    let path = record["path"].as_str().filter(|s| !s.is_empty()).ok_or_else(invalid)?;
    let sha = record["sha256"].as_str().filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(invalid)?;
    let bytes = record["size_bytes"].as_u64().filter(|size| *size <= MAX_EVIDENCE_BYTES)
        .ok_or_else(|| AppError::Conflict("必需协作证据大小不符合入库 32 MiB 契约，请重新核对或入库".into()))?;
    let field = |name: &str| -> AppResult<String> {
        record[name].as_str().map(str::to_owned).ok_or_else(invalid)
    };
    Ok(RequiredCollabProof {
        id: id.into(),
        plan: field("project_id")?,
        subject_kind: field("subject_kind")?,
        subject_id: field("subject_id")?,
        stored_root: field("workspace_project_id")?,
        path: PathBuf::from(path),
        sha: sha.into(),
        bytes,
    })
}

impl RequiredCollabProof {
    /// Called only outside a SQLite transaction. Unlike preview, this applies
    /// to every legal imported attachment MIME (e.g. zip and mp4), and retains
    /// no file bytes. The same helper verifies the rooted file and digest.
    pub(super) fn verify(&self) -> AppResult<()> {
        files::checked_collab_bytes(&self.path, &self.sha, MAX_EVIDENCE_BYTES, Some(self.bytes), false)
            .map(|_| ())
            .map_err(|reason| AppError::Conflict(format!("必需协作证据不可核验，请重新核对。{reason}")))
    }
}

pub fn read(db: &Db, request: &EvidenceRequest) -> AppResult<EvidenceDetail> {
    if request.workspace_project_id.trim().is_empty()
        || request.workspace_project_id.len() > 200
        || request.id.trim().is_empty()
        || request.id.len() > 200
        || request.kind.len() > 40
    {
        return Err(AppError::Validation("项目或证据标识不能为空或过长".into()));
    }
    let record = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        assert_workspace_scope(&tx, &Actor::ui(), &request.workspace_project_id)?;
        ensure_development_project(&tx, &request.workspace_project_id, false)?;
        let record = records::load(&tx, request)?;
        tx.commit()?;
        Ok(record)
    })?;
    let mut detail = EvidenceDetail {
        workspace_project_id: request.workspace_project_id.clone(),
        kind: request.kind.clone(),
        id: request.id.clone(),
        title: record
            .as_ref()
            .and_then(|r| {
                ["title", "summary", "build_id"]
                    .iter()
                    .find_map(|key| r[*key].as_str())
            })
            .unwrap_or("证据原记录")
            .into(),
        available: record.is_some(),
        build_commit_verification: None,
        unavailable_reason: None,
        text: None,
        mime: None,
        preview_data_url: None,
        record,
    };
    if detail.record.is_none() {
        detail.unavailable(
            if matches!(
                request.kind.as_str(),
                "collab" | "evidence" | "acceptance" | "handoff" | "build" | "review"
            ) {
                "原记录已删除或不属于当前项目"
            } else {
                "此历史证据类型暂不支持读取"
            },
        );
        return Ok(detail);
    }
    // File I/O happens after the SQLite read transaction and its scope checks finish.
    match request.kind.as_str() {
        "collab" | "evidence" => files::collab(&mut detail),
        "build" => files::build(&mut detail),
        "handoff" => {
            detail.text = detail
                .record
                .as_ref()
                .and_then(|r| r["content_md"].as_str())
                .map(str::to_owned)
        }
        "acceptance" => {
            detail.text = detail
                .record
                .as_ref()
                .and_then(|r| r["summary"].as_str())
                .map(str::to_owned)
        }
        _ => {
            detail.text = detail
                .record
                .as_ref()
                .map(|r| serde_json::to_string_pretty(r))
                .transpose()?
        }
    }
    Ok(detail)
}

#[tauri::command]
pub async fn development_lifecycle_evidence(
    db: State<'_, Arc<Db>>,
    request: EvidenceRequest,
) -> AppResult<EvidenceDetail> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || read(&db, &request))
        .await
        .map_err(|error| AppError::Unavailable(format!("证据读取任务失败：{error}")))?
}
