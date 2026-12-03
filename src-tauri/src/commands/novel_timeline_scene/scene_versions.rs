//! 场景内容、排序、关联共用项目版本，避免旧章节快照覆盖并发写入。
use super::*;
use crate::agent_access::{
    domains::revision::{bump_revision_from, read_revision_snapshot},
    Principal,
};

pub fn scene_revision_in_conn(conn: &Connection, project: &str) -> AppResult<i64> {
    Ok(read_revision_snapshot(conn, "novel.scene", project, "")?.revision)
}
pub fn check_scene_expected(
    conn: &Connection,
    project: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    let actual = scene_revision_in_conn(conn, project)?;
    if expected.is_some_and(|v| v != actual) {
        return Err(AppError::Conflict(
            "场景、排序或关联已变化，请重新读取后确认".into(),
        ));
    }
    Ok(())
}
pub fn touch_scene(conn: &Connection, project: &str, actor: &Principal) -> AppResult<i64> {
    bump_revision_from(conn, "novel.scene", project, None, actor, "", "", "")
}
/// 章节/卷删除会级联场景，场景版本必须与删除同事务。
pub fn note_scene_parent_delete(
    conn: &Connection,
    project: &str,
    target: TimelineReferenceTarget<'_>,
    actor: &Principal,
) -> AppResult<()> {
    let (id, clause) = match target {
        TimelineReferenceTarget::Chapter(id) => (id, "chapter_id=?2"),
        TimelineReferenceTarget::Volume(id) => (
            id,
            "chapter_id IN(SELECT id FROM novel_chapters WHERE project_id=?1 AND volume_id=?2)",
        ),
        TimelineReferenceTarget::Scene(id) => (id, "id=?2"),
    };
    let affected: bool = conn.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM novel_scene_plans WHERE project_id=?1 AND ({clause}))"
        ),
        params![project, id],
        |r| r.get(0),
    )?;
    if affected {
        touch_scene(conn, project, actor)?;
    }
    Ok(())
}
