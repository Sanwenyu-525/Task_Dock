//! 引用内容与完整分组排序共享项目版本；旧IPC与CLI复用同一事务核心。
use super::*;
use crate::agent_access::{
    domains::revision::{bump_revision_from, read_revision_snapshot},
    Principal,
};

pub fn entity_refs_revision_in_conn(conn: &Connection, project: &str) -> AppResult<i64> {
    Ok(read_revision_snapshot(conn, "novel.entity_refs", project, "")?.revision)
}
pub fn check_entity_refs_expected(
    conn: &Connection,
    project: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    let revision = entity_refs_revision_in_conn(conn, project)?;
    if expected.is_some_and(|value| value != revision) {
        return Err(AppError::Conflict(
            "章节出场引用或排序已变化，请重新读取后确认".into(),
        ));
    }
    Ok(())
}
pub fn touch_entity_refs(conn: &Connection, project: &str, actor: &Principal) -> AppResult<i64> {
    bump_revision_from(conn, "novel.entity_refs", project, None, actor, "", "", "")
}
pub enum EntityRefReferenceTarget<'a> {
    Chapter(&'a str),
    Volume(&'a str),
    Character(&'a str),
    Worldview(&'a str),
}
pub fn note_entity_refs_reference_delete(
    conn: &Connection,
    project: &str,
    target: EntityRefReferenceTarget<'_>,
    actor: &Principal,
) -> AppResult<()> {
    let (id, clause) = match target {
        EntityRefReferenceTarget::Chapter(id) => (id, "chapter_id=?2"),
        EntityRefReferenceTarget::Volume(id) => (
            id,
            "chapter_id IN(SELECT id FROM novel_chapters WHERE project_id=?1 AND volume_id=?2)",
        ),
        EntityRefReferenceTarget::Character(id) => (id, "entity_type='character' AND entity_id=?2"),
        EntityRefReferenceTarget::Worldview(id) => (id, "entity_type='worldview' AND entity_id=?2"),
    };
    let affected: bool = conn.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM novel_entity_refs WHERE project_id=?1 AND ({clause}))"
        ),
        params![project, id],
        |r| r.get(0),
    )?;
    if affected {
        touch_entity_refs(conn, project, actor)?;
    }
    Ok(())
}
#[allow(clippy::too_many_arguments)]
pub fn entity_ref_add_in_conn(
    conn: &Connection,
    project_id: String,
    entity_type: String,
    entity_id: String,
    chapter_id: String,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<NovelEntityRef> {
    let project = project_id.trim().to_string();
    ensure_novel_project(conn, &project, true)?;
    check_entity_refs_expected(conn, &project, expected)?;
    let mut saved = entity_ref_add_data_in_conn(
        conn,
        project_id,
        entity_type,
        entity_id,
        chapter_id,
        note,
        appearance_type,
        sort_order,
    )?;
    saved.revision = touch_entity_refs(conn, &project, actor)?;
    Ok(saved)
}
#[allow(clippy::too_many_arguments)]
pub fn entity_ref_update_in_conn(
    conn: &Connection,
    id: &str,
    project: &str,
    note: Option<String>,
    appearance_type: Option<String>,
    sort_order: Option<i64>,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<NovelEntityRef> {
    let project = project.trim();
    ensure_novel_project(conn, project, true)?;
    check_entity_refs_expected(conn, project, expected)?;
    let mut saved =
        entity_ref_update_data_in_conn(conn, id, project, note, appearance_type, sort_order)?;
    saved.revision = touch_entity_refs(conn, project, actor)?;
    Ok(saved)
}
pub fn entity_ref_delete_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project, true)?;
    check_entity_refs_expected(conn, project, expected)?;
    if ref_scope(conn, id)?.0 != project {
        return Err(AppError::Validation("引用不属于当前项目".into()));
    }
    entity_ref_delete_data_in_conn(conn, id)?;
    touch_entity_refs(conn, project, actor)?;
    Ok(())
}
#[allow(clippy::too_many_arguments)]
pub fn entity_ref_reorder_in_conn(
    conn: &Connection,
    project: &str,
    chapter: &str,
    entity_type: &str,
    entity_kind: Option<&str>,
    ids: &[String],
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<Vec<NovelEntityRef>> {
    let project = project.trim();
    ensure_novel_project(conn, project, true)?;
    check_entity_refs_expected(conn, project, expected)?;
    let mut saved =
        entity_ref_reorder_data_in_conn(conn, project, chapter, entity_type, entity_kind, ids)?;
    let revision = touch_entity_refs(conn, project, actor)?;
    for row in &mut saved {
        row.revision = revision;
    }
    Ok(saved)
}
