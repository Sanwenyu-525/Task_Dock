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
    current_type: Option<&str>,
    actor: &Principal,
) -> AppResult<()> {
    let (at, relation_type): (String, String) = conn.query_row(
        "SELECT updated_at, relation_type FROM novel_character_relations WHERE project_id=?1 AND id=?2",
        params![project, id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut after = at.clone();
    if let Some(current_type) = current_type.filter(|value| *value != relation_type) {
        let duplicate: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_character_relations other
             JOIN novel_character_relations parent ON parent.id=?2 AND parent.project_id=?1
             WHERE other.project_id=?1 AND other.id<>?2
               AND other.from_character_id=parent.from_character_id
               AND other.to_character_id=parent.to_character_id AND other.relation_type=?3)",
            params![project, id, current_type],
            |row| row.get(0),
        )?;
        if duplicate {
            return Err(AppError::Conflict(
                "该方向已存在同类型人物关系，请先整理关系后再设为当前阶段".into(),
            ));
        }
        after = now_iso();
        conn.execute(
            "UPDATE novel_character_relations SET relation_type=?3, updated_at=?4
             WHERE project_id=?1 AND id=?2",
            params![project, id, current_type, after],
        )?;
    }
    // 取消或删除当前阶段只结束当前标记，保留最后确认的关系类型；历史不自动回滚。
    bump_arc_version(
        conn,
        "novel.character_relation",
        id,
        &at,
        &after,
        None,
        actor,
    )?;
    Ok(())
}
