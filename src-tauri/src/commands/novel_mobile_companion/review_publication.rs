//! Refresh only a previously published v1 issue's state. No additional review
//! text, new issue, settings or project is published through this path.
use super::*;
use crate::commands::novel_revisions::NovelReviewIssue;

const MAX_PAYLOAD_UTF16: usize = 2_000_000;
const STATE_FIELDS: &[&str] = &["status", "updatedAt", "paragraphIndex"];

struct Candidate {
    payload: Value,
    generated_at: i64,
    index: usize,
    expected: Value,
}

impl Candidate {
    fn published(&self) -> bool {
        STATE_FIELDS
            .iter()
            .all(|&key| self.payload["reviewIssues"][self.index].get(key) == self.expected.get(key))
    }
}

/// Existing paired-device authorization and explicit publication are both
/// required; never turn on mobile access, establish scope, or refresh during a
/// pending restore. Missing/invalid settings default to disabled.
fn authorized(conn: &Connection, project: &str) -> AppResult<bool> {
    let allowed: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_projects WHERE id=?1 AND kind='novel' AND status='active')
            AND EXISTS(SELECT 1 FROM mobile_devices WHERE revoked_at IS NULL AND length(token_hash)=64
                       AND token_hash NOT GLOB '*[^0-9a-f]*')
            AND NOT EXISTS(SELECT 1 FROM application_settings WHERE key=?2)",
        params![project, crate::commands::backup::RESTORE_COMMIT_KEY],
        |row| row.get(0),
    )?;
    if !allowed {
        return Ok(false);
    }
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM application_settings WHERE key='mobile_sync_enabled'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    // Match RemoteSyncPermit::require (exact persisted JSON boolean).
    Ok(raw.as_deref() == Some("true"))
}

/// Match the published v1 review projection. Inactive or foreign chapter
/// pointers cannot be treated as a new scope to publish automatically.
fn expected(
    conn: &Connection,
    project: &str,
    issue: &NovelReviewIssue,
    status: &str,
    updated_at: &str,
) -> AppResult<Option<Value>> {
    if issue.project_id != project {
        return Ok(None);
    }
    let Some(updated_ms) = iso_to_ms(updated_at) else {
        return Ok(None);
    };
    let (title, paragraph_index) =
        match issue.chapter_id.as_deref() {
            Some(id) => {
                let chapter: Option<(String, String)> = conn.query_row(
                "SELECT title,content FROM novel_active_chapters WHERE project_id=?1 AND id=?2",
                params![project, id], |r| Ok((r.get(0)?, r.get(1)?)),
            ).optional()?;
                let Some((title, body)) = chapter else {
                    return Ok(None);
                };
                (title, paragraph_index_of(&body, &issue.evidence))
            }
            None => (String::new(), None),
        };
    Ok(Some(json!({
        "id": issue.id,
        "projectId": project,
        "chapterId": issue.chapter_id,
        "chapterTitle": title,
        "issueType": issue.issue_type,
        "type": if issue.issue_type == "continuity" { "continuity" } else { "issue" },
        "severity": issue.severity,
        "title": issue.title,
        "description": issue.description,
        "evidence": issue.evidence,
        "suggestedAction": issue.suggested_action,
        "status": status,
        "paragraphIndex": paragraph_index,
        "updatedAt": updated_ms,
        "source": issue.source,
    })))
}

fn candidate(
    conn: &Connection,
    project: &str,
    issue: &NovelReviewIssue,
    status: &str,
    updated_at: &str,
) -> AppResult<Result<Candidate, &'static str>> {
    let Some((raw, generated_at, _)) = load_snapshot(conn, project)? else {
        return Ok(Err("not_published"));
    };
    if !authorized(conn, project)? {
        return Ok(Err("paused"));
    }
    let logged: bool = conn.query_row(
        "SELECT COALESCE((SELECT deleted=0 FROM sync_changes WHERE entity='novel_companion'
                            AND id=?1 ORDER BY seq DESC LIMIT 1),0)",
        [project],
        |row| row.get(0),
    )?;
    if !logged || raw.encode_utf16().count() > MAX_PAYLOAD_UTF16 {
        return Ok(Err("unavailable"));
    }
    let Ok(payload) = serde_json::from_str::<Value>(&raw) else {
        return Ok(Err("unavailable"));
    };
    if payload["version"].as_i64() != Some(1)
        || payload["projectId"].as_str() != Some(project)
        || payload["generatedAt"].as_i64() != Some(generated_at)
        || !payload["settings"].is_object()
        || !payload["chapters"].is_array()
        || !payload["changes"].is_array()
    {
        return Ok(Err("unavailable"));
    }
    let Some(rows) = payload["reviewIssues"].as_array() else {
        return Ok(Err("unavailable"));
    };
    let mut ids = HashSet::new();
    if rows.iter().any(|row| {
        row["projectId"].as_str() != Some(project)
            || !row["id"]
                .as_str()
                .is_some_and(|id| !id.is_empty() && ids.insert(id))
    }) {
        return Ok(Err("unavailable"));
    }
    drop(ids);
    let mut matching = rows
        .iter()
        .enumerate()
        .filter(|(_, row)| row["id"].as_str() == Some(issue.id.as_str()));
    let Some((index, previous)) = matching.next() else {
        return Ok(Err("pending"));
    };
    if matching.next().is_some() || previous["projectId"].as_str() != Some(project) {
        return Ok(Err("unavailable"));
    }
    drop(matching);
    if !previous["status"].is_string()
        || previous["updatedAt"].as_i64().is_none()
        || !(previous["paragraphIndex"].is_null() || previous["paragraphIndex"].as_i64().is_some())
    {
        return Ok(Err("unavailable"));
    }
    let Some(expected) = expected(conn, project, issue, status, updated_at)? else {
        return Ok(Err("pending"));
    };
    // If issue wording, identity, scene-derived chapter scope, or other
    // published facts changed, a state-only update would mislabel old evidence.
    // Do not introduce any new text/keys; the author may explicitly publish
    // the new full settings snapshot using the existing action.
    let Some(fields) = expected.as_object() else {
        return Ok(Err("unavailable"));
    };
    if fields.keys().any(|key| previous.get(key).is_none()) {
        return Ok(Err("unavailable"));
    }
    if fields.iter().any(|(key, value)| {
        !STATE_FIELDS.contains(&key.as_str()) && previous.get(key) != Some(value)
    }) {
        return Ok(Err("pending"));
    }
    Ok(Ok(Candidate {
        payload,
        generated_at,
        index,
        expected,
    }))
}

/// Readback is evidence of local publication only, never device delivery or
/// a version-bound v2 issue proof. It remains useful after restart and after a
/// failed publication: persisted snapshot mismatch leaves the state pending.
pub(crate) fn review_snapshot_publication(
    conn: &Connection,
    project: &str,
    issue: &NovelReviewIssue,
) -> &'static str {
    match candidate(conn, project, issue, &issue.status, &issue.updated_at) {
        Ok(Ok(value)) if value.published() => "published",
        Ok(Ok(_)) => "pending",
        Ok(Err(state)) => state,
        Err(_) => "unavailable",
    }
}

fn refresh(
    conn: &Connection,
    project: &str,
    issue: &NovelReviewIssue,
    status: &str,
    updated_at: &str,
) -> AppResult<()> {
    let Ok(mut candidate) = candidate(conn, project, issue, status, updated_at)? else {
        return Ok(());
    };
    if candidate.published() {
        return Ok(());
    }
    let previous_status = candidate.payload["reviewIssues"][candidate.index]["status"]
        .as_str()
        .unwrap_or_default();
    let change =
        if !RESOLVED_STATUSES.contains(&previous_status) && RESOLVED_STATUSES.contains(&status) {
            format!("审校意见已解决：{}", issue.title)
        } else {
            format!("审校意见状态已更新：{}", issue.title)
        };
    for &key in STATE_FIELDS {
        candidate.payload["reviewIssues"][candidate.index][key] = candidate.expected[key].clone();
    }
    let generated_at = now_ms().max(candidate.generated_at.saturating_add(1));
    candidate.payload["generatedAt"] = json!(generated_at);
    candidate.payload["changes"] = json!([change]);
    if serde_json::to_string(&candidate.payload)?
        .encode_utf16()
        .count()
        > MAX_PAYLOAD_UTF16
    {
        return Ok(());
    }
    persist_snapshot_payload(conn, project, &candidate.payload, generated_at, updated_at)
}

/// The caller already owns the actual author review transaction. Isolate
/// local snapshot generation and its sync log with a savepoint, so a recoverable
/// publication error cannot undo a legitimate review/history or report a fake
/// review failure. If isolation itself fails, propagate the database error.
pub(crate) fn try_refresh_published_review_snapshot(
    conn: &Connection,
    project: &str,
    issue: &NovelReviewIssue,
    status: &str,
    updated_at: &str,
) -> AppResult<()> {
    if conn.is_autocommit() {
        return Err(AppError::Validation(
            "审校快照状态更新必须位于审校事务内".into(),
        ));
    }
    conn.execute_batch("SAVEPOINT novel_review_publication")?;
    if refresh(conn, project, issue, status, updated_at).is_err() {
        conn.execute_batch(
            "ROLLBACK TO novel_review_publication; RELEASE novel_review_publication",
        )?;
    } else {
        conn.execute_batch("RELEASE novel_review_publication")?;
    }
    Ok(())
}
