use super::*;

pub(super) struct Current {
    pub view: ReviewWorkflowCurrentEvidence,
    content: String,
}

pub fn review_workflow_evidence_impl(
    db: &Db,
    project: &str,
    issue: &str,
) -> AppResult<Option<ReviewWorkflowCurrentEvidence>> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = review_workflow_evidence_in_conn(&tx, project, issue)?;
        tx.commit()?;
        Ok(value)
    })
}
pub fn review_workflow_evidence_in_conn(
    conn: &Connection,
    project: &str,
    issue: &str,
) -> AppResult<Option<ReviewWorkflowCurrentEvidence>> {
    ensure_novel_project(conn, project, false)?;
    let issue = read_review_issue_in_conn(conn, project, issue, false)?;
    Ok(current(conn, project, &issue)?.map(|row| row.view))
}

pub(super) fn current(
    conn: &Connection,
    project: &str,
    issue: &NovelReviewIssue,
) -> AppResult<Option<Current>> {
    let Some(chapter) = issue.chapter_id.as_deref() else {
        return Ok(None);
    };
    let row = conn
        .query_row(
            "SELECT title,content,updated_at FROM novel_active_chapters WHERE project_id=?1 AND id=?2",
            params![project, chapter],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((title, content, updated_at)) = row else {
        return Ok(None);
    };
    let hash = content_hash(&content);
    let saved = conn
        .query_row(
            "SELECT id,revision_no FROM novel_manuscript_revisions
        WHERE project_id=?1 AND chapter_id=?2 AND content_sha256=?3 AND content=?4
        ORDER BY revision_no DESC LIMIT 1",
            params![project, chapter, hash, content],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
        )
        .optional()?;
    Ok(Some(Current {
        view: ReviewWorkflowCurrentEvidence {
            chapter_id: chapter.into(),
            chapter_title: title,
            chapter_revision: chapter_version(conn, chapter, &updated_at)?,
            content_sha256: hash,
            revision_id: saved.as_ref().map(|r| r.0.clone()),
            revision_no: saved.as_ref().map(|r| r.1),
            will_create_snapshot: saved.is_none(),
        },
        content,
    }))
}

pub(super) fn check_current(
    current: &Current,
    chapter: &str,
    revision: i64,
    hash: &str,
) -> AppResult<()> {
    if current.view.chapter_id != chapter
        || current.view.chapter_revision != revision
        || current.view.content_sha256 != hash.trim().to_lowercase()
    {
        return Err(AppError::Conflict(
            "问题关联章节或正文已变化，请重新读取正文证据后确认".into(),
        ));
    }
    Ok(())
}

pub(super) fn capture(
    conn: &Connection,
    project: &str,
    current: Current,
    note: &str,
    actor: &Principal,
) -> AppResult<ReviewWorkflowEvidenceRef> {
    let (revision_id, revision_no) = match (current.view.revision_id, current.view.revision_no) {
        (Some(id), Some(number)) => (id, number),
        _ => {
            let saved = insert_revision_record(
                conn,
                project,
                &current.view.chapter_id,
                &current.content,
                "manual",
                note,
                true,
                actor,
            )?;
            (saved.id, saved.revision_no)
        }
    };
    Ok(ReviewWorkflowEvidenceRef {
        chapter_id: current.view.chapter_id,
        chapter_title: current.view.chapter_title,
        chapter_revision: current.view.chapter_revision,
        revision_id,
        revision_no,
        content_sha256: current.view.content_sha256,
    })
}

/// 列表只检查可定位的元数据；打开正文/diff 或实际复核时仍重算正文哈希。
pub(super) fn available(
    conn: &Connection,
    project: &str,
    reference: &ReviewWorkflowEvidenceRef,
) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_manuscript_revisions
        WHERE project_id=?1 AND chapter_id=?2 AND id=?3 AND revision_no=?4 AND content_sha256=?5)",
        params![
            project,
            reference.chapter_id,
            reference.revision_id,
            reference.revision_no,
            reference.content_sha256
        ],
        |r| r.get(0),
    )?)
}

pub(super) fn require_before(
    conn: &Connection,
    project: &str,
    before: &ReviewWorkflowEvidenceRef,
    chapter: &str,
) -> AppResult<()> {
    if before.chapter_id != chapter {
        return Err(AppError::Conflict(
            "本周期的修前版本属于另一章节，请显式重开修订周期".into(),
        ));
    }
    let original = revision_get_in_conn(conn, project, &before.revision_id)?;
    if original.revision.chapter_id != chapter
        || original.revision.content_sha256 != before.content_sha256
        || original.revision.revision_no != before.revision_no
    {
        return Err(AppError::Validation(
            "修前版本已失效或证据不一致，请重开修订周期".into(),
        ));
    }
    Ok(())
}
