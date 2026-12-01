//! 弧光、节点与关系阶段的版本推进，与调用方业务事务共同提交。
use super::*;
use crate::agent_access::domains::revision::bump_revision_from;
use crate::agent_access::{Principal, Source};
pub(super) fn ui_arc_actor() -> Principal {
    Principal::local(Source::Ui)
}
pub(super) fn check_arc_expected(current: Option<i64>, expected: Option<i64>) -> AppResult<()> {
    if let Some(expected) = expected {
        let current = current
            .ok_or_else(|| AppError::Validation("创建对象不接受 expectedRevision".into()))?;
        if expected != current {
            return Err(AppError::Conflict("对象已被修改，请重新读取后提交".into()));
        }
    }
    Ok(())
}
pub(super) fn bump_arc_version(
    conn: &Connection,
    kind: &str,
    id: &str,
    before: &str,
    after: &str,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<i64> {
    bump_revision_from(conn, kind, id, expected, actor, before, after, "")
}
pub(super) fn touch_arc_parent(
    conn: &Connection,
    project: &str,
    id: &str,
    actor: &Principal,
) -> AppResult<()> {
    let at: String = conn.query_row(
        "SELECT updated_at FROM novel_character_arcs WHERE project_id=?1 AND id=?2",
        params![project, id],
        |r| r.get(0),
    )?;
    bump_arc_version(conn, "novel.character_arc", id, &at, &at, None, actor)?;
    Ok(())
}
pub(super) fn touch_relation_parent(
    conn: &Connection,
    project: &str,
    id: &str,
    actor: &Principal,
) -> AppResult<()> {
    let at: String = conn.query_row(
        "SELECT updated_at FROM novel_character_relations WHERE project_id=?1 AND id=?2",
        params![project, id],
        |r| r.get(0),
    )?;
    bump_arc_version(conn, "novel.character_relation", id, &at, &at, None, actor)?;
    Ok(())
}
