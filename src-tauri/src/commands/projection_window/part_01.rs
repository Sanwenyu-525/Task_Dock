use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectionWindowMode {
    Normal,
    Maximized,
    Fullscreen,
}

impl ProjectionWindowMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Maximized => "maximized",
            Self::Fullscreen => "fullscreen",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProjectionType {
    Mirror,
    Virtual,
}

/// 物理像素矩形（绝对屏幕坐标）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub width: i32,
    pub height: i32,
}

impl WindowRect {
    pub fn from_ltrb(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
            width: (right - left).max(0),
            height: (bottom - top).max(0),
        }
    }

    pub fn from_xywh(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + width,
            bottom: y + height,
            width,
            height,
        }
    }
}

/// 窗口所在显示器的快照（物理像素）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonitorInfo {
    /// `\\.\DISPLAY1` 之类的设备名；不可用时为空串。
    pub id: String,
    /// 显示器完整区域（全屏判断用）。
    pub monitor: WindowRect,
    /// 工作区（已排除任务栏）。
    pub work: WindowRect,
    /// 窗口 DPI（96 的倍数即默认缩放）。
    pub dpi: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProjectionWindowBinding {
    pub session_id: String,
    pub scrcpy_hwnd: isize,
    pub toolbar_hwnd: isize,
    pub monitor_id: String,
    pub dpi: u32,
    pub mode: ProjectionWindowMode,
    pub toolbar_locked: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum ProjectionWindowError {
    #[error("会话不存在或已结束")]
    SessionMissing,
    #[error("未找到 scrcpy 窗口")]
    WindowNotFound,
    #[error("窗口无效：{0}")]
    InvalidWindow(String),
    #[error("控制栏窗口创建失败：{0}")]
    ToolbarUnavailable(String),
    #[error("当前平台不支持投屏窗口伴随系统")]
    Unsupported,
}

impl From<ProjectionWindowError> for AppError {
    fn from(value: ProjectionWindowError) -> Self {
        match value {
            ProjectionWindowError::SessionMissing => {
                AppError::NotFound("会话不存在或已结束".into())
            }
            ProjectionWindowError::WindowNotFound => {
                AppError::NotFound("未找到 scrcpy 窗口".into())
            }
            ProjectionWindowError::InvalidWindow(message) => AppError::Conflict(message),
            ProjectionWindowError::ToolbarUnavailable(message) => {
                AppError::Unavailable(format!("投屏控制栏不可用：{message}"))
            }
            ProjectionWindowError::Unsupported => {
                AppError::Unavailable("当前平台不支持投屏窗口伴随系统".into())
            }
        }
    }
}

/// 统一窗口标题：不出现 "Task Dock"、serial、PID、IP 或 session id。
pub fn build_projection_window_title(
    device_name: &str,
    projection_type: ProjectionType,
    app_name: Option<&str>,
) -> String {
    let device = device_name.trim();
    let device = if device.is_empty() { "Android" } else { device };
    match projection_type {
        ProjectionType::Mirror => format!("TaskDock · {device} · 屏幕镜像"),
        ProjectionType::Virtual => {
            let app = app_name.map(str::trim).filter(|name| !name.is_empty());
            format!("TaskDock · {device} · {}", app.unwrap_or("独立虚拟屏"))
        }
    }
}

pub struct BindingState {
    binding: ProjectionWindowBinding,
    watcher_stop: Option<Arc<AtomicBool>>,
    expanded: bool,
    /// 挂载时捕获的视频真实尺寸（物理 px，取自 scrcpy 初始 ClientRect 纵横比）。
    video_size: Option<(f64, f64)>,
    /// 控制栏是否已挂载为 scrcpy 子窗口。
    attached: bool,
    /// 最近一次下发给前端的布局模式。
    layout_mode: Option<&'static str>,
    /// 布局去抖缓存：只在外框/子矩形真正变化时才发 Win32 调用。
    layout_cache: LayoutCache,
}

/// 布局循环的去抖状态（物理 px）。
#[derive(Default, Clone, Copy)]
pub struct LayoutCache {
    /// 最近观察到的 scrcpy 外框尺寸。
    last_outer: (i32, i32),
    /// 我们最近一次主动吸附的目标外框（用于区分「自己改的」与「scrcpy 旋转自适配」）。
    pub(crate) expected_outer: Option<(i32, i32)>,
    /// 最近应用到导航子窗口的矩形。
    pub(crate) last_child: Option<(i32, i32, i32, i32)>,
}

impl LayoutCache {
    pub(crate) fn outer_changed(&mut self, outer: (i32, i32)) -> bool {
        if self.last_outer == outer {
            return false;
        }
        self.last_outer = outer;
        true
    }
}

/// Session → scrcpy HWND / 导航子窗口 HWND 的唯一映射。
///
/// Key 必须是 session_id：不能用 device_name / active_device / last_session，
/// 否则两个投屏窗口会串台。
pub struct ProjectionWindowRegistry {
    pub(crate) map: Mutex<HashMap<String, BindingState>>,
}

impl ProjectionWindowRegistry {
    pub fn register(
        &self,
        session_id: &str,
        scrcpy_hwnd: isize,
    ) -> Result<(), ProjectionWindowError> {
        if scrcpy_hwnd == 0 {
            return Err(ProjectionWindowError::InvalidWindow(
                "scrcpy 窗口句柄为空".into(),
            ));
        }
        let monitor = get_window_monitor(scrcpy_hwnd)?;
        let mode = detect_projection_window_mode(scrcpy_hwnd);
        let mut map = self.map.lock().expect("projection registry");
        if let Some(state) = map.get_mut(session_id) {
            // 已绑定：只刷新窗口与显示器快照，绝不重建第二个 Toolbar。
            state.binding.scrcpy_hwnd = scrcpy_hwnd;
            state.binding.monitor_id = monitor.id;
            state.binding.dpi = monitor.dpi;
            state.binding.mode = mode;
            return Ok(());
        }
        map.insert(
            session_id.to_string(),
            BindingState {
                binding: ProjectionWindowBinding {
                    session_id: session_id.to_string(),
                    scrcpy_hwnd,
                    toolbar_hwnd: 0,
                    monitor_id: monitor.id,
                    dpi: monitor.dpi,
                    mode,
                    toolbar_locked: false,
                },
                watcher_stop: None,
                expanded: false,
                video_size: None,
                attached: false,
                layout_mode: None,
                layout_cache: LayoutCache::default(),
            },
        );
        Ok(())
    }

    /// 测试与 attach 失败降级时使用：不触碰 Win32，只登记绑定。
    #[cfg(test)]
    pub(crate) fn insert_binding(&self, binding: ProjectionWindowBinding) {
        let mut map = self.map.lock().expect("projection registry");
        map.insert(
            binding.session_id.clone(),
            BindingState {
                binding,
                watcher_stop: None,
                expanded: false,
                video_size: None,
                attached: false,
                layout_mode: None,
                layout_cache: LayoutCache::default(),
            },
        );
    }

    pub fn get(&self, session_id: &str) -> Option<ProjectionWindowBinding> {
        self.map
            .lock()
            .expect("projection registry")
            .get(session_id)
            .map(|state| state.binding.clone())
    }

    pub fn remove(&self, session_id: &str) {
        let removed = self
            .map
            .lock()
            .expect("projection registry")
            .remove(session_id);
        if let Some(state) = removed {
            if let Some(stop) = state.watcher_stop {
                stop.store(true, Ordering::Relaxed);
            }
        }
    }

    pub fn toolbar_hwnd(&self, session_id: &str) -> Option<isize> {
        self.get(session_id)
            .map(|binding| binding.toolbar_hwnd)
            .filter(|hwnd| *hwnd != 0)
    }

    pub fn scrcpy_hwnd(&self, session_id: &str) -> Option<isize> {
        self.get(session_id)
            .map(|binding| binding.scrcpy_hwnd)
            .filter(|hwnd| *hwnd != 0)
    }

    pub fn update_mode(&self, session_id: &str, mode: ProjectionWindowMode) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.binding.mode = mode;
        }
    }

    pub fn set_toolbar_hwnd(&self, session_id: &str, hwnd: isize) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.binding.toolbar_hwnd = hwnd;
        }
    }

    pub fn set_scrcpy_hwnd(&self, session_id: &str, hwnd: isize) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.binding.scrcpy_hwnd = hwnd;
        }
    }

    pub fn set_monitor(&self, session_id: &str, monitor: &MonitorInfo) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.binding.monitor_id = monitor.id.clone();
            state.binding.dpi = monitor.dpi;
        }
    }

    pub fn set_locked(&self, session_id: &str, locked: bool) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.binding.toolbar_locked = locked;
        }
    }

    pub fn locked(&self, session_id: &str) -> Option<bool> {
        self.get(session_id).map(|binding| binding.toolbar_locked)
    }

    pub fn set_expanded(&self, session_id: &str, expanded: bool) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.expanded = expanded;
        }
    }

    pub fn expanded(&self, session_id: &str) -> Option<bool> {
        self.map
            .lock()
            .expect("projection registry")
            .get(session_id)
            .map(|state| state.expanded)
    }

    /// 停掉 watcher 并登记停止标志；返回旧标志供调用方复核。
    fn replace_watcher_stop(
        &self,
        session_id: &str,
        stop: Arc<AtomicBool>,
    ) -> Option<Arc<AtomicBool>> {
        self.map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
            .and_then(|state| state.watcher_stop.replace(stop))
    }

    fn clear_watcher(&self, session_id: &str) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.watcher_stop = None;
        }
    }

    /// 一个 Session 只拥有一个 Toolbar：清理后返回是否确实移除过。
    pub fn cleanup(&self, session_id: &str) -> bool {
        let removed = self
            .map
            .lock()
            .expect("projection registry")
            .remove(session_id);
        let Some(state) = removed else {
            return false;
        };
        if let Some(stop) = state.watcher_stop {
            stop.store(true, Ordering::Relaxed);
        }
        if state.binding.toolbar_hwnd != 0 {
            close_toolbar_window(session_id);
        }
        true
    }

    pub fn session_ids(&self) -> Vec<String> {
        self.map
            .lock()
            .expect("projection registry")
            .keys()
            .cloned()
            .collect()
    }

    // ── 一体化布局状态 ────────────────────────────────────────

    pub fn set_video_size(&self, session_id: &str, size: (f64, f64)) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.video_size = Some(size);
        }
    }

    pub fn video_size(&self, session_id: &str) -> Option<(f64, f64)> {
        self.map
            .lock()
            .expect("projection registry")
            .get(session_id)
            .and_then(|state| state.video_size)
    }

    pub fn set_attached(&self, session_id: &str, attached: bool) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.attached = attached;
        }
    }

    pub fn is_attached(&self, session_id: &str) -> bool {
        self.map
            .lock()
            .expect("projection registry")
            .get(session_id)
            .map(|state| state.attached)
            .unwrap_or(false)
    }

    pub fn set_layout_mode(&self, session_id: &str, mode: &'static str) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.layout_mode = Some(mode);
        }
    }

    pub fn layout_mode(&self, session_id: &str) -> Option<&'static str> {
        self.map
            .lock()
            .expect("projection registry")
            .get(session_id)
            .and_then(|state| state.layout_mode)
    }

    /// 按窗口句柄反查 session_id（HWND → Session，用于窗口级动作归属校验）。
    pub fn resolve_session_by_hwnd(&self, hwnd: isize) -> Option<String> {
        let map = self.map.lock().expect("projection registry");
        map.iter()
            .find(|(_, state)| {
                state.binding.scrcpy_hwnd == hwnd || state.binding.toolbar_hwnd == hwnd
            })
            .map(|(id, _)| id.clone())
    }

    /// 读取布局去抖缓存（拷贝语义，避免在锁内做 Win32 调用）。
    pub fn layout_cache(&self, session_id: &str) -> LayoutCache {
        self.map
            .lock()
            .expect("projection registry")
            .get(session_id)
            .map(|state| state.layout_cache)
            .unwrap_or_default()
    }

    pub fn set_layout_cache(&self, session_id: &str, cache: LayoutCache) {
        if let Some(state) = self
            .map
            .lock()
            .expect("projection registry")
            .get_mut(session_id)
        {
            state.layout_cache = cache;
        }
    }
}

pub fn registry() -> &'static ProjectionWindowRegistry {
    static REGISTRY: OnceLock<ProjectionWindowRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| ProjectionWindowRegistry {
        map: Mutex::new(HashMap::new()),
    })
}

pub fn app_handle() -> Option<AppHandle> {
    APP.get().cloned()
}

/// 启动时登记 AppHandle（必须在任何 vd_start 之前调用）。
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

pub fn toolbar_label(session_id: &str) -> String {
    format!("vd-toolbar-{session_id}")
}

/// 窗口 URL 不携带查询参数：session_id 从窗口 label（`vd-toolbar-<id>`）读取，
/// 避免 `WebviewUrl::App(PathBuf)` 对 `?query` 的路径语义差异。
pub fn toolbar_url() -> &'static str {
    "toolbar.html"
}

/// `vd_start` 成功后调用：等 scrcpy 窗口真正就绪，再登记绑定、创建控制栏并启动 watcher。
/// 整个过程在后台线程执行，绝不阻塞 IPC 返回。同一 Session 只允许一个在途 attach。
pub fn spawn_attach(app: AppHandle, session_id: String) {
    // 记录 AppHandle：watcher / 清理线程只通过它访问 Tauri 窗口。
    init(&app);
    static IN_FLIGHT: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let in_flight = IN_FLIGHT.get_or_init(|| Mutex::new(HashSet::new()));
    {
        let Ok(mut guard) = in_flight.lock() else {
            return;
        };
        if !guard.insert(session_id.clone()) {
            return;
        }
    }
    let id = session_id.clone();
    let spawned = std::thread::Builder::new()
        .name(format!("vd-toolbar-attach-{}", short_id(&session_id)))
        .spawn(move || {
            attach_worker(app, id.clone());
            if let Ok(mut guard) = in_flight.lock() {
                guard.remove(&id);
            }
        });
    if spawned.is_err() {
        if let Ok(mut guard) = in_flight.lock() {
            guard.remove(&session_id);
        }
        mark_toolbar_unavailable(&session_id, "控制栏绑定线程创建失败");
    }
}

pub fn short_id(session_id: &str) -> String {
    session_id.chars().take(8).collect()
}

pub fn attach_worker(app: AppHandle, session_id: String) {
    let deadline = Instant::now() + WINDOW_WAIT_TIMEOUT;
    let hwnd = loop {
        if Instant::now() >= deadline {
            mark_toolbar_unavailable(&session_id, "未在 20 秒内找到 scrcpy 窗口，控制栏未创建");
            return;
        }
        let session = match process::manager().session(&session_id) {
            Ok(session) => session,
            // 会话已被移除/结束：不需要控制栏，也不留下任何窗口。
            Err(_) => return,
        };
        if !matches!(session.status.as_str(), "starting" | "running") {
            return;
        }
        if session.status == "running" {
            if let Ok(found) = find_scrcpy_window(&session_id) {
                break found;
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    };

    if !validate_scrcpy_window(&session_id, hwnd) {
        mark_toolbar_unavailable(&session_id, "scrcpy 窗口校验失败，控制栏未创建");
        return;
    }
    if let Err(error) = registry().register(&session_id, hwnd) {
        mark_toolbar_unavailable(&session_id, &format!("登记投屏窗口失败：{error}"));
        return;
    }

    // 品牌化：标题、图标与 AUMID。失败只降低品牌完整度，不阻断投屏。
    if let Ok(session) = process::manager().session(&session_id) {
        if let Err(error) = apply_projection_window_identity(hwnd, &session) {
            tracing::warn!(session = %short_id(&session_id), "投屏窗口品牌化失败: {error}");
            process::manager().append_warning(
                &session_id,
                "投屏窗口品牌化未完全生效（标题/图标可能仍显示 scrcpy）",
            );
        }
    }

    let toolbar_hwnd = match create_toolbar_on_main(&app, &session_id) {
        Ok(hwnd) => hwnd,
        Err(error) => {
            // 降级：scrcpy 继续可用，但 Session 明确标记控制栏不可用。
            mark_toolbar_unavailable(&session_id, &error.to_string());
            return;
        }
    };
    registry().set_toolbar_hwnd(&session_id, toolbar_hwnd);

    // 一体化第一步：捕获视频真实尺寸。此刻 scrcpy 窗口还未被我们扩展，
    // ClientRect 纵横比 == 视频纵横比（scrcpy 初始把窗口精确适配到视频）。
    let Some((client_w, client_h)) = win::client_size(hwnd) else {
        close_toolbar_window(&session_id);
        mark_toolbar_unavailable(&session_id, "无法读取投屏窗口客户区，控制栏未创建");
        return;
    };
    registry().set_video_size(&session_id, (client_w as f64, client_h as f64));

    // 一体化第二步：控制栏挂载为 scrcpy 子窗口（WS_CHILD + SetParent）。
    // 从此控制栏与视频共享同一个顶层窗口的层级/遮挡/最小化/生命周期。
    if let Err(error) = win::attach_as_child(toolbar_hwnd, hwnd) {
        close_toolbar_window(&session_id);
        mark_toolbar_unavailable(&session_id, &error.to_string());
        return;
    }
    registry().set_attached(&session_id, true);

    // 一体化第三步：首次布局（扩展窗口宽度给导航列 + 定位子窗口 + 显示）。
    if let Err(error) = update_projection_layout(&session_id) {
        registry().set_attached(&session_id, false);
        win::detach_child(toolbar_hwnd);
        close_toolbar_window(&session_id);
        mark_toolbar_unavailable(&session_id, &error.to_string());
        return;
    }
    start_projection_window_watcher(&session_id);
    process::manager().set_toolbar_state(&session_id, "ready");

    // scrcpy 可能在窗口出现后再次设置自己的图标：800ms 后幂等重放一次（有界，不轮询）。
    std::thread::sleep(Duration::from_millis(800));
    if validate_scrcpy_window(&session_id, hwnd) {
        let _ = set_projection_window_icon(hwnd);
        let _ = set_projection_app_user_model_id(hwnd, &session_id);
    }
}

pub fn mark_toolbar_unavailable(session_id: &str, reason: &str) {
    tracing::warn!(session = %short_id(session_id), reason, "投屏控制栏不可用（降级为普通 scrcpy 窗口）");
    process::manager().set_toolbar_state(session_id, "unavailable");
    process::manager().append_warning(
        session_id,
        "投屏控制栏未能创建；仍可使用 scrcpy 窗口与其快捷键",
    );
}

/// SessionManager 生命周期钩子：会话结束/移除时由 process 子模块调用。
pub fn on_session_ended(session_id: &str) {
    registry().cleanup(session_id);
}

/// 应用退出：停止全部 watcher 并销毁控制栏（不触碰用户手动启动的 scrcpy）。
pub fn shutdown_all() {
    for session_id in registry().session_ids() {
        registry().cleanup(&session_id);
    }
}

pub fn create_toolbar_on_main(
    app: &AppHandle,
    session_id: &str,
) -> Result<isize, ProjectionWindowError> {
    let label = toolbar_label(session_id);
    if let Some(existing) = app.get_webview_window(&label) {
        if let Ok(hwnd) = existing.hwnd() {
            return Ok(hwnd.0 as isize);
        }
    }
    let (tx, rx) = std::sync::mpsc::channel::<Result<isize, String>>();
    let app_for_main = app.clone();
    let label_for_main = label.clone();
    app.run_on_main_thread(move || {
        let result = (|| -> Result<isize, String> {
            if let Some(existing) = app_for_main.get_webview_window(&label_for_main) {
                let hwnd = existing
                    .hwnd()
                    .map_err(|error| format!("读取已有控制栏句柄失败：{error}"))?;
                return Ok(hwnd.0 as isize);
            }
            let window = tauri::WebviewWindowBuilder::new(
                &app_for_main,
                &label_for_main,
                tauri::WebviewUrl::App(toolbar_url().into()),
            )
            .title("TaskDock · 投屏控制栏")
            // 初始尺寸 = 导航列 + Tooltip 溢出区（挂载后由布局精确设定）。
            .inner_size(
                super::super::projection_layout::NAV_COLUMN_LOGICAL
                    + super::super::projection_layout::TOOLTIP_PAD_LOGICAL,
                320.0,
            )
            .decorations(false)
            .transparent(true)
            .shadow(false)
            // 一体化架构：控制栏是 scrcpy 窗口的 WS_CHILD，**禁止**独立置顶
            // （HWND_TOPMOST 会让导航栏在其他窗口遮挡投屏时仍然浮在上面 = P0#2）。
            .skip_taskbar(true)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .closable(false)
            .focused(false)
            .visible(false)
            .build()
            .map_err(|error| format!("创建控制栏窗口失败：{error}"))?;
            // 不抢焦点：tao 窗口状态机会在 show/set_size 时保留该标志。
            let _ = window.set_focusable(false);
            let hwnd = window
                .hwnd()
                .map_err(|error| format!("读取控制栏句柄失败：{error}"))?;
            Ok(hwnd.0 as isize)
        })();
        let _ = tx.send(result);
    })
    .map_err(|error| ProjectionWindowError::ToolbarUnavailable(error.to_string()))?;
    rx.recv_timeout(Duration::from_secs(10))
        .map_err(|_| ProjectionWindowError::ToolbarUnavailable("创建控制栏窗口超时".into()))?
        .map_err(ProjectionWindowError::ToolbarUnavailable)
}

pub fn close_toolbar_window(session_id: &str) {
    let Some(app) = app_handle() else {
        return;
    };
    let label = toolbar_label(session_id);
    let app_for_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = app_for_main.get_webview_window(&label) {
            // destroy 绕过 CloseRequested：Session 结束时必须真正销毁，绝不残留控制栏。
            let _ = window.destroy();
        }
    });
}

/// 彻底清理一个 Session 的控制栏（幂等）。关闭 Session 时必须走到这里，
/// 不能使用 taskkill / killAllScrcpy 之类的全局杀进程方式。
pub fn destroy_toolbar(session_id: &str) -> bool {
    let removed = registry().cleanup(session_id);
    process::manager().set_toolbar_state(session_id, "closed");
    removed
}

/// 停止 watcher 并隐藏控制栏；不关闭 scrcpy，也不销毁窗口（可再次 attach）。
pub fn detach_toolbar(session_id: &str) -> bool {
    if let Some(binding) = registry().get(session_id) {
        if let Some(stop) =
            registry().replace_watcher_stop(session_id, Arc::new(AtomicBool::new(true)))
        {
            stop.store(true, Ordering::Relaxed);
        }
        if binding.toolbar_hwnd != 0 {
            win::set_visible(binding.toolbar_hwnd, false);
        }
        return true;
    }
    false
}

pub fn show_projection_toolbar(session_id: &str) {
    if let Some(binding) = registry().get(session_id) {
        if binding.toolbar_hwnd != 0 {
            win::set_visible(binding.toolbar_hwnd, true);
        }
    }
}

pub fn hide_projection_toolbar(session_id: &str) {
    if let Some(binding) = registry().get(session_id) {
        if binding.toolbar_hwnd != 0 {
            win::set_visible(binding.toolbar_hwnd, false);
        }
    }
}

/// 点击控制栏后恢复 scrcpy 焦点：控件本身 NOACTIVATE，执行命令后把输入焦点还给手机画面。
pub fn restore_projection_focus(session_id: &str) -> Result<(), String> {
    process::manager()
        .focus(session_id)
        .map(|_| ())
        .map_err(|error| error.user_message())
}

/// `vd_stop` 的统一收尾：**先销毁控制栏子窗口，再停 scrcpy**。
///
/// 顺序不能反：控制栏已挂载为 scrcpy 窗口的 `WS_CHILD`，父窗口销毁时系统会
/// 连带销毁跨进程子窗口——必须先在自己手里 destroy 子窗口，再让 scrcpy 退出。
pub fn close_projection_session(session_id: &str) -> AppResult<bool> {
    destroy_toolbar(session_id);
    let stopped = process::manager().stop(session_id)?;
    Ok(stopped)
}

/// 建立（或重建）本 Session 的布局跟随线程。只监听一个会话，状态不变不写窗口。
pub fn start_projection_window_watcher(session_id: &str) {
    let stop = Arc::new(AtomicBool::new(false));
    if let Some(previous) = registry().replace_watcher_stop(session_id, Arc::clone(&stop)) {
        previous.store(true, Ordering::Relaxed);
    }
    let id = session_id.to_string();
    let spawned = std::thread::Builder::new()
        .name(format!("vd-toolbar-watch-{}", short_id(session_id)))
        .spawn(move || projection_layout_loop(id, stop));
    if spawned.is_err() {
        registry().clear_watcher(session_id);
        mark_toolbar_unavailable(session_id, "投屏布局跟随线程创建失败");
    }
}

/// 布局循环：一体化架构下控制栏是 scrcpy 的子窗口，循环只负责
/// 「视频尺寸跟踪 → 模式判定 → 窗口吸附 → 子窗口定位 → 模式广播」。
/// 不再存在独立顶层窗口的置顶/外置定位/全屏自动隐藏逻辑。
pub fn projection_layout_loop(session_id: String, stop: Arc<AtomicBool>) {
    while !stop.load(Ordering::Relaxed) {
        let Some(binding) = registry().get(&session_id) else {
            break;
        };
        let Ok(session) = process::manager().session(&session_id) else {
            break;
        };
        if !matches!(session.status.as_str(), "starting" | "running" | "stopping") {
            break;
        }
        if binding.toolbar_hwnd == 0 || !registry().is_attached(&session_id) {
            std::thread::sleep(Duration::from_millis(200));
            continue;
        }

        if !win::is_valid_window(binding.scrcpy_hwnd)
            || !win::window_belongs_to(binding.scrcpy_hwnd, session.pid)
        {
            // scrcpy 窗口消失（关闭/重建）：按 PID 重新定位一次。
            if let Ok(found) = find_scrcpy_window(&session_id) {
                registry().set_scrcpy_hwnd(&session_id, found);
            }
            std::thread::sleep(Duration::from_millis(300));
            continue;
        }

        // 视频尺寸跟踪：窗口外框变化且不是我们主动吸附的 → scrcpy 旋转自适配，
        // 此刻 ClientRect == 视频纵横比，重新捕获（最大化状态除外，见 update 内说明）。
        let mut cache = registry().layout_cache(&session_id);
        if let Some(outer) = win::window_rect(binding.scrcpy_hwnd) {
            let outer_size = (outer.width, outer.height);
            if cache.outer_changed(outer_size) {
                let ours = cache.expected_outer == Some(outer_size);
                if !ours && !win::is_zoomed(binding.scrcpy_hwnd) {
                    if let Some((cw, ch)) = win::client_size(binding.scrcpy_hwnd) {
                        registry().set_video_size(&session_id, (cw as f64, ch as f64));
                    }
                }
            }
        }
        registry().set_layout_cache(&session_id, cache);

        // 最小化时子窗口随父窗口一起隐藏，无需任何动作。
        let _ = update_projection_layout(&session_id);

        std::thread::sleep(WATCH_INTERVAL);
    }
}
