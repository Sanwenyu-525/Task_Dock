//! 跨窗口导航队列。

use super::*;

// ── 工作台窗口外形（独立于主窗/胶囊的状态）──────────────────────────────
//
// 与 `window_shape` 的关系：区域算法、DPI 换算、缓存与回读全部复用
// `apply_with_radius`（ShapeTarget::Popup），**不读也不写**主窗的全局半径、
// 胶囊参数与 blank 状态；`window_shape` 的区域缓存按 hwnd 隔离，工作台
// 销毁时用 `forget_window(hwnd)` 清掉自己那一份，不会命中复用句柄的旧缓存。
//
// 本模块只额外维护两样工作台专属状态：
// 1. 逻辑半径（由前端按视觉预设下发，与 CSS `--radius-window` 同源）；
// 2. 最近一次已应用的几何指纹（半径/尺寸/DPI/最大化），参数没变就不重复
//    调 SetWindowRgn（尺寸拖动时事件密集，避免逐帧重建区域）。
pub(crate) static WORKBENCH_RADIUS_MILLI: AtomicU32 = AtomicU32::new(18_000);
/// 角部曲线指数 ×1000：2 = 圆弧（默认，兼容口径），4 = 与 CSS
/// `corner-shape: superellipse(4)` 对齐的连续圆角。由前端在确认 WebView2 支持后下发；
/// 未下发时保持 2，绝不单方面把窗口切成超椭圆（会与 CSS 弧错位露白）。
pub(crate) static WORKBENCH_CORNER_MILLI: AtomicU32 = AtomicU32::new(2_000);
pub(crate) static WORKBENCH_FRAME_KEY: AtomicU64 = AtomicU64::new(0);

/// 半径合法性：NaN/无穷回落默认预设值，其余夹到 0–40（与 `set_radius` 同口径）。
pub(crate) fn clamp_workbench_radius(radius: f64) -> f64 {
    if radius.is_finite() {
        radius.clamp(0.0, 40.0)
    } else {
        18.0
    }
}

pub(crate) fn workbench_radius() -> f64 {
    WORKBENCH_RADIUS_MILLI.load(Ordering::Relaxed) as f64 / 1000.0
}

/// 角部曲线指数（2 = 圆弧，4 = 连续圆角）；非法值按 2 处理，理由同常量注释。
pub(crate) fn workbench_corner() -> f64 {
    let milli = WORKBENCH_CORNER_MILLI.load(Ordering::Relaxed);
    let exponent = f64::from(milli) / 1000.0;
    if exponent.is_finite() {
        exponent.clamp(2.0, 6.0)
    } else {
        2.0
    }
}

/// 窗口销毁时清空几何指纹（HWND 复用不会命中上一轮的「参数没变」判定）。
pub(crate) fn reset_workbench_frame_state() {
    WORKBENCH_FRAME_KEY.store(0, Ordering::Relaxed);
    // 曲线回落圆弧：新窗口在收到前端能力检测结果前按圆弧裁剪，绝不单方面超椭圆。
    WORKBENCH_CORNER_MILLI.store(2_000, Ordering::Relaxed);
}

/// 只作废几何指纹、保留角部曲线：同一窗口重新显示/聚焦后按当前真实外框重新套用
/// 区域，同时沿用前端已下发的 corner 指数——不能借道 `reset_workbench_frame_state`
/// 把 squircle 降回圆弧，否则原生圆弧会切掉 CSS 超椭圆弧，四角露出白洞。
pub(crate) fn invalidate_workbench_frame_key() {
    WORKBENCH_FRAME_KEY.store(0, Ordering::Relaxed);
}

/// 有效半径：最大化时 0（窗口必须铺满显示器工作区，圆角会在屏幕边缘留缝隙）。
pub(crate) fn effective_workbench_radius(radius: f64, maximized: bool) -> f64 {
    if maximized {
        0.0
    } else {
        radius
    }
}

/// 几何指纹：同一窗口在半径/尺寸/DPI/最大化状态/角部曲线都没变时返回同一个值。
pub(crate) fn frame_key(radius: f64, width: u32, height: u32, scale: f64, maximized: bool) -> u64 {
    frame_key_with_corner(radius, 2.0, width, height, scale, maximized)
}

/// 带角部曲线的几何指纹。bit61 记录「是否连续圆角」：切换曲线必须重建区域，
/// 否则会保留上一形态的支撑像素（圆角与超椭圆在角部相差 8–9 物理像素）。
pub(crate) fn frame_key_with_corner(
    radius: f64,
    corner: f64,
    width: u32,
    height: u32,
    scale: f64,
    maximized: bool,
) -> u64 {
    let radius_milli = (radius * 1000.0).round().clamp(0.0, 40_000.0) as u64;
    let scale_milli = if scale.is_finite() && scale > 0.0 {
        (scale * 1000.0).round() as u64
    } else {
        1000
    };
    let squircle = (corner.is_finite() && corner > 2.5) as u64;
    (radius_milli & 0xFFFF)
        | ((width as u64 & 0xFFFF) << 16)
        | ((height as u64 & 0xFFFF) << 32)
        | ((scale_milli & 0xFFF) << 48)
        | ((maximized as u64) << 60)
        | (squircle << 61)
}

// ── 统一工作台导航协议（U0）────────────────────────────────────────────
//
// 「打开工作台并导航到某功能」不能只发一个事件就宣称成功：
// 1. 窗口可能尚未创建（事件没有接收方）；
// 2. 窗口刚创建时 React 可能还没注册监听（事件被丢弃）；
// 3. 工作台内有未保存草稿时目标导航可能被门禁拦下。
//
// 因此协议是**排队 + 拉取 + 回执**：
// - Rust 把导航请求放进队列，并（窗口存在时）同时推一条事件作为快路径；
// - 工作台挂载时、以及收到事件时都调用 `workbench_take_nav` 拉取队列（去重）；
// - 工作台完成路由（或被门禁拦下）后调用 `workbench_nav_ack` 回传真实状态，
//   主窗口调用方只认回执，不认「invoke 返回成功」。

pub const EVENT_WORKBENCH_NAVIGATE: &str = "workbench-navigate";
pub const EVENT_WORKBENCH_NAV_ACK: &str = "workbench-nav-ack";

/// 工作台可路由的稳定功能 ID（与前端 `workbenchLayout.ts` 的 `WORKBENCH_ROUTES` 一一对应）。
/// 只做白名单校验：未知目标直接拒绝，不允许任意字符串进入窗口路由。
///
/// 2026-11-23（R14）：补齐 `files` / `life` / `vault` / `capability` 四项——前端路由早已登记，
/// 白名单漏项会让主窗口无法直接跳「文件工作区 / 生活 / 安全保险箱 / 能力中心」（只能进工作台再点 rail），
/// 且错误信息看起来像功能不存在。新增/删除路由时必须两侧同步。
pub(crate) const WORKBENCH_TABS: &[&str] = &[
    "home",
    "workbench",
    "workspace",
    "files",
    "tasks",
    "life",
    "vault",
    "agents",
    "apps",
    "widgets",
    "actions",
    "clipboard",
    "mobile",
    "inbox",
    "shelf",
    "workflows",
    "history",
    "roadmap",
    "capability",
    "component-library",
    "settings",
    "help",
    "diagnostics",
    "resource",
];

/// 全局搜索结果定位载荷（跨窗）：工作台导航提交后复用搜索定位链路（pendingLocate）。
/// 只承载定位元数据，不携带业务正文；除 category / id 外均为可选。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchNavLocate {
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyword: Option<String>,
}

/// 结构化导航目标：功能 + 可选上下文（项目/任务/对象/子页/搜索定位）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchNavTarget {
    pub tab: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub sub: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ref_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dev_project_id: Option<String>,
    /// 胶囊全局搜索等跨窗入口携带的结果定位：导航提交成功后由工作台消费。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locate: Option<WorkbenchNavLocate>,
}

impl Default for WorkbenchNavTarget {
    fn default() -> Self {
        Self {
            tab: "home".to_string(),
            project_id: None,
            task_id: None,
            object_id: None,
            sub: None,
            source_id: None,
            session_id: None,
            ref_id: None,
            dev_project_id: None,
            locate: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchNavRequest {
    pub request_id: i64,
    pub target: WorkbenchNavTarget,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchNavAckEvent {
    pub request_id: i64,
    pub status: String,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchOpenResult {
    pub request_id: i64,
    pub created: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct AwaitingWorkbenchNav {
    pub(crate) request: WorkbenchNavRequest,
    pub(crate) since: Instant,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct TerminalWorkbenchNav {
    pub(crate) request_id: i64,
    pub(crate) at: Instant,
}

/// 导航请求生命周期（Rust 侧权威状态）：
/// - `pending`：待交付（队首会重复交付，页面重载不丢请求）；
/// - `awaiting`：已交付且已回 `pending`，等用户确认；移出交付队列，后续请求可继续推进；
/// - `terminal`：已收敛到 succeeded / cancelled / failed；同号重复/迟到回执只处理一次。
#[derive(Default)]
pub(crate) struct WorkbenchNavQueue {
    pub(crate) pending: VecDeque<WorkbenchNavRequest>,
    pub(crate) awaiting: HashMap<i64, AwaitingWorkbenchNav>,
    pub(crate) terminal: VecDeque<TerminalWorkbenchNav>,
    pub(crate) last_request_id: i64,
}

pub(crate) static WORKBENCH_NAV: LazyLock<Mutex<WorkbenchNavQueue>> =
    LazyLock::new(|| Mutex::new(WorkbenchNavQueue::default()));

pub(crate) const WORKBENCH_NAV_QUEUE_MAX: usize = 8;
/// `pending`（等待用户确认）超过该时长仍未收到最终回执：按失效清理，避免永久悬挂。
/// 前端 `openWorkbench().settled` 使用更长的超时，保证这里先清理、前端再如实报超时。
pub(crate) const WORKBENCH_NAV_AWAIT_TIMEOUT: Duration = Duration::from_secs(300);
/// 终态编号保留窗口：重复/迟到回执在此窗口内幂等忽略。
pub(crate) const WORKBENCH_NAV_TERMINAL_TTL: Duration = Duration::from_secs(600);
pub(crate) const WORKBENCH_NAV_TERMINAL_MAX: usize = 64;

pub(crate) fn normalize_optional_field(
    value: Option<String>,
    field: &str,
) -> AppResult<Option<String>> {
    let Some(raw) = value else { return Ok(None) };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > 128 {
        return Err(AppError::Validation(format!("{field} 过长")));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(AppError::Validation(format!("{field} 含非法控制字符")));
    }
    Ok(Some(trimmed.to_string()))
}

/// 归一化并校验导航目标：未知 tab 直接拒绝（不猜测、不静默改路由）。
pub fn normalize_workbench_target(
    target: Option<WorkbenchNavTarget>,
) -> AppResult<WorkbenchNavTarget> {
    let mut target = target.unwrap_or_default();
    let tab = target.tab.trim().to_string();
    if !WORKBENCH_TABS.contains(&tab.as_str()) {
        return Err(AppError::Validation(format!(
            "未知的工作台导航目标: {tab}（允许: {}）",
            WORKBENCH_TABS.join(", ")
        )));
    }
    target.tab = tab;
    target.project_id = normalize_optional_field(target.project_id, "projectId")?;
    target.task_id = normalize_optional_field(target.task_id, "taskId")?;
    target.object_id = normalize_optional_field(target.object_id, "objectId")?;
    target.sub = normalize_optional_field(target.sub, "sub")?;
    target.source_id = normalize_optional_field(target.source_id, "sourceId")?;
    target.session_id = normalize_optional_field(target.session_id, "sessionId")?;
    target.ref_id = normalize_optional_field(target.ref_id, "refId")?;
    target.dev_project_id = normalize_optional_field(target.dev_project_id, "devProjectId")?;
    if let Some(mut locate) = target.locate.take() {
        let category = locate.category.trim().to_string();
        let id = locate.id.trim().to_string();
        if category.is_empty()
            || category.chars().count() > 64
            || category.chars().any(char::is_control)
        {
            return Err(AppError::Validation("locate.category 无效".to_string()));
        }
        if id.is_empty() || id.chars().count() > 128 || id.chars().any(char::is_control) {
            return Err(AppError::Validation("locate.id 无效".to_string()));
        }
        locate.category = category;
        locate.id = id;
        locate.kind = normalize_optional_field(locate.kind, "locate.kind")?;
        locate.parent_id = normalize_optional_field(locate.parent_id, "locate.parentId")?;
        locate.workspace_project_id =
            normalize_optional_field(locate.workspace_project_id, "locate.workspaceProjectId")?;
        locate.keyword = normalize_optional_field(locate.keyword, "locate.keyword")?;
        target.locate = Some(locate);
    }
    Ok(target)
}

/// 清理超时的 awaiting 请求，并维护终态去重窗口。返回本次失效的请求编号。
/// 调用方负责把失效结果以 `failed` 回执广播给主窗口（没有接收方时静默）。
pub(crate) fn prune_workbench_nav_locked(queue: &mut WorkbenchNavQueue, now: Instant) -> Vec<i64> {
    let mut expired = Vec::new();
    queue.awaiting.retain(|id, item| {
        if now.saturating_duration_since(item.since) > WORKBENCH_NAV_AWAIT_TIMEOUT {
            expired.push(*id);
            false
        } else {
            true
        }
    });
    for id in &expired {
        queue.terminal.push_back(TerminalWorkbenchNav {
            request_id: *id,
            at: now,
        });
    }
    while let Some(front) = queue.terminal.front() {
        if now.saturating_duration_since(front.at) > WORKBENCH_NAV_TERMINAL_TTL
            || queue.terminal.len() > WORKBENCH_NAV_TERMINAL_MAX
        {
            queue.terminal.pop_front();
        } else {
            break;
        }
    }
    expired
}

pub(crate) fn nav_request_known(queue: &WorkbenchNavQueue, request_id: i64) -> bool {
    queue.pending.iter().any(|req| req.request_id == request_id)
        || queue.awaiting.contains_key(&request_id)
        || queue
            .terminal
            .iter()
            .any(|item| item.request_id == request_id)
}

/// 入队并返回（新请求, 被容量淘汰的最旧请求）。淘汰只发生在未交付队列：
/// `awaiting` 已让出队首，不会阻塞新导航。
pub(crate) fn enqueue_workbench_nav_inner(
    target: WorkbenchNavTarget,
    request_id: Option<i64>,
) -> AppResult<(WorkbenchNavRequest, Option<WorkbenchNavRequest>)> {
    let mut queue = WORKBENCH_NAV
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    prune_workbench_nav_locked(&mut queue, Instant::now());
    let id = match request_id {
        Some(id) => {
            if id <= 0 {
                return Err(AppError::Validation("导航请求编号必须为正整数".to_string()));
            }
            if nav_request_known(&queue, id) {
                return Err(AppError::Validation(format!("导航请求编号重复: {id}")));
            }
            // 调用方在发命令之前已登记回执：编号必须原样使用，不能改成新号，
            // 否则早到的回执会因编号不匹配被丢弃（假超时）。
            queue.last_request_id = queue.last_request_id.max(id);
            id
        }
        None => {
            queue.last_request_id += 1;
            queue.last_request_id
        }
    };
    let request = WorkbenchNavRequest {
        request_id: id,
        target,
    };
    // 队列满时淘汰最旧的未交付请求：新目标优先；被淘汰的调用方由主窗口按失败收敛。
    let evicted = if queue.pending.len() >= WORKBENCH_NAV_QUEUE_MAX {
        queue.pending.pop_front()
    } else {
        None
    };
    queue.pending.push_back(request.clone());
    Ok((request, evicted))
}

pub(crate) fn enqueue_workbench_nav(
    target: WorkbenchNavTarget,
    request_id: Option<i64>,
) -> AppResult<WorkbenchNavRequest> {
    Ok(enqueue_workbench_nav_inner(target, request_id)?.0)
}

/// 读取队首并清理超时 awaiting。只**读取**、不弹出：工作台可能因 StrictMode
/// 双执行/页面重载在拉取后立即销毁，弹出的请求会随之丢失。请求只在
/// `workbench_nav_ack` 回执后移出；工作台按 requestId 去重，重复拉取不会重复执行。
pub(crate) fn take_pending_workbench_nav_with_expired() -> (Option<WorkbenchNavRequest>, Vec<i64>) {
    let mut queue = WORKBENCH_NAV
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let expired = prune_workbench_nav_locked(&mut queue, Instant::now());
    (queue.pending.front().cloned(), expired)
}

pub(crate) fn take_pending_workbench_nav() -> Option<WorkbenchNavRequest> {
    take_pending_workbench_nav_with_expired().0
}

/// 回执后移除同号请求（含已进入 awaiting 的请求）。
pub(crate) fn clear_pending_workbench_nav(request_id: i64) {
    if let Ok(mut queue) = WORKBENCH_NAV.lock() {
        queue.pending.retain(|req| req.request_id != request_id);
        queue.awaiting.remove(&request_id);
    }
}

/// 应用一次回执。返回 `(是否广播, 本次超时失效的编号)`。
///
/// - `pending`：把请求从交付队列移入 awaiting；后续请求可继续推进。
/// - 终态：移出 pending/awaiting 并登记 terminal；同号重复回执不再广播。
pub(crate) fn apply_workbench_nav_ack_locked(
    queue: &mut WorkbenchNavQueue,
    request_id: i64,
    status: &str,
    now: Instant,
) -> (bool, Vec<i64>) {
    let expired = prune_workbench_nav_locked(queue, now);
    let already_terminal = queue
        .terminal
        .iter()
        .any(|item| item.request_id == request_id);
    if status == ACK_STATUS_PENDING {
        if already_terminal {
            return (false, expired);
        }
        if let Some(position) = queue
            .pending
            .iter()
            .position(|req| req.request_id == request_id)
        {
            let request = queue
                .pending
                .remove(position)
                .expect("position came from iter");
            queue.awaiting.insert(
                request_id,
                AwaitingWorkbenchNav {
                    request,
                    since: now,
                },
            );
        }
        // awaiting 已存在（重复 pending）或编号未知：仍广播。重复状态对前端幂等，
        // 而事件丢失时重复回执是唯一的恢复手段；生命周期不被改变。
        return (true, expired);
    }

    if already_terminal {
        return (false, expired);
    }
    queue.pending.retain(|req| req.request_id != request_id);
    queue.awaiting.remove(&request_id);
    queue.terminal.push_back(TerminalWorkbenchNav {
        request_id,
        at: now,
    });
    (true, expired)
}

/// 清空并返回所有未终结请求：窗口销毁时逐个以 `cancelled` 收敛，调用方不会
/// 永久停在 pending。测试也用它验证队列彻底清空。
pub(crate) fn drain_workbench_nav_requests() -> Vec<WorkbenchNavRequest> {
    let mut queue = WORKBENCH_NAV
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut requests: Vec<WorkbenchNavRequest> = queue.pending.drain(..).collect();
    requests.extend(queue.awaiting.drain().map(|(_, item)| item.request));
    queue.terminal.clear();
    requests
}

pub(crate) fn clear_workbench_nav_queue() {
    drop(drain_workbench_nav_requests());
}

/// 广播导航回执；主窗口不存在时忽略（没有接收方不是错误）。
pub(crate) fn emit_nav_ack_event(
    app: &AppHandle,
    request_id: i64,
    status: &str,
    error: Option<String>,
) {
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        let _ = main.emit(
            EVENT_WORKBENCH_NAV_ACK,
            WorkbenchNavAckEvent {
                request_id,
                status: status.to_string(),
                error: error.clone(),
            },
        );
    }
    // 旧开发工作台 API 的等待方仍按同一 requestId 接收最终结果。
    if let Some(workspace) = app.get_webview_window(WINDOW_LABEL) {
        let _ = workspace.emit(
            EVENT_OPEN_DEV_WORKBENCH_RESULT,
            OpenDevWorkbenchAckEvent {
                request_id,
                ok: status == ACK_STATUS_SUCCEEDED,
                pending: status == ACK_STATUS_PENDING,
                status: status.to_string(),
                error,
            },
        );
    }
}

pub(crate) const SETTING_RECT: &str = "workspace_window_rect";
pub(crate) const MAIN_LABEL: &str = "main";
pub(crate) const SAVE_THROTTLE: Duration = Duration::from_millis(500);
// 窗口尺寸/最小尺寸/屏幕降级统一由 `window_layout` 给出（唯一事实源）：
// 1180×760 的旧默认与 880×600 的旧最小尺寸在 125% DPI 下实际只剩 704/480 DIP，
// 是顶栏控件挤压与三栏重叠的根因。这里不再保留第二份数字。

/// 启动揭示超时：窗口在启动时**隐藏创建**，等前端首帧就绪（`workbench_ui_ready`）
/// 后才 show，避免用户先看到空白窗口。开发态 Vite 冷加载可能 3–6s，因此超时给到
/// 8s；超时仍强制显示并写诊断，保证应用不会「无窗口、无反馈」。
pub(crate) const STARTUP_REVEAL_TIMEOUT: Duration = Duration::from_secs(8);

/// 启动揭示待办：仅启动路径置位，由工作台前端的 `workbench_ui_ready` 消费。
pub(crate) static STARTUP_REVEAL: AtomicBool = AtomicBool::new(false);

/// 待兑现的最大化：几何恢复时为 `maximized=true`，但**必须等窗口可见后再最大化**。
/// 在隐藏窗口上最大化会让 Windows 把「还原矩形」记成窗口创建时的默认级联位置，
/// 之后点还原会跳到屏幕中间而不是用户保存的位置（真机复现过 370,130 → 160,130）。
pub(crate) static STARTUP_MAXIMIZE: AtomicBool = AtomicBool::new(false);

/// 创建/聚焦串行化：启动、快捷入口、托盘与第二实例可能并发到达。
/// Tauri 对重复 label 会直接报错，这里先串行再二次检查，保证「工作台唯一」。
pub(crate) static OPEN_LOCK: Mutex<()> = Mutex::new(());

/// 进程内单调时钟起点：给「揭示后立刻失焦」与「用户真的点到别处」提供可比较的时间。
pub(crate) static MONO_T0: OnceLock<Instant> = OnceLock::new();

/// 本次工作台创建时刻（毫秒，相对 `MONO_T0`）：`workbench_ui_ready` 用它记录首帧耗时。
/// 0 表示本轮没有创建（聚焦已有窗口）。
pub(crate) static WORKBENCH_CREATED_MS: AtomicU64 = AtomicU64::new(0);

/// 揭示后至少持续聚焦这么久，才把这次失焦当成「用户点到窗口外面」。
/// 启动揭示经常被 Windows 前台锁拒绝：窗口只会得到一次瞬时的
/// `Focused(true) → Focused(false)`，若照常收起，刚显示的工作台会被立刻
/// 最小化到 (-25600,-25600)，用户在任务栏之外什么都看不到。
pub(crate) const COLLAPSE_MIN_FOCUS_MS: u64 = 2_000;

pub(crate) fn mono_ms() -> u64 {
    MONO_T0.get_or_init(Instant::now).elapsed().as_millis() as u64
}
