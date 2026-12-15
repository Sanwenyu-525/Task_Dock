//! Manual desktop intake: read-only duplicate preview, then an explicit signed confirmation.
pub(super) mod credential;
mod snapshot;
mod types;

use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use super::links::{operation_replay, record_operation, request_digest};
use crate::collab::{
    actor::Actor,
    issue::load_issue,
    model::{DuplicateCandidate, IssueCreateResult, IssueInput},
    service::Core,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
pub(crate) use snapshot::require_writable_plan;
pub use types::*;

const ACTION: &str = "manual_issue_create";

// The two desktop protocols have different payload digests. A receipt from the other
// protocol reserves the same request key, but cannot establish a safe payload replay.
pub(crate) fn legacy_event_id(actor: &Actor, root: &str, plan: &str, request: &str) -> String {
    let request = request.trim();
    let mut digest = Sha256::new();
    for field in [&actor.id[..], root, plan, request] {
        digest.update((field.len() as u64).to_be_bytes());
        digest.update(field.as_bytes());
    }
    format!("lifecycle-issue-v1:{:x}", digest.finalize())
}

fn signed_operation(request: &str) -> AppResult<String> {
    Ok(format!("intake:{}", request_digest(&request.trim())?))
}

pub(crate) fn record_creation(
    conn: &Connection,
    event_id: &str,
    root: &str,
    plan: &str,
    digest: &str,
    issue_id: &str,
) -> AppResult<()> {
    conn.execute(
        "UPDATE collab_issues SET workspace_project_id=?2 WHERE id=?1",
        params![issue_id, root],
    )?;
    conn.execute(
        "INSERT INTO project_events
         (id, project_id, kind, actor, summary, payload_json, created_at)
         VALUES (?1, ?2, 'development_issue_created', 'user', '登记需求或 Bug', ?3, ?4)",
        params![
            event_id,
            root,
            serde_json::json!({
                "issueId": issue_id,
                "inputDigest": digest,
                "planningProjectId": plan,
            })
            .to_string(),
            Utc::now().to_rfc3339()
        ],
    )?;
    Ok(())
}

pub(crate) fn reject_signed_receipt(
    conn: &Connection,
    actor: &Actor,
    root: &str,
    request: &str,
) -> AppResult<()> {
    let used: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM development_lifecycle_operations
         WHERE workspace_project_id=?1 AND actor_id=?2 AND operation_id=?3 AND action=?4)",
        params![root, actor.id, signed_operation(request)?, ACTION],
        |row| row.get(0),
    )?;
    if used {
        return Err(AppError::Conflict(
            "该请求已通过新版登记，请刷新查看".into(),
        ));
    }
    Ok(())
}

fn request_identity(
    root: &str,
    plan: &str,
    input: &IssueInput,
    binding: Option<&str>,
) -> AppResult<(String, String)> {
    let key = crate::collab::util::validate_text(
        input.client_request_id.as_deref().unwrap_or_default(),
        "幂等键",
        128,
        true,
    )?;
    let operation = signed_operation(&key)?;
    let digest = request_digest(&(&Actor::ui().id, root, plan, input))?;
    // Ordinary receipts keep their original digest. Bound intakes cannot borrow them or
    // replay a request against another source, even after the preview token expires.
    let digest = match binding {
        Some(source) => request_digest(&(digest, source))?,
        None => digest,
    };
    Ok((operation, digest))
}

pub fn preview_issue_for_lifecycle(
    db: &Db,
    root: &str,
    plan: &str,
    input: &IssueInput,
) -> AppResult<LifecycleIssuePreview> {
    preview_issue_for_lifecycle_at(db, root, plan, input, Utc::now())
}

/// Explicit server clock is also used by deterministic expiration checks.
pub fn preview_issue_for_lifecycle_at(
    db: &Db,
    root: &str,
    plan: &str,
    input: &IssueInput,
    now: DateTime<Utc>,
) -> AppResult<LifecycleIssuePreview> {
    preview_from_window(db, root, plan, input, "workspace", now)
}

pub(crate) fn preview_from_window(
    db: &Db,
    root: &str,
    plan: &str,
    input: &IssueInput,
    origin: &str,
    now: DateTime<Utc>,
) -> AppResult<LifecycleIssuePreview> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = Intake {
            root,
            plan,
            input,
            origin,
            binding: None,
        }
        .preview(&tx, now)?;
        tx.commit()?;
        Ok(result)
    })
}

pub(super) struct Intake<'a> {
    pub root: &'a str,
    pub plan: &'a str,
    pub input: &'a IssueInput,
    pub origin: &'a str,
    pub binding: Option<&'a str>,
}

impl Intake<'_> {
    pub fn preview(
        self,
        conn: &Connection,
        now: DateTime<Utc>,
    ) -> AppResult<LifecycleIssuePreview> {
        let Self {
            root,
            plan,
            input,
            origin,
            binding,
        } = self;
        let current = snapshot::read(conn, root, plan, input)?;
        let (_, input_digest) = request_identity(root, plan, input, binding)?;
        let expires = now + Duration::seconds(credential::TTL_SECONDS);
        let claims = credential::Claims {
            origin: origin.into(),
            input_digest: input_digest.clone(),
            candidate_digest: current.candidate_digest.clone(),
            scope_digest: current.scope_digest,
            issued_at: now.timestamp(),
            expires_at: expires.timestamp(),
        };
        let preview_token = credential::sign(&claims)?;
        Ok(LifecycleIssuePreview {
            workspace_project_id: root.into(),
            planning_project_id: plan.into(),
            input_digest,
            candidate_digest: current.candidate_digest,
            preview_token,
            previewed_at: now.to_rfc3339(),
            expires_at: expires.to_rfc3339(),
            candidates: current.candidates,
            scope: current.scope,
        })
    }
}

fn replay(
    conn: &Connection,
    root: &str,
    plan: &str,
    operation: &str,
    digest: &str,
) -> AppResult<Option<IssueCreateResult>> {
    let actor = Actor::ui();
    let other_scope: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM development_lifecycle_operations
         WHERE actor_id=?1 AND operation_id=?2 AND action=?3 AND workspace_project_id<>?4)",
        params![actor.id, operation, ACTION, root],
        |row| row.get(0),
    )?;
    if other_scope {
        return Err(AppError::Conflict(
            "幂等键已用于其他项目，请使用新的幂等键".into(),
        ));
    }
    let id = operation_replay::<String>(conn, &actor, root, operation, ACTION, digest)?;
    let Some(id) = id else {
        return Ok(None);
    };
    let issue = load_issue(conn, &id)?;
    let compatible: bool = conn.query_row(
        "SELECT workspace_project_id='' OR workspace_project_id=?2 FROM collab_issues WHERE id=?1",
        params![id, root],
        |row| row.get(0),
    )?;
    if issue.project_id != plan || !compatible {
        return Err(AppError::Conflict(
            "已创建记录的归属已改变，请刷新后查看".into(),
        ));
    }
    Ok(Some(IssueCreateResult {
        issue,
        duplicate_candidates: Vec::new(),
        idempotent_replay: true,
    }))
}

pub fn create_issue_for_lifecycle(
    db: &Db,
    root: &str,
    plan: &str,
    input: &IssueInput,
    confirmation: Option<&LifecycleIssueConfirmation>,
) -> AppResult<IssueCreateResult> {
    create_from_window(db, root, plan, input, confirmation, "workspace", Utc::now)
}

pub fn create_issue_for_lifecycle_at(
    db: &Db,
    root: &str,
    plan: &str,
    input: &IssueInput,
    confirmation: Option<&LifecycleIssueConfirmation>,
    now: DateTime<Utc>,
) -> AppResult<IssueCreateResult> {
    create_from_window(db, root, plan, input, confirmation, "workspace", || now)
}

pub(crate) fn create_from_window(
    db: &Db,
    root: &str,
    plan: &str,
    input: &IssueInput,
    confirmation: Option<&LifecycleIssueConfirmation>,
    origin: &str,
    now: impl FnOnce() -> DateTime<Utc>,
) -> AppResult<IssueCreateResult> {
    db.with_transaction(|conn| {
        Intake {
            root,
            plan,
            input,
            origin,
            binding: None,
        }
        .create(conn, confirmation, now)
    })
}

impl Intake<'_> {
    pub fn create(
        self,
        conn: &Connection,
        confirmation: Option<&LifecycleIssueConfirmation>,
        now: impl FnOnce() -> DateTime<Utc>,
    ) -> AppResult<IssueCreateResult> {
        let Self {
            root,
            plan,
            input,
            origin,
            binding,
        } = self;
        require_writable_plan(conn, root, plan)?;
        let confirmation = confirmation
            .filter(|value| value.confirmed)
            .ok_or_else(|| AppError::Forbidden("请先查重预览，再明确确认创建需求或 Bug".into()))?;
        let (operation, digest) = request_identity(root, plan, input, binding)?;
        // A successful request survives process restart and returns the current real object.
        if let Some(result) = replay(conn, root, plan, &operation, &digest)? {
            return Ok(result);
        }
        let request = input
            .client_request_id
            .as_deref()
            .unwrap_or_default()
            .trim();
        let legacy: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM project_events
             WHERE id=?1 AND project_id=?2 AND kind='development_issue_created' AND actor='user')",
            params![legacy_event_id(&Actor::ui(), root, plan, request), root],
            |row| row.get(0),
        )?;
        if legacy {
            return Err(AppError::Conflict(
                "该请求已通过旧版登记，请刷新查看".into(),
            ));
        }
        // Read the live clock after acquiring the write transaction, including any lock wait.
        let claims = credential::verify(&confirmation.preview_token, now())?;
        if claims.origin != origin || claims.input_digest != digest {
            return Err(credential::stale());
        }
        let current = snapshot::read(conn, root, plan, input)?;
        if claims.candidate_digest != current.candidate_digest
            || claims.scope_digest != current.scope_digest
        {
            return Err(credential::stale());
        }
        // A key from another/legacy Collab entry has no manual confirmation receipt.
        // Never turn it into a replay of an unrelated issue.
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM collab_issues WHERE project_id=?1 AND client_request_id=?2",
                params![plan, request],
                |row| row.get(0),
            )
            .optional()?;
        if existing.is_some() {
            return Err(AppError::Conflict(
                "幂等键已用于其他创建请求，请重新预览".into(),
            ));
        }
        let mut created = Core::new(conn).create_issue(&Actor::ui(), plan, input)?;
        record_creation(
            conn,
            &uuid::Uuid::new_v4().to_string(),
            root,
            plan,
            &digest,
            &created.issue.id,
        )?;
        created.duplicate_candidates = current
            .candidates
            .into_iter()
            .map(|candidate| DuplicateCandidate {
                id: candidate.id,
                title: candidate.title,
                status: candidate.status,
                kind: candidate.kind,
                score: candidate.score,
                reason: candidate.reason,
            })
            .collect();
        record_operation(
            conn,
            &Actor::ui(),
            root,
            &operation,
            ACTION,
            &digest,
            &created.issue.id,
        )?;
        Ok(created)
    }
}
