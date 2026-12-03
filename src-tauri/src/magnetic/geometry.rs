//! 磁吸几何、位移曲线与拖拽模型。

use super::*;

// ── 参数（CSS px；物理像素 = CSS × DPI 缩放）─────────────────
//
// 与前端 `src/lib/edgeSnap.ts` 的 `SNAP_MAGNET_*` 是**跨端契约**：
// 两端各有单测锁定同一组数字，改动必须同步（见 `magnet_contract_matches_frontend`）。

/// 吸引作用范围：窗口距边缘 ≤ 该值开始受磁力（宽于停靠确认阈值 24，
/// 「先有吸力、后出提示」）。2026-11-02 由 56 收窄到 50（用户反馈介入过早）。
pub const ATTRACT_RANGE_CSS: f64 = 50.0;
/// 最大额外吸引位移（窗口领先鼠标的上限）。
pub const ATTRACT_MAX_LEAD_CSS: f64 = 16.0;
/// 脱离所需拖动位移（游标沿法向向外的位移）。
pub const RELEASE_DRAG_CSS: f64 = 32.0;
/// 脱离**提交**阈值（窗口实际位移）：小于它松手则回弹贴平。
/// 与前端 `SNAP_UNDOCK_DRAG_PX` 同值——两套规则必须指向同一物理量。
pub const COMMIT_DRAG_CSS: f64 = 24.0;
/// 重新武装距离：突破后窗口需离开边缘超过该值才重新受吸引（滞回）。
pub const REARM_DIST_CSS: f64 = 96.0;
/// 释放后残留滞后（游标与窗口的位置差）的衰减时间常数。
pub const LAG_DECAY_MS: f64 = 110.0;

/// 方向枚举：与前端 `SnapEdge` 一一对应（0=left 1=right 2=top 3=bottom）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Edge {
    Left,
    Right,
    Top,
    Bottom,
}

pub const EDGES: [Edge; 4] = [Edge::Left, Edge::Right, Edge::Top, Edge::Bottom];

impl Edge {
    pub fn from_id(id: u8) -> Option<Edge> {
        match id {
            0 => Some(Edge::Left),
            1 => Some(Edge::Right),
            2 => Some(Edge::Top),
            3 => Some(Edge::Bottom),
            _ => None,
        }
    }

    pub fn id(self) -> u8 {
        match self {
            Edge::Left => 0,
            Edge::Right => 1,
            Edge::Top => 2,
            Edge::Bottom => 3,
        }
    }

    /// 法向是否沿 x 轴（左右停靠）——沿边方向是另一条轴。
    pub fn normal_is_x(self) -> bool {
        matches!(self, Edge::Left | Edge::Right)
    }

    /// 外法向符号：+1 = 「离开屏幕边」时坐标增大（left/top），-1 = 坐标减小（right/bottom）。
    pub fn outward_sign(self) -> i32 {
        match self {
            Edge::Left | Edge::Top => 1,
            Edge::Right | Edge::Bottom => -1,
        }
    }
}

/// 矩形（物理像素，左上角 + 宽高），与 Tauri `outerPosition/outerSize` 同口径。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }
}

/// 窗口到工作区某条边的距离（≥0 在内侧；负值表示已越出该边）。
pub fn edge_distance(r: Rect, area: Rect, edge: Edge) -> f64 {
    match edge {
        Edge::Left => (r.x - area.x) as f64,
        Edge::Right => (area.x + area.w - (r.x + r.w)) as f64,
        Edge::Top => (r.y - area.y) as f64,
        Edge::Bottom => (area.y + area.h - (r.y + r.h)) as f64,
    }
}

/// 窗口中心是否落在工作区沿边跨度内（防止在另一屏误判）。
pub fn center_within_span(r: Rect, area: Rect, edge: Edge) -> bool {
    if edge.normal_is_x() {
        let cy = r.y as f64 + r.h as f64 / 2.0;
        cy >= area.y as f64 && cy <= (area.y + area.h) as f64
    } else {
        let cx = r.x as f64 + r.w as f64 / 2.0;
        cx >= area.x as f64 && cx <= (area.x + area.w) as f64
    }
}

/// 最近的可吸附边（与前端 `detectCandidateEdge` 同一口径：中心在跨度内、取最小距离）。
pub fn nearest_edge(r: Rect, area: Rect, max_dist: f64) -> Option<Edge> {
    let mut best: Option<Edge> = None;
    let mut best_d = f64::INFINITY;
    for edge in EDGES {
        if !center_within_span(r, area, edge) {
            continue;
        }
        let d = edge_distance(r, area, edge);
        // 明显越出（超过负向退出保护）的轴不参与选边：它的负距离在 argmin 中
        // 恒小于其他边，会把用户真正逼近的边整体遮蔽成 None（2026-11-08
        // 与前端 detectCandidateEdge 同口径修复）。滞回带内的轻微越出不变。
        if d < -ATTRACT_RANGE_CSS {
            continue;
        }
        if d < best_d {
            best_d = d;
            best = Some(edge);
        }
    }
    match best {
        // 允许轻微越出（用户把窗口压过边缘），明显越出（< -EXIT）不判
        Some(e) if best_d <= max_dist && best_d >= -ATTRACT_RANGE_CSS => Some(e),
        _ => None,
    }
}

/// 沿法向平移：`delta > 0` = 离开屏幕边（朝屏幕内部）。
pub fn shift_normal(r: Rect, edge: Edge, delta: f64) -> Rect {
    let d = delta.round() as i32;
    match edge {
        Edge::Left => Rect { x: r.x + d, ..r },
        Edge::Right => Rect { x: r.x - d, ..r },
        Edge::Top => Rect { y: r.y + d, ..r },
        Edge::Bottom => Rect { y: r.y - d, ..r },
    }
}

/// 窗口相对 `base` 的法向位移（外法向为正 = 离开屏幕边）。
pub fn normal_offset(r: Rect, base: Rect, edge: Edge) -> f64 {
    let raw = if edge.normal_is_x() {
        (r.x - base.x) as f64
    } else {
        (r.y - base.y) as f64
    };
    raw * edge.outward_sign() as f64
}

/// 沿边平移量（不带符号；前端 `alongDeviation` 的 Rust 对照实现，仅供测试）。
#[cfg(test)]
pub fn along_offset(r: Rect, base: Rect, edge: Edge) -> f64 {
    if edge.normal_is_x() {
        (r.y - base.y) as f64
    } else {
        (r.x - base.x) as f64
    }
}

/// 把沿边坐标钳制进工作区（法向不动）。停靠期窗口是 400×420 的容器，
/// 钳制它等价于保证轨道不会被拖出屏幕。
pub fn clamp_along(r: Rect, area: Rect, edge: Edge) -> Rect {
    if edge.normal_is_x() {
        let lo = area.y;
        let hi = (area.y + area.h - r.h).max(area.y);
        Rect {
            y: r.y.clamp(lo, hi),
            ..r
        }
    } else {
        let lo = area.x;
        let hi = (area.x + area.w - r.w).max(area.x);
        Rect {
            x: r.x.clamp(lo, hi),
            ..r
        }
    }
}

/// 拖离解除的鼠标锚定矩形（纯函数，物理像素）：标题栏中心 = 光标。
///
/// 与前端 `src/lib/edgeSnap.ts` 的 `undockAnchorTarget` 同口径（两端单测 +
/// 契约用例互锁），**只**负责几何：
///
/// - 光标参考值先钳进工作区（拖到任务栏上方时窗口仍按屏内光标摆放）；
/// - 目标位置 = `(cursor − w/2, cursor − titlebar/2)`，再钳进工作区；
/// - 结果保证光标落在窗口矩形内（不落在窗外）；工作区足够时落在标题栏带内，
///   不足时（如光标贴近下缘、窗口比剩余空间高）窗口完整可见优先——
///   这是「不把窗口大面积放出屏幕」与「可继续拖动」之间的最小位移取舍；
/// - 尺寸大于工作区时收敛到工作区尺寸，钳制区间恒合法。
pub fn undock_anchor_rect(cursor: (f64, f64), w: i32, h: i32, titlebar: f64, area: Rect) -> Rect {
    let w = w.clamp(1, area.w.max(1));
    let h = h.clamp(1, area.h.max(1));
    let tb = if titlebar.is_finite() && titlebar > 0.0 {
        titlebar
    } else {
        0.0
    };
    let ax = cursor.0.clamp(area.x as f64, (area.x + area.w) as f64);
    let ay = cursor.1.clamp(area.y as f64, (area.y + area.h) as f64);
    let x = ((ax - w as f64 / 2.0).round() as i32).clamp(area.x, area.x + area.w - w);
    let y = ((ay - tb / 2.0).round() as i32).clamp(area.y, area.y + area.h - h);
    Rect::new(x, y, w, h)
}

pub fn smoothstep(u: f64) -> f64 {
    let u = u.clamp(0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}

/// 吸引曲线：窗口距边 `d` 时的**额外吸引位移**（朝边缘，≥0）。
///
/// - `d ≥ range` → 0（磁场外完全跟随鼠标）；
/// - `d → 0` → 单调增大到 `max_lead`，但被 `d` 本身钳住（绝不把窗口推出屏幕边）；
/// - 连续、一阶大致光滑、有界；不使用任何随时间演化的状态（无动画循环）。
pub fn attraction_lead(d: f64, range: f64, max_lead: f64) -> f64 {
    // 原 `!(range > 0.0)` 的等价展开（含 NaN 防御）：非正或非数都视为无磁场
    if range <= 0.0 || range.is_nan() || max_lead <= 0.0 || max_lead.is_nan() || d >= range {
        return 0.0;
    }
    if d <= 0.0 {
        return 0.0; // 已压过边缘：不再加力，避免把窗口进一步推出屏幕
    }
    let lead = max_lead * smoothstep(1.0 - d / range);
    lead.min(d) // 保证 结果距离 = d - lead ≥ 0
}

/// 脱离阻力曲线：游标沿法向外移 `d` 时窗口的**实际位移**（0 ≤ disp < d）。
///
/// `disp = d²/(2D)`：起点斜率为 0（刚开始拉几乎不动 = 被吸住），
/// 随 d 增大逐渐"让步"；`d = D` 时位移恰为 `D/2`，随后一次性释放。
pub fn release_displacement(d: f64, release: f64) -> f64 {
    if release <= 0.0 || release.is_nan() || d <= 0.0 {
        return 0.0;
    }
    let d = d.min(release);
    d * d / (2.0 * release)
}

/// Windows Snap 抑制目标（纯函数，可单测）。
///
/// 返回 `Some(true)` = 应清除 `WS_MAXIMIZEBOX`（不可最大化 ⇒ 系统不提供
/// Snap Bar / 贴靠飞出）；`Some(false)` = 应恢复系统默认样式；
/// `None` = 本次不切换（拖拽循环内解除吸附时，恢复推迟到 `WM_EXITSIZEMOVE`）。
pub fn snap_suppression_target(docked: bool, in_size_move: bool, enabled: bool) -> Option<bool> {
    if !enabled {
        // 吸附整体关闭：无论如何恢复系统默认样式（前端关闭时会同时清停靠位，
        // 这里按防御口径独立判断，避免任何时序组合残留抑制）
        return Some(false);
    }
    if docked {
        return Some(true);
    }
    if in_size_move {
        // 拖拽循环内解除吸附：保证"从吸附状态拖出"的整个手势期间
        // 系统贴靠 UI 不介入，循环退出（WM_EXITSIZEMOVE）后再恢复
        return None;
    }
    Some(false)
}

/// 拖拽模式（单次拖拽内的状态机）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DragMode {
    /// 未停靠：只做吸引
    Free,
    /// 停靠中且未突破：只做阻力
    Resist,
    /// 已突破：窗口 1:1 跟随鼠标（残留滞后按事件衰减）
    Released,
}

/// 拖拽锚点：把系统提案还原成「没有磁力时窗口本该在的位置」。
///
/// 关键事实（真机实测，见 `tmp/acceptance/magnetic-drag-resistance/`）：
/// 系统模态移动循环**不是**无反馈的，`propₙ₊₁ = appliedₙ + Δcursor`。
/// 若直接拿 `WM_MOVING` 的提案当基准去算距离，我们施加的领先量会在下一帧
/// 被系统吸收成新基准，`d` 重新变大 → 领先量逐帧累积（实测累积到 48px，
/// 远超 `ATTRACT_MAX_LEAD_CSS`，且让窗口永久偏移、贴边时吸引反而消失）。
///
/// 因此这里自己维护锚点：起点矩形 + 光标累积位移 → 还原 1:1 矩形。
/// 磁力只作用在这个还原矩形上，施加结果不再回流。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DragAnchor {
    /// 拖拽开始时的窗口矩形（物理像素）
    rect: Rect,
    /// 拖拽开始时的光标位置（物理像素）
    cursor: (f64, f64),
}

impl DragAnchor {
    pub fn new(rect: Rect, cursor: (f64, f64)) -> Self {
        Self { rect, cursor }
    }

    /// 重新锚定（尺寸被系统改动后调用，避免用旧尺寸算位移）。
    pub fn rebase(&mut self, rect: Rect, cursor: (f64, f64)) {
        self.rect = rect;
        self.cursor = cursor;
    }

    /// 由当前光标还原「未施加磁力」的矩形。
    ///
    /// 宽高始终取系统提案（Aero Snap 等可能改尺寸）；一旦尺寸变了，
    /// 说明系统接管了几何，返回 `None` 让调用方重锚并跳过磁力。
    pub fn raw(&self, proposed: Rect, cursor: (f64, f64)) -> Option<Rect> {
        if proposed.w <= 0 || proposed.h <= 0 {
            return None; // 退化矩形（系统移动循环首帧）：不是真实几何
        }
        if proposed.w != self.rect.w || proposed.h != self.rect.h {
            return None;
        }
        let dx = cursor.0 - self.cursor.0;
        let dy = cursor.1 - self.cursor.1;
        if !dx.is_finite() || !dy.is_finite() {
            return None;
        }
        Some(Rect {
            x: self.rect.x + dx.round() as i32,
            y: self.rect.y + dy.round() as i32,
            w: proposed.w,
            h: proposed.h,
        })
    }
}

/// 一次拖拽的磁力模型。所有时间/几何都从参数注入，纯函数式可单测。
#[derive(Clone, Copy, Debug)]
pub struct DragModel {
    pub(crate) mode: DragMode,
    /// 当前作用的边（Free 下 = 最近边，可能是 None）
    pub edge: Option<Edge>,
    /// 停靠边 + 齐平矩形（Resist/Released 有效）
    pub(crate) docked: Option<(Edge, Rect)>,
    /// 突破后残留的游标-窗口滞后（物理像素，沿外法向）
    pub(crate) lag: f64,
    pub(crate) last_ms: f64,
    /// 吸引是否已武装（突破后需离开边缘足够远才重新武装）
    pub(crate) armed: bool,
    pub(crate) scale: f64,
}

impl Default for DragModel {
    fn default() -> Self {
        Self {
            mode: DragMode::Free,
            edge: None,
            docked: None,
            lag: 0.0,
            last_ms: 0.0,
            armed: true,
            scale: 1.0,
        }
    }
}

impl DragModel {
    /// 开始一次拖拽。`docked` 非空 = 从停靠态被拖起。
    pub fn begin(docked: Option<(Edge, Rect)>, scale: f64, now_ms: f64) -> Self {
        let scale = if scale.is_finite() && scale > 0.0 {
            scale
        } else {
            1.0
        };
        Self {
            mode: if docked.is_some() {
                DragMode::Resist
            } else {
                DragMode::Free
            },
            edge: docked.map(|(e, _)| e),
            docked,
            lag: 0.0,
            last_ms: now_ms,
            armed: true,
            scale,
        }
    }

    pub fn mode(&self) -> DragMode {
        self.mode
    }

    /// 自由窗口：返回施加吸引后的矩形。
    pub fn adjust_free(&mut self, proposed: Rect, area: Rect, now_ms: f64) -> Rect {
        let _ = now_ms;
        let range = ATTRACT_RANGE_CSS * self.scale;
        let max_lead = ATTRACT_MAX_LEAD_CSS * self.scale;
        let rearm = REARM_DIST_CSS * self.scale;

        // 滞回：突破后必须离开边缘足够远才重新受吸引
        if !self.armed {
            let far = EDGES
                .iter()
                .map(|&e| edge_distance(proposed, area, e))
                .fold(f64::NEG_INFINITY, f64::max);
            if far > rearm {
                self.armed = true;
            }
        }

        let edge = nearest_edge(proposed, area, range);
        self.edge = edge;
        match edge {
            Some(e) if self.armed => {
                let d = edge_distance(proposed, area, e);
                let lead = attraction_lead(d, range, max_lead);
                if lead <= 0.0 {
                    proposed
                } else {
                    shift_normal(proposed, e, -lead)
                }
            }
            _ => proposed,
        }
    }

    /// 停靠中：返回施加阻力/释放后的矩形。
    pub fn adjust_docked(&mut self, proposed: Rect, area: Rect, now_ms: f64) -> Rect {
        let Some((edge, base)) = self.docked else {
            return proposed;
        };
        let release = RELEASE_DRAG_CSS * self.scale;
        let d = normal_offset(proposed, base, edge);

        if self.mode == DragMode::Resist {
            if d <= 0.0 {
                // 往里推：法向钳回齐平位（胶囊不能被推进屏幕边缘外）
                let r = shift_normal(proposed, edge, -d);
                return clamp_along(r, area, edge);
            }
            if d < release {
                let disp = release_displacement(d, release);
                let r = shift_normal(proposed, edge, disp - d);
                return clamp_along(r, area, edge);
            }
            // 突破：冻结当前滞后，此后 1:1 跟随（无跳变）
            self.mode = DragMode::Released;
            self.armed = false;
            self.lag = release - release_displacement(release, release);
            self.last_ms = now_ms;
        }

        if self.mode == DragMode::Released {
            let dt = (now_ms - self.last_ms).max(0.0);
            self.last_ms = now_ms;
            if self.lag > 0.0 {
                self.lag *= (-dt / LAG_DECAY_MS).exp();
                if self.lag < 0.5 {
                    self.lag = 0.0;
                }
            }
            let r = shift_normal(proposed, edge, -self.lag);
            return clamp_along(r, area, edge);
        }

        proposed
    }

    /// 拖拽结束：需要回弹时返回目标矩形（贴回齐平位，保留沿边位置）。
    ///
    /// - `Resist`：任何法向位移都回弹（未突破 = 用户只是轻拉）；
    /// - `Released`：窗口位移 < `COMMIT_DRAG_CSS` 时回弹，否则交给前端解除；
    /// - `Free`：不处理（停靠由前端确认）。
    pub fn finish(&mut self, applied: Rect) -> Option<Rect> {
        let (edge, base) = self.docked?;
        let d = normal_offset(applied, base, edge);
        let snap = match self.mode {
            // 未突破：任何法向位移都回弹（用户只是轻拉，磁力把它拉回去）
            DragMode::Resist => d.abs() > 0.5,
            // 已突破但窗口位移仍不足提交阈值：回弹，绝不停在半脱开状态
            // （"手感上已放手"与"几何上已拖离"是两件事，后者才允许解除）
            DragMode::Released => d < COMMIT_DRAG_CSS * self.scale,
            DragMode::Free => false,
        };
        if snap {
            Some(shift_normal(applied, edge, -d))
        } else {
            None
        }
    }
}
