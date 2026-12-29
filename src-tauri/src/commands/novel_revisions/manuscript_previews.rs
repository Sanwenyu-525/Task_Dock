//! 正文历史的恢复与删除预览，供桌面和外部接口在原事务校验。
use super::*;
use crate::agent_access::domains::idempotency;
use crate::commands::project_workspace::read_chapter_summary_in_project;
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManuscriptAction {
    Restore,
    Delete,
}
impl ManuscriptAction {
    pub fn operation(self) -> &'static str {
        match self {
            Self::Restore => "novel.manuscript_revision.restore",
            Self::Delete => "novel.manuscript_revision.delete",
        }
    }
}

/// 导出章清单保留历史标识；未转换的章级反馈仍需要该快照完成审校转换。
pub(super) fn manuscript_delivery_bindings(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<(Vec<Value>, Vec<Value>)> {
    let read = |sql: &str| -> AppResult<Vec<Value>> {
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![project, id], |row| row.get::<_, String>(0))?;
        rows.map(|row| {
            serde_json::from_str(&row?)
                .map_err(|_| AppError::Validation("交付与试读关联无法读取".into()))
        })
        .collect()
    };
    let exports = read(
        "SELECT json_object('id',e.id,'fileName',e.file_name,'createdAt',e.created_at,
         'chapterId',c.chapter_id,'chapterTitle',c.chapter_title,'revisionNo',c.revision_no,
         'contentSha256',c.content_sha256)
         FROM novel_export_chapters c JOIN novel_exports e
           ON e.id=c.export_id AND e.project_id=c.project_id
         WHERE c.project_id=?1 AND c.revision_id=?2 ORDER BY e.id,c.position",
    )?;
    let feedback = read(
        "SELECT json_object('id',f.id,'roundId',r.id,'exportId',r.export_id,'reader',r.reader,
         'title',f.title,'chapterId',f.chapter_id,'chapterTitle',c.chapter_title,
         'issueId',f.issue_id,'blocksDelete',json(CASE WHEN f.issue_id IS NULL AND f.chapter_id IS NOT NULL
           THEN 'true' ELSE 'false' END))
         FROM novel_export_chapters c JOIN novel_beta_read_rounds r
           ON r.export_id=c.export_id AND r.project_id=c.project_id
         JOIN novel_beta_read_feedback f ON f.round_id=r.id AND f.project_id=r.project_id
           AND (f.chapter_id=c.chapter_id OR f.chapter_id IS NULL)
         WHERE c.project_id=?1 AND c.revision_id=?2 ORDER BY f.id",
    )?;
    Ok((exports, feedback))
}

/// Keep the action preview and direct service writes aligned with the immutable merge ledger.
/// A retired chapter protects all of its versions, even versions not named by the ledger.
pub(super) fn merge_revision_state(
    conn: &Connection,
    project: &str,
    chapter: &str,
    revision: &str,
) -> AppResult<(bool, bool)> {
    let (retired, referenced): (bool, bool) = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_chapter_merges
                       WHERE project_id=?1 AND source_chapter_id=?2),
                EXISTS(SELECT 1 FROM novel_chapter_merges
                       WHERE project_id=?1 AND target_chapter_id=?2
                         AND (target_before_revision_id=?3 OR target_after_revision_id=?3))",
        params![project, chapter, revision],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok((retired, retired || referenced))
}

fn review_bindings(
    conn: &Connection,
    project: &str,
    chapter: &str,
    id: &str,
    action: ManuscriptAction,
) -> AppResult<Vec<Value>> {
    let mut stmt=conn.prepare("SELECT json_object('id',id,'projectId',project_id,'roundId',round_id,
        'issueType',issue_type,'severity',severity,'title',title,'description',description,'status',status,
        'chapterId',chapter_id,'sceneId',scene_id,'revisionId',revision_id,'evidence',evidence,
        'suggestedAction',suggested_action,'source',source,'sourceDetail',source_detail,
        'createdAt',created_at,'updatedAt',updated_at) FROM novel_review_issues
        WHERE project_id=?1 AND ((?4=1 AND chapter_id=?2) OR (?4=0 AND revision_id=?3)) ORDER BY id")?;
    let raw = stmt.query_map(
        params![project, chapter, id, action == ManuscriptAction::Restore],
        |row| row.get::<_, String>(0),
    )?;
    raw.map(|row| {
        serde_json::from_str(&row?).map_err(|_| AppError::Validation("审校关联无法读取".into()))
    })
    .collect()
}

pub fn manuscript_action_preview_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    action: ManuscriptAction,
) -> AppResult<Value> {
    let row:Option<(String,String)>=conn.query_row("SELECT chapter_id,content FROM novel_manuscript_revisions WHERE project_id=?1 AND id=?2",params![project,id],|row|Ok((row.get(0)?,row.get(1)?))).optional()?;
    let (chapter, content) = row.ok_or_else(|| AppError::NotFound("正文快照不可访问".into()))?;
    read_chapter_summary_in_project(conn, project, &chapter)?;
    let (project_status, project_revision): (String, i64) = conn.query_row(
        "SELECT status,revision FROM workspace_projects WHERE id=?1",
        [project],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let project_read_only = project_status != "active";
    let list = revision_list_in_conn(conn, project, &chapter)?;
    let target = read_revision_meta(conn, project, id, &list.chapter.content_sha256)?;
    let actual_hash = content_hash(&content);
    let integrity_valid = actual_hash == target.content_sha256;
    if action == ManuscriptAction::Restore && !integrity_valid {
        return Err(AppError::Validation(
            "正文快照校验失败，不能恢复损坏内容".into(),
        ));
    }
    let latest = list
        .revisions
        .first()
        .map(|row| json!({"id":row.id,"revisionNo":row.revision_no}));
    let bindings = review_bindings(conn, project, &chapter, id, action)?;
    let (exports, feedback) = if action == ManuscriptAction::Delete {
        manuscript_delivery_bindings(conn, project, id)?
    } else {
        (Vec::new(), Vec::new())
    };
    let pending_feedback = feedback.iter().filter(|row| row["blocksDelete"] == true).count();
    let apply_protected = action == ManuscriptAction::Delete &&
        crate::commands::novel_annotation_revision_apply::snapshot_protected(conn, project, id)?;
    let (retired, merge_protected) = merge_revision_state(conn, project, &chapter, id)?;
    let fingerprint = json!({"projectId":project,"target":target,"chapter":list.chapter,"latest":latest,
        "reviewBindings":bindings,"exportBindings":exports,"betaReadBindings":feedback,
        "actualContentHash":actual_hash,"annotationApplyProtected":apply_protected,
        "mergeHistoryProtected":merge_protected,"retiredChapter":retired,
        "projectStatus":project_status,"projectRevision":project_revision});
    let hash = idempotency::fingerprint(action.operation(), &fingerprint);
    let summaries = bindings
        .iter()
        .map(|row| json!({"id":row["id"],"title":row["title"],"status":row["status"]}))
        .collect::<Vec<_>>();
    Ok(
        json!({"projectId":project,"target":target,"chapter":list.chapter,"latest":latest,
        "integrityValid":integrity_valid,"reviewBindings":summaries,"previewHash":hash,
        "exportBindings":exports,"betaReadBindings":feedback,
        "impact":{"reviewReferencesCleared":if action==ManuscriptAction::Delete {bindings.len()}else{0},
        "exportReferencesRetained":exports.len(),"betaFeedbackReferences":feedback.len(),
        "pendingBetaFeedbackBlocked":pending_feedback,
        "reviewLocationsMayChange":if action==ManuscriptAction::Restore {bindings.len()}else{0},
        "preRestoreSnapshotsCreated":if action==ManuscriptAction::Restore {1}else{0},
        "annotationApplyProtected":apply_protected,
        "mergeHistoryProtected":merge_protected,"retiredChapter":retired,
        "projectReadOnly":project_read_only,
        "canDelete":!project_read_only && !merge_protected && !apply_protected && pending_feedback==0 && list.revisions.first().is_some_and(|row|row.id!=id),
        "canRestore":!project_read_only && !retired && integrity_valid && !target.matches_current && list.chapter.revision_count<MAX_REVISIONS_PER_CHAPTER}}),
    )
}
pub fn require_manuscript_action_preview(
    conn: &Connection,
    project: &str,
    id: &str,
    action: ManuscriptAction,
    revision: i64,
    hash: &str,
) -> AppResult<Value> {
    let current = manuscript_action_preview_in_conn(conn, project, id, action)?;
    let (scope, error) = match action {
        ManuscriptAction::Restore => ("chapter", "正文、历史或审校关联已变化，请重新预览恢复"),
        ManuscriptAction::Delete => ("target", "正文历史、审校或试读关联已变化，请重新预览删除"),
    };
    if current["previewHash"].as_str() != Some(hash)
        || current[scope]["revision"].as_i64() != Some(revision)
    {
        return Err(AppError::Conflict(error.into()));
    }
    Ok(current)
}

pub fn revision_read_impl(
    db: &Db,
    project: &str,
    id: &str,
    action: Option<ManuscriptAction>,
) -> AppResult<Value> {
    let Some(action) = action else {
        return Ok(json!(revision_get_impl(db, project, id)?));
    };
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = manuscript_action_preview_in_conn(&tx, project, id, action)?;
        tx.commit()?;
        Ok(value)
    })
}

#[cfg(test)]
mod project_lifecycle_tests {
    use super::*;
    use crate::commands::project_workspace::{
        novel_chapter_save_content_impl, novel_chapter_save_impl, workspace_project_save_impl,
        workspace_project_set_status_impl,
    };

    #[test]
    fn archive_blocks_history_actions_and_reopen_requires_new_preview() {
        let db = Db::open_in_memory().unwrap();
        let project = workspace_project_save_impl(
            &db, None, "History lifecycle".into(), "novel".into(), None, None, None,
        ).unwrap().id;
        let chapter = novel_chapter_save_impl(
            &db, None, project.clone(), None, "Chapter".into(), None,
        ).unwrap().id;
        novel_chapter_save_content_impl(&db, &chapter, "earlier body".into()).unwrap();
        let snapshot = || revision_create_impl(&db, &project, &chapter, NovelManuscriptRevisionDraft {
            source: "manual".into(), note: String::new(),
        }).unwrap().id;
        let first = snapshot();
        novel_chapter_save_content_impl(&db, &chapter, "latest body".into()).unwrap();
        let second = snapshot();
        let read = |action| revision_read_impl(&db, &project, &first, Some(action)).unwrap();
        let initial_restore = read(ManuscriptAction::Restore);
        let initial_delete = read(ManuscriptAction::Delete);
        assert_eq!(initial_restore["impact"]["canRestore"], true);
        assert_eq!(initial_delete["impact"]["canDelete"], true);
        let restore = |preview: &Value| revision_restore_checked_impl(
            &db, &project, &first, preview["chapter"]["contentSha256"].as_str().unwrap(),
            preview["chapter"]["revision"].as_i64(), preview["previewHash"].as_str(),
        );
        let delete = |preview: &Value| revision_delete_checked_impl(
            &db, &project, &first, preview["target"]["revision"].as_i64(),
            preview["chapter"]["historyRevision"].as_i64(), preview["previewHash"].as_str(),
        );
        let before = serde_json::to_value(revision_list_impl(&db, &project, &chapter).unwrap()).unwrap();
        workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
        let archived_restore = read(ManuscriptAction::Restore);
        let archived_delete = read(ManuscriptAction::Delete);
        assert_eq!(archived_restore["impact"]["projectReadOnly"], true);
        assert_eq!(archived_restore["impact"]["canRestore"], false);
        assert_eq!(archived_delete["impact"]["canDelete"], false);
        assert!(restore(&archived_restore).is_err());
        assert!(delete(&archived_delete).is_err());
        assert_eq!(revision_get_impl(&db, &project, &first).unwrap().content, "earlier body");
        assert_eq!(serde_json::to_value(revision_list_impl(&db, &project, &chapter).unwrap()).unwrap(), before);

        workspace_project_set_status_impl(&db, &project, "active".into()).unwrap();
        assert!(matches!(restore(&initial_restore), Err(AppError::Conflict(_))));
        assert!(matches!(delete(&initial_delete), Err(AppError::Conflict(_))));
        assert_eq!(serde_json::to_value(revision_list_impl(&db, &project, &chapter).unwrap()).unwrap(), before);
        let fresh = read(ManuscriptAction::Restore);
        assert_eq!(fresh["impact"]["projectReadOnly"], false);
        assert_eq!(fresh["impact"]["canRestore"], true);
        restore(&fresh).unwrap();
        assert_eq!(revision_get_impl(&db, &project, &second).unwrap().content, "latest body");
        let fresh = read(ManuscriptAction::Delete);
        assert_eq!(fresh["impact"]["canDelete"], true);
        delete(&fresh).unwrap();
        assert!(revision_get_impl(&db, &project, &first).is_err());
    }
}