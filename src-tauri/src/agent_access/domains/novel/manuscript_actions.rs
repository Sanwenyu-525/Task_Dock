//! 恢复/删除正文快照：预览包含正文版本、历史与关联审校证据，响应与变更同事务。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use super::{
    manuscripts::{require_chapter, RESOURCE},
    DeleteInput,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_revisions as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Eq)]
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
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreManuscriptInput {
    pub id: String,
    /// 恢复写入的是当前章节，预期版本对应 preview.chapter.revision。
    pub expected_revision: i64,
    pub expected_content_sha256: String,
    pub preview_hash: String,
    pub confirm: bool,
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

fn preview(
    conn: &Connection,
    project: &str,
    id: &str,
    action: ManuscriptAction,
) -> AppResult<Value> {
    let row:Option<(String,String)>=conn.query_row("SELECT chapter_id,content FROM novel_manuscript_revisions WHERE project_id=?1 AND id=?2",params![project,id],|row|Ok((row.get(0)?,row.get(1)?))).optional()?;
    let (chapter, content) =
        row.ok_or_else(|| hide_missing_resource(AppError::NotFound("正文快照不可访问".into())))?;
    require_chapter(conn, project, &chapter)?;
    let list = business::revision_list_in_conn(conn, project, &chapter)?;
    let target = business::read_revision_meta(conn, project, id, &list.chapter.content_sha256)
        .map_err(hide_missing_resource)?;
    let actual_hash = business::content_hash(&content);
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
    let fingerprint = json!({"projectId":project,"target":target,"chapter":list.chapter,"latest":latest,
        "reviewBindings":bindings,"actualContentHash":actual_hash});
    let hash = idempotency::fingerprint(action.operation(), &fingerprint);
    let summaries = bindings
        .iter()
        .map(|row| json!({"id":row["id"],"title":row["title"],"status":row["status"]}))
        .collect::<Vec<_>>();
    Ok(
        json!({"projectId":project,"target":target,"chapter":list.chapter,"latest":latest,
        "integrityValid":integrity_valid,"reviewBindings":summaries,"previewHash":hash,
        "impact":{"reviewReferencesCleared":if action==ManuscriptAction::Delete {bindings.len()}else{0},
        "reviewLocationsMayChange":if action==ManuscriptAction::Restore {bindings.len()}else{0},
        "preRestoreSnapshotsCreated":if action==ManuscriptAction::Restore {1}else{0},
        "canDelete":list.revisions.first().is_some_and(|row|row.id!=id),
        "canRestore":integrity_valid && !target.matches_current && list.chapter.revision_count<business::MAX_REVISIONS_PER_CHAPTER}}),
    )
}
pub fn preview_manuscript_action(
    db: &Db,
    p: &Principal,
    project: &str,
    id: &str,
    action: ManuscriptAction,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        preview(conn, &project, id, action)
    })
}
pub fn restore_manuscript(
    db: &Db,
    p: &Principal,
    project: &str,
    input: RestoreManuscriptInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        ManuscriptAction::Restore.operation(),
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("正文恢复须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("恢复正文必须明确 confirm=true".into()));
            }
            let current = preview(conn, &project, &input.id, ManuscriptAction::Restore)?;
            if current["previewHash"].as_str() != Some(input.preview_hash.as_str())
                || current["chapter"]["revision"].as_i64() != Some(input.expected_revision)
            {
                return Err(AppError::Conflict(
                    "正文、历史或审校关联已变化，请重新预览恢复".into(),
                ));
            }
            let saved = business::revision_restore_in_conn(
                conn,
                &project,
                &input.id,
                &input.expected_content_sha256,
                Some(input.expected_revision),
                p,
            )?;
            // 恢复的主要变更对象是章节，正文编辑器必须能收到外部章节 Operation。
            stacked.record_operation(conn, "novel.chapter", &saved.chapter.id)?;
            Ok(json!(saved))
        },
    )
}
pub fn delete_manuscript(
    db: &Db,
    p: &Principal,
    project: &str,
    input: DeleteInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        ManuscriptAction::Delete.operation(),
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("快照删除须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            if !input.confirm {
                return Err(AppError::Validation("删除快照必须明确 confirm=true".into()));
            }
            let current = preview(conn, &project, &input.id, ManuscriptAction::Delete)?;
            if current["previewHash"].as_str() != Some(input.preview_hash.as_str())
                || current["target"]["revision"].as_i64() != Some(input.expected_revision)
            {
                return Err(AppError::Conflict(
                    "正文历史或审校关联已变化，请重新预览删除".into(),
                ));
            }
            let chapter = current["target"]["chapterId"].as_str().unwrap();
            business::revision_delete_in_conn(
                conn,
                &project,
                &input.id,
                Some(input.expected_revision),
                current["chapter"]["historyRevision"].as_i64(),
                p,
            )?;
            let revision = business::snapshot_version(conn, &input.id, "")?;
            stacked.record_operation(conn, RESOURCE, &input.id)?;
            Ok(
                json!({"id":input.id,"projectId":project,"chapterId":chapter,"deleted":true,"revision":revision,
                "historyRevision":business::history_version(conn,chapter)?,"impact":current["impact"],"previewHash":input.preview_hash}),
            )
        },
    )
}
