//! Desktop CRUD of ordinary synced annotations. No manuscript writes.
use crate::mobile_sync::sync::{self, PushResponse, SyncChange, SyncOp};
use crate::{
    db::Db,
    error::{AppError, AppResult},
};
use serde_json::{Map, Value};
use std::sync::Arc;
use tauri::State;

// The UI must verify support before sending or retrying a nine-key capture.
// Old hosts do not expose this command. A missing/corrupt schema guard is not support.
#[tauri::command]
pub fn novel_annotation_kind_version(db: State<'_,Arc<Db>>) -> AppResult<Option<u32>> {
    db.with_read(sync::annotation_kind_version)
}

#[tauri::command]
pub fn novel_annotation_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
) -> AppResult<Vec<SyncChange>> {
    db.with_conn(|conn| sync::list_annotations(conn, &project_id, &chapter_id))
}

#[tauri::command]
pub fn novel_annotation_write(
    db: State<'_, Arc<Db>>,
    project_id: String,
    chapter_id: String,
    id: String,
    operation_id: String,
    base_revision: i64,
    fields: Map<String, Value>,
    deleted: bool,
) -> AppResult<PushResponse> {
    if fields.get("projectId").and_then(Value::as_str) != Some(project_id.as_str())
        || fields.get("chapterId").and_then(Value::as_str) != Some(chapter_id.as_str())
    {
        return Err(AppError::Validation("批注来源不一致".into()));
    }
    let op = SyncOp {
        op_id: operation_id,
        entity: "novel_annotation".into(),
        id,
        base_rev: base_revision,
        patch: fields,
        deleted,
        base_fields: Map::new(),
    };
    sync::apply_push(&db, "desktop:local", &[op])
}
