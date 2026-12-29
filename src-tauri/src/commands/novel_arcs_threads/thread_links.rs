//! 关联列表整体替换，与伏笔/线索共用聚合版本。
use super::*;
use crate::agent_access::{Principal, Source};
pub fn story_thread_links_set_impl(
    db: &Db,
    project: &str,
    id: &str,
    links: Vec<NovelStoryThreadLinkDraft>,
) -> AppResult<Vec<NovelStoryThreadLink>> {
    story_thread_links_set_checked_impl(db, project, id, links, None)
}
pub fn story_thread_links_set_checked_impl(
    db: &Db,
    project: &str,
    id: &str,
    links: Vec<NovelStoryThreadLinkDraft>,
    expected: Option<i64>,
) -> AppResult<Vec<NovelStoryThreadLink>> {
    db.with_transaction(|conn| {
        story_thread_links_set_in_conn(
            conn,
            project,
            id,
            links,
            expected,
            &Principal::local(Source::Ui),
        )
    })
}
pub fn story_thread_links_set_in_conn(
    conn: &Connection,
    project_id: &str,
    thread_id: &str,
    links: Vec<NovelStoryThreadLinkDraft>,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<Vec<NovelStoryThreadLink>> {
    if links.len() > MAX_LINKS_PER_THREAD as usize {
        return Err(AppError::Validation(format!(
            "每条伏笔/线索最多关联 {MAX_LINKS_PER_THREAD} 个对象"
        )));
    }
    let mut normalized: Vec<(String, String, String, String)> = Vec::new();
    let mut seen = HashMap::new();
    for link in links {
        let role = validate_enum(&link.role, "关联角色", THREAD_LINK_ROLES)?;
        let target_type = validate_enum(&link.target_type, "关联对象类型", THREAD_TARGET_TYPES)?;
        let target_id = validate_text(&link.target_id, "关联对象", MAX_TITLE, false)?;
        let note = validate_text(&link.note, "关联备注", MAX_REASON, true)?;
        if !thread_target_allowed(&role, &target_type) {
            return Err(AppError::Validation(format!(
                "关联角色 {role} 不能关联 {target_type}"
            )));
        }
        let key = (role.clone(), target_type.clone(), target_id.clone());
        if let Some(previous) = seen.get(&key) {
            if previous != &note {
                return Err(AppError::Validation("同一关联存在不同备注，请合并后再保存".into()));
            }
            continue;
        }
        seen.insert(key, note.clone());
        normalized.push((role, target_type, target_id, note));
    }

    ensure_novel_project(conn, project_id, true)?;
    let before = read_thread(conn, project_id, thread_id)?;
    check_thread_expected(Some(before.revision), expected_revision)?;
    {
        ensure_novel_project(conn, project_id, true)?;
        let owner: Option<String> = conn
            .query_row(
                "SELECT project_id FROM novel_story_threads WHERE id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(owner) = owner else {
            return Err(AppError::NotFound("伏笔/线索条目不存在或已被删除".into()));
        };
        if owner != project_id {
            return Err(AppError::Validation("伏笔/线索条目不属于当前项目".into()));
        }
        let existing = conn
            .prepare(
                "SELECT id, role, target_type, target_id, note FROM novel_story_thread_links
                 WHERE project_id = ?1 AND thread_id = ?2",
            )?
            .query_map(params![project_id, thread_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?),
                    row.get::<_, String>(4)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let original = existing.iter().map(|(_, key, note)| (key.clone(), note.clone())).collect::<HashMap<_, _>>();
        for (role, target_type, target_id, note) in &normalized {
            // Deleting a target intentionally leaves a weak historical row. An
            // exact echo of that authorized, same-thread row is preservation,
            // not a new link. New links or changed notes still require an active
            // valid target and cannot rebind missing or foreign evidence.
            if original.get(&(role.clone(), target_type.clone(), target_id.clone())) == Some(note) {
                continue;
            }
            match target_type.as_str() {
                "chapter" => ensure_chapter(conn, project_id, target_id)?,
                "scene" => ensure_scene(conn, project_id, target_id, None)?,
                "character" => ensure_character(conn, project_id, target_id)?,
                "plotline" => ensure_plotline(conn, project_id, target_id)?,
                "timeline_event" => ensure_timeline_event(conn, project_id, target_id)?,
                _ => {
                    return Err(AppError::Validation("未知的关联对象类型".into()));
                }
            }
        }
        // 同一逻辑关联保留身份和创建时间，连续性证据仍能按原 ID 定位。
        for (id, key, _) in existing {
            if !seen.contains_key(&key) {
                conn.execute(
                    "DELETE FROM novel_story_thread_links
                     WHERE project_id = ?1 AND thread_id = ?2 AND id = ?3",
                    params![project_id, thread_id, id],
                )?;
            }
        }
        let now = now_iso();
        for (role, target_type, target_id, note) in &normalized {
            conn.execute(
                "INSERT INTO novel_story_thread_links
                 (id, project_id, thread_id, role, target_type, target_id, note, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(project_id, thread_id, role, target_type, target_id)
                 DO UPDATE SET note = excluded.note WHERE novel_story_thread_links.note<>excluded.note",
                params![
                    uuid::Uuid::new_v4().to_string(),
                    project_id,
                    thread_id,
                    role,
                    target_type,
                    target_id,
                    note,
                    now
                ],
            )?;
        }
    }
    let now = now_iso();
    conn.execute(
        "UPDATE novel_story_threads SET updated_at=?1 WHERE project_id=?2 AND id=?3",
        params![now, project_id, thread_id],
    )?;
    note_thread_write(
        conn,
        thread_id,
        &before.updated_at,
        &now,
        expected_revision,
        actor,
    )?;
    let maps = load_target_maps(conn, project_id)?;
    read_thread_links(conn, project_id, &maps, Some(thread_id))
}

#[cfg(test)]
mod tests;
