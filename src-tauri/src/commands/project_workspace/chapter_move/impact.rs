//! 移动预览只统计真实关联；历史交付清单不跟随当前目录修改。
use super::*;
use serde_json::Value;

fn reference_rows(
    conn: &Connection,
    sql: &str,
    project: &str,
    chapter: &str,
) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params![project, chapter], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub(super) fn read_impact(
    conn: &Connection,
    project: &str,
    chapter: &NovelChapterSummary,
    destination: Option<&str>,
) -> AppResult<(NovelChapterMoveImpact, Value)> {
    let outline = reference_rows(conn,
        "SELECT id,updated_at FROM novel_outline_nodes WHERE project_id=?1 AND target_chapter_id=?2 ORDER BY id", project, &chapter.id)?;
    let scenes = reference_rows(conn,
        "SELECT id,updated_at FROM novel_scene_plans WHERE project_id=?1 AND chapter_id=?2 ORDER BY id", project, &chapter.id)?;
    let exports = reference_rows(conn,
        "SELECT export_id,content_sha256 FROM novel_export_chapters WHERE project_id=?1 AND chapter_id=?2 ORDER BY export_id", project, &chapter.id)?;
    let mut stmt = conn.prepare(
        "SELECT i.id,i.updated_at,i.round_id,r.updated_at,r.scope_volume_id,
                i.scene_id,i.revision_id
         FROM novel_review_issues i JOIN novel_review_rounds r ON r.id=i.round_id AND r.project_id=i.project_id
         WHERE i.project_id=?1 AND i.chapter_id=?2 AND r.scope_kind='volume'
           AND EXISTS(SELECT 1 FROM novel_volumes v WHERE v.id=r.scope_volume_id AND v.project_id=r.project_id)
         ORDER BY i.id",
    )?;
    let issues = stmt
        .query_map(params![project, chapter.id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<String>>(6)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let moving_volume = chapter.volume_id.as_deref() != destination;
    let leaving = issues
        .iter()
        .filter(|row| moving_volume && row.4 == chapter.volume_id)
        .count();
    let returning = issues
        .iter()
        .filter(|row| moving_volume && row.4.as_deref() == destination)
        .count();
    Ok((
        NovelChapterMoveImpact {
            outline_nodes: outline.len(),
            scenes: scenes.len(),
            review_issues_leaving_scope: leaving,
            review_issues_returning_to_scope: returning,
            historical_exports: exports.len(),
        },
        json!({"outline":outline,"scenes":scenes,"exports":exports,"reviewScopes":issues}),
    ))
}
