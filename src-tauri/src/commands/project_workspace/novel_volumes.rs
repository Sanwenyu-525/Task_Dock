//! 卷查询与保存的事务核心；UI/Agent 共用，上层负责权限和版本编排。
use super::{
    ensure_novel_project, next_volume_sort, now_iso, read_volume, row_to_volume,
    validate_sort_order, validate_text, NovelVolume, MAX_NOVEL_TITLE_CHARS,
};
use crate::{
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension};

pub fn novel_volume_list_impl(db: &Db, project_id: &str) -> AppResult<Vec<NovelVolume>> {
    db.with_read(|conn| Ok(novel_volume_list_page_in_conn(conn, project_id, u32::MAX, 0)?.0))
}

pub(crate) fn read_volume_in_project(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<NovelVolume> {
    let row = read_volume(conn, id)?;
    if row.project_id != project_id {
        return Err(AppError::NotFound("卷不存在或已被删除".into()));
    }
    Ok(row)
}

pub(crate) fn novel_volume_list_page_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<NovelVolume>, u32)> {
    ensure_novel_project(conn, project_id, false)?;
    let total: u32 = conn.query_row(
        "SELECT COUNT(*) FROM novel_volumes WHERE project_id=?1",
        [project_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, title, sort_order, created_at, updated_at
         FROM novel_volumes WHERE project_id = ?1 ORDER BY sort_order, created_at, id LIMIT ?2 OFFSET ?3",
    )?;
    let rows = stmt
        .query_map(
            params![project_id, i64::from(limit), i64::from(offset)],
            row_to_volume,
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok((rows, total))
}

pub fn novel_volume_save_impl(
    db: &Db,
    id: Option<String>,
    project_id: String,
    title: String,
    sort_order: Option<i64>,
) -> AppResult<NovelVolume> {
    db.with_transaction(|conn| {
        let before = id
            .as_deref()
            .filter(|v| !v.trim().is_empty())
            .map(|id| read_volume(conn, id.trim()))
            .transpose()?;
        let saved = novel_volume_save_in_conn(conn, id, project_id, title, sort_order)?;
        if let Some(before) = before {
            crate::agent_access::domains::revision::note_ui_write(
                conn,
                "novel.volume",
                &saved.id,
                &before.updated_at,
                &saved.updated_at,
            )?;
        }
        Ok(saved)
    })
}

pub(crate) fn novel_volume_save_in_conn(
    conn: &Connection,
    id: Option<String>,
    project_id: String,
    title: String,
    sort_order: Option<i64>,
) -> AppResult<NovelVolume> {
    let title = validate_text(&title, "卷标题", MAX_NOVEL_TITLE_CHARS, false)?;
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let id = id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    // 写入与回读同一事务：回读失败整体回滚，避免「已建卷却报错」导致调用方重试重复建卷。
    (|| {
        ensure_novel_project(conn, &project_id, true)?;
        let now = now_iso();
        let saved_id = match id {
            None => {
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => next_volume_sort(conn, &project_id)?,
                };
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_volumes
                     (id, project_id, title, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                    params![id, project_id, title, order, now],
                )?;
                id
            }
            Some(id) => {
                let existing: Option<(String, i64)> = conn
                    .query_row(
                        "SELECT project_id, sort_order FROM novel_volumes WHERE id = ?1",
                        params![id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;
                let Some((owner, current_order)) = existing else {
                    return Err(AppError::NotFound("卷不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("卷不属于当前项目".into()));
                }
                let order = match sort_order {
                    Some(value) => validate_sort_order(value)?,
                    None => current_order,
                };
                conn.execute(
                    "UPDATE novel_volumes
                     SET title = ?2, sort_order = ?3, updated_at = ?4
                     WHERE id = ?1 AND project_id = ?5",
                    params![id, title, order, now, project_id],
                )?;
                id
            }
        };
        read_volume(conn, &saved_id)
    })()
}
