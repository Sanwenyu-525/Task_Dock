//! 窗口边框、空白与延迟应用。

use super::*;

#[cfg(windows)]
pub const FRAME_MASK: u32 = windows_sys::Win32::UI::WindowsAndMessaging::WS_CAPTION
    | windows_sys::Win32::UI::WindowsAndMessaging::WS_THICKFRAME;

/// 每个窗口进入停靠形态前保存的边框位（按 hwnd），解除停靠时精确还原。
pub static FRAME_BITS: LazyLock<Mutex<HashMap<isize, u32>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(windows)]
pub fn frame_bits(style: u32) -> u32 {
    style & FRAME_MASK
}

#[cfg(windows)]
pub fn borderless_style(style: u32) -> u32 {
    style & !FRAME_MASK
}

/// 还原边框位：只改 `FRAME_MASK` 覆盖的位，其余样式（最大化/最小化/可见性）
/// 保持当前值，避免覆盖停靠期由其它模块维护的样式状态。
#[cfg(windows)]
pub fn restored_style(style: u32, saved_bits: u32) -> u32 {
    (style & !FRAME_MASK) | (saved_bits & FRAME_MASK)
}

/// 停靠形态去边框 / 完整窗还原边框。幂等：样式无变化时不触发 `SetWindowPos`。
#[cfg(windows)]
pub fn set_borderless_frame(hwnd: isize, borderless: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    };

    unsafe {
        let style = GetWindowLongW(hwnd as _, GWL_STYLE) as u32;
        let next = if borderless {
            FRAME_BITS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .entry(hwnd)
                .or_insert_with(|| frame_bits(style));
            borderless_style(style)
        } else {
            let saved = FRAME_BITS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&hwnd);
            match saved {
                Some(bits) => restored_style(style, bits),
                // 从未进入停靠形态：不改样式（完整窗的原生边框保持原样）。
                None => return,
            }
        };
        if next == style {
            return;
        }
        SetWindowLongW(hwnd as _, GWL_STYLE, next as i32);
        // FRAMECHANGED：让系统按新样式重算非客户区；NOMOVE/NOSIZE/NOZORDER/
        // NOACTIVATE 保证窗口几何、层级与激活态不变。
        SetWindowPos(
            hwnd as _,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
        let after = GetWindowLongW(hwnd as _, GWL_STYLE) as u32;
        if after != next {
            tracing::warn!(
                hwnd,
                style = format_args!("{style:#010x}"),
                next = format_args!("{next:#010x}"),
                after = format_args!("{after:#010x}"),
                "停靠期窗口边框样式切换失败"
            );
        }
    }
}

/// 该窗口当前是否处于胶囊（停靠）区域模式。
///
/// 停靠态窗口形状是轨道/面板而非整窗矩形，前端也不渲染四角缩放热区；
/// 角热区光标维护（`window_cursor`）据此跳过，避免在胶囊角上错误改写光标。
/// **Edge Tab 的光标不在这里处理**：标签拖动是前端指针拖动，光标由 WebView2 的
/// CSS `cursor` 决定（见 `docs/ui-themes/13-capsule-redesign.md`）。
#[cfg(windows)]
pub fn is_capsule_mode(hwnd: isize) -> bool {
    capsule_for(hwnd).is_some()
}

// ── 启动空白区域 ─────────────────────────────────────────────
//
// 停靠恢复启动时窗口必须**立刻**显示（隐藏窗口的定时器会被浏览器后台节流，
// 恢复反而更慢），但屏幕上不能出现主窗口像素。这里把区域裁成 1×1：
// 窗口仍是 WS_VISIBLE，页面保持前台节流等级，屏幕上只剩一个物理像素。
//
// 与胶囊的关系：**胶囊优先**。前端在恢复事务里会先写胶囊区域，那时空白标记
// 仍然存在——如果空白优先，胶囊区域会被吞掉、`GetWindowRgn` 回读失败，
// 前端会判定"区域写入失败"并回滚停靠。因此 `apply_pass` 先查胶囊、再查空白。

pub static BLANK: LazyLock<Mutex<Option<isize>>> = LazyLock::new(|| Mutex::new(None));

/// 设置/清除启动空白区域（调用方负责随后 apply）。
pub fn set_blank(hwnd: isize, blank: bool) {
    let mut slot = BLANK.lock().unwrap_or_else(|e| e.into_inner());
    *slot = if blank { Some(hwnd) } else { None };
}

/// 清除空白标记，返回此前是否处于空白状态（用于"是否需要重算区域"）。
pub fn take_blank(hwnd: isize) -> bool {
    let mut slot = BLANK.lock().unwrap_or_else(|e| e.into_inner());
    if *slot == Some(hwnd) {
        *slot = None;
        true
    } else {
        false
    }
}

pub fn blank_for(hwnd: isize) -> bool {
    *BLANK.lock().unwrap_or_else(|e| e.into_inner()) == Some(hwnd)
}

/// 1×1 空白区域：不可见、不可命中，但窗口保持可见（不触发后台节流）。
#[cfg(windows)]
pub fn apply_blank_pass(hwnd: isize) -> bool {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        CreateRectRgn, DeleteObject, GetRgnBox, GetWindowRgn, SetWindowRgn,
    };

    unsafe {
        let rgn = CreateRectRgn(0, 0, 1, 1);
        if rgn.is_null() {
            return false;
        }
        if SetWindowRgn(hwnd as _, rgn, 1) == 0 {
            DeleteObject(rgn as _);
            return false;
        }
        // 回读验证：区域确实只剩 1×1（SetWindowRgn 成功不代表区域内容正确）
        let probe = CreateRectRgn(0, 0, 0, 0);
        if probe.is_null() {
            return false;
        }
        let kind = GetWindowRgn(hwnd as _, probe);
        let mut box_ = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let ok =
            kind != 0 && GetRgnBox(probe, &mut box_) != 0 && box_.right <= 1 && box_.bottom <= 1;
        DeleteObject(probe as _);
        apply_dwm(hwnd, false);
        if !ok {
            tracing::warn!(hwnd, "启动空白区域回读失败（区域未生效）");
        }
        ok
    }
}

/// 窗口销毁时调用：清理该 hwnd 的区域缓存（防句柄复用误判）。
pub fn forget_window(hwnd: isize) {
    REGIONS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .forget(hwnd);
    // 启动空白标记同样按 hwnd 绑定：句柄被复用后不得继续裁新窗口
    let _ = take_blank(hwnd);
    // 延迟校准同样按 hwnd 绑定：句柄复用后不得替新窗口补做旧请求。
    let _ = DEFERRED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&hwnd);
    // 重入调度状态同样按 hwnd 绑定：销毁后不得残留未决补偿请求/进行中标记。
    gate().forget(hwnd);
    // 停靠前的原始边框位按 hwnd 绑定：句柄复用后不得把旧窗口的边框位还原到新窗口。
    #[cfg(windows)]
    FRAME_BITS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&hwnd);
}

// ── 拖拽期间的延迟校准（窗口拖拽透明异常修复）─────────────────
//
// 系统模态移动循环里，tao 为每个位置变化派发 `Moved`，`lib.rs` 因此逐帧调用
// `apply()`。窗口移动**不改变自身尺寸**，区域在窗口局部坐标里也不随位置变化；
// 逐帧 `GetWindowRgn` 回读 + `DwmGet/SetWindowAttribute` 只会让 DWM 在拖拽期间
// 反复重新合成（真机表现为拖动中整窗透明/闪烁，松手、截图或焦点变化才恢复）。
//
// 契约：移动循环内 `apply` 允许按缓存命中直接返回；尺寸/DPI 真变时仍重建区域，
// 但**不做回读、不碰 DWM**。松手（`WM_EXITSIZEMOVE`）后由 `flush_deferred`
// 在窗口线程一次性完成回读校验与 DWM 角偏好校准。
pub static DEFERRED: LazyLock<Mutex<HashSet<isize>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
pub static APPLY_HOOK: LazyLock<Mutex<Option<Box<dyn Fn() + Send + Sync>>>> =
    LazyLock::new(|| Mutex::new(None));

/// 注册「重新应用主窗形状」的窗口线程回调（`lib.rs` 启动时调用一次）。
pub fn register_apply_hook(hook: Box<dyn Fn() + Send + Sync>) {
    *APPLY_HOOK.lock().unwrap_or_else(|e| e.into_inner()) = Some(hook);
}

/// 拖拽结束后补做被推迟的区域/DWM 校准（窗口线程调用；无待办时不做任何事）。
pub fn flush_deferred(hwnd: isize) {
    let pending = DEFERRED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&hwnd);
    if !pending {
        return;
    }
    let hook = APPLY_HOOK.lock().unwrap_or_else(|e| e.into_inner());
    match hook.as_ref() {
        Some(hook) => hook(),
        None => tracing::debug!(hwnd, "拖拽结束但未注册形状回调，跳过延迟校准"),
    }
}
