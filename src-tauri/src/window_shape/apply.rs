//! 主窗圆角应用与区域计算。

use super::*;

/// 低频拖拽诊断（`TASK_DOCK_DRAG_DIAG=1`）：只记录原生侧事实，用于区分
/// 「CSS 值变化」与「原生合成异常」。前端在拖拽期间没有任何状态写入，
/// 因此若这里每 500ms 采样都显示 `stamp_current=true` 且无区域重建，
/// 即可排除 CSS/DOM 路径，把问题定位到 DWM 合成层。
pub fn drag_diag(
    hwnd: isize,
    w: i32,
    h: i32,
    scale: f64,
    dragging: bool,
    stamp_current: bool,
    region_rebuild: bool,
) {
    // 显式 opt-in：未设置或 `0` 时关闭，避免生产路径每 500ms 采样。
    let enabled = std::env::var("TASK_DOCK_DRAG_DIAG")
        .map(|v| v != "0")
        .unwrap_or(false);
    if !enabled {
        return;
    }
    static LAST: LazyLock<Mutex<Option<std::time::Instant>>> = LazyLock::new(|| Mutex::new(None));
    let now = std::time::Instant::now();
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(prev) = *last {
        if now.duration_since(prev).as_millis() < 500 {
            return;
        }
    }
    *last = Some(now);
    tracing::info!(
        hwnd,
        w,
        h,
        scale,
        dragging,
        stamp_current,
        region_rebuild,
        "窗口形状诊断（拖拽期跳过回读/DWM）"
    );
}

/// 诊断开关（环境变量，真机矩阵验收用）：
/// - `TASK_DOCK_WINDOW_REGION=0`：不设置 Win32 区域
/// - `TASK_DOCK_WINDOW_DWM_CORNER=0`：不设置 DWM 角偏好（保持系统默认）
/// - `TASK_DOCK_WINDOW_DWM_CORNER=dontround`：显式 DONOTROUND（区域自己裁圆角时用）
/// - `TASK_DOCK_WINDOW_DWM_BORDER=0`：保留 DWM 默认 1px 边框
///
/// 注意：这些开关只能把 DWM 圆角**关掉**，任何取值都不会让胶囊态重新打开
/// `DWMWCP_ROUND`（2026-11-02 真机根因修复的契约，见 `dwm_rounded_for`）。
pub fn flag(name: &str) -> bool {
    std::env::var(name).map(|v| v != "0").unwrap_or(true)
}

/// 主窗当前要应用的区域形态 —— 决定 DWM 角偏好是否参与合成。
///
/// **2026-11-02 真机根因（停靠胶囊整窗轮廓/阴影）**：胶囊停靠态的区域只是很小的
/// 翼片/面板，但历史实现末尾调用 `apply_dwm(hwnd, true)` 设 `DWMWCP_ROUND`。
/// Win11 的 DWM 会因此**按整个窗口矩形**绘制圆角系统边框 + 外部投影；窗口内容本身
/// 仍是透明的（像素级 A/B：窗口中心与背景同色，ROUND/DONOTROUND 的差异全部是「比
/// 背景更暗」的边框/投影像素）。`SetWindowRgn` 只裁窗口自身内容表面、裁不到 DWM 的
/// NC 合成：真机同刻 `PrintWindow` 只有胶囊，`CopyFromScreen` 却是整窗系统边框 +
/// 投影；浅色桌面/背景从透明窗口矩形透出，叠加成「大面积白板」观感（深色背景则只
/// 表现为整窗轮廓 + 阴影）。
///
/// 因此契约是：**只有形状接近整窗（主窗区域写入失败、退回系统圆角的兜底）才允许
/// ROUND；胶囊/整窗正常区域一律 DONOTROUND**，可见外形完全由 `SetWindowRgn` 定义。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MainRegionShape {
    /// 胶囊停靠态（轨道 / 轨道∪面板，窗口只露一小块区域）。
    Capsule,
    /// 主窗正常整窗区域（逐行 CSS 圆角支撑形状）。
    Full,
    /// 主窗整窗区域写入失败：退回 DWM 系统圆角，避免留下直角矩形。
    FullFallback,
}

/// 区域形态 → 是否设置 `DWMWCP_ROUND`（纯函数，单测锁定「胶囊态绝不 ROUND」契约）。
pub fn dwm_rounded_for(shape: MainRegionShape) -> bool {
    matches!(shape, MainRegionShape::FullFallback)
}

/// 弹窗（右键菜单）区域成功时是否设置 `DWMWCP_ROUND`。
///
/// 与主窗同一契约：自定义区域一旦应用成功，可见外形必须完全由区域 + CSS 弧
/// 定义，DWM 的 8 DIP 系统弧会与 CSS 16px 弧形成双圆角/月牙缝，并沿整窗矩形
/// 绘制系统边框与投影。只有区域写入失败（退回直角矩形）时才允许 ROUND 兜底。
pub fn dwm_rounded_for_popup(region_applied: bool) -> bool {
    !region_applied
}

/// 设置逻辑半径（0 = 直角），返回夹取后的实际值。
pub fn set_radius(radius: f64) -> f64 {
    let clamped = if radius.is_finite() {
        radius.clamp(0.0, 40.0)
    } else {
        18.0
    };
    RADIUS_MILLI.store((clamped * 1000.0).round() as u32, Ordering::Relaxed);
    clamped
}

pub fn radius() -> f64 {
    RADIUS_MILLI.load(Ordering::Relaxed) as f64 / 1000.0
}

/// 按当前半径应用主窗外形（CSS 轮廓模式或旧区域模式）。返回是否真正应用成功。
#[cfg(windows)]
pub fn apply<R: Runtime>(win: &WebviewWindow<R>) -> bool {
    apply_impl(win, radius(), ShapeTarget::Main, 2.0)
}

/// 用**指定**逻辑半径裁剪独立弹窗（弹窗使用自己的 CSS 圆角，
/// 不读取/不污染主窗口的全局半径状态）。返回是否真正应用成功。
#[cfg(windows)]
pub fn apply_with_radius<R: Runtime>(win: &WebviewWindow<R>, logical_radius: f64) -> bool {
    apply_impl(win, logical_radius, ShapeTarget::Popup, 2.0)
}

/// 用指定半径 + **角部曲线指数**裁剪独立弹窗（工作台连续圆角专用）。
///
/// 与 `apply_with_radius` 的唯一区别是角部曲线：`exponent = 2` 完全等价于原圆弧路径，
/// `exponent = 4` 对应 CSS `corner-shape: superellipse(2)`（K=2 ⇒ n=4）。调用方必须让 CSS 与这里用
/// 同一个指数——只在 WebView2 真正支持 `corner-shape` 时才传非 2 值。
#[cfg(windows)]
pub fn apply_with_corner_profile<R: Runtime>(
    win: &WebviewWindow<R>,
    logical_radius: f64,
    exponent: f64,
) -> bool {
    apply_impl(win, logical_radius, ShapeTarget::Popup, exponent)
}

#[cfg(windows)]
pub fn apply_impl<R: Runtime>(
    win: &WebviewWindow<R>,
    logical_radius: f64,
    target: ShapeTarget,
    exponent: f64,
) -> bool {
    let Ok(handle) = win.hwnd() else {
        return false;
    };
    let hwnd = handle.0 as isize;

    let mut current = PendingShape {
        target,
        radius_milli: radius_milli(logical_radius),
        corner_milli: corner_milli(exponent),
    };

    {
        let mut gate = gate();
        if !gate.try_enter(hwnd) {
            // 重入：保留本次的窗口对象（外层持有）、目标类型与半径，交由外层下一 pass 应用。
            gate.defer(hwnd, current);
            return false;
        }
    }

    let mut applied = false;
    // 一次拖动会产生连续尺寸。每次 pass 后重新读取实际尺寸；尺寸变了或期间有新
    // 请求就再来一次，直到窗口稳定（上限防止异常环境下死循环）。
    for _ in 0..8 {
        applied |= apply_pass(
            win,
            hwnd,
            current.radius_milli as f64 / 1000.0,
            current.target,
            corner_exponent(current.corner_milli),
        );
        let stable = match win.outer_size() {
            Ok(size) => {
                REGIONS
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .last_pass_size(hwnd)
                    == Some((size.width as i32, size.height as i32))
            }
            Err(_) => false,
        };
        // 只取**本 hwnd** 的重入请求；其它窗口的请求由它们各自的调用处理。
        let next = gate().take(hwnd);
        if let Some(next) = next {
            if next != current {
                // 目标/半径变了：下一 pass 必须按新参数执行，不能沿用旧形态。
                current = next;
                continue;
            }
            // 参数相同：本次 pass 已覆盖该请求，仅尺寸未稳定时才继续。
        }
        if stable {
            break;
        }
    }

    // 「离开临界区」与「取剩余请求」必须在同一临界区完成：否则两步之间到达的请求
    // 会看到 applying 为空而直接执行，而这里又取不到它；同一临界区内两种路径互斥。
    let leftover = {
        let mut gate = gate();
        gate.leave(hwnd);
        gate.take(hwnd)
    };
    if let Some(next) = leftover {
        let w = win.clone();
        let _ = w.clone().run_on_main_thread(move || {
            let _ = apply_impl(
                &w,
                next.radius_milli as f64 / 1000.0,
                next.target,
                corner_exponent(next.corner_milli),
            );
        });
    }
    applied
}

// 最近一次 pass 实际使用的窗口尺寸：已并入 RegionCache（按 hwnd 隔离）。

/// 圆角在某一行像素内的「抗锯齿支撑起点」（窗口左侧，物理像素）。
///
/// 区域必须覆盖 CSS 真正触及的像素（含极低 alpha 的抗锯齿外沿），否则会把
/// 平滑弧线切成 GDI 硬边；同时又不能覆盖 CSS 完全透明的像素，否则 WebView2
/// 在非激活态回填的白色会从这些像素露出，形成白色细边。
///
/// 判定口径：像素 `[x,x+1] × [y,y+1]` 与圆角圆（圆心 `(r,r)`、半径 `r`）
/// 相交 ⇔ `(r−x−1)^2 + (r−y−1)^2 ≤ r^2`。对 `x` 解出最小整数即本行起点。
/// 125% 下 CSS 22.5px 圆角实测最早着色像素 x = 15/13/11/9/7/3（y=0/1/2/3/5/10），
/// 与本公式逐行一致（见单测与真机截图）。
pub fn css_support_left(y: i32, h: i32, radius: f64) -> i32 {
    css_support_left_profile(y, h, radius, 2.0)
}

/// 带角部曲线的版本：`exponent` = 2 时与 CSS `border-radius` 的圆弧逐像素一致，
/// = 4 时与 CSS `corner-shape: superellipse(2)` 的超椭圆一致（CSS 参数 K=2，数学指数 n=2^K=4）。
pub fn css_support_left_profile(y: i32, h: i32, radius: f64, exponent: f64) -> i32 {
    if radius <= 0.0 || h <= 0 {
        return 0;
    }
    let top = support_from_edge_profile(y, radius, exponent);
    // 底边圆角：同一行相对底边的距离（最后一行 row=0）。
    let bottom = support_from_edge_profile(h - 1 - y, radius, exponent);
    top.max(bottom)
}

/// 距最近一条水平边 `row` 行处，圆角圆的支撑起点。
/// 距最近一条水平边 `row` 行处，圆弧的支撑起点（`exponent = 2` 的快捷方式）。
/// 生产路径统一走 `support_from_edge_profile`；这里保留给既有测试与文档口径。
#[allow(dead_code)]
pub fn support_from_edge(row: i32, radius: f64) -> i32 {
    support_from_edge_profile(row, radius, 2.0)
}

/// 距水平边 `row` 行处的**角部曲线**支撑起点（物理像素）。
///
/// 采样口径与 CSS 抗锯齿一致：判定像素 `[x,x+1] × [y,y+1]` 是否与角部曲线内部相交。
/// - `exponent = 2`：`((r−x−1)/r)^2 + ((r−y−1)/r)^2 ≤ 1`，即圆弧（与旧实现逐像素一致）；
/// - `exponent = 4`：同一不等式换成四次超椭圆 `u^4 + v^4 ≤ 1`，对应 CSS
///   `corner-shape: superellipse(2)`（规范参数 K 与数学指数 n 的关系是 n = 2^K；
///   K=2 ⇒ n=4 才是苹果式 squircle，K=4 会得到 n=16 的近方形角）。
///
/// 对 x 反解：`u ≤ (1 − v^n)^(1/n)`，`x ≥ r − 1 − r·u`，取最小整数即本行起点。
pub fn support_from_edge_profile(row: i32, radius: f64, exponent: f64) -> i32 {
    if row < 0 || (row as f64) >= radius {
        return 0;
    }
    let dy = radius - (row as f64 + 1.0);
    let n = if exponent.is_finite() {
        exponent.clamp(2.0, 6.0)
    } else {
        2.0
    };
    let dx = if (n - 2.0).abs() < 1e-9 {
        // 圆弧：保留原开方路径，避免 powf 末位误差改变既有逐像素结果。
        (radius * radius - dy * dy).max(0.0).sqrt()
    } else {
        let v = (dy / radius).abs();
        let u = (1.0 - v.powf(n)).max(0.0).powf(1.0 / n);
        radius * u
    };
    // 像素 [x,x+1] 与该行曲线相交的最小整数 x。
    let x = (radius - 1.0 - dx).ceil() as i32;
    x.max(0)
}

/// 主窗圆角区域：按行构造 CSS 圆角的**像素支撑形状**（逐行矩形并集）。
///
/// 圆角区域不是简单的 `CreateRoundRectRgn`：单个圆的区域无法同时满足
/// 「覆盖切点处 7~8px 的 AA 支撑」与「不覆盖任何完全透明像素」。逐行取
/// `css_support_left()` 得到的矩形并集，既保留 CSS 抗锯齿外沿，又与 CSS
/// 可见像素一一对应（圆角外不产生白色填充，也不产生多余命中）。
#[cfg(windows)]
pub fn main_region_rgn(
    w: i32,
    h: i32,
    radius: f64,
) -> Option<windows_sys::Win32::Graphics::Gdi::HRGN> {
    use windows_sys::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, DeleteObject, RGN_ERROR, RGN_OR,
    };

    if w <= 0 || h <= 0 {
        return None;
    }
    // 与 CSS 的 border-radius 钳制口径一致：半径不超过短边一半。
    let radius = radius.min(w.min(h) as f64 / 2.0);
    unsafe {
        if radius <= 0.0 {
            let rgn = CreateRectRgn(0, 0, w + 1, h + 1);
            return (!rgn.is_null()).then_some(rgn);
        }
        let rgn = CreateRectRgn(0, 0, 0, 0);
        if rgn.is_null() {
            return None;
        }
        let mut y = 0;
        while y < h {
            let x = css_support_left(y, h, radius).min(w / 2);
            // 同一起点的连续行合并为一个矩形，避免为每一行都 CombineRgn。
            let mut y_end = y + 1;
            while y_end < h && css_support_left(y_end, h, radius).min(w / 2) == x {
                y_end += 1;
            }
            let right = (w - x).max(x + 1);
            let rect = CreateRectRgn(x, y, right, y_end);
            if rect.is_null() || CombineRgn(rgn, rgn, rect, RGN_OR) == RGN_ERROR {
                if !rect.is_null() {
                    DeleteObject(rect as _);
                }
                DeleteObject(rgn as _);
                return None;
            }
            DeleteObject(rect as _);
            y = y_end;
        }
        Some(rgn)
    }
}

/// 任意圆角矩形的**像素支撑区域**（与 CSS `border-radius` 的弧逐行对齐）。
///
/// `CreateRoundRectRgn` 的弧是 GDI 的硬边椭圆：面板半径 22~24px 时它与 CSS 弧
/// 最多差 2px，在浅色玻璃面板上会形成一圈可见阶梯（正是「矩形拼接感」的
/// 来源之一）。这里复用主窗的 `support_from_edge()`：逐行求「CSS 弧最早着色的
/// 像素」，把相同起点合并成矩形并集，再平移到 `(x0, y0)`。
///
/// 胶囊面板与右键菜单弹窗（`ShapeTarget::Popup`）共用本函数：弹窗半径 16px
/// 虽小，但 `CreateRoundRectRgn` 的硬边仍会切进 CSS 抗锯齿弧（深色桌面上是
/// 一圈白色阶梯，浅色桌面上是灰黑锯齿），因此不再保留弹窗专用的硬边椭圆。
///
/// 右/下边界用**开区间**（`x0 + w`），与 CSS 盒子尺寸一一对应；主窗那套 `+1`
/// 口径只影响包围盒回读的 1px 容差，这里不需要。
#[cfg(windows)]
pub fn support_rect_rgn(
    x0: i32,
    y0: i32,
    w: i32,
    h: i32,
    radius: f64,
) -> Option<windows_sys::Win32::Graphics::Gdi::HRGN> {
    support_rect_rgn_profile(x0, y0, w, h, radius, 2.0)
}

/// 带角部曲线的像素支撑区域。`exponent = 2` 与 `support_rect_rgn` 完全等价；
/// 其他指数用于工作台连续圆角（`corner-shape: superellipse(K)`，n = 2^K），逐行支撑点由
/// `support_from_edge_profile` 计算，其余（DPI、平移、矩形合并）逻辑完全相同。
#[cfg(windows)]
pub fn support_rect_rgn_profile(
    x0: i32,
    y0: i32,
    w: i32,
    h: i32,
    radius: f64,
    exponent: f64,
) -> Option<windows_sys::Win32::Graphics::Gdi::HRGN> {
    use windows_sys::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, DeleteObject, RGN_ERROR, RGN_OR,
    };

    if w <= 0 || h <= 0 {
        return None;
    }
    unsafe {
        let radius = radius.min(w.min(h) as f64 / 2.0);
        if radius <= 0.0 {
            let rgn = CreateRectRgn(x0, y0, x0 + w, y0 + h);
            return (!rgn.is_null()).then_some(rgn);
        }
        let rgn = CreateRectRgn(0, 0, 0, 0);
        if rgn.is_null() {
            return None;
        }
        let mut y = 0;
        while y < h {
            let x = css_support_left_profile(y, h, radius, exponent).min(w / 2);
            let mut y_end = y + 1;
            while y_end < h && css_support_left_profile(y_end, h, radius, exponent).min(w / 2) == x
            {
                y_end += 1;
            }
            let right = (w - x).max(x + 1);
            let rect = CreateRectRgn(x0 + x, y0 + y, x0 + right, y0 + y_end);
            if rect.is_null() || CombineRgn(rgn, rgn, rect, RGN_OR) == RGN_ERROR {
                if !rect.is_null() {
                    DeleteObject(rect as _);
                }
                DeleteObject(rgn as _);
                return None;
            }
            DeleteObject(rect as _);
            y = y_end;
        }
        Some(rgn)
    }
}

/// CSS 圆角对应的物理像素半径（用于区域缓存 stamp 与回读点判定；
/// 实际区域形状由 `main_region_rgn` / `support_rect_rgn` 的逐行支撑算法生成）。
pub fn rounded_region_radius(logical_radius: f64, scale: f64) -> i32 {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let logical = if logical_radius.is_finite() {
        logical_radius.clamp(0.0, 40.0)
    } else {
        18.0
    };
    (logical * scale).round() as i32
}

#[cfg(windows)]
pub fn apply_pass<R: Runtime>(
    win: &WebviewWindow<R>,
    hwnd: isize,
    logical_radius: f64,
    target: ShapeTarget,
    exponent: f64,
) -> bool {
    use windows_sys::Win32::Graphics::Gdi::{DeleteObject, SetWindowRgn};

    // 系统模态移动循环内（拖拽整个窗口）：窗口移动不改变尺寸与区域内容，
    // 因此不做回读、不写 DWM，松手后由 `flush_deferred` 一次性校准。
    // 尺寸/DPI 真变（拖动窗口边缘）仍会走重建路径，只是同样跳过回读与 DWM。
    let dragging = target == ShapeTarget::Main && crate::magnetic::in_size_move(hwnd);
    if dragging {
        DEFERRED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(hwnd);
    }

    // 每次都重新读取几何：外层 pass 开始后窗口可能又被拖动了。
    let size = match win.outer_size() {
        Ok(s) if s.width > 0 && s.height > 0 => s,
        _ => return false,
    };
    let scale = win.scale_factor().unwrap_or(1.0);
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let w = size.width as i32;
    let h = size.height as i32;
    let r = rounded_region_radius(logical_radius, scale);
    let css_phys = {
        let logical = if logical_radius.is_finite() {
            logical_radius.clamp(0.0, 40.0)
        } else {
            18.0
        };
        logical * scale
    };
    let scale_milli = (scale * 1000.0).round() as u32;
    REGIONS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .set_last_pass_size(hwnd, (w, h));

    if !flag("TASK_DOCK_WINDOW_REGION") {
        // 诊断模式：不设置区域，同时丢弃该窗口缓存，避免下次开启时误判为已应用。
        REGIONS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .forget(hwnd);
        apply_dwm(hwnd, false);
        return false;
    }

    // ── 分类胶囊模式：只露出轨道（折叠）或「轨道 ∪ 面板」（展开）──
    // 区域外的内容不被绘制、也不接收鼠标命中（Win32 SetWindowRgn 语义）。
    // 窗口位置/尺寸在停靠期间保持不变，区域切换是唯一的视觉状态变化。
    if target == ShapeTarget::Main {
        if let Some(cap) = capsule_for(hwnd) {
            // 停靠形态（胶囊/极简标签）去掉窗口边框：深色系统主题下 Windows 11
            // 的 1px 白色系统边框会从翼片半透明尖端透出，见 `set_borderless_frame`。
            set_borderless_frame(hwnd, true);
            let ok = apply_capsule_pass(hwnd, w, h, scale, cap, dragging);
            // 胶囊/极简轮廓变了，伴生阴影必须按新区域重画（拖拽中由窗口过程跟随）。
            if !dragging {
                crate::window_shadow::sync(hwnd);
            }
            return ok;
        }
        // 完整窗（含停靠完整面板）恢复进入停靠前记录的边框位，保留原生缩放。
        set_borderless_frame(hwnd, false);
        // 启动停靠恢复：区域先裁成 1×1 空白，等前端把几何 + 轨道区域一次做完。
        // 胶囊优先（见 `BLANK` 注释）：这里只在**还没有胶囊状态**时生效。
        if blank_for(hwnd) {
            if apply_blank_pass(hwnd) {
                return true;
            }
            // 空白区域没生效：撤销标记并退回正常区域，绝不留下不可见窗口。
            set_blank(hwnd, false);
        }
    }

    // 主窗与弹窗都使用逐行构造的 CSS 圆角像素支撑形状（保留 AA 外沿、
    // 不覆盖任何完全透明的像素）：可见轮廓由 CSS 抗锯齿弧定义，区域不提供硬边。
    let stamp = RegionStamp {
        hwnd,
        width: size.width,
        height: size.height,
        radius: r as u32,
        scale_milli,
        corner: corner_milli(exponent),
    };
    let stamp_current = {
        let cache = REGIONS.lock().unwrap_or_else(|e| e.into_inner());
        cache.is_current(&stamp)
    };
    // 拖拽中跳过 `GetWindowRgn` 回读（逐帧 GDI 回读与 DWM 查询会打断合成）；
    // 松手后的 flush 会做一次完整回读校验。
    let current = stamp_current && (dragging || region_is_current(hwnd, w, h, r));
    drag_diag(hwnd, w, h, scale, dragging, stamp_current, !current);

    let mut ok = current;
    if !current {
        ok = unsafe {
            let rgn = if target == ShapeTarget::Main {
                main_region_rgn(w, h, css_phys)
            } else {
                // 弹窗不再用 CreateRoundRectRgn（GDI 二值硬边会切进 CSS AA 弧，
                // 四角表现为阶梯锯齿）；与胶囊面板共用同一像素支撑形状。
                // 工作台可额外指定角部指数（连续圆角），其余弹窗仍是圆弧。
                support_rect_rgn_profile(0, 0, w, h, css_phys, exponent)
            };
            match rgn {
                None => false,
                Some(rgn) => {
                    if SetWindowRgn(hwnd as _, rgn, 1) == 0 {
                        // 失败时区域未被系统接管，仍归调用方，必须释放。
                        DeleteObject(rgn as _);
                        false
                    } else {
                        true
                    }
                }
            }
        };
        if ok {
            REGIONS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .update(stamp);
        }
    }

    if target == ShapeTarget::Main {
        // DWM 角偏好由区域形态决定（纯函数契约，见 `dwm_rounded_for`）：
        // 整窗区域与胶囊区域都 DONOTROUND；只有区域写入失败、退回系统圆角兜底时才 ROUND。
        // 拖拽中不写 DWM（逐帧写会让 DWM 反复重新合成，表现为拖动中整窗透明）；
        // 松手后的 flush 会按当时形态补写一次。
        if !dragging {
            let shape = if ok {
                MainRegionShape::Full
            } else {
                MainRegionShape::FullFallback
            };
            apply_dwm(hwnd, dwm_rounded_for(shape));
        }
    } else {
        // 弹窗与主窗同一契约：区域成功必须 DONOTROUND，否则 DWM 会按整窗矩形
        // 叠加 8 DIP 系统弧与边框/投影，与 CSS 16px 弧形成双圆角/月牙缝。
        apply_dwm(hwnd, dwm_rounded_for_popup(ok));
    }
    // 区域是阴影形状的唯一来源：写完区域后让伴生阴影窗口按新形状重绘。
    // 拖拽中不重绘（逐帧模糊会掉帧），松手后窗口过程/`flush_deferred` 会补齐。
    if !dragging {
        crate::window_shadow::sync(hwnd);
    }
    ok
}
