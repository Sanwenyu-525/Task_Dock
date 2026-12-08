//! 审校的连接内核心，读取、版本与返回值由调用方事务统一持有。
use super::*;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NovelReviewHistoryEntry {
    pub id: String,
    pub project_id: String,
    pub issue_id: String,
    pub from_status: String,
    pub to_status: String,
    pub reason: String,
    pub changed_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow_context: Option<ReviewWorkflowContext>,
}

pub fn read_rounds(
    conn: &Connection,
    project_id: &str,
    chapters: &HashMap<String, String>,
    scenes: &HashMap<String, (String, String)>,
    volumes: &HashMap<String, String>,
    round_filter: Option<&str>,
    issue_filter: Option<&str>,
) -> AppResult<Vec<NovelReviewRound>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, round_no, name, goal, scope_kind, scope_volume_id,
                scope_chapter_id, scope_scene_id, dimensions, status, started_at, ended_at,
                created_at, updated_at
         FROM novel_review_rounds WHERE project_id = ?1
         AND (?2 IS NULL OR id=?2)
         AND (?3 IS NULL OR id IN (SELECT round_id FROM novel_review_issues WHERE project_id=?1 AND id=?3))
         ORDER BY round_no DESC, created_at DESC",
    )?;
    let rows = stmt.query_map(params![project_id, round_filter, issue_filter], |row| {
        let raw_dimensions: String = row.get(9)?;
        Ok(NovelReviewRound {
            revision: 0,
            id: row.get(0)?,
            project_id: row.get(1)?,
            round_no: row.get(2)?,
            name: row.get(3)?,
            goal: row.get(4)?,
            scope_kind: row.get(5)?,
            scope_volume_id: row.get(6)?,
            scope_chapter_id: row.get(7)?,
            scope_scene_id: row.get(8)?,
            scope_volume_title: String::new(),
            scope_chapter_title: String::new(),
            scope_scene_title: String::new(),
            scope_valid: true,
            dimensions: parse_dimensions(&raw_dimensions),
            status: row.get(10)?,
            started_at: row.get(11)?,
            ended_at: row.get(12)?,
            issue_count: 0,
            unresolved_count: 0,
            fixed_count: 0,
            high_count: 0,
            created_at: row.get(13)?,
            updated_at: row.get(14)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let mut round = row?;
        round.revision =
            review_resource_version(conn, "novel.review_round", &round.id, &round.updated_at)?;
        let scope = RoundScope {
            kind: round.scope_kind.clone(),
            volume_id: round.scope_volume_id.clone(),
            chapter_id: round.scope_chapter_id.clone(),
            scene_id: round.scope_scene_id.clone(),
            status: round.status.clone(),
        };
        round.scope_valid = scope_is_valid(&scope, chapters, scenes, volumes);
        round.scope_volume_title = round
            .scope_volume_id
            .as_deref()
            .and_then(|id| volumes.get(id).cloned())
            .unwrap_or_default();
        round.scope_chapter_title = round
            .scope_chapter_id
            .as_deref()
            .and_then(|id| chapters.get(id).cloned())
            .unwrap_or_default();
        round.scope_scene_title = round
            .scope_scene_id
            .as_deref()
            .and_then(|id| scenes.get(id).map(|(_, title)| title.clone()))
            .unwrap_or_default();
        out.push(round);
    }
    Ok(out)
}

pub fn read_issues(
    conn: &Connection,
    project_id: &str,
    round_filter: Option<&str>,
    issue_filter: Option<&str>,
) -> AppResult<Vec<NovelReviewIssue>> {
    let mut stmt = conn.prepare(
        "SELECT i.id, i.project_id, i.round_id, r.name, i.issue_type, i.severity,
                i.title, i.description, i.status, i.chapter_id, i.scene_id, i.revision_id,
                i.evidence, i.suggested_action, i.source, i.source_detail, i.created_at, i.updated_at
         FROM novel_review_issues i
         JOIN novel_review_rounds r ON r.id = i.round_id AND r.project_id = i.project_id
         WHERE i.project_id = ?1 AND (?2 IS NULL OR i.round_id=?2) AND (?3 IS NULL OR i.id=?3)
         ORDER BY i.created_at DESC, i.updated_at DESC, i.id",
    )?;
    let rows = stmt.query_map(params![project_id, round_filter, issue_filter], |row| {
        Ok(NovelReviewIssue {
            revision: 0,
            id: row.get(0)?,
            project_id: row.get(1)?,
            round_id: row.get(2)?,
            round_name: row.get(3)?,
            issue_type: row.get(4)?,
            severity: row.get(5)?,
            title: row.get(6)?,
            description: row.get(7)?,
            status: row.get(8)?,
            chapter_id: row.get(9)?,
            chapter_title: String::new(),
            scene_id: row.get(10)?,
            scene_title: String::new(),
            revision_id: row.get(11)?,
            revision_no: None,
            location_state: "none".into(),
            evidence: row.get(12)?,
            suggested_action: row.get(13)?,
            source: row.get(14)?,
            source_detail: row.get(15)?,
            created_at: row.get(16)?,
            updated_at: row.get(17)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let mut row = row?;
        row.revision =
            review_resource_version(conn, "novel.review_issue", &row.id, &row.updated_at)?;
        out.push(row);
    }
    Ok(out)
}

pub(super) fn issue_location_state(
    issue: &NovelReviewIssue,
    scenes: &HashMap<String, (String, String)>,
    current_hash_by_chapter: &HashMap<String, String>,
    revision_map: &HashMap<String, (String, i64, String)>,
) -> String {
    if let Some(scene) = issue.scene_id.as_deref() {
        if !scenes
            .get(scene)
            .is_some_and(|(chapter, _)| issue.chapter_id.as_deref() == Some(chapter))
        {
            return "stale".into();
        }
    }
    let Some(chapter_id) = issue.chapter_id.as_deref() else {
        return "none".into();
    };
    let Some(revision_id) = issue.revision_id.as_deref() else {
        return "chapter".into();
    };
    let Some((revision_chapter, _, revision_hash)) = revision_map.get(revision_id) else {
        return "stale".into();
    };
    if revision_chapter != chapter_id {
        return "stale".into();
    }
    let current = current_hash_by_chapter.get(chapter_id);
    if current.is_some_and(|hash| hash == revision_hash) {
        "current".into()
    } else {
        "stale".into()
    }
}

pub fn read_issue_history(
    conn: &Connection,
    project_id: &str,
    round_filter: Option<&str>,
    issue_filter: Option<&str>,
) -> AppResult<Vec<NovelReviewHistoryEntry>> {
    let mut stmt = conn.prepare(
        "SELECT h.id,h.project_id,h.issue_id,h.from_status,h.to_status,h.reason,h.changed_at,
                h.workflow_kind,h.workflow_context_json
         FROM novel_review_issue_history h JOIN novel_review_issues i ON i.id=h.issue_id AND i.project_id=h.project_id
         WHERE h.project_id=?1 AND (?2 IS NULL OR i.round_id=?2) AND (?3 IS NULL OR i.id=?3)
         ORDER BY h.changed_at,h.rowid",
    )?;
    let rows = stmt.query_map(params![project_id, round_filter, issue_filter], |row| {
        let raw: Option<String> = row.get(8)?;
        let workflow_context = raw
            .as_deref()
            .map(serde_json::from_str::<ReviewWorkflowContext>)
            .transpose()
            .map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    8,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
        Ok(NovelReviewHistoryEntry {
            id: row.get(0)?,
            project_id: row.get(1)?,
            issue_id: row.get(2)?,
            from_status: row.get(3)?,
            to_status: row.get(4)?,
            reason: row.get(5)?,
            changed_at: row.get(6)?,
            workflow_kind: row.get(7)?,
            workflow_context,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn read_review_round_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<NovelReviewRound> {
    review_snapshot_filtered_in_conn(conn, project, Some(id), None, false)?
        .rounds
        .into_iter()
        .next()
        .ok_or_else(|| AppError::NotFound("审校轮次不存在或已被删除".into()))
}
pub fn read_review_issue_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    locations: bool,
) -> AppResult<NovelReviewIssue> {
    review_snapshot_filtered_in_conn(conn, project, None, Some(id), locations)?
        .issues
        .into_iter()
        .next()
        .ok_or_else(|| AppError::NotFound("审校问题不存在或已被删除".into()))
}

/// 与写入侧轮次范围约束一致，读侧只派生失效标记，不改历史文字或状态。
pub(super) fn issue_in_round_scope(
    round: &NovelReviewRound,
    issue: &NovelReviewIssue,
    chapter_volumes: &HashMap<String, Option<String>>,
) -> bool {
    if issue.chapter_id.is_none() && issue.scene_id.is_none() {
        return true;
    }
    if !round.scope_valid {
        return false;
    }
    match round.scope_kind.as_str() {
        "book" => true,
        "volume" => issue.chapter_id.as_ref().is_none_or(|id| {
            chapter_volumes
                .get(id)
                .is_some_and(|volume| volume.as_deref() == round.scope_volume_id.as_deref())
        }),
        "chapter" => issue
            .chapter_id
            .as_deref()
            .is_none_or(|id| Some(id) == round.scope_chapter_id.as_deref()),
        "scene" => {
            issue
                .scene_id
                .as_deref()
                .is_none_or(|id| Some(id) == round.scope_scene_id.as_deref())
                && issue.chapter_id.as_deref().is_none_or(|id| {
                    round
                        .scope_chapter_id
                        .as_deref()
                        .is_none_or(|scope| id == scope)
                })
        }
        _ => false,
    }
}
