use std::sync::Arc;

use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{search_document_impl, search_impl, SearchDocument, SearchPage, SearchScope};

#[tauri::command]
pub async fn novel_text_search(
    db: State<'_, Arc<Db>>,
    project_id: String,
    query: String,
    scope: SearchScope,
    cursor: Option<String>,
    limit: Option<u32>,
) -> AppResult<SearchPage> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        search_impl(&db, &project_id, &query, scope, cursor.as_deref(), limit)
    })
    .await
    .map_err(|_| AppError::Validation("全文搜索未能完成，请重试".into()))?
}

#[tauri::command]
pub async fn novel_text_search_source(
    db: State<'_, Arc<Db>>,
    project_id: String,
    kind: String,
    id: String,
    content_hash: String,
) -> AppResult<SearchDocument> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let source = search_document_impl(&db, &project_id, &kind, &id)?;
        if source.content_hash != content_hash {
            return Err(AppError::Conflict("资料已变化，请重新搜索后再打开原文".into()));
        }
        Ok(source)
    })
    .await
    .map_err(|_| AppError::Validation("原文读取未能完成，请重试".into()))?
}
