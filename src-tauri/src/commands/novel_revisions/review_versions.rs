//! 审校问题与轮次分别校验版本，问题变更推进所属轮次的聚合版本。
use super::*;
use crate::agent_access::Principal;

pub fn review_resource_version(
    conn: &Connection,
    kind: &str,
    id: &str,
    updated: &str,
) -> AppResult<i64> {
    Ok(
        crate::agent_access::domains::revision::read_revision_snapshot(conn, kind, id, updated)?
            .revision,
    )
}
pub fn check_review_expected(actual: Option<i64>, expected: Option<i64>) -> AppResult<()> {
    if let Some(expected) = expected {
        let actual =
            actual.ok_or_else(|| AppError::Validation("新建审校记录不能携带已有版本".into()))?;
        if actual != expected {
            return Err(AppError::Conflict(
                "审校记录已变化，请重新读取后确认".into(),
            ));
        }
    }
    Ok(())
}
pub fn note_review_write(
    conn: &Connection,
    kind: &str,
    id: &str,
    before: &str,
    after: &str,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<i64> {
    crate::agent_access::domains::revision::bump_revision_from(
        conn, kind, id, expected, actor, before, after, "",
    )
}
pub fn touch_review_round(
    conn: &Connection,
    project: &str,
    id: &str,
    actor: &Principal,
) -> AppResult<i64> {
    let at: String = conn.query_row(
        "SELECT updated_at FROM novel_review_rounds WHERE project_id=?1 AND id=?2",
        params![project, id],
        |row| row.get(0),
    )?;
    note_review_write(conn, "novel.review_round", id, &at, &at, None, actor)
}
