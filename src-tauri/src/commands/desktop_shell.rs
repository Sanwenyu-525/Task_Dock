//! 桌面壳层 IPC 命令层：按调用窗口白名单校验，业务逻辑在 `desktop_shell` 模块。

use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::db::Db;
use crate::desktop_shell::{
    self, agenda, app_actions, bluetooth, controls, identity, local_calendar, media, metrics,
    notification_monitor, notifications, preview, radios, search_history, tray_items, weather,
    wifi, windows as shell_windows, DesktopShellApps, DesktopShellStatus,
};
use crate::desktop_shell::pin_order::{self, OrderSurface, PinOrderReceipt, PinOrderSnapshot};
use crate::error::{AppError, AppResult};
use crate::navigation::NavigationResult;

mod appearance; mod autohide; mod panels; mod search; mod taskview;

pub use appearance::{desktop_shell_appearance_get, desktop_shell_set_appearance, __cmd__desktop_shell_appearance_get, __cmd__desktop_shell_set_appearance, __tauri_command_name_desktop_shell_appearance_get, __tauri_command_name_desktop_shell_set_appearance};
pub use autohide::{desktop_shell_auto_hide_get, desktop_shell_set_auto_hide, __cmd__desktop_shell_auto_hide_get, __cmd__desktop_shell_set_auto_hide, __tauri_command_name_desktop_shell_auto_hide_get, __tauri_command_name_desktop_shell_set_auto_hide};
pub use panels::{desktop_shell_open_panel, __cmd__desktop_shell_open_panel, __tauri_command_name_desktop_shell_open_panel};
pub use search::{desktop_shell_desktop_files, __cmd__desktop_shell_desktop_files, __tauri_command_name_desktop_shell_desktop_files};
pub use taskview::{desktop_shell_open_taskview, __cmd__desktop_shell_open_taskview, __tauri_command_name_desktop_shell_open_taskview, desktop_shell_close_taskview, __cmd__desktop_shell_close_taskview, __tauri_command_name_desktop_shell_close_taskview, desktop_shell_taskview_windows, __cmd__desktop_shell_taskview_windows, __tauri_command_name_desktop_shell_taskview_windows, desktop_shell_taskview_activate, __cmd__desktop_shell_taskview_activate, __tauri_command_name_desktop_shell_taskview_activate, desktop_shell_taskview_close_window, __cmd__desktop_shell_taskview_close_window, __tauri_command_name_desktop_shell_taskview_close_window,
    desktop_shell_taskview_desktop_action, __cmd__desktop_shell_taskview_desktop_action, __tauri_command_name_desktop_shell_taskview_desktop_action,
    desktop_shell_taskview_move_window_to_next_desktop, __cmd__desktop_shell_taskview_move_window_to_next_desktop, __tauri_command_name_desktop_shell_taskview_move_window_to_next_desktop};

const SETTINGS_WINDOWS: &[&str] = &["workspace", "main"];
const ISLAND_WINDOWS: &[&str] = &[
    shell_windows::DOCK_LABEL,
    shell_windows::WEATHER_LABEL,
    shell_windows::TRAY_LABEL,
];
const SHELL_WINDOWS: &[&str] = &[
    shell_windows::DOCK_LABEL,
    shell_windows::MENU_LABEL,
    shell_windows::WEATHER_LABEL,
    shell_windows::TRAY_LABEL,
    shell_windows::NATIVE_RETURN_LABEL,
    shell_windows::DOCKPOP_LABEL,
];
/// 可切换原生任务栏预览的窗口：返回浮窗（退出预览）、Dock 与共享浮层（进入预览）。
const NATIVE_PREVIEW_WINDOWS: &[&str] = &[
    shell_windows::NATIVE_RETURN_LABEL,
    shell_windows::DOCK_LABEL,
    shell_windows::MENU_LABEL,
];
/// 可触发「切回原生任务栏」的窗口：设置页所属窗口 + 三个岛屿（按钮直接恢复）。
const RESTORE_WINDOWS: &[&str] = &[
    "workspace",
    "main",
    shell_windows::DOCK_LABEL,
    shell_windows::WEATHER_LABEL,
    shell_windows::TRAY_LABEL,
];
/// 通知横幅窗口专属命令白名单：不加入 `SHELL_WINDOWS`，避免横幅获得全部壳层权限。
const BANNER_WINDOWS: &[&str] = &[shell_windows::BANNER_LABEL];
/// 副屏任务栏窗口（动态 label）继承三个岛屿的角色，不继承共享菜单或其他专属窗口的权限。
fn label_allowed(label: &str, allowed: &[&str]) -> bool {
    if allowed.contains(&label) {
        return true;
    }
    if !shell_windows::is_secondary_label(label) {
        return false;
    }
    allowed.iter().any(|item| ISLAND_WINDOWS.contains(item))
}

fn assert_allowed(window: &tauri::Window, allowed: &[&str]) -> AppResult<()> {
    let label = window.label();
    if label_allowed(label, allowed) {
        Ok(())
    } else {
        Err(AppError::Forbidden(format!(
            "窗口 {label} 无权调用桌面壳层命令"
        )))
    }
}

#[tauri::command]
pub fn desktop_shell_status(
    app: AppHandle,
    window: tauri::Window,
) -> AppResult<DesktopShellStatus> {
    let label = window.label();
    if !SETTINGS_WINDOWS.contains(&label)
        && !SHELL_WINDOWS.contains(&label)
        && !shell_windows::is_secondary_label(label)
    {
        return Err(AppError::Forbidden(format!(
            "窗口 {label} 无权读取桌面壳层状态"
        )));
    }
    Ok(desktop_shell::status(&app))
}

#[tauri::command]
pub async fn desktop_shell_set_enabled(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    enabled: bool,
) -> AppResult<DesktopShellStatus> {
    assert_allowed(&window, SETTINGS_WINDOWS)?;
    desktop_shell::set_enabled(app, db.inner().clone(), enabled).await
}

#[tauri::command]
pub async fn desktop_shell_restore_native(
    app: AppHandle,
    window: tauri::Window,
) -> AppResult<DesktopShellStatus> {
    assert_allowed(&window, RESTORE_WINDOWS)?;
    desktop_shell::restore_native(&app).await
}

#[tauri::command]
pub async fn desktop_shell_apps(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<DesktopShellApps> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let db = db.inner().clone();
    // 读取 Windows 任务栏固定快捷方式（IShellLinkW COM + 文件元数据）属于阻塞调用，
    // 放阻塞线程执行，避免主线程卡顿；同时追加当前可见窗口里的未固定运行中应用。
    tauri::async_runtime::spawn_blocking(move || {
        let mut apps = desktop_shell::apps::shell_apps(&db)?;
        desktop_shell::running_apps::append_running_to_dock(&mut apps.dock, &apps.pinned);
        // 应用清单已在同一 DB 连接读取两个表面的排序；这里只补充现存窗口摘要。
        desktop_shell::running_apps::attach_window_summaries_live(&mut apps.dock);
        Ok::<_, AppError>(apps)
    })
    .await
    .map_err(|error| AppError::Agent(format!("读取壳层应用清单失败：{error}")))?
}

/// 读取当前前台窗口输入法与系统已安装键盘布局（输入法独立面板使用）。
#[tauri::command]
pub fn desktop_shell_ime_state(
    window: tauri::Window,
) -> AppResult<desktop_shell::ime::ImeState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    Ok(desktop_shell::ime::state())
}

/// 切换当前前台窗口的键盘布局；`hkl` 必须来自 `desktop_shell_ime_state` 返回的列表。
#[tauri::command]
pub fn desktop_shell_set_ime_layout(window: tauri::Window, hkl: String) -> AppResult<bool> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    desktop_shell::ime::set_layout(&hkl).map_err(AppError::Unavailable)?;
    Ok(true)
}

/// 枚举蓝牙设备：`nearby=false` 仅已配对（快速），`nearby=true` 追加扫描附近可发现设备。
#[tauri::command]
pub async fn desktop_shell_bluetooth_list(
    window: tauri::Window,
    nearby: Option<bool>,
) -> AppResult<bluetooth::BluetoothListed> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let nearby = nearby.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || bluetooth::listed(nearby))
        .await
        .map_err(|error| AppError::Agent(format!("枚举蓝牙设备失败：{error}")))
}

/// 只读实际连接快照（经典蓝牙 + BLE），不扫描附近或请求配对。
#[tauri::command]
pub async fn desktop_shell_bluetooth_active(
    window: tauri::Window,
) -> AppResult<bluetooth::BluetoothActiveSnapshot> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    tauri::async_runtime::spawn_blocking(bluetooth::active_snapshot)
        .await
        .map_err(|error| AppError::Agent(format!("读取蓝牙连接状态失败：{error}")))
}

/// 配对指定蓝牙设备（id 来自 `desktop_shell_bluetooth_list`）。
#[tauri::command]
pub async fn desktop_shell_bluetooth_pair(
    window: tauri::Window,
    id: String,
) -> AppResult<bluetooth::BluetoothActionResult> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    tauri::async_runtime::spawn_blocking(move || bluetooth::pair(&id))
        .await
        .map_err(|error| AppError::Agent(format!("蓝牙配对失败：{error}")))
}

/// 连接或断开已配对的经典蓝牙设备（id 来自 `desktop_shell_bluetooth_list`）。
#[tauri::command]
pub async fn desktop_shell_bluetooth_set_connected(
    window: tauri::Window,
    id: String,
    connected: bool,
) -> AppResult<bluetooth::BluetoothActionResult> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    tauri::async_runtime::spawn_blocking(move || bluetooth::set_connected(&id, connected))
        .await
        .map_err(|error| AppError::Agent(format!("蓝牙连接操作失败：{error}")))
}

/// 取消指定蓝牙设备的系统配对（id 来自 `desktop_shell_bluetooth_list`）。
#[tauri::command]
pub async fn desktop_shell_bluetooth_unpair(
    window: tauri::Window,
    id: String,
) -> AppResult<bluetooth::BluetoothActionResult> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    tauri::async_runtime::spawn_blocking(move || bluetooth::unpair(&id))
        .await
        .map_err(|error| AppError::Agent(format!("取消蓝牙配对失败：{error}")))
}

/// 切换当前前台窗口输入法的转换模式（`chinese` / `fullshape` / `symbol`），返回切换后的状态。
#[tauri::command]
pub fn desktop_shell_set_ime_conversion(
    window: tauri::Window,
    toggle: String,
) -> AppResult<desktop_shell::ime::ImeConversionState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    desktop_shell::ime::set_conversion(&toggle).map_err(AppError::Unavailable)
}

/// 读取系统活动声音输出设备与默认输出（快速设置「声音输出」子页使用）。
#[tauri::command]
pub fn desktop_shell_audio_state(window: tauri::Window) -> AppResult<desktop_shell::audio::AudioState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    Ok(desktop_shell::audio::state())
}

/// 切换系统默认声音输出设备；`id` 必须来自 `desktop_shell_audio_state` 返回的列表。
#[tauri::command]
pub fn desktop_shell_set_audio_output(
    window: tauri::Window,
    id: String,
) -> AppResult<desktop_shell::audio::AudioState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    desktop_shell::audio::set_default_output(&id).map_err(AppError::Unavailable)
}

/// 读取默认输出设备上的应用音量会话（快速设置「音量混合器」使用）。
#[tauri::command]
pub fn desktop_shell_audio_sessions(
    window: tauri::Window,
) -> AppResult<desktop_shell::audio_mixer::AudioMixerState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    Ok(desktop_shell::audio_mixer::state())
}

/// 调整指定应用分组的音量（0-100）；`sessionId` 必须来自 `desktop_shell_audio_sessions`。
#[tauri::command]
pub fn desktop_shell_set_audio_session_volume(
    window: tauri::Window,
    session_id: String,
    percent: u8,
) -> AppResult<desktop_shell::audio_mixer::AudioMixerState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    desktop_shell::audio_mixer::set_session_volume(&session_id, percent)
        .map_err(AppError::Unavailable)
}

/// 读取系统电源方案列表与活动方案（快速设置「电源与电池」子页使用）。
#[tauri::command]
pub fn desktop_shell_power_state(window: tauri::Window) -> AppResult<desktop_shell::power::PowerState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    Ok(desktop_shell::power::state())
}

/// 切换系统活动电源方案；`id` 必须来自 `desktop_shell_power_state` 返回的列表。
#[tauri::command]
pub fn desktop_shell_set_power_plan(
    window: tauri::Window,
    id: String,
) -> AppResult<desktop_shell::power::PowerState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    desktop_shell::power::set_plan(&id).map_err(AppError::Unavailable)
}

/// Dock 排序只能提交此前可信完整可见集合及修订令牌；实际读取和事务放阻塞线程。
#[tauri::command]
pub async fn desktop_shell_set_dock_order(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    order: Vec<String>,
    snapshot: PinOrderSnapshot,
) -> AppResult<PinOrderReceipt> {
    assert_allowed(&window, &[shell_windows::DOCK_LABEL])?;
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        pin_order::save_order(&db, OrderSurface::Dock, &snapshot, &order)
    })
    .await
    .map_err(|_| AppError::Agent("保存 Dock 排序失败，请刷新后重试".into()))?
}

/// 开始菜单固定项排序拥有独立偏好，原生/库收藏各自隔离。
#[tauri::command]
pub async fn desktop_shell_set_start_pinned_order(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    order: Vec<String>,
    snapshot: PinOrderSnapshot,
) -> AppResult<PinOrderReceipt> {
    assert_allowed(&window, &[shell_windows::MENU_LABEL])?;
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        pin_order::save_order(&db, OrderSurface::Start, &snapshot, &order)
    })
    .await
    .map_err(|_| AppError::Agent("保存开始菜单排序失败，请刷新后重试".into()))?
}

/// 执行开始菜单固定项右键动作（`open_location` / `run_as_admin`）。
#[tauri::command]
pub async fn desktop_shell_app_action(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    target_id: String,
    action: String,
) -> AppResult<bool> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        app_actions::run_action(&db, &target_id, &action)
    })
    .await
    .map_err(|error| AppError::Agent(format!("应用操作任务失败：{error}")))?
    .map_err(AppError::Unavailable)
}

/// 关闭某个 Dock 应用目标的窗口（`hwnd = Some` 只关闭指定窗口；`None` 关闭全部窗口）。
#[tauri::command]
pub async fn desktop_shell_close_app_windows(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    target_id: String,
    hwnd: Option<isize>,
) -> AppResult<usize> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let db = db.inner().clone();
    let closed = tauri::async_runtime::spawn_blocking(move || {
        desktop_shell::running_apps::close_app_windows(&db, &target_id, hwnd)
    })
    .await
    .map_err(|error| AppError::Agent(format!("关闭应用窗口任务失败：{error}")))?
    .map_err(AppError::Unavailable)?;
    let _ = tauri::Emitter::emit(&app, "desktop-shell://apps-changed", serde_json::json!({}));
    Ok(closed)
}

#[tauri::command]
pub async fn desktop_shell_installed_apps(
    window: tauri::Window,
) -> AppResult<Vec<desktop_shell::installed_apps::InstalledShellApp>> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    // 首次扫描会读取开始菜单快捷方式 / 注册表 / UWP，后续命中 app_discovery 进程内缓存；
    // 统一放阻塞线程，避免卡住主线程或 IPC。
    tauri::async_runtime::spawn_blocking(desktop_shell::installed_apps::installed_shell_apps)
        .await
        .map_err(|error| AppError::Agent(format!("读取已安装应用索引失败：{error}")))
}

#[tauri::command]
pub async fn desktop_shell_launch(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    target_id: String,
    expected_panel_session: Option<String>,
    dock_click: Option<desktop_shell::running_apps::DockClickIntent>,
) -> AppResult<NavigationResult> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    if dock_click.is_some() && ![shell_windows::DOCK_LABEL, shell_windows::DOCKPOP_LABEL].contains(&window.label()) {
        return Err(AppError::Forbidden("仅任务栏应用图标可以切换窗口最小化状态".into()));
    }
    desktop_shell::launch_target(
        app,
        db.inner().clone(),
        target_id,
        window.label(),
        expected_panel_session,
        dock_click,
    )
    .await
}

#[tauri::command]
pub async fn desktop_shell_open_menu(
    app: AppHandle,
    window: tauri::Window,
    focus_search: Option<bool>,
) -> AppResult<DesktopShellStatus> {
    assert_allowed(&window, ISLAND_WINDOWS)?;
    desktop_shell::open_menu_from(&app, focus_search.unwrap_or(false), "dock", window.label())
        .map_err(AppError::Unavailable)?;
    Ok(desktop_shell::status(&app))
}

#[tauri::command]
pub async fn desktop_shell_close_menu(
    app: AppHandle,
    window: tauri::Window,
    expected_panel_session: Option<String>,
) -> AppResult<DesktopShellStatus> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    desktop_shell::close_menu_expected(&app, "ui", expected_panel_session.as_deref())
        .map_err(AppError::Unavailable)?;
    Ok(desktop_shell::status(&app))
}

/// 三岛按钮统一切换浮层面板（同面板再点即收起）：menu / quick / cal / tray / bt / sysmon / weather。
#[tauri::command]
pub async fn desktop_shell_toggle_panel(
    app: AppHandle,
    window: tauri::Window,
    panel: String,
) -> AppResult<DesktopShellStatus> {
    assert_allowed(&window, ISLAND_WINDOWS)?;
    desktop_shell::toggle_panel_from(&app, &panel, "ui", window.label())
        .map_err(AppError::Unavailable)?;
    Ok(desktop_shell::status(&app))
}

#[tauri::command]
pub fn desktop_shell_set_dock_metrics(
    app: AppHandle,
    window: tauri::Window,
    width: f64,
    height: f64,
) -> AppResult<bool> {
    assert_allowed(&window, &[shell_windows::DOCK_LABEL])?;
    Ok(desktop_shell::set_dock_metrics(&app, width, height))
}

/// Dock 弹层窗口上报当前是否有弹层内容：打开时放行鼠标事件并在自动隐藏期间保持任务栏可见。
#[tauri::command]
pub fn desktop_shell_set_dock_pop_interactive(
    app: AppHandle,
    window: tauri::Window,
    interactive: bool,
) -> AppResult<bool> {
    assert_allowed(&window, &[shell_windows::DOCKPOP_LABEL])?;
    desktop_shell::set_dock_pop_open(interactive);
    Ok(shell_windows::set_dock_pop_interactive(&app, interactive))
}

/// The tray is the only publisher; the dedicated passive window may only read
/// and acknowledge its own layout. The role checks live in the service.
#[tauri::command]
pub fn desktop_shell_tray_tooltip(
    app: AppHandle, window: tauri::Window, request: desktop_shell::tray_tip::Request,
) -> AppResult<desktop_shell::tray_tip::Snapshot> {
    desktop_shell::tray_tip::request(&app, window.label(), request)
}

/// 三岛窗口上报自身内容尺寸（CSS px）：weather / dock / tray 各自更新窗口矩形。
#[tauri::command]
pub fn desktop_shell_set_island_metrics(
    app: AppHandle,
    window: tauri::Window,
    width: f64,
    height: f64,
) -> AppResult<bool> {
    assert_allowed(&window, ISLAND_WINDOWS)?;
    Ok(desktop_shell::set_island_metrics(
        &app,
        window.label(),
        width,
        height,
    ))
}

/// 副屏任务栏窗口上报悬停提示占用的额外高度（CSS px）：向上临时扩展窗口，底边锚定不动。
#[tauri::command]
pub fn desktop_shell_set_secondary_stage(
    app: AppHandle,
    window: tauri::Window,
    extra_height: f64,
) -> AppResult<bool> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    if !shell_windows::is_secondary_label(window.label()) {
        return Err(AppError::Forbidden(
            "仅副屏任务栏窗口可上报提示扩展高度".into(),
        ));
    }
    Ok(shell_windows::apply_secondary_stage(
        &app,
        window.label(),
        extra_height,
    ))
}

#[tauri::command]
pub fn desktop_shell_set_menu_height(
    app: AppHandle,
    window: tauri::Window,
    height: f64,
) -> AppResult<bool> {
    assert_allowed(&window, &[shell_windows::MENU_LABEL])?;
    Ok(desktop_shell::set_menu_height(&app, height))
}

/// 共享浮层内容上报宽高（CSS px）→ Rust 按当前面板锚点重排窗口。
#[tauri::command]
pub fn desktop_shell_set_flyout_metrics(
    app: AppHandle,
    window: tauri::Window,
    width: f64,
    height: f64,
) -> AppResult<bool> {
    assert_allowed(&window, &[shell_windows::MENU_LABEL])?;
    Ok(desktop_shell::set_flyout_metrics(&app, width, height))
}

/// 岛屿磨砂背景快照（data URL）；窗口只能读取自己对应的那一块。
#[tauri::command]
pub fn desktop_shell_backdrop(
    app: AppHandle,
    window: tauri::Window,
    kind: Option<String>,
) -> AppResult<Option<String>> {
    assert_allowed(&window, ISLAND_WINDOWS)?;
    if shell_windows::is_secondary_label(window.label()) {
        // 副屏任务栏使用 CSS 玻璃渐变，不抓取主屏三岛的壁纸快照。
        return Ok(None);
    }
    // Dock 靠左 / 靠右时壁纸快照仍按居中区域抓取，直接回退到 CSS 玻璃渐变，避免错位快照。
    if window.label() == shell_windows::DOCK_LABEL {
        let centered = app
            .try_state::<Arc<Db>>()
            .map(|db| {
                desktop_shell::appearance::load(db.inner()).dock_position == desktop_shell::geometry::DockPosition::Center
            })
            .unwrap_or(true);
        if !centered {
            return Ok(None);
        }
    }
    let expected = match window.label() {
        shell_windows::WEATHER_LABEL => "weather",
        shell_windows::TRAY_LABEL => "tray",
        _ => "dock",
    };
    let requested = kind.as_deref().unwrap_or(expected);
    if requested != expected {
        return Err(AppError::Forbidden(
            "窗口无权读取其他岛屿的背景快照".into(),
        ));
    }
    let Some(kind) = desktop_shell::backdrop::BackdropKind::parse(Some(requested)) else {
        return Ok(None);
    };
    Ok(desktop_shell::backdrop::data_url(&app, kind))
}

/// 系统指标：电池 / 内存 / 固定磁盘 / 蓝牙设备电量 / Wi‑Fi / 音量 / 亮度 / 用户名。
#[tauri::command]
pub async fn desktop_shell_metrics(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<metrics::ShellMetrics> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut data = metrics::collect();
        data.unread_notifications = notification_monitor::unified_unread(&db);
        Ok(data)
    })
    .await
    .map_err(|error| AppError::Agent(format!("读取系统指标失败：{error}")))?
}

/// 读取系统当前媒体会话（GSMTC）；无活跃会话时返回 available=false。
#[tauri::command]
pub async fn desktop_shell_media(
    window: tauri::Window,
    session_id: Option<String>,
) -> AppResult<media::MediaState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    tauri::async_runtime::spawn_blocking(move || media::get_state(session_id.as_deref()))
        .await
        .map_err(|error| AppError::Agent(format!("读取媒体会话失败：{error}")))
}

/// 执行媒体动作：play / pause / toggle / next / previous / seek（附毫秒位置与会话 id）。
#[tauri::command]
pub async fn desktop_shell_media_action(
    window: tauri::Window,
    action: String,
    position_ms: Option<i64>,
    session_id: Option<String>,
) -> AppResult<media::MediaState> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    tauri::async_runtime::spawn_blocking(move || {
        media::run_action(&action, position_ms, session_id.as_deref())
    })
    .await
    .map_err(|error| AppError::Agent(format!("控制媒体会话失败：{error}")))?
    .map_err(AppError::Unavailable)
}

/// 设置系统音量（0–100）。
#[tauri::command]
pub fn desktop_shell_set_volume(window: tauri::Window, percent: u8) -> AppResult<()> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    controls::set_volume(percent).map_err(AppError::Unavailable)
}

/// 设置主显示器亮度（0–100；不支持的显示器返回明确错误）。
#[tauri::command]
pub fn desktop_shell_set_brightness(window: tauri::Window, percent: u8) -> AppResult<()> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    controls::set_brightness(percent).map_err(AppError::Unavailable)
}

/// 系统动作：lock / sleep / shutdown / restart / task_view / show_desktop / open_*_settings。
/// 桌面层窗口只放行空白右键菜单的「显示设置 / 个性化」两个只读设置页入口。
fn desktop_layer_system_action_allowed(action: &str) -> bool {
    matches!(
        action,
        "open_display_settings" | "open_personalization_settings"
    )
}

#[tauri::command]
pub fn desktop_shell_system_action(window: tauri::Window, action: String) -> AppResult<()> {
    if window.label() == "desktop-layer" {
        if !desktop_layer_system_action_allowed(&action) {
            return Err(AppError::Forbidden(format!(
                "窗口 {} 无权调用系统动作 {action}",
                window.label()
            )));
        }
    } else {
        assert_allowed(&window, SHELL_WINDOWS)?;
    }
    controls::run_action(&action).map_err(AppError::Unavailable)
}

/// 校验前端传来的外部链接：仅允许 http / https，限制长度，拒绝空白与控制字符、无主机名。
pub fn validate_external_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("链接不能为空".into()));
    }
    if trimmed.len() > 2048 {
        return Err(AppError::Validation("链接过长".into()));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::Validation("链接包含非法字符".into()));
    }
    let lower = trimmed.to_ascii_lowercase();
    let scheme = if lower.starts_with("https://") {
        "https://"
    } else if lower.starts_with("http://") {
        "http://"
    } else {
        return Err(AppError::Validation("仅支持 http / https 链接".into()));
    };
    let rest = &trimmed[scheme.len()..];
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() || host.starts_with(':') || host.contains('@') {
        return Err(AppError::Validation("链接缺少有效主机名".into()));
    }
    Ok(trimmed.to_string())
}

/// 用系统默认浏览器打开外部链接（独立搜索面板「网页搜索」使用）；仅接受 http/https。
#[tauri::command]
pub fn desktop_shell_open_url(app: AppHandle, window: tauri::Window, url: String) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;
    assert_allowed(&window, SHELL_WINDOWS)?;
    let url = validate_external_url(&url)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| AppError::Unavailable(format!("打开默认浏览器失败：{error}")))
}

/// 天气：Open-Meteo 当前/逐小时/AQI（缓存 15 分钟；自动定位或设置的手动城市）。
#[tauri::command]
pub async fn desktop_shell_weather(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    refresh: Option<bool>,
) -> AppResult<weather::WeatherNow> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let force = refresh.unwrap_or(false);
    let city = weather::weather_city_from_db(db.inner());
    tauri::async_runtime::spawn_blocking(move || weather::get_weather(force, city))
        .await
        .map_err(|error| AppError::Agent(format!("读取天气失败：{error}")))
}

#[tauri::command]
pub async fn desktop_shell_weather_settings(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<weather::WeatherSettings> {
    assert_allowed(&window, SETTINGS_WINDOWS)?;
    Ok(weather::weather_settings(db.inner()))
}

/// 设置/清空手动回退城市（空字符串或 null 表示恢复自动定位）。
#[tauri::command]
pub async fn desktop_shell_set_weather_city(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    city: Option<String>,
) -> AppResult<weather::WeatherSettings> {
    assert_allowed(&window, SETTINGS_WINDOWS)?;
    let normalized = weather::normalize_city(city.as_deref());
    db.inner()
        .set_setting("desktop_shell_weather_city", serde_json::json!(normalized))?;
    weather::clear_cache();
    Ok(weather::weather_settings(db.inner()))
}

/// v3 系统集成授权状态（打包身份 + 通知/日历/定位/Radio）。
#[tauri::command]
pub async fn desktop_shell_integrations_status(
    window: tauri::Window,
) -> AppResult<identity::IntegrationsStatus> {
    assert_allowed(&window, SETTINGS_WINDOWS)?;
    tauri::async_runtime::spawn_blocking(identity::integrations_status)
        .await
        .map_err(|error| AppError::Agent(format!("读取系统集成状态失败：{error}")))
}

/// 主动请求某项系统能力授权（可能触发系统弹窗）。
#[tauri::command]
pub async fn desktop_shell_request_permission(
    app: AppHandle,
    window: tauri::Window,
    kind: String,
) -> AppResult<identity::PermissionState> {
    assert_allowed(&window, SETTINGS_WINDOWS)?;
    let kind_for_task = kind.clone();
    let state = tauri::async_runtime::spawn_blocking(move || identity::request_permission(&kind_for_task))
        .await
        .map_err(|error| AppError::Agent(format!("请求系统权限失败：{error}")))?
        .map_err(AppError::Unavailable)?;
    let _ = tauri::Emitter::emit(
        &app,
        "desktop-shell://integrations-changed",
        serde_json::json!({ "kind": kind, "state": state }),
    );
    Ok(state)
}

/// 真实切换 Wi‑Fi / 蓝牙 / 飞行模式；返回回读状态。
#[tauri::command]
pub async fn desktop_shell_set_radio(
    window: tauri::Window,
    kind: String,
    enabled: bool,
) -> AppResult<radios::RadiosState> {
    assert_allowed(&window, &[shell_windows::MENU_LABEL])?;
    tauri::async_runtime::spawn_blocking(move || radios::set_radio(&kind, enabled))
        .await
        .map_err(|error| AppError::Agent(format!("切换无线电失败：{error}")))?
        .map_err(AppError::Unavailable)
}

/// 读取 Windows 原生 WLAN API 的可用 Wi‑Fi 网络列表；`scan=true` 时先触发扫描。
#[tauri::command]
pub async fn desktop_shell_wifi_networks(
    window: tauri::Window,
    scan: Option<bool>,
) -> AppResult<wifi::WifiNetworksState> {
    assert_allowed(&window, &[shell_windows::MENU_LABEL])?;
    let scan = scan.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || wifi::networks(scan))
        .await
        .map_err(|error| AppError::Agent(format!("读取 Wi‑Fi 网络列表失败：{error}")))
}

/// 连接指定 SSID（已保存/开放网络直接连接；WPA/WPA2-Personal 新网络需提供密码）。
#[tauri::command]
pub async fn desktop_shell_wifi_connect(
    window: tauri::Window,
    ssid: String,
    password: Option<String>,
) -> AppResult<String> {
    assert_allowed(&window, &[shell_windows::MENU_LABEL])?;
    let password = password.filter(|value| !value.is_empty());
    tauri::async_runtime::spawn_blocking(move || wifi::connect(&ssid, password.as_deref()))
        .await
        .map_err(|error| AppError::Agent(format!("连接 Wi‑Fi 任务失败：{error}")))?
        .map_err(AppError::Unavailable)
}

/// 通知中心：系统通知镜像 + Task Dock 自有通知合并。
#[tauri::command]
pub async fn desktop_shell_notification_center(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<notifications::NotificationCenter> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let center = notifications::notification_center(&db);
        if center.permission == identity::PermissionState::Allowed {
            notification_monitor::set_system_unread(center.system.len());
        } else {
            notification_monitor::set_system_unread(0);
        }
        center
    })
    .await
    .map_err(|error| AppError::Agent(format!("读取通知中心失败：{error}")))
}

#[tauri::command]
pub async fn desktop_shell_clear_system_notification(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    id: u32,
) -> AppResult<bool> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let db = db.inner().clone();
    let (removed, remaining) = tauri::async_runtime::spawn_blocking(move || {
        let removed = notifications::remove_system_notification(id)?;
        let remaining = if removed {
            notifications::list_system()
                .map(|list| list.len())
                .unwrap_or(0)
        } else {
            notification_monitor::cached_system_unread()
        };
        Ok::<_, String>((removed, remaining))
    })
    .await
    .map_err(|error| AppError::Agent(format!("清除系统通知失败：{error}")))?
    .map_err(AppError::Unavailable)?;
    if removed {
        notification_monitor::discard_system_notification(&app, id);
        notification_monitor::set_system_unread(remaining);
        notification_monitor::emit_unread_changed(&app, &db);
    }
    Ok(removed)
}

#[tauri::command]
pub async fn desktop_shell_clear_system_notifications(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<bool> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let db = db.inner().clone();
    let cleared = tauri::async_runtime::spawn_blocking(notifications::clear_system_notifications)
        .await
        .map_err(|error| AppError::Agent(format!("清除系统通知失败：{error}")))?
        .map_err(AppError::Unavailable)?;
    if cleared {
        notification_monitor::discard_source(&app, "system");
        notification_monitor::set_system_unread(0);
        notification_monitor::emit_unread_changed(&app, &db);
    }
    Ok(cleared)
}

/// 当前待展示的通知横幅队列（横幅窗口加载 / 重连时对齐）。
#[tauri::command]
pub fn desktop_shell_notification_banners(
    window: tauri::Window,
) -> AppResult<Vec<desktop_shell::notification_tracker::NotificationBannerItem>> {
    assert_allowed(&window, BANNER_WINDOWS)?;
    Ok(notification_monitor::pending())
}

/// 忽略 / 关闭横幅：只从待展示队列移除，不删除通知中心条目。
#[tauri::command]
pub fn desktop_shell_dismiss_notification_banner(
    app: AppHandle,
    window: tauri::Window,
    key: String,
) -> AppResult<Vec<desktop_shell::notification_tracker::NotificationBannerItem>> {
    assert_allowed(&window, BANNER_WINDOWS)?;
    if key.trim().is_empty() {
        return Err(AppError::Validation("通知标识不能为空".into()));
    }
    Ok(notification_monitor::dismiss(&app, &key))
}

/// 点击横幅「查看」：打开日历通知面板，并广播待定位 key。
#[tauri::command]
pub fn desktop_shell_open_notification_banner(
    app: AppHandle,
    window: tauri::Window,
    key: String,
) -> AppResult<()> {
    assert_allowed(&window, BANNER_WINDOWS)?;
    notification_monitor::activate(&app, &key).map_err(AppError::Unavailable)
}

/// 通知中心挂载时一次性消费待定位 key。
#[tauri::command]
pub fn desktop_shell_take_notification_focus(window: tauri::Window) -> AppResult<Option<String>> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    Ok(notification_monitor::take_focus())
}

/// Windows 本地系统日历（AppointmentStore 只读）。
#[tauri::command]
pub async fn desktop_shell_local_calendar(
    window: tauri::Window,
    month: Option<String>,
) -> AppResult<local_calendar::LocalCalendarResult> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    tauri::async_runtime::spawn_blocking(move || local_calendar::load_month(month.as_deref()))
        .await
        .map_err(|error| AppError::Agent(format!("读取本地日历失败：{error}")))
}

/// 托盘面板：真实系统项 + Task Dock + Windows 托盘图标镜像。
#[tauri::command]
pub async fn desktop_shell_tray_items(
    window: tauri::Window,
) -> AppResult<tray_items::TrayItemsSnapshot> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    tauri::async_runtime::spawn_blocking(tray_items::list_with_explorer)
        .await
        .map_err(|error| AppError::Agent(format!("读取托盘项失败：{error}")))
}

/// 执行托盘项动作（系统动作、Windows 托盘图标或 Task Dock 自身动作）。
#[tauri::command]
pub async fn desktop_shell_tray_action(
    app: AppHandle,
    window: tauri::Window,
    id: String,
) -> AppResult<()> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    if tray_items::is_explorer_tray_id(&id) {
        return tauri::async_runtime::spawn_blocking(move || {
            tray_items::invoke_explorer_tray(&id)
        })
        .await
        .map_err(|error| AppError::Agent(format!("调用托盘图标失败：{error}")))?
        .map_err(AppError::Unavailable);
    }
    match id.as_str() {
        "taskdock_workspace" => {
            crate::commands::system::show_main_window(app).await?;
            Ok(())
        }
        "taskdock_quit" => {
            crate::commands::system::quit_app(app);
            Ok(())
        }
        action => controls::run_action(action).map_err(AppError::Unavailable),
    }
}

/// 临时查看原生任务栏/托盘预览（不写设置、不销毁壳层）。
#[tauri::command]
pub async fn desktop_shell_set_native_preview(
    app: AppHandle,
    window: tauri::Window,
    preview: bool,
) -> AppResult<DesktopShellStatus> {
    assert_allowed(&window, NATIVE_PREVIEW_WINDOWS)?;
    desktop_shell::run_transition(move || preview::set_native_preview(&app, preview))
        .await
        .map_err(AppError::Unavailable)?
        .map_err(AppError::Unavailable)
}

/// 指定月份的到期任务 + 未读通知。
#[tauri::command]
pub fn desktop_shell_agenda(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    month: Option<String>,
) -> AppResult<agenda::ShellAgenda> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    agenda::shell_agenda(db.inner(), month.as_deref())
}

/// 通知中心「全部清除」：未读通知标记已读，并同步移除 Task Dock 来源的待展示横幅。
#[tauri::command]
pub fn desktop_shell_clear_notifications(
    app: AppHandle,
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<usize> {
    assert_allowed(&window, SHELL_WINDOWS)?;
    let cleared = agenda::clear_notifications(db.inner())?;
    notification_monitor::discard_source(&app, "taskdock");
    notification_monitor::emit_unread_changed(&app, db.inner());
    Ok(cleared)
}

/// 开始菜单搜索历史仅允许共享菜单窗口读写（副屏共用同一菜单窗口标签）。
const SEARCH_HISTORY_WINDOWS: &[&str] = &[shell_windows::MENU_LABEL];

/// 读取最近搜索历史（最多 8 条，最新在前）。
#[tauri::command]
pub fn desktop_shell_search_history(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<Vec<String>> {
    assert_allowed(&window, SEARCH_HISTORY_WINDOWS)?;
    search_history::load(db.inner())
}

/// 记录一次搜索（规范化、忽略大小写去重、最新在前），返回更新后的历史。
#[tauri::command]
pub fn desktop_shell_record_search(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    keyword: String,
) -> AppResult<Vec<String>> {
    assert_allowed(&window, SEARCH_HISTORY_WINDOWS)?;
    search_history::record(db.inner(), &keyword)
}

/// 清空搜索历史。
#[tauri::command]
pub fn desktop_shell_clear_search_history(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<Vec<String>> {
    assert_allowed(&window, SEARCH_HISTORY_WINDOWS)?;
    search_history::clear(db.inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitelists_are_least_privilege() {
        assert!(RESTORE_WINDOWS.contains(&"workspace"));
        assert!(RESTORE_WINDOWS.contains(&shell_windows::DOCK_LABEL));
        assert!(RESTORE_WINDOWS.contains(&shell_windows::WEATHER_LABEL));
        assert!(RESTORE_WINDOWS.contains(&shell_windows::TRAY_LABEL));
        assert!(!RESTORE_WINDOWS.contains(&shell_windows::MENU_LABEL));
        assert!(ISLAND_WINDOWS.contains(&shell_windows::DOCK_LABEL));
        assert!(!ISLAND_WINDOWS.contains(&shell_windows::MENU_LABEL));
        assert_eq!(SHELL_WINDOWS.len(), 6);
        assert!(SHELL_WINDOWS.contains(&shell_windows::DOCKPOP_LABEL));
        assert!(!ISLAND_WINDOWS.contains(&shell_windows::DOCKPOP_LABEL));
        assert_eq!(BANNER_WINDOWS, &[shell_windows::BANNER_LABEL]);
        assert!(!SHELL_WINDOWS.contains(&shell_windows::BANNER_LABEL));
        assert!(NATIVE_PREVIEW_WINDOWS.contains(&shell_windows::NATIVE_RETURN_LABEL));
        assert!(!NATIVE_PREVIEW_WINDOWS.contains(&shell_windows::TRAY_LABEL));
        assert_eq!(SEARCH_HISTORY_WINDOWS, &[shell_windows::MENU_LABEL]);
    }

    #[test]
    fn shared_menu_history_is_restricted_to_its_actual_window_label() {
        assert!(label_allowed(
            shell_windows::MENU_LABEL,
            SEARCH_HISTORY_WINDOWS
        ));
        for label in [
            "desktop-shell-secondary-1",
            "desktop-shell-secondary-2",
            shell_windows::DOCK_LABEL,
            shell_windows::WEATHER_LABEL,
            shell_windows::TRAY_LABEL,
            shell_windows::DOCKPOP_LABEL,
            shell_windows::BANNER_LABEL,
            shell_windows::TASKVIEW_LABEL,
            "workspace",
        ] {
            assert!(
                !label_allowed(label, SEARCH_HISTORY_WINDOWS),
                "history label {label} implicitly allowed"
            );
        }
    }

    #[test]
    fn dynamic_secondary_inherits_island_roles_not_menu_or_auxiliary_roles() {
        let secondary = "desktop-shell-secondary-3";
        for whitelist in [
            ISLAND_WINDOWS,
            SHELL_WINDOWS,
            RESTORE_WINDOWS,
            NATIVE_PREVIEW_WINDOWS,
            &[shell_windows::DOCK_LABEL],
            &[shell_windows::WEATHER_LABEL],
            &[shell_windows::TRAY_LABEL],
        ] {
            assert!(
                label_allowed(secondary, whitelist),
                "secondary lost island role: {whitelist:?}"
            );
        }
        for whitelist in [
            SETTINGS_WINDOWS,
            BANNER_WINDOWS,
            &[shell_windows::MENU_LABEL],
            &[shell_windows::DOCKPOP_LABEL],
            &[shell_windows::TASKVIEW_LABEL],
            &[shell_windows::NATIVE_RETURN_LABEL],
        ] {
            assert!(
                !label_allowed(secondary, whitelist),
                "secondary inherited another window role: {whitelist:?}"
            );
        }
        assert!(label_allowed(
            shell_windows::DOCKPOP_LABEL,
            &[shell_windows::DOCKPOP_LABEL]
        ));
        assert!(label_allowed(
            shell_windows::NATIVE_RETURN_LABEL,
            NATIVE_PREVIEW_WINDOWS
        ));
        assert!(label_allowed("workspace", SETTINGS_WINDOWS));
        assert!(label_allowed(
            shell_windows::TASKVIEW_LABEL,
            &[shell_windows::TASKVIEW_LABEL]
        ));
        assert!(!label_allowed("desktop-shell-secondary-0", SHELL_WINDOWS));
        assert!(!label_allowed(
            "desktop-shell-secondary-invalid",
            SHELL_WINDOWS
        ));
    }

    #[test]
    fn desktop_layer_only_opens_display_and_personalization_settings() {
        assert!(desktop_layer_system_action_allowed("open_display_settings"));
        assert!(desktop_layer_system_action_allowed(
            "open_personalization_settings"
        ));
        assert!(!desktop_layer_system_action_allowed("lock"));
        assert!(!desktop_layer_system_action_allowed("shutdown"));
        assert!(!desktop_layer_system_action_allowed(
            "open_task_manager"
        ));
    }
}
