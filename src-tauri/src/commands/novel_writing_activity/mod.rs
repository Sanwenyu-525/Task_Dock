//! 作者桌面正文保存活动；与故事时间线和 Agent 正文写入分离。
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::sync::Arc;
use tauri::State;

mod store;
mod time;
pub(crate) use store::record_desktop_save_in_conn;
pub use store::{clear_in_conn, clear_preview_in_conn, get_in_conn, settings_save_in_conn};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WritingActivitySettings {
    pub enabled: bool,
    pub timezone: String,
}

impl Default for WritingActivitySettings {
    fn default() -> Self {
        Self {
            enabled: true,
            timezone: "system".into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WritingActivityDay {
    pub date: String,
    pub net_words: i64,
    pub save_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WritingActivitySnapshot {
    pub settings: WritingActivitySettings,
    pub today: String,
    pub month: String,
    pub days: Vec<WritingActivityDay>,
    pub streak: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WritingActivityClearResult {
    pub deleted: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WritingActivityClearPreview {
    pub count: u64,
    pub preview_hash: String,
}

#[tauri::command]
pub fn novel_writing_activity_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
    month: Option<String>,
) -> AppResult<WritingActivitySnapshot> {
    db.with_read(|conn| {
        // 多个读查询共用快照，避免正文自动保存穿插导致天数与连写结果不一致。
        let tx = conn.unchecked_transaction()?;
        get_in_conn(&tx, &project_id, month.as_deref())
    })
}

#[tauri::command]
pub fn novel_writing_activity_settings_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    enabled: bool,
    timezone: String,
) -> AppResult<WritingActivitySettings> {
    db.with_transaction(|conn| settings_save_in_conn(conn, &project_id, enabled, &timezone))
}

#[tauri::command]
pub fn novel_writing_activity_clear(
    db: State<'_, Arc<Db>>,
    project_id: String,
    date: Option<String>,
) -> AppResult<WritingActivityClearResult> {
    db.with_transaction(|conn| clear_in_conn(conn, &project_id, date.as_deref()))
}

#[cfg(test)]
mod tests;
