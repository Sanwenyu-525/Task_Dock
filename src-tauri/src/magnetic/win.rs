//! Windows 窗口子类化与停靠消息处理。

use super::*;
use std::cell::Cell;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU8};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromRect, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallWindowProcW, GetCursorPos, GetWindowLongW, GetWindowRect, PostMessageW, SetWindowLongPtrW,
    SetWindowLongW, SetWindowPos, GWLP_WNDPROC, GWL_STYLE, HTCLIENT, SWP_FRAMECHANGED,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WM_APP, WM_DPICHANGED, WM_ENTERSIZEMOVE,
    WM_EXITSIZEMOVE, WM_MOVING, WM_SETCURSOR, WNDPROC, WS_MAXIMIZEBOX,
};

/// 我们接管的主窗（只作用于 task_dock 主窗口）。
static TARGET: AtomicIsize = AtomicIsize::new(0);
/// 原窗口过程（tao 的 wndproc）。
static OLD_PROC: AtomicIsize = AtomicIsize::new(0);
/// 回弹消息（自定义）：避免在 WM_EXITSIZEMOVE 内嵌套 SetWindowPos。
const WM_MAGNET_SNAP: u32 = WM_APP + 0x51;
/// Snap 抑制重估消息（自定义）：`set_dock`/`set_config`（IPC 线程）发起，
/// 由窗口线程在 wndproc 里实际读写样式（Win32 样式操作应在窗口所属线程执行）。
const WM_MAGNET_STYLE_SYNC: u32 = WM_APP + 0x52;
/// 角热区光标恢复消息（自定义）：缩放/移动循环退出后延后一拍补 `SetCursor`。
/// 见 `window_cursor` 模块文档。
const WM_CURSOR_CORNER: u32 = WM_APP + 0x53;
/// 拖拽相位：`WM_ENTERSIZEMOVE` 后投递开始信号（带代次）。
const WM_DRAG_PHASE: u32 = WM_APP + 0x55;

/// 子类化时窗口是否本就带 `WS_MAXIMIZEBOX`（1=有 2=没有 0=未记录）。
/// 恢复时只还原原本存在的样式，不把"不可最大化"改成"可最大化"。
static ORIGINAL_MAXBOX: AtomicU8 = AtomicU8::new(0);
/// 当前是否由我们清除了 `WS_MAXIMIZEBOX`（true = 处于抑制态）。
static SNAP_CLEARED: AtomicBool = AtomicBool::new(false);

thread_local! {
    static RUNTIME: RefCell<Runtime> = RefCell::new(Runtime::default());
    /// 是否处于系统模态移动循环内（WM_ENTERSIZEMOVE…WM_EXITSIZEMOVE）。
    static IN_SIZE_MOVE: Cell<bool> = const { Cell::new(false) };
}

/// 锚定强制窗口状态：锚定帧应用后，若系统提案尚未接受新尺寸
/// （个别 shell 的移动循环对中途改尺寸有迟滞），继续按
/// 「标题栏中心 = 当前光标」改写若干帧，直到提案尺寸一致或超时
/// （有界，防与系统打架）。
#[derive(Clone, Copy, Debug)]
struct AnchorEnforce {
    rect: Rect,
    titlebar_phys: f64,
    until_ms: f64,
}

#[derive(Default)]
struct Runtime {
    model: DragModel,
    /// 缓存的工作区（HMONITOR, rect），拖拽中只在跨屏时重算
    area: Option<(isize, Rect)>,
    pending_snap: Option<Rect>,
    /// 拖拽锚点：用「起点矩形 + 光标累积位移」还原 1:1 矩形，
    /// 避免系统移动循环的提案把磁力位移吸收成新基准（见 `DragAnchor`）。
    anchor: Option<DragAnchor>,
    /// 拖离解除锚定的强制期（见 `AnchorEnforce`）；拖拽结束即作废。
    anchor_enforce: Option<AnchorEnforce>,
}

fn now_ms() -> f64 {
    TRACE_START.elapsed().as_secs_f64() * 1000.0
}

fn rect_from(r: &RECT) -> Rect {
    Rect::new(r.left, r.top, r.right - r.left, r.bottom - r.top)
}

fn write_rect(r: Rect, out: &mut RECT) {
    out.left = r.x;
    out.top = r.y;
    out.right = r.x + r.w;
    out.bottom = r.y + r.h;
}

fn dpi_scale(hwnd: isize) -> f64 {
    let dpi = unsafe { GetDpiForWindow(hwnd as HWND) };
    if dpi == 0 {
        1.0
    } else {
        dpi as f64 / 96.0
    }
}

/// 当前光标位置（物理像素）。高频路径上只做一次 P/Invoke：无 IPC、无锁。
fn cursor_pos() -> Option<(f64, f64)> {
    let mut p: POINT = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetCursorPos(&mut p) };
    if ok != 0 {
        Some((p.x as f64, p.y as f64))
    } else {
        None
    }
}

/// 窗口所在显示器的工作区（物理像素，已排除任务栏）。
fn work_area(hwnd: isize, rect: Rect, cache: &mut Option<(isize, Rect)>) -> Rect {
    let rc = RECT {
        left: rect.x,
        top: rect.y,
        right: rect.x + rect.w,
        bottom: rect.y + rect.h,
    };
    let hmon = unsafe { MonitorFromRect(&rc, MONITOR_DEFAULTTONEAREST) };
    if let Some((cached_hmon, cached)) = *cache {
        if cached_hmon == hmon as isize {
            return cached;
        }
    }
    let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
    let ok = unsafe { GetMonitorInfoW(hmon, &mut info) };
    let area = if ok != 0 {
        rect_from(&info.rcWork)
    } else {
        // 取不到工作区时退回窗口自身（等价于不做磁力，安全降级）
        rect
    };
    *cache = Some((hmon as isize, area));
    let _ = hwnd;
    area
}

/// 清除/恢复主窗的 `WS_MAXIMIZEBOX`（Windows Snap 资格，见模块文档）。
///
/// - 已处于目标状态时是 no-op（可安全重复调用，`WM_ENTERSIZEMOVE` 的重申靠它自愈）；
/// - 原窗口本就不带该样式（`ORIGINAL_MAXBOX=2`）时永不动样式；
/// - 恢复只把原本存在的位写回，不改变其他样式位；
/// - `SWP_FRAMECHANGED` 是样式变更生效的官方要求（MSDN SetWindowLong 注意事项）。
///
/// 只在窗口线程调用（wndproc 内）。返回是否实际发生了样式写入。
fn apply_snap_suppression(hwnd: HWND, suppress: bool) -> bool {
    // 未记录原始状态（未走 install）时不操作：宁可少抑制，不可盲目改样式
    if ORIGINAL_MAXBOX.load(Ordering::Relaxed) == 0 {
        return false;
    }
    // 原窗口不可最大化：系统本来就不为它提供 Snap，无需任何改动
    if ORIGINAL_MAXBOX.load(Ordering::Relaxed) == 2 {
        SNAP_CLEARED.store(false, Ordering::Relaxed);
        return false;
    }
    let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) } as u32;
    let has = style & WS_MAXIMIZEBOX != 0;
    if has != suppress {
        return false; // 已处于目标状态（幂等）：抑制期望 has=false，恢复期望 has=true
    }
    let next = if suppress {
        style & !WS_MAXIMIZEBOX
    } else {
        style | WS_MAXIMIZEBOX
    };
    let prev = unsafe { SetWindowLongW(hwnd, GWL_STYLE, next as i32) };
    if prev == 0 {
        // 返回 0 = 失败（原样式恒非 0）。保持原子状态与实际一致，便于重试自愈
        tracing::warn!("WS_MAXIMIZEBOX 切换失败（SetWindowLongW 返回 0）");
        return false;
    }
    SNAP_CLEARED.store(suppress, Ordering::Relaxed);
    // 样式变更刷新窗口框架（不改几何、不激活、不改 Z 序）
    unsafe {
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
    }
    tracing::debug!(suppress, "主窗 Windows Snap 抑制已切换");
    true
}

/// 按当前状态（开关 + 停靠位 + 是否在拖拽循环内）应用或推迟 Snap 抑制。
fn sync_snap_suppression(hwnd: HWND) {
    let in_move = IN_SIZE_MOVE.with(|f| f.get());
    let (enabled, _, _, _) = config();
    // 拖拽循环内解除吸附返回 None：推迟到 WM_EXITSIZEMOVE 再恢复
    if let Some(suppress) =
        snap_suppression_target(DOCKED.load(Ordering::Acquire), in_move, enabled)
    {
        apply_snap_suppression(hwnd, suppress);
    }
}

unsafe extern "system" fn magnetic_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    let target = TARGET.load(Ordering::Relaxed);
    if target == 0 || hwnd as isize != target {
        return call_old(hwnd, msg, wparam, lparam);
    }

    // ── 角热区光标（与磁力开关无关，必须在下面的旁路之前处理）──────────
    // 缩放循环内部发出 WM_EXITSIZEMOVE；循环返回后 Windows 还会重设光标，
    // 所以延后一拍（与 WM_MAGNET_SNAP 同样的理由：不在模态循环内做事）。
    // 指针静止时系统不再派发 WM_SETCURSOR，前端 CSS cursor 无法重新生效，
    // 由窗口过程补一次 SetCursor（根因见 `window_cursor` 模块文档）。
    if msg == WM_EXITSIZEMOVE {
        // 先清「循环活跃」再投递结束信号：查询接口读到的永远是真实相位，
        // 不会把已经退出的循环报告成仍在运行。
        DRAG_LOOP_ACTIVE.store(false, Ordering::Release);
        unsafe {
            PostMessageW(hwnd, WM_CURSOR_CORNER, 0, 0);
            // 与磁力开关无关：即使关闭吸附也要通知前端「原生移动循环已退出」。
            // 延后一拍处理——不在模态循环内跑宿主代码（循环退出后 Windows 还会
            // 重设一次光标，提前恢复会被覆盖）。lparam 0 = end。
            PostMessageW(
                hwnd,
                WM_DRAG_PHASE,
                DRAG_GEN.load(Ordering::Acquire) as usize,
                0,
            );
        }
    }
    // 开始信号同样与磁力开关无关（关闭吸附后拖拽光标仍要工作）。
    if msg == WM_ENTERSIZEMOVE {
        let generation = DRAG_GEN.fetch_add(1, Ordering::AcqRel) + 1;
        // 前端在 pointerdown 预置的会话身份：这是把 start 精确归属到某次
        // 按下的确定性依据（查询在模态循环内可能根本受理不到）。
        remember_drag_token(generation, crate::drag_signal::take_token(hwnd as isize));
        // 先置位再发信号：前端收到 start 后立即查询时必须看到「仍在运行」，
        // 否则每次正常拖拽都会被误判成迟到的旧消息。
        DRAG_LOOP_ACTIVE.store(true, Ordering::Release);
        unsafe {
            PostMessageW(hwnd, WM_DRAG_PHASE, generation as usize, 1);
        }
    }
    match msg {
        WM_CURSOR_CORNER => {
            crate::window_cursor::restore_at_corner(hwnd as isize);
            return 0;
        }
        WM_DRAG_PHASE => {
            let generation = wparam as u64;
            if lparam == 1 {
                notify_drag(
                    crate::drag_signal::DragEvent::start(generation)
                        .with_token(drag_token(generation)),
                );
            } else if should_accept_end() {
                // 前端还会按代次匹配兜底；这里先挡掉「新循环已开始」的迟到信号，
                // 避免把上一轮的结束事件送到前端。
                // token 按代次查表，即使本轮 ENTERSIZEMOVE 已经写了新代次，
                // 这条迟到的 end 仍会带回它自己那次按下的身份。
                notify_drag(
                    crate::drag_signal::DragEvent::end(generation)
                        .with_token(drag_token(generation)),
                );
                forget_drag_token(generation);
            } else {
                forget_drag_token(generation);
            }
            return 0;
        }
        WM_SETCURSOR if (lparam as usize & 0xFFFF) as u32 == HTCLIENT => {
            // lParam 的 LOWORD 是命中测试值（HTCLIENT=客户区），wParam 才是窗口句柄；
            // 之前误用 wParam == HTCLIENT，导致分支几乎永远不命中，角热区光标恢复失效。
            if crate::window_cursor::restore_at_corner(hwnd as isize) {
                return 1;
            }
        }
        _ => {}
    }

    let (enabled, _, _, _) = config();
    if !enabled && msg != WM_MAGNET_SNAP && msg != WM_MAGNET_STYLE_SYNC {
        // 关闭时彻底旁路：不读状态、不改矩形（样式同步仍需放行，
        // 否则关闭吸附后无法恢复被抑制的 WS_MAXIMIZEBOX）
        return call_old(hwnd, msg, wparam, lparam);
    }

    match msg {
        WM_ENTERSIZEMOVE => {
            // 拖拽开始：若仍处于停靠态，重申 Snap 抑制。清除动作在停靠事务提交时
            // 已做，这里是自愈——任何后续样式重写（tao 标志位变化）都被本调用纠正，
            // 且它先于系统贴靠判定（贴靠只在移动循环内发生）。
            IN_SIZE_MOVE.with(|f| f.set(true));
            if DOCKED.load(Ordering::Acquire) {
                apply_snap_suppression(hwnd, true);
            }
            let scale = dpi_scale(hwnd as isize);
            let mut rc: RECT = unsafe { std::mem::zeroed() };
            let ok = unsafe { GetWindowRect(hwnd, &mut rc) };
            let actual = if ok != 0 { Some(rect_from(&rc)) } else { None };
            // 停靠基准以**拖拽起点的真实矩形**为准：胶囊被拖起时它就在齐平位上。
            // 前端下发的基准可能滞后（区域切换/沿边重定位/重启恢复），一旦偏差
            // 超过 32px，第一帧就会被判成"已突破"并进入 Released，随后窗口被甩飞
            // （真机实测 x 从 0 飞到 -210 并触发 Aero Snap）。
            let docked = docked_snapshot().map(|(e, stored)| (e, actual.unwrap_or(stored)));
            let cursor = cursor_pos();
            RUNTIME.with(|rt| {
                let mut rt = rt.borrow_mut();
                rt.model = DragModel::begin(docked, scale, now_ms());
                rt.area = None;
                rt.pending_snap = None;
                rt.anchor_enforce = None;
                // 锚点：拖拽起点矩形 + 起手光标。之后每帧用光标增量还原 1:1 矩形。
                rt.anchor = match (actual, cursor) {
                    (Some(r), Some(c)) => Some(DragAnchor::new(r, c)),
                    _ => None,
                };
            });
            // 新拖拽开始：清掉上一轮解除遗留的锚定请求——它只可能来自
            // 已收尾的解除（tick 补判定路径），不得在这次拖拽里突然改窗口。
            ANCHOR_PENDING.store(false, Ordering::Release);
            trace(
                0,
                DragMode::Free,
                None,
                Rect::new(0, 0, 0, 0),
                Rect::new(0, 0, 0, 0),
            );
            call_old(hwnd, msg, wparam, lparam)
        }
        WM_DPICHANGED => {
            // 跨屏 DPI 变化：刷新缩放（CSS→物理的换算基准）并重锚，
            // 否则锚点里的旧物理尺寸会让 `raw` 判断为「尺寸变了」而放弃磁力。
            let scale = dpi_scale(hwnd as isize);
            let mut rc: RECT = unsafe { std::mem::zeroed() };
            let ok = unsafe { GetWindowRect(hwnd, &mut rc) };
            let cursor = cursor_pos();
            RUNTIME.with(|rt| {
                let mut rt = rt.borrow_mut();
                rt.model.scale = scale;
                if ok != 0 {
                    if let Some(c) = cursor {
                        match rt.anchor {
                            Some(mut a) => a.rebase(rect_from(&rc), c),
                            None => rt.anchor = Some(DragAnchor::new(rect_from(&rc), c)),
                        }
                    }
                }
            });
            call_old(hwnd, msg, wparam, lparam)
        }
        WM_MOVING => {
            let ptr = lparam as *mut RECT;
            if ptr.is_null() {
                return call_old(hwnd, msg, wparam, lparam);
            }
            let proposed = rect_from(&*ptr);
            // 系统移动循环开头会先送一帧**退化矩形**（left/top/right/bottom 全 0）。
            // 它不是真实几何：若把它当作"尺寸变化"去重锚，锚点会被重置到原点，
            // 此后还原矩形永远贴着 0，阻力段窗口就被钉死在停靠位（真机实测）。
            if proposed.w <= 0 || proposed.h <= 0 {
                return call_old(hwnd, msg, wparam, lparam);
            }
            let cursor = cursor_pos();
            let applied = RUNTIME.with(|rt| {
                let mut rt = rt.borrow_mut();
                // 还原「无磁力时本该在的位置」；拿不到（无锚点 / 尺寸被系统改动 /
                // 光标读取失败）就按系统提案走并重锚，宁可不吸也不累积。
                let base = match (rt.anchor, cursor) {
                    (Some(a), Some(c)) => match a.raw(proposed, c) {
                        Some(raw) => raw,
                        None => {
                            rt.anchor = Some(DragAnchor::new(proposed, c));
                            proposed
                        }
                    },
                    _ => proposed,
                };
                let area = work_area(hwnd as isize, base, &mut rt.area);
                let now = now_ms();

                // ── 拖离解除的鼠标锚定（见模块文档同名小节）──────────────
                // (1) 强制期：锚定帧已应用，但系统提案还没接受新尺寸——继续按
                //     「标题栏中心 = 光标」改写，直到提案尺寸一致（系统已接手，
                //     之后回归正常磁力路径）或超时（交给前端松手后的兜底定位）。
                if let Some(en) = rt.anchor_enforce {
                    match cursor {
                        Some(c)
                            if now < en.until_ms
                                && (proposed.w != en.rect.w || proposed.h != en.rect.h) =>
                        {
                            let out =
                                undock_anchor_rect(c, en.rect.w, en.rect.h, en.titlebar_phys, area);
                            rt.anchor_enforce = Some(AnchorEnforce {
                                rect: out,
                                titlebar_phys: en.titlebar_phys,
                                until_ms: en.until_ms,
                            });
                            rt.anchor = Some(DragAnchor::new(out, c));
                            let scale = rt.model.scale;
                            rt.model = DragModel::begin(None, scale, now);
                            trace(1, DragMode::Free, None, base, out);
                            return out;
                        }
                        _ => rt.anchor_enforce = None,
                    }
                }
                // (2) 挂起的锚定请求：前端拖离解除（`set_undock_anchor`）后在这里
                //     应用——恢复模式尺寸 + 标题栏中心对齐光标在一个拖拽帧内完成，
                //     并重锚/换 Free 模型，后续帧继续 1:1 跟手（用户无需松手重抓）。
                if ANCHOR_PENDING.swap(false, Ordering::AcqRel) {
                    if let Some(c) = cursor {
                        let s = dpi_scale(hwnd as isize);
                        let w = (load_milli(&ANCHOR_W_MILLI) * s).round() as i32;
                        let h = (load_milli(&ANCHOR_H_MILLI) * s).round() as i32;
                        let tb = load_milli(&ANCHOR_TB_MILLI) * s;
                        let out = undock_anchor_rect(c, w, h, tb, area);
                        rt.anchor = Some(DragAnchor::new(out, c));
                        rt.model = DragModel::begin(None, s, now);
                        rt.anchor_enforce = Some(AnchorEnforce {
                            rect: out,
                            titlebar_phys: tb,
                            until_ms: now + 500.0,
                        });
                        ANCHOR_APPLIED.store(true, Ordering::Release);
                        trace(1, DragMode::Free, None, base, out);
                        return out;
                    }
                    // 光标读取失败：请求作废，走正常路径（前端回退定位兜底）
                }

                let m = &mut rt.model;
                let out = match m.mode() {
                    DragMode::Free => m.adjust_free(base, area, now),
                    _ => {
                        // 停靠态在拖拽中被前端解除：立刻放弃阻力，避免与区域切换打架
                        if !DOCKED.load(Ordering::Acquire) {
                            m.adjust_free(base, area, now)
                        } else {
                            m.adjust_docked(base, area, now)
                        }
                    }
                };
                trace(1, m.mode(), m.edge, base, out);
                out
            });
            if applied != proposed {
                write_rect(applied, &mut *ptr);
            }
            call_old(hwnd, msg, wparam, lparam)
        }
        WM_EXITSIZEMOVE => {
            let result = call_old(hwnd, msg, wparam, lparam);
            IN_SIZE_MOVE.with(|f| f.set(false));
            // 拖拽期间 `window_shape::apply` 被推迟（不逐帧 SetWindowRgn / DWM）：
            // 松手后在窗口线程一次性校准区域与 DWM 角偏好。这里直接调用，
            // 与 `lib.rs` 的事件回调同处主线程，不额外起线程。
            crate::window_shape::flush_deferred(hwnd as isize);
            // 拖拽期间前端可能已解除吸附（拖离阈值/跨边/显式解除，DOCKED 已清零）：
            // 此时窗口几何由前端接管（恢复模式尺寸、回工作区），原生磁力不得再回弹——
            // finish 的停靠基准是拖拽开始时的快照，按它回弹会把刚解除的窗口拽回停靠位。
            let docked_now = DOCKED.load(Ordering::Acquire);
            let mut snap: Option<Rect> = None;
            RUNTIME.with(|rt| {
                let mut rt = rt.borrow_mut();
                let mut rect: RECT = std::mem::zeroed();
                let ok =
                    windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect(hwnd, &mut rect);
                let applied = if ok != 0 {
                    rect_from(&rect)
                } else {
                    Rect::new(0, 0, 0, 0)
                };
                if docked_now {
                    snap = rt.model.finish(applied);
                    if snap.is_some() {
                        rt.pending_snap = snap;
                    }
                } else {
                    rt.pending_snap = None; // 拖拽中已解除：迟到的回弹一律作废
                }
                // 锚定强制期只存在于拖拽循环内：松手后尺寸恢复由前端兜底
                rt.anchor_enforce = None;
                trace(2, rt.model.mode(), rt.model.edge, applied, applied);
            });
            // 拖拽已结束：来不及应用的锚定请求就地作废（前端按回退路径定位），
            // 防止它泄漏到下一次拖拽里突然改窗口。
            ANCHOR_PENDING.store(false, Ordering::Release);
            if snap.is_some() {
                // 延后一拍回弹：不在 EXITSIZEMOVE 内嵌套 SetWindowPos
                unsafe {
                    windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW(
                        hwnd,
                        WM_MAGNET_SNAP,
                        0,
                        0,
                    );
                }
            } else {
                dump_trace();
            }
            // 拖拽循环已退出：若拖拽中解除过吸附（docked_now=false 且吸附仍开启），
            // 这里恢复系统默认样式——"从吸附状态拖出"的整个手势期间贴靠 UI 均不介入
            if let Some(suppress) = snap_suppression_target(docked_now, false, enabled) {
                apply_snap_suppression(hwnd, suppress);
            }
            result
        }
        WM_MAGNET_SNAP => {
            let target = RUNTIME.with(|rt| rt.borrow_mut().pending_snap.take());
            if let Some(t) = target {
                unsafe {
                    SetWindowPos(
                        hwnd,
                        std::ptr::null_mut(),
                        t.x,
                        t.y,
                        0,
                        0,
                        SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
                trace(3, DragMode::Resist, None, t, t);
            }
            dump_trace();
            0
        }
        WM_MAGNET_STYLE_SYNC => {
            // IPC 线程的 set_dock / set_config 发起：在窗口线程按最新状态
            // 应用或推迟 Snap 抑制（见模块文档「Windows Snap 抑制」）
            sync_snap_suppression(hwnd);
            0
        }
        _ => call_old(hwnd, msg, wparam, lparam),
    }
}

/// 结束信号是否应当被采纳：只有在**没有**新的移动循环进行时才算数。
///
/// 延迟送达的信号（主线程忙、消息队列堆积）可能在用户已经开始下一次拖动
/// 之后才被处理；此时 `IN_SIZE_MOVE` 已重新置位，说明这条信号属于上一轮。
/// 前端另有代次匹配兜底（见 `drag_signal` 模块文档）。
fn should_accept_end() -> bool {
    !IN_SIZE_MOVE.with(|f| f.get())
}

fn call_old(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let old = OLD_PROC.load(Ordering::Relaxed);
    if old == 0 {
        return unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::DefWindowProcW(hwnd, msg, wparam, lparam)
        };
    }
    let proc: WNDPROC = unsafe { std::mem::transmute(old) };
    unsafe { CallWindowProcW(proc, hwnd, msg, wparam, lparam) }
}

/// 在主窗上安装子类化（必须在该窗口所属线程调用）。
pub fn install(hwnd: isize) -> bool {
    if hwnd == 0 {
        return false;
    }
    let current = TARGET.load(Ordering::Relaxed);
    if current == hwnd && OLD_PROC.load(Ordering::Relaxed) != 0 {
        return true; // 幂等
    }
    if current != 0 && current != hwnd {
        uninstall(current);
    }
    // 记录原始样式：恢复时只还原原本存在的 WS_MAXIMIZEBOX。
    // setup 钩子里调用（tao 已按配置完成样式设置），此后再无运行时样式写入方。
    let style = unsafe { GetWindowLongW(hwnd as HWND, GWL_STYLE) } as u32;
    ORIGINAL_MAXBOX.store(
        if style & WS_MAXIMIZEBOX != 0 { 1 } else { 2 },
        Ordering::Relaxed,
    );
    let trace_path = std::env::var_os("TASK_DOCK_MAGNET_TRACE")
        .map(std::path::PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty());
    TRACE_ON.store(trace_path.is_some(), Ordering::Relaxed);
    let _ = TRACE_PATH.set(trace_path);
    let new_proc = magnetic_proc as *const () as usize as isize;
    let old = unsafe { SetWindowLongPtrW(hwnd as HWND, GWLP_WNDPROC, new_proc) };
    if old == 0 {
        tracing::warn!(hwnd, "磁力拖拽子类化失败（SetWindowLongPtrW 返回 0）");
        return false;
    }
    OLD_PROC.store(old, Ordering::Relaxed);
    TARGET.store(hwnd, Ordering::Relaxed);
    tracing::debug!(hwnd, "磁力拖拽已安装窗口子类化");
    true
}

/// 卸载子类化（窗口销毁前调用；幂等）。
pub fn uninstall(hwnd: isize) {
    let old = OLD_PROC.swap(0, Ordering::Relaxed);
    let target = TARGET.swap(0, Ordering::Relaxed);
    if target != 0 && old != 0 && (hwnd == 0 || hwnd == target) {
        // 卸载前还原样式：窗口销毁无所谓，但换窗重装时不得把"不可最大化"留给旧窗口
        if SNAP_CLEARED.load(Ordering::Relaxed) {
            apply_snap_suppression(target as HWND, false);
        }
        unsafe {
            SetWindowLongPtrW(target as HWND, GWLP_WNDPROC, old);
        }
    }
    SNAP_CLEARED.store(false, Ordering::Relaxed);
    ANCHOR_PENDING.store(false, Ordering::Release);
    ANCHOR_APPLIED.store(false, Ordering::Release);
    RUNTIME.with(|rt| {
        let mut rt = rt.borrow_mut();
        rt.model = DragModel::default();
        rt.area = None;
        rt.pending_snap = None;
        rt.anchor_enforce = None;
    });
}

/// 请求窗口线程按最新停靠/开关状态重估 Snap 抑制（任意线程可调用）。
pub fn request_style_sync() {
    let hwnd = TARGET.load(Ordering::Relaxed);
    if hwnd == 0 || OLD_PROC.load(Ordering::Relaxed) == 0 {
        return; // 未安装子类化：磁力层整体停用，无样式需要同步
    }
    unsafe {
        PostMessageW(hwnd as HWND, WM_MAGNET_STYLE_SYNC, 0, 0);
    }
}

pub fn installed() -> bool {
    TARGET.load(Ordering::Relaxed) != 0
}

/// 指定窗口是否正处于系统模态移动/缩放循环内（`WM_ENTERSIZEMOVE`…`WM_EXITSIZEMOVE`）。
///
/// 供 `window_shape` 判定「拖拽期间不要逐帧写区域/DWM」：窗口移动不改变
/// 窗口自身尺寸，区域在窗口局部坐标里也不随位置变化，因此拖拽期间唯一
/// 需要的原生动作是**推迟到松手后一次性校准**。
pub fn in_size_move(hwnd: isize) -> bool {
    TARGET.load(Ordering::Relaxed) == hwnd && IN_SIZE_MOVE.with(|f| f.get())
}

#[cfg(test)]
mod drag_phase_tests {
    use super::*;
    use crate::drag_signal::{DragEvent, DragPhase};
    use std::sync::Mutex;

    static EVENTS: Mutex<Vec<DragEvent>> = Mutex::new(Vec::new());

    fn hook(event: DragEvent) {
        EVENTS.lock().unwrap().push(event);
    }

    fn take() -> Vec<DragEvent> {
        std::mem::take(&mut *EVENTS.lock().unwrap())
    }

    /// 相位信号携带原样代次：开始与结束必须由同一次循环产生，前端才能配对。
    #[test]
    fn phase_events_keep_generation_and_order() {
        super::super::register_drag_hook(Box::new(hook));
        EVENTS.lock().unwrap().clear();

        notify_drag(DragEvent::start(7));
        notify_drag(DragEvent::end(7));

        let events = take();
        assert_eq!(
            events,
            vec![
                DragEvent {
                    phase: DragPhase::Start,
                    generation: 7,
                    token: None
                },
                DragEvent {
                    phase: DragPhase::End,
                    generation: 7,
                    token: None
                },
            ]
        );
    }

    /// 结束信号只在「当前没有移动循环」时被采纳。
    ///
    /// 真机场景：用户松手 → `WM_EXITSIZEMOVE` → 投递相位消息；若主线程正忙，
    /// 消息可能延迟到用户已经按下第二次拖动（`WM_ENTERSIZEMOVE` 已把
    /// IN_SIZE_MOVE 重新置位）之后才被处理，此时必须丢弃这条旧信号。
    #[test]
    fn end_is_ignored_while_a_new_move_loop_runs() {
        IN_SIZE_MOVE.with(|f| f.set(true));
        assert!(!should_accept_end(), "新循环进行中不得采纳结束信号");

        IN_SIZE_MOVE.with(|f| f.set(false));
        assert!(should_accept_end(), "循环已退出才采纳结束信号");
    }

    /// 前端关联 start 的依据：活跃标志与代次必须同时匹配。
    ///
    /// 循环已退出（或已换成下一代）时，迟到的 start 查询必须返回 false，
    /// 前端才不会把旧代次写给新会话。
    #[test]
    fn loop_active_requires_current_generation() {
        super::super::DRAG_GEN.store(3, Ordering::Release);
        super::super::DRAG_LOOP_ACTIVE.store(true, Ordering::Release);
        assert!(super::super::drag_loop_active(3));
        assert!(!super::super::drag_loop_active(2), "旧代次不得报告为活跃");
        assert!(!super::super::drag_loop_active(4), "未来代次不得报告为活跃");

        super::super::DRAG_LOOP_ACTIVE.store(false, Ordering::Release);
        assert!(
            !super::super::drag_loop_active(3),
            "循环退出后不得报告为活跃"
        );
    }
}

#[cfg(test)]
mod style_tests {
    use super::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassW, WNDCLASSW, WS_CAPTION,
        WS_SYSMENU,
    };

    /// 创建无头不可见测试窗口（屏幕外 120×80）。
    unsafe fn make_test_window(style: u32) -> HWND {
        static REGISTERED: std::sync::Once = std::sync::Once::new();
        REGISTERED.call_once(|| {
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(DefWindowProcW),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: std::ptr::null_mut(),
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: std::ptr::null_mut(),
                lpszMenuName: std::ptr::null(),
                lpszClassName: CLASS_TDMGN.as_ptr(),
            };
            RegisterClassW(&wc);
        });
        let hwnd = CreateWindowExW(
            0,
            CLASS_TDMGN.as_ptr(),
            std::ptr::null(),
            style,
            -2000,
            -2000,
            120,
            80,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
        );
        assert!(!hwnd.is_null(), "CreateWindowExW 失败");
        hwnd
    }

    const CLASS_TDMGN: &[u16] = &[
        b'T' as u16,
        b'D' as u16,
        b'_' as u16,
        b'M' as u16,
        b'G' as u16,
        b'N' as u16,
        0,
    ];

    /// **真实 Win32 窗口**上的 `WS_MAXIMIZEBOX` 清除/恢复验证（OS 层证据）：
    /// 抑制只动这一位、幂等、恢复后与原样式完全一致；原窗口本就不可最大化时
    /// 是纯 no-op。两个场景合并在一个测试里顺序执行——共享的 `ORIGINAL_MAXBOX`
    /// 全局静态不允许并行用例互踩。
    #[test]
    fn suppression_toggles_maximizebox_on_real_window() {
        // ── 场景 A：窗口本就可最大化（主窗口径）─────────────────
        unsafe {
            let hwnd = make_test_window(WS_CAPTION | WS_SYSMENU | WS_MAXIMIZEBOX);

            // 模拟 install() 记录的原始状态：窗口本就可最大化
            ORIGINAL_MAXBOX.store(1, Ordering::Relaxed);
            let style0 = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            assert_ne!(style0 & WS_MAXIMIZEBOX, 0, "前置：窗口应带 WS_MAXIMIZEBOX");

            // 清除：仅去掉该位，其余样式位不变
            assert!(apply_snap_suppression(hwnd, true), "首次清除应实际写入");
            let style1 = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            assert_eq!(style1 & WS_MAXIMIZEBOX, 0, "抑制后不得再带 WS_MAXIMIZEBOX");
            assert_eq!(
                style1 & !WS_MAXIMIZEBOX,
                style0 & !WS_MAXIMIZEBOX,
                "其余样式位不得变化"
            );

            // 幂等：重复清除是 no-op
            assert!(!apply_snap_suppression(hwnd, true));

            // 恢复：与原样式完全一致
            assert!(apply_snap_suppression(hwnd, false), "首次恢复应实际写入");
            assert_eq!(
                GetWindowLongW(hwnd, GWL_STYLE) as u32,
                style0,
                "恢复后样式必须与原始一致"
            );
            assert!(!apply_snap_suppression(hwnd, false), "重复恢复是 no-op");

            DestroyWindow(hwnd);
        }

        // ── 场景 B：窗口本就不可最大化（如 maximizable:false 的配置）────
        unsafe {
            let hwnd = make_test_window(WS_CAPTION | WS_SYSMENU);
            ORIGINAL_MAXBOX.store(2, Ordering::Relaxed);
            let style0 = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            assert_eq!(style0 & WS_MAXIMIZEBOX, 0, "前置：窗口不可最大化");

            assert!(
                !apply_snap_suppression(hwnd, true),
                "原不可最大化时清除是 no-op"
            );
            assert!(
                !apply_snap_suppression(hwnd, false),
                "原不可最大化时恢复是 no-op"
            );
            assert_eq!(
                GetWindowLongW(hwnd, GWL_STYLE) as u32,
                style0,
                "样式不得被改动"
            );

            DestroyWindow(hwnd);
        }

        // 还原全局测试状态，避免影响其他测试（0 = 未记录）
        ORIGINAL_MAXBOX.store(0, Ordering::Relaxed);
    }
}
