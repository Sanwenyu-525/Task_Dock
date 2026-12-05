//! 恢复/删除正文快照：预览包含正文版本、历史与关联审校证据，响应与变更同事务。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use super::{manuscripts::RESOURCE, DeleteInput};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_revisions as business,
    db::Db,
    error::{AppError, AppResult},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub use business::ManuscriptAction;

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

pub fn preview_manuscript_action(
    db: &Db,
    p: &Principal,
    project: &str,
    id: &str,
    action: ManuscriptAction,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::manuscript_action_preview_in_conn(conn, &project, id, action)
            .map_err(hide_missing_resource)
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
            business::require_manuscript_action_preview(
                conn, &project, &input.id, ManuscriptAction::Restore, input.expected_revision, &input.preview_hash,
            ).map_err(hide_missing_resource)?;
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
            let current = business::require_manuscript_action_preview(
                conn, &project, &input.id, ManuscriptAction::Delete, input.expected_revision, &input.preview_hash,
            ).map_err(hide_missing_resource)?;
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
