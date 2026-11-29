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

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use rusqlite::OptionalExtension;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

use crate::commands::settings::is_rect_mostly_visible;
use crate::commands::settings::WindowRect;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::window_layout;

pub const WINDOW_LABEL: &str = "workspace";
pub const EVENT_WINDOW_CLOSED: &str = "project-workspace-window-closed";
/// 启动/重复启动路径打开工作台失败：主窗口据此展示可恢复的错误提示。
/// 事件已显示主窗口只是兜底，不能让用户以为「启动成功但仍看到旧面板」。
pub const EVENT_STARTUP_FAILED: &str = "workbench-startup-failed";
pub const EVENT_OPEN_DEV_WORKBENCH: &str = "project-workspace-open-dev-workbench";
/// 主窗口 → 工作空间窗口：本次「打开开发工作台」事务的**真实结果**回执。
/// 事件已发送不等于用户看到了开发工作台（主窗口可能仍在胶囊里），
/// 因此必须由主窗口在解除停靠、切页完成后再回传结果。
pub const EVENT_OPEN_DEV_WORKBENCH_RESULT: &str =
    "project-workspace-open-dev-workbench-result";

/// 跨窗口请求序号：工作空间窗口发起，主窗口回执时带回同一个 id，
/// 迟到的重复回执按 id 去重（不与后来的请求混淆）。
static DEV_WORKBENCH_REQ_ID: AtomicI64 = AtomicI64::new(1);

/// 分配下一个跨窗口请求序号（单调递增；迟到回执靠它去重）。
fn next_dev_workbench_request_id() -> i64 {
    DEV_WORKBENCH_REQ_ID.fetch_add(1, Ordering::SeqCst)
}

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
static WORKBENCH_RADIUS_MILLI: AtomicU32 = AtomicU32::new(18_000);
/// 角部曲线指数 ×1000：2 = 圆弧（默认，兼容口径），4 = 与 CSS
/// `corner-shape: superellipse(4)` 对齐的连续圆角。由前端在确认 WebView2 支持后下发；
/// 未下发时保持 2，绝不单方面把窗口切成超椭圆（会与 CSS 弧错位露白）。
static WORKBENCH_CORNER_MILLI: AtomicU32 = AtomicU32::new(2_000);
static WORKBENCH_FRAME_KEY: AtomicU64 = AtomicU64::new(0);

/// 半径合法性：NaN/无穷回落默认预设值，其余夹到 0–40（与 `set_radius` 同口径）。
fn clamp_workbench_radius(radius: f64) -> f64 {
    if radius.is_finite() {
        radius.clamp(0.0, 40.0)
    } else {
        18.0
    }
}

fn workbench_radius() -> f64 {
    WORKBENCH_RADIUS_MILLI.load(Ordering::Relaxed) as f64 / 1000.0
}

/// 角部曲线指数（2 = 圆弧，4 = 连续圆角）；非法值按 2 处理，理由同常量注释。
fn workbench_corner() -> f64 {
    let milli = WORKBENCH_CORNER_MILLI.load(Ordering::Relaxed);
    let exponent = f64::from(milli) / 1000.0;
    if exponent.is_finite() {
        exponent.clamp(2.0, 6.0)
    } else {
        2.0
    }
}

/// 窗口销毁时清空几何指纹（HWND 复用不会命中上一轮的「参数没变」判定）。
fn reset_workbench_frame_state() {
    WORKBENCH_FRAME_KEY.store(0, Ordering::Relaxed);
    // 曲线回落圆弧：新窗口在收到前端能力检测结果前按圆弧裁剪，绝不单方面超椭圆。
    WORKBENCH_CORNER_MILLI.store(2_000, Ordering::Relaxed);
}

/// 有效半径：最大化时 0（窗口必须铺满显示器工作区，圆角会在屏幕边缘留缝隙）。
fn effective_workbench_radius(radius: f64, maximized: bool) -> f64 {
    if maximized { 0.0 } else { radius }
}

/// 几何指纹：同一窗口在半径/尺寸/DPI/最大化状态/角部曲线都没变时返回同一个值。
fn frame_key(radius: f64, width: u32, height: u32, scale: f64, maximized: bool) -> u64 {
    frame_key_with_corner(radius, 2.0, width, height, scale, maximized)
}

/// 带角部曲线的几何指纹。bit61 记录「是否连续圆角」：切换曲线必须重建区域，
/// 否则会保留上一形态的支撑像素（圆角与超椭圆在角部相差 8–9 物理像素）。
fn frame_key_with_corner(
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
const WORKBENCH_TABS: &[&str] = &[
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
    "settings",
    "help",
    "diagnostics",
    "resource",
];

/// 结构化导航目标：功能 + 可选上下文（项目/任务/对象/子页）。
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
}

impl Default for WorkbenchNavTarget {
    fn default() -> Self {
        Self {
            tab: "home".to_string(),
            project_id: None,
            task_id: None,
            object_id: None,
            sub: None,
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
struct AwaitingWorkbenchNav {
    request: WorkbenchNavRequest,
    since: Instant,
}

#[derive(Debug, Clone, Copy)]
struct TerminalWorkbenchNav {
    request_id: i64,
    at: Instant,
}

/// 导航请求生命周期（Rust 侧权威状态）：
/// - `pending`：待交付（队首会重复交付，页面重载不丢请求）；
/// - `awaiting`：已交付且已回 `pending`，等用户确认；移出交付队列，后续请求可继续推进；
/// - `terminal`：已收敛到 succeeded / cancelled / failed；同号重复/迟到回执只处理一次。
#[derive(Default)]
struct WorkbenchNavQueue {
    pending: VecDeque<WorkbenchNavRequest>,
    awaiting: HashMap<i64, AwaitingWorkbenchNav>,
    terminal: VecDeque<TerminalWorkbenchNav>,
    last_request_id: i64,
}

static WORKBENCH_NAV: LazyLock<Mutex<WorkbenchNavQueue>> =
    LazyLock::new(|| Mutex::new(WorkbenchNavQueue::default()));

const WORKBENCH_NAV_QUEUE_MAX: usize = 8;
/// `pending`（等待用户确认）超过该时长仍未收到最终回执：按失效清理，避免永久悬挂。
/// 前端 `openWorkbench().settled` 使用更长的超时，保证这里先清理、前端再如实报超时。
const WORKBENCH_NAV_AWAIT_TIMEOUT: Duration = Duration::from_secs(300);
/// 终态编号保留窗口：重复/迟到回执在此窗口内幂等忽略。
const WORKBENCH_NAV_TERMINAL_TTL: Duration = Duration::from_secs(600);
const WORKBENCH_NAV_TERMINAL_MAX: usize = 64;

fn normalize_optional_field(value: Option<String>, field: &str) -> AppResult<Option<String>> {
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
    Ok(target)
}

/// 清理超时的 awaiting 请求，并维护终态去重窗口。返回本次失效的请求编号。
/// 调用方负责把失效结果以 `failed` 回执广播给主窗口（没有接收方时静默）。
fn prune_workbench_nav_locked(
    queue: &mut WorkbenchNavQueue,
    now: Instant,
) -> Vec<i64> {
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

fn nav_request_known(queue: &WorkbenchNavQueue, request_id: i64) -> bool {
    queue.pending.iter().any(|req| req.request_id == request_id)
        || queue.awaiting.contains_key(&request_id)
        || queue
            .terminal
            .iter()
            .any(|item| item.request_id == request_id)
}

/// 入队并返回（新请求, 被容量淘汰的最旧请求）。淘汰只发生在未交付队列：
/// `awaiting` 已让出队首，不会阻塞新导航。
fn enqueue_workbench_nav_inner(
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
                return Err(AppError::Validation(
                    "导航请求编号必须为正整数".to_string(),
                ));
            }
            if nav_request_known(&queue, id) {
                return Err(AppError::Validation(format!(
                    "导航请求编号重复: {id}"
                )));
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

fn enqueue_workbench_nav(
    target: WorkbenchNavTarget,
    request_id: Option<i64>,
) -> AppResult<WorkbenchNavRequest> {
    Ok(enqueue_workbench_nav_inner(target, request_id)?.0)
}

/// 读取队首并清理超时 awaiting。只**读取**、不弹出：工作台可能因 StrictMode
/// 双执行/页面重载在拉取后立即销毁，弹出的请求会随之丢失。请求只在
/// `workbench_nav_ack` 回执后移出；工作台按 requestId 去重，重复拉取不会重复执行。
fn take_pending_workbench_nav_with_expired() -> (Option<WorkbenchNavRequest>, Vec<i64>) {
    let mut queue = WORKBENCH_NAV
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let expired = prune_workbench_nav_locked(&mut queue, Instant::now());
    (queue.pending.front().cloned(), expired)
}

fn take_pending_workbench_nav() -> Option<WorkbenchNavRequest> {
    take_pending_workbench_nav_with_expired().0
}

/// 回执后移除同号请求（含已进入 awaiting 的请求）。
fn clear_pending_workbench_nav(request_id: i64) {
    if let Ok(mut queue) = WORKBENCH_NAV.lock() {
        queue.pending.retain(|req| req.request_id != request_id);
        queue.awaiting.remove(&request_id);
    }
}

/// 应用一次回执。返回 `(是否广播, 本次超时失效的编号)`。
///
/// - `pending`：把请求从交付队列移入 awaiting；后续请求可继续推进。
/// - 终态：移出 pending/awaiting 并登记 terminal；同号重复回执不再广播。
fn apply_workbench_nav_ack_locked(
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
fn drain_workbench_nav_requests() -> Vec<WorkbenchNavRequest> {
    let mut queue = WORKBENCH_NAV
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut requests: Vec<WorkbenchNavRequest> = queue.pending.drain(..).collect();
    requests.extend(queue.awaiting.drain().map(|(_, item)| item.request));
    queue.terminal.clear();
    requests
}

fn clear_workbench_nav_queue() {
    drop(drain_workbench_nav_requests());
}

/// 广播导航回执；主窗口不存在时忽略（没有接收方不是错误）。
fn emit_nav_ack_event(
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
                error,
            },
        );
    }
}

const SETTING_RECT: &str = "workspace_window_rect";
const MAIN_LABEL: &str = "main";
const SAVE_THROTTLE: Duration = Duration::from_millis(500);
// 窗口尺寸/最小尺寸/屏幕降级统一由 `window_layout` 给出（唯一事实源）：
// 1180×760 的旧默认与 880×600 的旧最小尺寸在 125% DPI 下实际只剩 704/480 DIP，
// 是顶栏控件挤压与三栏重叠的根因。这里不再保留第二份数字。

/// 启动揭示超时：窗口在启动时**隐藏创建**，等前端首帧就绪（`workbench_ui_ready`）
/// 后才 show，避免用户先看到空白窗口。开发态 Vite 冷加载可能 3–6s，因此超时给到
/// 8s；超时仍强制显示并写诊断，保证应用不会「无窗口、无反馈」。
const STARTUP_REVEAL_TIMEOUT: Duration = Duration::from_secs(8);

/// 启动揭示待办：仅启动路径置位，由工作台前端的 `workbench_ui_ready` 消费。
static STARTUP_REVEAL: AtomicBool = AtomicBool::new(false);

/// 待兑现的最大化：几何恢复时为 `maximized=true`，但**必须等窗口可见后再最大化**。
/// 在隐藏窗口上最大化会让 Windows 把「还原矩形」记成窗口创建时的默认级联位置，
/// 之后点还原会跳到屏幕中间而不是用户保存的位置（真机复现过 370,130 → 160,130）。
static STARTUP_MAXIMIZE: AtomicBool = AtomicBool::new(false);

/// 创建/聚焦串行化：启动、快捷入口、托盘与第二实例可能并发到达。
/// Tauri 对重复 label 会直接报错，这里先串行再二次检查，保证「工作台唯一」。
static OPEN_LOCK: Mutex<()> = Mutex::new(());

/// 进程内单调时钟起点：给「揭示后立刻失焦」与「用户真的点到别处」提供可比较的时间。
static MONO_T0: OnceLock<Instant> = OnceLock::new();

/// 本次工作台创建时刻（毫秒，相对 `MONO_T0`）：`workbench_ui_ready` 用它记录首帧耗时。
/// 0 表示本轮没有创建（聚焦已有窗口）。
static WORKBENCH_CREATED_MS: AtomicU64 = AtomicU64::new(0);

/// 揭示后至少持续聚焦这么久，才把这次失焦当成「用户点到窗口外面」。
/// 启动揭示经常被 Windows 前台锁拒绝：窗口只会得到一次瞬时的
/// `Focused(true) → Focused(false)`，若照常收起，刚显示的工作台会被立刻
/// 最小化到 (-25600,-25600)，用户在任务栏之外什么都看不到。
const COLLAPSE_MIN_FOCUS_MS: u64 = 2_000;

fn mono_ms() -> u64 {
    MONO_T0.get_or_init(Instant::now).elapsed().as_millis() as u64
}

/// 新建窗口后何时显示：手动打开立刻显示（用户已经点了按钮，空白等待不可接受）；
/// 启动路径等前端首帧就绪后再显示。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OpenReveal {
    Immediate,
    WhenReady,
}

/// 窗口几何（物理像素）。`maximized` 与正常矩形一起保存，恢复时先还原矩形再最大化。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
struct WorkspaceGeometry {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    #[serde(default)]
    maximized: bool,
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
struct WorkArea {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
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
fn normalize_ack_status(ok: bool, pending: bool, status: Option<&str>) -> AppResult<String> {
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
        other => Err(AppError::Validation(format!(
            "未知的导航回执状态: {other}"
        ))),
    }
}

static LAST_GEOMETRY_SAVE: LazyLock<Mutex<Option<Instant>>> = LazyLock::new(|| Mutex::new(None));

/// 关闭路径等待几何落库的上限。超过就不阻塞销毁：快照已在内存队列里，
/// 后台线程继续写，快速重开也优先读内存值，不会读到过期几何。
const CLOSE_GEOMETRY_WAIT: Duration = Duration::from_millis(300);
/// 应用退出等待上限：退出前必须尽力落盘（进程结束后内存队列随之消失）。
const EXIT_GEOMETRY_WAIT: Duration = Duration::from_millis(2_000);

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
struct GeometryStage {
    /// 待落库的最新快照；None = 已全部持久化。
    pending: Option<WorkspaceGeometry>,
    /// 每次暂存自增；写入线程据此判断「写完后是否又有更新」。
    revision: u64,
    /// 已成功落库到的 revision。
    persisted: u64,
    /// 写入线程是否已启动（只启动一次）。
    writer_started: bool,
    /// 最近一次写入失败原因（关闭路径据此区分「排队中」与「真失败」）。
    last_error: Option<String>,
}

static GEOMETRY_STAGE: LazyLock<(Mutex<GeometryStage>, Condvar)> =
    LazyLock::new(|| (Mutex::new(GeometryStage::default()), Condvar::new()));

fn assert_main_or_workspace(window: &WebviewWindow) -> AppResult<()> {
    match window.label() {
        MAIN_LABEL | WINDOW_LABEL => Ok(()),
        _ => Err(AppError::Validation(
            "该命令仅限主窗口或工作空间窗口调用".to_string(),
        )),
    }
}

/// 读取几何：走只读连接池，绝不再和正文写入抢写连接锁。
fn read_geometry(db: &Db) -> Option<WorkspaceGeometry> {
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
fn pending_geometry() -> Option<WorkspaceGeometry> {
    let (lock, _) = &*GEOMETRY_STAGE;
    lock.lock().ok().and_then(|stage| stage.pending)
}

fn geometry_last_error() -> Option<String> {
    let (lock, _) = &*GEOMETRY_STAGE;
    lock.lock().ok().and_then(|stage| stage.last_error.clone())
}

/// 暂存一份快照并唤醒写入线程。返回本次 revision（0 = 锁中毒，未暂存）。
fn stage_geometry(geometry: WorkspaceGeometry) -> u64 {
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
fn ensure_geometry_writer(db: Arc<Db>) {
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
fn geometry_writer_loop(db: Arc<Db>) {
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
fn record_geometry_failure(message: Option<String>) {
    let (lock, cv) = &*GEOMETRY_STAGE;
    if let Ok(mut stage) = lock.lock() {
        stage.last_error = message;
        cv.notify_all();
    }
}

/// 等待队列清空（关闭 = 短等待；退出 = 长等待）。返回是否已全部落库。
fn wait_geometry_drain(timeout: Duration) -> bool {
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
fn resolve_geometry_snapshot(app: &AppHandle, win: &WebviewWindow) -> Option<WorkspaceGeometry> {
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
fn pick_restore_area(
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

fn visible_area(rect: &WorkspaceGeometry, monitor: &tauri::Monitor) -> f64 {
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
fn clamp_into_area(
    area: WorkArea,
    rect: WorkspaceGeometry,
    scale: f64,
) -> (PhysicalSize<u32>, PhysicalPosition<i32>) {
    let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let plan = window_layout::plan_for_area(Some((
        area.width as f64 / scale,
        area.height as f64 / scale,
    )));
    let margin = (window_layout::WORK_AREA_MARGIN * scale).round() as i32;
    let max_w = (area.width - margin * 2).max(1);
    let max_h = (area.height - margin * 2).max(1);
    let min_w = ((plan.min.width * scale).round() as i32).min(max_w);
    let min_h = ((plan.min.height * scale).round() as i32).min(max_h);
    let w = (rect.w as i32).clamp(min_w.max(1), max_w);
    let h = (rect.h as i32).clamp(min_h.max(1), max_h);
    let max_x = area.x + (area.width - w).max(0);
    let max_y = area.y + (area.height - h).max(0);
    let x = rect.x.clamp(area.x, max_x);
    let y = rect.y.clamp(area.y, max_y);
    (PhysicalSize::new(w as u32, h as u32), PhysicalPosition::new(x, y))
}

fn restore_geometry(app: &AppHandle, win: &WebviewWindow, db: &Db) {
    let scale = win.scale_factor().unwrap_or(1.0);
    // 快速关闭后重开：内存快照可能还没落库，优先它才不读到过期几何。
    let Some(saved) = pending_geometry().or_else(|| read_geometry(db)) else {
        // 首次打开：按**当前显示器工作区**给出默认尺寸（DIP），再居中。
        // 旧实现按物理像素写 1180×760：125% 缩放下实际是 944×608 DIP，
        // 首次打开就低于最小尺寸，窗口被系统钳制后位置还会偏离中心。
        let plan = window_layout::plan_for_window(win);
        if let Err(error) = win.set_size(plan.default_logical()) {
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

fn geometry_from_window(win: &WebviewWindow) -> Option<WorkspaceGeometry> {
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
fn save_geometry(app: &AppHandle, win: &WebviewWindow, force: bool) {
    if !force {
        let Ok(mut last) = LAST_GEOMETRY_SAVE.lock() else {
            return;
        };
        let now = Instant::now();
        if last.map(|t| now.duration_since(t) < SAVE_THROTTLE).unwrap_or(false) {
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
fn sync_workbench_frame(win: &WebviewWindow) -> bool {
    let maximized = win.is_maximized().unwrap_or(false);
    let radius = effective_workbench_radius(workbench_radius(), maximized);
    let corner = workbench_corner();
    let size = win
        .outer_size()
        .unwrap_or(PhysicalSize { width: 0, height: 0 });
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

/// 失焦后延迟复核的等待：让最小化/任务栏动作先稳定下来，避免把「用户自己最小化」
/// 误判成「点击窗口外」而重复收起（见 `attach_events` 的 `Focused(false)` 分支）。
const COLLAPSE_ON_BLUR_DELAY: Duration = Duration::from_millis(120);

fn attach_events(app: &AppHandle, win: &WebviewWindow) {
    let app = app.clone();
    let w = win.clone();
    // 失焦收起（见下方 `Focused` 分支）：只有真正拿到过焦点的窗口才参与判定。
    // 窗口以 `visible(false)` 创建，揭示时若前台被其他应用占着，会直接收到一次
    // `Focused(false)`——那不是用户在窗口外点击，不能把刚揭示的窗口收起。
    let was_focused = Arc::new(AtomicBool::new(false));
    // 这次聚焦持续了多久：启动揭示的瞬时激活不算「用户进入了工作台」。
    let focused_at_ms = Arc::new(AtomicU64::new(0));
    win.on_window_event(move |event| match event {
        tauri::WindowEvent::Focused(true) => {
            was_focused.store(true, Ordering::SeqCst);
            focused_at_ms.store(mono_ms(), Ordering::SeqCst);
        }
        // 未置顶 = 浮层语义：点击窗口外（前台换到别的进程）即收起；置顶 = 常驻最前。
        // 收起用最小化而不是 `hide()`：任务栏按钮与 Alt-Tab 身份都保留，点任务栏即可回来，
        // 不会出现「窗口从任务栏消失、只能靠托盘找」的失联状态。
        // 复核放在 120ms 之后（主线程）：最小化/任务栏动作会**先失焦**再改窗口状态，
        // 前台句柄也可能晚一拍才更新；立即收起会把「最小化」变成「已经最小化」的重复判定。
        tauri::WindowEvent::Focused(false) => {
            if !was_focused.swap(false, Ordering::SeqCst) {
                return;
            }
            // 只持续了一瞬的聚焦是揭示过程被前台锁打断，不是「用户点到别处」。
            // 必须在这里就判掉：否则刚显示的窗口会在 120ms 后被自己最小化。
            let focused_for_ms = mono_ms().saturating_sub(focused_at_ms.load(Ordering::SeqCst));
            if focused_for_ms < COLLAPSE_MIN_FOCUS_MS {
                return;
            }
            if w.is_always_on_top().unwrap_or(false) {
                return;
            }
            // 线程里只带 `AppHandle`，窗口在主线程按 label 重新取（不跨线程移动窗口对象）。
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(COLLAPSE_ON_BLUR_DELAY);
                let app_for_main = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let w = match app_for_main.get_webview_window(WINDOW_LABEL) {
                        Some(w) => w,
                        // 窗口已被关闭/销毁：没有可收起的对象。
                        None => return,
                    };
                    // 判定拆成纯函数（`decide_blur_collapse`）：窗口自身状态 + 前台窗口分类。
                    // 已重新聚焦 / 已被最小化 / 期间被置顶 / 已不可见都不是「点击窗口外」；
                    // 前台是本进程窗口（原生对话框、快速捕获、右键菜单、通知）或外部
                    // 临时浮层（截图工具覆盖层、系统浮出面板）也不是用户主动离开工作台。
                    let probe = foreground_probe();
                    let decision = decide_blur_collapse(
                        probe.as_ref(),
                        w.is_focused().unwrap_or(false),
                        w.is_minimized().unwrap_or(false),
                        w.is_always_on_top().unwrap_or(false),
                        w.is_visible().unwrap_or(false),
                    );
                    log_blur_decision(decision, probe.as_ref());
                    if decision == BlurCollapseDecision::Minimize {
                        // 最小化到任务栏：任务栏按钮保留，点按钮即可回来（不像 `hide()` 那样断掉入口）。
                        let _ = w.minimize();
                    }
                });
            });
        }
        tauri::WindowEvent::CloseRequested { api, .. } => {
            // 关闭策略（2026-11-22）：`window_close_behavior = quit_app` 时，
            // 工作台的关闭入口（自绘 X 经前端 quitApp 命令、Alt+F4 经本事件）
            // 统一转入 request_exit：prevent_close 后由退出握手（app-before-exit
            // 正文保存 + 管线排空）完成收尾，保存失败会取消退出并广播
            // app-exit-blocked。前端关闭协调器在该模式下不拦截（见
            // workbenchCloseGuard 的 `isQuitExit`），两条入口不会互相竞争。
            if app
                .try_state::<Arc<Db>>()
                .map(|db| crate::commands::settings::window_close_behavior_is_quit(db.inner()))
                .unwrap_or(false)
            {
                api.prevent_close();
                tracing::info!(label = WINDOW_LABEL, "CLOSE_REQUESTED_QUIT_APP");
                crate::diagnostics::event(
                    crate::diagnostics::DiagLevel::Info,
                    "workbench",
                    "window-close",
                    "requested-quit-app",
                )
                .window(WINDOW_LABEL)
                .message("CLOSE_REQUESTED_QUIT_APP".to_string())
                .emit();
                crate::request_exit(&app);
                return;
            }
            // 关闭按钮 / Alt+F4：保存几何后正常销毁；不在这里 prevent_close。
            // 正文保存门禁由 WorkbenchShell 的 onCloseRequested 前端握手负责：
            // 有脏稿时同步 preventDefault → await flush → 成功后才二次 close；
            // 失败保持窗口。Rust 若同时 prevent_close 会与前端二次 close 竞争。
            //
            // 关闭专项诊断（2026-11-19）：终端 tracing 是主证据，四段日志用来区分
            // 「按钮没触发 close」、「触发但几何快照/落库卡住」、「销毁事件未到」。
            // Alt+F4 与自绘按钮共用本事件，两者都会走到这里。
            //
            // 顺序约束（P0）：快照只做 Win32 查询 + 内存判断，**不在主线程写库**；
            // 落库交给后台线程，最多等 CLOSE_GEOMETRY_WAIT 就放行销毁。
            tracing::info!(label = WINDOW_LABEL, "CLOSE_REQUESTED");
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Info,
                "workbench",
                "window-close",
                "requested",
            )
            .window(WINDOW_LABEL)
            .message("CLOSE_REQUESTED".to_string())
            .emit();

            let snapshot_started = Instant::now();
            tracing::info!(label = WINDOW_LABEL, "CLOSE_GEOMETRY_SNAPSHOT_STARTED");
            // 先通知诊断中心（非阻塞入队），再取快照：即使快照异常也能留下起点。
            let snapshot = resolve_geometry_snapshot(&app, &w);
            tracing::info!(
                label = WINDOW_LABEL,
                duration_ms = snapshot_started.elapsed().as_millis() as u64,
                has_geometry = snapshot.is_some(),
                "CLOSE_GEOMETRY_SNAPSHOT_COMPLETED"
            );

            let Some(geometry) = snapshot else {
                tracing::warn!(label = WINDOW_LABEL, "CLOSE_GEOMETRY_PERSIST_SKIPPED");
                crate::diagnostics::event(
                    crate::diagnostics::DiagLevel::Warn,
                    "workbench",
                    "window-close",
                    "geometry-unavailable",
                )
                .window(WINDOW_LABEL)
                .message("CLOSE_GEOMETRY_PERSIST_SKIPPED".to_string())
                .emit();
                return;
            };

            let persist_started = Instant::now();
            tracing::info!(label = WINDOW_LABEL, "CLOSE_GEOMETRY_PERSIST_STARTED");
            match app.try_state::<Arc<Db>>() {
                Some(db) => {
                    ensure_geometry_writer(db.inner().clone());
                    let revision = stage_geometry(geometry);
                    let drained = wait_geometry_drain(CLOSE_GEOMETRY_WAIT);
                    let duration_ms = persist_started.elapsed().as_millis() as u64;
                    if drained {
                        tracing::info!(
                            label = WINDOW_LABEL,
                            duration_ms,
                            revision,
                            "CLOSE_GEOMETRY_PERSIST_COMPLETED"
                        );
                        crate::diagnostics::event(
                            crate::diagnostics::DiagLevel::Info,
                            "workbench",
                            "window-close",
                            "geometry-persisted",
                        )
                        .window(WINDOW_LABEL)
                        .message("CLOSE_GEOMETRY_PERSIST_COMPLETED".to_string())
                        .metadata("durationMs", serde_json::json!(duration_ms))
                        .emit();
                    } else if let Some(error) = geometry_last_error() {
                        // 真失败：写入线程报错且队列仍未清空。数据仍在内存里，
                        // 但必须如实记录，不能把「没写进去」说成完成。
                        tracing::warn!(
                            label = WINDOW_LABEL,
                            duration_ms,
                            revision,
                            error = %error,
                            "CLOSE_GEOMETRY_PERSIST_FAILED"
                        );
                        crate::diagnostics::event(
                            crate::diagnostics::DiagLevel::Warn,
                            "workbench",
                            "window-close",
                            "geometry-persist-failed",
                        )
                        .window(WINDOW_LABEL)
                        .message("CLOSE_GEOMETRY_PERSIST_FAILED".to_string())
                        .metadata("durationMs", serde_json::json!(duration_ms))
                        .emit();
                    } else {
                        // 排队未完成：不是失败，后台继续写；关窗不被它拖住。
                        tracing::warn!(
                            label = WINDOW_LABEL,
                            duration_ms,
                            revision,
                            "CLOSE_GEOMETRY_PERSIST_DEFERRED"
                        );
                    }
                }
                None => {
                    tracing::warn!(label = WINDOW_LABEL, "CLOSE_GEOMETRY_PERSIST_FAILED");
                    crate::diagnostics::event(
                        crate::diagnostics::DiagLevel::Warn,
                        "workbench",
                        "window-close",
                        "geometry-persist-failed",
                    )
                    .window(WINDOW_LABEL)
                    .message("CLOSE_GEOMETRY_PERSIST_FAILED".to_string())
                    .emit();
                }
            }
        }
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
            save_geometry(&app, &w, false);
            // 尺寸/DPI/最大化状态变化后按新的物理像素重算区域，否则区域会停在
            // 旧尺寸上把内容裁掉（主窗同样契约，见 `window_shape::apply`）。
            let _ = sync_workbench_frame(&w);
        }
        tauri::WindowEvent::Destroyed => {
            // 关闭专项诊断：CLOSE_REQUESTED 之后是否真的走到销毁（含 Alt+F4 对照）。
            tracing::info!(label = WINDOW_LABEL, "WINDOW_DESTROYED");
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Info,
                "workbench",
                "window-close",
                "destroyed",
            )
            .window(WINDOW_LABEL)
            .message("WINDOW_DESTROYED".to_string())
            .emit();
            // 工作台专属状态必须随窗口销毁一起清掉：否则下次创建（或句柄被系统
            // 复用时）会命中旧几何指纹/旧区域缓存，新窗口停在上一轮的裁剪形状上。
            reset_workbench_frame_state();
            if let Ok(h) = w.hwnd() {
                crate::window_shape::forget_window(h.0 as isize);
                crate::window_shadow::detach(h.0 as isize);
            }
            // 窗口销毁后不再有待兑现的启动揭示（避免 watchdog 对已销毁窗口 show）。
            STARTUP_REVEAL.store(false, Ordering::SeqCst);
            // 窗口销毁后队列里的请求已无接收方：逐个以 cancelled 收敛，
            // 调用方不会永久停在 pending；同时避免下次打开执行过期导航。
            for request in drain_workbench_nav_requests() {
                emit_nav_ack_event(
                    &app,
                    request.request_id,
                    ACK_STATUS_CANCELLED,
                    Some("工作台窗口已关闭，导航已取消".to_string()),
                );
            }
            if let Some(main) = app.get_webview_window(MAIN_LABEL) {
                let _ = main.emit(EVENT_WINDOW_CLOSED, ());
            }
        }
        _ => {}
    });
}

// ── 失焦收起判定（纯函数）──────────────────────────────────────────────
//
// 背景（2026-11-29，Snipaste 截图期间工作台被最小化到任务栏）：
// 「点击窗口外即收起」原先只区分「前台是否本进程」。截图工具的**临时覆盖层**
//（截图期间全屏置顶，Ctrl+C / Esc 结束时销毁）属于别的进程，被误判成
//「用户离开了工作台」：工作台在覆盖层背后被最小化，截图结束才暴露出来。
// 鼠标可能根本没有点过工作台外面——用户只是在截屏。
//
// 判定改为组合识别：窗口自身状态（复核时已重新获焦/已最小化/期间置顶/已不可见）
// 优先；其后按前台窗口的**进程身份 + 扩展样式 + 覆盖范围**区分「用户真的去了别处」
// 与「临时浮层 / 自身窗口」。真实外部交互语义不变：点击桌面、任务栏或普通应用窗口
// 仍然收起。
//
// Windows 平台限制（如实记录）：失焦瞬间无法确定浮层会驻留多久，因此只有
// **铺满整块显示器**的覆盖层（截图选区层、录屏/投屏全屏层）按浮层保持；任务栏
// （实测 Shell_TrayWnd 为 TOOLWINDOW+TOPMOST，0x88）与置顶小窗（截图贴图、画中画）
// 不满足覆盖条件，仍按「点击窗口外」收起。浮层关闭后前台通常回到工作台，窗口
// 重新获焦并重新武装判定。若真实 Snipaste 覆盖层不属于下列任一形态（待授权
// 验证），分类型需按实测收紧。

/// 前台窗口元数据：进程身份 + 扩展样式位 + 覆盖范围。
#[derive(Debug, Clone)]
pub struct ForegroundProbe {
    pub hwnd: isize,
    pub pid: u32,
    pub own_process: bool,
    pub exe: String,
    pub class_name: String,
    pub ex_toolwindow: bool,
    pub ex_noactivate: bool,
    pub ex_layered: bool,
    pub ex_topmost: bool,
    /// UWP 挂起等系统「隐身」窗口：不可交互。
    pub cloaked: bool,
    pub visible: bool,
    /// 窗口矩形覆盖所在显示器完整边界（截屏覆盖层、全屏浮层的典型形态）。
    pub covers_monitor: bool,
}

impl ForegroundProbe {
    /// 单行诊断字符串：只含窗口元数据，不含窗口标题/剪贴板正文/截图内容。
    fn trace_string(&self) -> String {
        format!(
            "hwnd=0x{:x} pid={} own={} exe={} class={} style=[{}{}{}{}] cloaked={} visible={} fullscreen={}",
            self.hwnd,
            self.pid,
            self.own_process,
            if self.exe.is_empty() { "?" } else { &self.exe },
            if self.class_name.is_empty() { "?" } else { &self.class_name },
            if self.ex_toolwindow { "TOOLWINDOW " } else { "" },
            if self.ex_noactivate { "NOACTIVATE " } else { "" },
            if self.ex_layered { "LAYERED " } else { "" },
            if self.ex_topmost { "TOPMOST " } else { "" },
            self.cloaked,
            self.visible,
            self.covers_monitor,
        )
    }
}

/// 失焦收起的最终动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlurCollapseDecision {
    Minimize,
    Skip(&'static str),
}

impl BlurCollapseDecision {
    fn reason(self) -> &'static str {
        match self {
            Self::Minimize => "minimize",
            Self::Skip(reason) => reason,
        }
    }
}

/// 失焦收起判定（纯函数）：窗口自身状态 → 前台目标分类，顺序即优先级。
///
/// 收起只在「前台是普通应用窗口/桌面且工作台自身状态正常」时发生；
/// 重新获焦、主动最小化/置顶、已隐藏、本进程窗口、临时浮层都保持窗口。
pub fn decide_blur_collapse(
    probe: Option<&ForegroundProbe>,
    focused: bool,
    minimized: bool,
    always_on_top: bool,
    visible: bool,
) -> BlurCollapseDecision {
    if focused {
        return BlurCollapseDecision::Skip("refocused");
    }
    if minimized {
        return BlurCollapseDecision::Skip("already-minimized");
    }
    if always_on_top {
        return BlurCollapseDecision::Skip("always-on-top");
    }
    if !visible {
        return BlurCollapseDecision::Skip("hidden");
    }
    let Some(probe) = probe else {
        // 前台探测失败的过渡态：不臆断「用户离开」，保持窗口。
        return BlurCollapseDecision::Skip("foreground-unknown");
    };
    if probe.own_process {
        // 原生文件对话框、快速捕获、右键菜单、通知等自身窗口。
        return BlurCollapseDecision::Skip("own-process-window");
    }
    if probe.cloaked {
        return BlurCollapseDecision::Skip("cloaked-window");
    }
    if probe.ex_noactivate {
        return BlurCollapseDecision::Skip("noactivate-overlay");
    }
    // 全屏覆盖是「临时覆盖层」的关键判据：任务栏（Shell_TrayWnd）同样带
    // TOOLWINDOW+TOPMOST（实测 exstyle 0x88），但只占屏幕边缘，点击任务栏仍应收起；
    // 截图工具的选区覆盖层铺满整块显示器，才按浮层处理。
    if probe.ex_toolwindow && probe.covers_monitor {
        return BlurCollapseDecision::Skip("toolwindow-fullscreen-overlay");
    }
    if probe.ex_topmost && probe.covers_monitor {
        // 未带 TOOLWINDOW 的置顶全屏浮层（部分截图/录屏工具的实现）。
        return BlurCollapseDecision::Skip("topmost-fullscreen-overlay");
    }
    BlurCollapseDecision::Minimize
}

/// 每次失焦判定的审计日志：一行，含决策原因与前台窗口元数据。
/// 只在失焦事件（用户级频率）输出，不轮询、不含窗口标题。
fn log_blur_decision(decision: BlurCollapseDecision, probe: Option<&ForegroundProbe>) {
    tracing::info!(
        label = WINDOW_LABEL,
        reason = decision.reason(),
        foreground = %probe.map(ForegroundProbe::trace_string).unwrap_or_else(|| "none".to_string()),
        "BLUR_COLLAPSE_DECISION"
    );
}

/// 读取前台窗口元数据；无前台或探测失败返回 None（只读，不抢焦点）。
#[cfg(windows)]
pub fn foreground_probe() -> Option<ForegroundProbe> {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetWindowLongW, GetWindowRect, IsWindowVisible, GWL_EXSTYLE, WS_EX_LAYERED,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    };
    let hwnd = crate::navigation::window_manager::foreground_window();
    if hwnd == 0 {
        return None;
    }
    let pid = crate::clipboard::platform::window_pid(hwnd)?;
    let exe = crate::navigation::window_manager::exe_path_of(pid)
        .map(|path| {
            std::path::Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default()
        })
        .unwrap_or_default();
    let (class_name, exstyle, visible, cloaked, covers_monitor) = unsafe {
        let mut cls = [0u16; 64];
        let cn = GetClassNameW(hwnd as HWND, cls.as_mut_ptr(), 64);
        let class_name = String::from_utf16_lossy(&cls[..cn.max(0) as usize]);
        let exstyle = GetWindowLongW(hwnd as HWND, GWL_EXSTYLE);
        let visible = IsWindowVisible(hwnd as HWND) != 0;
        let mut cloaked: u32 = 0;
        let hr = DwmGetWindowAttribute(
            hwnd as HWND,
            DWMWA_CLOAKED as u32,
            &mut cloaked as *mut u32 as *mut core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
        let mut rect: RECT = std::mem::zeroed();
        let has_rect = GetWindowRect(hwnd as HWND, &mut rect) != 0;
        let monitor = MonitorFromWindow(hwnd as HWND, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        let has_monitor = !monitor.is_null() && GetMonitorInfoW(monitor, &mut info) != 0;
        let covers_monitor = has_rect
            && has_monitor
            && rect.left <= info.rcMonitor.left
            && rect.top <= info.rcMonitor.top
            && rect.right >= info.rcMonitor.right
            && rect.bottom >= info.rcMonitor.bottom;
        (
            class_name,
            exstyle,
            visible,
            hr == 0 && cloaked != 0,
            covers_monitor,
        )
    };
    Some(ForegroundProbe {
        hwnd,
        pid,
        own_process: pid == std::process::id(),
        exe,
        class_name,
        ex_toolwindow: exstyle & (WS_EX_TOOLWINDOW as i32) != 0,
        ex_noactivate: exstyle & (WS_EX_NOACTIVATE as i32) != 0,
        ex_layered: exstyle & (WS_EX_LAYERED as i32) != 0,
        ex_topmost: exstyle & (WS_EX_TOPMOST as i32) != 0,
        cloaked,
        visible,
        covers_monitor,
    })
}

#[cfg(not(windows))]
pub fn foreground_probe() -> Option<ForegroundProbe> {
    None
}

/// 打开计划：工作台标签存在时只能聚焦，不存在时才允许创建。
///
/// 这是「工作台唯一」的判定点：启动、手动打开、托盘/胶囊转发与第二实例全部经
/// `open_or_focus_workbench` 的同一把锁 + 同一条计划，不会出现两个完整工作台。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WorkbenchOpenPlan {
    FocusExisting,
    CreateNew,
}

fn plan_workbench_open(has_existing_window: bool) -> WorkbenchOpenPlan {
    if has_existing_window {
        WorkbenchOpenPlan::FocusExisting
    } else {
        WorkbenchOpenPlan::CreateNew
    }
}

/// 显示并聚焦工作台（幂等）：已可见时只聚焦，最小化时先还原。
/// 保存的最大化状态在这里兑现——先 show 再 maximize，保证系统记录的还原矩形
/// 是用户保存的窗口位置，而不是隐藏创建时的默认位置。
fn reveal_workbench(win: &WebviewWindow) -> AppResult<()> {
    let _ = win.unminimize();
    if !win.is_visible().unwrap_or(false) {
        win.show()?;
    }
    if STARTUP_MAXIMIZE.swap(false, Ordering::SeqCst) {
        if let Err(error) = win.maximize() {
            tracing::warn!("恢复工作台最大化状态失败: {error}");
        }
    }
    let _ = win.set_focus();
    tracing::info!(label = WINDOW_LABEL, "WORKBENCH_REVEALED");
    Ok(())
}

/// 启动揭示超时兜底：前端崩溃/白屏时窗口不能永远隐藏。
fn spawn_startup_reveal_watchdog(app: AppHandle) {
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
        if let Some(win) = app.get_webview_window(WINDOW_LABEL) {
            if let Err(error) = reveal_workbench(&win) {
                tracing::warn!("超时后显示工作台失败: {error}");
            }
        }
    });
}

/// 打开失败时把用户带回可用界面：显示主面板（快捷工具面板职责仍在），
/// 并广播明确错误文案——绝不静默停在旧界面还宣称启动成功。
pub(crate) fn fallback_to_main(app: &AppHandle, message: &str) {
    tracing::warn!(%message, "回退主面板");
    // 记录「已经回退」这一事实：只有创建失败事件、没有回退事件时，
    // 诊断中心无法区分「失败但窗口已恢复可用」与「失败且用户无界面」。
    crate::diagnostics::event(
        crate::diagnostics::DiagLevel::Error,
        "workbench",
        "startup-fallback",
        "fallback",
    )
    .window(MAIN_LABEL)
    .status(crate::diagnostics::DiagStatus::Failed)
    .message(message.to_string())
    .emit();
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        crate::show_and_focus(&main);
        let _ = main.emit(
            EVENT_STARTUP_FAILED,
            serde_json::json!({ "message": message }),
        );
    }
}

/// 启动阶段打开大型工作台：依赖（DB/设置/托盘/快捷键）就绪后调用。
/// 窗口隐藏创建，等前端首帧就绪后再显示；失败由调用方走 `fallback_to_main`。
pub fn open_workbench_on_startup(app: &AppHandle, db: &Db) -> AppResult<bool> {
    let (created, _) = open_or_focus_workbench(app, db, None, None, None, OpenReveal::WhenReady)?;
    Ok(created)
}

/// 用户唤回工作台的统一入口（托盘左键 / 第二实例）：存在则聚焦，已关闭则重建。
///
/// 单实例回调运行在 `WM_COPYDATA` 的同步派发里（第二个实例最多等 10s），
/// 因此创建窗口投递到主线程消息循环的下一拍，不在 SendMessage 回调里嵌套
/// 创建 WebView。托盘左键（同步事件回调）同样走本函数：重建路径已投递到
/// 主线程，不在托盘回调里嵌套创建。需要**事务结果**的入口（托盘右键菜单）
/// 用 `open_or_focus_workbench_with_result`。
pub fn focus_or_open_workbench(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(WINDOW_LABEL) {
        STARTUP_REVEAL.store(false, Ordering::SeqCst);
        let _ = reveal_workbench(&win);
        return;
    }
    let app_for_main = app.clone();
    let posted = app.run_on_main_thread(move || {
        let app = app_for_main;
        let result = match app.try_state::<Arc<Db>>() {
            Some(db) => {
                open_or_focus_workbench(&app, &db, None, None, None, OpenReveal::Immediate)
                    .map(|_| ())
            }
            None => Err(AppError::Unavailable(
                "数据库尚未就绪，无法打开大型工作台".to_string(),
            )),
        };
        if let Err(error) = result {
            fallback_to_main(&app, &format!("大型工作台打开失败：{error}"));
        }
    });
    if let Err(error) = posted {
        fallback_to_main(app, &format!("大型工作台打开失败：{error}"));
    }
}

/// 打开/聚焦工作台并等待**真实结果**（托盘右键「打开完整工作台」等需要事务
/// 反馈的入口）。
///
/// 与 `focus_or_open_workbench`（fire-and-forget）共用同一条创建/聚焦路径，
/// 不复制第二套窗口创建逻辑：
/// - 窗口已存在：同步聚焦，立即成功；
/// - 窗口不存在：创建投递到主线程，oneshot 等待真实结果（有界 12s），
///   创建失败如实报错——调用方（菜单）据此保留行内反馈而不是假装成功。
pub async fn open_or_focus_workbench_with_result(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(WINDOW_LABEL) {
        STARTUP_REVEAL.store(false, Ordering::SeqCst);
        return reveal_workbench(&win).map_err(|error| error.to_string());
    }
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let app_for_main = app.clone();
    let posted = app.run_on_main_thread(move || {
        let app = app_for_main;
        let result = match app.try_state::<Arc<Db>>() {
            Some(db) => open_or_focus_workbench(&app, &db, None, None, None, OpenReveal::Immediate)
                .map(|_| ())
                .map_err(|error| error.to_string()),
            None => Err("数据库尚未就绪，无法打开大型工作台".to_string()),
        };
        // 调用方超时放弃后 rx 可能已关闭：发送失败只说明本次等待过期，
        // 窗口仍会按主线程闭包的结果继续创建/报错，不影响下一次请求。
        let _ = tx.send(result);
    });
    if let Err(error) = posted {
        return Err(format!("无法调度窗口创建：{error}"));
    }
    match tokio::time::timeout(std::time::Duration::from_secs(12), rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("窗口创建任务被取消".to_string()),
        Err(_) => Err("打开完整工作台超时，请重试".to_string()),
    }
}

/// 工作台前端首帧就绪：启动路径挂起的显示请求在这里兑现（手动打开时是 no-op）。
#[tauri::command]
pub fn workbench_ui_ready(window: WebviewWindow) -> AppResult<()> {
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
    .metadata("revealed", serde_json::json!(pending_startup || minimized || hidden))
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
fn sanitize_trace_text(value: &str, max: usize) -> String {
    value.chars().filter(|c| !c.is_control()).take(max).collect()
}

/// 关闭链路终端追踪：把前端阶段写进与 Rust 关闭日志同一个 `tracing` 流。
///
/// 为什么需要这条命令：前端 `logEvent` 只进诊断中心文件，终端看不到。关闭失败
/// 复盘要求 `CLOSE_GUARD_*` 与 `CLOSE_REQUESTED / CLOSE_GEOMETRY_* /
/// WINDOW_DESTROYED` 出现在同一条时间线上。
///
/// 安全边界：阶段名白名单、字段清洗截断、只允许工作台窗口调用。
#[tauri::command]
pub fn workbench_close_trace(window: WebviewWindow, payload: CloseTracePayload) -> AppResult<()> {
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
fn open_or_focus_workbench(
    app: &AppHandle,
    db: &Db,
    _project_id: Option<&str>,
    nav: Option<WorkbenchNavTarget>,
    request_id: Option<i64>,
    reveal: OpenReveal,
) -> AppResult<(bool, Option<i64>)> {
    // 串行化创建：并发调用都可能先看到「窗口不存在」，Tauri 会拒绝第二个 label。
    // 拿锁后二次读取，第二个调用者直接走聚焦路径（不会多建一个工作台）。
    let _guard = OPEN_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let existing = app.get_webview_window(WINDOW_LABEL);
    match plan_workbench_open(existing.is_some()) {
        WorkbenchOpenPlan::FocusExisting => {
            let existing = existing.ok_or_else(|| {
                AppError::Unavailable("工作台窗口状态不一致".to_string())
            })?;
            // 已存在即已加载（或正在加载）：启动挂起的揭示直接兑现，避免窗口隐形。
            STARTUP_REVEAL.store(false, Ordering::SeqCst);
            // 已有窗口的几何由它自己维护，不能让上一次创建遗留的最大化待办落到它身上。
            STARTUP_MAXIMIZE.store(false, Ordering::SeqCst);
            let _ = existing.unminimize();
            if !existing.is_visible().unwrap_or(false) {
                existing.show()?;
            }
            let _ = existing.set_focus();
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
                let _ = existing.eval(
                    "window.dispatchEvent(new Event('taskdock-workbench-nav-ping'))",
                );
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
    // 窗口尺寸规范：默认 1200×760 DIP、最小 960×600 DIP；显示器可用区不足时
    // 由 `window_layout` 动态降级（小屏仍能打开，布局交给响应式接管）。
    let plan = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| window_layout::plan_for_monitor(&monitor))
        .unwrap_or_else(|| window_layout::plan_for_area(None));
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
    .inner_size(plan.default.width, plan.default.height)
    .min_inner_size(plan.min.width, plan.min.height)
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
            .metadata("buildMs", serde_json::json!(mono_ms().saturating_sub(build_t0)))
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
            .metadata("buildMs", serde_json::json!(mono_ms().saturating_sub(build_t0)))
            .emit();
            return Err(error);
        }
    };

    attach_events(app, &win);
    // 四角缩放（2026-11-15）：区域裁剪把原生角热区裁掉后，前端
    // `WindowResizeGrips` 的 12px 命中层负责接住手势；缩放循环退出时系统会把
    // 光标重设成默认箭头，指针静止时不再有 WM_SETCURSOR，CSS cursor 无法重新
    // 生效（与主窗同一根因）。挂最小窗口过程补一次 SetCursor，不改几何。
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
                    tracing::warn!("工作台四角缩放松手光标恢复未安装");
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
            if let Err(e) = reveal_workbench(&win) {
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

    Ok((
        true,
        nav_request.as_ref().map(|request| request.request_id),
    ))
}

/// 打开/聚焦统一工作台并导航到结构化目标。
///
/// 只能由主窗口调用（胶囊与主面板都在该窗口内）；工作台窗口自身使用前端路由，
/// 不需要经由本命令。返回的 `requestId` 只代表**请求已受理**，调用方必须等待
/// `workbench-nav-ack` 事件才能判断导航是否真的成功。
#[tauri::command]
pub async fn workbench_open_window(
    app: AppHandle,
    window: WebviewWindow,
    db: State<'_, Arc<Db>>,
    target: Option<WorkbenchNavTarget>,
    project_id: Option<String>,
    request_id: Option<i64>,
) -> AppResult<WorkbenchOpenResult> {
    if window.label() != MAIN_LABEL {
        return Err(AppError::Validation(
            "工作台只能由主窗口打开".to_string(),
        ));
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
pub fn workbench_take_nav(window: WebviewWindow) -> AppResult<Option<WorkbenchNavRequest>> {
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
    window: WebviewWindow,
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
        return Err(AppError::Validation(
            "导航请求编号必须为正整数".to_string(),
        ));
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
    window: WebviewWindow,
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

/// 「在开发工作台打开」：校验工作空间与开发项目登记，显示主窗口并发出导航请求。
///
/// 返回 `requestId`：事件只是**请求**，主窗口解除胶囊/切页完成后必须用
/// `project_workspace_open_dev_workbench_ack` 回传真实结果（`EVENT_..._RESULT`）。
///
/// ## requestId 由调用方（工作空间窗口）生成
/// 若由本命令分配再通过返回值传给前端，主窗口的回执可能**先于**命令响应到达
/// 工作空间窗口，此时前端还没登记 requestId，回执会被当成过期消息丢弃，最终
/// 假超时。因此允许调用方在**发命令之前**生成并登记 requestId，再传进来；
/// 未传时仍用本进程的单调计数器（老调用方兼容）。
///
/// ## 不在这里写 `workbench_current_project`
/// 「切换当前开发项目」是导航事务的一部分：主窗口不存在、事件发送失败、被未保存
/// 草稿拦截、用户取消都不应改写上下文。上下文提交由主窗口在确认导航真正生效时
/// 完成，失败则由主窗口按原值回滚。
#[tauri::command]
pub fn project_workspace_open_dev_workbench(
    app: AppHandle,
    window: WebviewWindow,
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
            return Err(AppError::Validation(
                "导航请求编号必须为正整数".to_string(),
            ));
        }
    }
    // 主窗口不可用时直接失败：不修改任何上下文，也不返回「已受理」。
    let Some(main) = app.get_webview_window(MAIN_LABEL) else {
        return Err(AppError::NotFound(
            "主窗口不可用，无法打开开发工作台".to_string(),
        ));
    };
    let _ = main.unminimize();
    let _ = main.show();
    let _ = main.set_focus();
    let request_id = request_id.unwrap_or_else(next_dev_workbench_request_id);
    main.emit(
        EVENT_OPEN_DEV_WORKBENCH,
        OpenDevWorkbenchEvent {
            request_id,
            dev_project_id: dev_project_id.clone(),
        },
    )
    .map_err(|e| {
        AppError::Agent(format!("向主窗口发送打开请求失败：{e}"))
    })?;
    Ok(OpenDevWorkbenchRequest {
        request_id,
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
    window: WebviewWindow,
    request_id: i64,
    ok: bool,
    pending: bool,
    status: Option<String>,
    error: Option<String>,
) -> AppResult<()> {
    if window.label() != MAIN_LABEL {
        return Err(AppError::Validation(
            "该回执只能由主窗口发送".to_string(),
        ));
    }
    if request_id <= 0 {
        return Err(AppError::Validation(
            "导航请求编号必须为正整数".to_string(),
        ));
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

#[cfg(test)]
mod tests {
    use super::*;

    /// 导航队列是进程级全局状态：并行测试必须串行访问，否则互相清空/推进。
    static NAV_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// 外部普通应用窗口（桌面/记事本/浏览器）：无特殊扩展样式、非全屏。
    fn regular_probe() -> ForegroundProbe {
        ForegroundProbe {
            hwnd: 0x1000,
            pid: 4321,
            own_process: false,
            exe: "notepad.exe".into(),
            class_name: "Notepad".into(),
            ex_toolwindow: false,
            ex_noactivate: false,
            ex_layered: false,
            ex_topmost: false,
            cloaked: false,
            visible: true,
            covers_monitor: false,
        }
    }

    #[test]
    fn blur_collapse_minimizes_when_user_switches_to_regular_app() {
        // 语义基线：点击普通应用/桌面仍然收起（浮层语义不变）。
        let probe = regular_probe();
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, false, true),
            BlurCollapseDecision::Minimize
        );
    }

    #[test]
    fn blur_collapse_skips_own_process_windows() {
        // 原生文件对话框、快速捕获、右键菜单、通知等自身窗口不收起。
        let probe = ForegroundProbe {
            own_process: true,
            exe: "task-dock.exe".into(),
            class_name: "Tauri Window".into(),
            ..regular_probe()
        };
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, false, true),
            BlurCollapseDecision::Skip("own-process-window")
        );
    }

    #[test]
    fn blur_collapse_skips_toolwindow_overlay() {
        // Snipaste 等截图工具的选区覆盖层：全屏 TOOLWINDOW 临时浮层不收起。
        let probe = ForegroundProbe {
            ex_toolwindow: true,
            ex_layered: true,
            ex_topmost: true,
            covers_monitor: true,
            class_name: "Qt5152QWindowToolSaveBits".into(),
            ..regular_probe()
        };
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, false, true),
            BlurCollapseDecision::Skip("toolwindow-fullscreen-overlay")
        );
    }

    #[test]
    fn blur_collapse_still_minimizes_for_taskbar_like_toolwindow() {
        // 实测边界：任务栏 Shell_TrayWnd 的扩展样式是 TOOLWINDOW+TOPMOST（0x88），
        // 但不覆盖整块显示器。点击任务栏属于「离开工作台」，不能按浮层保持。
        let probe = ForegroundProbe {
            ex_toolwindow: true,
            ex_topmost: true,
            covers_monitor: false,
            class_name: "Shell_TrayWnd".into(),
            ..regular_probe()
        };
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, false, true),
            BlurCollapseDecision::Minimize
        );
    }

    #[test]
    fn blur_collapse_skips_noactivate_overlay() {
        // 不接收激活的覆盖层（部分录屏/贴图工具）：即使拿到前台也不收起。
        let probe = ForegroundProbe {
            ex_noactivate: true,
            ex_layered: true,
            ex_topmost: true,
            ..regular_probe()
        };
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, false, true),
            BlurCollapseDecision::Skip("noactivate-overlay")
        );
    }

    #[test]
    fn blur_collapse_skips_topmost_fullscreen_without_toolwindow() {
        // 未带 TOOLWINDOW 的置顶全屏浮层（部分截图录屏工具的实现）。
        let probe = ForegroundProbe {
            ex_topmost: true,
            covers_monitor: true,
            ..regular_probe()
        };
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, false, true),
            BlurCollapseDecision::Skip("topmost-fullscreen-overlay")
        );
    }

    #[test]
    fn blur_collapse_still_minimizes_for_topmost_window_not_fullscreen() {
        // 置顶小窗（画中画/悬浮播放器）不是覆盖层：保持「点击窗口外即收起」。
        let probe = ForegroundProbe {
            ex_topmost: true,
            covers_monitor: false,
            ..regular_probe()
        };
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, false, true),
            BlurCollapseDecision::Minimize
        );
    }

    #[test]
    fn blur_collapse_skips_cloaked_windows() {
        // UWP 挂起等系统隐身窗口不可交互，不能当成「用户去了别处」。
        let probe = ForegroundProbe {
            cloaked: true,
            ..regular_probe()
        };
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, false, true),
            BlurCollapseDecision::Skip("cloaked-window")
        );
    }

    #[test]
    fn blur_collapse_skips_when_foreground_unknown() {
        // 探测失败（过渡态）不臆断用户离开。
        assert_eq!(
            decide_blur_collapse(None, false, false, false, true),
            BlurCollapseDecision::Skip("foreground-unknown")
        );
    }

    #[test]
    fn blur_collapse_window_state_matrix_wins_over_foreground() {
        // 复核期间重新获焦 / 用户主动最小化 / 期间置顶 / 已隐藏：都不收起，
        // 且优先于前台分类（即使前台是普通应用窗口）。
        let probe = regular_probe();
        assert_eq!(
            decide_blur_collapse(Some(&probe), true, false, false, true),
            BlurCollapseDecision::Skip("refocused")
        );
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, true, false, true),
            BlurCollapseDecision::Skip("already-minimized")
        );
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, true, true),
            BlurCollapseDecision::Skip("always-on-top")
        );
        assert_eq!(
            decide_blur_collapse(Some(&probe), false, false, false, false),
            BlurCollapseDecision::Skip("hidden")
        );
    }

    #[test]
    fn blur_collapse_rapid_switch_uses_latest_foreground_classification() {
        // 快速切换：同一窗口状态，不同前台目标得到不同决策（分类无缓存/无粘滞）。
        let overlay = ForegroundProbe {
            ex_toolwindow: true,
            covers_monitor: true,
            ..regular_probe()
        };
        assert_eq!(
            decide_blur_collapse(Some(&overlay), false, false, false, true),
            BlurCollapseDecision::Skip("toolwindow-fullscreen-overlay")
        );
        assert_eq!(
            decide_blur_collapse(Some(&regular_probe()), false, false, false, true),
            BlurCollapseDecision::Minimize
        );
    }

    fn area() -> WorkArea {
        WorkArea {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1080,
        }
    }

    #[test]
    fn workbench_open_plan_reuses_the_single_workspace_window() {
        // 唯一性判定：标签已存在只能聚焦，绝不允许再建第二个完整工作台。
        assert_eq!(
            plan_workbench_open(true),
            WorkbenchOpenPlan::FocusExisting
        );
        assert_eq!(plan_workbench_open(false), WorkbenchOpenPlan::CreateNew);
        assert_eq!(WINDOW_LABEL, "workspace", "工作台标签是跨入口共享契约");
    }

    #[test]
    fn startup_reveal_is_not_pending_by_default() {
        // 只有启动路径会挂起显示请求；手动打开/已有窗口必须立即可见。
        assert!(!STARTUP_REVEAL.load(Ordering::SeqCst));
    }

    #[test]
    fn clamp_geometry_keeps_window_inside_work_area() {
        let (size, pos) = clamp_into_area(
            area(),
            WorkspaceGeometry {
                x: -3000,
                y: -500,
                w: 4000,
                h: 2000,
                maximized: false,
            },
            1.0,
        );
        assert!(size.width as i32 <= area().width);
        assert!(size.height as i32 <= area().height);
        assert!(pos.x >= area().x);
        assert!(pos.y >= area().y);
        assert!(pos.x + size.width as i32 <= area().x + area().width);
        assert!(pos.y + size.height as i32 <= area().y + area().height);
    }

    #[test]
    fn clamp_geometry_preserves_valid_position_and_size() {
        let rect = WorkspaceGeometry {
            x: -1800,
            y: 100,
            w: 1000,
            h: 700,
            maximized: false,
        };
        let (size, pos) = clamp_into_area(area(), rect, 1.0);
        assert_eq!(size.width, 1000);
        assert_eq!(size.height, 700);
        assert_eq!(pos.x, -1800);
        assert_eq!(pos.y, 100);
    }

    #[test]
    fn clamp_geometry_applies_min_size_in_dip_at_scale() {
        // 125% 缩放：保存的 1000×700 物理 = 800×560 DIP，低于 960×600 DIP 最小尺寸。
        // 必须放大到 1200×750 物理（= 960×600 DIP），不能把 1000×700 原样恢复。
        let rect = WorkspaceGeometry {
            x: 10,
            y: 10,
            w: 1000,
            h: 700,
            maximized: false,
        };
        let (size, _pos) = clamp_into_area(area(), rect, 1.25);
        assert_eq!(size.width, 1200);
        assert_eq!(size.height, 750);
    }

    #[test]
    fn clamp_geometry_respects_small_work_area_at_scale() {
        // 800×600 工作区（少量像素的远程桌面）：最小尺寸必须降到可用区，
        // 而不是把 960×600 的 DIP 最小值强行塞进去。
        let small = WorkArea {
            x: 0,
            y: 0,
            width: 1024,
            height: 768,
        };
        let rect = WorkspaceGeometry {
            x: 0,
            y: 0,
            w: 4000,
            h: 3000,
            maximized: false,
        };
        let (size, pos) = clamp_into_area(small, rect, 1.0);
        assert!(size.width <= 1024);
        assert!(size.height <= 768);
        assert!(pos.x + size.width as i32 <= 1024);
        assert!(pos.y + size.height as i32 <= 768);
    }

    #[test]
    fn clamp_geometry_tiny_area_never_exceeds_physical_area() {
        // 320×240 物理工作区（scale 100%）：保存的超大矩形收敛后必须留在工作区内，
        // 最小尺寸跟随可用区，不得把 960×600 DIP 塞进来越界。
        let tiny = WorkArea {
            x: 0,
            y: 0,
            width: 320,
            height: 240,
        };
        let rect = WorkspaceGeometry {
            x: 0,
            y: 0,
            w: 4000,
            h: 3000,
            maximized: false,
        };
        let (size, pos) = clamp_into_area(tiny, rect, 1.0);
        assert!(size.width <= 320);
        assert!(size.height <= 240);
        assert!(pos.x + size.width as i32 <= 320);
        assert!(pos.y + size.height as i32 <= 240);
        assert_eq!((size.width, size.height), (296, 216));
    }

    #[test]
    fn clamp_geometry_tiny_area_at_scale_does_not_double_convert() {
        // 400×300 物理 @125% = 320×240 DIP：DIP↔物理只在边界换算一次，
        // 物理最小尺寸 = round(min_dip × scale)，仍 ≤ 物理工作区。
        let tiny = WorkArea {
            x: 0,
            y: 0,
            width: 400,
            height: 300,
        };
        let rect = WorkspaceGeometry {
            x: 0,
            y: 0,
            w: 4000,
            h: 3000,
            maximized: false,
        };
        let (size, pos) = clamp_into_area(tiny, rect, 1.25);
        assert!(size.width <= 400);
        assert!(size.height <= 300);
        assert!(pos.x + size.width as i32 <= 400);
        assert!(pos.y + size.height as i32 <= 300);
        assert_eq!((size.width, size.height), (370, 270));
    }

    #[test]
    fn clamp_geometry_raises_below_min_but_caps_to_area() {
        // 保存矩形小于最小尺寸：抬到最小；极小工作区下抬升仍被可用区封顶。
        let tiny = WorkArea {
            x: 0,
            y: 0,
            width: 320,
            height: 240,
        };
        let rect = WorkspaceGeometry {
            x: 0,
            y: 0,
            w: 10,
            h: 10,
            maximized: false,
        };
        let (size, _pos) = clamp_into_area(tiny, rect, 1.0);
        assert!(size.width >= 296);
        assert!(size.height >= 216);
        assert!(size.width <= 320);
        assert!(size.height <= 240);
    }

    #[test]
    fn geometry_round_trip_through_json() {
        let rect = WorkspaceGeometry {
            x: 10,
            y: 20,
            w: 1180,
            h: 760,
            maximized: true,
        };
        let value = serde_json::to_value(rect).unwrap();
        let back: WorkspaceGeometry = serde_json::from_value(value).unwrap();
        assert_eq!(rect, back);
        // 兼容早期只有矩形、没有 maximized 的 JSON
        let legacy: WorkspaceGeometry =
            serde_json::from_str(r#"{"x":1,"y":2,"w":900,"h":700}"#).unwrap();
        assert!(!legacy.maximized);
    }

    /// P0-02 契约：跨窗口「打开开发工作台」载荷与回执必须是 camelCase，
    /// 且请求里同时带 requestId 与 devProjectId（两者语义不同，不能合并）。
    #[test]
    fn open_dev_workbench_payloads_are_camel_case() {
        let event = serde_json::to_string(&OpenDevWorkbenchEvent {
            request_id: 7,
            dev_project_id: "dev-1".into(),
        })
        .unwrap();
        assert!(event.contains("\"requestId\":7"), "{event}");
        assert!(event.contains("\"devProjectId\":\"dev-1\""), "{event}");

        let request = serde_json::to_string(&OpenDevWorkbenchRequest {
            request_id: 8,
            dev_project_id: "dev-2".into(),
        })
        .unwrap();
        assert!(request.contains("\"requestId\":8"), "{request}");

        // 成功回执：error 为 null，status 是权威终态字段
        let ack = serde_json::to_string(&OpenDevWorkbenchAckEvent {
            request_id: 7,
            ok: true,
            pending: false,
            status: ACK_STATUS_SUCCEEDED.into(),
            error: None,
        })
        .unwrap();
        assert!(ack.contains("\"requestId\":7"), "{ack}");
        assert!(ack.contains("\"ok\":true"), "{ack}");
        assert!(ack.contains("\"pending\":false"), "{ack}");
        assert!(ack.contains("\"status\":\"succeeded\""), "{ack}");
        assert!(ack.contains("\"error\":null"), "{ack}");

        // 失败回执必须带可读原因
        let failed = serde_json::to_string(&OpenDevWorkbenchAckEvent {
            request_id: 9,
            ok: false,
            pending: false,
            status: ACK_STATUS_FAILED.into(),
            error: Some("页面切换未生效".into()),
        })
        .unwrap();
        assert!(failed.contains("\"ok\":false"), "{failed}");
        assert!(failed.contains("\"status\":\"failed\""), "{failed}");
        assert!(failed.contains("页面切换未生效"), "{failed}");
    }

    /// status 缺省时按旧字段推导；非法状态直接拒绝，不能被当成成功。
    #[test]
    fn ack_status_derives_from_legacy_flags_and_rejects_unknown() {
        assert_eq!(
            normalize_ack_status(false, true, None).unwrap(),
            ACK_STATUS_PENDING
        );
        assert_eq!(
            normalize_ack_status(true, false, None).unwrap(),
            ACK_STATUS_SUCCEEDED
        );
        assert_eq!(
            normalize_ack_status(false, false, Some("")).unwrap(),
            ACK_STATUS_FAILED
        );
        assert_eq!(
            normalize_ack_status(true, false, Some(ACK_STATUS_CANCELLED)).unwrap(),
            ACK_STATUS_CANCELLED
        );
        assert!(normalize_ack_status(false, false, Some("done")).is_err());
    }

    /// requestId 单调递增，迟到回执可按 id 去重。
    #[test]
    fn dev_workbench_request_ids_are_monotonic() {
        let a = next_dev_workbench_request_id();
        let b = next_dev_workbench_request_id();
        assert!(b > a);
    }

    /// 工作台导航目标：只接受已注册功能 ID，可选上下文去空白、拒绝控制字符。
    #[test]
    fn workbench_target_requires_known_tab_and_trims_context() {
        let target = normalize_workbench_target(Some(WorkbenchNavTarget {
            tab: " tasks ".into(),
            project_id: Some("  p1  ".into()),
            task_id: Some("   ".into()),
            object_id: None,
            sub: Some("notes".into()),
        }))
        .unwrap();
        assert_eq!(target.tab, "tasks");
        assert_eq!(target.project_id.as_deref(), Some("p1"));
        assert_eq!(target.task_id, None);
        assert_eq!(target.sub.as_deref(), Some("notes"));

        // 缺省目标 = 工作台首页
        assert_eq!(normalize_workbench_target(None).unwrap().tab, "home");

        // 未知目标/控制字符/超长 ID 一律拒绝，不静默改写
        for bad in ["", "tasks/../../etc", "unknown", "TASKS"] {
            assert!(
                normalize_workbench_target(Some(WorkbenchNavTarget {
                    tab: bad.into(),
                    ..Default::default()
                }))
                .is_err(),
                "tab {bad} 应被拒绝"
            );
        }
        assert!(normalize_workbench_target(Some(WorkbenchNavTarget {
            tab: "tasks".into(),
            project_id: Some("p\n1".into()),
            ..Default::default()
        }))
        .is_err());
        assert!(normalize_workbench_target(Some(WorkbenchNavTarget {
            tab: "tasks".into(),
            object_id: Some("x".repeat(129)),
            ..Default::default()
        }))
        .is_err());
    }

    /// 白名单必须与前端 `WORKBENCH_ROUTES` 对齐：漏一项就会把合法导航当「未知目标」拒绝
    /// （R14 实测 `files` 被拒，主窗口只能绕过 rail 点进文件工作区）。
    #[test]
    fn workbench_tabs_match_frontend_routes() {
        let expected = [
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
            "settings",
            "help",
            "diagnostics",
            "resource",
        ];
        assert_eq!(
            WORKBENCH_TABS,
            &expected[..],
            "新增/删除工作台路由时，Rust 白名单与 workbenchLayout.ts 的 WORKBENCH_ROUTES 必须同步"
        );
        for tab in expected {
            assert!(
                normalize_workbench_target(Some(WorkbenchNavTarget {
                    tab: tab.into(),
                    ..Default::default()
                }))
                .is_ok(),
                "tab {tab} 应被接受"
            );
        }
    }

    /// 导航队列按顺序交付；回执会清掉尚未拉取的同号请求（防止窗口重载重复执行）。
    #[test]
    fn workbench_nav_queue_delivers_in_order_and_ack_clears_pending() {
        let _guard = NAV_TEST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        clear_workbench_nav_queue();
        let first = enqueue_workbench_nav(
            WorkbenchNavTarget {
                tab: "tasks".into(),
                ..Default::default()
            },
            None,
        )
        .unwrap();
        let second = enqueue_workbench_nav(
            WorkbenchNavTarget {
                tab: "agents".into(),
                ..Default::default()
            },
            None,
        )
        .unwrap();
        assert!(second.request_id > first.request_id);

        let taken = take_pending_workbench_nav().expect("第一条应可拉取");
        assert_eq!(taken.request_id, first.request_id);
        assert_eq!(taken.target.tab, "tasks");
        // 未回执前重复拉取仍返回同一条（StrictMode 双执行/重载不丢请求）。
        assert_eq!(
            take_pending_workbench_nav().map(|req| req.request_id),
            Some(first.request_id)
        );

        // 事件快路径已经回执第二条之前，先回执第一条：队首推进到第二条。
        clear_pending_workbench_nav(first.request_id);
        assert_eq!(
            take_pending_workbench_nav().map(|req| req.target.tab),
            Some("agents".to_string())
        );

        // 事件快路径已经回执第二条：队列里的它必须被移除，重载时不再执行。
        clear_pending_workbench_nav(second.request_id);
        assert!(take_pending_workbench_nav().is_none());

        // 调用方预登记编号必须原样保留（回执可能先于命令响应到达）。
        let explicit = enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(9001)).unwrap();
        assert_eq!(explicit.request_id, 9001);
        assert_eq!(take_pending_workbench_nav().unwrap().request_id, 9001);
        clear_pending_workbench_nav(9001);
        assert!(enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(0)).is_err());

        let third = enqueue_workbench_nav(WorkbenchNavTarget::default(), None).unwrap();
        assert!(third.request_id > 9001);
        clear_workbench_nav_queue();
    }

    /// pending 不是终态：它必须移出交付队列（不阻塞后续导航），且最终回执只广播一次。
    #[test]
    fn workbench_nav_pending_unblocks_queue_and_final_ack_is_idempotent() {
        let _guard = NAV_TEST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        clear_workbench_nav_queue();
        let (first, evicted) = enqueue_workbench_nav_inner(
            WorkbenchNavTarget {
                tab: "tasks".into(),
                ..Default::default()
            },
            Some(7301),
        )
        .unwrap();
        assert!(evicted.is_none());
        let (second, _) = enqueue_workbench_nav_inner(WorkbenchNavTarget::default(), Some(7302))
            .unwrap();
        assert_eq!(
            take_pending_workbench_nav().map(|req| req.request_id),
            Some(first.request_id)
        );

        let now = Instant::now();
        let (broadcast, expired) = {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            apply_workbench_nav_ack_locked(&mut queue, 7301, ACK_STATUS_PENDING, now)
        };
        assert!(broadcast);
        assert!(expired.is_empty());
        // 队首 pending 已让出：第二条可以立即交付，不会等到用户确认。
        assert_eq!(
            take_pending_workbench_nav().map(|req| req.request_id),
            Some(second.request_id)
        );

        // 重复 pending 仍广播（事件可能丢失），但生命周期状态不变。
        let (duplicate_pending, _) = {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            apply_workbench_nav_ack_locked(&mut queue, 7301, ACK_STATUS_PENDING, now)
        };
        assert!(duplicate_pending);
        {
            let queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            assert!(queue.awaiting.contains_key(&7301));
            assert_eq!(queue.pending.len(), 1);
        }

        let (final_broadcast, expired) = {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            apply_workbench_nav_ack_locked(
                &mut queue,
                7301,
                ACK_STATUS_SUCCEEDED,
                now + Duration::from_secs(1),
            )
        };
        assert!(final_broadcast);
        assert!(expired.is_empty());
        // 重复终态回执必须幂等：不再广播，也不重新进入任何生命周期集合。
        let (duplicate_final, _) = {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            apply_workbench_nav_ack_locked(
                &mut queue,
                7301,
                ACK_STATUS_SUCCEEDED,
                now + Duration::from_secs(2),
            )
        };
        assert!(!duplicate_final);
        {
            let queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            assert!(!queue.awaiting.contains_key(&7301));
            assert!(queue.terminal.iter().any(|item| item.request_id == 7301));
        }
        clear_workbench_nav_queue();
    }

    /// 等待确认超时：请求从 awaiting 清理并按失效处理，迟到终态不再广播。
    #[test]
    fn workbench_nav_await_timeout_expires_and_late_ack_is_ignored() {
        let _guard = NAV_TEST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        clear_workbench_nav_queue();
        let (request, _) = enqueue_workbench_nav_inner(WorkbenchNavTarget::default(), Some(7311))
            .unwrap();
        let started = Instant::now();
        {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let (broadcast, _) = apply_workbench_nav_ack_locked(
                &mut queue,
                request.request_id,
                ACK_STATUS_PENDING,
                started,
            );
            assert!(broadcast);
        }
        let later = started + WORKBENCH_NAV_AWAIT_TIMEOUT + Duration::from_secs(1);
        let (broadcast, expired) = {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            apply_workbench_nav_ack_locked(
                &mut queue,
                request.request_id,
                ACK_STATUS_PENDING,
                later,
            )
        };
        assert!(!broadcast, "超时请求的迟到 pending 不应再广播");
        assert_eq!(expired, vec![request.request_id]);
        let (late_final, _) = {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            apply_workbench_nav_ack_locked(
                &mut queue,
                request.request_id,
                ACK_STATUS_SUCCEEDED,
                later + Duration::from_secs(1),
            )
        };
        assert!(!late_final, "超时后迟到终态应按幂等忽略");
        clear_workbench_nav_queue();
    }

    /// 队列满时淘汰最旧未交付请求，新目标优先；被淘汰的编号由调用方失败收敛。
    #[test]
    fn workbench_nav_queue_evicts_oldest_when_full() {
        let _guard = NAV_TEST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        clear_workbench_nav_queue();
        let mut first_id = 0;
        for index in 0..WORKBENCH_NAV_QUEUE_MAX {
            let (request, evicted) = enqueue_workbench_nav_inner(
                WorkbenchNavTarget::default(),
                Some(7400 + index as i64),
            )
            .unwrap();
            assert!(evicted.is_none());
            if index == 0 {
                first_id = request.request_id;
            }
        }
        let (newest, evicted) = enqueue_workbench_nav_inner(
            WorkbenchNavTarget::default(),
            Some(7499),
        )
        .unwrap();
        assert_eq!(evicted.map(|req| req.request_id), Some(first_id));
        assert_eq!(
            take_pending_workbench_nav().map(|req| req.request_id),
            Some(first_id + 1)
        );
        assert_eq!(newest.request_id, 7499);
        clear_workbench_nav_queue();
    }

    /// 请求编号在 queued / awaiting / terminal 三个阶段都不可复用。
    #[test]
    fn workbench_nav_request_id_is_unique_across_lifecycle() {
        let _guard = NAV_TEST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        clear_workbench_nav_queue();
        enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7501)).unwrap();
        assert!(
            enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7501)).is_err(),
            "queued 阶段不得复用编号"
        );
        {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            apply_workbench_nav_ack_locked(&mut queue, 7501, ACK_STATUS_PENDING, Instant::now());
        }
        assert!(
            enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7501)).is_err(),
            "awaiting 阶段不得复用编号"
        );
        {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            apply_workbench_nav_ack_locked(&mut queue, 7501, ACK_STATUS_CANCELLED, Instant::now());
        }
        assert!(
            enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7501)).is_err(),
            "terminal 阶段不得复用编号"
        );
        clear_workbench_nav_queue();
    }

    /// 窗口销毁：所有未终结请求（含 awaiting）都被取出，供调用方按 cancelled 收敛。
    #[test]
    fn workbench_nav_drain_returns_queued_and_awaiting_requests() {
        let _guard = NAV_TEST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        clear_workbench_nav_queue();
        let first = enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7601)).unwrap();
        let second = enqueue_workbench_nav(WorkbenchNavTarget::default(), Some(7602)).unwrap();
        {
            let mut queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            apply_workbench_nav_ack_locked(
                &mut queue,
                first.request_id,
                ACK_STATUS_PENDING,
                Instant::now(),
            );
        }
        let mut drained: Vec<i64> = drain_workbench_nav_requests()
            .into_iter()
            .map(|req| req.request_id)
            .collect();
        drained.sort();
        assert_eq!(drained, vec![first.request_id, second.request_id]);
        {
            let queue = WORKBENCH_NAV
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            assert!(queue.pending.is_empty());
            assert!(queue.awaiting.is_empty());
            assert!(queue.terminal.is_empty());
        }
    }

    /// 旧 IPC 适配器必须把 requestId 暴露给调用方，否则无法等待真实回执。
    #[test]
    fn legacy_open_adapter_result_exposes_request_id() {
        let info = WorkspaceWindowInfo {
            opened: true,
            project_id: Some("p1".into()),
            request_id: Some(42),
        };
        let json = serde_json::to_string(&info).unwrap();
        assert!(json.contains("\"requestId\":42"), "{json}");
        assert!(json.contains("\"projectId\":\"p1\""), "{json}");
    }

    /// 跨窗口载荷必须是 camelCase，且 ack 的 status 是权威字段。
    #[test]
    fn workbench_nav_payloads_are_camel_case() {
        let request = serde_json::to_string(&WorkbenchNavRequest {
            request_id: 11,
            target: WorkbenchNavTarget {
                tab: "workspace".into(),
                project_id: Some("p1".into()),
                task_id: Some("t1".into()),
                object_id: None,
                sub: None,
            },
        })
        .unwrap();
        assert!(request.contains("\"requestId\":11"), "{request}");
        assert!(request.contains("\"projectId\":\"p1\""), "{request}");
        assert!(request.contains("\"taskId\":\"t1\""), "{request}");

        let ack = serde_json::to_string(&WorkbenchNavAckEvent {
            request_id: 11,
            status: ACK_STATUS_SUCCEEDED.into(),
            error: None,
        })
        .unwrap();
        assert!(ack.contains("\"requestId\":11"), "{ack}");
        assert!(ack.contains("\"status\":\"succeeded\""), "{ack}");
        assert!(ack.contains("\"error\":null"), "{ack}");

        let open = serde_json::to_string(&WorkbenchOpenResult {
            request_id: 12,
            created: true,
        })
        .unwrap();
        assert!(open.contains("\"requestId\":12"), "{open}");
        assert!(open.contains("\"created\":true"), "{open}");
    }

    // ── 工作台窗口外形（纯函数，不依赖 Win32）─────────────────────────────

    #[test]
    fn workbench_radius_clamps_and_falls_back() {
        // 与 `window_shape::set_radius` 同口径：0–40，NaN/无穷回落默认预设值。
        assert_eq!(clamp_workbench_radius(18.0), 18.0);
        assert_eq!(clamp_workbench_radius(-4.0), 0.0, "负半径等价直角");
        assert_eq!(clamp_workbench_radius(64.0), 40.0);
        assert_eq!(clamp_workbench_radius(f64::NAN), 18.0);
        assert_eq!(clamp_workbench_radius(f64::INFINITY), 18.0);
    }

    #[test]
    fn maximized_workbench_uses_square_frame() {
        // 最大化必须铺满工作区：任何预设半径在这里都收敛成 0（直角）。
        assert_eq!(effective_workbench_radius(18.0, true), 0.0);
        assert_eq!(effective_workbench_radius(20.0, true), 0.0);
        // 还原后立即回到预设半径，不残留最大化期间的直角区域。
        assert_eq!(effective_workbench_radius(18.0, false), 18.0);
        assert_eq!(effective_workbench_radius(20.0, false), 20.0);
    }

    #[test]
    fn frame_key_is_stable_only_for_identical_geometry() {
        let base = frame_key(18.0, 1280, 820, 1.25, false);
        assert_eq!(base, frame_key(18.0, 1280, 820, 1.25, false), "参数相同不重复应用");
        assert_ne!(base, frame_key(18.0, 1280, 820, 1.25, true), "最大化状态必须重建");
        assert_ne!(base, frame_key(20.0, 1280, 820, 1.25, false), "预设半径变化必须重建");
        assert_ne!(base, frame_key(18.0, 944, 608, 1.25, false), "尺寸变化必须重建");
        assert_ne!(base, frame_key(18.0, 1280, 820, 1.5, false), "DPI 变化必须重建");
    }

    #[test]
    fn frame_key_separates_radius_from_size_and_scale_bits() {
        // 位域互不重叠：半径上限 40px（40000 milli）只占低 16 位，缩放 12 位
        // （≤4095，含 100%/125%/150%/200%/300%），最大化占 1 位；常见尺寸/缩放
        // 不会与半径碰撞，也不会因为高位溢出退化成恒等。
        for width in [240u32, 944, 1280, 1920, 3440] {
            for height in [96u32, 608, 820, 1040, 1440] {
                for scale in [1.0f64, 1.25, 1.5, 2.0] {
                    let square = frame_key(0.0, width, height, scale, true);
                    let rounded = frame_key(18.0, width, height, scale, false);
                    assert_ne!(square, rounded, "{width}x{height}@{scale}");
                }
            }
        }
    }

    #[test]
    fn destroyed_window_resets_frame_state() {
        // 销毁清理：指纹归零后，同一个句柄被系统复用也不会误判「参数没变」。
        let key = frame_key(18.0, 1280, 820, 1.25, false);
        WORKBENCH_FRAME_KEY.store(key, Ordering::Relaxed);
        WORKBENCH_CORNER_MILLI.store(4_000, Ordering::Relaxed);
        reset_workbench_frame_state();
        assert_eq!(WORKBENCH_FRAME_KEY.load(Ordering::Relaxed), 0);
        assert_eq!(
            WORKBENCH_CORNER_MILLI.load(Ordering::Relaxed),
            2_000,
            "新窗口必须先回到圆弧，等前端确认 corner-shape 支持后再切超椭圆"
        );
    }

    #[test]
    fn frame_key_separates_circle_from_continuous_corner() {
        // 角部曲线必须进入指纹：否则切换预设（圆弧 ↔ 连续圆角）时缓存命中，
        // 窗口会保留上一形态的角部支撑像素（实测两者相差 8–9 物理像素）。
        let circle = frame_key_with_corner(22.0, 2.0, 1280, 820, 1.25, false);
        let squircle = frame_key_with_corner(22.0, 4.0, 1280, 820, 1.25, false);
        assert_ne!(circle, squircle, "曲线变化必须重建区域");
        assert_eq!(
            circle,
            frame_key(22.0, 1280, 820, 1.25, false),
            "不传曲线时沿用圆弧指纹，保证既有调用方语义不变"
        );
        assert_eq!(
            squircle,
            frame_key_with_corner(22.0, 4.0004, 1280, 820, 1.25, false),
            "浮点噪声不应触发重建"
        );
    }

    #[test]
    fn workbench_corner_clamps_to_supported_range() {
        for (input, expected) in [
            (4.0, 4.0),
            (2.0, 2.0),
            (1.0, 2.0),
            (9.0, 6.0),
            (f64::NAN, 2.0),
            (f64::INFINITY, 6.0),
        ] {
            WORKBENCH_CORNER_MILLI.store((input * 1000.0) as u32, Ordering::Relaxed);
            let got = workbench_corner();
            assert!(
                (got - expected).abs() < 0.011,
                "corner {input} 期望 ~{expected}，实得 {got}"
            );
        }
        WORKBENCH_CORNER_MILLI.store(2_000, Ordering::Relaxed);
    }

}