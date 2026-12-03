//! 旧桌面入口保留兼容参数；新表单传入编辑基线版本与删除预览。
use super::*;
use crate::agent_access::{
    domains::{policy::read_snapshot, revision::read_revision_snapshot},
    Principal, Source,
};

pub(super) fn check_entity_save_expected(
    conn: &Connection,
    kind: &str,
    id: Option<&str>,
    at: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    let revision = if let Some(id) = id.map(str::trim).filter(|v| !v.is_empty()) {
        read_revision_snapshot(conn, kind, id, at)?.revision
    } else {
        0
    };
    if expected.is_some_and(|v| v != revision) {
        return Err(AppError::Conflict(
            "人物或设定已变化，请重新读取后再保存；当前草稿仍保留".into(),
        ));
    }
    Ok(())
}
pub fn entity_delete_checked_impl(
    db: &Db,
    kind: NovelEntityKind,
    id: &str,
    expected: Option<i64>,
    hash: Option<&str>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        let project = match kind {
            NovelEntityKind::Character => owner_of_character(conn, id)?,
            NovelEntityKind::Worldview => owner_of_worldview(conn, id)?,
        };
        entity_delete_in_conn(
            conn,
            &project,
            kind,
            id,
            expected,
            hash,
            &Principal::local(Source::Ui),
        )
        .map(|_| ())
    })
}
pub fn entity_delete_preview_impl(
    db: &Db,
    project: &str,
    kind: &str,
    id: &str,
) -> AppResult<serde_json::Value> {
    let kind = NovelEntityKind::from_cli(kind)
        .ok_or_else(|| AppError::Validation("人物或设定类型无效".into()))?;
    read_snapshot(db, |conn| {
        entity_delete_impact_in_conn(conn, project, kind, id)
    })
}
