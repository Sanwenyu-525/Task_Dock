//! 原业务连接内核心，调用方负责同事务版本与响应。
use super::*;

pub fn timeline_relation_save_data_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    draft: NovelTimelineRelationDraft,
) -> AppResult<NovelTimelineRelation> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let id = strict_timeline_id(id)?;

    ensure_novel_project(conn, &project_id, true)?;
    let from_event_id = draft.from_event_id.trim().to_string();
    let to_event_id = draft.to_event_id.trim().to_string();
    if from_event_id.is_empty() || to_event_id.is_empty() {
        return Err(AppError::Validation("关系两端事件不能为空".into()));
    }
    if from_event_id == to_event_id {
        return Err(AppError::Validation("事件不能与自己建立关系".into()));
    }
    ensure_timeline_event(conn, &project_id, &from_event_id)?;
    ensure_timeline_event(conn, &project_id, &to_event_id)?;
    let relation_type = validate_enum(&draft.relation_type, "关系类型", RELATION_TYPES)?;
    let note = validate_text(&draft.note, "关系备注", MAX_NOTE_CHARS, true)?;
    let duplicate: bool = conn.query_row(
        "SELECT EXISTS(
                SELECT 1 FROM novel_timeline_event_relations
                WHERE project_id = ?1 AND from_event_id = ?2 AND to_event_id = ?3
                  AND relation_type = ?4 AND id <> ?5
             )",
        params![
            project_id,
            from_event_id,
            to_event_id,
            relation_type,
            id.clone().unwrap_or_default()
        ],
        |r| r.get(0),
    )?;
    if duplicate {
        return Err(AppError::Validation("相同事件关系已存在".into()));
    }
    if draft.hard_constraint {
        ensure_relation_update_no_cycle(
            conn,
            &project_id,
            id.as_deref(),
            &from_event_id,
            &to_event_id,
            &relation_type,
        )?;
    }
    let now = now_iso();
    let saved_id = if let Some(existing) = id {
        let changed = conn.execute(
            "UPDATE novel_timeline_event_relations
                 SET from_event_id = ?1, to_event_id = ?2, relation_type = ?3,
                     hard_constraint = ?4, note = ?5, updated_at = ?6
                 WHERE id = ?7 AND project_id = ?8",
            params![
                from_event_id,
                to_event_id,
                relation_type,
                if draft.hard_constraint { 1 } else { 0 },
                note,
                now,
                existing,
                project_id
            ],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound("事件关系不存在".into()));
        }
        existing
    } else {
        let new_id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO novel_timeline_event_relations
                    (id, project_id, from_event_id, to_event_id, relation_type,
                     hard_constraint, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![
                new_id,
                project_id,
                from_event_id,
                to_event_id,
                relation_type,
                if draft.hard_constraint { 1 } else { 0 },
                note,
                now
            ],
        )?;
        new_id
    };
    conn.query_row(
        "SELECT id, project_id, from_event_id, to_event_id, relation_type,
                    hard_constraint, note, created_at, updated_at
             FROM novel_timeline_event_relations WHERE id = ?1",
        params![saved_id],
        |r| {
            Ok(NovelTimelineRelation {
                id: r.get(0)?,
                project_id: r.get(1)?,
                from_event_id: r.get(2)?,
                to_event_id: r.get(3)?,
                relation_type: r.get(4)?,
                hard_constraint: r.get::<_, i64>(5)? != 0,
                note: r.get(6)?,
                created_at: r.get(7)?,
                updated_at: r.get(8)?,
            })
        },
    )
    .map_err(AppError::from)
}

pub fn timeline_relation_delete_data_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<()> {
    let project_id = project_id.trim();
    let id = id.trim();

    ensure_novel_project(conn, project_id, true)?;
    let changed = conn.execute(
        "DELETE FROM novel_timeline_event_relations WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("事件关系不存在".into()));
    }
    Ok(())
}
