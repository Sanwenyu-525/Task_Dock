//! 剧情线列表与节点关联共用一个项目级版本。
use super::*;
use crate::agent_access::{
    domains::revision::{bump_revision_from, read_revision_snapshot},
    Principal,
};

pub fn plotline_revision_in_conn(conn: &Connection, project: &str) -> AppResult<i64> {
    Ok(read_revision_snapshot(conn, "novel.plotlines", project, "")?.revision)
}
pub(super) fn check_plotline_expected(
    conn: &Connection,
    project: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    let actual = plotline_revision_in_conn(conn, project)?;
    if expected.is_some_and(|v| actual != v) {
        return Err(AppError::Conflict(
            "剧情线或节点关联已变化，请重新读取后确认".into(),
        ));
    }
    Ok(())
}
pub(super) fn touch_plotlines(
    conn: &Connection,
    project: &str,
    actor: &Principal,
) -> AppResult<i64> {
    bump_revision_from(conn, "novel.plotlines", project, None, actor, "", "", "")
}
