//! 灵感候选与正式立项：原笔记弱引用，候选原样稿独立于首章后续编辑。
use crate::db::Db;
use crate::error::{AppError, AppResult};
use std::sync::Arc;
use tauri::{Emitter, State};

mod adopt;
mod store;
mod types;
pub use adopt::adopt_impl;
pub use store::{get_impl, save_impl};
pub use types::{CandidateDecision, NovelCandidate, SaveCandidate};

#[cfg(test)]
mod tests;

#[tauri::command]
pub async fn novel_candidate_get(
    db: State<'_, Arc<Db>>,
    note_id: String,
) -> AppResult<Option<NovelCandidate>> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || get_impl(&db, &note_id))
        .await
        .map_err(|_| AppError::Unavailable("候选读取未能完成".into()))?
}

#[tauri::command]
pub async fn novel_candidate_save(
    db: State<'_, Arc<Db>>,
    note_id: String,
    sample: String,
    research_note_ids: Vec<String>,
    status: String,
    reason: String,
    expected_revision: i64,
) -> AppResult<NovelCandidate> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || {
        save_impl(
            &db,
            SaveCandidate {
                note_id,
                sample,
                research_note_ids,
                status,
                reason,
                expected_revision,
            },
        )
    })
    .await
    .map_err(|_| AppError::Unavailable("候选保存未能完成，请重新读取确认结果".into()))?
}

#[tauri::command]
pub async fn novel_candidate_adopt(
    app: tauri::AppHandle,
    db: State<'_, Arc<Db>>,
    note_id: String,
    project_name: String,
    reason: String,
    expected_revision: i64,
) -> AppResult<NovelCandidate> {
    let db = Arc::clone(db.inner());
    let candidate = tauri::async_runtime::spawn_blocking(move || {
        adopt_impl(&db, &note_id, &project_name, &reason, expected_revision)
    })
    .await
    .map_err(|_| AppError::Unavailable("立项未能完成，请重新读取候选确认结果".into()))??;
    // 笔记入口没有项目选择器；包括当前工作台在内的订阅者均需重读列表。
    let _ = app.emit("workspace-projects-changed", ());
    Ok(candidate)
}
