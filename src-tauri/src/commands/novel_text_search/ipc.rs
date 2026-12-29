use std::sync::Arc;

use tauri::State;

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::{
    index_status_impl, rebuild_index_impl, search_document_impl,
    search_with_external_root_impl, ManuscriptFilter, SearchDocument,
    SearchIndexRebuildPage, SearchIndexStatus, SearchPage, SearchScope,
};

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn novel_text_search(
    db: State<'_, Arc<Db>>,
    project_id: String,
    query: String,
    scope: SearchScope,
    cursor: Option<String>,
    limit: Option<u32>,
    manuscript_filter: Option<ManuscriptFilter>,
    external_root_id: Option<String>,
) -> AppResult<SearchPage> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        search_with_external_root_impl(
            &db,
            &project_id,
            &query,
            scope,
            cursor.as_deref(),
            limit,
            manuscript_filter.as_ref(),
            external_root_id.as_deref(),
        )
    })
    .await
    .map_err(|_| AppError::Validation("全文搜索未能完成，请重试".into()))?
}

#[tauri::command]
pub async fn novel_text_search_index_status(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<SearchIndexStatus> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || index_status_impl(&db, &project_id))
        .await
        .map_err(|_| AppError::Validation("全文索引状态读取未能完成，请重试".into()))?
}

#[tauri::command]
pub async fn novel_text_search_rebuild_index(
    db: State<'_, Arc<Db>>,
    project_id: String,
    cursor: Option<String>,
    batch_size: Option<u32>,
) -> AppResult<SearchIndexRebuildPage> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        rebuild_index_impl(&db, &project_id, cursor.as_deref(), batch_size)
    })
    .await
    .map_err(|_| AppError::Validation("全文索引重建未能完成，请重试".into()))?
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
            let detail = if kind == "chapter" {
                "正文已变化，请重新搜索后再定位"
            } else {
                "资料已变化，请重新搜索后再打开原文"
            };
            return Err(AppError::Conflict(detail.into()));
        }
        Ok(source)
    })
    .await
    .map_err(|_| AppError::Validation("原文读取未能完成，请重试".into()))?
}
