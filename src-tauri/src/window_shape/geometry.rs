//! 胶囊翼片几何与区域采样。

use super::*;

/// 胶囊区域矩形（**显式宽高**，杜绝依赖变量名推断方向）。
///
/// 轨道（rail）现在是非矩形轮廓，这里的矩形只作为它的**外框**（包围盒）；
/// 真正参与裁剪与命中判定的是 `CapsuleRegionSet::rail_polygon`。
/// 面板仍是圆角矩形，`radius` 只对面板有意义。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CapsuleRegionRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub radius: i32,
}

impl CapsuleRegionRect {
    #[cfg(test)]
    pub(crate) fn contains(&self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.width && py >= self.y && py < self.y + self.height
    }
    pub(crate) fn center(&self) -> (i32, i32) {
        (self.x + self.width / 2, self.y + self.height / 2)
    }
}

// ── 液态融合翼片几何（与 `src/lib/capsuleShape.ts` 逐点一致）────────
//
// 单一参数化形状：边空间里「贴边一侧切线水平、壁切线垂直」，四边只换映射
// 不换形状。前端 SVG 可见轮廓与这里的区域多边形**取自同一个采样函数**
// （同样的段数、同样的取整），所以「CSS 轮廓 = Win32 区域」是构造性成立的，
// 不依赖容差。两端各有一组金标准点位单测锁定。

/// 单侧液态肩部的沿边跨度（CSS px）：约为厚度的 1.07 倍 → 宽而浅的过渡。
pub const CAPSULE_SHOULDER_CSS: u32 = 88;
/// 肩部起点控制柄占肩宽的比例（与前端 `WING_CREST_RATIO` 相同）。
pub const WING_CREST_RATIO: f64 = 0.435;
/// 肩部终点控制柄占肩宽的比例（与前端 `WING_TAIL_RATIO` 相同）。
pub const WING_TAIL_RATIO: f64 = 0.565;
/// 每个肩部的贝塞尔采样段数（与前端 `WING_SAMPLES` 相同）。
pub const WING_SAMPLES: usize = 18;

/// 与前端 `roundPx` 相同的取整（.5 一律向 +∞，避免两端在半点上分叉）。
pub fn round_px(v: f64) -> i32 {
    (v + 0.5).floor() as i32
}

/// 翼片参数（物理像素）：(厚度, 平直主体长度, 单侧肩宽)。
pub fn wing_metrics(scale: f64, thickness_css: u32, length_css: u32) -> (i32, i32, i32) {
    let s = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let thickness = round_px(thickness_css as f64 * s).max(1);
    let length = round_px(length_css as f64 * s).max(1);
    // 肩宽至少 1px：为 0 时肩部退化成一竖直边，形状会重新变成圆角矩形
    let shoulder = round_px(CAPSULE_SHOULDER_CSS as f64 * s).max(1);
    (thickness, length, shoulder)
}

/// 肩部贝塞尔采样：主体端点 `(0, t)` → 贴边尖端 `(s, 0)`，含两端点。
///
/// 控制点取 `(k·s, t)` 与 `((1−tail)·s, 0)`：两端切线都严格水平，
/// 与主体平边、与屏幕边缘都是 C1 相切（与前端 `shoulderCurve` 逐点一致）。
pub fn shoulder_curve(s: f64, t: f64) -> Vec<(f64, f64)> {
    let p0 = (0.0, t);
    let p1 = (s * WING_CREST_RATIO, t);
    let p2 = (s * (1.0 - WING_TAIL_RATIO), 0.0);
    let p3 = (s, 0.0);
    let mut pts = Vec::with_capacity(WING_SAMPLES + 1);
    for i in 0..=WING_SAMPLES {
        let u = i as f64 / WING_SAMPLES as f64;
        let m = 1.0 - u;
        let (a, b, c, d) = (m * m * m, 3.0 * m * m * u, 3.0 * m * u * u, u * u * u);
        pts.push((
            a * p0.0 + b * p1.0 + c * p2.0 + d * p3.0,
            a * p0.1 + b * p1.1 + c * p2.1 + d * p3.1,
        ));
    }
    pts
}

/// 边空间轮廓（u 沿边、v 由边缘向内），闭合多边形，不含重复的收尾点。
/// 点序：左尖端 → 左肩（逆行）→ 主体 → 右肩 → 右尖端；首尾都落在 `v = 0`。
pub fn edge_space_outline(l: f64, t: f64, s: f64) -> Vec<(f64, f64)> {
    let half = l / 2.0;
    let curve = shoulder_curve(s, t);
    let mut pts: Vec<(f64, f64)> = Vec::with_capacity(2 * curve.len() - 1);
    for p in curve.iter().rev() {
        pts.push((-half - p.0, p.1));
    }
    // i=0 是平直主体的另一端，不能跳过：跳过会让顶边变成一条斜弦
    for p in curve.iter() {
        pts.push((half + p.0, p.1));
    }
    pts
}

pub fn polygon_signed_area(pts: &[(f64, f64)]) -> f64 {
    let n = pts.len();
    let mut a = 0.0;
    for i in 0..n {
        let p = pts[i];
        let q = pts[(i + 1) % n];
        a += p.0 * q.1 - q.0 * p.1;
    }
    a / 2.0
}

/// 沿外法线整体外扩（与前端 `offsetPolygon` 同一算法、同一判据）。
/// 平滑顶点走角平分线 + 斜接补偿；尖点（贴边收束处内角仅约 6°）改为**斜切**，
/// 保证区域到轮廓的距离处处 ≤ delta。
pub fn offset_polygon(pts: &[(f64, f64)], delta: f64) -> Vec<(f64, f64)> {
    let n = pts.len();
    if n < 3 || delta == 0.0 {
        return pts.to_vec();
    }
    // y 向下：有向面积为正 → 内部在有向边的 (-dy,dx) 侧 → 外法线 = (dy,-dx)
    let sign = if polygon_signed_area(pts) >= 0.0 {
        1.0
    } else {
        -1.0
    };
    let normal = |a: (f64, f64), b: (f64, f64)| {
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let len = (dx * dx + dy * dy).sqrt().max(1e-9);
        (sign * dy / len, -sign * dx / len)
    };
    let mut out = Vec::with_capacity(n + 4);
    for i in 0..n {
        let p = pts[i];
        let n1 = normal(pts[(i + n - 1) % n], p);
        let n2 = normal(p, pts[(i + 1) % n]);
        if n1.0 * n2.0 + n1.1 * n2.1 < 0.7 {
            out.push((p.0 + n1.0 * delta, p.1 + n1.1 * delta));
            out.push((p.0 + n2.0 * delta, p.1 + n2.1 * delta));
            continue;
        }
        let (mut nx, mut ny) = (n1.0 + n2.0, n1.1 + n2.1);
        let len = (nx * nx + ny * ny).sqrt().max(1e-9);
        nx /= len;
        ny /= len;
        let cos = (n1.0 * nx + n1.1 * ny).max(0.5);
        out.push((p.0 + nx * delta / cos, p.1 + ny * delta / cos));
    }
    out
}

/// 翼片轮廓（轨道**局部**坐标）：返回 `(外框宽, 外框高, 多边形点)`。
/// `inflate` = 区域相对 CSS 轮廓的外扩（物理像素），见 `REGION_AA_INSET`。
pub fn wing_outline(
    edge: u8,
    scale: f64,
    thickness_css: u32,
    length_css: u32,
    inflate: f64,
) -> (i32, i32, Vec<(f64, f64)>) {
    let (t, l, sh) = wing_metrics(scale, thickness_css, length_css);
    let vertical = edge <= 1;
    let along = l + 2 * sh;
    let (bw, bh) = if vertical { (t, along) } else { (along, t) };
    let mut pts = edge_space_outline(l as f64, t as f64, sh as f64);
    for p in pts.iter_mut() {
        let (u, v) = (p.0, p.1);
        *p = match edge {
            0 => (v, bh as f64 / 2.0 + u),             // left  → 贴左缘，沿边向上
            1 => (bw as f64 - v, bh as f64 / 2.0 + u), // right → 贴右缘
            2 => (bw as f64 / 2.0 + u, v),             // top   → 贴上缘
            _ => (bw as f64 / 2.0 + u, bh as f64 - v), // bottom→ 贴下缘
        };
    }
    if inflate > 0.0 {
        pts = offset_polygon(&pts, inflate);
    }
    (bw, bh, pts)
}

/// Edge Tab 区域：贴边的一条极简标签，靠屏幕内侧两角为圆角、贴屏一侧保持直角。
/// 与轨道/面板共用同一窗口（尺寸与位置不变），只把可见与可命中范围收紧到标签。
pub fn capsule_tab_regions(
    window_w: i32,
    window_h: i32,
    scale: f64,
    edge: u8,
) -> Option<CapsuleRegionSet> {
    let tab_w = ((CAPSULE_TAB_WIDTH_CSS as f64) * scale).round() as i32;
    let tab_h = ((CAPSULE_TAB_HEIGHT_CSS as f64) * scale).round() as i32;
    if tab_w <= 0 || tab_h <= 0 {
        return None;
    }
    // 垂直于停靠边的是 tab_w，沿边方向是 tab_h；左右停靠为纵标签，上下停靠为横标签。
    let vertical = edge <= 1;
    let (rect_w, rect_h) = if vertical {
        (tab_w, tab_h)
    } else {
        (tab_h, tab_w)
    };
    if rect_w > window_w || rect_h > window_h {
        return None;
    }
    let (x, y) = match edge {
        0 => (0, (window_h - rect_h) / 2),
        1 => (window_w - rect_w, (window_h - rect_h) / 2),
        2 => ((window_w - rect_w) / 2, 0),
        _ => ((window_w - rect_w) / 2, window_h - rect_h),
    };
    // 2026-11-09 更正：与面板同一口径（见 `capsule_regions` 面板半径注释）。
    // 此前 `floor(8×DPI) - REGION_AA_INSET` 再按「四角圆角」钳到厚度一半，
    // 1.25 缩放下标签区域半径只剩 6（CSS 10），凸圆角上区域反而**超出** CSS 弧：
    // 标签圆角外会露出 3–4px 的窗口底/转场残影，表现为「极简态外面多一层」，
    // 拖拽触发整窗重绘后才消失。标签只有靠屏内侧两角是圆角，半径上限是厚度本身
    // （CSS 8px ≤ 厚度 10px），不能再取厚度一半。
    let radius = (((CAPSULE_TAB_RADIUS_CSS as f64) * scale).round() as i32)
        .max(1)
        .min(rect_w.min(rect_h));
    let local = tab_outline(edge, tab_w, tab_h, radius);
    let rail_polygon: Vec<(i32, i32)> = local
        .iter()
        .map(|&(px, py)| {
            (
                round_px(px + x as f64).clamp(0, window_w),
                round_px(py + y as f64).clamp(0, window_h),
            )
        })
        .collect();
    let rail = CapsuleRegionRect {
        x,
        y,
        width: rect_w,
        height: rect_h,
        radius: 0,
    };
    // 靠屏幕内侧的角必须落在区域外，证明裁的是圆角标签而不是整块矩形。
    let notch_probe = match edge {
        0 => Some((x + rect_w - 1, y)),
        1 => Some((x, y)),
        2 => Some((x, y + rect_h - 1)),
        _ => Some((x, y)),
    };
    Some(CapsuleRegionSet {
        rail,
        rail_polygon,
        panel: None,
        gap_probe: None,
        notch_probe,
    })
}

/// 标签轮廓（局部坐标）：贴屏一侧为直角，靠屏幕内侧两角按 `radius` 采样圆角。
/// 先按「纵向左侧标签」生成，再按停靠边翻转/旋转。
pub fn tab_outline(edge: u8, rect_w: i32, rect_h: i32, radius: i32) -> Vec<(f64, f64)> {
    let (tw, th, r) = (rect_w as f64, rect_h as f64, radius as f64);
    let mut pts: Vec<(f64, f64)> = vec![(0.0, 0.0), (0.0, th), (tw - r, th)];
    push_arc(&mut pts, tw - r, th - r, r, 90.0, 0.0, 6);
    pts.push((tw, r));
    push_arc(&mut pts, tw - r, r, r, 0.0, -90.0, 6);
    pts.into_iter()
        .map(|(v, u)| match edge {
            0 => (v, u),
            1 => (tw - v, u),
            2 => (u, v),
            // 下边：原点在窗口底部，屏幕边为 y=tw（贴屏直角），内侧 y=0 两角圆角。
            _ => (u, tw - v),
        })
        .collect()
}

pub fn push_arc(
    out: &mut Vec<(f64, f64)>,
    cx: f64,
    cy: f64,
    r: f64,
    from: f64,
    to: f64,
    steps: u32,
) {
    for i in 1..=steps {
        let t = from + (to - from) * (i as f64) / (steps as f64);
        let rad = t.to_radians();
        out.push((cx + r * rad.cos(), cy + r * rad.sin()));
    }
}

/// 胶囊区域集合：折叠态只有轨道；展开态 = 轨道 ∪ 面板（轨道为翼片多边形，
/// 面板为圆角矩形，中间由 `gap` 分隔，**不连通**——间隙既不属于区域也不拦截鼠标）。
#[derive(Clone, Debug, PartialEq)]
pub struct CapsuleRegionSet {
    /// 轨道外框（包围盒，供布局与日志使用；命中区见 `rail_polygon`）
    pub rail: CapsuleRegionRect,
    /// 轨道多边形（窗口局部物理像素，已含 AA 外扩、已钳制进窗口）
    pub rail_polygon: Vec<(i32, i32)>,
    pub panel: Option<CapsuleRegionRect>,
    /// 间隙中点：必须落在区域之外（回读验证用）。
    pub gap_probe: Option<(i32, i32)>,
    /// 外框内、翼片轮廓之外的点：必须落在区域之外——用来证明区域真的是
    /// 翼片形状，而不是「外框矩形」（那正是历史上白色大矩形的形态）。
    pub notch_probe: Option<(i32, i32)>,
}

impl CapsuleRegionSet {
    /// 联合区域包围盒（x, y, right, bottom）：由多边形实际点位求得。
    pub fn bounds(&self) -> (i32, i32, i32, i32) {
        let mut left = i32::MAX;
        let mut top = i32::MAX;
        let mut right = i32::MIN;
        let mut bottom = i32::MIN;
        for &(x, y) in &self.rail_polygon {
            left = left.min(x);
            top = top.min(y);
            right = right.max(x);
            bottom = bottom.max(y);
        }
        if self.rail_polygon.is_empty() {
            left = self.rail.x;
            top = self.rail.y;
            right = self.rail.x + self.rail.width;
            bottom = self.rail.y + self.rail.height;
        }
        if let Some(p) = self.panel {
            left = left.min(p.x);
            top = top.min(p.y);
            right = right.max(p.x + p.width);
            bottom = bottom.max(p.y + p.height);
        }
        (left, top, right, bottom)
    }
}

/// 胶囊区域几何（纯函数，跨平台可测）。
///
/// 尺寸约定（与前端 CSS 对齐）：
/// - Left / Right：**纵向**轨道，width = 厚度、height = 主体长度 + 2×外扩；
/// - Top / Bottom：**横向**轨道，width = 主体长度 + 2×外扩、height = 厚度；
/// - 轨道贴停靠边齐平（外扩一侧压在屏幕边缘上，切线水平）；
/// - 面板始终在轨道**内侧**（朝屏幕内部），与轨道同轴居中、间隔 `gap`。
///
/// 物理像素按 DPI 换算。**请求展开但窗口不足以容纳「轨道 ∪ 面板」时返回 `None`**
/// （整次应用失败），绝不退化成「只裁轨道却报告成功」：前端的提交协议以本次
/// 返回值与 `GetWindowRgn` 回读为准，退化成功会让 UI 提交 `docked-revealed`，
/// 表现为「React 显示面板 / 原生只露翼片」并泄露完整工作区控件。
/// 前端在展开前必须先把窗口撑到容器尺寸（`ensureCapsuleContainer`）。
/// 折叠态只要求容纳轨道，窗口足够即可。
pub fn capsule_regions(
    window_w: i32,
    window_h: i32,
    scale: f64,
    cap: &CapsuleParams,
) -> Option<CapsuleRegionSet> {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    if window_w <= 0 || window_h <= 0 {
        return None;
    }
    // 退化防护必须在取整/钳制之前：0 厚度/长度不得被 `max(1)` 兜成 1px
    if cap.thickness_css == 0 || cap.length_css == 0 {
        return None;
    }
    if cap.tab {
        return capsule_tab_regions(window_w, window_h, scale, cap.edge);
    }
    let (thickness, length, shoulder) = wing_metrics(scale, cap.thickness_css, cap.length_css);
    let panel_w_css = clamp_capsule_panel_width(cap.panel_w_css);
    let panel_w = ((panel_w_css as f64) * scale).round() as i32;
    let panel_h = ((CAPSULE_PANEL_HEIGHT_CSS as f64) * scale).round() as i32;
    let gap = ((CAPSULE_GAP_CSS as f64) * scale).round().max(1.0) as i32;
    // 面板区域半径必须与 CSS 完全一致：`support_rect_rgn` 已经按行取 CSS 圆角的
    // 抗锯齿支撑像素（区域边落在 ~0 alpha 的最外像素上），不需要再内收。
    // 2026-11-08 更正：此前按 `- REGION_AA_INSET` 取更小的半径；但**凸圆角**上
    // 半径越小，区域在角部反而越靠外（125% 下 28 vs CSS 30，顶行 support x 小 2px），
    // 于是区域成为 CSS 弧的超集，把面板圆角**外**的背景露成白色缺口
    // （用户截图：面板右上角）。
    let panel_radius = (((CAPSULE_PANEL_RADIUS_CSS as f64) * scale).round() as i32).max(1);
    if thickness <= 0 || length <= 0 {
        return None; // 退化防护：胶囊至少 1px
    }
    // 方向：0/1=left/right（纵） 2/3=top/bottom（横）
    let vertical = cap.edge <= 1;
    let along = length + 2 * shoulder;
    let (box_w, box_h) = if vertical {
        (thickness, along)
    } else {
        (along, thickness)
    };
    let width = box_w.min(window_w);
    let height = box_h.min(window_h);
    if width <= 0 || height <= 0 {
        return None;
    }
    // 轨道贴停靠边（窗口齐平贴边、不再移动，轨道就在窗口的停靠侧）
    let (x, y) = match cap.edge {
        0 => (0, (window_h - height) / 2), // left  → 窗口左缘
        1 => (window_w - width, (window_h - height) / 2), // right → 窗口右缘
        2 => ((window_w - width) / 2, 0),  // top   → 窗口上缘
        _ => ((window_w - width) / 2, window_h - height), // bottom→ 窗口下缘
    };
    let rail = CapsuleRegionRect {
        x: x.clamp(0, window_w - width),
        y: y.clamp(0, window_h - height),
        width,
        height,
        radius: 0, // 非矩形：真正的外形是多边形
    };
    // 多边形按**自然尺寸**生成后再平移、钳制进窗口：贴边侧的外扩必然越过窗口
    // 边界，钳制结果与系统对区域做的窗口裁剪一致，前端命中判定用同一份点位。
    let (_bw, _bh, local) = wing_outline(
        cap.edge,
        scale,
        cap.thickness_css,
        cap.length_css,
        REGION_AA_INSET as f64,
    );
    let rail_polygon: Vec<(i32, i32)> = local
        .iter()
        .map(|&(px, py)| {
            let gx = round_px(px + rail.x as f64);
            let gy = round_px(py + rail.y as f64);
            (gx.clamp(0, window_w), gy.clamp(0, window_h))
        })
        .collect();
    // 外框内、轮廓外：沿边方向距中心 half + 3/4 肩宽处、厚度中点。
    // 该处肩部曲线已落到约 0.17×厚度，因此厚度中点必然在翼片之外；
    // 取 3/4（而不是 1/2）是为了留出 ≥16px 余量，区域外扩 2px 也不会碰到。
    let half = length / 2;
    let probe_along = half + shoulder * 3 / 4;
    let notch_probe = if vertical {
        Some((rail.x + thickness / 2, rail.y + height / 2 + probe_along))
    } else {
        Some((rail.x + width / 2 + probe_along, rail.y + thickness / 2))
    };
    if !cap.expanded {
        return Some(CapsuleRegionSet {
            rail,
            rail_polygon,
            panel: None,
            gap_probe: None,
            notch_probe,
        });
    }
    let (pw, ph) = (panel_w.min(window_w), panel_h.min(window_h));
    if pw <= 0 || ph <= 0 {
        tracing::warn!(
            "胶囊面板尺寸退化（w={window_w} h={window_h} pw={pw} ph={ph}），展开请求失败",
        );
        return None;
    }
    let (px, py) = match cap.edge {
        0 => (rail.x + rail.width + gap, (window_h - ph) / 2),
        1 => (rail.x - gap - pw, (window_h - ph) / 2),
        2 => ((window_w - pw) / 2, rail.y + rail.height + gap),
        _ => ((window_w - pw) / 2, rail.y - gap - ph),
    };
    // 越界 = 本次展开失败，而不是「静默只显示轨道」：退化结果若被当成成功，
    // 前端会把相位推进到 docked-revealed，但原生只有翼片，面板控件全部被裁掉。
    if px < 0 || py < 0 || px + pw > window_w || py + ph > window_h {
        tracing::warn!(
            "胶囊面板区域越界，展开请求失败（w={window_w} h={window_h} edge={} px={px} py={py} pw={pw} ph={ph}）",
            cap.edge
        );
        return None;
    }
    let panel = CapsuleRegionRect {
        x: px,
        y: py,
        width: pw,
        height: ph,
        radius: panel_radius.max(1),
    };
    let gap_probe = match cap.edge {
        0 => Some((rail.x + rail.width + gap / 2, rail.center().1)),
        1 => Some((panel.x + panel.width + gap / 2, rail.center().1)),
        2 => Some((rail.center().0, rail.y + rail.height + gap / 2)),
        _ => Some((rail.center().0, panel.y + panel.height + gap / 2)),
    };
    Some(CapsuleRegionSet {
        rail,
        rail_polygon,
        panel: Some(panel),
        gap_probe,
        notch_probe,
    })
}
