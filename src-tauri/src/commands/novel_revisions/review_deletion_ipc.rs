use super::*;
use crate::agent_access::{domains::novel, store::NoGuard, Principal, Source};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewDeletionPreviewRequest {
    kind: String,
    id: String,
}

pub(super) fn review_read_impl(
    db: &Db,
    project: &str,
    delete_preview: Option<ReviewDeletionPreviewRequest>,
) -> AppResult<serde_json::Value> {
    let Some(target) = delete_preview else {
        return Ok(serde_json::json!(review_snapshot_impl(db, project)?));
    };
    let kind = novel::ReviewKind::from_cli(&target.kind)
        .ok_or_else(|| AppError::Validation("无效的审校删除预览类型".into()))?;
    novel::preview_review_deletion(db, &Principal::local(Source::Ui), project, kind, &target.id)
}

pub(super) fn review_delete_with_preview(
    db: &Db,
    project: &str,
    id: String,
    kind: novel::ReviewKind,
    expected_revision: Option<i64>,
    preview_hash: Option<String>,
) -> AppResult<()> {
    let Some(preview_hash) = preview_hash else {
        return match kind {
            novel::ReviewKind::Round => {
                review_round_delete_checked_impl(db, project, &id, expected_revision)
            }
            novel::ReviewKind::Issue => {
                review_issue_delete_checked_impl(db, project, &id, expected_revision)
            }
        };
    };
    let expected_revision =
        expected_revision.ok_or_else(|| AppError::Validation("审校删除预览需要版本".into()))?;
    novel::delete_review(
        db,
        &Principal::local(Source::Ui),
        project,
        kind,
        novel::DeleteInput {
            id,
            expected_revision,
            preview_hash,
            confirm: true,
        },
        &uuid::Uuid::new_v4().to_string(),
        &NoGuard,
    )?;
    Ok(())
}
