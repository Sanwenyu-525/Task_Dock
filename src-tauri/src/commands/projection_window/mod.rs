//! 投屏窗口伴随系统：Session ↔ scrcpy HWND ↔ TaskDock 投屏控制栏。
//!
//! 目标：把「手机投屏窗口」从一个普通 scrcpy 窗口升级为属于 TaskDock 的完整体验。
//! 本模块只做窗口层面的编排，**不复制**投屏、导航、截图能力：
//!
//! - 会话生命周期仍由 [`super::virtual_display::process::SessionManager`] 持有；
//! - 返回/Home/最近任务继续复用 `vd_nav`（本模块只把工具栏点击转成 sessionId + action）；
//! - 截图继续复用 `vd_screenshot` 的 Android 投屏链路，不截 HWND（避免黑屏/遮挡画面）。
//!
//! 一体化架构（方案 A，真机 PoC 验证）：控制栏 WebView（`toolbar.html`）在
//! attach 阶段转为 scrcpy 窗口的 `WS_CHILD`（跨进程 SetParent），与视频画面共享
//! 同一个顶层窗口的层级、遮挡、最小化与生命周期——**不再存在独立的置顶顶层
//! 导航窗口**。布局（Side/Bottom/Compact）由 `projection_layout.rs` 纯函数计算，
//! watcher 周期应用；窗口吸附（Side 扩宽 / Bottom 增高）与子窗口定位都有去抖。
//! 所有绑定以 **session_id** 为键，不使用 active_device / 全局最近会话，
//! 因此多 Session 不会串台；`vd_projection_dispatch` 统一做会话归属校验后
//! 复用 `vd_nav`，导航能力限制（虚拟屏最近任务拒绝）保持不变。

use std::collections::{HashMap, HashSet};

use std::sync::atomic::{AtomicBool, Ordering};

use std::sync::{Arc, Mutex, OnceLock};

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use tauri::{AppHandle, Emitter, Manager};

use super::virtual_display::{process, VdSession};

use crate::error::{AppError, AppResult};

use super::projection_layout::{
    bottom_client_height, calculate_projection_layout, dpi_scale, should_use_bottom_layout,
    should_use_side_layout, side_client_width, LayoutSize, ProjectionLayoutCapabilities,
    ProjectionLayoutConstraints, ProjectionLayoutMode,
};

/// 后端 → 控制栏窗口：窗口形态与一体化布局模式变化。
pub const TOOLBAR_STATE_EVENT: &str = "vd-toolbar-state";

/// 控制栏截图完成 → 主窗口（用于复用现有截图预览）。
pub const SCREENSHOT_EVENT: &str = "vd-screenshot-captured";

/// 稳定产品级 AUMID：**不得**把 session_id 当 AUMID（会话是短生命周期的）。
pub const PROJECTION_AUMID: &str = "TaskDock.Projection";

/// 全屏鼠标离开后的延迟隐藏时间。
pub const FULLSCREEN_HIDE_DELAY: Duration = Duration::from_millis(1200);

/// 等待 scrcpy 窗口出现的上限（略高于 SessionManager 的 25s 启动超时）。
const WINDOW_WAIT_TIMEOUT: Duration = Duration::from_secs(30);

/// 控制栏 watcher 周期：只推进本 Session，状态不变时不调用 SetWindowPos。
const WATCH_INTERVAL: Duration = Duration::from_millis(120);

// ── 类型 ────────────────────────────────────────────────────

// ── 注册表 ──────────────────────────────────────────────────

/// 当前进程的 AppHandle：控制栏窗口只在真实应用内创建（测试环境为 None）。
static APP: OnceLock<AppHandle> = OnceLock::new();

// ── 会话绑定与生命周期 ─────────────────────────────────────

// ── 控制栏窗口 ─────────────────────────────────────────────

// ── 窗口 watcher ───────────────────────────────────────────

// ── 会话归属与动作派发（多会话隔离红线）─────────────────────

/// 投屏窗口身份回读（验收/诊断）：标题 + 大小图标 + AUMID 三项核实。
#[tauri::command]
pub fn vd_projection_identity(session_id: String) -> AppResult<ProjectionIdentityReport> {
    let binding = registry()
        .get(&session_id)
        .ok_or_else(|| AppError::NotFound("投屏会话未绑定窗口，无法校验身份".into()))?;
    let session = process::manager().session(&session_id)?;
    let projection_type = if session.mode == "virtual" {
        ProjectionType::Virtual
    } else {
        ProjectionType::Mirror
    };
    let expected_title = build_projection_window_title(
        session.device_model.as_deref().unwrap_or("Android"),
        projection_type,
        session.app_label.as_deref(),
    );
    validate_projection_window_identity(binding.scrcpy_hwnd, &expected_title)
        .map_err(AppError::from)
}

/// 导航动作派发命令（控制栏 → 后端统一入口，替代直连 vd_nav 的旧链路）。
#[tauri::command]
pub fn vd_projection_dispatch(
    session_id: String,
    action: String,
) -> AppResult<super::virtual_display::VdNav> {
    dispatch_projection_action(&session_id, &action)
}

// ── 窗口查找 / 校验 / 品牌化 ───────────────────────────────

// ── Tauri 命令 ─────────────────────────────────────────────

#[tauri::command]
pub fn vd_session(session_id: String) -> AppResult<VdSession> {
    process::manager().session(&session_id)
}

#[tauri::command]
pub fn vd_toolbar_attach(session_id: String) -> AppResult<String> {
    // 已就绪：幂等返回；未就绪：触发一次真实 attach（失败会标记 unavailable）。
    if let Some(binding) = registry().get(&session_id) {
        if binding.toolbar_hwnd != 0 {
            return Ok("ready".into());
        }
    }
    let app = app_handle().ok_or_else(|| AppError::Unavailable("窗口服务尚未就绪".into()))?;
    spawn_attach(app, session_id);
    Ok("pending".into())
}

#[tauri::command]
pub fn vd_toolbar_detach(session_id: String) -> AppResult<bool> {
    Ok(detach_toolbar(&session_id))
}

/// 立即重算一体化布局（模式判定 / 窗口吸附 / 子窗口定位 / 模式广播）。
#[tauri::command]
pub fn vd_toolbar_update(session_id: String) -> AppResult<bool> {
    let Some(binding) = registry().get(&session_id) else {
        return Ok(false);
    };
    if binding.toolbar_hwnd == 0 || !registry().is_attached(&session_id) {
        return Ok(false);
    }
    update_projection_layout(&session_id)?;
    Ok(true)
}

#[tauri::command]
pub fn vd_toolbar_destroy(session_id: String) -> AppResult<bool> {
    Ok(destroy_toolbar(&session_id))
}

#[tauri::command]
pub fn vd_toolbar_set_locked(session_id: String, locked: bool) -> AppResult<bool> {
    if registry().get(&session_id).is_none() {
        return Ok(false);
    }
    registry().set_locked(&session_id, locked);
    Ok(true)
}

#[tauri::command]
pub fn vd_toolbar_set_expanded(session_id: String, expanded: bool) -> AppResult<bool> {
    if registry().get(&session_id).is_none() {
        return Ok(false);
    }
    registry().set_expanded(&session_id, expanded);
    Ok(true)
}

/// 控制栏截图：复用 `vd_screenshot` 的 Android 投屏链路，并把结果广播给主窗口预览。
#[tauri::command]
pub fn vd_toolbar_screenshot(
    app: AppHandle,
    session_id: String,
) -> AppResult<super::virtual_display::VdScreenshot> {
    let shot = process::manager().screenshot(&session_id)?;
    let session = process::manager().session(&session_id)?;
    let payload = serde_json::json!({
        "session": session,
        "screenshot": shot,
    });
    if let Err(error) = app.emit(SCREENSHOT_EVENT, payload) {
        tracing::warn!("广播投屏截图失败（截图文件仍在临时目录）: {error}");
    }
    Ok(shot)
}

// ── Win32 ──────────────────────────────────────────────────

#[cfg(windows)]
mod win {
    use super::{MonitorInfo, ProjectionWindowError, ProjectionWindowMode, WindowRect};

    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, HMONITOR, MONITORINFO, MONITORINFOEXW,
        MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
    use windows_sys::Win32::UI::Shell::ExtractIconExW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIconFromResourceEx, EnumWindows, GetClientRect, GetParent, GetWindow, GetWindowLongW,
        GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow,
        IsWindowVisible, IsZoomed, SendMessageW, SetParent, SetWindowLongW, SetWindowPos,
        SetWindowTextW, ShowWindowAsync, GWL_EXSTYLE, GWL_STYLE, GW_OWNER, HICON, ICON_BIG,
        ICON_SMALL, LR_DEFAULTCOLOR, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, SW_HIDE, SW_SHOWNOACTIVATE, WM_GETICON, WM_SETICON, WS_CAPTION, WS_CHILD,
        WS_EX_NOACTIVATE, WS_EX_TOPMOST, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU,
        WS_THICKFRAME, WS_VISIBLE,
    };

    pub fn is_valid_window(hwnd: isize) -> bool {
        unsafe { IsWindow(hwnd as HWND) != 0 }
    }

    pub fn window_belongs_to(hwnd: isize, pid: u32) -> bool {
        if pid == 0 {
            return false;
        }
        let mut owner = 0u32;
        unsafe {
            GetWindowThreadProcessId(hwnd as HWND, &mut owner);
        }
        owner == pid
    }

    pub fn window_rect(hwnd: isize) -> Option<WindowRect> {
        let mut rect: RECT = unsafe { std::mem::zeroed() };
        if unsafe { GetWindowRect(hwnd as HWND, &mut rect) } == 0 {
            return None;
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            return None;
        }
        Some(WindowRect::from_ltrb(
            rect.left,
            rect.top,
            rect.right,
            rect.bottom,
        ))
    }

    pub fn is_minimized(hwnd: isize) -> bool {
        unsafe { IsIconic(hwnd as HWND) != 0 }
    }

    /// ClientRect 尺寸（物理 px；投屏窗口布局的输入口径）。
    pub fn client_size(hwnd: isize) -> Option<(i32, i32)> {
        let mut rect: RECT = unsafe { std::mem::zeroed() };
        if unsafe { GetClientRect(hwnd as HWND, &mut rect) } == 0 {
            return None;
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width <= 0 || height <= 0 {
            None
        } else {
            Some((width, height))
        }
    }

    /// 当前父窗口（未挂载时为 None）。
    pub fn parent_of(hwnd: isize) -> Option<isize> {
        let parent = unsafe { GetParent(hwnd as HWND) };
        if parent.is_null() {
            None
        } else {
            Some(parent as isize)
        }
    }

    /// 把 TaskDock 控制栏窗口转成 scrcpy 窗口的 `WS_CHILD`（方案 A 核心）。
    ///
    /// 跨进程 `SetParent` 已在真机 PoC 验证：子窗口渲染、遮挡跟随、页面交互正常。
    /// 挂载前剥离 WS_EX_TOPMOST/NOACTIVATE 与 popup/caption/thickframe 样式，
    /// 否则「子窗口 + 置顶」的组合会重新制造 P0#2 的遮挡不一致。
    /// 失败时必须回滚样式，让调用方降级，不留半挂载状态。
    pub fn attach_as_child(child: isize, parent: isize) -> Result<(), ProjectionWindowError> {
        if !is_valid_window(child) || !is_valid_window(parent) {
            return Err(ProjectionWindowError::InvalidWindow(
                "挂载失败：窗口句柄无效".into(),
            ));
        }
        unsafe {
            let style = GetWindowLongW(child as HWND, GWL_STYLE);
            let ex_style = GetWindowLongW(child as HWND, GWL_EXSTYLE);
            // windows-sys 的样式常量是 u32，GetWindowLongW/SetWindowLongW 是 i32。
            let strip = (WS_POPUP
                | WS_CAPTION
                | WS_THICKFRAME
                | WS_SYSMENU
                | WS_MINIMIZEBOX
                | WS_MAXIMIZEBOX) as i32;
            let child_flags = (WS_CHILD | WS_VISIBLE) as i32;
            let ex_strip = (WS_EX_TOPMOST | WS_EX_NOACTIVATE) as i32;
            let next_style = (style & !strip) | child_flags;
            let next_ex = ex_style & !ex_strip;
            SetWindowLongW(child as HWND, GWL_STYLE, next_style);
            SetWindowLongW(child as HWND, GWL_EXSTYLE, next_ex);
            if SetParent(child as HWND, parent as HWND).is_null() {
                // 回滚样式，避免留下无父且无边框的孤儿窗口。
                SetWindowLongW(child as HWND, GWL_STYLE, style);
                SetWindowLongW(child as HWND, GWL_EXSTYLE, ex_style);
                return Err(ProjectionWindowError::InvalidWindow(
                    "SetParent 失败：控制栏无法挂载到投屏窗口".into(),
                ));
            }
            SetWindowPos(
                child as HWND,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
        Ok(())
    }

    /// 撤销 `attach_as_child`：仅用于 attach 失败回滚路径；正常生命周期直接销毁子窗口。
    pub fn detach_child(child: isize) {
        if !is_valid_window(child) {
            return;
        }
        unsafe {
            let style = GetWindowLongW(child as HWND, GWL_STYLE);
            SetWindowLongW(
                child as HWND,
                GWL_STYLE,
                (style & !(WS_CHILD as i32))
                    | (WS_POPUP | WS_CAPTION | WS_THICKFRAME | WS_SYSMENU) as i32,
            );
            SetParent(child as HWND, std::ptr::null_mut());
        }
    }

    /// 窗口是否处于最大化。
    pub fn is_zoomed(hwnd: isize) -> bool {
        unsafe { IsZoomed(hwnd as HWND) != 0 }
    }

    /// 读取窗口标题（品牌化回读校验用）。
    pub fn window_title(hwnd: isize) -> String {
        let mut buf = [0u16; 256];
        let len = unsafe { GetWindowTextW(hwnd as HWND, buf.as_mut_ptr(), buf.len() as i32) };
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    }

    /// 回读 WM_GETICON 设置的窗口图标句柄（small, big）；0 表示未设置。
    pub fn icon_handles(hwnd: isize) -> (isize, isize) {
        unsafe {
            let small = SendMessageW(hwnd as HWND, WM_GETICON, ICON_SMALL as usize, 0);
            let big = SendMessageW(hwnd as HWND, WM_GETICON, ICON_BIG as usize, 0);
            (small, big)
        }
    }

    /// 回读窗口级 AppUserModelID（任务栏身份校验用）。
    #[cfg(windows)]
    pub fn read_app_user_model_id(hwnd: isize) -> Option<String> {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::HWND as WHWND;
        use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
        use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
        use windows::Win32::System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
        };
        use windows::Win32::System::Variant::VT_LPWSTR;
        use windows::Win32::UI::Shell::PropertiesSystem::{
            IPropertyStore, SHGetPropertyStoreForWindow,
        };

        struct ComGuard(bool);
        impl Drop for ComGuard {
            fn drop(&mut self) {
                if self.0 {
                    unsafe { CoUninitialize() };
                }
            }
        }
        unsafe {
            let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let guard = ComGuard(hr.is_ok());
            let store: IPropertyStore =
                SHGetPropertyStoreForWindow(WHWND(hwnd as *mut core::ffi::c_void)).ok()?;
            let mut variant = store.GetValue(&PKEY_AppUserModel_ID).ok()?;
            let value = if variant.Anonymous.Anonymous.vt == VT_LPWSTR {
                let ptr = variant.Anonymous.Anonymous.Anonymous.pwszVal;
                if ptr.is_null() {
                    None
                } else {
                    let wide = PCWSTR(ptr.as_ptr());
                    Some(wide.to_string().ok()?)
                }
            } else {
                None
            };
            let _ = PropVariantClear(&mut variant as *mut _);
            let _ = guard;
            value
        }
    }

    #[cfg(not(windows))]
    pub fn read_app_user_model_id(_hwnd: isize) -> Option<String> {
        None
    }

    /// 调整顶层窗口外框尺寸（保持位置与 Z 序；scrcpy 窗口宽度/高度吸附）。
    pub fn set_outer_size(hwnd: isize, width: i32, height: i32) -> bool {
        if !is_valid_window(hwnd) {
            return false;
        }
        unsafe {
            SetWindowPos(
                hwnd as HWND,
                std::ptr::null_mut(),
                0,
                0,
                width,
                height,
                SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
            ) != 0
        }
    }

    /// 定位子窗口（父窗口 ClientRect 坐标，物理 px）。
    pub fn set_child_rect(hwnd: isize, x: i32, y: i32, w: i32, h: i32) -> bool {
        if !is_valid_window(hwnd) {
            return false;
        }
        unsafe {
            SetWindowPos(
                hwnd as HWND,
                std::ptr::null_mut(),
                x,
                y,
                w,
                h,
                SWP_NOZORDER | SWP_NOACTIVATE,
            ) != 0
        }
    }

    pub fn window_dpi(hwnd: isize) -> u32 {
        let dpi = unsafe { GetDpiForWindow(hwnd as HWND) };
        if dpi == 0 {
            96
        } else {
            dpi
        }
    }

    pub fn window_monitor(hwnd: isize) -> Option<MonitorInfo> {
        let hmon = unsafe { MonitorFromWindow(hwnd as HWND, MONITOR_DEFAULTTONEAREST) };
        if hmon.is_null() {
            return None;
        }
        let mut info: MONITORINFOEXW = unsafe { std::mem::zeroed() };
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if unsafe { GetMonitorInfoW(hmon, &mut info as *mut MONITORINFOEXW as *mut MONITORINFO) }
            == 0
        {
            return None;
        }
        let mi = &info.monitorInfo;
        Some(MonitorInfo {
            id: String::from_utf16_lossy(&info.szDevice)
                .trim_end_matches('\0')
                .to_string(),
            monitor: WindowRect::from_ltrb(
                mi.rcMonitor.left,
                mi.rcMonitor.top,
                mi.rcMonitor.right,
                mi.rcMonitor.bottom,
            ),
            work: WindowRect::from_ltrb(
                mi.rcWork.left,
                mi.rcWork.top,
                mi.rcWork.right,
                mi.rcWork.bottom,
            ),
            dpi: window_dpi(hwnd),
        })
    }

    pub fn monitor_work_area(monitor: isize) -> Option<WindowRect> {
        if monitor == 0 {
            return None;
        }
        let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if unsafe { GetMonitorInfoW(monitor as HMONITOR, &mut info) } == 0 {
            return None;
        }
        Some(WindowRect::from_ltrb(
            info.rcWork.left,
            info.rcWork.top,
            info.rcWork.right,
            info.rcWork.bottom,
        ))
    }

    /// normal / maximized / fullscreen。综合 WS_MAXIMIZE、边框样式与显示器矩形，
    /// 不把「宽度等于屏幕」单独当成全屏判据。
    pub fn detect_mode(
        hwnd: isize,
        rect: &WindowRect,
        monitor: &WindowRect,
    ) -> ProjectionWindowMode {
        if !is_valid_window(hwnd) {
            return ProjectionWindowMode::Normal;
        }
        if unsafe { IsZoomed(hwnd as HWND) } != 0 {
            return ProjectionWindowMode::Maximized;
        }
        let style = unsafe { GetWindowLongW(hwnd as HWND, GWL_STYLE) } as u32;
        let bordered = style & WS_CAPTION == WS_CAPTION;
        let popup = style & WS_POPUP == WS_POPUP;
        let covers = monitor.width > 0
            && (rect.left - monitor.left).abs() <= 2
            && (rect.top - monitor.top).abs() <= 2
            && (rect.right - monitor.right).abs() <= 2
            && (rect.bottom - monitor.bottom).abs() <= 2;
        // 最大化已由 IsZoomed 捕获；精确覆盖显示器且无标题栏/为弹出窗口即全屏。
        // 不能只用「宽高等于屏幕」判断，避免普通窗口恰好铺满时误判。
        if covers && (!bordered || popup) {
            return ProjectionWindowMode::Fullscreen;
        }
        ProjectionWindowMode::Normal
    }

    struct FindContext {
        pid: u32,
        title: Vec<u16>,
        best: isize,
        best_score: i64,
    }

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> i32 {
        let ctx = &mut *(lparam as *mut FindContext);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid != ctx.pid || IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }
        if !GetWindow(hwnd, GW_OWNER).is_null() {
            return 1;
        }
        let mut rect: RECT = std::mem::zeroed();
        if GetWindowRect(hwnd, &mut rect) == 0 {
            return 1;
        }
        let area = (rect.right - rect.left).max(0) as i64 * (rect.bottom - rect.top).max(0) as i64;
        if area <= 0 {
            return 1;
        }
        let mut score = area;
        if !ctx.title.is_empty() {
            let mut buffer = [0u16; 512];
            let len = GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32);
            if len > 0 {
                let current = &buffer[..len as usize];
                let mut expected = ctx.title.as_slice();
                if expected.last() == Some(&0) {
                    expected = &expected[..expected.len() - 1];
                }
                if current == expected {
                    // 标题命中远高于面积：避免把同进程的辅助窗口当主窗口。
                    score += 1_000_000_000_000;
                }
            }
        }
        if score > ctx.best_score {
            ctx.best_score = score;
            ctx.best = hwnd as isize;
        }
        1
    }

    pub fn find_scrcpy_window(pid: u32, title: &str) -> Option<isize> {
        if pid == 0 {
            return None;
        }
        let mut title: Vec<u16> = title.encode_utf16().collect();
        title.push(0);
        let mut ctx = FindContext {
            pid,
            title,
            best: 0,
            best_score: -1,
        };
        unsafe {
            EnumWindows(Some(enum_cb), &mut ctx as *mut _ as isize);
        }
        (ctx.best != 0).then_some(ctx.best)
    }

    /// 显示/隐藏都不激活窗口：控制栏永远不把焦点从 scrcpy 抢走。
    pub fn set_visible(hwnd: isize, visible: bool) {
        if hwnd == 0 {
            return;
        }
        unsafe {
            ShowWindowAsync(
                hwnd as HWND,
                if visible { SW_SHOWNOACTIVATE } else { SW_HIDE },
            );
        }
    }

    pub fn set_window_title(hwnd: isize, title: &str) {
        let wide: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            SetWindowTextW(hwnd as HWND, wide.as_ptr());
        }
    }

    /// TaskDock 投屏窗口专用图标（随二进制内嵌，不依赖 exe 资源 ID 或当前工作目录）；
    /// 与主程序图标区分，源图见 icons/projection-1024.png。
    const TASKDOCK_ICON_ICO: &[u8] = include_bytes!("../../../icons/projection.ico");

    /// 投屏窗口专属图标（任务八统一入口）：解析内嵌 `icons/projection.ico`
    /// 返回 (大图标, 小图标)。随二进制内嵌，不依赖 exe 资源 ID 或工作目录。
    pub fn get_projection_window_icon() -> Option<(HICON, HICON)> {
        embedded_icons()
    }

    fn embedded_icons() -> Option<(HICON, HICON)> {
        let bytes = TASKDOCK_ICON_ICO;
        if bytes.len() < 6 {
            return None;
        }
        let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
        if count == 0 {
            return None;
        }
        let mut entries: Vec<(i32, i32, u32, usize)> = Vec::new();
        for index in 0..count {
            let offset = 6 + index * 16;
            if offset + 16 > bytes.len() {
                break;
            }
            let width = if bytes[offset] == 0 {
                256
            } else {
                bytes[offset] as i32
            };
            let height = if bytes[offset + 1] == 0 {
                256
            } else {
                bytes[offset + 1] as i32
            };
            let size = u32::from_le_bytes(match bytes[offset + 8..offset + 12].try_into() {
                Ok(value) => value,
                Err(_) => continue,
            }) as usize;
            let image_offset =
                u32::from_le_bytes(match bytes[offset + 12..offset + 16].try_into() {
                    Ok(value) => value,
                    Err(_) => continue,
                }) as usize;
            if size == 0
                || image_offset.checked_add(size).map(|end| end > bytes.len()) != Some(false)
            {
                continue;
            }
            entries.push((width, height, size as u32, image_offset));
        }
        if entries.is_empty() {
            return None;
        }
        let large = entries
            .iter()
            .max_by_key(|(width, height, _, _)| (*width as i64) * (*height as i64))?;
        let small = entries
            .iter()
            .min_by_key(|(width, height, _, _)| {
                let size = (*width).min(*height);
                (size - 32).abs()
            })
            .unwrap_or(large);
        let create = |entry: &(i32, i32, u32, usize)| -> HICON {
            let (width, height, size, offset) = *entry;
            unsafe {
                CreateIconFromResourceEx(
                    bytes.as_ptr().add(offset),
                    size,
                    1,
                    0x0003_0000,
                    width,
                    height,
                    LR_DEFAULTCOLOR,
                )
            }
        };
        let large_icon = create(large);
        let small_icon = create(small);
        if large_icon.is_null() && small_icon.is_null() {
            None
        } else {
            Some((large_icon, small_icon))
        }
    }

    /// 用 TaskDock 正式产品图标替换 scrcpy 窗口图标（标题栏 / Alt+Tab / 任务栏）。
    pub fn set_window_icon(hwnd: isize) -> Result<(), ProjectionWindowError> {
        if !is_valid_window(hwnd) {
            return Err(ProjectionWindowError::InvalidWindow(
                "窗口句柄无效，无法设置图标".into(),
            ));
        }
        // 优先使用内嵌的正式图标；失败才退回当前 exe 的图标资源。
        let (large, small) = if let Some(icons) = embedded_icons() {
            icons
        } else {
            let exe = std::env::current_exe().map_err(|error| {
                ProjectionWindowError::InvalidWindow(format!("读取程序路径失败：{error}"))
            })?;
            let wide: Vec<u16> = exe
                .to_string_lossy()
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let mut large = std::ptr::null_mut();
            let mut small = std::ptr::null_mut();
            let count = unsafe { ExtractIconExW(wide.as_ptr(), 0, &mut large, &mut small, 1) };
            if count == 0 || (large.is_null() && small.is_null()) {
                return Err(ProjectionWindowError::InvalidWindow(
                    "未找到可用的 TaskDock 图标资源".into(),
                ));
            }
            (large, small)
        };
        unsafe {
            if !large.is_null() {
                SendMessageW(hwnd as HWND, WM_SETICON, ICON_BIG as usize, large as isize);
            }
            if !small.is_null() {
                SendMessageW(
                    hwnd as HWND,
                    WM_SETICON,
                    ICON_SMALL as usize,
                    small as isize,
                );
            }
            // 只有一个尺寸可用时，把同一图标同时用于大小图标，避免标题栏回退成默认图标。
            if large.is_null() && !small.is_null() {
                SendMessageW(hwnd as HWND, WM_SETICON, ICON_BIG as usize, small as isize);
            }
            if small.is_null() && !large.is_null() {
                SendMessageW(
                    hwnd as HWND,
                    WM_SETICON,
                    ICON_SMALL as usize,
                    large as isize,
                );
            }
        }
        Ok(())
    }

    /// 设置窗口的 AppUserModelID（任务栏分组身份）。
    pub fn set_app_user_model_id(hwnd: isize, aumid: &str) -> Result<(), ProjectionWindowError> {
        set_app_user_model_id_inner(hwnd, aumid).map_err(ProjectionWindowError::InvalidWindow)
    }

    #[cfg(windows)]
    fn set_app_user_model_id_inner(hwnd: isize, aumid: &str) -> Result<(), String> {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::HWND as WHWND;
        use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
        use windows::Win32::System::Com::StructuredStorage::{
            PropVariantClear, PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
        };
        use windows::Win32::System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
        };
        use windows::Win32::System::Variant::VT_LPWSTR;
        use windows::Win32::UI::Shell::PropertiesSystem::{
            IPropertyStore, SHGetPropertyStoreForWindow,
        };
        use windows::Win32::UI::Shell::SHStrDupW;

        struct ComGuard(bool);
        impl Drop for ComGuard {
            fn drop(&mut self) {
                if self.0 {
                    unsafe { CoUninitialize() };
                }
            }
        }

        let initialized = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
        let _guard = ComGuard(initialized);

        unsafe {
            let store: IPropertyStore =
                SHGetPropertyStoreForWindow(WHWND(hwnd as *mut core::ffi::c_void))
                    .map_err(|error| format!("获取窗口属性存储失败：{error}"))?;
            let wide: Vec<u16> = aumid.encode_utf16().chain(std::iter::once(0)).collect();
            // SHStrDupW 用 CoTaskMemAlloc 复制字符串，所有权交给本地 PROPVARIANT，
            // 由 PropVariantClear 统一释放（不能用 Rust 堆内存，否则属性系统按
            // CoTaskMemFree 清理时会破坏堆）。
            let memory = SHStrDupW(PCWSTR(wide.as_ptr()))
                .map_err(|error| format!("复制 AUMID 失败：{error}"))?;
            // 直接构造 PROPVARIANT，避免对 ManuallyDrop 联合字段做 DerefMut 赋值。
            let inner = PROPVARIANT_0_0 {
                vt: VT_LPWSTR,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 { pwszVal: memory },
            };
            let mut variant = PROPVARIANT {
                Anonymous: PROPVARIANT_0 {
                    Anonymous: std::mem::ManuallyDrop::new(inner),
                },
            };
            // SetValue 契约上复制值；Commit 完成后再清理本地字符串，避免存储
            // 内部仍引用该指针时被提前释放（曾触发 0xc0000374 堆损坏）。
            let result = store.SetValue(&PKEY_AppUserModel_ID, &variant);
            let committed = result.and_then(|()| store.Commit());
            let _ = PropVariantClear(&mut variant);
            committed.map_err(|error| format!("写入 AUMID 失败：{error}"))?;
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod win {
    use super::{MonitorInfo, ProjectionWindowError, ProjectionWindowMode, WindowRect};

    pub fn is_valid_window(_hwnd: isize) -> bool {
        false
    }
    pub fn window_belongs_to(_hwnd: isize, _pid: u32) -> bool {
        false
    }
    pub fn window_rect(_hwnd: isize) -> Option<WindowRect> {
        None
    }
    pub fn is_minimized(_hwnd: isize) -> bool {
        false
    }
    pub fn window_dpi(_hwnd: isize) -> u32 {
        96
    }
    pub fn window_monitor(_hwnd: isize) -> Option<MonitorInfo> {
        None
    }
    pub fn monitor_work_area(_monitor: isize) -> Option<WindowRect> {
        None
    }
    pub fn detect_mode(
        _hwnd: isize,
        _rect: &WindowRect,
        _monitor: &WindowRect,
    ) -> ProjectionWindowMode {
        ProjectionWindowMode::Normal
    }
    pub fn find_scrcpy_window(_pid: u32, _title: &str) -> Option<isize> {
        None
    }
    pub fn set_visible(_hwnd: isize, _visible: bool) {}
    pub fn set_window_title(_hwnd: isize, _title: &str) {}
    pub fn set_window_icon(_hwnd: isize) -> Result<(), ProjectionWindowError> {
        Err(ProjectionWindowError::Unsupported)
    }
    pub fn set_app_user_model_id(_hwnd: isize, _aumid: &str) -> Result<(), ProjectionWindowError> {
        Err(ProjectionWindowError::Unsupported)
    }
    pub fn client_size(_hwnd: isize) -> Option<(i32, i32)> {
        None
    }
    pub fn parent_of(_hwnd: isize) -> Option<isize> {
        None
    }
    pub fn attach_as_child(_child: isize, _parent: isize) -> Result<(), ProjectionWindowError> {
        Err(ProjectionWindowError::Unsupported)
    }
    pub fn detach_child(_child: isize) {}
    pub fn is_zoomed(_hwnd: isize) -> bool {
        false
    }
    pub fn set_outer_size(_hwnd: isize, _width: i32, _height: i32) -> bool {
        false
    }
    pub fn set_child_rect(_hwnd: isize, _x: i32, _y: i32, _w: i32, _h: i32) -> bool {
        false
    }
    pub fn window_title(_hwnd: isize) -> String {
        String::new()
    }
    pub fn icon_handles(_hwnd: isize) -> (isize, isize) {
        (0, 0)
    }
}

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
