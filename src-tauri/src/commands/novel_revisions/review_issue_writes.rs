//! 审校的连接内核心，读取、版本与返回值由调用方事务统一持有。
use super::*;

fn ensure_binding_scope_valid(
    conn: &Connection,
    project_id: &str,
    scope: &RoundScope,
) -> AppResult<()> {
    let valid = match scope.kind.as_str() {
        "book" => true,
        "volume" => scope.volume_id.is_some(),
        "chapter" => scope.chapter_id.is_some(),
        "scene" => conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_scene_plans
             WHERE project_id=?1 AND id=?2 AND chapter_id=?3)",
            params![project_id, scope.scene_id, scope.chapter_id],
            |row| row.get(0),
        )?,
        _ => false,
    };
    if !valid {
        return Err(AppError::Validation(
            "审校轮次的范围已失效，请先修复范围关联后再新建或更换问题定位".into(),
        ));
    }
    Ok(())
}

pub fn review_issue_save_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelReviewIssueDraft,
) -> AppResult<NovelReviewIssue> {
    review_issue_save_checked_impl(db, project_id, id, draft, None)
}
pub fn review_issue_save_checked_impl(
    db: &Db,
    project_id: &str,
    id: Option<String>,
    draft: NovelReviewIssueDraft,
    expected: Option<i64>,
) -> AppResult<NovelReviewIssue> {
    db.with_transaction(|conn| {
        review_issue_save_in_conn(
            conn,
            project_id,
            id,
            draft,
            expected,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}
pub fn review_issue_save_in_conn(
    conn: &Connection,
    project_id: &str,
    id: Option<String>,
    draft: NovelReviewIssueDraft,
    expected: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelReviewIssue> {
    let round_id = validate_text(&draft.round_id, "审校轮次", MAX_TITLE, false)?;
    let issue_type = validate_enum(&draft.issue_type, "问题类型", REVIEW_ISSUE_TYPES)?;
    let severity = validate_enum(&draft.severity, "问题严重度", REVIEW_ISSUE_SEVERITIES)?;
    let title = validate_text(&draft.title, "问题标题", MAX_TITLE, false)?;
    let description = validate_text(&draft.description, "问题描述", MAX_BODY_FIELD, true)?;
    let status = validate_enum(&draft.status, "问题状态", REVIEW_ISSUE_STATUSES)?;
    let chapter_id = normalize_optional_id(draft.chapter_id);
    let scene_id = normalize_optional_id(draft.scene_id);
    let revision_id = normalize_optional_id(draft.revision_id);
    let evidence = validate_text(&draft.evidence, "证据", MAX_BODY_FIELD, true)?;
    let suggested_action =
        validate_text(&draft.suggested_action, "建议处理", MAX_BODY_FIELD, true)?;
    let source = validate_enum(&draft.source, "问题来源", REVIEW_ISSUE_SOURCES)?;
    let source_detail = validate_text(&draft.source_detail, "来源说明", MAX_REASON, true)?;
    if source != "human" && source_detail.is_empty() {
        return Err(AppError::Validation("非人工问题必须填写来源说明".into()));
    }
    let status_reason = validate_text(&draft.status_reason, "状态变更原因", MAX_REASON, true)?;
    let id = normalize_optional_id(id);

    let before = id
        .as_deref()
        .map(|id| read_review_issue_in_conn(conn, project_id, id, false))
        .transpose()?;
    check_review_expected(before.as_ref().map(|row| row.revision), expected)?;
    let saved_id = {
        ensure_novel_project(conn, project_id, true)?;
        let scope = read_round_scope(conn, project_id, &round_id)?;
        if scene_id.is_some() && chapter_id.is_none() {
            return Err(AppError::Validation("选择场景前必须先选择章节".into()));
        }
        if revision_id.is_some() && chapter_id.is_none() {
            return Err(AppError::Validation("绑定正文版本前必须先选择章节".into()));
        }
        // 原定位可保留或解除；失效的历史范围不应阻止作者补充说明、收尾旧问题。
        let keeps_existing_bindings = before.as_ref().is_some_and(|old| {
            old.round_id == round_id
                && chapter_id
                    .as_ref()
                    .is_none_or(|id| old.chapter_id.as_ref() == Some(id))
                && scene_id
                    .as_ref()
                    .is_none_or(|id| old.scene_id.as_ref() == Some(id))
                && revision_id
                    .as_ref()
                    .is_none_or(|id| old.revision_id.as_ref() == Some(id))
        });
        if !keeps_existing_bindings {
            ensure_binding_scope_valid(conn, project_id, &scope)?;
        }
        if let Some(chapter) = chapter_id.as_deref() {
            ensure_chapter(conn, project_id, chapter)?;
        }
        if let Some(scene) = scene_id.as_deref() {
            ensure_scene(conn, project_id, scene)?;
            let scene_chapter: String = conn.query_row(
                "SELECT chapter_id FROM novel_scene_plans WHERE id = ?1 AND project_id = ?2",
                params![scene, project_id],
                |row| row.get(0),
            )?;
            if !keeps_existing_bindings && Some(scene_chapter.as_str()) != chapter_id.as_deref() {
                return Err(AppError::Validation("场景不属于所选章节".into()));
            }
        }
        if let Some(revision) = revision_id.as_deref() {
            let revision_chapter: String = conn.query_row(
                "SELECT chapter_id FROM novel_manuscript_revisions
                 WHERE id = ?1 AND project_id = ?2",
                params![revision, project_id],
                |row| row.get(0),
            )?;
            if Some(revision_chapter.as_str()) != chapter_id.as_deref() {
                return Err(AppError::Validation("正文版本不属于所选章节".into()));
            }
        }
        if !keeps_existing_bindings {
            ensure_issue_in_round_scope(
                conn,
                project_id,
                &round_id,
                chapter_id.as_deref(),
                scene_id.as_deref(),
            )?;
        }
        let now = now_iso();
        match id {
            None => {
                if scope.status == "completed" || scope.status == "cancelled" {
                    return Err(AppError::Validation("审校轮次已结束，不能新建问题".into()));
                }
                if status != "open" {
                    return Err(AppError::Validation("新问题必须以待确认状态创建".into()));
                }
                let total: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_review_issues WHERE project_id = ?1",
                    params![project_id],
                    |row| row.get(0),
                )?;
                if total >= MAX_REVIEW_ISSUES {
                    return Err(AppError::Validation(format!(
                        "每个项目最多 {MAX_REVIEW_ISSUES} 条审校问题"
                    )));
                }
                let round_total: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM novel_review_issues
                     WHERE project_id = ?1 AND round_id = ?2",
                    params![project_id, round_id],
                    |row| row.get(0),
                )?;
                if round_total >= MAX_REVIEW_ISSUES_PER_ROUND {
                    return Err(AppError::Validation(format!(
                        "每轮最多 {MAX_REVIEW_ISSUES_PER_ROUND} 条审校问题"
                    )));
                }
                let new_id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO novel_review_issues
                     (id, project_id, round_id, issue_type, severity, title, description, status,
                      chapter_id, scene_id, revision_id, evidence, suggested_action, source,
                      source_detail, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
                    params![
                        new_id,
                        project_id,
                        round_id,
                        issue_type,
                        severity,
                        title,
                        description,
                        chapter_id,
                        scene_id,
                        revision_id,
                        evidence,
                        suggested_action,
                        source,
                        source_detail,
                        now
                    ],
                )?;
                conn.execute(
                    "INSERT INTO novel_review_issue_history
                     (id, project_id, issue_id, from_status, to_status, reason, changed_at)
                     VALUES (?1, ?2, ?3, '', 'open', ?4, ?5)",
                    params![
                        uuid::Uuid::new_v4().to_string(),
                        project_id,
                        new_id,
                        if status_reason.is_empty() {
                            "创建问题"
                        } else {
                            status_reason.as_str()
                        },
                        now
                    ],
                )?;
                Ok::<String, AppError>(new_id)
            }
            Some(id) => {
                let current: (String, String) = conn
                    .query_row(
                        "SELECT round_id, status FROM novel_review_issues
                         WHERE id = ?1 AND project_id = ?2",
                        params![id, project_id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?
                    .ok_or_else(|| AppError::NotFound("审校问题不存在或已被删除".into()))?;
                if current.0 != round_id {
                    return Err(AppError::Validation(
                        "不能把问题移动到另一个审校轮次".into(),
                    ));
                }
                if !issue_status_allowed(&current.1, &status) {
                    return Err(AppError::Validation(format!(
                        "问题状态不能从 {} 直接变为 {}",
                        current.1, status
                    )));
                }
                if current.1 != status && status_reason.is_empty() {
                    return Err(AppError::Validation("问题状态变化必须填写原因".into()));
                }
                conn.execute(
                    "UPDATE novel_review_issues
                     SET issue_type = ?2, severity = ?3, title = ?4, description = ?5, status = ?6,
                         chapter_id = ?7, scene_id = ?8, revision_id = ?9, evidence = ?10,
                         suggested_action = ?11, source = ?12, source_detail = ?13, updated_at = ?14
                     WHERE id = ?1 AND project_id = ?15",
                    params![
                        id,
                        issue_type,
                        severity,
                        title,
                        description,
                        status,
                        chapter_id,
                        scene_id,
                        revision_id,
                        evidence,
                        suggested_action,
                        source,
                        source_detail,
                        now,
                        project_id
                    ],
                )?;
                if current.1 != status {
                    conn.execute(
                        "INSERT INTO novel_review_issue_history
                         (id, project_id, issue_id, from_status, to_status, reason, changed_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![
                            uuid::Uuid::new_v4().to_string(),
                            project_id,
                            id,
                            current.1,
                            status,
                            status_reason,
                            now
                        ],
                    )?;
                }
                Ok::<String, AppError>(id)
            }
        }
    }?;
    let saved = read_review_issue_in_conn(conn, project_id, &saved_id, false)?;
    note_review_write(
        conn,
        "novel.review_issue",
        &saved_id,
        before.as_ref().map_or("", |row| row.updated_at.as_str()),
        &saved.updated_at,
        expected,
        actor,
    )?;
    touch_review_round(conn, project_id, &saved.round_id, actor)?;
    if before.as_ref().is_some_and(|old| old.status != saved.status) {
        // Ordinary manual status decisions keep their existing history and
        // verification semantics. Refresh only the already published issue's
        // state, using the same scoped publication savepoint as real review.
        crate::commands::novel_mobile_companion::try_refresh_published_review_snapshot(
            conn, project_id, &saved, &saved.status, &saved.updated_at,
        )?;
    }
    read_review_issue_in_conn(conn, project_id, &saved_id, true)
}

pub fn review_issue_delete_impl(db: &Db, project: &str, id: &str) -> AppResult<()> {
    review_issue_delete_checked_impl(db, project, id, None)
}
pub fn review_issue_delete_checked_impl(
    db: &Db,
    project: &str,
    id: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        review_issue_delete_in_conn(
            conn,
            project,
            id,
            expected,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}
pub fn review_issue_delete_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    expected: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    ensure_novel_project(conn, project, true)?;
    let before = read_review_issue_in_conn(conn, project, id, false)?;
    check_review_expected(Some(before.revision), expected)?;
    conn.execute(
        "DELETE FROM novel_review_issues WHERE project_id=?1 AND id=?2",
        params![project, id],
    )?;
    note_review_write(
        conn,
        "novel.review_issue",
        id,
        &before.updated_at,
        "",
        expected,
        actor,
    )?;
    touch_review_round(conn, project, &before.round_id, actor)?;
    Ok(())
}

#[cfg(test)]
mod tests;
