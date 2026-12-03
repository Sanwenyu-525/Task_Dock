//! 磁吸配置、拖拽钩子与追踪。

use super::*;

// ── 配置（IPC 线程写、窗口线程读；纯原子，热路径无锁）─────────

pub fn store_milli(a: &AtomicU32, v: f64) {
    let clamped = if v.is_finite() {
        v.clamp(0.0, 10_000.0)
    } else {
        0.0
    };
    a.store((clamped * 1000.0).round() as u32, Ordering::Relaxed);
}

pub fn load_milli(a: &AtomicU32) -> f64 {
    a.load(Ordering::Relaxed) as f64 / 1000.0
}

pub static ENABLED: AtomicBool = AtomicBool::new(false);
pub static RANGE_MILLI: AtomicU32 = AtomicU32::new(50_000);
pub static MAX_LEAD_MILLI: AtomicU32 = AtomicU32::new(16_000);
pub static RELEASE_MILLI: AtomicU32 = AtomicU32::new(32_000);
pub static DOCKED: AtomicBool = AtomicBool::new(false);
pub static DOCK_EDGE: AtomicI32 = AtomicI32::new(-1);
pub static DOCK_X: AtomicI32 = AtomicI32::new(0);
pub static DOCK_Y: AtomicI32 = AtomicI32::new(0);

// ── 拖离解除的鼠标锚定（见模块文档「拖离解除的鼠标锚定」）────────
//
// 请求由前端命令线程置位，`WM_MOVING`（窗口线程）在下一帧消费：
// W/H 是恢复后的窗口 CSS 尺寸，TB 是标题栏 CSS 高度（前端从真实布局量取），
// 物理值在应用时按当时 DPI 换算。

pub static ANCHOR_PENDING: AtomicBool = AtomicBool::new(false);
pub static ANCHOR_APPLIED: AtomicBool = AtomicBool::new(false);
pub static ANCHOR_W_MILLI: AtomicU32 = AtomicU32::new(0);
pub static ANCHOR_H_MILLI: AtomicU32 = AtomicU32::new(0);
pub static ANCHOR_TB_MILLI: AtomicU32 = AtomicU32::new(0);

// ── 拖拽相位通知（前端拖拽光标会话）────────────────────────────
//
// 系统模态移动循环期间 WebView2 收不到指针事件，松手时**没有 pointerup**：
// 前端只能等下一次指针移动才把 `grabbing` 收回，表现为「松开左键后光标要再
// 动一下才恢复」。真值在窗口过程里（`WM_ENTERSIZEMOVE` / `WM_EXITSIZEMOVE`），
// 这里把两段相位连同**代次**交给宿主（`lib.rs` 注册，向对应窗口 emit 一个事件）。
//
// 代次是跨会话竞态的解药：信号到达前端是异步的，只按「收到结束就结束全部会话」
// 会把用户已经开始的下一次拖拽误判为结束（详见 `drag_signal` 模块文档）。
//
// 回调做成注册式而不是直接持有 AppHandle：窗口过程运行在窗口线程的高频路径，
// 只做一次借用调用，不引入全局 Tauri 句柄与跨线程状态。
pub static DRAG_HOOK: Mutex<Option<Box<dyn Fn(crate::drag_signal::DragEvent) + Send + Sync>>> =
    Mutex::new(None);

/// 当前移动循环代次（`WM_ENTERSIZEMOVE` 递增，`WM_EXITSIZEMOVE` 读取同一值）。
#[cfg(windows)]
pub static DRAG_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 各代次对应的前端会话身份（见 `drag_signal` 模块文档）。
///
/// 保留最近若干代：结束相位是**投递消息**，可能在下一轮 `WM_ENTERSIZEMOVE`
/// 之后才处理；按代次查表才能让迟到的 end 仍带着自己那次按下的 token。
#[cfg(windows)]
pub static DRAG_TOKENS: Mutex<Vec<(u64, Option<String>)>> = Mutex::new(Vec::new());

/// 记下本次循环的 token；只保留最近 8 代，避免线性表无界增长。
#[cfg(windows)]
pub fn remember_drag_token(generation: u64, token: Option<String>) {
    let mut list = DRAG_TOKENS.lock().unwrap_or_else(|e| e.into_inner());
    list.retain(|(gen, _)| gen.saturating_add(8) > generation);
    list.retain(|(gen, _)| *gen != generation);
    list.push((generation, token));
}

/// 取指定代次的 token（不消费；start 与 end 都要读取）。
#[cfg(windows)]
pub fn drag_token(generation: u64) -> Option<String> {
    let list = DRAG_TOKENS.lock().unwrap_or_else(|e| e.into_inner());
    list.iter()
        .find(|(gen, _)| *gen == generation)
        .and_then(|(_, token)| token.clone())
}

/// 一轮拖拽收尾后释放代次表项。
#[cfg(windows)]
pub fn forget_drag_token(generation: u64) {
    let mut list = DRAG_TOKENS.lock().unwrap_or_else(|e| e.into_inner());
    list.retain(|(gen, _)| *gen != generation);
}

/// 系统移动/缩放循环当前是否仍在运行（与磁吸开关无关）。
///
/// 仅供**没有携带 token 的旧载荷**兜底关联使用；正常路径由前端预置的会话身份
/// 精确匹配（见 `drag_signal` 模块文档）。
#[cfg(windows)]
pub static DRAG_LOOP_ACTIVE: AtomicBool = AtomicBool::new(false);

/// 指定代次的移动循环此刻是否仍在主窗上运行。
///
/// 只由主窗窗口过程写入；前端查询必须先确认发起窗口是主窗，避免与其他窗口串台。
/// 查询命令必须异步执行：同步命令会被模态循环所在的主线程排队，永远只能读到
/// 「已结束」，失去关联意义。
#[cfg(windows)]
pub fn drag_loop_active(generation: u64) -> bool {
    DRAG_LOOP_ACTIVE.load(Ordering::Acquire) && DRAG_GEN.load(Ordering::Acquire) == generation
}

#[cfg(not(windows))]
pub fn drag_loop_active(_generation: u64) -> bool {
    false
}

/// 注册拖拽相位回调（主窗安装子类化时调用一次；重复注册覆盖旧回调）。
pub fn register_drag_hook(hook: Box<dyn Fn(crate::drag_signal::DragEvent) + Send + Sync>) {
    *DRAG_HOOK.lock().unwrap_or_else(|e| e.into_inner()) = Some(hook);
}

/// 通知宿主某段拖拽相位（仅 Windows 有窗口过程；其他平台无操作）。
#[cfg(windows)]
pub fn notify_drag(event: crate::drag_signal::DragEvent) {
    let hook = DRAG_HOOK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(hook) = hook.as_ref() {
        hook(event);
    }
}

/// 挂起一次拖离解除的鼠标锚定请求（仅拖离路径；非 Windows / 未安装时为 no-op，
/// 返回 false 让前端走自己的回退定位）。
pub fn request_undock_anchor(w_css: f64, h_css: f64, titlebar_css: f64) -> bool {
    if !installed() {
        return false;
    }
    store_milli(&ANCHOR_W_MILLI, w_css);
    store_milli(&ANCHOR_H_MILLI, h_css);
    store_milli(&ANCHOR_TB_MILLI, titlebar_css);
    ANCHOR_APPLIED.store(false, Ordering::Release);
    ANCHOR_PENDING.store(true, Ordering::Release);
    true
}

/// 作废尚未应用的锚定请求（解除中止 / 回滚时防残留到下一次拖拽）。
pub fn cancel_undock_anchor() {
    ANCHOR_PENDING.store(false, Ordering::Release);
    ANCHOR_APPLIED.store(false, Ordering::Release);
}

/// 查询并复位锚定结果：`true` = 请求已在拖拽循环内应用（前端无需再定位）。
/// 同时作废残留的未应用请求（解除收尾后不应再影响后续拖拽）。
pub fn take_undock_anchor_applied() -> bool {
    ANCHOR_PENDING.store(false, Ordering::Release);
    ANCHOR_APPLIED.swap(false, Ordering::AcqRel)
}

/// 磁力总开关 + 参数（CSS px）。`enabled=false` 时窗口完全按系统默认移动，
/// 阻力与吸引同时失效（`snap_enabled` 关闭必须彻底停用）。
pub fn set_config(enabled: bool, range_css: f64, max_lead_css: f64, release_css: f64) {
    store_milli(&RANGE_MILLI, range_css);
    store_milli(&MAX_LEAD_MILLI, max_lead_css);
    store_milli(&RELEASE_MILLI, release_css);
    if !enabled {
        // 关闭时挂起的锚定请求永远等不到 WM_MOVING（该消息被旁路），
        // 必须就地作废，否则会泄漏到之后重新开启的某次拖拽里。
        ANCHOR_PENDING.store(false, Ordering::Release);
        ANCHOR_APPLIED.store(false, Ordering::Release);
    }
    ENABLED.store(enabled, Ordering::Release);
    request_snap_style_sync();
}

pub fn config() -> (bool, f64, f64, f64) {
    (
        ENABLED.load(Ordering::Acquire),
        load_milli(&RANGE_MILLI),
        load_milli(&MAX_LEAD_MILLI),
        load_milli(&RELEASE_MILLI),
    )
}

/// 停靠状态：`edge = None` 表示当前未停靠（阻力失效）。
/// 坐标是**齐平位置**（物理像素），由前端在停靠事务提交后下发。
pub fn set_dock(edge: Option<Edge>, x: i32, y: i32) {
    match edge {
        Some(e) => {
            DOCK_X.store(x, Ordering::Release);
            DOCK_Y.store(y, Ordering::Release);
            DOCK_EDGE.store(e.id() as i32, Ordering::Release);
            DOCKED.store(true, Ordering::Release);
        }
        None => {
            DOCKED.store(false, Ordering::Release);
            DOCK_EDGE.store(-1, Ordering::Release);
        }
    }
    // 停靠 ⇄ 解除同时驱动 Windows Snap 抑制（见模块文档「Windows Snap 抑制」）：
    // 停靠期清除 WS_MAXIMIZEBOX，解除后恢复。实际样式切换在窗口线程执行。
    request_snap_style_sync();
}

/// 请求窗口线程重估 Snap 抑制状态（非 Windows 平台 no-op）。
#[cfg(windows)]
pub fn request_snap_style_sync() {
    win::request_style_sync();
}
#[cfg(not(windows))]
pub fn request_snap_style_sync() {}

pub fn docked_snapshot() -> Option<(Edge, Rect)> {
    if !DOCKED.load(Ordering::Acquire) {
        return None;
    }
    let edge = Edge::from_id(DOCK_EDGE.load(Ordering::Acquire).clamp(0, 3) as u8)?;
    let x = DOCK_X.load(Ordering::Acquire);
    let y = DOCK_Y.load(Ordering::Acquire);
    // 宽高在拖拽中由系统提议矩形给出，这里只借用左上角作基准
    Some((edge, Rect::new(x, y, 0, 0)))
}

// ── 诊断轨迹（TASK_DOCK_MAGNET_TRACE=1）──────────────────────
//
// 热路径只用 try_lock：拿不到锁就丢弃本条，绝不阻塞窗口线程。
// 轨迹是「系统提议矩形 vs 我们应用的矩形」，用于证明改写不累积、无反馈环。

#[derive(Clone, Copy, Debug)]
pub struct TraceRec {
    pub at_ms: u32,
    /// 0=enter 1=moving 2=exit 3=snap
    pub kind: u8,
    /// 0=Free 1=Resist 2=Released
    pub mode: u8,
    /// 255 = 无边
    pub edge: u8,
    pub proposed: [i32; 4],
    pub applied: [i32; 4],
}

pub const TRACE_CAP: usize = 4096;
pub static TRACE_ON: AtomicBool = AtomicBool::new(false);
/// 轨迹落盘路径（`TASK_DOCK_MAGNET_TRACE=<文件路径>`）。拖拽结束时追加一次，
/// 不在 WM_MOVING 热路径里做任何 I/O。
pub static TRACE_PATH: std::sync::OnceLock<Option<std::path::PathBuf>> = std::sync::OnceLock::new();
pub static TRACE: std::sync::Mutex<Vec<TraceRec>> = std::sync::Mutex::new(Vec::new());
pub static TRACE_START: std::sync::LazyLock<std::time::Instant> =
    std::sync::LazyLock::new(std::time::Instant::now);

pub fn trace(kind: u8, mode: DragMode, edge: Option<Edge>, proposed: Rect, applied: Rect) {
    if !TRACE_ON.load(Ordering::Relaxed) {
        return;
    }
    let Ok(mut buf) = TRACE.try_lock() else {
        return;
    };
    if buf.len() >= TRACE_CAP {
        return;
    }
    buf.push(TraceRec {
        at_ms: TRACE_START.elapsed().as_millis() as u32,
        kind,
        mode: match mode {
            DragMode::Free => 0,
            DragMode::Resist => 1,
            DragMode::Released => 2,
        },
        edge: edge.map(|e| e.id()).unwrap_or(255),
        proposed: [proposed.x, proposed.y, proposed.w, proposed.h],
        applied: [applied.x, applied.y, applied.w, applied.h],
    });
}

/// 取出并清空轨迹（落盘用）。
pub fn take_trace() -> Vec<TraceRec> {
    match TRACE.lock() {
        Ok(mut b) => std::mem::take(&mut *b),
        Err(e) => std::mem::take(&mut *e.into_inner()),
    }
}

/// 拖拽结束把本次轨迹追加到 CSV（`TASK_DOCK_MAGNET_TRACE` 指向的路径）。
///
/// 列：`at_ms,kind,mode,edge,proposed_*,applied_*`。
/// `kind`：0=ENTER 1=MOVING 2=EXIT 3=SNAP。`edge`：0..3，255=无。
/// 只在拖拽结束时调用一次：热路径（WM_MOVING）不做任何 I/O。
pub fn dump_trace() {
    let Some(Some(path)) = TRACE_PATH.get() else {
        return;
    };
    let recs = take_trace();
    if recs.is_empty() {
        return;
    }
    use std::fmt::Write as _;
    let mut out = String::with_capacity(recs.len() * 72);
    if !path.exists() {
        out.push_str("at_ms,kind,mode,edge,proposed_x,proposed_y,proposed_w,proposed_h,applied_x,applied_y,applied_w,applied_h\n");
    }
    for r in recs {
        let _ = writeln!(
            out,
            "{},{},{},{},{},{},{},{},{},{},{},{}",
            r.at_ms,
            r.kind,
            r.mode,
            r.edge,
            r.proposed[0],
            r.proposed[1],
            r.proposed[2],
            r.proposed[3],
            r.applied[0],
            r.applied[1],
            r.applied[2],
            r.applied[3],
        );
    }
    let _ = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut f| std::io::Write::write_all(&mut f, out.as_bytes()));
}
