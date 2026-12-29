//! 关系阶段的连接内业务；切换当前阶段同步更新受影响阶段和父关系版本。
use super::*;
pub fn relation_stage_save_impl(
    db: &Db,
    project_id: &str,
    relation_id: &str,
    id: Option<String>,
    draft: NovelRelationStageDraft,
) -> AppResult<NovelRelationStage> {
    relation_stage_save_checked_impl(db, project_id, relation_id, id, draft, None)
}
pub fn relation_stage_save_checked_impl(
    db: &Db,
    project_id: &str,
    relation_id: &str,
    id: Option<String>,
    draft: NovelRelationStageDraft,
    expected_revision: Option<i64>,
) -> AppResult<NovelRelationStage> {
    db.with_transaction(|conn| {
        relation_stage_save_in_conn(
            conn,
            project_id,
            relation_id,
            id,
            draft,
            expected_revision,
            &ui_arc_actor(),
        )
    })
}
pub fn relation_stage_save_in_conn(
    conn: &Connection,
    project_id: &str,
    relation_id: &str,
    id: Option<String>,
    draft: NovelRelationStageDraft,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelRelationStage> {
    let label = validate_text(&draft.label, "阶段名称", MAX_TITLE, false)?;
    let relation_type = validate_enum(&draft.relation_type, "阶段关系类型", RELATION_TYPES)?;
    let change_reason = validate_text(&draft.change_reason, "变化原因", MAX_REASON, true)?;
    let chapter_id = normalize_optional_id(draft.chapter_id);
    let scene_id = normalize_optional_id(draft.scene_id);
    let start_event_id = normalize_optional_id(draft.start_event_id);
    let end_event_id = normalize_optional_id(draft.end_event_id);
    let effective_from = validate_text(&draft.effective_from, "有效起点", MAX_SHORT, true)?;
    let effective_to = validate_text(&draft.effective_to, "有效终点", MAX_SHORT, true)?;
    let sort_order = validate_sort_order(draft.sort_order, "阶段顺序")?;
    let id = normalize_optional_id(id);
    ensure_novel_project(conn, project_id, true)?;
    let before = id
        .as_deref()
        .map(|id| read_relation_stage(conn, project_id, id))
        .transpose()?;
    check_arc_expected(before.as_ref().map(|row| row.revision), expected_revision)?;
    let demoted = if draft.is_current {
        read_relation_stages(conn, project_id)?
            .into_iter()
            .filter(|row| {
                row.relation_id == relation_id
                    && row.is_current
                    && id.as_deref() != Some(row.id.as_str())
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };

    let saved_id = {
        ensure_novel_project(conn, project_id, true)?;
        ensure_relation(conn, project_id, relation_id)?;
        if let Some(chapter_id) = chapter_id.as_deref() {
            ensure_chapter(conn, project_id, chapter_id)?;
        }
        if let Some(scene_id) = scene_id.as_deref() {
            ensure_scene(conn, project_id, scene_id, chapter_id.as_deref())?;
        }
        if let Some(event_id) = start_event_id.as_deref() {
            ensure_timeline_event(conn, project_id, event_id)?;
        }
        if let Some(event_id) = end_event_id.as_deref() {
            ensure_timeline_event(conn, project_id, event_id)?;
        }
        let now = now_iso();
        match id {
            None => {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_relation_stages
                     WHERE project_id = ?1 AND relation_id = ?2",
                    params![project_id, relation_id],
                    |r| r.get(0),
                )?;
                if count >= MAX_STAGES_PER_RELATION {
                    return Err(AppError::Conflict(format!(
                        "每条人物关系最多登记 {MAX_STAGES_PER_RELATION} 个阶段"
                    )));
                }
                if draft.is_current {
                    conn.execute(
                        "UPDATE novel_relation_stages SET is_current = 0, updated_at = ?3
                         WHERE project_id = ?1 AND relation_id = ?2 AND is_current = 1",
                        params![project_id, relation_id, now],
                    )?;
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_relation_stages
                     (id, project_id, relation_id, label, relation_type, change_reason,
                      chapter_id, scene_id, start_event_id, end_event_id,
                      effective_from, effective_to, is_current, sort_order,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
                    params![
                        new_id,
                        project_id,
                        relation_id,
                        label,
                        relation_type,
                        change_reason,
                        chapter_id,
                        scene_id,
                        start_event_id,
                        end_event_id,
                        effective_from,
                        effective_to,
                        if draft.is_current { 1 } else { 0 },
                        sort_order,
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let row: Option<(String, String)> = conn
                    .query_row(
                        "SELECT project_id, relation_id FROM novel_relation_stages WHERE id = ?1",
                        params![id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((owner, existing_relation)) = row else {
                    return Err(AppError::NotFound("关系阶段不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("关系阶段不属于当前项目".into()));
                }
                if existing_relation != relation_id {
                    return Err(AppError::Validation("关系阶段不能改挂到其他关系".into()));
                }
                if draft.is_current {
                    conn.execute(
                        "UPDATE novel_relation_stages SET is_current = 0, updated_at = ?4
                         WHERE project_id = ?1 AND relation_id = ?2
                           AND is_current = 1 AND id <> ?3",
                        params![project_id, relation_id, id, now],
                    )?;
                }
                let changed = conn.execute(
                    "UPDATE novel_relation_stages
                     SET label = ?2, relation_type = ?3, change_reason = ?4,
                         chapter_id = ?5, scene_id = ?6, start_event_id = ?7,
                         end_event_id = ?8, effective_from = ?9, effective_to = ?10,
                         is_current = ?11, sort_order = ?12, updated_at = ?13
                     WHERE id = ?1 AND project_id = ?14",
                    params![
                        id,
                        label,
                        relation_type,
                        change_reason,
                        chapter_id,
                        scene_id,
                        start_event_id,
                        end_event_id,
                        effective_from,
                        effective_to,
                        if draft.is_current { 1 } else { 0 },
                        sort_order,
                        now,
                        project_id
                    ],
                )?;
                if changed == 0 {
                    return Err(AppError::NotFound("关系阶段不存在或已被删除".into()));
                }
                Ok::<String, AppError>(id)
            }
        }
    }?;
    let saved = read_relation_stage(conn, project_id, &saved_id)?;
    bump_arc_version(
        conn,
        "novel.relation_stage",
        &saved.id,
        before.as_ref().map_or("", |row| row.updated_at.as_str()),
        &saved.updated_at,
        expected_revision,
        actor,
    )?;
    for row in demoted {
        bump_arc_version(
            conn,
            "novel.relation_stage",
            &row.id,
            &row.updated_at,
            &saved.updated_at,
            None,
            actor,
        )?;
    }
    touch_relation_parent(
        conn,
        project_id,
        relation_id,
        saved.is_current.then_some(saved.relation_type.as_str()),
        actor,
    )?;
    read_relation_stage(conn, project_id, &saved_id)
}

pub fn relation_stage_delete_impl(db: &Db, project_id: &str, id: &str) -> AppResult<()> {
    relation_stage_delete_checked_impl(db, project_id, id, None)
}
pub fn relation_stage_delete_checked_impl(
    db: &Db,
    project_id: &str,
    id: &str,
    expected_revision: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        relation_stage_delete_in_conn(conn, project_id, id, expected_revision, &ui_arc_actor())
    })
}
pub fn relation_stage_delete_in_conn(
    conn: &Connection,
    project_id: &str,
    id: &str,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project_id, true)?;
    let before = read_relation_stage(conn, project_id, id)?;
    check_arc_expected(Some(before.revision), expected_revision)?;
    conn.execute(
        "DELETE FROM novel_relation_stages WHERE id=?1 AND project_id=?2",
        params![id, project_id],
    )?;
    bump_arc_version(
        conn,
        "novel.relation_stage",
        id,
        &before.updated_at,
        "",
        expected_revision,
        actor,
    )?;
    touch_relation_parent(conn, project_id, &before.relation_id, None, actor)?;
    Ok(())
}

#[cfg(test)]
mod tests;
