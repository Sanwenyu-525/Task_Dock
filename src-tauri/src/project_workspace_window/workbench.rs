//! 工作台打开、聚焦与关闭诊断。

use super::*;

/// 打开计划：工作台标签存在时只能聚焦，不存在时才允许创建。
///
/// 这是「工作台唯一」的判定点：启动、手动打开、托盘/胶囊转发与第二实例全部经
/// `open_or_focus_workbench` 的同一把锁 + 同一条计划，不会出现两个完整工作台。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WorkbenchOpenPlan {
    FocusExisting,
    CreateNew,
}

pub(crate) fn plan_workbench_open(has_existing_window: bool) -> WorkbenchOpenPlan {
    if has_existing_window {
        WorkbenchOpenPlan::FocusExisting
    } else {
        WorkbenchOpenPlan::CreateNew
    }
}

/// 聚焦工作台窗口。
///
/// Windows 上不使用 tao 的 `set_focus()`：它先裸调 `SetForegroundWindow`，
/// 后台唤回被前台锁拒绝时系统会改为闪烁任务栏按钮，Win11 会留下红橙色背板
/// 直到用户点击窗口。这里直接走 AttachThreadInput 正规激活，避免触发闪烁。
fn focus_workbench_window(win: &Window) {
    #[cfg(windows)]
    match win.hwnd() {
        Ok(handle) => {
            let _ = crate::navigation::window_manager::activate_window_without_flash(
                handle.0 as isize,
            );
        }
        Err(error) => tracing::warn!("获取工作台窗口句柄失败，未执行聚焦: {error}"),
    }
    #[cfg(not(windows))]
    {
        let _ = win.set_focus();
    }
}

/// 显示并聚焦工作台（幂等）：已可见时只聚焦，最小化时先还原。
/// 保存的最大化状态在这里兑现——先 show 再 maximize，保证系统记录的还原矩形
/// 是用户保存的窗口位置，而不是隐藏创建时的默认位置。
pub(crate) fn reveal_workbench(win: &Window) -> AppResult<()> {
    if crate::headless_ui() {
        return Err(AppError::Unavailable("无头运行不允许显示工作台".into()));
    }
    let _ = win.unminimize();
    if !win.is_visible().unwrap_or(false) {
        win.show()?;
    }
    if STARTUP_MAXIMIZE.swap(false, Ordering::SeqCst) {
        if let Err(error) = win.maximize() {
            tracing::warn!("恢复工作台最大化状态失败: {error}");
        }
    }
    reapply_workbench_frame(win);
    focus_workbench_window(win);
    tracing::info!(label = WINDOW_LABEL, "WORKBENCH_REVEALED");
    Ok(())
}

/// 唤回工作台时强制重算一次窗口区域（清指纹 + 按当前真实外框重写）。
///
/// 「隐藏 → 打开」不能假定系统一定会再送来一次 Resized：不同还原入口（Win+D、
/// 任务栏、外部 ShowWindow）对 tao 标志的更新时机并不一致。这里显式清掉区域
/// 指纹再套用一次当前外框，保证还原后的窗口不会停在旧的小区域上被整块裁掉。
///
/// 只清指纹、不动角部曲线：这里作用于**同一个窗口**，前端已按 WebView2 能力
/// 下发过 corner 指数（squircle）；若把曲线重置回圆弧，原生区域会按圆弧裁掉
/// CSS 超椭圆弧，四角露出白洞（2026-12-26 正式包白角问题）。
pub(crate) fn reapply_workbench_frame(win: &Window) {
    let Some(webview_window) = win.app_handle().get_webview_window(WINDOW_LABEL) else {
        return;
    };
    invalidate_workbench_frame_key();
    let _ = sync_workbench_frame(&webview_window);
}

/// 工作台宿主页开始（重新）加载时，回收内嵌浏览器的原生子 WebView。
///
/// 子 WebView 是独立的原生子窗口，不随宿主文档卸载消失：整页重载（dev HMR
/// full-reload / F5 / 恢复重载）时 React 的卸载清理不会执行，旧子 WebView 会继续
/// 浮在启动占位与新页面之上——加载期间看起来「只有右侧内容区（网页）有内容」，
/// 左上工作台外壳要等 React 挂载后才出来；重载后前端按会话生成的又是新 tab_id，
/// 旧标签就此变成孤儿，一直占着 WebView2 与 `MAX_TABS` 名额。
/// 因此在宿主页 ContentLoading（PageLoadEvent::Started）时销毁全部 `browser-tab-*`
/// 子 WebView 并 prune 状态；重载后若恢复的是浏览器模块，BrowserPanel 会按会话
/// 重新创建活动标签。
pub(crate) fn teardown_embedded_browser_for_reload(app: &AppHandle) {
    let labels: Vec<String> = app
        .webviews()
        .into_keys()
        .filter(|label| label.starts_with(crate::embedded_browser::manager::TAB_LABEL_PREFIX))
        .collect();
    if labels.is_empty() {
        return;
    }
    for label in &labels {
        if let Some(webview) = app.get_webview(label) {
            let _ = webview.close();
        }
    }
    if let Some(state) = app.try_state::<Arc<crate::embedded_browser::BrowserState>>() {
        state.prune_stale(app);
    }
    tracing::info!(count = labels.len(), "WORKBENCH_RELOAD_BROWSER_TEARDOWN");
}

/// 启动揭示超时兜底：前端崩溃/白屏时窗口不能永远隐藏。
pub(crate) fn spawn_startup_reveal_watchdog(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(STARTUP_REVEAL_TIMEOUT);
        if !STARTUP_REVEAL.swap(false, Ordering::SeqCst) {
            return;
        }
        tracing::warn!(
            timeout_ms = STARTUP_REVEAL_TIMEOUT.as_millis() as u64,
            "大型工作台未收到前端就绪信号，已超时强制显示"
        );
        crate::diagnostics::event(
            crate::diagnostics::DiagLevel::Warn,
            "workbench",
            "startup-reveal",
            "timeout",
        )
        .window(WINDOW_LABEL)
        .message("大型工作台前端未在超时内确认就绪，已强制显示窗口")
        .metadata(
            "timeoutMs",
            serde_json::json!(STARTUP_REVEAL_TIMEOUT.as_millis() as u64),
        )
        .emit();
        if let Some(win) = app.get_window(WINDOW_LABEL) {
            if let Err(error) = reveal_workbench(&win) {
                tracing::warn!("超时后显示工作台失败: {error}");
            }
        }
    });
}

/// 打开失败时记录并广播错误；后台主窗只承载胶囊，不能回退退役的小面板。
pub(crate) fn fallback_to_main(app: &AppHandle, message: &str) {
    tracing::warn!(%message, "工作台打开失败");
    crate::diagnostics::event(
        crate::diagnostics::DiagLevel::Error,
        "workbench",
        "startup-fallback",
        "fallback",
    )
    .window(WINDOW_LABEL)
    .status(crate::diagnostics::DiagStatus::Failed)
    .message(message.to_string())
    .emit();
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        let _ = main.emit(
            EVENT_STARTUP_FAILED,
            serde_json::json!({ "message": message }),
        );
    }
}

/// 启动阶段打开大型工作台：依赖（DB/设置/托盘/快捷键）就绪后在后台调用。
/// 窗口隐藏创建，等前端首帧就绪后再显示；失败由调用方走 `fallback_to_main`。
pub fn open_workbench_on_startup(app: &AppHandle, db: &Db) -> AppResult<bool> {
    let (created, _) = open_or_focus_workbench(app, db, None, None, None, OpenReveal::WhenReady)?;
    Ok(created)
}

/// 用户唤回工作台的统一入口（托盘左键 / 第二实例）：存在则聚焦，已关闭则重建。
///
/// 单实例回调运行在 `WM_COPYDATA` 的同步派发里（第二个实例最多等 10s），
/// 因此冷建交给后台，避免在 SendMessage 或托盘回调里等待创建锁或嵌套创建
/// WebView。需要**事务结果**的入口（托盘右键菜单）
/// 用 `open_or_focus_workbench_with_result`。
pub fn focus_or_open_workbench(app: &AppHandle) {
    if crate::headless_ui() {
        return;
    }
    if let Some(win) = app.get_window(WINDOW_LABEL) {
        STARTUP_REVEAL.store(false, Ordering::SeqCst);
        let _ = reveal_workbench(&win);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = open_from_native_entry(&app, None) {
            fallback_to_main(&app, &format!("大型工作台打开失败：{error}"));
        }
    });
}

/// 打开/聚焦工作台并等待**真实结果**（托盘右键「打开完整工作台」等需要事务
/// 反馈的入口）。
///
/// 与 `focus_or_open_workbench`（fire-and-forget）共用同一条创建/聚焦路径，
/// 不复制第二套窗口创建逻辑：
/// - 窗口已存在：同步聚焦，立即成功；
/// - 窗口不存在：等待后台创建的真实结果（有界 12s），
///   创建失败如实报错——调用方（菜单）据此保留行内反馈而不是假装成功。
pub async fn open_or_focus_workbench_with_result(app: &AppHandle) -> Result<(), String> {
    open_workbench_target_with_result(app, None).await
}

/// 原生入口也使用持久导航队列；冷启动与页面重载期间不丢失动作上下文。
pub async fn open_workbench_target_with_result(
    app: &AppHandle,
    target: Option<WorkbenchNavTarget>,
) -> Result<(), String> {
    if crate::headless_ui() {
        return Err("无头运行不允许打开工作台".into());
    }
    let target = target
        .map(|target| normalize_workbench_target(Some(target)))
        .transpose()
        .map_err(|error| error.to_string())?;
    if target.is_none() {
        if let Some(win) = app.get_window(WINDOW_LABEL) {
            STARTUP_REVEAL.store(false, Ordering::SeqCst);
            return reveal_workbench(&win).map_err(|error| error.to_string());
        }
    }
    let app = app.clone();
    let open = tauri::async_runtime::spawn_blocking(move || {
        open_from_native_entry(&app, target).map_err(|error| error.to_string())
    });
    // 调用方超时只停止等待，后台已受理的打开仍然完成。
    match tokio::time::timeout(Duration::from_secs(12), open).await {
        Ok(Ok(result)) => result,
        Ok(Err(error)) => Err(format!("窗口创建任务结束异常：{error}")),
        Err(_) => Err("打开完整工作台超时，请重试".to_string()),
    }
}

fn open_from_native_entry(app: &AppHandle, target: Option<WorkbenchNavTarget>) -> AppResult<()> {
    let db = app.try_state::<Arc<Db>>().ok_or_else(|| {
        AppError::Unavailable("数据库尚未就绪，无法打开大型工作台".into())
    })?;
    open_or_focus_workbench(app, &db, None, target, None, OpenReveal::Immediate).map(|_| ())
}

/// 同步系统回调只投递异步任务，不在托盘/热键线程嵌套创建 WebView。
pub fn navigate_workbench(app: &AppHandle, target: WorkbenchNavTarget) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open_workbench_target_with_result(&app, Some(target)).await {
            fallback_to_main(&app, &error);
        }
    });
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseTracePayload {
    pub stage: String,
    pub attempt_id: Option<String>,
    pub window_label: Option<String>,
    pub route: Option<String>,
    pub module: Option<String>,
    pub duplicate: Option<bool>,
    /// 浮点接收：JS 的 `Math.round` 仍是 number，serde 对 u64 不接受 1.0。
    pub duration_ms: Option<f64>,
    pub result: Option<String>,
    pub detail: Option<String>,
}

/// 诊断字段清洗：去控制字符 + 截断。前端只传语义化短标签，这里再做一次边界。
pub(crate) fn sanitize_trace_text(value: &str, max: usize) -> String {
    value
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect()
}

/// `nav` 会先进入队列再创建/唤醒窗口：
/// - 新窗口的 WebView 可能在我们返回之前就开始挂载，因此**先入队**才能被
///   `workbench_take_nav` 拉到；
/// - 已存在窗口同时推一条事件作为快路径（事件丢失仍可从队列拉取）。
///
/// **活跃项目不在原生层提交**：带 projectId 的导航可能被工作台内的未保存草稿
/// 取消或拒绝。活跃项目由工作台外壳在路由切换成功/用户确认后通过
/// `workspace_set_active_project` 串行提交，原生层只负责把目标放进队列。
pub(crate) fn open_or_focus_workbench(
    app: &AppHandle,
    db: &Db,
    _project_id: Option<&str>,
    nav: Option<WorkbenchNavTarget>,
    request_id: Option<i64>,
    reveal: OpenReveal,
) -> AppResult<(bool, Option<i64>)> {
    if crate::headless_ui() {
        return Err(AppError::Unavailable("无头运行不允许打开工作台".into()));
    }
    // 调用方必须在后台线程等待此锁。Tauri 在查询显示器、创建 WebView 和读取
    // 窗口状态时会同步等待事件线程，事件线程若反过来等此锁就会互锁。
    // 串行化创建：并发调用都可能先看到「窗口不存在」，Tauri 会拒绝第二个 label。
    // 拿锁后二次读取，第二个调用者直接走聚焦路径（不会多建一个工作台）。
    let _guard = OPEN_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let existing = app.get_webview_window(WINDOW_LABEL);
    match plan_workbench_open(existing.is_some()) {
        WorkbenchOpenPlan::FocusExisting => {
            let existing = existing
                .ok_or_else(|| AppError::Unavailable("工作台窗口状态不一致".to_string()))?;
            // 已存在即已加载（或正在加载）：启动挂起的揭示直接兑现，避免窗口隐形。
            STARTUP_REVEAL.store(false, Ordering::SeqCst);
            // 已有窗口的几何由它自己维护，不能让上一次创建遗留的最大化待办落到它身上。
            STARTUP_MAXIMIZE.store(false, Ordering::SeqCst);
            let _ = existing.unminimize();
            if !existing.is_visible().unwrap_or(false) {
                existing.show()?;
            }
            reapply_workbench_frame(&existing.as_ref().window());
            focus_workbench_window(&existing.as_ref().window());
            if let Some(target) = nav {
                let (request, evicted) = enqueue_workbench_nav_inner(target, request_id)?;
                if let Some(stale) = evicted {
                    emit_nav_ack_event(
                        app,
                        stale.request_id,
                        ACK_STATUS_FAILED,
                        Some("导航队列已满，该请求已被新目标取代".to_string()),
                    );
                }
                let request_id = request.request_id;
                if let Err(error) = existing.emit(EVENT_WORKBENCH_NAVIGATE, request) {
                    // 事件没送出去也没有窗口会来拉取：撤销这次排队并如实报错。
                    clear_pending_workbench_nav(request_id);
                    return Err(AppError::Agent(format!(
                        "向工作台发送导航请求失败：{error}"
                    )));
                }
                // Tauri 事件可能因页面重载/监听尚未注册而丢失（窗口已存在但 WebView
                // 正在刷新）。直接执行一次页面内 DOM 事件触发工作台立即拉取队列；
                // eval 失败不影响协议，工作台挂载/聚焦时仍会拉取。
                let _ =
                    existing.eval("window.dispatchEvent(new Event('taskdock-workbench-nav-ping'))");
                return Ok((false, Some(request_id)));
            }
            return Ok((false, None));
        }
        WorkbenchOpenPlan::CreateNew => {}
    }

    // 新窗口必须先入队再创建：WebView 可能在 build 返回前就开始挂载并拉取队列。
    let nav_request = match nav {
        Some(target) => {
            let (request, evicted) = enqueue_workbench_nav_inner(target, request_id)?;
            if let Some(stale) = evicted {
                emit_nav_ack_event(
                    app,
                    stale.request_id,
                    ACK_STATUS_FAILED,
                    Some("导航队列已满，该请求已被新目标取代".to_string()),
                );
            }
            Some(request)
        }
        None => None,
    };

    // 新窗口：导航目标已入队，WebView 挂载后由外壳应用路由并提交项目。
    let rollback_nav = |request: &Option<WorkbenchNavRequest>| {
        if let Some(req) = request {
            clear_pending_workbench_nav(req.request_id);
        }
    };

    // 启动路径的揭示意图必须在 build 前就挂起：WebView 在另一个线程里运行，
    // 首帧就绪的 IPC 可能早于主线程返回 build，晚置位会让这次就绪信号白丢，
    // 只能等 8s 兜底才显示窗口。
    if matches!(reveal, OpenReveal::WhenReady) {
        STARTUP_REVEAL.store(true, Ordering::SeqCst);
    }
    // 窗口尺寸规范：默认 1200×760 DIP；桌面工作台宽度硬下限 960 DIP，高度按
    // `window_layout` 的可用区降级。宽度不再随极小屏回退到 960 以下。
    let plan = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| window_layout::plan_for_monitor(&monitor))
        .unwrap_or_else(|| window_layout::plan_for_area(None));
    let workbench_min_width = window_layout::WORKBENCH_MIN_WIDTH;
    let workbench_default_width = plan.default.width.max(workbench_min_width);
    let build_t0 = mono_ms();
    let win = match WebviewWindowBuilder::new(
        app,
        WINDOW_LABEL,
        WebviewUrl::App("workspace.html".into()),
    )
    .title("Task Dock · 工作台")
    // 无原生装饰：标题栏由 `WorkbenchShell` 顶栏自绘（品牌/上下文/窗口按钮）。
    // `shadow(false)` 同时让 tao 走「无阴影无边框窗口」的完整四边/四角
    // WM_NCHITTEST 分支——只关标题栏但保留 `shadow(true)` 时，tao 只让顶边可
    // 缩放（见 tao 0.37 的 undecorated_with_shadows 分支），左右下边就不可拖拽缩放。
    // 最大化时 tao 会把客户区收敛到显示器工作区，不会遮挡任务栏。
    //
    // `transparent(true)`：窗口圆角由 `window_shape::apply_with_radius` 的 Win32
    // 区域裁剪 + `workbench.css` 的 CSS 弧共同定义，四角外侧那片像素必须真正透明，
    // 否则会留下不透明的直角方块（正是修复前「方形直角」的直接来源）。
    .transparent(true)
    .decorations(false)
    .shadow(false)
    .resizable(true)
    .maximizable(true)
    .minimizable(true)
    .closable(true)
    .always_on_top(false)
    .skip_taskbar(false)
    .visible(false)
    // 宿主页整页重载时回收内嵌浏览器的原生子 WebView（见函数注释）。
    // `PageLoadEvent::Started` 在 Windows 上对应 WebView2 `ContentLoading`，每次文档加载
    // （含重载）都会触发；首次加载时尚无子 WebView，直接是空操作。
    .on_page_load(|window, payload| {
        if !matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
            return;
        }
        // 不在 WebView2 导航事件分发栈内直接销毁别的 WebView2 控制器：排到主线程下一拍再回收。
        let app_for_task = window.app_handle().clone();
        let _ = window.app_handle().run_on_main_thread(move || {
            teardown_embedded_browser_for_reload(&app_for_task);
        });
    })
    .inner_size(workbench_default_width, plan.default.height)
    .min_inner_size(workbench_min_width, plan.min.height)
    .build()
    {
        Ok(win) => {
            // 首帧耗时的计时起点：`workbench_ui_ready` 用它算出「创建→就绪」的真实时长，
            // 这是判断「慢在前端还是慢在窗口创建」的唯一依据。
            WORKBENCH_CREATED_MS.store(build_t0, Ordering::SeqCst);
            tracing::info!(label = WINDOW_LABEL, reveal = ?reveal, "WORKBENCH_WINDOW_CREATED");
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Info,
                "workbench",
                "window-create",
                "created",
            )
            .window(WINDOW_LABEL)
            .status(crate::diagnostics::DiagStatus::Success)
            .message("工作台窗口创建成功")
            .metadata(
                "buildMs",
                serde_json::json!(mono_ms().saturating_sub(build_t0)),
            )
            .metadata("reveal", serde_json::json!(format!("{reveal:?}")))
            .emit();
            win
        }
        Err(e) => {
            if matches!(reveal, OpenReveal::WhenReady) {
                STARTUP_REVEAL.store(false, Ordering::SeqCst);
            }
            WORKBENCH_CREATED_MS.store(0, Ordering::SeqCst);
            rollback_nav(&nav_request);
            // 原始错误必须保留：label 冲突 / WebView 创建失败 / 主线程调度失败
            // 在诊断中心要能区分，不能只剩一句「打开失败」。
            let error: AppError = e.into();
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Error,
                "workbench",
                "window-create",
                "failed",
            )
            .window(WINDOW_LABEL)
            .status(crate::diagnostics::DiagStatus::Failed)
            .message(format!("工作台窗口创建失败: {error}"))
            .from_error(&error)
            .metadata(
                "buildMs",
                serde_json::json!(mono_ms().saturating_sub(build_t0)),
            )
            .emit();
            return Err(error);
        }
    };

    attach_events(app, &win);
    // 边角缩放（2026-11-15，2026-12-23 补齐四边）：WebView2 内容铺满窗口导致原生
    // 边框热区被吞掉，圆角裁剪又裁掉原生角热区，前端 `WindowResizeGrips` 的 8px 边 +
    // 12px 角命中层负责接住手势；缩放循环退出时系统会把光标重设成默认箭头，指针静止时
    // 不再有 WM_SETCURSOR，CSS cursor 无法重新生效（与主窗同一根因）。挂最小窗口过程
    // 补一次 SetCursor，不改几何。
    //
    // 本函数可能运行在异步命令线程（`workbench_open_window` 是 async），
    // 窗口过程有线程归属，必须与 `window_shadow::attach` 同一模式回到主线程安装。
    #[cfg(windows)]
    {
        let win_for_hook = win.clone();
        let app_for_hook = app.clone();
        if let Err(e) = win.run_on_main_thread(move || match win_for_hook.hwnd() {
            Ok(handle) => {
                let hwnd = handle.0 as isize;
                if !crate::window_cursor::install(hwnd) {
                    tracing::warn!("工作台边角缩放松手光标恢复未安装");
                }
                // 顶栏 `data-tauri-drag-region="deep"` 的拖拽光标会话需要原生相位：
                // 系统模态移动循环期间 WebView2 收不到 pointerup，只有
                // WM_EXITSIZEMOVE 才能及时撤掉 grabbing。与微件窗口共用 drag_watch
                // （只发 window-drag 相位，不改几何、不碰光标）。
                if !crate::drag_watch::install(&app_for_hook, hwnd, WINDOW_LABEL) {
                    tracing::warn!("工作台拖拽相位监视未安装，grabbing 只能等指针移动复位");
                }
            }
            Err(e) => tracing::warn!("无法获取工作台句柄，窗口钩子未安装: {e}"),
        }) {
            tracing::warn!("工作台窗口钩子调度失败: {e}");
        }
    }
    // 与主窗、微件、右键菜单同一条外观链路：Win32 区域裁剪出窗口圆角，
    // 前端 `.wb-root` 只负责同半径的可见弧与 1px 边框（不再各写一套）。
    let _ = sync_workbench_frame(&win);
    // 原生外部阴影（DWM 不给带区域的无边框窗口画投影，见 window_shadow 模块注释）。
    crate::window_shadow::attach(&win);
    // 新窗口从干净状态开始：上一次创建遗留的最大化待办不能带到这里。
    STARTUP_MAXIMIZE.store(false, Ordering::SeqCst);
    restore_geometry(app, &win, db);
    // 恢复几何之后再落一次最小尺寸：保存值可能来自更小 DPI 的显示器，
    // 这里以当前显示器可用区为准收敛，并把「跨屏/改缩放」的重算挂上。
    window_layout::apply_window_metrics(&win);
    window_layout::watch_monitor_changes(&win);
    match reveal {
        OpenReveal::Immediate => {
            if let Err(e) = reveal_workbench(&win.as_ref().window()) {
                let _ = win.close();
                rollback_nav(&nav_request);
                return Err(e);
            }
        }
        OpenReveal::WhenReady => {
            // 意图已在 build 前挂起；这里只负责超时兜底，避免前端崩溃后窗口永远隐藏。
            spawn_startup_reveal_watchdog(app.clone());
        }
    }

    Ok((true, nav_request.as_ref().map(|request| request.request_id)))
}
