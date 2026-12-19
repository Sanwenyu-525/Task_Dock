//! 桌面层（Desktop Layer）：把一个透明窗口挂到桌面壁纸层（Explorer 的 WorkerW），
//! 在原生桌面图标之下显示默认态胶囊。决策见 `docs/adr/0048`，落地方案见
//! `docs/features/desktop-layer/README.md`。
//!
//! 边界：不注入 Explorer、不改系统文件；挂载与鼠标转发复用
//! `tauri-plugin-wallpaper`（锁 4.1.0）；窗口不放文本输入，也不抢前台焦点。
//! 「轻」由本模块自己保证：桌面不在前台时发可见性事件，页面停掉动画与定时器
//! （WebView 不会因遮挡自停，见 ADR 的实测）。
//!
//! 状态机：`Disabled → Enabled → Disabled`，所有转换由全局 `STATE` 互斥串行；
//! `status()` 实时回读挂载状态，不缓存假值。

pub mod commands;
mod visibility;
mod windows;

pub use windows::LAYER_LABEL;

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_wallpaper::{AttachRequest, DetachRequest, WallpaperExt};

use crate::db::{Db, Settings};
use crate::error::{AppError, AppResult};

/// 「桌面前台」变化事件（payload：`{ desktop_foreground: bool }`）。
pub const EVENT_VISIBILITY: &str = "desktop-layer://visibility";
/// 隐身状态变化事件（payload：`{ hidden: bool }`），供页面跨窗口同步。
pub const EVENT_HIDDEN: &str = "desktop-layer://hidden";

const SETTING_KEY: &str = "desktop_layer_enabled";

/// 自动启用失败后的有界重试：开机自启时 Explorer 可能晚于本程序就绪。
const ATTACH_RETRIES: u32 = 3;
const ATTACH_RETRY_DELAY: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DesktopLayerStatus {
    pub supported: bool,
    /// 运行态：窗口已创建并成功挂到桌面壁纸层。
    pub enabled: bool,
    /// 设置期望值（下次启动按此恢复）。
    pub desired: bool,
    /// 隐身：隐藏胶囊，只留恢复拉手。
    pub hidden: bool,
    /// 桌面是否在前台；不在前台时页面停止动画与定时器。
    pub desktop_foreground: bool,
    pub watcher_active: bool,
    /// 主屏工作区（物理像素）：胶囊避开任务栏的依据。
    pub work_area: Option<[i32; 4]>,
    pub last_error: Option<String>,
}

struct LayerState {
    enabled: bool,
    desired: bool,
    hidden: bool,
    desktop_foreground: bool,
    watcher: Option<visibility::ForegroundWatcher>,
    last_error: Option<String>,
}

static STATE: Mutex<LayerState> = Mutex::new(LayerState {
    enabled: false,
    desired: false,
    hidden: false,
    desktop_foreground: true,
    watcher: None,
    last_error: None,
});

fn lock_state() -> MutexGuard<'static, LayerState> {
    STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn set_desktop_foreground(value: bool) {
    lock_state().desktop_foreground = value;
}

/// 实时状态：是否挂载以插件登记为准，不缓存。
pub fn status(app: &AppHandle) -> DesktopLayerStatus {
    let state = lock_state();
    DesktopLayerStatus {
        supported: cfg!(windows),
        enabled: state.enabled && app.wallpaper().is_attached(LAYER_LABEL),
        desired: state.desired,
        hidden: state.hidden,
        desktop_foreground: state.desktop_foreground,
        watcher_active: state.watcher.is_some(),
        work_area: windows::primary_work_area(),
        last_error: state.last_error.clone(),
    }
}

fn emit_settings_changed(app: &AppHandle) {
    let _ = app.emit(
        "settings-changed",
        serde_json::json!({
            "keys": [SETTING_KEY],
            "origin": "desktop-layer",
            "revision": 0,
        }),
    );
}

fn persist_desired(app: &AppHandle, db: &Db, enabled: bool) {
    if let Err(error) = db.set_setting(SETTING_KEY, serde_json::json!(enabled)) {
        tracing::warn!("保存桌面层开关设置失败: {error}");
    }
    lock_state().desired = enabled;
    emit_settings_changed(app);
}

// ── 启停事务 ────────────────────────────────────────────────

/// 单次启用：建窗 → 启动前台监听 → 挂载 → 显示。
/// 必须在主线程之外调用（插件的挂载会与主线程互等）。
fn enable_once(app: &AppHandle) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("桌面层仅支持 Windows".into());
    }
    if lock_state().enabled {
        return Ok(());
    }
    // 清掉上次失败可能遗留的窗口（正常路径不存在）。
    windows::destroy_layer_window(app);
    windows::create_layer_window(app)?;

    // 前台监听先于挂载启动：页面一显示就能拿到正确的前台状态。
    let watcher = match visibility::ForegroundWatcher::start(app.clone()) {
        Ok(watcher) => Some(watcher),
        Err(error) => {
            tracing::warn!("桌面层前台监听未启动（离开桌面不会自动暂停）: {error}");
            None
        }
    };

    // 只转发鼠标：键盘转发会在点击桌面时给壁纸窗口抢真实焦点，而桌面层没有文本输入。
    let request = AttachRequest::new(LAYER_LABEL).with_input_forwarding(true, false);
    if let Err(error) = app.wallpaper().attach(request) {
        if let Some(watcher) = watcher {
            watcher.stop();
        }
        windows::destroy_layer_window(app);
        return Err(format!("挂到桌面壁纸层失败：{error}"));
    }

    {
        let mut state = lock_state();
        state.enabled = true;
        state.hidden = false;
        state.watcher = watcher;
        state.last_error = None;
    }
    if let Some(window) = app.get_webview_window(LAYER_LABEL) {
        let _ = window.show();
    }
    Ok(())
}

/// 关闭运行态（不写设置）。必须在主线程之外调用。
fn disable_inner(app: &AppHandle) {
    let watcher = {
        let mut state = lock_state();
        state.enabled = false;
        state.hidden = false;
        state.watcher.take()
    };
    if let Some(watcher) = watcher {
        watcher.stop();
    }
    let _ = app.wallpaper().detach(DetachRequest::new(LAYER_LABEL));
    windows::destroy_layer_window(app);
}

/// 启用 / 关闭桌面层（设置页唯一写入口）。
pub async fn set_enabled(
    app: AppHandle,
    db: Arc<Db>,
    enabled: bool,
) -> AppResult<DesktopLayerStatus> {
    if enabled {
        if let Err(error) = enable_once(&app) {
            lock_state().last_error = Some(error.clone());
            return Err(AppError::Unavailable(format!("启用桌面层失败：{error}")));
        }
        persist_desired(&app, &db, true);
    } else {
        disable_inner(&app);
        lock_state().last_error = None;
        persist_desired(&app, &db, false);
    }
    Ok(status(&app))
}

/// 隐身 / 恢复：只切页面显示，不卸载、不改设置期望值。
pub async fn set_hidden(app: AppHandle, hidden: bool) -> AppResult<DesktopLayerStatus> {
    {
        let mut state = lock_state();
        if !state.enabled {
            return Err(AppError::Unavailable("桌面层未启用".into()));
        }
        state.hidden = hidden;
    }
    let _ = app.emit(EVENT_HIDDEN, serde_json::json!({ "hidden": hidden }));
    Ok(status(&app))
}

// ── 启动 / 退出 ─────────────────────────────────────────────

/// 启动后按设置期望值自动启用；失败做有界重试后只记录，不影响应用启动。
pub async fn auto_enable(app: AppHandle, db: Arc<Db>) {
    let desired = Settings::load(&db)
        .map(|settings| settings.desktop_layer_enabled)
        .unwrap_or(false);
    lock_state().desired = desired;
    if !desired || !cfg!(windows) {
        return;
    }
    for attempt in 0..=ATTACH_RETRIES {
        match enable_once(&app) {
            Ok(()) => {
                tracing::info!("桌面层已按上次设置自动挂载");
                return;
            }
            Err(error) if attempt == ATTACH_RETRIES => {
                tracing::warn!("桌面层自动挂载失败（已重试 {ATTACH_RETRIES} 次）: {error}");
                lock_state().last_error = Some(error);
            }
            Err(error) => {
                tracing::warn!("桌面层自动挂载失败，稍后重试: {error}");
                tauri::async_runtime::spawn_blocking(|| std::thread::sleep(ATTACH_RETRY_DELAY))
                    .await
                    .ok();
            }
        }
    }
}

/// 进程退出清理：停前台监听、卸载并销毁窗口；保留设置期望值。
pub fn shutdown_on_exit(app: &AppHandle) {
    let watcher = {
        let mut state = lock_state();
        state.enabled = false;
        state.hidden = false;
        state.watcher.take()
    };
    if let Some(watcher) = watcher {
        watcher.stop();
    }
    // 退出事件在主线程上：插件的挂载调用不能在这里执行，交给后台线程尽力而为。
    let handle = app.clone();
    std::thread::spawn(move || {
        let _ = handle.wallpaper().detach(DetachRequest::new(LAYER_LABEL));
    });
    windows::destroy_layer_window(app);
}
