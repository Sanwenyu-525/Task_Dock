//! Wiki 桌面 IPC 薄壳；不暴露到 MCP 或 Agent。

use super::*;
use crate::capability::knowledge::wiki::{
    self, WikiPage, WikiPageDeleteResult, WikiPageInput, WikiPageList, WikiPagePatch,
};

#[tauri::command]
pub async fn capability_wiki_page_list(
    db: State<'_, Arc<Db>>,
    kb_id: String,
    scope: String,
    project_id: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> AppResult<WikiPageList> {
    let db = db.inner().clone();
    blocking(move || {
        wiki::list_pages_impl(
            &db,
            &kb_id,
            &scope,
            project_id.as_deref(),
            offset.unwrap_or(0),
            limit.unwrap_or(50),
        )
    })
    .await
}

#[tauri::command]
pub async fn capability_wiki_page_get(
    db: State<'_, Arc<Db>>,
    page_id: String,
    scope: String,
    project_id: Option<String>,
) -> AppResult<WikiPage> {
    let db = db.inner().clone();
    blocking(move || wiki::get_page_impl(&db, &page_id, &scope, project_id.as_deref())).await
}

#[tauri::command]
pub async fn capability_wiki_page_create(
    db: State<'_, Arc<Db>>,
    input: WikiPageInput,
    scope: String,
    project_id: Option<String>,
) -> AppResult<WikiPage> {
    let db = db.inner().clone();
    blocking(move || wiki::create_page_impl(&db, input, &scope, project_id.as_deref())).await
}

#[tauri::command]
pub async fn capability_wiki_page_update(
    db: State<'_, Arc<Db>>,
    page_id: String,
    input: WikiPagePatch,
    scope: String,
    project_id: Option<String>,
) -> AppResult<WikiPage> {
    let db = db.inner().clone();
    blocking(move || wiki::update_page_impl(&db, &page_id, input, &scope, project_id.as_deref()))
        .await
}

#[tauri::command]
pub async fn capability_wiki_page_delete(
    db: State<'_, Arc<Db>>,
    page_id: String,
    expected_revision: i64,
    scope: String,
    project_id: Option<String>,
) -> AppResult<WikiPageDeleteResult> {
    let db = db.inner().clone();
    blocking(move || {
        wiki::delete_page_impl(
            &db,
            &page_id,
            expected_revision,
            &scope,
            project_id.as_deref(),
        )
    })
    .await
}
