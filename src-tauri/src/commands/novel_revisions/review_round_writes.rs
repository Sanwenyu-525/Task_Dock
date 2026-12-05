//! 审校的连接内核心，读取、版本与返回值由调用方事务统一持有。
use super::*;

fn normalize_dimensions(values: Vec<String>) -> AppResult<Vec<String>> {
    if values.is_empty() {
        return Err(AppError::Validation("至少保留一个检查维度".into()));
    }
    if values.len() > MAX_DIMENSIONS {
        return Err(AppError::Validation(format!(
            "检查维度最多 {MAX_DIMENSIONS} 个"
        )));
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for value in values {
        let value = validate_text(&value, "检查维度", MAX_DIMENSION, false)?;
        if !seen.insert(value.clone()) {
            continue;
        }
        out.push(value);
    }
    Ok(out)
}

pub fn review_round_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelReviewRoundDraft,
) -> AppResult<NovelReviewRound> {
    review_round_save_checked_impl(db, project_id, id, draft, None)
}
pub fn review_round_save_checked_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelReviewRoundDraft,
    expected: Option<i64>,
) -> AppResult<NovelReviewRound> {
    db.with_transaction(|conn| {
        review_round_save_in_conn(
            conn,
            project_id,
            id,
            draft,
            expected,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}
pub fn review_round_save_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    draft: NovelReviewRoundDraft,
    expected: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelReviewRound> {
    let name = validate_text(&draft.name, "轮次名称", MAX_ROUND_NAME, false)?;
    let goal = validate_text(&draft.goal, "轮次目标", MAX_GOAL, true)?;
    let scope_kind = validate_enum(&draft.scope_kind, "审校范围", REVIEW_ROUND_SCOPES)?;
    let status = validate_enum(&draft.status, "轮次状态", REVIEW_ROUND_STATUSES)?;
    let dimensions = normalize_dimensions(draft.dimensions)?;
    let id = normalize_optional_id(id);
    let volume_id = normalize_optional_id(draft.scope_volume_id);
    let chapter_id = normalize_optional_id(draft.scope_chapter_id);
    let scene_id = normalize_optional_id(draft.scope_scene_id.clone());

    let before = id
        .as_deref()
        .map(|id| read_review_round_in_conn(conn, project_id, id))
        .transpose()?;
    check_review_expected(before.as_ref().map(|row| row.revision), expected)?;
    let (volume_id, chapter_id, scene_id) = match scope_kind.as_str() {
        "book" => (None, None, None),
        "volume" => (volume_id, None, None),
        "chapter" => (None, chapter_id, None),
        _ => (None, chapter_id, scene_id),
    };
    let saved_id = {
        ensure_novel_project(conn, project_id, true)?;
        match scope_kind.as_str() {
            "book" => {}
            "volume" => {
                let Some(volume) = volume_id.as_deref() else {
                    return Err(AppError::Validation("卷范围必须选择卷".into()));
                };
                ensure_volume(conn, project_id, volume)?;
            }
            "chapter" => {
                let Some(chapter) = chapter_id.as_deref() else {
                    return Err(AppError::Validation("章节范围必须选择章节".into()));
                };
                ensure_chapter(conn, project_id, chapter)?;
            }
            "scene" => {
                let (Some(chapter), Some(scene)) = (chapter_id.as_deref(), scene_id.as_deref())
                else {
                    return Err(AppError::Validation("场景范围必须选择章节和场景".into()));
                };
                ensure_chapter(conn, project_id, chapter)?;
                ensure_scene(conn, project_id, scene)?;
                let scene_chapter: String = conn.query_row(
                    "SELECT chapter_id FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2",
                    params![scene, project_id],
                    |row| row.get(0),
                )?;
                if scene_chapter != chapter {
                    return Err(AppError::Validation("场景不属于所选章节".into()));
                }
            }
            _ => unreachable!(),
        }
        let now = now_iso();
        match id {
            None => {
                if !matches!(status.as_str(), "planned" | "active") {
                    return Err(AppError::Validation(
                        "新轮次只能以待开始或进行中创建".into(),
                    ));
                }
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_review_rounds WHERE project_id = ?1",
                    params![project_id],
                    |row| row.get(0),
                )?;
                if count >= MAX_REVIEW_ROUNDS {
                    return Err(AppError::Validation(format!(
                        "每个项目最多 {MAX_REVIEW_ROUNDS} 个审校轮次"
                    )));
                }
                let next_no: i64 = conn.query_row(
                    "SELECT COALESCE(MAX(round_no), 0) + 1 FROM novel_review_rounds WHERE project_id = ?1",
                    params![project_id],
                    |row| row.get(0),
                )?;
                let new_id = uuid::Uuid::new_v4().to_string();
                let started_at = if status == "active" {
                    now.clone()
                } else {
                    String::new()
                };
                conn.execute(
                    "INSERT INTO novel_review_rounds
                     (id, project_id, round_no, name, goal, scope_kind, scope_volume_id,
                      scope_chapter_id, scope_scene_id, dimensions, status, started_at, ended_at,
                      created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, '', ?13, ?13)",
                    params![
                        new_id,
                        project_id,
                        next_no,
                        name,
                        goal,
                        scope_kind,
                        volume_id,
                        chapter_id,
                        scene_id,
                        serde_json::to_string(&dimensions)?,
                        status,
                        started_at,
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let current = read_round_scope(conn, project_id, &id)?;
                if !round_status_allowed(&current.status, &status) {
                    return Err(AppError::Validation(format!(
                        "审校轮次不能从 {} 直接变为 {}",
                        current.status, status
                    )));
                }
                let started_at: String = conn.query_row(
                    "SELECT started_at FROM novel_review_rounds WHERE id = ?1 AND project_id = ?2",
                    params![id, project_id],
                    |row| row.get(0),
                )?;
                let ended_at: String = conn.query_row(
                    "SELECT ended_at FROM novel_review_rounds WHERE id = ?1 AND project_id = ?2",
                    params![id, project_id],
                    |row| row.get(0),
                )?;
                let started_at = if started_at.is_empty() && status == "active" {
                    now.clone()
                } else {
                    started_at
                };
                let ended_at = if ended_at.is_empty()
                    && matches!(status.as_str(), "completed" | "cancelled")
                {
                    now.clone()
                } else {
                    ended_at
                };
                conn.execute(
                    "UPDATE novel_review_rounds
                     SET name = ?2, goal = ?3, scope_kind = ?4, scope_volume_id = ?5,
                         scope_chapter_id = ?6, scope_scene_id = ?7, dimensions = ?8,
                         status = ?9, started_at = ?10, ended_at = ?11, updated_at = ?12
                     WHERE id = ?1 AND project_id = ?13",
                    params![
                        id,
                        name,
                        goal,
                        scope_kind,
                        volume_id,
                        chapter_id,
                        scene_id,
                        serde_json::to_string(&dimensions)?,
                        status,
                        started_at,
                        ended_at,
                        now,
                        project_id
                    ],
                )?;
                Ok::<String, AppError>(id)
            }
        }
    }?;
    let saved = read_review_round_in_conn(conn, project_id, &saved_id)?;
    if before.as_ref().is_some_and(|old| {
        old.scope_kind != saved.scope_kind
            || old.scope_volume_id != saved.scope_volume_id
            || old.scope_chapter_id != saved.scope_chapter_id
            || old.scope_scene_id != saved.scope_scene_id
    }) {
        for issue in read_issues(conn, project_id, Some(&saved_id), None)? {
            ensure_issue_in_round_scope(
                conn,
                project_id,
                &saved_id,
                issue.chapter_id.as_deref(),
                issue.scene_id.as_deref(),
            )?;
        }
    }
    note_review_write(
        conn,
        "novel.review_round",
        &saved_id,
        before.as_ref().map_or("", |row| row.updated_at.as_str()),
        &saved.updated_at,
        expected,
        actor,
    )?;
    read_review_round_in_conn(conn, project_id, &saved_id)
}

pub fn review_round_delete_impl(db: &Db, project: &str, id: &str) -> AppResult<()> {
    review_round_delete_checked_impl(db, project, id, None)
}
pub fn review_round_delete_checked_impl(
    db: &Db,
    project: &str,
    id: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        review_round_delete_in_conn(
            conn,
            project,
            id,
            expected,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}
pub fn review_round_delete_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    expected: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project, true)?;
    let before = read_review_round_in_conn(conn, project, id)?;
    check_review_expected(Some(before.revision), expected)?;
    for issue in read_issues(conn, project, Some(id), None)? {
        note_review_write(
            conn,
            "novel.review_issue",
            &issue.id,
            &issue.updated_at,
            "",
            None,
            actor,
        )?;
    }
    conn.execute(
        "DELETE FROM novel_review_rounds WHERE project_id=?1 AND id=?2",
        params![project, id],
    )?;
    note_review_write(
        conn,
        "novel.review_round",
        id,
        &before.updated_at,
        "",
        expected,
        actor,
    )?;
    Ok(())
}
