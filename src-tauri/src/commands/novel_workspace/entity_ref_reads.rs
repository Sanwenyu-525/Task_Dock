//! 引用详情、完整章节快照与删除确认共用只读连接；不读取正文。
use super::*;
use crate::agent_access::{domains::idempotency::fingerprint, Principal};
use serde_json::{json, Value};

pub fn read_entity_ref_in_project(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<NovelEntityRef> {
    ensure_novel_project(conn, project, false)?;
    let id = id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("引用 ID 不能为空".into()));
    }
    conn.query_row(
        &format!("{REF_SELECT} WHERE r.project_id=?1 AND r.id=?2"),
        params![project, id],
        row_to_ref,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("引用不存在或已被删除".into()))
}
pub fn entity_ref_detail_in_conn(conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
    let mut value = json!(read_entity_ref_in_project(conn, project, id)?);
    value["revision"] = json!(entity_refs_revision_in_conn(conn, project)?);
    Ok(value)
}
pub fn entity_refs_snapshot_in_conn(
    conn: &Connection,
    project: &str,
    entity_type: Option<&str>,
    entity_id: Option<&str>,
    chapter: Option<&str>,
) -> AppResult<Value> {
    let refs = entity_ref_list_in_conn(conn, project, entity_type, entity_id, chapter)?;
    Ok(
        json!({"projectId":project,"refs":refs,"refsRevision":entity_refs_revision_in_conn(conn,project)?}),
    )
}
pub fn entity_ref_delete_impact_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<Value> {
    let target = entity_ref_detail_in_conn(conn, project, id)?;
    let mut value = json!({"projectId":project,"target":target,"impact":{"referencesDeleted":1,"charactersDeleted":0,"worldviewsDeleted":0,"chaptersDeleted":0}});
    value["previewHash"] = json!(fingerprint("novel.ref.delete", &value));
    Ok(value)
}
pub fn entity_ref_delete_checked_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    expected: Option<i64>,
    preview_hash: Option<&str>,
    actor: &Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project, true)?;
    check_entity_refs_expected(conn, project, expected)?;
    if let Some(hash) = preview_hash {
        let preview = entity_ref_delete_impact_in_conn(conn, project, id)?;
        if preview["previewHash"].as_str() != Some(hash) {
            return Err(AppError::Conflict(
                "出场引用或关联资料已变化，请重新预览并确认".into(),
            ));
        }
    }
    entity_ref_delete_in_conn(conn, project, id, expected, actor)
}

pub fn entity_ref_list_in_conn(
    conn: &Connection,
    project_id: &str,
    entity_type: Option<&str>,
    entity_id: Option<&str>,
    chapter_id: Option<&str>,
) -> AppResult<Vec<NovelEntityRef>> {
    ensure_novel_project(conn, project_id, false)?;
    // 只按章节筛选时也要校验章节归属：不能借他人章节 ID 读出本项目的「空列表」
    // 或（更糟）把他项目章节的引用当成自己的。
    let chapter_id = chapter_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if let Some(chapter_id) = &chapter_id {
        let owner = owner_of_chapter(conn, chapter_id)?;
        if owner != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
    }
    let (mut sql, mut values) = novel_ref_query(project_id, entity_type, entity_id)?;
    if let Some(cid) = &chapter_id {
        values.push(cid.clone());
        let idx = values.len();
        sql.push_str(&format!(" AND r.chapter_id = ?{idx}"));
    }
    // 章节内按「资料组 → 章节内顺序」排列；跨章节查询保持时间顺序。
    if chapter_id.is_some() {
        sql.push_str(" ORDER BY r.entity_type, r.sort_order, r.created_at, r.id");
    } else {
        sql.push_str(" ORDER BY r.created_at, r.id");
    }
    novel_list_rows(conn, &sql, &values, row_to_ref)
}
