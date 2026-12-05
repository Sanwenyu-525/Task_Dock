//! 伏笔/线索正文、状态历史和资源版本同事务提交。
use super::*;
use crate::agent_access::{Principal, Source};
pub fn check_thread_expected(current: Option<i64>, expected: Option<i64>) -> AppResult<()> {
    if let Some(expected) = expected {
        let current =
            current.ok_or_else(|| AppError::Validation("创建条目不能携带已有版本".into()))?;
        if expected != current {
            return Err(AppError::Conflict(
                "伏笔/线索已变化，请重新读取后确认".into(),
            ));
        }
    }
    Ok(())
}
pub fn note_thread_write(
    conn: &Connection,
    id: &str,
    before: &str,
    after: &str,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<i64> {
    crate::agent_access::domains::revision::bump_revision_from(
        conn,
        "novel.story_thread",
        id,
        expected,
        actor,
        before,
        after,
        "",
    )
}
pub fn story_thread_save_impl(
    db: &Db,
    project: &str,
    id: Option<String>,
    draft: NovelStoryThreadDraft,
) -> AppResult<NovelStoryThread> {
    story_thread_save_checked_impl(db, project, id, draft, None)
}
pub fn story_thread_save_checked_impl(
    db: &Db,
    project: &str,
    id: Option<String>,
    draft: NovelStoryThreadDraft,
    expected: Option<i64>,
) -> AppResult<NovelStoryThread> {
    db.with_transaction(|conn| {
        story_thread_save_in_conn(
            conn,
            project,
            id,
            draft,
            expected,
            &Principal::local(Source::Ui),
        )
    })
}
pub fn story_thread_save_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    draft: NovelStoryThreadDraft,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelStoryThread> {
    let thread_kind = validate_enum(&draft.thread_kind, "条目类型", THREAD_KINDS)?;
    let title = validate_text(&draft.title, "条目标题", MAX_TITLE, false)?;
    let description = validate_text(&draft.description, "条目说明", MAX_TEXT, true)?;
    let status = validate_enum(&draft.status, "条目状态", THREAD_STATUSES)?;
    if !(1..=5).contains(&draft.importance) {
        return Err(AppError::Validation("重要度必须在 1 到 5 之间".into()));
    }
    let importance = draft.importance;
    let expected_payoff = validate_text(&draft.expected_payoff, "预期回收说明", MAX_SHORT, true)?;
    let actual_payoff = validate_text(&draft.actual_payoff, "实际回收说明", MAX_SHORT, true)?;
    let status_reason = validate_text(&draft.status_reason, "状态说明", MAX_REASON, true)?;
    let id = normalize_optional_id(id);
    ensure_novel_project(conn, project_id, true)?;
    let before = id
        .as_deref()
        .map(|id| read_thread(conn, project_id, id))
        .transpose()?;
    check_thread_expected(before.as_ref().map(|row| row.revision), expected_revision)?;

    let saved_id = {
        ensure_novel_project(conn, project_id, true)?;
        let now = now_iso();
        match id {
            None => {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_story_threads WHERE project_id = ?1",
                    params![project_id],
                    |r| r.get(0),
                )?;
                if count >= MAX_THREADS_PER_PROJECT {
                    return Err(AppError::Conflict(format!(
                        "每个项目最多登记 {MAX_THREADS_PER_PROJECT} 条伏笔/线索"
                    )));
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_story_threads
                     (id, project_id, thread_kind, title, description, status, importance,
                      expected_payoff, actual_payoff, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                    params![
                        new_id,
                        project_id,
                        thread_kind,
                        title,
                        description,
                        status,
                        importance,
                        expected_payoff,
                        actual_payoff,
                        now
                    ],
                )?;
                conn.execute(
                    "INSERT INTO novel_story_thread_status_history
                     (id, project_id, thread_id, from_status, to_status, reason, changed_at)
                     VALUES (?1, ?2, ?3, '', ?4, ?5, ?6)",
                    params![
                        uuid::Uuid::new_v4().to_string(),
                        project_id,
                        new_id,
                        status,
                        if status_reason.is_empty() {
                            "创建条目"
                        } else {
                            status_reason.as_str()
                        },
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let row: Option<(String, String)> = conn
                    .query_row(
                        "SELECT project_id, status FROM novel_story_threads WHERE id = ?1",
                        params![id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((owner, old_status)) = row else {
                    return Err(AppError::NotFound("伏笔/线索条目不存在或已被删除".into()));
                };
                if owner != project_id {
                    return Err(AppError::Validation("伏笔/线索条目不属于当前项目".into()));
                }
                let changed = conn.execute(
                    "UPDATE novel_story_threads
                     SET thread_kind = ?2, title = ?3, description = ?4, status = ?5,
                         importance = ?6, expected_payoff = ?7, actual_payoff = ?8,
                         updated_at = ?9
                     WHERE id = ?1 AND project_id = ?10",
                    params![
                        id,
                        thread_kind,
                        title,
                        description,
                        status,
                        importance,
                        expected_payoff,
                        actual_payoff,
                        now,
                        project_id
                    ],
                )?;
                if changed == 0 {
                    return Err(AppError::NotFound("伏笔/线索条目不存在或已被删除".into()));
                }
                if old_status != status {
                    conn.execute(
                        "INSERT INTO novel_story_thread_status_history
                         (id, project_id, thread_id, from_status, to_status, reason, changed_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![
                            uuid::Uuid::new_v4().to_string(),
                            project_id,
                            id,
                            old_status,
                            status,
                            if status_reason.is_empty() {
                                "作者更新状态"
                            } else {
                                status_reason.as_str()
                            },
                            now
                        ],
                    )?;
                }
                Ok::<String, AppError>(id)
            }
        }
    }?;
    let saved = read_thread(conn, project_id, &saved_id)?;
    note_thread_write(
        conn,
        &saved.id,
        before.as_ref().map_or("", |row| row.updated_at.as_str()),
        &saved.updated_at,
        expected_revision,
        actor,
    )?;
    read_thread(conn, project_id, &saved_id)
}

pub fn story_thread_delete_impl(db: &Db, project: &str, id: &str) -> AppResult<()> {
    story_thread_delete_checked_impl(db, project, id, None, None)
}
pub fn story_thread_delete_checked_impl(
    db: &Db,
    project: &str,
    id: &str,
    expected: Option<i64>,
    preview_hash: Option<&str>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        if let Some(hash) = preview_hash {
            let revision = expected.ok_or_else(|| AppError::Validation("删除预览需要版本".into()))?;
            require_story_thread_delete_preview(conn, project, id, revision, hash)?;
        }
        story_thread_delete_in_conn(conn, project, id, expected, &Principal::local(Source::Ui))
    })
}
pub fn story_thread_delete_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project, true)?;
    let before = read_thread(conn, project, id)?;
    check_thread_expected(Some(before.revision), expected)?;
    conn.execute(
        "DELETE FROM novel_story_threads WHERE project_id=?1 AND id=?2",
        params![project, id],
    )?;
    note_thread_write(conn, id, &before.updated_at, "", expected, actor)?;
    Ok(())
}
