//! 目标删除导致的 SET NULL 必须更新审校版本；不读取正文，也不新增状态历史。
use super::*;
use crate::agent_access::Principal;

type RoundReferences = (
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
);
type IssueReferences = (
    String,
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
);
pub struct ReviewReferenceBaseline {
    project: String,
    rounds: Vec<RoundReferences>,
    issues: Vec<IssueReferences>,
}
pub enum ReviewReferenceTarget<'a> {
    Volume(&'a str),
    Chapter(&'a str),
    Scene(&'a str),
    Manuscript(&'a str),
}
pub fn capture_review_references(
    conn: &Connection,
    project: &str,
    target: ReviewReferenceTarget<'_>,
) -> AppResult<ReviewReferenceBaseline> {
    // 条件只取内部常量；目标 ID 始终通过参数绑定。
    let (id, issue_clause, round_clause) = match target {
        ReviewReferenceTarget::Manuscript(id) => (id, "i.revision_id=?2", "0"),
        ReviewReferenceTarget::Scene(id) => (id, "i.scene_id=?2", "r.scope_scene_id=?2"),
        ReviewReferenceTarget::Chapter(id) => (
            id,
            "i.chapter_id=?2 OR i.scene_id IN(SELECT id FROM novel_scene_plans WHERE project_id=?1 AND chapter_id=?2)
             OR i.revision_id IN(SELECT id FROM novel_manuscript_revisions WHERE project_id=?1 AND chapter_id=?2)",
            "r.scope_chapter_id=?2 OR r.scope_scene_id IN(SELECT id FROM novel_scene_plans WHERE project_id=?1 AND chapter_id=?2)",
        ),
        ReviewReferenceTarget::Volume(id) => (
            id,
            "i.chapter_id IN(SELECT id FROM novel_chapters WHERE project_id=?1 AND volume_id=?2)
             OR i.scene_id IN(SELECT s.id FROM novel_scene_plans s JOIN novel_chapters c ON c.id=s.chapter_id AND c.project_id=s.project_id WHERE c.project_id=?1 AND c.volume_id=?2)
             OR i.revision_id IN(SELECT m.id FROM novel_manuscript_revisions m JOIN novel_chapters c ON c.id=m.chapter_id AND c.project_id=m.project_id WHERE c.project_id=?1 AND c.volume_id=?2)",
            "r.scope_volume_id=?2 OR r.scope_chapter_id IN(SELECT id FROM novel_chapters WHERE project_id=?1 AND volume_id=?2)
             OR r.scope_scene_id IN(SELECT s.id FROM novel_scene_plans s JOIN novel_chapters c ON c.id=s.chapter_id AND c.project_id=s.project_id WHERE c.project_id=?1 AND c.volume_id=?2)",
        ),
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT r.id,r.updated_at,r.scope_volume_id,r.scope_chapter_id,r.scope_scene_id
         FROM novel_review_rounds r WHERE r.project_id=?1 AND (({round_clause}) OR r.id IN(
         SELECT i.round_id FROM novel_review_issues i WHERE i.project_id=?1 AND ({issue_clause})))"
    ))?;
    let rounds = stmt
        .query_map(params![project, id], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = conn.prepare(&format!(
        "SELECT i.id,i.round_id,i.updated_at,i.chapter_id,i.scene_id,i.revision_id
         FROM novel_review_issues i WHERE i.project_id=?1 AND ({issue_clause})"
    ))?;
    let issues = stmt
        .query_map(params![project, id], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ReviewReferenceBaseline {
        project: project.into(),
        rounds,
        issues,
    })
}
pub fn finish_review_reference_changes(
    conn: &Connection,
    before: ReviewReferenceBaseline,
    actor: &Principal,
) -> AppResult<()> {
    finish_review_context_changes(conn, before, actor, false)
}
/// 场景换章保留历史范围值，但其有效性变化也必须推进版本。
pub fn finish_review_scene_parent_change(
    conn: &Connection,
    before: ReviewReferenceBaseline,
    actor: &Principal,
) -> AppResult<()> {
    finish_review_context_changes(conn, before, actor, true)
}
fn finish_review_context_changes(
    conn: &Connection,
    before: ReviewReferenceBaseline,
    actor: &Principal,
    context_changed: bool,
) -> AppResult<()> {
    let project = &before.project;
    let now = now_iso();
    let mut changed_rounds = HashSet::new();
    let round_times = before
        .rounds
        .iter()
        .map(|row| (row.0.clone(), row.1.clone()))
        .collect::<HashMap<_, _>>();
    for row in before.issues {
        let after:Option<(Option<String>,Option<String>,Option<String>)>=conn.query_row(
            "SELECT chapter_id,scene_id,revision_id FROM novel_review_issues WHERE project_id=?1 AND id=?2",
            params![project,row.0],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
        if after.is_some_and(|after| context_changed || after != (row.3, row.4, row.5)) {
            conn.execute(
                "UPDATE novel_review_issues SET updated_at=?1 WHERE project_id=?2 AND id=?3",
                params![now, project, row.0],
            )?;
            note_review_write(
                conn,
                "novel.review_issue",
                &row.0,
                &row.2,
                &now,
                None,
                actor,
            )?;
            changed_rounds.insert(row.1);
        }
    }
    for row in before.rounds {
        let after:Option<(Option<String>,Option<String>,Option<String>)>=conn.query_row(
            "SELECT scope_volume_id,scope_chapter_id,scope_scene_id FROM novel_review_rounds WHERE project_id=?1 AND id=?2",
            params![project,row.0],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
        if after.is_some_and(|after| context_changed || after != (row.2, row.3, row.4)) {
            conn.execute(
                "UPDATE novel_review_rounds SET updated_at=?1 WHERE project_id=?2 AND id=?3",
                params![now, project, row.0],
            )?;
            changed_rounds.insert(row.0);
        }
    }
    for id in changed_rounds {
        let Some(before) = round_times.get(&id) else {
            continue;
        };
        let after: Option<String> = conn
            .query_row(
                "SELECT updated_at FROM novel_review_rounds WHERE project_id=?1 AND id=?2",
                params![project, id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(after) = after {
            note_review_write(conn, "novel.review_round", &id, before, &after, None, actor)?;
        }
    }
    Ok(())
}

/// 章节移卷保留问题位置，但原轮次范围失配与上下文版本必须可观察。
pub fn finish_review_chapter_volume_change(
    conn: &Connection,
    before: ReviewReferenceBaseline,
    actor: &Principal,
) -> AppResult<()> {
    finish_review_context_changes(conn, before, actor, true)
}
