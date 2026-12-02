//! 大纲节点、顺序和节点关联共用项目级版本。
use super::*;
use crate::agent_access::{
    domains::revision::{bump_revision_from, read_revision_snapshot},
    Principal,
};

pub fn outline_revision_in_conn(conn: &Connection, project: &str) -> AppResult<i64> {
    Ok(read_revision_snapshot(conn, "novel.outline", project, "")?.revision)
}
pub(super) fn check_outline_expected(
    conn: &Connection,
    project: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    let actual = outline_revision_in_conn(conn, project)?;
    if expected.is_some_and(|v| v != actual) {
        return Err(AppError::Conflict(
            "大纲节点、顺序或关联已变化，请重新读取后确认".into(),
        ));
    }
    Ok(())
}
pub(super) fn touch_outline(conn: &Connection, project: &str, actor: &Principal) -> AppResult<i64> {
    bump_revision_from(conn, "novel.outline", project, None, actor, "", "", "")
}
pub(super) fn normalize_outline_ref(value: Option<String>) -> AppResult<Option<String>> {
    value
        .map(|value| {
            let id = value.trim();
            if id.is_empty() {
                Err(AppError::Validation(
                    "引用ID不能为空；无引用请传null".into(),
                ))
            } else {
                Ok(id.to_string())
            }
        })
        .transpose()
}
pub enum OutlineReferenceTarget<'a> {
    Chapter(&'a str),
    Volume(&'a str),
}
/// FK置空也推进版本；调用方的删除事务失败时一并回滚。
pub fn note_outline_reference_delete(
    conn: &Connection,
    project: &str,
    target: OutlineReferenceTarget<'_>,
    actor: &Principal,
) -> AppResult<()> {
    let (sql,id)=match target {
        OutlineReferenceTarget::Chapter(id)=>("SELECT EXISTS(SELECT 1 FROM novel_outline_nodes WHERE project_id=?1 AND target_chapter_id=?2)",id),
        OutlineReferenceTarget::Volume(id)=>("SELECT EXISTS(SELECT 1 FROM novel_outline_nodes n JOIN novel_chapters c ON c.id=n.target_chapter_id AND c.project_id=n.project_id WHERE n.project_id=?1 AND c.volume_id=?2)",id),
    };
    let affected: bool = conn.query_row(sql, params![project, id], |r| r.get(0))?;
    if affected {
        touch_outline(conn, project, actor)?;
    }
    Ok(())
}
