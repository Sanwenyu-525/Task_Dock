//! 项目工作空间独立窗口（v49）。
//!
//! 与主窗口、桌面微件的边界：
//! - 单一窗口（label = `workspace`），**无原生装饰**、任务栏可见、可缩放/最大化、
//!   非置顶；标题栏由 `WorkbenchShell` 顶栏自绘（拖动区 + 最小化/最大化/关闭），
//!   关闭只销毁自身，不影响胶囊/托盘/主窗口；
//! - 不挂载主窗口的 `App.tsx`，只加载 `workspace.html`，不启动贴边吸附、通知调度
//!   与主窗口轮询；能力集由 `capabilities/workspace.json` 隔离；
//! - 几何按**物理像素**持久化到内部设置键 `workspace_window_rect`（不进入前端
//!   `Settings` 快照）；恢复时收敛到目标显示器工作区，显示器消失时回落到主屏；
//! - 最大化状态单独记忆：最大化期间不覆盖正常几何，下次打开仍可还原窗口大小。
//! - 可见性（2026-11-17，2026-11-29 修订）：**未置顶时点击窗口外即收起**——前台换到普通
//!   应用/桌面后最小化到任务栏（任务栏按钮保留，点按钮即可回来），与常见桌面软件一致；
//!   置顶时越过失焦继续留在最前。已重新聚焦、已最小化、期间被置顶、窗口已不可见、前台是
//!   本进程窗口（原生文件对话框、快速捕获、右键菜单、通知）或外部**临时浮层**（截图工具
//!   选区覆盖层等 `TOOLWINDOW`/`NOACTIVATE`/置顶全屏浮层）都不收起；判定入口是纯函数
//!   `decide_blur_collapse`（2026-11-29 修复 Snipaste 截图期间误收起）。收起后由任务栏
//!   按钮、托盘、主窗口「打开完整工作台」或再次启动经同一条 `open_or_focus_workbench`
//!   路径恢复。

pub(crate) use std::collections::{HashMap, VecDeque};
pub(crate) use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
pub(crate) use std::sync::{Arc, Condvar, LazyLock, Mutex, OnceLock};
pub(crate) use std::time::{Duration, Instant};

pub(crate) use rusqlite::OptionalExtension;
pub(crate) use serde::{Deserialize, Serialize};
pub(crate) use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, Window, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

pub(crate) use crate::commands::settings::is_rect_mostly_visible;
pub(crate) use crate::commands::settings::WindowRect;
pub(crate) use crate::db::Db;
pub(crate) use crate::error::{AppError, AppResult};
pub(crate) use crate::window_layout;

pub const WINDOW_LABEL: &str = "workspace";
pub const EVENT_WINDOW_CLOSED: &str = "project-workspace-window-closed";
/// 启动/重复启动路径打开工作台失败：主窗宿主接收可恢复错误，不显示旧小面板。
pub const EVENT_STARTUP_FAILED: &str = "workbench-startup-failed";
pub const EVENT_OPEN_DEV_WORKBENCH: &str = "project-workspace-open-dev-workbench";
/// 旧「打开开发工作台」事务的结果事件，转发统一工作台队列的真实回执。
pub const EVENT_OPEN_DEV_WORKBENCH_RESULT: &str = "project-workspace-open-dev-workbench-result";

/// 前端按视觉预设下发工作台窗口半径（与主窗 `apply_window_radius` 同一口径）。
/// 返回 Win32 区域是否真正应用成功；失败时 CSS 弧仍在，前端不做阻断。
#[tauri::command]
pub fn set_workspace_window_radius(app: AppHandle, radius: f64) -> AppResult<bool> {
    let clamped = clamp_workbench_radius(radius);
    WORKBENCH_RADIUS_MILLI.store((clamped * 1000.0).round() as u32, Ordering::Relaxed);
    WORKBENCH_FRAME_KEY.store(0, Ordering::Relaxed);
    let win = app
        .get_webview_window(WINDOW_LABEL)
        .ok_or_else(|| AppError::Agent("工作台窗口不存在".into()))?;
    Ok(sync_workbench_frame(&win))
}

/// 前端在确认 WebView2 支持 `corner-shape` 后下发角部曲线指数（4 = 连续圆角）。
/// `corner = None` 表示"保持当前"；传 2 表示明确退回圆弧（能力检测失败时的降级）。
/// 与半径分开成两个命令，是为了让不支持 `corner-shape` 的运行时只降级曲线，
/// 半径仍然按预设生效（不会把圆角一起丢掉）。
#[tauri::command]
pub fn set_workspace_window_corner(app: AppHandle, corner: Option<f64>) -> AppResult<bool> {
    if let Some(value) = corner {
        let exponent = if value.is_finite() {
            value.clamp(2.0, 6.0)
        } else {
            2.0
        };
        WORKBENCH_CORNER_MILLI.store((exponent * 1000.0).round() as u32, Ordering::Relaxed);
        WORKBENCH_FRAME_KEY.store(0, Ordering::Relaxed);
    }
    let win = app
        .get_webview_window(WINDOW_LABEL)
        .ok_or_else(|| AppError::Agent("工作台窗口不存在".into()))?;
    Ok(sync_workbench_frame(&win))
}

/// 工作台前端首帧就绪：启动路径挂起的显示请求在这里兑现（手动打开时是 no-op）。
// 参数用 `Window` 而不是 `WebviewWindow`：内置浏览器会用 `window.add_child` 给工作台窗口
// （label = "workspace"）挂子 webview，窗口里一旦有第二个 webview，`WebviewWindow` 参数提取
// 就会失败（Tauri: current webview is not a WebviewWindow），工作台导航/就绪/回执整体不可用。
#[tauri::command]
pub fn workbench_ui_ready(window: Window) -> AppResult<()> {
    if window.label() != WINDOW_LABEL {
        return Err(AppError::Validation(
            "只有工作台窗口可以确认首帧就绪".to_string(),
        ));
    }
    let pending_startup = STARTUP_REVEAL.swap(false, Ordering::SeqCst);
    let minimized = window.is_minimized().unwrap_or(false);
    let hidden = !window.is_visible().unwrap_or(false);
    // 启动揭示仍待兑现、或窗口已被最小化/隐藏时才重新揭示。正常可见的重复就绪
    // （开发态 HMR 重挂）只记录，不抢前台焦点。
    // 这条兜底很关键：8s watchdog 先显示、窗口随后被收起到任务栏时，
    // 前端真正就绪的这一刻必须能把窗口还原回来，否则「窗口在但永远看不见」。
    if pending_startup || minimized || hidden {
        reveal_workbench(&window)?;
    }
    let created_ms = WORKBENCH_CREATED_MS.swap(0, Ordering::SeqCst);
    crate::diagnostics::event(
        crate::diagnostics::DiagLevel::Info,
        "workbench",
        "frontend-ready",
        "ready",
    )
    .window(WINDOW_LABEL)
    .status(crate::diagnostics::DiagStatus::Success)
    .message("工作台前端首帧就绪")
    .metadata(
        "revealed",
        serde_json::json!(pending_startup || minimized || hidden),
    )
    .metadata("wasMinimized", serde_json::json!(minimized))
    .metadata("wasHidden", serde_json::json!(hidden))
    .metadata(
        "elapsedMs",
        match created_ms {
            0 => serde_json::Value::Null,
            value => serde_json::json!(mono_ms().saturating_sub(value)),
        },
    )
    .emit();
    Ok(())
}

/// 前端关闭链路允许上报的阶段（白名单）。
///
/// 与 `src/workbench/workbenchCloseGuard.ts`、`NovelManuscriptPanel.tsx` 的
/// 阶段名一一对应；新增阶段必须同时改三处，避免出现「日志里有点、但查不到源头」。
const CLOSE_TRACE_STAGES: &[&str] = &[
    "CLOSE_GUARD_INSTALLED",
    "CLOSE_GUARD_REQUESTED",
    "CLOSE_GUARD_NO_FLUSH",
    "CLOSE_GUARD_PREVENTED",
    "CLOSE_GUARD_FLUSH_STARTED",
    "CLOSE_GUARD_FLUSH_COMPLETED",
    "CLOSE_GUARD_FLUSH_FAILED",
    "CLOSE_GUARD_FLUSH_TIMEOUT",
    "CLOSE_GUARD_RETRY_CLOSE_STARTED",
    "CLOSE_GUARD_RETRY_CLOSE_ACCEPTED",
    "CLOSE_GUARD_RETRY_CLOSE_FAILED",
    "CLOSE_GUARD_ALLOWED",
    "CLOSE_GUARD_DUPLICATE",
    "CLOSE_GUARD_DESTROY_TIMEOUT",
    "CLOSE_GUARD_DISPOSED",
    "CLOSE_GUARD_YIELD_TO_QUIT_EXIT",
    "EXIT_LISTENER_READY",
    "EXIT_LISTENER_FAILED",
    "EXIT_BEFORE_EXIT_RECEIVED",
    "EXIT_BLOCKED_RECEIVED",
    "MANUSCRIPT_FLUSH_STARTED",
    "MANUSCRIPT_FLUSH_SKIPPED_CLEAN",
    "MANUSCRIPT_FLUSH_WAIT_EXISTING_SAVE",
    "MANUSCRIPT_SAVE_STARTED",
    "MANUSCRIPT_SAVE_COMPLETED",
    "MANUSCRIPT_SAVE_FAILED",
    "MANUSCRIPT_FLUSH_COMPLETED",
];

/// 关闭链路终端追踪：把前端阶段写进与 Rust 关闭日志同一个 `tracing` 流。
///
/// 为什么需要这条命令：前端 `logEvent` 只进诊断中心文件，终端看不到。关闭失败
/// 复盘要求 `CLOSE_GUARD_*` 与 `CLOSE_REQUESTED / CLOSE_GEOMETRY_* /
/// WINDOW_DESTROYED` 出现在同一条时间线上。
///
/// 安全边界：阶段名白名单、字段清洗截断、只允许工作台窗口调用。
#[tauri::command]
pub fn workbench_close_trace(window: Window, payload: CloseTracePayload) -> AppResult<()> {
    if window.label() != WINDOW_LABEL {
        return Err(AppError::Validation(
            "只有工作台窗口可以上报关闭诊断".to_string(),
        ));
    }
    let stage = sanitize_trace_text(&payload.stage, 48);
    if !CLOSE_TRACE_STAGES.iter().any(|known| *known == stage) {
        tracing::warn!(label = WINDOW_LABEL, stage = %stage, "CLOSE_TRACE_UNKNOWN_STAGE");
        return Err(AppError::Validation("未知的关闭诊断阶段".to_string()));
    }
    let attempt = sanitize_trace_text(payload.attempt_id.as_deref().unwrap_or(""), 32);
    // 上报值仅用于交叉核对：形参 `window` 已经保证调用方就是工作台窗口，
    // 若这里出现别的 label，说明前端上下文取错了，日志里要能一眼看出来。
    let reported_label = sanitize_trace_text(payload.window_label.as_deref().unwrap_or(""), 32);
    let route = sanitize_trace_text(payload.route.as_deref().unwrap_or(""), 48);
    let module = sanitize_trace_text(payload.module.as_deref().unwrap_or(""), 48);
    let result = sanitize_trace_text(payload.result.as_deref().unwrap_or(""), 32);
    let detail = sanitize_trace_text(payload.detail.as_deref().unwrap_or(""), 64);
    let duration_ms = payload.duration_ms.unwrap_or(0.0).max(0.0).round() as u64;
    tracing::info!(
        label = WINDOW_LABEL,
        reported_label = %reported_label,
        attempt = %attempt,
        route = %route,
        module = %module,
        duplicate = payload.duplicate.unwrap_or(false),
        duration_ms,
        result = %result,
        detail = %detail,
        "{}",
        stage
    );
    Ok(())
}

/// 关闭探测回执：工作台前端收到 `workbench-close-probe` 后立即调用，证明页面 JS
/// 仍在事件循环中响应（见 `events.rs` 的 `EVENT_WORKBENCH_CLOSE_PROBE`）。
/// 只记录探测序号，不承载业务数据。
#[tauri::command]
pub fn workbench_close_probe_ack(window: Window, seq: u64) -> AppResult<()> {
    if window.label() != WINDOW_LABEL {
        return Err(AppError::Validation(
            "只有工作台窗口可以回执关闭探测".to_string(),
        ));
    }
    events::note_close_probe_ack(seq);
    Ok(())
}

/// 打开/聚焦工作台窗口的内部实现：启动与手动打开共用同一创建与回滚路径。
///
/// `nav` 会先进入队列再创建/唤醒窗口：
/// - 新窗口的 WebView 可能在我们返回之前就开始挂载，因此**先入队**才能被
///   `workbench_take_nav` 拉到；
/// - 已存在窗口同时推一条事件作为快路径（事件丢失仍可从队列拉取）。
///
/// **活跃项目不在原生层提交**：带 projectId 的导航可能被工作台内的未保存草稿
/// 取消或拒绝。活跃项目由工作台外壳在路由切换成功/用户确认后通过
/// `workspace_set_active_project` 串行提交，原生层只负责把目标放进队列。

///
/// 只能由主窗口调用（胶囊与主面板都在该窗口内）；工作台窗口自身使用前端路由，
/// 不需要经由本命令。返回的 `requestId` 只代表**请求已受理**，调用方必须等待
/// `workbench-nav-ack` 事件才能判断导航是否真的成功。
#[tauri::command]
pub async fn workbench_open_window(
    app: AppHandle,
    window: Window,
    db: State<'_, Arc<Db>>,
    target: Option<WorkbenchNavTarget>,
    project_id: Option<String>,
    request_id: Option<i64>,
) -> AppResult<WorkbenchOpenResult> {
    if window.label() != MAIN_LABEL {
        return Err(AppError::Validation("工作台只能由主窗口打开".to_string()));
    }
    let mut target = normalize_workbench_target(target)?;
    // 显式 projectId 参数优先（兼容旧调用方），并与 target 内的项目合并为唯一值。
    let explicit = project_id
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if let Some(id) = explicit {
        target.project_id = Some(id);
    }
    if let Some(id) = target.project_id.as_deref() {
        // 打开前校验存在性：失败直接报错，不把悬空 ID 写成活跃项目。
        crate::commands::project_workspace::workspace_project_get_impl(&db, id)?;
    }
    let project_id = target.project_id.clone();
    let (created, request_id) = open_or_focus_workbench(
        &app,
        &db,
        project_id.as_deref(),
        Some(target),
        request_id,
        OpenReveal::Immediate,
    )?;
    Ok(WorkbenchOpenResult {
        request_id: request_id.unwrap_or(0),
        created,
    })
}

/// 工作台拉取下一条待处理导航请求（挂载 / 收到事件 / 重新获得焦点时调用）。
///
/// 只允许工作台窗口调用；队列为空返回 `null`（不是错误）。
#[tauri::command]
pub fn workbench_take_nav(window: Window) -> AppResult<Option<WorkbenchNavRequest>> {
    if window.label() != WINDOW_LABEL {
        return Err(AppError::Validation(
            "只有工作台窗口可以拉取导航请求".to_string(),
        ));
    }
    let (request, expired) = take_pending_workbench_nav_with_expired();
    for request_id in expired {
        emit_nav_ack_event(
            window.app_handle(),
            request_id,
            ACK_STATUS_FAILED,
            Some("等待用户确认超时，导航已失效".to_string()),
        );
    }
    Ok(request)
}

/// 工作台回执：把本次导航的**真实结果**转给主窗口调用方。
///
/// `status` 只允许 succeeded / pending / cancelled / failed；`pending` 不是终态，
/// 用户确认或取消后必须再回一条最终结果。
#[tauri::command]
pub fn workbench_nav_ack(
    app: AppHandle,
    window: Window,
    request_id: i64,
    status: String,
    error: Option<String>,
) -> AppResult<()> {
    if window.label() != WINDOW_LABEL {
        return Err(AppError::Validation(
            "工作台导航回执只能由工作台窗口发送".to_string(),
        ));
    }
    if request_id <= 0 {
        return Err(AppError::Validation("导航请求编号必须为正整数".to_string()));
    }
    let status = normalize_ack_status(true, false, Some(status.as_str()))?;
    let (broadcast, expired) = {
        let mut queue = WORKBENCH_NAV
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        apply_workbench_nav_ack_locked(&mut queue, request_id, &status, Instant::now())
    };
    for expired_id in expired {
        emit_nav_ack_event(
            &app,
            expired_id,
            ACK_STATUS_FAILED,
            Some("等待用户确认超时，导航已失效".to_string()),
        );
    }
    if broadcast {
        emit_nav_ack_event(&app, request_id, &status, error);
    }
    Ok(())
}

/// 旧 IPC 兼容适配器：打开/聚焦统一工作台，并把「打开某项目」转换为同一条
/// 结构化导航事务（`workbench_open_window` 的兼容入口）。
///
/// 只入队一次，不再广播可绕过草稿门禁的 `project-selected` 事件；活跃项目仍由
/// 工作台外壳在路由成功/用户确认后提交，因此取消导航不会改活跃项目。
///
/// 必须是 async：同步命令阻塞 IPC 线程时，WebView2 控制器创建等待消息循环会卡死。
#[tauri::command]
pub async fn open_project_workspace_window(
    app: AppHandle,
    window: Window,
    db: State<'_, Arc<Db>>,
    project_id: Option<String>,
    request_id: Option<i64>,
) -> AppResult<WorkspaceWindowInfo> {
    if window.label() != MAIN_LABEL {
        return Err(AppError::Validation(
            "工作空间窗口只能由主窗口打开".to_string(),
        ));
    }
    let project_id = project_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(id) = project_id.as_deref() {
        // 打开前校验存在性：失败直接报错，不把悬空 ID 写成活跃项目。
        crate::commands::project_workspace::workspace_project_get_impl(&db, id)?;
    }

    // 旧入口语义是「打开某个工作空间项目」：映射为工作台的项目路由目标，
    // 让旧调用方与新入口共享同一条导航协议（页面切换、草稿门禁、回执与项目提交）。
    // 只入队一次：不再额外发送可直接改项目状态的事件。
    let nav = project_id.as_ref().map(|id| WorkbenchNavTarget {
        tab: "workspace".to_string(),
        project_id: Some(id.clone()),
        ..Default::default()
    });
    let (_, request_id) = open_or_focus_workbench(
        &app,
        &db,
        project_id.as_deref(),
        nav,
        request_id,
        OpenReveal::Immediate,
    )?;
    Ok(WorkspaceWindowInfo {
        opened: true,
        project_id: if request_id.is_some() {
            project_id
        } else {
            None
        },
        request_id,
    })
}

/// 「在开发工作台打开」：校验工作空间与开发项目登记，进入统一工作台导航队列。
///
/// 返回 `requestId`：受理不等于导航成功；工作台回执同时转发为旧结果事件。
///
/// ## requestId 由调用方（工作空间窗口）生成
/// 若由本命令分配再通过返回值传给前端，主窗口的回执可能**先于**命令响应到达
/// 工作空间窗口，此时前端还没登记 requestId，回执会被当成过期消息丢弃，最终
/// 假超时。因此允许调用方在**发命令之前**生成并登记 requestId，再传进来；
/// 未传时仍用本进程的单调计数器（老调用方兼容）。
///
/// ## 不在这里写 `workbench_current_project`
/// 「切换当前开发项目」是导航事务的一部分：主窗口不存在、事件发送失败、被未保存
/// 草稿拦截、用户取消都不应改写上下文。上下文提交由工作台确认导航生效后完成。
#[tauri::command]
pub async fn project_workspace_open_dev_workbench(
    app: AppHandle,
    window: Window,
    db: State<'_, Arc<Db>>,
    project_id: String,
    request_id: Option<i64>,
) -> AppResult<OpenDevWorkbenchRequest> {
    assert_main_or_workspace(&window)?;
    let project = crate::commands::project_workspace::workspace_project_get_impl(&db, &project_id)?;
    let Some(dev_project_id) = project.dev_project_id else {
        return Err(AppError::Validation(
            "该项目未关联开发项目，请先在开发工作台登记并关联".to_string(),
        ));
    };
    // 弱引用失效时明确报错，不静默改写到别的项目。
    let exists = db.with_read(|conn| {
        conn.query_row(
            "SELECT 1 FROM dev_projects WHERE id = ?1",
            rusqlite::params![dev_project_id],
            |_| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
        .map_err(AppError::from)
    })?;
    if !exists {
        return Err(AppError::NotFound(
            "关联的开发项目已不存在，请重新关联".to_string(),
        ));
    }
    if let Some(id) = request_id {
        if id <= 0 {
            return Err(AppError::Validation("导航请求编号必须为正整数".to_string()));
        }
    }
    // 旧 IPC 也进入同一工作台导航队列；开发上下文由工作台通过草稿门禁后提交。
    let (_, request_id) = open_or_focus_workbench(
        &app,
        &db,
        None,
        Some(WorkbenchNavTarget {
            tab: "workbench".to_string(),
            dev_project_id: Some(dev_project_id.clone()),
            ..Default::default()
        }),
        request_id,
        OpenReveal::Immediate,
    )?;
    Ok(OpenDevWorkbenchRequest {
        request_id: request_id.unwrap_or(0),
        dev_project_id,
    })
}

/// 主窗口回执：把本次事务的真实结果转给工作空间窗口。
///
/// 只允许主窗口调用；工作空间窗口已关闭时忽略（没有接收方不是错误）。
/// `status` 为权威状态；未传时按旧字段 `ok`/`pending` 推导。
#[tauri::command]
pub fn project_workspace_open_dev_workbench_ack(
    app: AppHandle,
    window: Window,
    request_id: i64,
    ok: bool,
    pending: bool,
    status: Option<String>,
    error: Option<String>,
) -> AppResult<()> {
    if window.label() != MAIN_LABEL {
        return Err(AppError::Validation("该回执只能由主窗口发送".to_string()));
    }
    if request_id <= 0 {
        return Err(AppError::Validation("导航请求编号必须为正整数".to_string()));
    }
    let status = normalize_ack_status(ok, pending, status.as_deref())?;
    if let Some(ws) = app.get_webview_window(WINDOW_LABEL) {
        let _ = ws.emit(
            EVENT_OPEN_DEV_WORKBENCH_RESULT,
            OpenDevWorkbenchAckEvent {
                request_id,
                ok,
                pending,
                status,
                error,
            },
        );
    }
    Ok(())
}

/// 应用退出前强制落一次几何：正常关闭会走 CloseRequested，强制退出/托盘退出
/// 不保证触发，因此在退出流程显式调用。
pub fn persist_geometry_on_exit(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(WINDOW_LABEL) {
        let started = Instant::now();
        save_geometry(app, &win, true);
        // 进程退出后内存队列随之消失：这里必须等（有时限）后台写入完成。
        let drained = wait_geometry_drain(EXIT_GEOMETRY_WAIT);
        tracing::info!(
            label = WINDOW_LABEL,
            duration_ms = started.elapsed().as_millis() as u64,
            drained,
            "CLOSE_GEOMETRY_EXIT_FLUSH"
        );
    }
}

mod events;
mod geometry;
mod nav;
mod workbench;

pub(crate) use events::*;
pub(crate) use geometry::*;
pub(crate) use nav::*;
pub(crate) use workbench::*;

#[cfg(test)]
mod tests;
