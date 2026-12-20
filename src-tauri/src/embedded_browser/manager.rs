//! 内嵌浏览器标签管理：子 WebView（WebView2）生命周期、显隐、边界、导航与事件推送。
//!
//! 约定：
//! - 标签由前端分配稳定 `tab_id`（`browser-tab-<tab_id>` 作为子 WebView label）；
//! - 空白新标签不创建子 WebView，首次导航（`browser_open_tab`）时才创建；
//! - 原生前进/后退/停止走 `with_webview` + `webview2-com`（Windows）；
//! - 非活动标签隐藏后经 WebView2 `TrySuspend` 挂起（释放渲染进程内存），重新显示前 `Resume`；
//!   挂起前有 1.2s 去抖窗口，窗口期内切回/重新显示会放弃挂起，避免快速切换标签的冻结-换页抖动；
//! - 下载由 WebView2 `DownloadStarting` 接管落盘（系统「下载」目录 + 去重）：进度经
//!   `BytesReceivedChanged` 按 ≥200ms 节流推送，支持取消（`DownloadOperation::Cancel()`），
//!   记录经设置键 `browser_downloads` 持久化；
//! - `window.open` 按 [`crate::embedded_browser::popups`] 分流：普通页面转应用内标签，
//!   OAuth/SSO 登录弹窗交回 WebView2 开真实弹窗（保留 `window.opener`）。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl, Wry};

use super::audio::{update_audio_state, AudioStatePatch, TabAudioState};
use super::popups::{classify_new_window, NewWindowTarget};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::downloads::{
    begin_record, classify_interrupt_reason, downloads_from_value, downloads_to_value,
    finish_record_by_id, normalize_on_load, now_millis, remove_terminal_records,
    reuse_requested_record, unique_download_path, update_progress, BrowserDownloads, DownloadRecord, DownloadState,
    DOWNLOADS_SETTING_KEY, DOWNLOADS_VERSION, PROGRESS_EMIT_INTERVAL_MS,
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
pub const EVENT_PAGE_BLANK: &str = "browser://page-blank";
/// 子 WebView 捕获到浏览器保留快捷键时发给宿主页面（见 [`super::shortcuts`]）。
pub const EVENT_SHORTCUT_REQUESTED: &str = "browser://shortcut-requested";

/// 页面内新标签桥接协议：初始化脚本把「普通页面的新标签意图」（`target=_blank` / Ctrl+点击 /
/// 非登录类 `window.open`）转成一次该协议导航，由宿主导航拦截转为应用内新标签。
///
/// 登录类 `window.open` 不走这里：那类请求交给 WebView2 `NewWindowRequested`
/// （`WebviewBuilder::on_new_window`）开真实弹窗，才有 `WindowProxy` / `window.opener`
/// 供 OAuth 回传凭据；改写成普通标签会让 `accounts.google.com/gsi/transform`
/// 这类收尾页变成一张白页。
pub const NEW_TAB_SCHEME: &str = "taskdock-newtab";

const NEW_TAB_BRIDGE_TEMPLATE: &str = r#"
(function () {
  if (window.__taskdockNewTabBridge) return;
  window.__taskdockNewTabBridge = true;
  var SCHEME = "taskdock-newtab://open/?url=";
  var AUTH_HOSTS = __AUTH_HOSTS__;
  var AUTH_PATHS = __AUTH_PATHS__;
  var openInNewTab = function (raw) {
    try {
      var href = new URL(String(raw || ""), location.href).href;
      if (/^https?:\/\//i.test(href)) {
        location.href = SCHEME + encodeURIComponent(href);
      }
    } catch (e) {}
  };
  var hostMatches = function (host, entry) {
    return host === entry || host.slice(-(entry.length + 1)) === "." + entry;
  };
  // 登录弹窗与普通「在新标签打开」在这里分开：只有登录域名/授权路径（以及 about:blank）
  // 才交给宿主开真实窗口，其余一律走应用内标签，保持原有体验。
  var needsPopup = function (raw) {
    try {
      var url = new URL(String(raw || ""), location.href);
      if (url.protocol === "about:") return true;
      if (url.protocol !== "http:" && url.protocol !== "https:") return false;
      var host = url.hostname.toLowerCase();
      for (var i = 0; i < AUTH_HOSTS.length; i++) {
        if (hostMatches(host, AUTH_HOSTS[i])) return true;
      }
      var path = url.pathname.toLowerCase();
      for (var key in AUTH_PATHS) {
        if (!hostMatches(host, key)) continue;
        var prefixes = AUTH_PATHS[key];
        for (var j = 0; j < prefixes.length; j++) {
          if (path.indexOf(prefixes[j]) === 0) return true;
        }
      }
    } catch (e) {}
    return false;
  };
  var nativeOpen = window.open;
  var openWindow = function (url, name, features) {
    // 空地址（window.open() → about:blank）必须给调用方一个可写的真实窗口。
    if (!url) return nativeOpen.call(window, url, name, features);
    if (needsPopup(url)) return nativeOpen.call(window, url, name, features);
    openInNewTab(url);
    return null;
  };
  try {
    window.open = openWindow;
  } catch (e) {}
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
      openWindow(href);
    },
    true
  );
})();
"#;

/// 渲染初始化脚本：登录域名/授权路径规则由 [`super::popups::js_rules`] 注入，
/// 与 Rust 侧 `classify_new_window` 共用同一份常量。
fn new_tab_bridge_script() -> String {
    let (hosts, paths) = super::popups::js_rules();
    NEW_TAB_BRIDGE_TEMPLATE
        .replace("__AUTH_HOSTS__", &hosts)
        .replace("__AUTH_PATHS__", &paths)
}

const MAX_TITLE_CHARS: usize = 300;
const TAB_ID_MAX_CHARS: usize = 40;
/// favicon 流读取上限：正常站点图标（PNG，16–256px）远小于此值。
const MAX_FAVICON_BYTES: usize = 256 * 1024;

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
    /// 跳过的语义：外层 `None` = 本事件不带图标；`Some(None)` = 清空（新页面没有图标）；
    /// `Some(Some(dataUrl))` = 站点图标（PNG data URL）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub favicon: Option<Option<String>>,
    /// 文档是否正在播放音频（v20）；`None` = 本事件不携带该字段。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub playing_audio: Option<bool>,
    /// 标签是否静音（v20）；`None` = 本事件不携带该字段。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageBlankPayload {
    pub tab_id: String,
    pub url: String,
    pub blank: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTabRequestedPayload {
    pub url: String,
    pub source_tab_id: String,
}

/// 浏览器快捷键事件载荷：`action` 为 kebab-case 动作名；`index` 仅 `select-tab` 携带（0 起始）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutRequestedPayload {
    pub action: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<usize>,
    pub tab_id: String,
}

#[derive(Debug, Clone)]
struct TabMeta {
    url: String,
    title: String,
    loading: bool,
    /// 当前页面站点图标（PNG data URL）；空白/无图标为 None。
    favicon: Option<String>,
    /// 文档是否正在播放音频（v20）。
    playing_audio: bool,
    /// 标签是否静音（v20）。
    muted: bool,
    /// 延迟挂起代次：隐藏时登记新值，到点后仍一致且标签未重新显示才真正挂起；0 表示无待执行挂起。
    suspend_token: u64,
}

#[cfg(windows)]
/// WebView2 下载操作句柄的线程安全包装（仅用于临时存入 `BrowserState` 供取消命令取回）。
///
/// `windows-core` 生成的 COM 接口因含 `NonNull<c_void>` 不自动实现 `Send/Sync`，而
/// `BrowserState` 需作为 Tauri 托管状态满足 `Send + Sync`。WebView2 线程模型要求所有调用
/// 回到创建 WebView2 的 UI 线程，因此这里的句柄**不允许在命令线程解引用**：`cancel_download_op`
/// 只把它 move 进目标标签 `with_webview` 的 UI 线程闭包再调用 `Cancel()`；`Sync` 仅用于
/// `Mutex` 内共享读取/克隆入口，不跨线程并发调用 COM。
#[cfg(windows)]
#[derive(Clone)]
struct DownloadOperationHandle(
    webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DownloadOperation,
);
#[cfg(windows)]
unsafe impl Send for DownloadOperationHandle {}
#[cfg(windows)]
unsafe impl Sync for DownloadOperationHandle {}

#[cfg(windows)]
impl DownloadOperationHandle {
    /// 只能在 WebView2 UI 线程闭包内调用（见类型注释）。
    fn cancel(&self) -> windows_core::Result<()> {
        unsafe { self.0.Cancel() }
    }
}

#[derive(Default)]
struct BrowserInner {
    tabs: HashMap<String, TabMeta>,
    downloads: Vec<DownloadRecord>,
    next_download_id: u64,
    /// 是否已从 `Db` 懒加载过持久化下载记录（`browser_downloads`）。
    downloads_loaded: bool,
    /// 进行中下载：id →（所属标签 id，WebView2 操作句柄列表，仅 Windows 存在）。
    /// 自动重试会复用同一记录 id 并产生多次 DownloadStarting；旧操作句柄保留到该记录落终态/清除，
    /// 避免中途释放被 WebView2 自动续传链引用的操作对象导致后续终态事件不再送达。
    #[cfg(windows)]
    download_ops: HashMap<u64, Vec<(String, DownloadOperationHandle)>>,
    /// 每个下载上次推送进度事件的时间（毫秒），用于节流。
    last_download_emit: HashMap<u64, u64>,
    /// 当前已显示的活动标签；延迟挂起到点时据此放弃给已切回/已显示的标签挂起。
    visible_tab: Option<String>,
    next_suspend_token: u64,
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
        let visible_missing = inner
            .visible_tab
            .as_ref()
            .is_some_and(|tab_id| !inner.tabs.contains_key(tab_id));
        if visible_missing {
            inner.visible_tab = None;
        }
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
                favicon: None,
                playing_audio: false,
                muted: false,
                suspend_token: 0,
            },
        );
    }

    fn remove_tab(&self, tab_id: &str) {
        let mut inner = self.lock();
        inner.tabs.remove(tab_id);
        if inner.visible_tab.as_deref() == Some(tab_id) {
            inner.visible_tab = None;
        }
    }

    /// 标记标签重新可见：更新当前可见标签并取消它尚未到点的延迟挂起。
    fn mark_visible(&self, tab_id: &str) {
        let mut inner = self.lock();
        if let Some(meta) = inner.tabs.get_mut(tab_id) {
            meta.suspend_token = 0;
        }
        inner.visible_tab = Some(tab_id.to_string());
    }

    /// 全部子 WebView 被隐藏（并允许挂起）后，清除当前可见标签。
    fn clear_visible(&self) {
        self.lock().visible_tab = None;
    }

    /// 为隐藏标签登记一次新的延迟挂起代次并返回 token；标签不存在或正可见时返回 None。
    fn begin_deferred_suspend(&self, tab_id: &str) -> Option<u64> {
        let mut inner = self.lock();
        if inner.visible_tab.as_deref() == Some(tab_id) {
            return None;
        }
        inner.next_suspend_token = inner.next_suspend_token.wrapping_add(1).max(1);
        let token = inner.next_suspend_token;
        let meta = inner.tabs.get_mut(tab_id)?;
        meta.suspend_token = token;
        Some(token)
    }

    /// 延迟挂起到点：token 未被刷新（未重新调度/未重新显示）且标签仍非当前可见时，消费 token 并放行挂起。
    fn take_deferred_suspend(&self, tab_id: &str, token: u64) -> bool {
        let mut inner = self.lock();
        if inner.visible_tab.as_deref() == Some(tab_id) {
            return false;
        }
        let Some(meta) = inner.tabs.get_mut(tab_id) else {
            return false;
        };
        if meta.suspend_token != token {
            return false;
        }
        meta.suspend_token = 0;
        true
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

    fn set_favicon(&self, tab_id: &str, favicon: Option<String>) {
        if let Some(meta) = self.lock().tabs.get_mut(tab_id) {
            meta.favicon = favicon;
        }
    }

    /// 更新标签音频状态并返回真正变化的字段（无变化或标签不存在返回 None）。
    fn update_audio_state(
        &self,
        tab_id: &str,
        playing: Option<bool>,
        muted: Option<bool>,
    ) -> Option<AudioStatePatch> {
        let mut inner = self.lock();
        let meta = inner.tabs.get_mut(tab_id)?;
        let current = TabAudioState::new(meta.playing_audio, meta.muted);
        let (next, patch) = update_audio_state(current, playing, muted);
        meta.playing_audio = next.playing;
        meta.muted = next.muted;
        (!patch.is_empty()).then_some(patch)
    }

    fn favicon_of(&self, tab_id: &str) -> Option<String> {
        self.lock()
            .tabs
            .get(tab_id)
            .and_then(|meta| meta.favicon.clone())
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

    /// 清除已结束的记录（保留仍在进行中的下载，保证完成事件能对上），并清理节流计时。
    pub fn clear_downloads(&self) -> Vec<DownloadRecord> {
        let mut inner = self.lock();
        let inner = &mut *inner;
        remove_terminal_records(&mut inner.downloads);
        let remaining: std::collections::HashSet<u64> =
            inner.downloads.iter().map(|record| record.id).collect();
        inner.last_download_emit.retain(|id, _| remaining.contains(id));
        #[cfg(windows)]
        inner.download_ops.retain(|id, _| remaining.contains(id));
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

    /// 首次需要下载记录时从 `Db` 懒加载 `browser_downloads`：把上次退出时仍未结束的记录
    /// 归一化为 failed + `appRestarted`，续上 `next_download_id`，必要时回写归一化结果。
    pub fn ensure_downloads_loaded(&self, db: &Db) {
        if self.lock().downloads_loaded {
            return;
        }
        let raw = db.get_setting(DOWNLOADS_SETTING_KEY).ok().flatten();
        let mut records = downloads_from_value(raw).records;
        let had_active = records
            .iter()
            .any(|record| record.state == DownloadState::Requested);
        let base = normalize_on_load(&mut records, now_millis());
        let normalized = if had_active { Some(records.clone()) } else { None };
        {
            let mut inner = self.lock();
            if inner.downloads_loaded {
                return;
            }
            inner.downloads = records;
            inner.next_download_id = inner.next_download_id.max(base);
            inner.downloads_loaded = true;
        }
        if let Some(records) = normalized {
            write_downloads_setting(db, &records);
        }
    }

    /// 持久化当前下载记录到 `Db`（失败静默，不阻断下载流程）。
    pub fn persist_downloads(&self, db: &Db) {
        write_downloads_setting(db, &self.downloads());
    }

    fn begin_download(&self, url: &str, path: &Path, total_bytes: u64) -> (DownloadRecord, bool) {
        let mut inner = self.lock();
        let inner = &mut *inner;
        let path_str = path.to_string_lossy();
        if let Some(record) =
            reuse_requested_record(&mut inner.downloads, url, &path_str, total_bytes)
        {
            let id = record.id;
            inner.last_download_emit.remove(&id);
            return (record, true);
        }
        let record = begin_record(
            &mut inner.downloads,
            &mut inner.next_download_id,
            url,
            path,
            total_bytes,
            now_millis(),
        );
        (record, false)
    }

    fn update_download_progress(&self, id: u64, received: u64, total: u64) {
        let mut inner = self.lock();
        let inner = &mut *inner;
        update_progress(&mut inner.downloads, id, received, total);
    }

    /// 进度事件节流：同一 id 两次推送至少间隔 `PROGRESS_EMIT_INTERVAL_MS`。
    fn should_emit_progress(&self, id: u64, now_ms: u64) -> bool {
        let mut inner = self.lock();
        if let Some(last) = inner.last_download_emit.get(&id).copied() {
            if now_ms.saturating_sub(last) < PROGRESS_EMIT_INTERVAL_MS {
                return false;
            }
        }
        inner.last_download_emit.insert(id, now_ms);
        true
    }

    #[cfg(windows)]
    fn register_download_op(
        &self,
        id: u64,
        tab_id: String,
        operation: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DownloadOperation,
    ) {
        self.lock()
            .download_ops
            .entry(id)
            .or_default()
            .push((tab_id, DownloadOperationHandle(operation)));
    }

    fn finish_download_by_id(
        &self,
        id: u64,
        success: bool,
        interrupt_reason: Option<&str>,
        final_path: Option<&Path>,
    ) -> Option<DownloadRecord> {
        let mut inner = self.lock();
        let inner = &mut *inner;
        let record = finish_record_by_id(
            &mut inner.downloads,
            id,
            success,
            interrupt_reason,
            final_path,
            now_millis(),
        );
        inner.last_download_emit.remove(&id);
        #[cfg(windows)]
        inner.download_ops.remove(&id);
        record
    }

    /// 请求取消进行中的下载：仅对仍为 `requested` 且有操作句柄的记录，把句柄 move 进所属标签的
    /// WebView2 UI 线程闭包调用 `DownloadOperation::Cancel()`（WebView2 线程模型要求，不在命令
    /// 线程直接调用 COM）；已结束/不存在/标签已关闭/超时返回校验或未找到错误。终态由
    /// `StateChanged` 回调统一落定。
    pub fn cancel_download_op(&self, app: &AppHandle, id: u64) -> AppResult<()> {
        #[cfg(windows)]
        {
            let (tab_id, handle) = {
                let inner = self.lock();
                let Some(record) = inner.downloads.iter().rev().find(|r| r.id == id) else {
                    return Err(AppError::NotFound("下载记录不存在".into()));
                };
                if record.state != DownloadState::Requested {
                    return Err(AppError::Validation("下载已结束，无法取消".into()));
                }
                let Some(entry) = inner
                    .download_ops
                    .get(&id)
                    .and_then(|handles| handles.last())
                    .cloned()
                else {
                    return Err(AppError::Validation("下载操作已结束，无法取消".into()));
                };
                entry
            };
            let webview = require_webview(app, &tab_id)
                .map_err(|_| AppError::Validation("下载所在标签已关闭，无法取消".into()))?;
            let (tx, rx) = std::sync::mpsc::channel();
            webview
                .with_webview(move |_platform| {
                    // 通过包装类型的方法调用，确保闭包捕获整个 Send 包装而不是内部 COM 字段。
                    let result = handle.cancel();
                    let _ = tx.send(result);
                })
                .map_err(|_| AppError::Validation("无法调度到界面线程取消下载".into()))?;
            match rx.recv_timeout(std::time::Duration::from_millis(1500)) {
                Ok(Ok(())) => Ok(()),
                Ok(Err(e)) => Err(AppError::Validation(format!("取消下载失败: {e}"))),
                Err(_) => Err(AppError::Validation("取消下载超时".into())),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = (app, id);
            Err(AppError::Validation("当前平台不支持取消下载".into()))
        }
    }
}

/// 把一组下载记录写成设置键 `browser_downloads`（失败静默）。
fn write_downloads_setting(db: &Db, records: &[DownloadRecord]) {
    let payload = BrowserDownloads {
        version: DOWNLOADS_VERSION,
        records: records.to_vec(),
    };
    let _ = db.set_setting(DOWNLOADS_SETTING_KEY, downloads_to_value(&payload));
}

fn app_db(app: &AppHandle) -> Option<Arc<Db>> {
    app.try_state::<Arc<Db>>().map(|state| state.inner().clone())
}

/// 命令入口：首次访问下载记录时懒加载持久化数据（无 `Db` 时保持内存态）。
pub fn ensure_downloads_loaded_for_app(app: &AppHandle, state: &BrowserState) {
    if let Some(db) = app_db(app) {
        state.ensure_downloads_loaded(&db);
    }
}

/// 命令入口：把当前下载记录落盘（无 `Db` 时忽略）。
pub fn persist_downloads_for_app(app: &AppHandle, state: &BrowserState) {
    if let Some(db) = app_db(app) {
        state.persist_downloads(&db);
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

/// 执行空白探测脚本，返回文档是否无可见内容与当前文档 URL。
#[cfg(windows)]
fn inspect_page_blank(webview: &Webview<Wry>) -> Option<super::blank::BlankResult> {
    use webview2_com::ExecuteScriptCompletedHandler;
    use windows_core::{HSTRING, PCWSTR};

    let (tx, rx) = std::sync::mpsc::channel();
    let scheduled = webview
        .with_webview(move |platform| {
            let controller = platform.controller();
            let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
                return;
            };
            let script = HSTRING::from(super::blank::BLANK_PROBE_SCRIPT);
            let script_ptr = PCWSTR::from_raw(script.as_ptr());
            let handler = ExecuteScriptCompletedHandler::create(Box::new(move |result, json| {
                let _ = tx.send(match result {
                    Ok(()) => Some(json),
                    Err(_) => None,
                });
                Ok(())
            }));
            let _ = unsafe { core.ExecuteScript(script_ptr, &handler) };
        })
        .is_ok();
    if !scheduled {
        return None;
    }
    let raw = rx.recv_timeout(Duration::from_millis(1200)).ok()??;
    super::blank::parse_blank_result(&raw)
}

#[cfg(not(windows))]
fn inspect_page_blank(_webview: &Webview<Wry>) -> Option<super::blank::BlankResult> {
    None
}

/// 在子 WebView 执行查找脚本并等待 `ExecuteScript` 回调（会阻塞当前线程，调用方须在阻塞线程里调用）。
#[cfg(windows)]
fn run_find_script_blocking(
    webview: &Webview<Wry>,
    script: String,
) -> Option<super::find::FindResult> {
    use webview2_com::ExecuteScriptCompletedHandler;
    use windows_core::{HSTRING, PCWSTR};

    let (tx, rx) = std::sync::mpsc::channel();
    let scheduled = webview
        .with_webview(move |platform| {
            let controller = platform.controller();
            let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
                return;
            };
            let script = HSTRING::from(script);
            let script_ptr = PCWSTR::from_raw(script.as_ptr());
            let handler = ExecuteScriptCompletedHandler::create(Box::new(move |result, json| {
                let _ = tx.send(match result {
                    Ok(()) => Some(json),
                    Err(_) => None,
                });
                Ok(())
            }));
            let _ = unsafe { core.ExecuteScript(script_ptr, &handler) };
        })
        .is_ok();
    if !scheduled {
        return None;
    }
    let raw = rx.recv_timeout(Duration::from_millis(1200)).ok()??;
    super::find::parse_find_result(&raw)
}

#[cfg(not(windows))]
fn run_find_script_blocking(
    _webview: &Webview<Wry>,
    _script: String,
) -> Option<super::find::FindResult> {
    None
}

/// 页面内查找（v17）：在指定标签的顶层主文档执行查找/移动当前匹配。
/// 找不到子 WebView、脚本执行失败或超时都折算为无结果（[`super::find::FindResult::EMPTY`]），不弹错误提示。
pub async fn find_in_page(
    app: &AppHandle,
    tab_id: &str,
    query: &str,
    direction: super::find::FindDirection,
) -> super::find::FindResult {
    let app = app.clone();
    let tab_id = tab_id.to_string();
    let script = super::find::build_find_script(query, direction);
    let result = tokio::task::spawn_blocking(move || {
        let webview = app.get_webview(&tab_label(&tab_id))?;
        run_find_script_blocking(&webview, script)
    })
    .await
    .unwrap_or(None);
    result.unwrap_or(super::find::FindResult::EMPTY)
}

/// 清除指定标签页面上的查找高亮（best-effort：无 WebView、执行失败或超时都静默忽略）。
pub async fn clear_find(app: &AppHandle, tab_id: &str) {
    let app = app.clone();
    let tab_id = tab_id.to_string();
    let script = super::find::build_find_script("", super::find::FindDirection::New);
    let _ = tokio::task::spawn_blocking(move || {
        let webview = app.get_webview(&tab_label(&tab_id))?;
        run_find_script_blocking(&webview, script)
    })
    .await;
}

/// 页面加载完成后延迟探测空白页：首次空白推送 `blank:true`，第二轮若页面已渲染出内容
/// 则推送 `blank:false` 清除提示。期间文档已跳转/重载（href 变化）或标签已关闭则放弃。
fn schedule_blank_check(app: AppHandle, tab_id: String, url: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let mut last: Option<bool> = None;
        for delay_ms in super::blank::BLANK_CHECK_DELAYS_MS {
            std::thread::sleep(Duration::from_millis(delay_ms));
            let Some(webview) = app.get_webview(&tab_label(&tab_id)) else {
                return;
            };
            let Some(result) = inspect_page_blank(&webview) else {
                continue;
            };
            if result.href != url {
                return;
            }
            if last == Some(result.blank) {
                continue;
            }
            // 首轮非空白无需通知前端（前端默认就是非空白），直接结束
            if !result.blank && last.is_none() {
                return;
            }
            last = Some(result.blank);
            let _ = app.emit_to(
                WORKBENCH_WINDOW_LABEL,
                EVENT_PAGE_BLANK,
                PageBlankPayload {
                    tab_id: tab_id.clone(),
                    url: url.clone(),
                    blank: result.blank,
                },
            );
            if !result.blank {
                return;
            }
        }
    });
}

#[cfg(windows)]
const VK_SHIFT: i32 = 0x10;
#[cfg(windows)]
const VK_CONTROL: i32 = 0x11;
#[cfg(windows)]
const VK_MENU: i32 = 0x12;

/// 读取当前线程键盘消息队列中的修饰键状态（WebView2 `AcceleratorKeyPressed` 在 UI 线程回调）。
/// 只声明 `GetKeyState` 这一个 user32 导入，不为此扩 `windows` crate feature。
#[cfg(windows)]
fn key_is_down(virtual_key: i32) -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn GetKeyState(virtual_key: i32) -> i16;
    }
    // SAFETY: GetKeyState 无指针参数，可在任意线程查询当前线程的键状态。
    unsafe { GetKeyState(virtual_key) < 0 }
}

/// 给子 WebView 挂载 WebView2 原生事件：
/// - `NavigationStarting`：拦截 `taskdock-newtab://open/?url=`（初始化脚本把 `target=_blank` /
///   `window.open` / Ctrl+点击转成该协议导航），改发 `browser://new-tab-requested` 在应用内新建标签；
/// - `AcceleratorKeyPressed`：子 WebView 持焦点时截获浏览器保留快捷键，转发 `browser://shortcut-requested`；
/// - `DownloadStarting` / `BytesReceivedChanged` / `StateChanged`：接管落盘路径、进度节流推送、
///   取消与终态落定、持久化下载记录并通知前端。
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
        ICoreWebView2_15, ICoreWebView2_4, ICoreWebView2_8, COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON,
        COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED, COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS,
        COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
        COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
    };
    use webview2_com::{
        take_pwstr, AcceleratorKeyPressedEventHandler, BytesReceivedChangedEventHandler,
        DownloadStartingEventHandler, FaviconChangedEventHandler,
        IsDocumentPlayingAudioChangedEventHandler, IsMutedChangedEventHandler,
        NavigationStartingEventHandler, StateChangedEventHandler,
    };
    use windows_core::{Interface, HSTRING, PWSTR};

    let result = webview.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };

        // 页面内右键菜单（v23）：修改 WebView2 原生菜单（不隐藏子 WebView），见 context_menu。
        super::context_menu::attach_context_menu_hook(&core, app.clone(), tab_id.clone());

        // 浏览器保留快捷键：子 WebView 持焦点时由宿主截获（映射见 shortcuts::map_shortcut），
        // 命中则 SetHandled(true) 屏蔽页面/WebView2 默认处理并转发给宿主页面；未命中不拦截。
        let app_shortcut = app.clone();
        let tab_shortcut = tab_id.clone();
        let accelerator_handler = AcceleratorKeyPressedEventHandler::create(Box::new(
            move |_sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                if unsafe { args.KeyEventKind(&mut kind) }.is_err() {
                    return Ok(());
                }
                // 只处理按下；Alt 组合可能以 SYSTEM_KEY_DOWN 投递。
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                {
                    return Ok(());
                }
                let mut virtual_key = 0u32;
                if unsafe { args.VirtualKey(&mut virtual_key) }.is_err() {
                    return Ok(());
                }
                let Some(action) = super::shortcuts::map_shortcut(
                    virtual_key,
                    key_is_down(VK_CONTROL),
                    key_is_down(VK_SHIFT),
                    key_is_down(VK_MENU),
                ) else {
                    return Ok(());
                };
                let _ = unsafe { args.SetHandled(true) };
                let payload = ShortcutRequestedPayload {
                    action: action.as_str(),
                    index: action.index(),
                    tab_id: tab_shortcut.clone(),
                };
                let _ = app_shortcut.emit_to(
                    WORKBENCH_WINDOW_LABEL,
                    EVENT_SHORTCUT_REQUESTED,
                    payload,
                );
                Ok(())
            },
        ));
        let mut accelerator_token = 0i64;
        let _ =
            unsafe { controller.add_AcceleratorKeyPressed(&accelerator_handler, &mut accelerator_token) };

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

        // 标签图标：WebView2 自己解析页面 favicon（走子 WebView 的会话与代理，登录后的站点也能取到），
        // 图标 URL 变化（含新页面没有图标）时读取 PNG 交给标签栏。
        if let Ok(webview15) = core.cast::<ICoreWebView2_15>() {
            let app_favicon = app.clone();
            let state_favicon = state.clone();
            let tab_favicon = tab_id.clone();
            let favicon_handler = FaviconChangedEventHandler::create(Box::new(move |sender, _args| {
                if let Some(sender) = sender {
                    capture_favicon(&sender, &app_favicon, &state_favicon, &tab_favicon);
                }
                Ok(())
            }));
            let mut favicon_token = 0i64;
            let _ = unsafe { webview15.add_FaviconChanged(&favicon_handler, &mut favicon_token) };
        }

        // 音频状态与静音（v20）：文档播放音频/静音属性变化时读取当前值并推送给前端。
        if let Ok(webview8) = core.cast::<ICoreWebView2_8>() {
            let app_audio = app.clone();
            let state_audio = state.clone();
            let tab_audio = tab_id.clone();
            let audio_handler = IsDocumentPlayingAudioChangedEventHandler::create(Box::new(
                move |sender, _args| {
                    if let Some(sender) = sender {
                        publish_audio_state_from_core(
                            &sender,
                            &app_audio,
                            &state_audio,
                            &tab_audio,
                        );
                    }
                    Ok(())
                },
            ));
            let mut audio_token = 0i64;
            let _ = unsafe {
                webview8.add_IsDocumentPlayingAudioChanged(&audio_handler, &mut audio_token)
            };

            let app_muted = app.clone();
            let state_muted = state.clone();
            let tab_muted = tab_id.clone();
            let muted_handler =
                IsMutedChangedEventHandler::create(Box::new(move |sender, _args| {
                    if let Some(sender) = sender {
                        publish_audio_state_from_core(
                            &sender,
                            &app_muted,
                            &state_muted,
                            &tab_muted,
                        );
                    }
                    Ok(())
                }));
            let mut muted_token = 0i64;
            let _ = unsafe { webview8.add_IsMutedChanged(&muted_handler, &mut muted_token) };
        }

        let Ok(webview4) = core.cast::<ICoreWebView2_4>() else {
            return;
        };

        // 下载：改写到系统「下载」目录（重名去重），推送进度/终态/取消并持久化记录。
        let app_download = app.clone();
        let state_download = state.clone();
        let tab_download = tab_id.clone();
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

                // 首次使用时懒加载持久化记录（重启后的旧记录与 id 续号），再登记本次下载。
                if let Some(db) = app_db(&app_download) {
                    state_download.ensure_downloads_loaded(&db);
                }
                let mut total_expected: i64 = 0;
                let _ = unsafe { operation.TotalBytesToReceive(&mut total_expected) };
                let (record, _reused) = state_download.begin_download(
                    &url,
                    &path,
                    total_expected.max(0) as u64,
                );
                let download_id = record.id;
                state_download.register_download_op(
                    download_id,
                    tab_download.clone(),
                    operation.clone(),
                );
                emit_downloads(&app_download, &state_download);
                persist_downloads_for_app(&app_download, &state_download);

                // 进度：按 id 更新内存记录；≥200ms 节流推送事件；不写盘。
                let app_progress = app_download.clone();
                let state_progress = state_download.clone();
                let mut bytes_token = 0i64;
                let _ = unsafe {
                    operation.add_BytesReceivedChanged(
                        &BytesReceivedChangedEventHandler::create(Box::new(move |operation, _| {
                            let Some(operation) = operation else {
                                return Ok(());
                            };
                            let mut received: i64 = 0;
                            if unsafe { operation.BytesReceived(&mut received) }.is_err() {
                                return Ok(());
                            }
                            let mut total: i64 = 0;
                            let _ = unsafe { operation.TotalBytesToReceive(&mut total) };
                            state_progress.update_download_progress(
                                download_id,
                                received.max(0) as u64,
                                total.max(0) as u64,
                            );
                            if state_progress.should_emit_progress(download_id, now_millis()) {
                                emit_downloads(&app_progress, &state_progress);
                            }
                            Ok(())
                        })),
                        &mut bytes_token,
                    )
                };

                // 完成/失败/取消：按 id 落终态、清操作句柄、取消时清理残留文件，通知并落盘。
                let app_finished = app_download.clone();
                let state_finished = state_download.clone();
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
                            let mut final_path: Option<PathBuf> = None;
                            let category = if success {
                                let mut path_ptr = PWSTR::null();
                                if unsafe { operation.ResultFilePath(&mut path_ptr) }.is_ok() {
                                    final_path = Some(PathBuf::from(take_pwstr(path_ptr)));
                                }
                                None
                            } else {
                                let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON(0);
                                let raw_reason = if unsafe { operation.InterruptReason(&mut reason) }
                                    .is_ok()
                                {
                                    reason.0
                                } else {
                                    0
                                };
                                Some(classify_interrupt_reason(raw_reason))
                            };
                            let finished = state_finished.finish_download_by_id(
                                download_id,
                                success,
                                category,
                                final_path.as_deref(),
                            );
                            // 用户取消：best-effort 清理本次分配目标路径的残留文件（只删该记录路径）。
                            if let Some(record) = finished.as_ref() {
                                if record.state == DownloadState::Canceled
                                    && !record.path.is_empty()
                                {
                                    let _ = std::fs::remove_file(&record.path);
                                }
                            }
                            emit_downloads(&app_finished, &state_finished);
                            persist_downloads_for_app(&app_finished, &state_finished);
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

/// 响应 `FaviconChanged`：读当前图标 URI；页面没有图标则清空标签图标，否则异步取 PNG
/// （WebView2 `ICoreWebView2_15::GetFavicon`）。
#[cfg(windows)]
fn capture_favicon(
    sender: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: &AppHandle,
    state: &Arc<BrowserState>,
    tab_id: &str,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_15, COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
    };
    use webview2_com::{take_pwstr, GetFaviconCompletedHandler};
    use windows_core::{Interface, PWSTR};

    let Ok(webview) = sender.cast::<ICoreWebView2_15>() else {
        return;
    };
    let mut uri_ptr = PWSTR::null();
    let has_icon =
        unsafe { webview.FaviconUri(&mut uri_ptr) }.is_ok() && !take_pwstr(uri_ptr).trim().is_empty();
    if !has_icon {
        publish_favicon(app, state, tab_id, None);
        return;
    }
    let app_done = app.clone();
    let state_done = state.clone();
    let tab_done = tab_id.to_string();
    let handler = GetFaviconCompletedHandler::create(Box::new(move |result, stream| {
        let data_url = match (result, stream) {
            (Ok(()), Some(stream)) => favicon_png_data_url(&stream),
            _ => None,
        };
        publish_favicon(&app_done, &state_done, &tab_done, data_url);
        Ok(())
    }));
    let _ = unsafe { webview.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &handler) };
}

/// 从 `GetFavicon` 返回的图标流生成 PNG data URL；空流或超过上限返回 None。
#[cfg(windows)]
fn favicon_png_data_url(stream: &windows::Win32::System::Com::IStream) -> Option<String> {
    use base64::Engine as _;

    let mut data: Vec<u8> = Vec::new();
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        let mut read: u32 = 0;
        let hr = unsafe {
            stream.Read(
                buf.as_mut_ptr() as *mut core::ffi::c_void,
                buf.len() as u32,
                Some(&mut read),
            )
        };
        if hr.is_err() || read == 0 {
            break;
        }
        data.extend_from_slice(&buf[..read as usize]);
        if data.len() > MAX_FAVICON_BYTES {
            return None;
        }
    }
    if data.is_empty() {
        return None;
    }
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&data)
    ))
}

/// 更新标签音频状态并推送真正变化的字段；与上次相同则不重复推送。
fn publish_audio_state(
    app: &AppHandle,
    state: &BrowserState,
    tab_id: &str,
    playing: Option<bool>,
    muted: Option<bool>,
) {
    let Some(patch) = state.update_audio_state(tab_id, playing, muted) else {
        return;
    };
    emit_payload(
        app,
        TabUpdatedPayload {
            tab_id: tab_id.to_string(),
            url: None,
            title: None,
            loading: None,
            can_go_back: None,
            can_go_forward: None,
            favicon: None,
            playing_audio: patch.playing,
            muted: patch.muted,
        },
    );
}

/// 读取 WebView2 当前音频属性并交给 [`publish_audio_state`] 去重推送。
#[cfg(windows)]
fn publish_audio_state_from_core(
    sender: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: &AppHandle,
    state: &Arc<BrowserState>,
    tab_id: &str,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
    use windows_core::{Interface, BOOL};

    let Ok(webview8) = sender.cast::<ICoreWebView2_8>() else {
        return;
    };
    let mut playing = BOOL(0);
    let mut muted = BOOL(0);
    let playing = unsafe { webview8.IsDocumentPlayingAudio(&mut playing) }
        .ok()
        .map(|_| playing.as_bool());
    let muted = unsafe { webview8.IsMuted(&mut muted) }
        .ok()
        .map(|_| muted.as_bool());
    publish_audio_state(app, state, tab_id, playing, muted);
}

/// 图标变化时更新内存状态并推送前端；与上次相同则不重复推送。
#[cfg(windows)]
fn publish_favicon(app: &AppHandle, state: &BrowserState, tab_id: &str, data_url: Option<String>) {
    if state.favicon_of(tab_id) == data_url {
        return;
    }
    state.set_favicon(tab_id, data_url.clone());
    emit_payload(
        app,
        TabUpdatedPayload {
            tab_id: tab_id.to_string(),
            url: None,
            title: None,
            loading: None,
            can_go_back: None,
            can_go_forward: None,
            favicon: Some(data_url),
            playing_audio: None,
            muted: None,
        },
    );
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

/// 设置标签静音（WebView2 `ICoreWebView2_8::SetIsMuted`），返回实际生效的静音状态。
pub fn set_muted(
    app: &AppHandle,
    state: &BrowserState,
    tab_id: &str,
    muted: bool,
) -> AppResult<bool> {
    let webview = require_webview(app, tab_id)?;
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
        use windows_core::{Interface, BOOL};

        let (tx, rx) = std::sync::mpsc::channel();
        let scheduled = webview
            .with_webview(move |platform| {
                let controller = platform.controller();
                let result = match unsafe { controller.CoreWebView2() } {
                    Ok(core) => match core.cast::<ICoreWebView2_8>() {
                        Ok(webview8) => match unsafe { webview8.SetIsMuted(muted) } {
                            Ok(()) => {
                                let mut actual = BOOL(0);
                                let actual = unsafe { webview8.IsMuted(&mut actual) }
                                    .ok()
                                    .map(|_| actual.as_bool())
                                    .unwrap_or(muted);
                                Ok(actual)
                            }
                            Err(_) => Err(()),
                        },
                        Err(_) => Err(()),
                    },
                    Err(_) => Err(()),
                };
                let _ = tx.send(result);
            })
            .is_ok();
        let received = if scheduled {
            rx.recv_timeout(Duration::from_millis(800)).ok()
        } else {
            None
        };
        match received {
            Some(Ok(actual)) => {
                publish_audio_state(app, state, tab_id, None, Some(actual));
                Ok(actual)
            }
            _ => Err(AppError::Validation("设置标签静音失败".into())),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = webview;
        publish_audio_state(app, state, tab_id, None, Some(muted));
        Ok(muted)
    }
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

/// 隐藏后的标签尝试挂起（WebView2 `ICoreWebView2_3::TrySuspend`）：暂停页面脚本定时器与动画，
/// 让系统可以回收渲染进程内存（类似 Edge 的标签休眠）。
///
/// 前置条件：子 WebView 已隐藏（`IsVisible == false`）；WebView2 判定当前不适合休眠时
/// （页面正在播放音频、有活动下载、被 DevTools 检查等）会以 `isSuccessful = false` 结束，
/// 保持原样即可，不影响浏览。调用方保证先 `hide()` 再调用本函数。
#[cfg(windows)]
fn suspend_webview(webview: &Webview<Wry>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use webview2_com::TrySuspendCompletedHandler;
    use windows_core::Interface;

    let _ = webview.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        let Ok(webview3) = core.cast::<ICoreWebView2_3>() else {
            return;
        };
        let handler =
            TrySuspendCompletedHandler::create(Box::new(move |_result, _suspended| Ok(())));
        let _ = unsafe { webview3.TrySuspend(&handler) };
    });
}

#[cfg(not(windows))]
fn suspend_webview(_webview: &Webview<Wry>) {}

/// 在重新显示被挂起的标签前恢复运行（WebView2 `ICoreWebView2_3::Resume`）。
/// WebView2 在 WebView 重新可见时也会自动恢复，这里显式调用让恢复先于显示发生。
#[cfg(windows)]
fn resume_webview(webview: &Webview<Wry>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows_core::{Interface, BOOL};

    let _ = webview.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        let Ok(webview3) = core.cast::<ICoreWebView2_3>() else {
            return;
        };
        let mut suspended = BOOL(0);
        if unsafe { webview3.IsSuspended(&mut suspended) }.is_ok() && suspended.as_bool() {
            let _ = unsafe { webview3.Resume() };
        }
    });
}

#[cfg(not(windows))]
fn resume_webview(_webview: &Webview<Wry>) {}

/// 隐藏标签挂起前的去抖窗口：窗口期内切回/重新显示则放弃挂起，避免快速切换标签时反复冻结、裁剪与换页。
const SUSPEND_DEBOUNCE: Duration = Duration::from_millis(1200);

/// 延迟挂起隐藏标签：登记新代次后等 `SUSPEND_DEBOUNCE`，到点仍未被重新显示/重新调度才调用 `TrySuspend`。
fn schedule_suspend(app: &AppHandle, state: &Arc<BrowserState>, tab_id: &str) {
    let Some(token) = state.begin_deferred_suspend(tab_id) else {
        return;
    };
    let app = app.clone();
    let state = state.clone();
    let tab_id = tab_id.to_string();
    let label = tab_label(&tab_id);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SUSPEND_DEBOUNCE).await;
        if !state.take_deferred_suspend(&tab_id, token) {
            return;
        }
        if let Some(webview) = app.get_webview(&label) {
            suspend_webview(&webview);
        }
    });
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

    let builder: WebviewBuilder<Wry> = WebviewBuilder::new(
        label.clone(),
        WebviewUrl::External(parsed),
    )
    .devtools(true)
    .focused(false)
    .initialization_script(new_tab_bridge_script())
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
        // 普通页面：拒绝真实窗口，由初始化脚本的 window.open 兜底转应用内新标签。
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
                favicon: None,
                playing_audio: None,
                muted: None,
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
                // 新导航开始：旧文档卸载后不再有音频播放；主动清空播放态，静音状态保持不变。
                let _ = state_load.update_audio_state(&tab_load, Some(false), None);
                emit_payload(
                    &app_load,
                    TabUpdatedPayload {
                        tab_id: tab_load.clone(),
                        url: Some(url_now),
                        title: None,
                        loading: Some(true),
                        can_go_back: None,
                        can_go_forward: None,
                        favicon: None,
                        playing_audio: Some(false),
                        muted: None,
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
                        favicon: None,
                        playing_audio: None,
                        muted: None,
                    },
                );
                // 回调运行在主线程：把历史状态查询与使用计数放到阻塞线程池；
                // 阻塞线程内按 label 重新取 WebView 句柄（不跨线程移动 Webview）。
                let app_for_task = app_load.clone();
                let tab_for_task = tab_load.clone();
                let title_for_history = state_load.title_of(&tab_load);
                let url_for_history = url_now.clone();
                schedule_blank_check(app_load.clone(), tab_load.clone(), url_now);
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
                            favicon: None,
                            playing_audio: None,
                            muted: None,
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
    state.insert_tab(&tab_id, &url);
    if active {
        // 新建即为活动标签：先隐藏其余标签的子 WebView，避免旧页盖在新页上；延迟去抖后挂起释放后台内存。
        for other in state.tab_ids() {
            if other == tab_id {
                continue;
            }
            if let Some(existing) = app.get_webview(&tab_label(&other)) {
                let _ = existing.hide();
                schedule_suspend(&app, &state, &other);
            }
        }
        state.mark_visible(&tab_id);
    } else {
        let _ = webview.hide();
        schedule_suspend(&app, &state, &tab_id);
    }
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

/// 激活标签：隐藏其余标签并登记延迟去抖挂起，恢复并显示目标标签（空白标签只隐藏其余）。
pub fn activate_tab(
    app: &AppHandle,
    state: &Arc<BrowserState>,
    tab_id: &str,
    bounds: Bounds,
) -> AppResult<()> {
    state.mark_visible(tab_id);
    for other in state.tab_ids() {
        if other == tab_id {
            continue;
        }
        if let Some(webview) = app.get_webview(&tab_label(&other)) {
            let _ = webview.hide();
            schedule_suspend(app, state, &other);
        }
    }
    if let Some(webview) = app.get_webview(&tab_label(tab_id)) {
        let b = bounds.sanitized();
        resume_webview(&webview);
        let _ = webview.set_position(LogicalPosition::new(b.x, b.y));
        let _ = webview.set_size(LogicalSize::new(b.width, b.height));
        let _ = webview.show();
    }
    Ok(())
}

/// 隐藏全部子 WebView。`suspend` 为真时（离开浏览器模块、窗口不可见、回到空白起始页）清空可见标记，
/// 并为全部标签登记延迟去抖挂起（连活动标签一并挂起）；仅被全局弹层临时遮挡时为假，只隐藏、不改变挂起计划。
pub fn hide_all(app: &AppHandle, state: &Arc<BrowserState>, suspend: bool) {
    let tab_ids = state.tab_ids();
    for tab_id in &tab_ids {
        if let Some(webview) = app.get_webview(&tab_label(tab_id)) {
            let _ = webview.hide();
        }
    }
    if suspend {
        state.clear_visible();
        for tab_id in &tab_ids {
            schedule_suspend(app, state, tab_id);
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

    #[test]
    fn deferred_suspend_token_cancels_on_show_and_reschedule() {
        let state = BrowserState::new();
        state.insert_tab("t1", "https://example.com/");
        state.insert_tab("t2", "https://example.com/");
        state.mark_visible("t2");

        // 隐藏的 t1 登记一次挂起，到点可消费（只放行一次）
        let token1 = state.begin_deferred_suspend("t1").expect("隐藏标签应可登记挂起");
        assert!(state.take_deferred_suspend("t1", token1));
        assert!(!state.take_deferred_suspend("t1", token1));

        // 窗口期内重新显示（切回）→ 旧 token 作废
        let token2 = state.begin_deferred_suspend("t1").expect("t1 仍隐藏可再次登记");
        state.mark_visible("t1");
        assert!(!state.take_deferred_suspend("t1", token2));

        // 重新调度（例如反复重新激活其它标签）→ 旧 token 作废，新 token 生效
        state.mark_visible("t2");
        let token3 = state.begin_deferred_suspend("t1").unwrap();
        let token4 = state.begin_deferred_suspend("t1").unwrap();
        assert_ne!(token3, token4);
        assert!(!state.take_deferred_suspend("t1", token3));
        assert!(state.take_deferred_suspend("t1", token4));

        // 当前可见标签不登记挂起；全部隐藏（clear_visible）后恢复可登记
        assert!(state.begin_deferred_suspend("t2").is_none());
        state.clear_visible();
        assert!(state.begin_deferred_suspend("t2").is_some());

        // 关闭标签后 token 失效
        let token5 = state.begin_deferred_suspend("t1").unwrap();
        state.remove_tab("t1");
        assert!(!state.take_deferred_suspend("t1", token5));
    }

    #[test]
    fn audio_state_updates_dedupe_and_keep_other_field() {
        let state = BrowserState::new();
        state.insert_tab("t1", "https://example.com/");
        assert!(state.update_audio_state("missing", Some(true), None).is_none());

        let playing = state
            .update_audio_state("t1", Some(true), None)
            .expect("播放状态变化应返回补丁");
        assert_eq!(playing.playing, Some(true));
        assert_eq!(playing.muted, None);
        // 同值重复上报不产生补丁（命令与 WebView2 事件去重）
        assert!(state.update_audio_state("t1", Some(true), None).is_none());

        let muted = state
            .update_audio_state("t1", None, Some(true))
            .expect("静音状态变化应返回补丁");
        assert_eq!(muted.playing, None);
        assert_eq!(muted.muted, Some(true));

        let both = state
            .update_audio_state("t1", Some(false), Some(false))
            .expect("两个字段同时变化");
        assert_eq!(both.playing, Some(false));
        assert_eq!(both.muted, Some(false));
        assert!(state.update_audio_state("t1", Some(false), Some(false)).is_none());
    }
}