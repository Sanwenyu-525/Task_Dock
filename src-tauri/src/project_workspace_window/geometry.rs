//! 窗口几何持久化与还原。

use super::*;

/// 新建窗口后何时显示：手动打开立刻显示（用户已经点了按钮，空白等待不可接受）；
/// 启动路径等前端首帧就绪后再显示。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OpenReveal {
    Immediate,
    WhenReady,
}

/// 窗口几何（物理像素）。`maximized` 与正常矩形一起保存，恢复时先还原矩形再最大化。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct WorkspaceGeometry {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) w: u32,
    pub(crate) h: u32,
    #[serde(default)]
    pub(crate) maximized: bool,
}

impl WorkspaceGeometry {
    fn to_window_rect(self) -> WindowRect {
        WindowRect {
            x: self.x,
            y: self.y,
            w: self.w,
            h: self.h,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct WorkArea {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: i32,
    pub(crate) height: i32,
}

impl WorkArea {
    fn from_monitor(monitor: &tauri::Monitor) -> Self {
        let rect = monitor.work_area();
        Self {
            x: rect.position.x,
            y: rect.position.y,
            width: rect.size.width as i32,
            height: rect.size.height as i32,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceWindowInfo {
    pub opened: bool,
    pub project_id: Option<String>,
    /// 旧入口适配器生成的导航编号；调用方等待 `workbench-nav-ack` 时必须用它，
    /// `opened=true` 只代表窗口已打开/聚焦，不代表目标项目导航已生效。
    pub request_id: Option<i64>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OpenDevWorkbenchEvent {
    pub request_id: i64,
    pub dev_project_id: String,
}

/// 「在开发工作台打开」的受理结果：`requestId` 用于等待主窗口回执。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenDevWorkbenchRequest {
    pub request_id: i64,
    pub dev_project_id: String,
}

/// 回执的最终状态。
///
/// `pending` **不是终态**：主窗口被未保存草稿拦截后先回 pending，用户确认/取消
/// 之后必须再回一条 `succeeded` / `cancelled`；否则工作空间窗口只能一直等。
pub const ACK_STATUS_PENDING: &str = "pending";
pub const ACK_STATUS_SUCCEEDED: &str = "succeeded";
pub const ACK_STATUS_CANCELLED: &str = "cancelled";
pub const ACK_STATUS_FAILED: &str = "failed";

/// 主窗口回执载荷：`ok=false` 时必须带可读原因；`pending=true` 表示被未保存
/// 草稿拦截、等用户确认（不是失败，也不是成功）。
///
/// `status` 是权威字段（旧字段 `ok`/`pending` 保留给旧窗口兼容）：
/// `succeeded` / `pending` / `cancelled` / `failed`。
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OpenDevWorkbenchAckEvent {
    pub request_id: i64,
    pub ok: bool,
    pub pending: bool,
    pub status: String,
    pub error: Option<String>,
}

/// 规整调用方传入的状态：非法值直接拒绝，避免「未知状态」被当成成功。
pub(crate) fn normalize_ack_status(
    ok: bool,
    pending: bool,
    status: Option<&str>,
) -> AppResult<String> {
    let status = match status.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => s.to_string(),
        None => {
            if pending {
                ACK_STATUS_PENDING.to_string()
            } else if ok {
                ACK_STATUS_SUCCEEDED.to_string()
            } else {
                ACK_STATUS_FAILED.to_string()
            }
        }
    };
    match status.as_str() {
        ACK_STATUS_PENDING | ACK_STATUS_SUCCEEDED | ACK_STATUS_CANCELLED | ACK_STATUS_FAILED => {
            Ok(status)
        }
        other => Err(AppError::Validation(format!("未知的导航回执状态: {other}"))),
    }
}

pub(crate) static LAST_GEOMETRY_SAVE: LazyLock<Mutex<Option<Instant>>> =
    LazyLock::new(|| Mutex::new(None));

/// 关闭路径等待几何落库的上限。超过就不阻塞销毁：快照已在内存队列里，
/// 后台线程继续写，快速重开也优先读内存值，不会读到过期几何。
pub(crate) const CLOSE_GEOMETRY_WAIT: Duration = Duration::from_millis(300);
/// 应用退出等待上限：退出前必须尽力落盘（进程结束后内存队列随之消失）。
pub(crate) const EXIT_GEOMETRY_WAIT: Duration = Duration::from_millis(2_000);

/// 几何持久化队列：主线程只做 O(1) 快照，SQLite 写入交给单飞后台线程。
///
/// 为什么要把两者分开（2026-11-19 关闭专项）：`Db::get_setting / set_setting`
/// 都用**写连接**的同一把 `Mutex<Connection>`。关闭回调在主线程上做同步读写时，
/// 只要正文保存正在写大段内容，原生窗口关闭就会被这把锁拖住；而几何只是
/// 「下次打开放哪」的偏好，不该成为关闭的前置条件。
///
/// 语义保证：
/// - `pending` 永远比数据库新：读取（恢复/最大化判定）优先它；
/// - 写入成功后只在 `revision` 没变时清空 pending——期间有新快照就继续写新的，
///   旧值不会覆盖新值；
/// - 关闭最多等 `CLOSE_GEOMETRY_WAIT`，超时只记 DEFERRED，不丢数据、不阻塞销毁。
#[derive(Default)]
pub(crate) struct GeometryStage {
    /// 待落库的最新快照；None = 已全部持久化。
    pub(crate) pending: Option<WorkspaceGeometry>,
    /// 每次暂存自增；写入线程据此判断「写完后是否又有更新」。
    pub(crate) revision: u64,
    /// 已成功落库到的 revision。
    pub(crate) persisted: u64,
    /// 写入线程是否已启动（只启动一次）。
    pub(crate) writer_started: bool,
    /// 最近一次写入失败原因（关闭路径据此区分「排队中」与「真失败」）。
    pub(crate) last_error: Option<String>,
}

pub(crate) static GEOMETRY_STAGE: LazyLock<(Mutex<GeometryStage>, Condvar)> =
    LazyLock::new(|| (Mutex::new(GeometryStage::default()), Condvar::new()));

pub(crate) fn assert_main_or_workspace(window: &Window) -> AppResult<()> {
    match window.label() {
        MAIN_LABEL | WINDOW_LABEL => Ok(()),
        _ => Err(AppError::Validation(
            "该命令仅限主窗口或工作空间窗口调用".to_string(),
        )),
    }
}

/// 读取几何：走只读连接池，绝不再和正文写入抢写连接锁。
pub(crate) fn read_geometry(db: &Db) -> Option<WorkspaceGeometry> {
    db.with_read(|conn| {
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM application_settings WHERE key = ?1",
                rusqlite::params![SETTING_RECT],
                |row| row.get(0),
            )
            .optional()?;
        Ok(raw)
    })
    .ok()
    .flatten()
    .and_then(|raw| serde_json::from_str(&raw).ok())
}

/// 最新内存快照：比数据库新，恢复/最大化判定优先用它（快速关闭后重开不读旧值）。
pub(crate) fn pending_geometry() -> Option<WorkspaceGeometry> {
    let (lock, _) = &*GEOMETRY_STAGE;
    lock.lock().ok().and_then(|stage| stage.pending)
}

pub(crate) fn geometry_last_error() -> Option<String> {
    let (lock, _) = &*GEOMETRY_STAGE;
    lock.lock().ok().and_then(|stage| stage.last_error.clone())
}

/// 暂存一份快照并唤醒写入线程。返回本次 revision（0 = 锁中毒，未暂存）。
pub(crate) fn stage_geometry(geometry: WorkspaceGeometry) -> u64 {
    let (lock, cv) = &*GEOMETRY_STAGE;
    match lock.lock() {
        Ok(mut stage) => {
            stage.pending = Some(geometry);
            stage.revision = stage.revision.wrapping_add(1);
            let revision = stage.revision;
            cv.notify_all();
            revision
        }
        Err(_) => 0,
    }
}

/// 启动后台写入线程（幂等）。线程只持有 `Arc<Db>`，不碰窗口对象。
pub(crate) fn ensure_geometry_writer(db: Arc<Db>) {
    {
        let (lock, _) = &*GEOMETRY_STAGE;
        match lock.lock() {
            Ok(mut stage) => {
                if stage.writer_started {
                    return;
                }
                stage.writer_started = true;
            }
            Err(_) => return,
        }
    }
    let spawned = std::thread::Builder::new()
        .name("workspace-geometry-writer".to_string())
        .spawn(move || geometry_writer_loop(db));
    if let Err(error) = spawned {
        tracing::warn!("工作台几何写入线程启动失败：{error}");
        if let Ok(mut stage) = GEOMETRY_STAGE.0.lock() {
            stage.writer_started = false;
        }
    }
}

/// 单飞写入循环：始终写「当前最新」快照，成功后才在 revision 未变时清空。
pub(crate) fn geometry_writer_loop(db: Arc<Db>) {
    loop {
        let (revision, geometry) = {
            let (lock, cv) = &*GEOMETRY_STAGE;
            let Ok(mut stage) = lock.lock() else {
                return;
            };
            while stage.pending.is_none() {
                stage = match cv.wait(stage) {
                    Ok(next) => next,
                    Err(_) => return,
                };
            }
            (stage.revision, stage.pending)
        };
        let Some(geometry) = geometry else {
            continue;
        };
        let payload = match serde_json::to_value(geometry) {
            Ok(value) => value,
            Err(error) => {
                tracing::warn!("序列化工作空间窗口几何失败：{error}");
                record_geometry_failure(Some(error.to_string()));
                // 序列化失败不可能靠重试恢复：清空 pending，避免后台线程空转
                // （不清的话 while 循环会拿着同一个坏值反复失败、占满一个核）。
                let (lock, cv) = &*GEOMETRY_STAGE;
                if let Ok(mut stage) = lock.lock() {
                    if stage.revision == revision {
                        stage.pending = None;
                    }
                    cv.notify_all();
                }
                continue;
            }
        };
        match db.set_setting(SETTING_RECT, payload) {
            Ok(()) => {
                let (lock, cv) = &*GEOMETRY_STAGE;
                if let Ok(mut stage) = lock.lock() {
                    stage.persisted = stage.persisted.max(revision);
                    stage.last_error = None;
                    // 期间有新快照就保留，让循环继续写新值。
                    if stage.revision == revision {
                        stage.pending = None;
                    }
                    cv.notify_all();
                }
            }
            Err(error) => {
                let message = error.to_string();
                tracing::warn!("保存工作空间窗口几何失败：{message}");
                record_geometry_failure(Some(message));
                // 失败退避：数据库可能长时间被占用，避免高频空转。
                std::thread::sleep(Duration::from_millis(500));
            }
        }
    }
}

/// 记录失败原因；`pending` 原样保留，下一次暂存或退出兜底会重试，不丢数据。
pub(crate) fn record_geometry_failure(message: Option<String>) {
    let (lock, cv) = &*GEOMETRY_STAGE;
    if let Ok(mut stage) = lock.lock() {
        stage.last_error = message;
        cv.notify_all();
    }
}

/// 等待队列清空（关闭 = 短等待；退出 = 长等待）。返回是否已全部落库。
pub(crate) fn wait_geometry_drain(timeout: Duration) -> bool {
    let (lock, cv) = &*GEOMETRY_STAGE;
    let Ok(stage) = lock.lock() else {
        return false;
    };
    let mut stage = stage;
    let deadline = Instant::now() + timeout;
    while stage.pending.is_some() {
        let now = Instant::now();
        if now >= deadline {
            return false;
        }
        stage = match cv.wait_timeout(stage, deadline - now) {
            Ok((next, _)) => next,
            Err(_) => return false,
        };
    }
    true
}

/// 解析「此刻应该落库的几何」：只做 Win32 查询与内存判断，**不碰数据库写锁**。
/// - 最大化：保留最近一次正常矩形，只更新标记（没有历史值时退化为当前值）；
/// - 普通态：完全屏外的位置不落库（与主窗口同口径），避免下次打开找不到窗口。
pub(crate) fn resolve_geometry_snapshot(
    app: &AppHandle,
    win: &WebviewWindow,
) -> Option<WorkspaceGeometry> {
    let current = geometry_from_window(win)?;
    if current.maximized {
        let mut saved = pending_geometry()
            .or_else(|| app.try_state::<Arc<Db>>().and_then(|db| read_geometry(&db)))
            .unwrap_or(current);
        saved.maximized = true;
        return Some(saved);
    }
    let monitors: Vec<(i32, i32, u32, u32)> = app
        .available_monitors()
        .map(|list| {
            list.iter()
                .map(|m| {
                    (
                        m.position().x,
                        m.position().y,
                        m.size().width,
                        m.size().height,
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    if !monitors.is_empty() && !is_rect_mostly_visible(&current.to_window_rect(), &monitors) {
        return None;
    }
    Some(current)
}

/// 选择恢复目标：优先与保存矩形交集最大的显示器；完全不可见时回落到主显示器，
/// 再退到任意显示器。返回工作区与显示器物理边界（用于可见性判定）。
pub(crate) fn pick_restore_area(
    app: &AppHandle,
    rect: &WorkspaceGeometry,
) -> Option<(WorkArea, Vec<(i32, i32, u32, u32)>)> {
    let monitors = app.available_monitors().ok().unwrap_or_default();
    if monitors.is_empty() {
        return None;
    }
    let bounds: Vec<(i32, i32, u32, u32)> = monitors
        .iter()
        .map(|m| {
            (
                m.position().x,
                m.position().y,
                m.size().width,
                m.size().height,
            )
        })
        .collect();
    let mostly_visible = is_rect_mostly_visible(&rect.to_window_rect(), &bounds);
    let target = if mostly_visible {
        monitors
            .iter()
            .max_by(|a, b| {
                visible_area(rect, a)
                    .partial_cmp(&visible_area(rect, b))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .cloned()
    } else {
        app.primary_monitor().ok().flatten()
    };
    let target = target.or_else(|| monitors.into_iter().next())?;
    Some((WorkArea::from_monitor(&target), bounds))
}

pub(crate) fn visible_area(rect: &WorkspaceGeometry, monitor: &tauri::Monitor) -> f64 {
    let m = monitor.size();
    let p = monitor.position();
    let ix0 = rect.x.max(p.x);
    let iy0 = rect.y.max(p.y);
    let ix1 = (rect.x + rect.w as i32).min(p.x + m.width as i32);
    let iy1 = (rect.y + rect.h as i32).min(p.y + m.height as i32);
    ((ix1 - ix0).max(0) as f64) * ((iy1 - iy0).max(0) as f64)
}

/// 把保存几何收敛进工作区：尺寸不超过工作区（留边），位置不越界。
///
/// `area` 与 `rect` 是**物理像素**，最小尺寸是 DIP：必须先用 `scale` 把最小尺寸
/// 换算成物理像素再比较，否则 125%/150% 缩放下窗口会被恢复到小于最小尺寸
/// （历史缺陷：880 DIP 的最小值套在物理矩形上，实际只等于 704 DIP@125%）。
pub(crate) fn clamp_into_area(
    area: WorkArea,
    rect: WorkspaceGeometry,
    scale: f64,
) -> (PhysicalSize<u32>, PhysicalPosition<i32>) {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let plan = window_layout::plan_for_area(Some((
        area.width as f64 / scale,
        area.height as f64 / scale,
    )));
    let margin = (window_layout::WORK_AREA_MARGIN * scale).round() as i32;
    // 工作台宽度 960 是产品级硬下限：恢复几何时也不能把保存的窄窗口带回来。
    let hard_min_w =
        ((plan.min.width.max(window_layout::WORKBENCH_MIN_WIDTH) * scale).round() as i32).max(1);
    let max_w = (area.width - margin * 2).max(1).max(hard_min_w);
    let max_h = (area.height - margin * 2).max(1);
    let min_w = hard_min_w.min(max_w);
    let min_h = ((plan.min.height * scale).round() as i32).min(max_h);
    let w = (rect.w as i32).clamp(min_w.max(1), max_w);
    let h = (rect.h as i32).clamp(min_h.max(1), max_h);
    let max_x = area.x + (area.width - w).max(0);
    let max_y = area.y + (area.height - h).max(0);
    let x = rect.x.clamp(area.x, max_x);
    let y = rect.y.clamp(area.y, max_y);
    (
        PhysicalSize::new(w as u32, h as u32),
        PhysicalPosition::new(x, y),
    )
}

pub(crate) fn restore_geometry(app: &AppHandle, win: &WebviewWindow, db: &Db) {
    let scale = win.scale_factor().unwrap_or(1.0);
    // 快速关闭后重开：内存快照可能还没落库，优先它才不读到过期几何。
    let Some(saved) = pending_geometry().or_else(|| read_geometry(db)) else {
        // 首次打开：按**当前显示器工作区**给出默认尺寸（DIP），再居中。
        // 旧实现按物理像素写 1180×760：125% 缩放下实际是 944×608 DIP，
        // 首次打开就低于最小尺寸，窗口被系统钳制后位置还会偏离中心。
        let plan = window_layout::plan_for_window(win);
        let width = plan.default.width.max(window_layout::WORKBENCH_MIN_WIDTH);
        if let Err(error) = win.set_size(tauri::LogicalSize::new(width, plan.default.height)) {
            tracing::warn!("首次打开设置工作台默认尺寸失败: {error}");
        }
        let _ = win.center();
        return;
    };
    let Some((area, bounds)) = pick_restore_area(app, &saved) else {
        return;
    };
    // 保存值在双屏切换/缩放下可能部分越界：仍收敛到目标工作区。
    let mostly_visible = is_rect_mostly_visible(&saved.to_window_rect(), &bounds);
    let target = if mostly_visible {
        saved
    } else {
        // 完全屏外：保持尺寸但放到主屏工作区左上角（不把窗口丢到用户找不到的位置）。
        let margin = (window_layout::WORK_AREA_MARGIN * scale).round() as i32;
        WorkspaceGeometry {
            x: area.x + margin,
            y: area.y + margin,
            w: saved.w,
            h: saved.h,
            maximized: saved.maximized,
        }
    };
    let (size, position) = clamp_into_area(area, target, scale);
    if let Err(error) = win.set_size(size) {
        tracing::warn!("恢复工作空间窗口尺寸失败: {error}");
    }
    if let Err(error) = win.set_position(position) {
        tracing::warn!("恢复工作空间窗口位置失败: {error}");
    }
    // 最大化不在隐藏窗口上直接调用：见 `STARTUP_MAXIMIZE` 的注释。
    // 兑现点在 `reveal_workbench`（窗口 show 之后）。
    STARTUP_MAXIMIZE.store(saved.maximized, Ordering::SeqCst);
}

pub(crate) fn geometry_from_window(win: &WebviewWindow) -> Option<WorkspaceGeometry> {
    let position = win.outer_position().ok()?;
    let size = win.inner_size().ok()?;
    if size.width == 0 || size.height == 0 {
        return None;
    }
    Some(WorkspaceGeometry {
        x: position.x,
        y: position.y,
        w: size.width,
        h: size.height,
        maximized: win.is_maximized().unwrap_or(false),
    })
}

/// 保存几何：最大化时只更新标记，不覆盖正常矩形；`force=false` 按 500ms 节流，
/// 避免拖动/缩放期间每一帧都写库。
pub(crate) fn save_geometry(app: &AppHandle, win: &WebviewWindow, force: bool) {
    if !force {
        let Ok(mut last) = LAST_GEOMETRY_SAVE.lock() else {
            return;
        };
        let now = Instant::now();
        if last
            .map(|t| now.duration_since(t) < SAVE_THROTTLE)
            .unwrap_or(false)
        {
            return;
        }
        *last = Some(now);
    }
    let Some(db) = app.try_state::<Arc<Db>>() else {
        return;
    };
    let Some(geometry) = resolve_geometry_snapshot(app, win) else {
        return;
    };
    ensure_geometry_writer(db.inner().clone());
    let _ = stage_geometry(geometry);
}

/// 工作台窗口外轮廓：普通态按当前预设半径（Win32 区域 + CSS 弧同源），
/// 最大化取直角——最大化窗口必须铺满显示器工作区，圆角会在屏幕边缘留缝隙。
/// 参数没变时直接返回，避免尺寸拖动中逐帧重建设置区域。
pub(crate) fn sync_workbench_frame(win: &WebviewWindow) -> bool {
    // 最小化期间窗口外框是任务栏图标盒大小（实测约 161×23 物理像素），Resized 会带
    // 这个尺寸进来：此时写区域会把整窗裁成图标大小，并把该尺寸存成指纹。还原时若
    // 没再收到尺寸事件（Win+D 还原、外部 ShowWindow(SW_RESTORE) 等只改系统状态、
    // 不经 tao 标志的路径），窗口就一直停在这个几乎不可见的小区域上——「隐藏之后
    // 打开整窗透明」。最小化不是形状变化：保持上一次正常区域，等还原后的 Resized 重算。
    if win.is_minimized().unwrap_or(false) {
        return false;
    }
    let maximized = win.is_maximized().unwrap_or(false);
    let radius = effective_workbench_radius(workbench_radius(), maximized);
    let corner = workbench_corner();
    let size = win.outer_size().unwrap_or(PhysicalSize {
        width: 0,
        height: 0,
    });
    let scale = win.scale_factor().unwrap_or(1.0);
    let key = frame_key_with_corner(radius, corner, size.width, size.height, scale, maximized);
    if WORKBENCH_FRAME_KEY.load(Ordering::Relaxed) == key {
        return true;
    }
    // 最大化时半径归零，指数无意义；非最大化时按前端确认过的曲线指数裁剪。
    let applied = if maximized {
        crate::window_shape::apply_with_radius(win, radius)
    } else {
        crate::window_shape::apply_with_corner_profile(win, radius, corner)
    };
    // 失败时清掉指纹：下次事件（尺寸/DPI/显示）必须重试，不能停在旧区域
    WORKBENCH_FRAME_KEY.store(if applied { key } else { 0 }, Ordering::Relaxed);
    applied
}
