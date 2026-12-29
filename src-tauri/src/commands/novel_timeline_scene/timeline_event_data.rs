//! 原业务连接内核心，调用方负责同事务版本与响应。
use super::*;

pub fn timeline_event_save_data_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    draft: NovelTimelineEventDraft,
) -> AppResult<NovelTimelineEvent> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let id = strict_timeline_id(id)?;
    let saved_id = (|| -> AppResult<String> {
        ensure_novel_project(conn, &project_id, true)?;
        if let Some(existing) = id.as_deref() {
            ensure_timeline_event(conn, &project_id, existing)?;
        }
        let (
            title,
            summary,
            time_kind,
            start_value,
            end_value,
            time_precision,
            calendar_ref,
            anchor,
            relative_offset,
            location,
            status,
        ) = validate_event_draft(conn, &project_id, id.as_deref(), &draft)?;
        let now = now_iso();
        if let Some(existing) = id {
            let changed = conn.execute(
                "UPDATE novel_timeline_events SET title = ?1, summary = ?2, time_kind = ?3,
                    start_value = ?4, end_value = ?5, time_precision = ?6, calendar_ref = ?7,
                    relative_anchor_event_id = ?8, relative_offset = ?9, location_id = ?10,
                    status = ?11, updated_at = ?12
                 WHERE id = ?13 AND project_id = ?14",
                params![
                    title,
                    summary,
                    time_kind,
                    start_value,
                    end_value,
                    time_precision,
                    calendar_ref,
                    anchor,
                    relative_offset,
                    location,
                    status,
                    now,
                    existing,
                    project_id
                ],
            )?;
            if changed == 0 {
                return Err(AppError::NotFound("时间线事件不存在".into()));
            }
            Ok(existing)
        } else {
            let new_id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO novel_timeline_events
                    (id, project_id, title, summary, time_kind, start_value, end_value,
                     time_precision, calendar_ref, relative_anchor_event_id, relative_offset,
                     location_id, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
                params![
                    new_id,
                    project_id,
                    title,
                    summary,
                    time_kind,
                    start_value,
                    end_value,
                    time_precision,
                    calendar_ref,
                    anchor,
                    relative_offset,
                    location,
                    status,
                    now
                ],
            )?;
            Ok(new_id)
        }
    })();
    let saved_id = saved_id?;
    read_event(conn, &project_id, &saved_id)
}

pub fn timeline_event_delete_data_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
) -> AppResult<()> {
    let project_id = project_id.trim();
    let id = id.trim();

    ensure_novel_project(conn, project_id, true)?;
    ensure_timeline_event(conn, project_id, id)?;
    let dependents: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_timeline_events
             WHERE project_id = ?1 AND relative_anchor_event_id = ?2",
        params![project_id, id],
        |r| r.get(0),
    )?;
    if dependents > 0 {
        return Err(AppError::Validation(format!(
            "仍有 {dependents} 个相对时间事件以它为锚点；请先改锚点，不能直接删除"
        )));
    }
    conn.execute(
        "DELETE FROM novel_timeline_events WHERE id = ?1 AND project_id = ?2",
        params![id, project_id],
    )?;
    Ok(())
}

pub fn timeline_event_links_set_data_in_conn(
    conn: &Connection,
    project_id: &str,
    event_id: &str,
    links: Vec<NovelEventLinkDraft>,
) -> AppResult<Vec<NovelEventLink>> {
    let project_id = project_id.trim().to_string();
    let event_id = event_id.trim().to_string();
    if links.len() > MAX_LINKS {
        return Err(AppError::Validation(format!(
            "单个事件最多关联 {MAX_LINKS} 个对象"
        )));
    }

    ensure_novel_project(conn, &project_id, true)?;
    ensure_timeline_event(conn, &project_id, &event_id)?;
    let mut normalized = HashMap::new();
    for draft in links {
        let entity_type =
            validate_enum(&draft.entity_type, "关联对象类型", EVENT_LINK_ENTITY_TYPES)?;
        let entity_id = validate_text(&draft.entity_id, "关联对象", 120, false)?;
        match entity_type.as_str() {
            "character" => ensure_character(conn, &project_id, &entity_id)?,
            "worldview" => {
                ensure_worldview(conn, &project_id, &entity_id)?;
                // worldview 保持通用关联：地点/势力/物品/能力/历史事件均可挂到事件上。
                // 仅当 role 经 trim 后精确等于 "worldview_history"（大小写敏感，不做
                // 大小写归一，因此 "WORLDVIEW_HISTORY" 等变体不命中本规则）时，才要求
                // 目标 kind='event'；其余 role（空串、其它字面量及历史旧值）一律按通用
                // 规则放行，本轮不新增禁止项。
                if draft.role.trim() == "worldview_history" {
                    ensure_worldview_history_event(conn, &project_id, &entity_id)?;
                }
            }
            "plotline" => ensure_plotline(conn, &project_id, &entity_id)?,
            "outline_node" => ensure_outline_node(conn, &project_id, &entity_id)?,
            _ => unreachable!(),
        }
        let role = validate_text(&draft.role, "关联角色", MAX_SHORT_CHARS, true)?;
        let note = validate_text(&draft.note, "关联备注", MAX_NOTE_CHARS, true)?;
        let fields = (role, note);
        match normalized.entry((entity_type, entity_id)) {
            std::collections::hash_map::Entry::Vacant(entry) => {
                entry.insert(fields);
            }
            std::collections::hash_map::Entry::Occupied(entry) => {
                if entry.get() != &fields {
                    return Err(AppError::Validation(
                        "同一关联对象存在不同角色或备注，请合并后再保存".into(),
                    ));
                }
            }
        }
    }
    // Keep the identity and creation timestamp of retained links. Only remove
    // keys the caller explicitly removed, rather than deleting and recreating
    // the entire set on every note edit.
    let existing = conn.prepare(
        "SELECT entity_type,entity_id FROM novel_timeline_event_links WHERE project_id=?1 AND event_id=?2",
    )?.query_map(params![project_id, event_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?.collect::<rusqlite::Result<Vec<_>>>()?;
    for key in existing {
        if !normalized.contains_key(&key) {
            conn.execute(
                "DELETE FROM novel_timeline_event_links WHERE project_id=?1 AND event_id=?2 AND entity_type=?3 AND entity_id=?4",
                params![project_id, event_id, key.0, key.1],
            )?;
        }
    }
    let now = now_iso();
    for ((entity_type, entity_id), (role, note)) in normalized {
        conn.execute(
            "INSERT INTO novel_timeline_event_links
                    (id, project_id, event_id, entity_type, entity_id, role, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(project_id,event_id,entity_type,entity_id) DO UPDATE
                    SET role=excluded.role,note=excluded.note
                 WHERE novel_timeline_event_links.role<>excluded.role OR novel_timeline_event_links.note<>excluded.note",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                event_id,
                entity_type,
                entity_id,
                role,
                note,
                now
            ],
        )?;
    }
    let mut stmt = conn.prepare(
        "SELECT id, project_id, event_id, entity_type, entity_id, role, note, created_at
             FROM novel_timeline_event_links WHERE project_id = ?1 AND event_id = ?2
             ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map(params![project_id, event_id], |r| {
        Ok(NovelEventLink {
            id: r.get(0)?,
            project_id: r.get(1)?,
            event_id: r.get(2)?,
            entity_type: r.get(3)?,
            entity_id: r.get(4)?,
            role: r.get(5)?,
            note: r.get(6)?,
            created_at: r.get(7)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}
