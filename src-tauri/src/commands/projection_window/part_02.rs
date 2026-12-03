use super::*;

/// 布局一轮：模式判定 → 窗口吸附（Side 扩宽 / Bottom 增高）→ 定位导航子窗口
/// → 模式变化广播。attach 后首轮调用 + watcher 周期调用；只做有界 Win32 写。
pub fn update_projection_layout(session_id: &str) -> Result<(), ProjectionWindowError> {
    let Some(binding) = registry().get(session_id) else {
        return Err(ProjectionWindowError::InvalidWindow(
            "会话未绑定窗口".into(),
        ));
    };
    if !registry().is_attached(session_id) || binding.toolbar_hwnd == 0 {
        return Ok(());
    }
    let Ok(session) = process::manager().session(session_id) else {
        return Err(ProjectionWindowError::InvalidWindow("会话不存在".into()));
    };
    if !win::is_valid_window(binding.scrcpy_hwnd)
        || !win::window_belongs_to(binding.scrcpy_hwnd, session.pid)
    {
        return Err(ProjectionWindowError::InvalidWindow(
            "scrcpy 窗口已失效".into(),
        ));
    }
    let Some((client_w, client_h)) = win::client_size(binding.scrcpy_hwnd) else {
        return Err(ProjectionWindowError::InvalidWindow(
            "无法读取客户区".into(),
        ));
    };
    let Some(video_size) = registry().video_size(session_id) else {
        return Err(ProjectionWindowError::InvalidWindow(
            "视频尺寸未捕获".into(),
        ));
    };
    let Some(monitor) = win::window_monitor(binding.scrcpy_hwnd) else {
        return Err(ProjectionWindowError::InvalidWindow(
            "无法读取显示器".into(),
        ));
    };
    let Some(outer) = win::window_rect(binding.scrcpy_hwnd) else {
        return Err(ProjectionWindowError::InvalidWindow("无法读取外框".into()));
    };

    let video = LayoutSize {
        w: video_size.0,
        h: video_size.1,
    };
    let client = LayoutSize {
        w: client_w as f64,
        h: client_h as f64,
    };
    let dpi = win::window_dpi(binding.scrcpy_hwnd);
    let zoomed = win::is_zoomed(binding.scrcpy_hwnd);
    let window_mode = win::detect_mode(binding.scrcpy_hwnd, &outer, &monitor.monitor);
    // 约束来源：最大化/全屏时 Windows 管理尺寸，约束取显示器；普通窗口取工作区。
    let managed_by_os = zoomed || window_mode == ProjectionWindowMode::Fullscreen;
    let (max_w, max_h) = if managed_by_os {
        (monitor.monitor.width as f64, monitor.monitor.height as f64)
    } else {
        (monitor.work.width as f64, monitor.work.height as f64)
    };
    let constraints = ProjectionLayoutConstraints {
        max_client_w: Some(max_w),
        max_client_h: Some(max_h),
    };
    let capabilities = ProjectionLayoutCapabilities::default();

    // 模式判定 + 吸附目标（纯函数，见测试）。
    let (layout_mode, target_client) =
        decide_projection_update(client, video, dpi, managed_by_os, Some(max_w), Some(max_h));

    // 窗口吸附：只在外框真正变化时调用 SetWindowPos（避免每 120ms 抖动）。
    let frame_w = outer.width - client_w;
    let frame_h = outer.height - client_h;
    let target_outer = (
        (target_client.w + frame_w as f64).round() as i32,
        (target_client.h + frame_h as f64).round() as i32,
    );
    let mut cache = registry().layout_cache(session_id);
    let mut expected_outer = cache.expected_outer;
    if target_outer != (outer.width, outer.height) {
        if win::set_outer_size(binding.scrcpy_hwnd, target_outer.0, target_outer.1) {
            expected_outer = Some(target_outer);
            cache.last_child = None; // 客户区变化后子矩形必然重算。
        }
    } else {
        expected_outer = None;
    }

    // 按目标客户区计算布局并定位导航子窗口。
    let layout = calculate_projection_layout(target_client, video, dpi, capabilities, constraints);
    let child_rect = (
        layout.navigation_rect.x.round() as i32,
        layout.navigation_rect.y.round() as i32,
        layout.navigation_rect.w.round() as i32,
        layout.navigation_rect.h.round() as i32,
    );
    if cache.last_child != Some(child_rect) {
        win::set_child_rect(
            binding.toolbar_hwnd,
            child_rect.0,
            child_rect.1,
            child_rect.2,
            child_rect.3,
        );
        cache.last_child = Some(child_rect);
    }
    cache.expected_outer = expected_outer;
    registry().set_layout_cache(session_id, cache);

    // 模式变化才广播（前端按模式切换导航条方向与玻璃样式）。
    if registry().layout_mode(session_id) != Some(layout_mode.as_str()) {
        registry().set_layout_mode(session_id, layout_mode.as_str());
        registry().update_mode(
            session_id,
            if zoomed {
                ProjectionWindowMode::Maximized
            } else {
                window_mode
            },
        );
        if let Some(app) = app_handle() {
            let payload = ToolbarStatePayload {
                window_mode: window_mode.as_str().to_string(),
                layout_mode: layout_mode.as_str().to_string(),
                dpi_scale: super::super::projection_layout::dpi_scale(dpi),
                session_id: session_id.to_string(),
            };
            let _ = app.emit_to(toolbar_label(session_id), TOOLBAR_STATE_EVENT, payload);
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolbarStatePayload {
    /// 窗口形态（normal/maximized/fullscreen）。
    pub window_mode: String,
    /// 一体化布局模式（side/bottom/compact）。
    pub layout_mode: String,
    /// 当前 DPI scale（前端逻辑尺寸换算用）。
    pub dpi_scale: f64,
    pub session_id: String,
}

/// 纯函数：一轮布局的模式判定 + 窗口吸附目标（与 [`update_projection_layout`] 共用）。
///
/// - `managed_by_os`（最大化/全屏）：不吸附，交由 Windows 决定尺寸；
/// - Side：宽度吸附到「视频宽 + 2×导航 WebView」精确值（初次挂载/旋转后）；
/// - Bottom：高度吸附到「视频高 + 2×底部条带」精确值；
/// - Compact：不吸附（导航悬浮在视频右缘）。
/// - 吸附容差 2px：避免与浮点换算互相抖动。
pub fn decide_projection_update(
    client: LayoutSize,
    video: LayoutSize,
    dpi: u32,
    managed_by_os: bool,
    max_client_w: Option<f64>,
    max_client_h: Option<f64>,
) -> (ProjectionLayoutMode, LayoutSize) {
    if managed_by_os {
        return (ProjectionLayoutMode::Side, client);
    }
    if should_use_side_layout(client, video, dpi, max_client_w) {
        let mut target = client;
        let needed_w = side_client_width(video, client.h, dpi);
        if (client.w - needed_w).abs() > 2.0 {
            target.w = needed_w;
        }
        (ProjectionLayoutMode::Side, target)
    } else if should_use_bottom_layout(client, video, dpi, max_client_h) {
        let mut target = client;
        let needed_h = bottom_client_height(video, client.w, dpi);
        if (client.h - needed_h).abs() > 2.0 {
            target.h = needed_h;
        }
        (ProjectionLayoutMode::Bottom, target)
    } else {
        (ProjectionLayoutMode::Compact, client)
    }
}

/// HWND → Session：窗口级动作归属解析。禁止用 active_device / last_session 替代。
pub fn resolve_projection_session(hwnd: isize) -> Option<String> {
    registry().resolve_session_by_hwnd(hwnd)
}

/// Session 有效性校验：存在、运行中，且导航控制栏已挂载到投屏窗口。
pub fn validate_projection_session(session_id: &str) -> AppResult<VdSession> {
    let session = process::manager().session(session_id)?;
    if session.status != "running" {
        return Err(AppError::Conflict(
            "会话尚未就绪或已结束，无法发送导航操作".into(),
        ));
    }
    if !registry().is_attached(session_id) {
        return Err(AppError::Conflict(
            "投屏窗口未挂载导航控制栏，动作被拒绝".into(),
        ));
    }
    Ok(session)
}

/// 导航动作统一派发：校验 Session → 复用 `vd_nav`（不重实现 Android 导航）。
/// Back/Home 只作用于当前 Session 的 display；Recents 的能力限制仍在
/// `resolve_nav_target` 里执行（虚拟屏会拒绝并解释原因）。
pub fn dispatch_projection_action(
    session_id: &str,
    action: &str,
) -> AppResult<super::super::virtual_display::VdNav> {
    validate_projection_session(session_id)?;
    super::super::virtual_display::vd_nav(session_id.to_string(), action.to_string())
}

/// 按 Session 记录的 PID 查找 scrcpy 顶层窗口。
///
/// 优先使用标题（`--window-title` 写入）评分，面积兜底；不依赖固定标题，
/// 也不会命中其他 scrcpy 实例（PID 必须属于本 Session）。
pub fn find_scrcpy_window(session_id: &str) -> Result<isize, ProjectionWindowError> {
    let session = process::manager()
        .session(session_id)
        .map_err(|_| ProjectionWindowError::SessionMissing)?;
    if session.pid == 0 {
        return Err(ProjectionWindowError::SessionMissing);
    }
    win::find_scrcpy_window(session.pid, &session.title)
        .ok_or(ProjectionWindowError::WindowNotFound)
}

/// 校验 HWND 仍是本 Session 记录的 PID 的可见顶层窗口；任一失败即视为无效。
pub fn validate_scrcpy_window(session_id: &str, hwnd: isize) -> bool {
    if hwnd == 0 || !win::is_valid_window(hwnd) {
        return false;
    }
    let Ok(session) = process::manager().session(session_id) else {
        return false;
    };
    if matches!(
        session.status.as_str(),
        "stopped" | "error" | "disconnected"
    ) {
        return false;
    }
    win::window_belongs_to(hwnd, session.pid)
}

pub fn get_projection_window_rect(hwnd: isize) -> Result<WindowRect, ProjectionWindowError> {
    win::window_rect(hwnd)
        .ok_or_else(|| ProjectionWindowError::InvalidWindow("读取窗口矩形失败".into()))
}

/// 区分 normal / maximized / fullscreen：不能只比较宽度是否等于屏幕宽度。
pub fn detect_projection_window_mode(hwnd: isize) -> ProjectionWindowMode {
    let rect = win::window_rect(hwnd).unwrap_or(WindowRect::from_ltrb(0, 0, 0, 0));
    let monitor = win::window_monitor(hwnd)
        .map(|info| info.monitor)
        .unwrap_or(WindowRect::from_ltrb(0, 0, 0, 0));
    win::detect_mode(hwnd, &rect, &monitor)
}

pub fn get_window_monitor(hwnd: isize) -> Result<MonitorInfo, ProjectionWindowError> {
    win::window_monitor(hwnd)
        .ok_or_else(|| ProjectionWindowError::InvalidWindow("读取显示器信息失败".into()))
}

pub fn get_monitor_work_area(monitor: isize) -> Option<WindowRect> {
    win::monitor_work_area(monitor)
}

pub fn get_window_dpi(hwnd: isize) -> u32 {
    win::window_dpi(hwnd)
}

/// TaskDock 品牌身份：标题 + 大小图标 + AppUserModelID。
/// 投屏窗口品牌身份回读报告（真机验收与诊断用）。
#[derive(Debug, Clone, Serialize)]
pub struct ProjectionIdentityReport {
    pub title: String,
    pub title_matches: bool,
    pub icon_small_set: bool,
    pub icon_big_set: bool,
    pub aumid: Option<String>,
    pub aumid_matches: bool,
}

/// 设置窗口标题（统一经 [`build_projection_window_title`] 生成后调用）。
pub fn set_projection_window_title(hwnd: isize, title: &str) -> Result<(), ProjectionWindowError> {
    if !win::is_valid_window(hwnd) {
        return Err(ProjectionWindowError::InvalidWindow(
            "窗口句柄无效，无法设置标题".into(),
        ));
    }
    win::set_window_title(hwnd, title);
    Ok(())
}

/// 设置窗口任务栏身份（稳定 AUMID：`TaskDock.Projection`，与 session_id 无关）。
pub fn set_projection_taskbar_identity(hwnd: isize) -> Result<(), ProjectionWindowError> {
    set_projection_app_user_model_id(hwnd, "")
}

/// 回读并校验投屏窗口身份：标题、WM_SETICON 大小图标、AUMID 三项全部核实。
pub fn validate_projection_window_identity(
    hwnd: isize,
    expected_title: &str,
) -> Result<ProjectionIdentityReport, ProjectionWindowError> {
    if !win::is_valid_window(hwnd) {
        return Err(ProjectionWindowError::InvalidWindow(
            "窗口句柄无效，无法校验身份".into(),
        ));
    }
    let title = win::window_title(hwnd);
    let (small, big) = win::icon_handles(hwnd);
    let aumid = win::read_app_user_model_id(hwnd);
    Ok(ProjectionIdentityReport {
        title_matches: !expected_title.is_empty() && title == expected_title,
        icon_small_set: small != 0,
        icon_big_set: big != 0,
        aumid_matches: aumid.as_deref() == Some(PROJECTION_AUMID),
        title,
        aumid,
    })
}

/// 应用投屏窗口品牌身份（任务八/九统一入口）：标题 → 图标 → 任务栏身份 → 回读校验。
/// 图标/AUMID 部分失败只降级告警，不阻断投屏（标题已生效时其余失败可恢复）。
pub fn apply_projection_window_identity(
    hwnd: isize,
    session: &VdSession,
) -> Result<ProjectionIdentityReport, ProjectionWindowError> {
    if !win::is_valid_window(hwnd) {
        return Err(ProjectionWindowError::InvalidWindow(
            "窗口句柄无效，无法应用品牌身份".into(),
        ));
    }
    let projection_type = if session.mode == "virtual" {
        ProjectionType::Virtual
    } else {
        ProjectionType::Mirror
    };
    let title = build_projection_window_title(
        session.device_model.as_deref().unwrap_or("Android"),
        projection_type,
        session.app_label.as_deref(),
    );
    set_projection_window_title(hwnd, &title)?;
    let mut failures: Vec<String> = Vec::new();
    if let Err(error) = set_projection_window_icon(hwnd) {
        failures.push(format!("图标：{error}"));
    }
    if let Err(error) = set_projection_taskbar_identity(hwnd) {
        failures.push(format!("AUMID：{error}"));
    }
    let report = validate_projection_window_identity(hwnd, &title)?;
    if failures.is_empty() {
        Ok(report)
    } else {
        // 标题已经生效时，图标/AUMID 失败只报告，不把整个品牌化判失败。
        tracing::warn!(
            session = %short_id(&session.id),
            "投屏窗口品牌化部分失败: {}",
            failures.join("；")
        );
        Ok(report)
    }
}

pub fn set_projection_window_icon(hwnd: isize) -> Result<(), ProjectionWindowError> {
    win::set_window_icon(hwnd)
}

/// 设置窗口的 AppUserModelID（任务栏身份）。
///
/// 注意：AUMID 是稳定的产品级标识，**不是** session_id；
/// session_id 只用于窗口内部关联（本函数参数仅用于日志/校验上下文）。
pub fn set_projection_app_user_model_id(
    hwnd: isize,
    session_id: &str,
) -> Result<(), ProjectionWindowError> {
    let _ = session_id;
    win::set_app_user_model_id(hwnd, PROJECTION_AUMID)
}
