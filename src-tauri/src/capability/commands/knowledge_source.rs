//! 来源新鲜度 IPC：文件读取与事务更新在阻塞线程执行。

use super::*;
use crate::capability::knowledge::KnowledgeSourceCheck;

#[tauri::command]
pub async fn capability_document_check_source(
    db: State<'_, Arc<Db>>,
    doc_id: String,
    project_id: Option<String>,
) -> AppResult<KnowledgeSourceCheck> {
    let db = db.inner().clone();
    let dir = knowledge::profile_data_dir(&db)?;
    blocking(move || {
        knowledge::check_document_source_impl(&db, &dir, &doc_id, project_id.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn capability_document_update_from_source(
    db: State<'_, Arc<Db>>,
    doc_id: String,
    expected_source_hash: String,
    expected_indexed_hash: String,
    project_id: Option<String>,
) -> AppResult<KnowledgeDocument> {
    let db = db.inner().clone();
    let dir = knowledge::profile_data_dir(&db)?;
    blocking(move || {
        knowledge::update_document_from_source_impl(
            &db,
            &dir,
            &doc_id,
            &expected_source_hash,
            &expected_indexed_hash,
            project_id.as_deref(),
        )
    })
    .await
}
