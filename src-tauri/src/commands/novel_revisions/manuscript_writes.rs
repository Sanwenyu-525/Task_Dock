//! 正文不可变快照的连接内核心，UI 与 CLI 共用。
use super::*;
#[path = "material_evidence.rs"]
pub mod material_evidence;
pub use material_evidence::*;

pub fn revision_create_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    draft: NovelManuscriptRevisionDraft,
) -> AppResult<NovelManuscriptRevision> {
    revision_create_checked_impl(db, project_id, chapter_id, draft, None)
}
pub fn revision_create_checked_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    draft: NovelManuscriptRevisionDraft,
    expected: Option<i64>,
) -> AppResult<NovelManuscriptRevision> {
    db.with_transaction(|conn| {
        revision_create_in_conn(
            conn,
            project_id,
            chapter_id,
            draft,
            expected,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}
pub fn revision_create_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    draft: NovelManuscriptRevisionDraft,
    expected: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelManuscriptRevision> {
    let source = validate_enum(&draft.source, "快照来源", &["manual", "milestone"])?;
    let note = validate_text(&draft.note, "快照备注", MAX_NOTE, true)?;
    {
        ensure_novel_project(conn, project_id, true)?;
        crate::commands::project_workspace::chapter_merge::ensure_active_chapter_in_conn(
            conn, project_id, chapter_id,
        )?;
        let (owner, _title, content, _word_count, _updated) =
            read_chapter_state(conn, project_id, chapter_id)?;
        if owner != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        check_manuscript_expected(chapter_version(conn, chapter_id, &_updated)?, expected)?;
        validate_snapshot_content(&content)?;
        let latest: Option<String> = conn
            .query_row(
                "SELECT content_sha256 FROM novel_manuscript_revisions
                 WHERE project_id = ?1 AND chapter_id = ?2
                 ORDER BY revision_no DESC LIMIT 1",
                params![project_id, chapter_id],
                |row| row.get(0),
            )
            .optional()?;
        let current_hash = content_hash(&content);
        if latest.as_deref() == Some(current_hash.as_str()) {
            return Err(AppError::Validation(
                "当前正文与最近快照内容一致，无需重复创建".into(),
            ));
        }
        insert_revision_record(
            conn, project_id, chapter_id, &content, &source, &note, false, actor,
        )
    }
}

pub fn revision_restore_impl(
    db: &Db,
    project_id: &str,
    revision_id: &str,
    expected_content_sha256: &str,
) -> AppResult<NovelRevisionRestoreResult> {
    revision_restore_checked_impl(db, project_id, revision_id, expected_content_sha256, None, None)
}
pub fn revision_restore_checked_impl(
    db: &Db,
    project_id: &str,
    revision_id: &str,
    expected_hash: &str,
    expected_revision: Option<i64>,
    preview_hash: Option<&str>,
) -> AppResult<NovelRevisionRestoreResult> {
    db.with_transaction(|conn| {
        if let Some(hash) = preview_hash {
            let version = expected_revision.ok_or_else(|| AppError::Validation("恢复预览需要正文版本".into()))?;
            require_manuscript_action_preview(conn, project_id, revision_id, ManuscriptAction::Restore, version, hash)?;
        }
        revision_restore_in_conn(
            conn,
            project_id,
            revision_id,
            expected_hash,
            expected_revision,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}
pub fn revision_restore_in_conn(
    conn: &Connection,
    project_id: &str,
    revision_id: &str,
    expected_content_sha256: &str,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelRevisionRestoreResult> {
    let expected = expected_content_sha256.trim().to_lowercase();
    if expected.is_empty() {
        return Err(AppError::Validation(
            "缺少当前正文校验值，请刷新版本列表后重试".into(),
        ));
    }
    {
        ensure_novel_project(conn, project_id, true)?;
        let (chapter_id, content, hash, revision_no) = conn
            .query_row(
                "SELECT chapter_id, content, content_sha256, revision_no
                 FROM novel_manuscript_revisions WHERE id = ?1 AND project_id = ?2",
                params![revision_id, project_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("正文快照不存在或已被删除".into()))?;
        crate::commands::project_workspace::chapter_merge::ensure_active_chapter_in_conn(
            conn, project_id, &chapter_id,
        )?;
        if content_hash(&content) != hash {
            return Err(AppError::Validation(
                "正文快照校验失败，内容可能已损坏，请从备份恢复".into(),
            ));
        }
        let (owner, _title, current, _current_words, _updated) =
            read_chapter_state(conn, project_id, &chapter_id)?;
        if owner != project_id {
            return Err(AppError::Validation("章节不属于当前项目".into()));
        }
        check_manuscript_expected(
            chapter_version(conn, &chapter_id, &_updated)?,
            expected_revision,
        )?;
        if content_hash(&current) != expected {
            return Err(AppError::Conflict(
                "正文已被其他保存更新，请刷新版本列表后再恢复".into(),
            ));
        }
        if content == current {
            return Err(AppError::Validation(
                "当前正文已与该快照一致，无需恢复".into(),
            ));
        }
        let note = format!("恢复前自动快照（恢复自第 {revision_no} 版）");
        let pre = insert_revision_record(
            conn,
            project_id,
            &chapter_id,
            &current,
            "pre_restore",
            &note,
            true,
            actor,
        )?;
        let (_, saved_at) = novel_chapter_save_content_in_conn(conn, &chapter_id, content)?;
        let revision = crate::agent_access::domains::revision::bump_revision_from(
            conn,
            "novel.chapter",
            &chapter_id,
            expected_revision,
            actor,
            &_updated,
            &saved_at,
            "",
        )?;
        let chapter = crate::commands::project_workspace::read_chapter_summary_in_project(
            conn,
            project_id,
            &chapter_id,
        )?;
        Ok(NovelRevisionRestoreResult {
            revision,
            history_revision: history_version(conn, &chapter_id)?,
            pre_restore_revision_id: pre.id,
            restored_from_revision_id: revision_id.into(),
            restored_from_revision_no: revision_no,
            chapter,
        })
    }
}
/// 删除手工整理历史版本：只为释放「每章最多 500 个快照」的空间。
///
/// - 只能删除非当前最新的快照（最高 `revision_no` 必须保留，作为「最近正文」基线）；
/// - 归属与项目双重校验；删除后引用该快照的审校问题 `revision_id` 由外键置空，
///   问题本身与证据保留；
/// - 未转换的章级试读反馈引用该交付快照时禁止删除，避免反馈无法转为审校问题；
/// - 快照表本身仍禁止 UPDATE（触发器不变），删除是唯一清理方式。
pub fn revision_delete_impl(db: &Db, project_id: &str, revision_id: &str) -> AppResult<()> {
    revision_delete_checked_impl(db, project_id, revision_id, None, None, None)
}
pub fn revision_delete_checked_impl(
    db: &Db,
    project_id: &str,
    revision_id: &str,
    expected: Option<i64>,
    expected_history: Option<i64>,
    preview_hash: Option<&str>,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        if let Some(hash) = preview_hash {
            let version = expected.ok_or_else(|| AppError::Validation("删除预览需要快照版本".into()))?;
            require_manuscript_action_preview(conn, project_id, revision_id, ManuscriptAction::Delete, version, hash)?;
        }
        revision_delete_in_conn(
            conn,
            project_id,
            revision_id,
            expected,
            expected_history,
            &crate::agent_access::Principal::local(crate::agent_access::Source::Ui),
        )
    })
}
pub fn revision_delete_in_conn(
    conn: &Connection,
    project_id: &str,
    revision_id: &str,
    expected: Option<i64>,
    expected_history: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<()> {
    {
        ensure_novel_project(conn, project_id, true)?;
        let row: Option<(String, i64)> = conn
            .query_row(
                "SELECT chapter_id, revision_no FROM novel_manuscript_revisions
                 WHERE id = ?1 AND project_id = ?2",
                params![revision_id, project_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((chapter_id, revision_no)) = row else {
            return Err(AppError::NotFound("正文快照不存在或已被删除".into()));
        };
        // 删除历史不会写当前正文，也不需要用正文计算仅供展示的 matches_current。
        let meta = read_revision_meta(conn, project_id, revision_id, "")?;
        check_manuscript_expected(meta.revision, expected)?;
        check_manuscript_expected(history_version(conn, &chapter_id)?, expected_history)?;
        if super::manuscript_previews::merge_revision_state(conn, project_id, &chapter_id, revision_id)?.1 {
            return Err(AppError::Validation("此快照属于合章保留历史，不能删除".into()));
        }
        if crate::commands::novel_annotation_revision_apply::snapshot_protected(conn, project_id, revision_id)? {
            return Err(AppError::Validation("此快照保护已采纳的批注修改建议，不能直接删除".into()));
        }
        let latest: i64 = conn.query_row(
            "SELECT COALESCE(MAX(revision_no), 0)
             FROM novel_manuscript_revisions WHERE project_id = ?1 AND chapter_id = ?2",
            params![project_id, chapter_id],
            |row| row.get(0),
        )?;
        if revision_no >= latest {
            return Err(AppError::Validation(
                "不能删除当前最新的正文快照：它是对照当前正文的基线，请保留".into(),
            ));
        }
        let (_, feedback) =
            super::manuscript_previews::manuscript_delivery_bindings(conn, project_id, revision_id)?;
        let pending = feedback.iter().filter(|row| row["blocksDelete"] == true).count();
        if pending > 0 {
            return Err(AppError::Validation(format!(
                "此快照仍被 {pending} 条待转换的章级试读反馈引用，请先将反馈转为审校问题后再删除"
            )));
        }
        let review_before = capture_review_references(
            conn,
            project_id,
            ReviewReferenceTarget::Manuscript(revision_id),
        )?;
        conn.execute(
            "DELETE FROM novel_manuscript_revisions WHERE id = ?1 AND project_id = ?2",
            params![revision_id, project_id],
        )?;
        note_snapshot_write(conn, revision_id, &meta.created_at, "", expected, actor)?;
        note_history_write(conn, &chapter_id, actor)?;
        finish_review_reference_changes(conn, review_before, actor)?;
        Ok(())
    }
}
