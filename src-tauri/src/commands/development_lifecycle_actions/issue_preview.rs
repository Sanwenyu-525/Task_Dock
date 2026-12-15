//! Short-lived duplicate review and atomic manual requirement/Bug creation.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::collab::{
    actor::{assert_project_scope, Actor, ActorKind, Capability},
    issue::{
        load_issue, normalize_manual_input, scoped_duplicate_snapshot, ScopedDuplicateCandidate,
    },
    model::{IssueCreateResult, IssueInput},
    service::Core,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::require_writable_plan;

const PREVIEW_TTL: Duration = Duration::from_secs(120);
const MAX_PREVIEWS: usize = 128;
const DISPLAY_LIMIT: usize = 5;
const LOCAL_ACTOR: &str = "local-user";

pub struct LifecycleIssuePreviews {
    entries: Mutex<HashMap<uuid::Uuid, Review>>,
    ttl: Duration,
}

impl Default for LifecycleIssuePreviews {
    fn default() -> Self {
        Self::new(PREVIEW_TTL)
    }
}

impl LifecycleIssuePreviews {
    /// Explicit TTL supports isolated fixtures, including expiry tests without sleeps.
    pub fn new(ttl: Duration) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            ttl: ttl.min(PREVIEW_TTL),
        }
    }
}

struct Review {
    workspace: String,
    plan: String,
    actor: String,
    origin: String,
    digest: String,
    cohort: Cohort,
    started: Instant,
    claimed_by: Option<String>,
}

#[derive(PartialEq, Eq)]
struct Cohort {
    // Includes matched rows beyond the displayed list; order is semantically bound.
    ordered: Vec<(String, i64)>,
    scan_truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssuePreviewSummary {
    kind: String,
    title: String,
    priority: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleIssuePreview {
    pub preview_id: String,
    pub input_summary: IssuePreviewSummary,
    pub workspace_project_id: String,
    pub planning_project_id: String,
    pub duplicate_candidates: Vec<ScopedDuplicateCandidate>,
    pub previewed_at: String,
    pub truncated: bool,
}

fn has_untrusted_metadata(input: &IssueInput) -> bool {
    [
        input.source_session.as_deref(),
        input.client_request_id.as_deref(),
    ]
    .into_iter()
    .flatten()
    .any(|value| !value.trim().is_empty())
}

fn manual_input(input: &IssueInput) -> AppResult<IssueInput> {
    if has_untrusted_metadata(input) {
        return Err(AppError::Validation(
            "手工登记不接收代理会话或输入内幂等键".into(),
        ));
    }
    normalize_manual_input(input)
}

fn input_digest(input: &IssueInput) -> AppResult<String> {
    let canonical =
        serde_json::to_vec(input).map_err(|_| AppError::Validation("不能规范化登记内容".into()))?;
    Ok(format!("{:x}", Sha256::digest(canonical)))
}

fn validate_actor(actor: &Actor) -> AppResult<()> {
    // Never translate a caller-supplied approval flag into an Actor.
    if actor.kind != ActorKind::Ui || actor.id != LOCAL_ACTOR || actor.agent_row_id.is_some() {
        return Err(AppError::Forbidden("手工登记只允许本机工作台".into()));
    }
    actor.require(Capability::IssuesWrite)
}

fn cohort(
    conn: &Connection,
    root: &str,
    plan: &str,
    input: &IssueInput,
) -> AppResult<(Vec<ScopedDuplicateCandidate>, Cohort)> {
    let (rows, scan_truncated) = scoped_duplicate_snapshot(
        conn,
        Some(root),
        plan,
        &input.kind,
        &input.title,
        &input.description,
    )?;
    let ordered = rows
        .iter()
        .map(|row| (row.candidate.id.clone(), row.revision))
        .collect();
    Ok((
        rows,
        Cohort {
            ordered,
            scan_truncated,
        },
    ))
}

fn stale() -> AppError {
    AppError::Conflict("查重预览已失效、已使用或候选已变化，请重新查重后确认".into())
}

pub(super) fn preview(
    db: &Db,
    previews: &LifecycleIssuePreviews,
    actor: &Actor,
    origin: &str,
    root: &str,
    plan: &str,
    input: &IssueInput,
) -> AppResult<LifecycleIssuePreview> {
    validate_actor(actor)?;
    let input = manual_input(input)?;
    let digest = input_digest(&input)?;
    let (mut rows, cohort) = db.with_read(|conn| {
        // One read snapshot for both scope checks and candidates. No DB row, audit
        // entry or issue ID is produced by this path.
        let read = conn.unchecked_transaction()?;
        require_writable_plan(&read, root, plan)?;
        assert_project_scope(&read, actor, plan)?;
        cohort(&read, root, plan, &input)
    })?;
    let truncated = cohort.scan_truncated || rows.len() > DISPLAY_LIMIT;
    rows.truncate(DISPLAY_LIMIT);

    let started = Instant::now();
    let mut entries = previews
        .entries
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    entries.retain(|_, old| started.saturating_duration_since(old.started) < previews.ttl);
    if entries.len() >= MAX_PREVIEWS {
        if let Some(oldest) = entries
            .iter()
            .min_by_key(|(_, review)| review.started)
            .map(|(id, _)| *id)
        {
            entries.remove(&oldest);
        }
    }
    let preview_id = uuid::Uuid::new_v4();
    entries.insert(
        preview_id,
        Review {
            workspace: root.into(),
            plan: plan.into(),
            origin: origin.into(),
            actor: actor.id.clone(),
            digest,
            cohort,
            started,
            claimed_by: None,
        },
    );
    Ok(LifecycleIssuePreview {
        preview_id: preview_id.to_string(),
        input_summary: IssuePreviewSummary {
            kind: input.kind,
            title: input.title,
            priority: input.priority,
        },
        workspace_project_id: root.into(),
        planning_project_id: plan.into(),
        duplicate_candidates: rows,
        previewed_at: chrono::Utc::now().to_rfc3339(),
        truncated,
    })
}

fn request_key(actor: &Actor, root: &str, plan: &str, request: &str) -> AppResult<String> {
    let request = request.trim();
    if request.is_empty() || request.len() > 128 || request.chars().any(char::is_control) {
        return Err(AppError::Validation("登记请求 ID 无效".into()));
    }
    Ok(super::intake::legacy_event_id(actor, root, plan, request))
}

fn replay(
    conn: &Connection,
    root: &str,
    plan: &str,
    key: &str,
    digest: &str,
) -> AppResult<Option<IssueCreateResult>> {
    let receipt: Option<(String, String)> = conn.query_row(
        "SELECT json_extract(payload_json, '$.issueId'), json_extract(payload_json, '$.inputDigest')
         FROM project_events WHERE id=?1 AND project_id=?2 AND kind='development_issue_created'
           AND actor='user' AND json_extract(payload_json, '$.planningProjectId')=?3",
        params![key, root, plan],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional()?;
    let Some((id, committed_digest)) = receipt else {
        return Ok(None);
    };
    if committed_digest != digest {
        return Err(AppError::Conflict("同一登记请求 ID 已用于不同内容".into()));
    }
    let owned: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM collab_issues WHERE id=?1 AND project_id=?2 AND workspace_project_id=?3)",
        params![id, plan, root],
        |row| row.get(0),
    )?;
    if !owned {
        return Err(AppError::Conflict(
            "登记已处理，但原工作项无法读取；不会重复创建".into(),
        ));
    }
    Ok(Some(IssueCreateResult {
        issue: load_issue(conn, &id)?,
        duplicate_candidates: Vec::new(),
        idempotent_replay: true,
    }))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn create(
    db: &Db,
    previews: &LifecycleIssuePreviews,
    actor: &Actor,
    origin: &str,
    root: &str,
    plan: &str,
    input: &IssueInput,
    client_request_id: &str,
    preview_id: &str,
    confirmed: bool,
) -> AppResult<IssueCreateResult> {
    validate_actor(actor)?;
    if !confirmed {
        return Err(AppError::Validation("请查看查重结果并确认后再登记".into()));
    }
    let key = request_key(actor, root, plan, client_request_id)?;
    let preview_id = uuid::Uuid::parse_str(preview_id).map_err(|_| stale())?;
    let input = manual_input(input)?;
    let digest = input_digest(&input)?;

    db.with_transaction(|conn| {
        require_writable_plan(conn, root, plan)?;
        assert_project_scope(conn, actor, plan)?;
        // A previously committed receipt is a read-only return and survives expiry
        // or process restarts. It never reapplies the operation.
        if let Some(result) = replay(conn, root, plan, &key, &digest)? {
            return Ok(result);
        }
        super::intake::reject_signed_receipt(conn, actor, root, client_request_id)?;
        let (mut duplicate_candidates, current) = cohort(conn, root, plan, &input)?;
        {
            let mut entries = previews
                .entries
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            let review = entries.get_mut(&preview_id).ok_or_else(stale)?;
            if review.started.elapsed() >= previews.ttl
                || review.workspace != root
                || review.plan != plan
                || review.actor != actor.id
                || review.origin != origin
                || review.digest != digest
                || review.cohort != current
                || review
                    .claimed_by
                    .as_deref()
                    .is_some_and(|prior| prior != key.as_str())
            {
                return Err(stale());
            }
            // A preview cannot authorize a different submission, even if candidates
            // remain empty after the first write. The same request can retry after rollback.
            review.claimed_by = Some(key.clone());
        }
        let mut result = Core::new(conn).create_issue(actor, plan, &input)?;
        super::intake::record_creation(conn, &key, root, plan, &digest, &result.issue.id)?;
        duplicate_candidates.truncate(DISPLAY_LIMIT);
        result.duplicate_candidates = duplicate_candidates
            .into_iter()
            .map(|row| row.candidate)
            .collect();
        Ok(result)
    })
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::auth::{McpAgentRow, McpScope};

    #[test]
    fn project_writer_confirmation_flag_does_not_authorize_manual_issue_creation() {
        let db = Db::open_in_memory().unwrap();
        db.with_transaction(|conn| {
            conn.execute_batch(
                "INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                   VALUES ('confirm-root','Fixture','development','active','2026-12-05','2026-12-05');
                 INSERT INTO planning_projects(id,name,workspace_project_id,is_active,archived,created_at,updated_at)
                   VALUES ('confirm-plan','Fixture plan','confirm-root',1,0,'2026-12-05','2026-12-05');
                 UPDATE workspace_projects SET active_plan_id='confirm-plan' WHERE id='confirm-root';
                 INSERT INTO mcp_agents(id,agent_id,display_name,token_hash,scope,created_at,updated_at)
                   VALUES ('confirm-agent-row','confirm-agent','Fixture agent','test-only','project_rw','2026-12-05','2026-12-05');
                 INSERT INTO mcp_agent_grants(id,agent_row_id,project_id,created_at)
                   VALUES ('confirm-grant','confirm-agent-row','confirm-root','2026-12-05');",
            )?;
            Ok(())
        })
        .unwrap();
        let actor = Actor::agent(
            &McpAgentRow {
                row_id: "confirm-agent-row".into(),
                agent_id: "confirm-agent".into(),
                display_name: "Fixture agent".into(),
                scope: McpScope::ProjectRw,
            },
            "mcp",
        );
        actor.require(Capability::IssuesWrite).unwrap();
        db.with_read(|conn| assert_project_scope(conn, &actor, "confirm-plan"))
            .unwrap();
        let counts = || {
            db.with_read(|conn| {
                Ok(conn.query_row(
                    "SELECT (SELECT count(*) FROM collab_issues),
                            (SELECT count(*) FROM collab_audit),
                            (SELECT count(*) FROM project_events)",
                    [],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?)),
                )?)
            })
            .unwrap()
        };
        let before = counts();
        let previews = LifecycleIssuePreviews::new(PREVIEW_TTL);
        let input = IssueInput {
            kind: "feature".into(),
            title: "Manual confirmation fixture".into(),
            description: "Synthetic authorization check".into(),
            ..Default::default()
        };
        let reviewed = preview(
            &db,
            &previews,
            &Actor::ui(),
            "workspace",
            "confirm-root",
            "confirm-plan",
            &input,
        )
        .unwrap();
        assert!(matches!(
            create(
                &db,
                &previews,
                &actor,
                "workspace",
                "confirm-root",
                "confirm-plan",
                &input,
                "confirm-test",
                &reviewed.preview_id,
                true,
            ),
            Err(AppError::Forbidden(_))
        ));
        assert_eq!(counts(), before);
    }
}
