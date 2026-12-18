//! 内嵌浏览器标签管理：子 WebView（WebView2）生命周期、显隐、边界、导航与事件推送。
//!
//! 约定：
//! - 标签由前端分配稳定 `tab_id`（`browser-tab-<tab_id>` 作为子 WebView label）；
//! - 空白新标签不创建子 WebView，首次导航（`browser_open_tab`）时才创建；
//! - 原生前进/后退/停止走 `with_webview` + `webview2-com`（Windows）；
//! - 下载由 `on_download` 接管，记录保存在 [`BrowserState`] 内存环形列表中；
//! - `window.open` 按 [`crate::embedded_browser::popups`] 分流：普通页面转应用内标签，
//!   OAuth/SSO 登录弹窗交回 WebView2 开真实弹窗（保留 `window.opener`）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl, Wry};

use super::popups::{classify_new_window, NewWindowTarget};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::downloads::{
    begin_record, finish_record, now_millis, unique_download_path, DownloadRecord, DownloadState,
};
use super::url::{
    fallback_file_name_from_url, is_allowed_navigation, urls_match, validate_http_url,
};

pub const WORKBENCH_WINDOW_LABEL: &str = "workspace";
pub const TAB_LABEL_PREFIX: &str = "browser-tab-";
pub const MAX_TABS: usize = 32;

pub const EVENT_TAB_UPDATED: &str = "browser://tab-updated";
pub const EVENT_NEW_TAB_REQUESTED: &str = "browser://new-tab-requested";
pub const EVENT_DOWNLOADS_CHANGED: &str = "browser://downloads-changed";
pub const EVENT_HISTORY_CHANGED: &str = "browser://history-changed";

/// 页面内新标签桥接协议：初始化脚本把 `target=_blank` / Ctrl+点击转成一次该协议导航，
/// 由宿主导航拦截转为应用内新标签。
///
/// 注意：`window.open` 不走这里。WebView2 的 `NewWindowRequested`（wry 的 `on_new_window`）
/// 才能提供 `WindowProxy`/`window.opener`，OAuth 登录弹窗依赖它；改写成同标签导航会让
/// 弹窗页面（如 `accounts.google.com/gsi/transform`）变成一张白页。
pub const NEW_TAB_SCHEME: &str = "taskdock-newtab";

const NEW_TAB_BRIDGE_SCRIPT: &str = r#"
(function () {
  if (window.__taskdockNewTabBridge) return;
  window.__taskdockNewTabBridge = true;
  var SCHEME = "taskdock-newtab://open/?url=";
  var openInNewTab = function (raw) {
    try {
      var href = new URL(String(raw || ""), location.href).href;
      if (/^https?:\/\//i.test(href)) {
        location.href = SCHEME + encodeURIComponent(href);
      }
    } catch (e) {}
  };
  document.addEventListener(
    "click",
    function (event) {
      if (event.defaultPrevented || event.button !== 0) return;
      var node = event.target;
      var anchor = node && node.closest ? node.closest("a[href]") : null;
      if (!anchor) return;
      var target = (anchor.getAttribute("target") || "").toLowerCase();
      var newTabIntent = target === "_blank" || event.ctrlKey || event.metaKey;
      if (!newTabIntent) return;
      var href = anchor.href;
      if (!/^https?:\/\//i.test(href)) return;
      event.preventDefault();
      event.stopPropagation();
      openInNewTab(href);
    },
    true
  );
})();
"#;

const MAX_TITLE_CHARS: usize = 300;
const TAB_ID_MAX_CHARS: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Bounds {
    /// 修正非有限值与过小尺寸，避免把非法坐标传给 WebView2。
    pub fn sanitized(self) -> Self {
        let finite = |v: f64, fallback: f64| if v.is_finite() { v } else { fallback };
        Self {
            x: finite(self.x, 0.0),
            y: finite(self.y, 0.0),
            width: finite(self.width, 1.0).max(1.0),
            height: finite(self.height, 1.0).max(1.0),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabInfo {
    pub tab_id: String,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabUpdatedPayload {
    pub tab_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loading: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_go_back: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub can_go_forward: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTabRequestedPayload {
    pub url: String,
    pub source_tab_id: String,
}

#[derive(Debug, Clone)]
struct TabMeta {
    url: String,
    title: String,
    loading: bool,
}

#[derive(Default)]
struct BrowserInner {
    tabs: HashMap<String, TabMeta>,
    downloads: Vec<DownloadRecord>,
    next_download_id: u64,
}

/// 内嵌浏览器的进程内状态（由 Tauri `manage` 托管，命令与 WebView 回调共享）。
pub struct BrowserState {
    inner: Mutex<BrowserInner>,
}

impl Default for BrowserState {
    fn default() -> Self {
        Self::new()
    }
}

impl BrowserState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(BrowserInner::default()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, BrowserInner> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 清理已经没有对应子 WebView 的残留标签（工作台窗口关闭重开后）。
    pub fn prune_stale(&self, app: &AppHandle) {
        let mut inner = self.lock();
        inner
            .tabs
            .retain(|tab_id, _| app.get_webview(&tab_label(tab_id)).is_some());
    }

    pub fn has_tab(&self, tab_id: &str) -> bool {
        self.lock().tabs.contains_key(tab_id)
    }

    pub fn tab_count(&self) -> usize {
        self.lock().tabs.len()
    }

    fn insert_tab(&self, tab_id: &str, url: &str) {
        self.lock().tabs.insert(
            tab_id.to_string(),
            TabMeta {
                url: url.to_string(),
                title: String::new(),
                loading: true,
            },
        );
    }

    fn remove_tab(&self, tab_id: &str) {
        self.lock().tabs.remove(tab_id);
    }

    fn tab_ids(&self) -> Vec<String> {
        self.lock().tabs.keys().cloned().collect()
    }

    fn set_url(&self, tab_id: &str, url: &str) {
        if let Some(meta) = self.lock().tabs.get_mut(tab_id) {
            meta.url = url.to_string();
        }
    }

    fn set_title(&self, tab_id: &str, title: &str) {
        if let Some(meta) = self.lock().tabs.get_mut(tab_id) {
            meta.title = title.chars().take(MAX_TITLE_CHARS).collect();
        }
    }

    fn set_loading(&self, tab_id: &str, loading: bool) {
        if let Some(meta) = self.lock().tabs.get_mut(tab_id) {
            meta.loading = loading;
        }
    }

    fn url_of(&self, tab_id: &str) -> String {
        self.lock()
            .tabs
            .get(tab_id)
            .map(|meta| meta.url.clone())
            .unwrap_or_default()
    }

    fn title_of(&self, tab_id: &str) -> String {
        self.lock()
            .tabs
            .get(tab_id)
            .map(|meta| meta.title.clone())
            .unwrap_or_default()
    }

    pub fn downloads(&self) -> Vec<DownloadRecord> {
        self.lock().downloads.clone()
    }

    /// 清除已结束的记录（保留仍在进行中的下载，保证完成事件能对上）。
    pub fn clear_downloads(&self) -> Vec<DownloadRecord> {
        let mut inner = self.lock();
        inner
            .downloads
            .retain(|record| record.state == DownloadState::Requested);
        inner.downloads.clone()
    }

    pub fn find_download(&self, path: &str) -> Option<DownloadRecord> {
        self.lock()
            .downloads
            .iter()
            .rev()
            .find(|record| record.path == path)
            .cloned()
    }

    fn begin_download(&self, url: &str, path: &Path) {
        let mut inner = self.lock();
        let inner = &mut *inner;
        begin_record(&mut inner.downloads, &mut inner.next_download_id, url, path, now_millis());
    }

    fn finish_download(&self, url: &str, path: Option<&Path>, success: bool) {
        let mut inner = self.lock();
        let inner = &mut *inner;
        finish_record(
            &mut inner.downloads,
            &mut inner.next_download_id,
            url,
            path,
            success,
            now_millis(),
        );
    }
}

/// 校验前端分配的 tab_id：仅 ASCII 字母数字、`-`、`_`，长度 1..=40。
pub fn validate_tab_id(tab_id: &str) -> AppResult<()> {
    if tab_id.is_empty()
        || tab_id.len() > TAB_ID_MAX_CHARS
        || !tab_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::Validation("标签页 ID 不合法".into()));
    }
    Ok(())
}

pub fn tab_label(tab_id: &str) -> String {
    format!("{TAB_LABEL_PREFIX}{tab_id}")
}

fn emit_payload(app: &AppHandle, payload: TabUpdatedPayload) {
    let _ = app.emit_to(WORKBENCH_WINDOW_LABEL, EVENT_TAB_UPDATED, payload);
}

fn emit_downloads(app: &AppHandle, state: &BrowserState) {
    let _ = app.emit_to(WORKBENCH_WINDOW_LABEL, EVENT_DOWNLOADS_CHANGED, state.downloads());
}

/// 页面加载成功后，按 URL 匹配已登记网址目标并记录一次使用（复用现有 bump_use）。
fn bump_use_for_url(app: &AppHandle, url: &str) {
    let Some(db_state) = app.try_state::<Arc<Db>>() else {
        return;
    };
    let db = db_state.inner().clone();
    let Ok(targets) = crate::navigation::target_resolver::list_targets(&db, false) else {
        return;
    };
    if let Some(target) = targets
        .into_iter()
        .find(|t| t.target_type == "url" && urls_match(&t.url, url))
    {
        let _ = crate::navigation::target_resolver::bump_use(&db, &target.id);
    }
}

/// 记录一次页面访问到持久化浏览历史（仅 http/https，同 URL 去重并移到最前），
/// 写入成功后推送 `browser://history-changed` 让前端更新菜单与地址栏建议。
fn record_history_for_url(app: &AppHandle, url: &str, title: &str) {
    if !is_allowed_navigation(url) {
        return;
    }
    let Some(db_state) = app.try_state::<Arc<Db>>() else {
        return;
    };
    let db = db_state.inner().clone();
    let raw = db
        .get_setting(super::history::HISTORY_SETTING_KEY)
        .ok()
        .flatten();
    let current = super::history::history_from_value(raw);
    let updated = super::history::add_entry(
        current,
        url,
        title,
        chrono::Utc::now().to_rfc3339(),
    );
    let Ok(value) = serde_json::to_value(&updated) else {
        return;
    };
    if db
        .set_setting(super::history::HISTORY_SETTING_KEY, value)
        .is_ok()
    {
        let _ = app.emit_to(
            WORKBENCH_WINDOW_LABEL,
            EVENT_HISTORY_CHANGED,
            updated.entries,
        );
    }
}

#[cfg(windows)]
fn core_webview_do(
    webview: &Webview<Wry>,
    f: impl FnOnce(&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) + Send + 'static,
) {
    let _ = webview.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        f(&core);
    });
}

#[cfg(windows)]
pub fn query_history_state(webview: &Webview<Wry>) -> (bool, bool) {
    let (tx, rx) = std::sync::mpsc::channel();
    let scheduled = webview
        .with_webview(move |platform| {
            let controller = platform.controller();
            // windows_core::BOOL 为 newtype(i32)，与 WebView2 COM 签名一致
            let mut can_back = windows_core::BOOL(0);
            let mut can_forward = windows_core::BOOL(0);
            if let Ok(core) = unsafe { controller.CoreWebView2() } {
                unsafe {
                    // webview2-com 的 getter 以属性名直接暴露：CanGoBack / CanGoForward
                    let _ = core.CanGoBack(&mut can_back);
                    let _ = core.CanGoForward(&mut can_forward);
                }
            }
            let _ = tx.send((can_back.as_bool(), can_forward.as_bool()));
        })
        .is_ok();
    if !scheduled {
        return (false, false);
    }
    rx.recv_timeout(Duration::from_millis(800)).unwrap_or((false, false))
}

#[cfg(not(windows))]
pub fn query_history_state(_webview: &Webview<Wry>) -> (bool, bool) {
    (false, false)
}

/// 给子 WebView 挂载 WebView2 原生事件：
/// - `NavigationStarting`：拦截 `taskdock-newtab://open/?url=`（初始化脚本把 `target=_blank` /
///   `window.open` / Ctrl+点击转成该协议导航），改发 `browser://new-tab-requested` 在应用内新建标签；
/// - `DownloadStarting` / 下载状态变化：接管落盘路径（系统「下载」目录 + 去重），维护下载记录并通知前端。
///
/// 说明：不依赖 wry 的 `on_download` 回调（子 WebView 上实测未触发）；新窗口请求走
/// [`WebviewBuilder::on_new_window`]（由分流规则决定应用内标签还是 WebView2 真实弹窗），
/// 下载直接用 `webview2-com` 注册到 ICoreWebView2_4。注意：Playwright CDP 连接会抑制宿主
/// `DownloadStarting` 事件，验收下载时需断开 CDP 后用真实输入触发。
#[cfg(windows)]
fn attach_webview_hooks(
    webview: &Webview<Wry>,
    app: AppHandle,
    state: Arc<BrowserState>,
    tab_id: String,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_4, COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED,
        COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS,
    };
    use webview2_com::{
        take_pwstr, DownloadStartingEventHandler, NavigationStartingEventHandler,
        StateChangedEventHandler,
    };
    use windows_core::{Interface, HSTRING, PWSTR};

    let result = webview.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };

        // 页面内新标签意图：拦截自定义协议导航并通知前端。
        let app_navigation = app.clone();
        let tab_navigation = tab_id.clone();
        let navigation_handler = NavigationStartingEventHandler::create(Box::new(
            move |_sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                let raw = unsafe {
                    if args.Uri(&mut uri).is_ok() {
                        take_pwstr(uri)
                    } else {
                        String::new()
                    }
                };
                let Ok(parsed) = Url::parse(&raw) else {
                    return Ok(());
                };
                if parsed.scheme() != NEW_TAB_SCHEME {
                    return Ok(());
                }
                let _ = unsafe { args.SetCancel(true) };
                if let Some((_, target)) = parsed.query_pairs().find(|(key, _)| key == "url") {
                    let target = target.to_string();
                    if is_allowed_navigation(&target) {
                        let _ = app_navigation.emit_to(
                            WORKBENCH_WINDOW_LABEL,
                            EVENT_NEW_TAB_REQUESTED,
                            NewTabRequestedPayload {
                                url: target,
                                source_tab_id: tab_navigation.clone(),
                            },
                        );
                    }
                }
                Ok(())
            },
        ));
        let mut nav_token = 0i64;
        let _ = unsafe { core.add_NavigationStarting(&navigation_handler, &mut nav_token) };

        let Ok(webview4) = core.cast::<ICoreWebView2_4>() else {
            return;
        };

        // 下载：改写到系统「下载」目录（重名去重），记录状态并通知前端。
        let app_download = app.clone();
        let state_download = state.clone();
        let download_handler = DownloadStartingEventHandler::create(Box::new(
            move |_sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let Ok(operation) = (unsafe { args.DownloadOperation() }) else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                let url = unsafe {
                    if operation.Uri(&mut uri).is_ok() {
                        take_pwstr(uri)
                    } else {
                        String::new()
                    }
                };
                let mut suggested_ptr = PWSTR::null();
                let suggested = unsafe {
                    if args.ResultFilePath(&mut suggested_ptr).is_ok() {
                        take_pwstr(suggested_ptr)
                    } else {
                        String::new()
                    }
                };
                let suggested_path = Path::new(&suggested);
                let file_name = suggested_path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .map(|name| name.trim().to_string())
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| fallback_file_name_from_url(&url));
                let dir = app_download
                    .path()
                    .download_dir()
                    .ok()
                    .or_else(|| {
                        suggested_path
                            .parent()
                            .filter(|parent| !parent.as_os_str().is_empty())
                            .map(PathBuf::from)
                    })
                    .unwrap_or_else(std::env::temp_dir);
                let path = unique_download_path(&dir, &file_name);
                let path_hstring = HSTRING::from(path.to_string_lossy().as_ref());
                let _ = unsafe { args.SetResultFilePath(&path_hstring) };
                let _ = unsafe { args.SetHandled(true) };

                state_download.begin_download(&url, &path);
                emit_downloads(&app_download, &state_download);

                // 下载完成/失败：更新记录并通知前端。
                let app_finished = app_download.clone();
                let state_finished = state_download.clone();
                let url_finished = url.clone();
                let mut state_token = 0i64;
                let _ = unsafe {
                    operation.add_StateChanged(
                        &StateChangedEventHandler::create(Box::new(move |operation, _| {
                            let Some(operation) = operation else {
                                return Ok(());
                            };
                            let mut raw_state = COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS;
                            if unsafe { operation.State(&mut raw_state) }.is_err() {
                                return Ok(());
                            }
                            if raw_state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                                return Ok(());
                            }
                            let success = raw_state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED;
                            let final_path = if success {
                                let mut path_ptr = PWSTR::null();
                                if unsafe { operation.ResultFilePath(&mut path_ptr) }.is_ok() {
                                    Some(PathBuf::from(take_pwstr(path_ptr)))
                                } else {
                                    None
                                }
                            } else {
                                None
                            };
                            state_finished.finish_download(
                                &url_finished,
                                final_path.as_deref(),
                                success,
                            );
                            emit_downloads(&app_finished, &state_finished);
                            Ok(())
                        })),
                        &mut state_token,
                    )
                };
                Ok(())
            },
        ));
        let mut token = 0i64;
        let _ = unsafe { webview4.add_DownloadStarting(&download_handler, &mut token) };
        // COM 事件源会在注册时持有回调接口的引用，局部变量离开作用域不影响回调。
    });
    let _ = result;
}

#[cfg(not(windows))]
fn attach_webview_hooks(
    _webview: &Webview<Wry>,
    _app: AppHandle,
    _state: Arc<BrowserState>,
    _tab_id: String,
) {
}

#[cfg(not(windows))]
fn core_webview_do(
    _webview: &Webview<Wry>,
    _f: impl FnOnce(&()) + Send + 'static,
) {
}

pub fn go_back(webview: &Webview<Wry>) {
    #[cfg(windows)]
    core_webview_do(webview, |core| {
        let _ = unsafe { core.GoBack() };
    });
    #[cfg(not(windows))]
    let _ = webview;
}

pub fn go_forward(webview: &Webview<Wry>) {
    #[cfg(windows)]
    core_webview_do(webview, |core| {
        let _ = unsafe { core.GoForward() };
    });
    #[cfg(not(windows))]
    let _ = webview;
}

pub fn stop_loading(webview: &Webview<Wry>) {
    #[cfg(windows)]
    core_webview_do(webview, |core| {
        let _ = unsafe { core.Stop() };
    });
    #[cfg(not(windows))]
    let _ = webview;
}

/// 设置页面缩放因子（WebView2 `ICoreWebView2Controller::SetZoomFactor`），返回限幅后的值。
pub fn set_zoom(app: &AppHandle, tab_id: &str, factor: f64) -> AppResult<f64> {
    let webview = require_webview(app, tab_id)?;
    let clamped = if factor.is_finite() {
        factor.clamp(0.5, 2.0)
    } else {
        1.0
    };
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let scheduled = webview
            .with_webview(move |platform| {
                let controller = platform.controller();
                let ok = unsafe { controller.SetZoomFactor(clamped) }.is_ok();
                let _ = tx.send(ok);
            })
            .is_ok();
        if scheduled && rx.recv_timeout(Duration::from_millis(800)).unwrap_or(false) {
            Ok(clamped)
        } else {
            Err(AppError::Validation("设置页面缩放失败".into()))
        }
    }
    #[cfg(not(windows))]
    {
        let _ = webview;
        Ok(clamped)
    }
}

/// 新建一个标签对应的子 WebView（必须从 async 命令调用，避免在主线程阻塞等待）。
pub async fn create_tab(
    app: AppHandle,
    state: Arc<BrowserState>,
    tab_id: String,
    url: String,
    bounds: Bounds,
    active: bool,
) -> AppResult<TabInfo> {
    validate_tab_id(&tab_id)?;
    let url = validate_http_url(&url)?;
    let window = app
        .get_window(WORKBENCH_WINDOW_LABEL)
        .ok_or_else(|| AppError::NotFound("工作台窗口不存在".into()))?;
    state.prune_stale(&app);
    let label = tab_label(&tab_id);
    if state.has_tab(&tab_id) || app.get_webview(&label).is_some() {
        return Err(AppError::Conflict("标签页已存在".into()));
    }
    if state.tab_count() >= MAX_TABS {
        return Err(AppError::Conflict(format!(
            "打开的标签页已达上限（{MAX_TABS}）"
        )));
    }
    let parsed = Url::parse(&url).map_err(|_| AppError::Validation("网址格式无效".into()))?;
    let b = bounds.sanitized();

    // 各回调共享状态与句柄（Arc 克隆）。
    let state_title = state.clone();
    let app_title = app.clone();
    let tab_title = tab_id.clone();

    let state_load = state.clone();
    let app_load = app.clone();
    let tab_load = tab_id.clone();

    let app_new_window = app.clone();
    let tab_new_window = tab_id.clone();

    let builder: WebviewBuilder<Wry> = WebviewBuilder::new(
        label.clone(),
        WebviewUrl::External(parsed),
    )
    .devtools(true)
    .focused(false)
    .initialization_script(NEW_TAB_BRIDGE_SCRIPT)
    .on_navigation(|target| {
        target.scheme() == NEW_TAB_SCHEME || is_allowed_navigation(target.as_str())
    })
    .on_new_window(move |target, _features| {
        // 非 http(s)/about:blank 不放行；about:blank 由分流规则归入真实弹窗。
        if !is_allowed_navigation(target.as_str()) {
            return NewWindowResponse::Deny;
        }
        if classify_new_window(&target) == NewWindowTarget::Popup {
            // 交回 WebView2 开真实弹窗：Handled=false 时 WebView2 自己开窗并把 WindowProxy
            // 还给 opener 脚本，登录弹窗才能拿到 window.opener 回传凭据。
            return NewWindowResponse::Allow;
        }
        let _ = app_new_window.emit_to(
            WORKBENCH_WINDOW_LABEL,
            EVENT_NEW_TAB_REQUESTED,
            NewTabRequestedPayload {
                url: target.to_string(),
                source_tab_id: tab_new_window.clone(),
            },
        );
        NewWindowResponse::Deny
    })
    .on_document_title_changed(move |_webview, title| {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return;
        }
        let stored: String = trimmed.chars().take(MAX_TITLE_CHARS).collect();
        state_title.set_title(&tab_title, &stored);
        let app_for_history = app_title.clone();
        let title_for_history = stored.clone();
        let url_for_history = state_title.url_of(&tab_title);
        emit_payload(
            &app_title,
            TabUpdatedPayload {
                tab_id: tab_title.clone(),
                url: None,
                title: Some(stored),
                loading: None,
                can_go_back: None,
                can_go_forward: None,
            },
        );
        let _ = tauri::async_runtime::spawn_blocking(move || {
            record_history_for_url(&app_for_history, &url_for_history, &title_for_history);
        });
    })
    .on_page_load(move |_webview, payload| {
        let url_now = payload.url().to_string();
        match payload.event() {
            PageLoadEvent::Started => {
                state_load.set_loading(&tab_load, true);
                state_load.set_url(&tab_load, &url_now);
                emit_payload(
                    &app_load,
                    TabUpdatedPayload {
                        tab_id: tab_load.clone(),
                        url: Some(url_now),
                        title: None,
                        loading: Some(true),
                        can_go_back: None,
                        can_go_forward: None,
                    },
                );
            }
            PageLoadEvent::Finished => {
                state_load.set_loading(&tab_load, false);
                state_load.set_url(&tab_load, &url_now);
                emit_payload(
                    &app_load,
                    TabUpdatedPayload {
                        tab_id: tab_load.clone(),
                        url: Some(url_now.clone()),
                        title: None,
                        loading: Some(false),
                        can_go_back: None,
                        can_go_forward: None,
                    },
                );
                // 回调运行在主线程：把历史状态查询与使用计数放到阻塞线程池；
                // 阻塞线程内按 label 重新取 WebView 句柄（不跨线程移动 Webview）。
                let app_for_task = app_load.clone();
                let tab_for_task = tab_load.clone();
                let title_for_history = state_load.title_of(&tab_load);
                let url_for_history = url_now.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    bump_use_for_url(&app_for_task, &url_for_history);
                    record_history_for_url(&app_for_task, &url_for_history, &title_for_history);
                    let (can_back, can_forward) = app_for_task
                        .get_webview(&tab_label(&tab_for_task))
                        .map(|webview| query_history_state(&webview))
                        .unwrap_or((false, false));
                    emit_payload(
                        &app_for_task,
                        TabUpdatedPayload {
                            tab_id: tab_for_task,
                            url: None,
                            title: None,
                            loading: None,
                            can_go_back: Some(can_back),
                            can_go_forward: Some(can_forward),
                        },
                    );
                });
            }
        }
    });

    let webview = window.add_child(
        builder,
        LogicalPosition::new(b.x, b.y),
        LogicalSize::new(b.width, b.height),
    )?;
    // 新窗口转标签、下载接管通过 WebView2 原生事件挂载（见 attach_webview_hooks）。
    attach_webview_hooks(&webview, app.clone(), state.clone(), tab_id.clone());
    if active {
        // 新建即为活动标签：先隐藏其余标签的子 WebView，避免旧页盖在新页上。
        for other in state.tab_ids() {
            if other == tab_id {
                continue;
            }
            if let Some(existing) = app.get_webview(&tab_label(&other)) {
                let _ = existing.hide();
            }
        }
    } else {
        let _ = webview.hide();
    }
    state.insert_tab(&tab_id, &url);
    Ok(TabInfo {
        tab_id,
        url,
        title: String::new(),
        loading: true,
        can_go_back: false,
        can_go_forward: false,
    })
}

pub fn close_tab(app: &AppHandle, state: &BrowserState, tab_id: &str) -> AppResult<()> {
    if let Some(webview) = app.get_webview(&tab_label(tab_id)) {
        let _ = webview.close();
    }
    state.remove_tab(tab_id);
    Ok(())
}

pub fn set_bounds(app: &AppHandle, tab_id: &str, bounds: Bounds) -> AppResult<()> {
    let Some(webview) = app.get_webview(&tab_label(tab_id)) else {
        return Ok(());
    };
    let b = bounds.sanitized();
    webview.set_position(LogicalPosition::new(b.x, b.y))?;
    webview.set_size(LogicalSize::new(b.width, b.height))?;
    Ok(())
}

/// 激活标签：隐藏其余标签的子 WebView，显示并定位目标标签（空白标签只隐藏其余）。
pub fn activate_tab(
    app: &AppHandle,
    state: &BrowserState,
    tab_id: &str,
    bounds: Bounds,
) -> AppResult<()> {
    for other in state.tab_ids() {
        if other == tab_id {
            continue;
        }
        if let Some(webview) = app.get_webview(&tab_label(&other)) {
            let _ = webview.hide();
        }
    }
    if let Some(webview) = app.get_webview(&tab_label(tab_id)) {
        let b = bounds.sanitized();
        let _ = webview.set_position(LogicalPosition::new(b.x, b.y));
        let _ = webview.set_size(LogicalSize::new(b.width, b.height));
        let _ = webview.show();
    }
    Ok(())
}

pub fn hide_all(app: &AppHandle, state: &BrowserState) {
    for tab_id in state.tab_ids() {
        if let Some(webview) = app.get_webview(&tab_label(&tab_id)) {
            let _ = webview.hide();
        }
    }
}

fn require_webview(app: &AppHandle, tab_id: &str) -> AppResult<Webview<Wry>> {
    validate_tab_id(tab_id)?;
    app.get_webview(&tab_label(tab_id))
        .ok_or_else(|| AppError::NotFound("标签页不存在或尚未创建".into()))
}

pub fn navigate(app: &AppHandle, _state: &BrowserState, tab_id: &str, url: &str) -> AppResult<()> {
    let validated = validate_http_url(url)?;
    let webview = require_webview(app, tab_id)?;
    let parsed = Url::parse(&validated).map_err(|_| AppError::Validation("网址格式无效".into()))?;
    webview.navigate(parsed)?;
    Ok(())
}

pub fn reload(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    webview.reload()?;
    Ok(())
}

pub fn back(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    go_back(&webview);
    Ok(())
}

pub fn forward(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    go_forward(&webview);
    Ok(())
}

pub fn stop(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    stop_loading(&webview);
    Ok(())
}

pub fn focus(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    let _ = webview.set_focus();
    Ok(())
}

pub fn open_devtools(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    webview.open_devtools();
    Ok(())
}

pub fn close_devtools(app: &AppHandle, tab_id: &str) -> AppResult<()> {
    let webview = require_webview(app, tab_id)?;
    webview.close_devtools();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tab_id_validation_rejects_unsafe_labels() {
        assert!(validate_tab_id("b1-ab_2").is_ok());
        assert!(validate_tab_id("").is_err());
        assert!(validate_tab_id("bad id").is_err());
        assert!(validate_tab_id("bad/id").is_err());
        assert!(validate_tab_id(&"a".repeat(41)).is_err());
        assert_eq!(tab_label("t1"), "browser-tab-t1");
    }

    #[test]
    fn bounds_sanitize_non_finite_and_tiny_sizes() {
        let b = Bounds {
            x: f64::NAN,
            y: f64::INFINITY,
            width: 0.0,
            height: -5.0,
        };
        let s = b.sanitized();
        assert_eq!(s.x, 0.0);
        assert_eq!(s.y, 0.0);
        assert_eq!(s.width, 1.0);
        assert_eq!(s.height, 1.0);
    }
}