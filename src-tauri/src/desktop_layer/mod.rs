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

pub mod agenda;
mod badges;
mod cabin;
pub mod commands;
mod desktop_layout;
mod desktop_layout_store;
mod drawer;
pub mod desktop_files;
mod geometry;
pub mod icons;
mod icons_recovery;
pub mod metrics;
mod note;
mod paste_image;
pub(crate) mod prompt;
pub mod shell_menu;
mod visibility;
mod windows;

pub use cabin::{close_cabin, open_cabin, toggle_cabin};
pub(crate) use cabin::close_cabin_for_intent;
pub use windows::{CABIN_LABEL, LAYER_LABEL, PROMPT_LABEL};

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_wallpaper::{AttachRequest, DetachRequest, WallpaperExt};

use crate::db::{Db, Settings};
use crate::error::{AppError, AppResult};

/// 「桌面前台」变化事件（payload：`{ desktop_foreground: bool }`）。
pub const EVENT_VISIBILITY: &str = "desktop-layer://visibility";
/// 隐身状态变化事件（payload：`{ hidden: bool }`），供页面跨窗口同步。
pub const EVENT_HIDDEN: &str = "desktop-layer://hidden";
/// 桌面舱开合事件；携带与 status.cabin_intent 相同的 revision 与目标。
pub const EVENT_CABIN: &str = "desktop-layer://cabin";
/// 场景变化事件（payload：`{ scene }`），供桌面层与桌面舱同步。
pub const EVENT_SCENE: &str = "desktop-layer://scene";

/// 桌面层场景：只变布局与主题，不换壁纸（ADR-0048 用户确认）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scene {
    Daily,
    Coding,
    Writing,
    Focus,
}

impl Scene {
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim() {
            "daily" => Some(Self::Daily),
            "coding" => Some(Self::Coding),
            "writing" => Some(Self::Writing),
            "focus" => Some(Self::Focus),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::Coding => "coding",
            Self::Writing => "writing",
            Self::Focus => "focus",
        }
    }
}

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
    /// 当前场景：daily / coding / writing / focus（仅运行态，不持久化）。
    pub scene: Scene,
    /// 桌面舱当前是否打开。
    pub cabin_open: bool,
    /// 最新开舱意图在进程内可回读；快照与事件使用同一代际。
    pub cabin_intent: cabin::CabinIntentSnapshot,
    /// 运行态：原生桌面图标视图是否已由桌面层接管（隐藏/禁用原生图标视图）。
    pub take_over_icons: bool,
    /// 最近一次接管/恢复桌面图标的错误（成功时为空）。
    pub icons_last_error: Option<String>,
    pub icons_recovery: Option<icons::RecoveryStatus>,
    pub last_error: Option<String>,
}

struct LayerState {
    enabled: bool,
    desired: bool,
    hidden: bool,
    desktop_foreground: bool,
    watcher: Option<visibility::ForegroundWatcher>,
    scene: Scene,
    cabin_open: bool,
    cabin_opened_at: Option<Instant>,
    cabin_intent: cabin::CabinIntentState,
    last_error: Option<String>,
}

impl LayerState {
    fn close_cabin_if_current(&mut self, expected: Option<&str>) -> Option<cabin::CabinIntentSnapshot> {
        if !self.cabin_open || !self.cabin_intent.matches(expected) { return None; }
        Some(self.clear_cabin())
    }

    fn clear_cabin(&mut self) -> cabin::CabinIntentSnapshot {
        if self.cabin_open {
            self.cabin_intent.end();
        }
        self.cabin_open = false;
        self.cabin_opened_at = None;
        self.cabin_intent.snapshot(false)
    }
}

static STATE: Mutex<LayerState> = Mutex::new(LayerState {
    enabled: false,
    desired: false,
    hidden: false,
    desktop_foreground: true,
    watcher: None,
    scene: Scene::Daily,
    cabin_open: false,
    cabin_opened_at: None,
    cabin_intent: cabin::CabinIntentState::new(),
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
    let (supported, enabled, desired, hidden, desktop_foreground, watcher_active, scene, cabin_open, cabin_intent, last_error) = {
        let state = lock_state();
        (
            cfg!(windows),
            state.enabled && app.wallpaper().is_attached(LAYER_LABEL),
            state.desired,
            state.hidden,
            state.desktop_foreground,
            state.watcher.is_some(),
            state.scene,
            state.cabin_open,
            state.cabin_intent.snapshot(state.cabin_open),
            state.last_error.clone(),
        )
    };
    let (take_over_icons, icons_last_error, icons_recovery) = icons::status();
    DesktopLayerStatus {
        supported,
        enabled,
        desired,
        hidden,
        desktop_foreground,
        watcher_active,
        work_area: windows::primary_work_area(),
        scene,
        cabin_open,
        cabin_intent,
        take_over_icons,
        icons_last_error,
        icons_recovery,
        last_error,
    }
}

fn emit_settings_changed(app: &AppHandle, keys: &[&str]) {
    let _ = app.emit(
        "settings-changed",
        serde_json::json!({
            "keys": keys,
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
    emit_settings_changed(app, &[SETTING_KEY]);
}

// ── 启停事务 ────────────────────────────────────────────────

/// 启用失败的两类结果：挂载失败可退化到「只有桌面舱」，建窗等致命错误必须整体回滚。
enum EnableError {
    /// 壁纸层挂载失败：桌面层窗口销毁，桌面舱窗口保留供退化形态呼出。
    Attach(String),
    /// 平台不支持或建窗失败：没有任何可用形态，清理后返回错误。
    Fatal(String),
}

impl EnableError {
    fn message(&self) -> &str {
        match self {
            Self::Attach(message) | Self::Fatal(message) => message.as_str(),
        }
    }
}

/// 单次启用：建窗 → 启动前台监听 → 挂载 → 显示。
/// 必须在主线程之外调用（插件的挂载会与主线程互等）。
///
/// 挂载失败（无 Progman / 系统更新后层级不成立）时不销毁桌面舱窗口：进入退化形态，
/// 由设置页按钮、托盘菜单或全局快捷键呼出桌面舱，设置页如实显示「未挂载」。
fn enable_once(app: &AppHandle) -> Result<(), EnableError> {
    if !cfg!(windows) {
        return Err(EnableError::Fatal("桌面层仅支持 Windows".into()));
    }
    if lock_state().enabled {
        return Ok(());
    }
    // 清掉上次失败可能遗留的窗口（正常路径不存在）。
    windows::destroy_layer_window(app);
    windows::destroy_cabin_window(app);
    drawer::destroy_drawer_window(app);
    prompt::force_close(app);
    {
        let mut state = lock_state();
        state.clear_cabin();
    }
    windows::create_layer_window(app).map_err(EnableError::Fatal)?;
    if let Err(error) = windows::create_cabin_window(app) {
        windows::destroy_layer_window(app);
        return Err(EnableError::Fatal(error));
    }
    if let Err(error) = drawer::create_drawer_window(app) {
        windows::destroy_cabin_window(app);
        windows::destroy_layer_window(app);
        return Err(EnableError::Fatal(error));
    }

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
        drawer::destroy_drawer_window(app);
        // 保留 desktop-layer-cabin 隐藏窗口：退化形态下仍可正常搜索、看文件与待办。
        return Err(EnableError::Attach(format!(
            "挂到桌面壁纸层失败：{error}"
        )));
    }

    {
        let mut state = lock_state();
        state.enabled = true;
        state.hidden = false;
        state.scene = Scene::Daily;
        state.clear_cabin();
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
    icons::release(app);
    let (watcher, cabin_was_open, closed_intent) = {
        let mut state = lock_state();
        state.enabled = false;
        state.hidden = false;
        let cabin_was_open = state.cabin_open;
        let closed_intent = state.clear_cabin();
        (state.watcher.take(), cabin_was_open, closed_intent)
    };
    if let Some(watcher) = watcher {
        watcher.stop();
    }
    if cabin_was_open {
        cabin::emit_cabin(app, "disable", &closed_intent);
    }
    let _ = app.wallpaper().detach(DetachRequest::new(LAYER_LABEL));
    prompt::force_close(app);
    drawer::destroy_drawer_window(app);
    windows::destroy_cabin_window(app);
    windows::destroy_layer_window(app);
}

/// 启用 / 关闭桌面层（设置页唯一写入口）。
pub async fn set_enabled(
    app: AppHandle,
    db: Arc<Db>,
    enabled: bool,
) -> AppResult<DesktopLayerStatus> {
    if enabled {
        match enable_once(&app) {
            Ok(()) => {
                persist_desired(&app, &db, true);
                let take_over_desired = Settings::load(&db)
                    .map(|settings| settings.desktop_layer_take_over_icons)
                    .unwrap_or(true);
                if take_over_desired {
                    if let Err(error) = icons::take_over(&app) {
                        tracing::warn!("桌面层已启用，但接管桌面图标失败: {error}");
                    }
                }
            }
            Err(EnableError::Attach(error)) => {
                // 退化形态：不把启用报成失败；期望值仍持久化为开（下次启动自动重试），
                // 运行态保持未挂载，桌面舱窗口保留供设置页 / 托盘 / 热键呼出。
                {
                    let mut state = lock_state();
                    state.enabled = false;
                    state.hidden = false;
                    state.clear_cabin();
                    state.watcher = None;
                    state.last_error = Some(error.clone());
                }
                persist_desired(&app, &db, true);
                tracing::warn!("桌面层挂载失败，进入退化形态（仅桌面舱可用）: {error}");
            }
            Err(EnableError::Fatal(error)) => {
                windows::destroy_cabin_window(&app);
                windows::destroy_layer_window(&app);
                drawer::destroy_drawer_window(&app);
                lock_state().last_error = Some(error.clone());
                return Err(AppError::Unavailable(format!("启用桌面层失败：{error}")));
            }
        }
    } else {
        disable_inner(&app);
        lock_state().last_error = None;
        persist_desired(&app, &db, false);
        // 只释放原生图标，不改写接管期望值：重开桌面层时按用户偏好自动恢复接管。
    }
    Ok(status(&app))
}

/// 启用 / 关闭「接管原生桌面图标」（独立开关，默认开；必须桌面层已挂载）。
pub async fn set_take_over_icons(
    app: AppHandle,
    db: Arc<Db>,
    enabled: bool,
    legacy_acknowledgement: Option<String>,
) -> AppResult<DesktopLayerStatus> {
    if enabled && legacy_acknowledgement.is_some() {
        return Err(AppError::Validation("归档旧图标记录不能同时开启接管".into()));
    }
    if let Some(ack) = legacy_acknowledgement.as_deref() {
        let valid = ack.len() == 64 && ack.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        if !valid || !matches!(icons::recovery_status(), Some(icons::RecoveryStatus::LegacyReady { fingerprint }) if fingerprint == ack) {
            return Err(AppError::Conflict("旧图标恢复确认已过期，请重新检查".into()));
        }
    }
    if enabled {
        {
            let state = lock_state();
            if !state.enabled {
                return Err(AppError::Unavailable(
                    "请先启用并挂载桌面层，再接管原生桌面图标".into(),
                ));
            }
        }
        if let Err(error) = icons::take_over(&app) {
            return Err(AppError::Unavailable(format!(
                "接管桌面图标失败：{error}"
            )));
        }
        if let Err(error) = db.set_setting(icons::SETTING_KEY, serde_json::json!(true)) {
            icons::release(&app);
            return Err(AppError::Unavailable(format!(
                "保存图标接管设置失败：{error}"
            )));
        }
        emit_settings_changed(&app, &[icons::SETTING_KEY]);
    } else {
        // Save the user's off intent before recovery/legacy archiving. If the
        // restore fails, the next startup must not treat it as a new takeover.
        db.set_setting(icons::SETTING_KEY, serde_json::json!(false))
            .map_err(|error| AppError::Unavailable(format!("保存图标接管设置失败：{error}")))?;
        let recovered = icons::retry_recovery(&app, legacy_acknowledgement.as_deref());
        emit_settings_changed(&app, &[icons::SETTING_KEY]);
        recovered.map_err(|error| AppError::Unavailable(format!("桌面图标恢复待核对：{error}")))?;
    }
    Ok(status(&app))
}

/// 隐身 / 恢复：只切页面显示，不卸载、不改设置期望值。隐身前先收起桌面舱。
pub async fn set_hidden(app: AppHandle, hidden: bool) -> AppResult<DesktopLayerStatus> {
    {
        let mut state = lock_state();
        if !state.enabled {
            return Err(AppError::Unavailable("桌面层未启用".into()));
        }
        if hidden {
            state.hidden = true;
        } else {
            state.hidden = false;
        }
    }
    if hidden {
        let _ = drawer::hide_drawer(&app, "hidden");
        let _ = cabin::close_cabin(&app, "hidden");
    }
    let _ = app.emit(EVENT_HIDDEN, serde_json::json!({ "hidden": hidden }));
    Ok(status(&app))
}

/// 切换场景：只改运行态场景（布局与主题），不换壁纸、不持久化。
/// 退化形态（挂载失败、桌面舱仍可用）同样允许切换，保证舱内专注入口联动。
pub fn set_scene(app: &AppHandle, scene: Scene) -> AppResult<DesktopLayerStatus> {
    {
        let mut state = lock_state();
        if !state.enabled && !state.desired {
            return Err(AppError::Unavailable("桌面层未启用".into()));
        }
        state.scene = scene;
    }
    let _ = app.emit(EVENT_SCENE, serde_json::json!({ "scene": scene.as_str() }));
    Ok(status(app))
}

// ── 启动 / 退出 ─────────────────────────────────────────────

/// 启动后按设置期望值自动启用；失败做有界重试后只记录，不影响应用启动。
pub async fn auto_enable(app: AppHandle, db: Arc<Db>) {
    let recovery_pending = icons::reconcile_on_startup(&app, db.as_ref());
    let settings = Settings::load(&db).unwrap_or_else(|_| {
        let mut fallback = Settings::default();
        fallback.desktop_layer_enabled = false;
        fallback
    });
    let desired = settings.desktop_layer_enabled;
    lock_state().desired = desired;
    if !desired || !cfg!(windows) {
        return;
    }
    for attempt in 0..=ATTACH_RETRIES {
        match enable_once(&app) {
            Ok(()) => {
                if settings.desktop_layer_take_over_icons && !recovery_pending {
                    if let Err(error) = icons::take_over(&app) {
                        tracing::warn!("桌面层已自动挂载，但接管桌面图标失败: {error}");
                    }
                }
                tracing::info!("桌面层已按上次设置自动挂载");
                return;
            }
            Err(error) if attempt == ATTACH_RETRIES => {
                tracing::warn!(
                    "桌面层自动挂载失败（已重试 {ATTACH_RETRIES} 次），保留桌面舱退化入口: {}",
                    error.message()
                );
                lock_state().last_error = Some(error.message().to_string());
            }
            Err(error) => {
                tracing::warn!("桌面层自动挂载失败，稍后重试: {}", error.message());
                tauri::async_runtime::spawn_blocking(|| std::thread::sleep(ATTACH_RETRY_DELAY))
                    .await
                    .ok();
            }
        }
    }
}

/// 进程退出清理：停前台监听、卸载并销毁两个窗口；保留设置期望值。
pub fn shutdown_on_exit(app: &AppHandle) {
    icons::release(app);
    let watcher = {
        let mut state = lock_state();
        state.enabled = false;
        state.hidden = false;
        state.clear_cabin();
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
    prompt::force_close(app);
    drawer::destroy_drawer_window(app);
    windows::destroy_cabin_window(app);
    windows::destroy_layer_window(app);
}
