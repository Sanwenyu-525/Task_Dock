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
use super::popups::{classify_new_window, is_google_account_signin, NewWindowTarget};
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
/// 子 WebView 内的导航被取消并转交系统默认浏览器时发给宿主页面（如 Google 账号登录）。
pub const EVENT_EXTERNAL_OPEN: &str = "browser://external-open";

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

/// 转交系统默认浏览器的载荷：宿主页面据此提示用户（例如 Google 不允许在嵌入式 WebView 登录账号）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalOpenPayload {
    pub tab_id: String,
    pub url: String,
    pub reason: &'static str,
    /// 系统默认浏览器是否成功拉起；false 时前端仍需提示原因。
    pub opened: bool,
}

/// 把嵌入式 WebView 内无法完成的导航交给系统默认浏览器打开，并把结果事件发给宿主页面。
pub(super) fn open_external_url(app: &AppHandle, tab_id: &str, url: &str, reason: &'static str) {
    use tauri_plugin_opener::OpenerExt;
    let opened = match app.opener().open_url(url, None::<&str>) {
        Ok(()) => true,
        Err(error) => {
            eprintln!("[embedded-browser] 无法用系统浏览器打开 {url}: {error}");
            false
        }
    };
    let _ = app.emit_to(
        WORKBENCH_WINDOW_LABEL,
        EVENT_EXTERNAL_OPEN,
        ExternalOpenPayload {
            tab_id: tab_id.to_string(),
            url: url.to_string(),
            reason,
            opened,
        },
    );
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

mod state;
mod runtime;
mod webview_ops;
mod hooks;
mod media;
mod navigation;
mod tabs;
#[cfg(test)]
mod tests;

pub use runtime::{ensure_downloads_loaded_for_app, persist_downloads_for_app, tab_label, validate_tab_id};
pub use webview_ops::{clear_find, find_in_page, query_history_state};
pub use navigation::{go_back, go_forward, set_muted, set_zoom, stop_loading};
pub use tabs::{activate_tab, back, close_devtools, close_tab, create_tab, focus, forward, hide_all, navigate, open_devtools, reload, set_bounds, stop};
use runtime::{app_db, bump_use_for_url, emit_downloads, emit_payload, record_history_for_url, write_downloads_setting};
use webview_ops::{VK_CONTROL, VK_MENU, VK_SHIFT, core_webview_do, key_is_down, schedule_blank_check};
use hooks::{attach_webview_hooks};
use media::{capture_favicon, publish_audio_state, publish_audio_state_from_core};
use navigation::{resume_webview, schedule_suspend};
use tabs::{require_webview};
