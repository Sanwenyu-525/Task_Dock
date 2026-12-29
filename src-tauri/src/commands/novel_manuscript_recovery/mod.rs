//! 正文本机检查点：独立于权威正文、版本历史、导出和跨设备备份。
use crate::db::Db;
use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{Manager, State, Window};

mod sessions;
pub mod store;
mod types;
pub use types::{RecoveryDetail, RecoveryMeta, RecoveryWrite};
pub const MIGRATION_SQL: &str = include_str!("migration.sql");

static SESSIONS: OnceLock<Mutex<sessions::Sessions>> = OnceLock::new();

fn sessions(window: &Window) -> std::sync::MutexGuard<'static, sessions::Sessions> {
    let mut registry = SESSIONS
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    registry.prune_windows(|label| window.app_handle().get_webview_window(label).is_some());
    registry
}

fn uuid(value: &str) -> AppResult<()> {
    uuid::Uuid::parse_str(value)
        .map(|_| ())
        .map_err(|_| AppError::Validation("恢复草稿会话标识无效".into()))
}

#[derive(Serialize)]
pub struct RecoveryList {
    pub items: Vec<RecoveryMeta>,
}

#[tauri::command]
pub fn novel_manuscript_recovery_list(
    db: State<'_, Arc<Db>>,
    window: Window,
    project_id: String,
    chapter_id: String,
    editor_id: Option<String>,
    view_session_id: Option<String>,
    release_editor_id: Option<String>,
) -> AppResult<RecoveryList> {
    let mut owners = sessions(&window);
    db.with_read(|conn| store::ensure_scope(conn, &project_id, &chapter_id, false))?;
    if editor_id.is_some() || release_editor_id.is_some() {
        let view = view_session_id
            .as_deref()
            .ok_or_else(|| AppError::Validation("缺少页面会话标识".into()))?;
        uuid(view)?;
        if let Some(id) = release_editor_id.as_deref() {
            uuid(id)?;
            owners.release(window.label(), view, &project_id, &chapter_id, id);
        }
        if let Some(id) = editor_id.as_deref() {
            uuid(id)?;
            if !owners.same_editor(window.label(), view, &project_id, &chapter_id, id) {
                let exists =
                    db.with_read(|conn| {
                        Ok(conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM novel_manuscript_recovery_drafts WHERE id=?1)",
                    [id], |row| row.get::<_, bool>(0))?)
                    })?;
                if exists {
                    return Err(AppError::Conflict(
                        "恢复草稿标识已使用，请重新打开章节".into(),
                    ));
                }
            }
            owners.register(window.label(), view, &project_id, &chapter_id, id)?;
        }
    }
    let released = owners.reclaimable_ids();
    db.with_transaction(|conn| store::prune_cleared_in_conn(conn, &released))?;
    owners.reclaimed(&released);
    let mut items = db.with_read(|conn| store::list_in_conn(conn, &project_id, &chapter_id))?;
    for item in &mut items {
        item.owner_active = owners.active(&item.id);
    }
    Ok(RecoveryList { items })
}

#[tauri::command]
pub fn novel_manuscript_recovery_get(
    db: State<'_, Arc<Db>>,
    window: Window,
    project_id: String,
    chapter_id: String,
    id: String,
    expected_sequence: i64,
) -> AppResult<RecoveryDetail> {
    let owners = sessions(&window);
    let mut detail = db.with_read(|conn| {
        store::get_in_conn(conn, &project_id, &chapter_id, &id, expected_sequence)
    })?;
    detail.meta.owner_active = owners.active(&id);
    Ok(detail)
}

#[tauri::command]
pub fn novel_manuscript_recovery_write(
    db: State<'_, Arc<Db>>,
    window: Window,
    project_id: String,
    chapter_id: String,
    id: String,
    sequence: i64,
    base_sha256: String,
    content: String,
    selection_start: i64,
    selection_end: i64,
    scroll_top: f64,
) -> AppResult<RecoveryMeta> {
    let owners = sessions(&window);
    if !owners.owns(window.label(), &project_id, &chapter_id, &id) {
        return Err(AppError::Conflict(
            "正文编辑器会话已失效，请重新打开章节".into(),
        ));
    }
    let input = RecoveryWrite {
        project_id,
        chapter_id,
        id,
        sequence,
        base_sha256,
        content,
        selection_start,
        selection_end,
        scroll_top,
    };
    let mut meta = db.with_transaction(|conn| store::write_in_conn(conn, &input))?;
    meta.owner_active = true;
    Ok(meta)
}

fn ensure_clear_owner(
    owners: &sessions::Sessions,
    window_label: &str,
    project_id: &str,
    chapter_id: &str,
    id: &str,
    editor_id: Option<&str>,
) -> AppResult<()> {
    if owners.active(id)
        && (editor_id != Some(id) || !owners.owns(window_label, project_id, chapter_id, id))
    {
        return Err(AppError::Conflict(
            "恢复草稿仍在其他编辑器中使用，不能丢弃".into(),
        ));
    }
    Ok(())
}

/// 明确由用户选择丢弃恢复副本；不得用作自动保存后的清理。
#[tauri::command]
pub fn novel_manuscript_recovery_clear(
    db: State<'_, Arc<Db>>,
    window: Window,
    project_id: String,
    chapter_id: String,
    id: String,
    expected_sequence: i64,
    editor_id: Option<String>,
) -> AppResult<()> {
    let mut owners = sessions(&window);
    ensure_clear_owner(
        &owners,
        window.label(),
        &project_id,
        &chapter_id,
        &id,
        editor_id.as_deref(),
    )?;
    db.with_transaction(|conn| {
        store::clear_in_conn(conn, &project_id, &chapter_id, &id, expected_sequence)
    })?;
    owners.note_inactive_clear(&id);
    Ok(())
}

/// 保存成功或相同恢复稿预览后的自动清理：正式正文与恢复稿必须仍完全一致。
#[tauri::command]
pub fn novel_manuscript_recovery_clear_saved(
    db: State<'_, Arc<Db>>,
    window: Window,
    project_id: String,
    chapter_id: String,
    id: String,
    expected_sequence: i64,
    editor_id: Option<String>,
    expected_formal_sha256: String,
    expected_recovery_sha256: String,
) -> AppResult<()> {
    let mut owners = sessions(&window);
    ensure_clear_owner(
        &owners,
        window.label(),
        &project_id,
        &chapter_id,
        &id,
        editor_id.as_deref(),
    )?;
    db.with_transaction(|conn| {
        store::clear_saved_in_conn(
            conn,
            &project_id,
            &chapter_id,
            &id,
            expected_sequence,
            &expected_formal_sha256,
            &expected_recovery_sha256,
        )
    })?;
    owners.note_inactive_clear(&id);
    Ok(())
}

#[cfg(test)]
mod tests;
