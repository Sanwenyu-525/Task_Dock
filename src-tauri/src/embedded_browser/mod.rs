//! 工作台内嵌浏览器（大窗口一级模块「浏览器」的后端）。
//!
//! 与 `docs/apps/browser/`（网址管理与外部浏览器启动器）相互独立：本模块用子 WebView2
//! 在 `workspace` 大窗口内渲染真实网页，不改变现有网址的存储与外部打开方式。
//! 约束与验收见 `docs/features/embedded-browser/README.md` 与 ADR-0046。

pub mod audio;
pub mod blank;
pub mod context_menu;
pub mod downloads;
pub mod find;
pub mod history;
pub mod manager;
pub mod popups;
pub mod search;
pub mod session;
pub mod shortcuts;
pub mod url;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::db::Db;
use crate::error::{AppError, AppResult};
pub use manager::BrowserState;

/// 地址栏输入 → 可打开 URL（网址规范化或按指定/默认 Google 搜索引擎搜索）；
/// 与 toolbox/起始页共用同一规则；`engine` 省略或非法时回退 Google。
#[tauri::command]
pub fn browser_resolve_input(input: String, engine: Option<String>) -> AppResult<String> {
    let engine = engine
        .as_deref()
        .and_then(search::SearchEngine::from_id)
        .unwrap_or(search::SearchEngine::Google);
    url::normalize_address_input_for_engine(&input, engine)
}

/// 读取当前搜索引擎 id（v21）：设置键缺失/损坏/未知时回退 `google`。
#[tauri::command]
pub fn browser_search_engine_get(db: State<'_, Arc<Db>>) -> AppResult<String> {
    let raw = db.get_setting(search::SEARCH_ENGINE_SETTING_KEY)?;
    let engine = raw
        .as_ref()
        .and_then(|value| value.as_str())
        .and_then(search::SearchEngine::from_id)
        .unwrap_or(search::SearchEngine::Google);
    Ok(engine.id().to_string())
}

/// 保存当前搜索引擎 id（v21）：非法 id 返回校验错误，成功返回规范 id。
#[tauri::command]
pub fn browser_search_engine_set(
    db: State<'_, Arc<Db>>,
    engine: String,
) -> AppResult<String> {
    let Some(parsed) = search::SearchEngine::from_id(&engine) else {
        return Err(AppError::Validation("不支持的搜索引擎".into()));
    };
    db.set_setting(
        search::SEARCH_ENGINE_SETTING_KEY,
        serde_json::json!(parsed.id()),
    )?;
    Ok(parsed.id().to_string())
}

/// 新建一个标签对应的子 WebView（第一次导航或会话恢复时调用）。
///
/// 必须是 async 命令：Windows 上 `Window::add_child` 会等待主线程创建 WebView2，
/// 同步命令在主线程执行会死锁（见 Tauri `WebviewBuilder::from_config` 文档）。
#[tauri::command]
pub async fn browser_open_tab(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
    tab_id: String,
    url: String,
    bounds: manager::Bounds,
    active: bool,
) -> AppResult<manager::TabInfo> {
    let state = state.inner().clone();
    manager::create_tab(app, state, tab_id, url, bounds, active).await
}

#[tauri::command]
pub fn browser_close_tab(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
    tab_id: String,
) -> AppResult<()> {
    manager::close_tab(&app, state.inner().as_ref(), &tab_id)
}

#[tauri::command]
pub fn browser_activate_tab(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
    tab_id: String,
    bounds: manager::Bounds,
) -> AppResult<()> {
    manager::activate_tab(&app, state.inner(), &tab_id, bounds)
}

#[tauri::command]
pub fn browser_navigate(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
    tab_id: String,
    url: String,
) -> AppResult<()> {
    manager::navigate(&app, state.inner().as_ref(), &tab_id, &url)
}

#[tauri::command]
pub fn browser_back(app: AppHandle, tab_id: String) -> AppResult<()> {
    manager::back(&app, &tab_id)
}

#[tauri::command]
pub fn browser_forward(app: AppHandle, tab_id: String) -> AppResult<()> {
    manager::forward(&app, &tab_id)
}

#[tauri::command]
pub fn browser_reload(app: AppHandle, tab_id: String) -> AppResult<()> {
    manager::reload(&app, &tab_id)
}

#[tauri::command]
pub fn browser_stop(app: AppHandle, tab_id: String) -> AppResult<()> {
    manager::stop(&app, &tab_id)
}

#[tauri::command]
pub fn browser_focus(app: AppHandle, tab_id: String) -> AppResult<()> {
    manager::focus(&app, &tab_id)
}

/// 把键盘焦点交还给工作台主 WebView（子 WebView 聚焦时按 Ctrl+L / Alt+D 切回地址栏用）。
#[tauri::command]
pub fn browser_focus_host(app: AppHandle) -> AppResult<()> {
    use tauri::Manager;
    let webview = app
        .get_webview(manager::WORKBENCH_WINDOW_LABEL)
        .ok_or_else(|| AppError::NotFound("工作台窗口不存在".into()))?;
    webview.set_focus()?;
    Ok(())
}

/// 页面内查找（v17）：在活动标签的顶层主文档查找/移动当前匹配，返回 `{ count, active }`。
/// 找不到子 WebView、脚本执行失败或超时都折算为无结果，不弹错误提示。
#[tauri::command]
pub async fn browser_find_in_page(
    app: AppHandle,
    tab_id: String,
    query: String,
    direction: find::FindDirection,
) -> AppResult<find::FindResult> {
    manager::validate_tab_id(&tab_id)?;
    Ok(manager::find_in_page(&app, &tab_id, &query, direction).await)
}

/// 关闭查找条 / 切换标签 / 清空查询时清除页面高亮（best-effort，失败也返回成功）。
#[tauri::command]
pub async fn browser_find_clear(app: AppHandle, tab_id: String) -> AppResult<()> {
    if manager::validate_tab_id(&tab_id).is_ok() {
        manager::clear_find(&app, &tab_id).await;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_set_bounds(
    app: AppHandle,
    tab_id: String,
    bounds: manager::Bounds,
) -> AppResult<()> {
    manager::set_bounds(&app, &tab_id, bounds)
}

/// 隐藏全部子 WebView；`suspend` 为真时同时尝试挂起（离开模块/窗口不可见/回到空白起始页），
/// 仅弹层遮挡时传 false（只隐藏，避免菜单开关触发挂起-恢复抖动）。
#[tauri::command]
pub fn browser_hide_all(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
    suspend: Option<bool>,
) -> AppResult<()> {
    manager::hide_all(&app, state.inner(), suspend.unwrap_or(false));
    Ok(())
}

#[tauri::command]
pub fn browser_open_devtools(app: AppHandle, tab_id: String) -> AppResult<()> {
    manager::open_devtools(&app, &tab_id)
}

#[tauri::command]
pub fn browser_close_devtools(app: AppHandle, tab_id: String) -> AppResult<()> {
    manager::close_devtools(&app, &tab_id)
}

/// 设置标签静音（v20）：调用 WebView2 `ICoreWebView2_8::SetIsMuted`，返回实际静音状态。
#[tauri::command]
pub async fn browser_set_muted(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
    tab_id: String,
    muted: bool,
) -> AppResult<bool> {
    manager::validate_tab_id(&tab_id)?;
    manager::set_muted(&app, state.inner(), &tab_id, muted)
}

/// 设置活动标签的页面缩放；异步命令避免在主线程阻塞等待 WebView2 回调。
#[tauri::command]
pub async fn browser_set_zoom(
    app: AppHandle,
    tab_id: String,
    factor: f64,
) -> AppResult<f64> {
    manager::set_zoom(&app, &tab_id, factor)
}

#[tauri::command]
pub fn browser_list_downloads(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
) -> Vec<downloads::DownloadRecord> {
    manager::ensure_downloads_loaded_for_app(&app, state.inner());
    state.downloads()
}

fn require_finished_download(
    state: &BrowserState,
    path: &str,
) -> AppResult<downloads::DownloadRecord> {
    let record = state
        .find_download(path)
        .ok_or_else(|| AppError::NotFound("下载记录不存在".into()))?;
    if record.state != downloads::DownloadState::Finished {
        return Err(AppError::Validation("下载尚未完成、已失败或已取消".into()));
    }
    Ok(record)
}

#[tauri::command]
pub fn browser_open_download(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
    path: String,
) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;
    manager::ensure_downloads_loaded_for_app(&app, state.inner());
    let record = require_finished_download(state.inner().as_ref(), &path)?;
    let target = PathBuf::from(&record.path);
    if !target.is_file() {
        return Err(AppError::NotFound("下载的文件不存在或已被移动".into()));
    }
    app.opener()
        .open_path(record.path.as_str(), None::<&str>)
        .map_err(|e| AppError::Validation(format!("打开文件失败: {e}")))
}

#[tauri::command]
pub fn browser_reveal_download(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
    path: String,
) -> AppResult<()> {
    manager::ensure_downloads_loaded_for_app(&app, state.inner());
    let record = require_finished_download(state.inner().as_ref(), &path)?;
    let target = PathBuf::from(&record.path);
    if !target.exists() {
        return Err(AppError::NotFound("下载的文件不存在或已被移动".into()));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let arg = format!("/select,\"{}\"", record.path.replace('"', ""));
        std::process::Command::new("explorer.exe")
            .raw_arg(arg)
            .spawn()
            .map_err(|e| AppError::Validation(format!("定位文件失败: {e}")))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err(AppError::Validation("当前平台不支持在文件夹中显示".into()))
    }
}

#[tauri::command]
pub fn browser_clear_downloads(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
) -> Vec<downloads::DownloadRecord> {
    manager::ensure_downloads_loaded_for_app(&app, state.inner());
    let remaining = state.clear_downloads();
    manager::persist_downloads_for_app(&app, state.inner());
    remaining
}

/// 取消进行中的下载：请求 WebView2 `DownloadOperation::Cancel()`，终态经
/// `browser://downloads-changed` 事件刷新；已结束或不存在的记录返回错误。
#[tauri::command]
pub fn browser_cancel_download(
    app: AppHandle,
    state: State<'_, Arc<BrowserState>>,
    id: u64,
) -> AppResult<()> {
    manager::ensure_downloads_loaded_for_app(&app, state.inner());
    state.cancel_download_op(&app, id)
}

#[tauri::command]
pub fn browser_history_list(db: State<'_, Arc<Db>>) -> AppResult<Vec<history::HistoryEntry>> {
    let raw = db.get_setting(history::HISTORY_SETTING_KEY)?;
    Ok(history::history_from_value(raw).entries)
}

#[tauri::command]
pub fn browser_history_clear(db: State<'_, Arc<Db>>) -> AppResult<Vec<history::HistoryEntry>> {
    let empty = history::BrowserHistory::empty();
    db.set_setting(
        history::HISTORY_SETTING_KEY,
        serde_json::to_value(&empty)?,
    )?;
    Ok(empty.entries)
}

#[tauri::command]
pub fn browser_session_load(db: State<'_, Arc<Db>>) -> AppResult<session::BrowserSession> {
    let raw = db.get_setting(session::SESSION_SETTING_KEY)?;
    Ok(session::session_from_value(raw))
}

#[tauri::command]
pub fn browser_session_save(
    db: State<'_, Arc<Db>>,
    tabs: Vec<session::SessionTab>,
    groups: Vec<session::SessionTabGroup>,
    active_index: usize,
) -> AppResult<session::BrowserSession> {
    let normalized = session::normalize_session(session::BrowserSession {
        version: session::SESSION_VERSION,
        tabs,
        groups,
        active_index,
        updated_at: chrono::Utc::now().to_rfc3339(),
    });
    db.set_setting(
        session::SESSION_SETTING_KEY,
        serde_json::to_value(&normalized)?,
    )?;
    Ok(normalized)
}