//! 行动中心命令层：聚合读取、批量确认、跳回 Agent 会话。

use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};

use crate::actions::{self, ActionFeed, ActionFilter};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::navigation::NavigationResult;

/// 行动数据跨 WebView 失效事件：只通知“旧数据已失效”，不带条目正文。
pub(crate) const ACTIONS_DATA_INVALIDATED_EVENT: &str = "actions-data-invalidated";

fn broadcast_actions_invalidated(app: &AppHandle, operation: &'static str, changed: usize) {
    // 无实际修改或命令失败都不广播；事件投递失败只影响其他窗口的即时刷新，
    // 不影响已经成功的数据库写入，故不让 emit 失败反向污染命令结果。
    if changed == 0 {
        return;
    }
    let _ = app.emit(
        ACTIONS_DATA_INVALIDATED_EVENT,
        serde_json::json!({ "operation": operation, "changed": changed }),
    );
}

#[tauri::command]
pub fn actions_feed(db: State<'_, Arc<Db>>, filter: Option<ActionFilter>) -> AppResult<ActionFeed> {
    actions::feed(&db, &filter.unwrap_or_default())
}

#[tauri::command]
pub fn actions_ack(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    event_ids: Vec<String>,
) -> AppResult<usize> {
    let changed = actions::ack(&db, &event_ids)?;
    broadcast_actions_invalidated(&app, "ack", changed);
    Ok(changed)
}

#[tauri::command]
pub fn actions_unack(
    app: AppHandle,
    db: State<'_, Arc<Db>>,
    event_ids: Vec<String>,
) -> AppResult<usize> {
    let changed = actions::unack(&db, &event_ids)?;
    broadcast_actions_invalidated(&app, "unack", changed);
    Ok(changed)
}

/// 跳回 Agent 会话：复用既有 resume_session（能力不足时如实降级），
/// 并把结果写入导航流水供「应用管理」回看。
#[tauri::command]
pub fn actions_open_session(
    db: State<'_, Arc<Db>>,
    source_id: String,
    session_id: String,
) -> AppResult<NavigationResult> {
    crate::agents::validate_session_id(&session_id)?;
    // 设置读取失败不能静默用默认值导航：可能打开错误的编辑器/会话，直接向上返回可诊断错误
    let settings = crate::db::Settings::load(&db)?;
    let r = crate::navigation::agent_navigation::resume_session(
        &db,
        &source_id,
        &session_id,
        &settings,
    );
    crate::navigation::target_resolver::write_log(
        &db,
        &r,
        &format!("{}:{}", source_id, session_id),
    );
    if r.success {
        Ok(r)
    } else {
        Err(AppError::Agent(
            r.reason.unwrap_or_else(|| "跳转失败".into()),
        ))
    }
}
