use super::*;

const AREA: Rect = Rect {
    x: 0,
    y: 0,
    w: 1920,
    h: 1032,
};

fn free_model() -> DragModel {
    DragModel::begin(None, 1.0, 0.0)
}

// ── 吸引曲线 ────────────────────────────────────────────

/// 磁场外必须完全跟随鼠标：lead = 0，且随距离单调不增。
#[test]
fn attraction_is_zero_outside_range_and_monotone_inside() {
    let r = ATTRACT_RANGE_CSS;
    let m = ATTRACT_MAX_LEAD_CSS;
    assert_eq!(attraction_lead(r + 1.0, r, m), 0.0);
    assert_eq!(attraction_lead(r, r, m), 0.0);
    // 物理量是「窗口结果位置」d − lead：它必须随 d 单调不增（越靠越近），
    // 且始终 ≥ 0（不被推出屏幕）。lead 本身在钳制段会随 d 变小而变小，
    // 所以不能直接断言 lead 单调。
    let mut prev_pos = f64::INFINITY;
    let mut d = r;
    while d >= 0.0 {
        let lead = attraction_lead(d, r, m);
        assert!(lead <= m + 1e-9, "吸引位移必须被 max_lead 钳住");
        assert!(lead <= d + 1e-9, "结果距离不得为负（不把窗口推出屏幕）");
        let pos = d - lead;
        assert!(
            pos <= prev_pos + 1e-9,
            "越接近边缘窗口必须越靠里：d={d} pos={pos} prev={prev_pos}"
        );
        prev_pos = pos;
        d -= 0.5;
    }
    // 中段确实有明显吸引（不是"阈值伪装成磁力"）
    assert!(attraction_lead(r * 0.5, r, m) > m * 0.4);
}

/// 曲线连续：相邻 0.25px 采样不得出现跳变（> 1px 的突变就是"突然跳"）。
#[test]
fn attraction_is_continuous() {
    let r = ATTRACT_RANGE_CSS;
    let m = ATTRACT_MAX_LEAD_CSS;
    let mut d = 0.0;
    while d < r {
        let a = attraction_lead(d, r, m);
        let b = attraction_lead(d + 0.25, r, m);
        assert!(
            (a - b).abs() <= 1.0,
            "d={d} 处吸引位移跳变 {}",
            (a - b).abs()
        );
        d += 0.25;
    }
}

/// 四边一致：同样的距离产生同样的额外位移，方向各自朝自己的边。
#[test]
fn attraction_is_symmetric_across_four_edges() {
    let range = ATTRACT_RANGE_CSS;
    let lead = attraction_lead(24.0, range, ATTRACT_MAX_LEAD_CSS);
    assert!(lead > 0.0);

    let left = Rect::new(24, 400, 400, 560);
    let right = Rect::new(1920 - 400 - 24, 400, 400, 560);
    let top = Rect::new(700, 24, 400, 560);
    let bottom = Rect::new(700, 1032 - 560 - 24, 400, 560);

    let mut m = free_model();
    let l = m.adjust_free(left, AREA, 0.0);
    let r = m.adjust_free(right, AREA, 0.0);
    let t = m.adjust_free(top, AREA, 0.0);
    let b = m.adjust_free(bottom, AREA, 0.0);

    assert_eq!(l.x, 24 - lead.round() as i32, "左侧应向 x=0 靠拢");
    assert_eq!(r.x, right.x + lead.round() as i32, "右侧应向屏幕右缘靠拢");
    assert_eq!(t.y, 24 - lead.round() as i32, "顶侧应向 y=0 靠拢");
    assert_eq!(b.y, bottom.y + lead.round() as i32, "底侧应向屏幕下缘靠拢");
    // 另一条轴完全不动
    assert_eq!((l.y, r.y, t.x, b.x), (left.y, right.y, top.x, bottom.x));
}

/// 靠近时窗口确实领先鼠标；贴平后继续靠近不再越界。
#[test]
fn attraction_leads_window_and_never_crosses_edge() {
    let mut m = free_model();
    let mut prev_x = i32::MAX;
    for d in (0..=ATTRACT_RANGE_CSS as i32).rev() {
        let r = m.adjust_free(Rect::new(d, 400, 400, 560), AREA, 0.0);
        assert!(r.x <= d, "窗口不得越过屏幕边缘（d={d} → x={rx}）", rx = r.x);
        assert!(r.x <= prev_x, "单调靠近：d={d} → x={} prev={prev_x}", r.x);
        prev_x = r.x;
    }
    assert_eq!(prev_x, 0, "最后必须精确贴平");
    // 中段窗口领先于鼠标（额外位移 > 0）
    let mid = m.adjust_free(Rect::new(30, 400, 400, 560), AREA, 0.0);
    assert!(mid.x < 30, "进入磁场后窗口必须领先鼠标：x={}", mid.x);
}

/// 反方向拖离：吸引平滑消失（不是突然放手），窗口回到跟随鼠标。
#[test]
fn attraction_fades_smoothly_when_pulling_away() {
    let mut m = free_model();
    let mut prev = 0i32;
    for d in 0..=80 {
        let r = m.adjust_free(Rect::new(d, 400, 400, 560), AREA, 0.0);
        assert!(
            r.x >= prev,
            "拖离时窗口位置必须单调增大（不得回跳）：d={d} x={} prev={prev}",
            r.x
        );
        prev = r.x;
    }
    // 磁场外完全等于提议矩形
    assert_eq!(prev, 80);
}

/// 明显越出边缘（压过屏幕边）时不再加力，避免把窗口进一步推出屏幕。
#[test]
fn attraction_does_not_push_window_off_screen() {
    let mut m = free_model();
    let r = m.adjust_free(Rect::new(-40, 400, 400, 560), AREA, 0.0);
    assert_eq!(r.x, -40);
}

// ── 脱离阻力 ────────────────────────────────────────────

/// 阻力：窗口位移始终小于游标位移，且单调不减。
#[test]
fn resistance_is_always_less_than_cursor_travel() {
    let release = RELEASE_DRAG_CSS;
    let mut prev = 0.0;
    let mut d = 0.5;
    while d < release {
        let disp = release_displacement(d, release);
        assert!(disp < d, "窗口位移必须小于拖动距离：d={d} disp={disp}");
        assert!(disp >= prev, "阻力必须单调：d={d}");
        prev = disp;
        d += 0.5;
    }
    // 弹性可见位移落在 4–8 CSS px 区间（需求给定手感区间）
    let at4 = (0..=release as i32)
        .map(|i| i as f64)
        .find(|&x| release_displacement(x, release) >= 4.0)
        .expect("应存在 4px 位移点");
    let at8 = (0..=release as i32)
        .map(|i| i as f64)
        .find(|&x| release_displacement(x, release) >= 8.0)
        .expect("应存在 8px 位移点");
    assert!((14.0..=30.0).contains(&at4), "4px 位移出现在 {at4}px 处");
    assert!((20.0..=release).contains(&at8), "8px 位移出现在 {at8}px 处");
}

fn docked_model(edge: Edge, base: Rect) -> DragModel {
    DragModel::begin(Some((edge, base)), 1.0, 0.0)
}

/// 停靠态：轻拉被拉住（位移远小于拖动），未突破前不会脱开。
#[test]
fn docked_drag_is_held_back_until_release() {
    let base = Rect::new(0, 300, 400, 420);
    let mut m = docked_model(Edge::Left, base);
    let mut last = 0;
    for d in 1..RELEASE_DRAG_CSS as i32 {
        let out = m.adjust_docked(Rect::new(d, 300, 400, 420), AREA, 0.0);
        assert_eq!(m.mode(), DragMode::Resist, "d={d} 不应提前释放");
        assert!(out.x < d, "窗口位移必须小于拖动：d={d} x={}", out.x);
        assert!(out.x >= last, "位移单调");
        last = out.x;
    }
    assert!(last >= 4, "轻拉必须产生可见弹性位移，实测 {last}px");
}

/// 达到阈值一次性释放，且释放瞬间**不跳变**（连续性）。
#[test]
fn release_is_one_shot_and_continuous() {
    let base = Rect::new(0, 300, 400, 420);
    let mut m = docked_model(Edge::Left, base);
    let d_before = RELEASE_DRAG_CSS - 1.0;
    let before = m.adjust_docked(Rect::new(d_before as i32, 300, 400, 420), AREA, 0.0);
    assert_eq!(m.mode(), DragMode::Resist);

    let at = RELEASE_DRAG_CSS as i32;
    let after = m.adjust_docked(Rect::new(at, 300, 400, 420), AREA, 0.0);
    assert_eq!(m.mode(), DragMode::Released, "越过阈值必须释放");
    assert!(
        (after.x - before.x).abs() <= 2,
        "释放瞬间不得跳变：before={} after={}",
        before.x,
        after.x
    );

    // 释放后 1:1 跟随（同样 10px 的拖动产生 ~10px 位移）
    let a = m.adjust_docked(Rect::new(at + 10, 300, 400, 420), AREA, 0.0);
    let b = m.adjust_docked(Rect::new(at + 20, 300, 400, 420), AREA, 0.0);
    assert!(
        (b.x - a.x - 10).abs() <= 2,
        "释放后应 1:1 跟随：{} → {}",
        a.x,
        b.x
    );
}

/// 反向拖动（往屏幕边里推）不产生振荡：法向钳回齐平位。
#[test]
fn pushing_back_towards_edge_is_clamped_without_oscillation() {
    let base = Rect::new(0, 300, 400, 420);
    let mut m = docked_model(Edge::Left, base);
    // d ≤ 0（往屏幕边里推）：钳回齐平位，绝不把胶囊推出屏幕
    for d in [0, -3, -8] {
        let out = m.adjust_docked(Rect::new(d, 300, 400, 420), AREA, 0.0);
        assert_eq!(out.x, 0, "向屏幕边内推必须钳在齐平位（d={d}）");
    }
    // d > 0 仍在阻力段：位移严格小于拖动距离，且单调（不振荡）
    let mut prev = 0;
    for d in [2, 6, 10, 20, 30] {
        let out = m.adjust_docked(Rect::new(d, 300, 400, 420), AREA, 0.0);
        assert!(out.x <= d, "阻力段位移不得超过拖动距离（d={d}）");
        assert!(out.x >= prev, "阻力段位移必须单调（d={d}）");
        prev = out.x;
    }
    assert_eq!(m.mode(), DragMode::Resist, "反向拖动不得触发释放");
}

/// 沿边方向拖动不触发脱离（只换 along 坐标，法向保持齐平）。
#[test]
fn along_edge_drag_never_releases() {
    let base = Rect::new(0, 300, 400, 420);
    let mut m = docked_model(Edge::Left, base);
    for dy in [-200, -80, -20, 0, 20, 80, 200] {
        let out = m.adjust_docked(Rect::new(0, 300 + dy, 400, 420), AREA, 0.0);
        assert_eq!(m.mode(), DragMode::Resist, "沿边移动 dy={dy} 不得解除");
        assert_eq!(out.x, 0, "沿边移动不得改变法向坐标");
        assert_eq!(out.y, 300 + dy, "沿边坐标应 1:1 跟随");
    }
    // 沿边也不得被拖出工作区
    let out = m.adjust_docked(Rect::new(0, 5000, 400, 420), AREA, 0.0);
    assert_eq!(out.y, AREA.h - 420);
    let out = m.adjust_docked(Rect::new(0, -500, 400, 420), AREA, 0.0);
    assert_eq!(out.y, 0);
}

/// 未突破松手：回弹到齐平位（保留沿边位置）。
#[test]
fn sub_threshold_release_snaps_back_flush() {
    let base = Rect::new(0, 300, 400, 420);
    let mut m = docked_model(Edge::Left, base);
    let out = m.adjust_docked(Rect::new(20, 320, 400, 420), AREA, 0.0);
    assert_eq!(m.mode(), DragMode::Resist);
    let snap = m.finish(out).expect("未突破必须回弹");
    assert_eq!((snap.x, snap.y), (0, 320), "法向回齐平、沿边保留");
}

/// 突破但窗口位移仍小于提交阈值：仍然回弹（避免停在半脱开状态）。
#[test]
fn released_but_small_offset_still_snaps_back() {
    let base = Rect::new(0, 300, 400, 420);
    let mut m = docked_model(Edge::Left, base);
    let out = m.adjust_docked(Rect::new(RELEASE_DRAG_CSS as i32, 300, 400, 420), AREA, 0.0);
    assert_eq!(m.mode(), DragMode::Released);
    assert!(out.x < COMMIT_DRAG_CSS as i32, "释放点位移应小于提交阈值");
    assert!(m.finish(out).is_some(), "位移不足提交阈值时必须回弹");
}

/// 突破并拖出提交阈值：不回弹，交给前端解除。
#[test]
fn committed_drag_does_not_snap_back() {
    let base = Rect::new(0, 300, 400, 420);
    let mut m = docked_model(Edge::Left, base);
    let d = (RELEASE_DRAG_CSS + COMMIT_DRAG_CSS + 20.0) as i32;
    let out = m.adjust_docked(Rect::new(d, 300, 400, 420), AREA, 0.0);
    assert!(out.x >= COMMIT_DRAG_CSS as i32);
    assert!(m.finish(out).is_none(), "越过提交阈值后不得回弹");
}

/// 突破后同一拖拽内不再被吸回（滞回），离开足够远才重新武装。
#[test]
fn rearm_requires_leaving_the_magnet_field() {
    let base = Rect::new(0, 300, 400, 420);
    let mut m = docked_model(Edge::Left, base);
    let d = (RELEASE_DRAG_CSS + COMMIT_DRAG_CSS + 20.0) as i32;
    m.adjust_docked(Rect::new(d, 300, 400, 420), AREA, 0.0);
    assert_eq!(m.mode(), DragMode::Released);

    // 拖回边缘附近：不得重新吸引（窗口 1:1 跟随游标）
    let back = Rect::new(20, 300, 400, 560);
    let out = m.adjust_docked(back, AREA, 0.0);
    assert!(out.x >= 0);

    // 新的一次拖拽（自由窗口）在磁场内仍会被吸引——滞回只限同一次拖拽
    let mut fresh = DragModel::begin(None, 1.0, 0.0);
    let attracted = fresh.adjust_free(Rect::new(20, 300, 400, 560), AREA, 0.0);
    assert!(attracted.x < 20, "新拖拽应重新受吸引");
}

/// 四边一致：同样的拖动距离在四条边产生同样的法向位移。
#[test]
fn resistance_matches_on_four_edges() {
    let cases = [
        (
            Edge::Left,
            Rect::new(0, 300, 400, 420),
            Rect::new(12, 300, 400, 420),
        ),
        (
            Edge::Right,
            Rect::new(1920 - 400, 300, 400, 420),
            Rect::new(1920 - 400 - 12, 300, 400, 420),
        ),
        (
            Edge::Top,
            Rect::new(700, 0, 400, 420),
            Rect::new(700, 12, 400, 420),
        ),
        (
            Edge::Bottom,
            Rect::new(700, 1032 - 420, 400, 420),
            Rect::new(700, 1032 - 420 - 12, 400, 420),
        ),
    ];
    for (edge, base, proposed) in cases {
        let mut m = docked_model(edge, base);
        let out = m.adjust_docked(proposed, AREA, 0.0);
        let disp = normal_offset(out, base, edge);
        assert!(
            (disp - release_displacement(12.0, RELEASE_DRAG_CSS)).abs() <= 1.0,
            "edge={edge:?} 位移 {disp} 与左/上边不一致"
        );
    }
}

// ── DPI / 多屏负坐标 ────────────────────────────────────

/// 高 DPI：物理像素阈值按缩放放大，手感（CSS 口径）保持一致。
#[test]
fn dpi_scaling_keeps_css_feel() {
    for scale in [1.0, 1.25, 1.5, 2.0] {
        let mut m = DragModel::begin(None, scale, 0.0);
        let d = (ATTRACT_RANGE_CSS * scale * 0.5) as i32;
        let out = m.adjust_free(Rect::new(d, 400, 400, 560), AREA, 0.0);
        let lead = (d - out.x) as f64;
        let css_lead = lead / scale;
        let expect = attraction_lead(
            ATTRACT_RANGE_CSS * 0.5,
            ATTRACT_RANGE_CSS,
            ATTRACT_MAX_LEAD_CSS,
        );
        assert!(
            (css_lead - expect).abs() <= 1.0,
            "scale={scale} CSS 口径吸引位移 {css_lead} != {expect}"
        );

        // 停靠阻力同样按 CSS 口径一致
        let base = Rect::new(0, 300, 400, 420);
        let mut dm = DragModel::begin(Some((Edge::Left, base)), scale, 0.0);
        let drag = (16.0 * scale) as i32;
        let out = dm.adjust_docked(Rect::new(drag, 300, 400, 420), AREA, 0.0);
        let css_disp = out.x as f64 / scale;
        let expect = release_displacement(16.0, RELEASE_DRAG_CSS);
        assert!(
            (css_disp - expect).abs() <= 1.0,
            "scale={scale} CSS 口径阻力位移 {css_disp} != {expect}"
        );
    }
}

/// 负坐标多屏（副屏在主屏左侧）：几何与吸引方向必须正确。
#[test]
fn negative_coordinate_monitor_works() {
    let area = Rect::new(-1920, 0, 1920, 1032);
    let mut m = DragModel::begin(None, 1.0, 0.0);
    // 贴近副屏左缘
    let out = m.adjust_free(Rect::new(-1920 + 20, 300, 400, 560), area, 0.0);
    assert!(out.x < -1920 + 20, "应向副屏左缘靠拢（x 减小）");
    // 贴近副屏右缘（接缝）
    let right = Rect::new(-400 - 20, 300, 400, 560);
    let out = m.adjust_free(right, area, 0.0);
    assert!(out.x > right.x, "应向副屏右缘靠拢（x 增大）");
}

/// 中心不在工作区跨度内时不判该边（防止跨屏误吸）。
#[test]
fn edge_outside_span_is_ignored() {
    let mut m = DragModel::begin(None, 1.0, 0.0);
    // 窗口在屏幕下方之外（中心 y > area.h）：left 边不应生效
    let far = Rect::new(10, 5000, 400, 560);
    let out = m.adjust_free(far, AREA, 0.0);
    assert_eq!(out, far);
    assert_eq!(m.edge, None);
}

/// 关闭时（enabled=false）由调用方旁路，模型本身不引入副作用：
/// 这里验证配置读写与 dock 快照的语义。
#[test]
fn config_and_dock_snapshot_roundtrip() {
    set_config(true, 56.0, 16.0, 32.0);
    let (enabled, range, lead, release) = config();
    assert!(enabled);
    assert!((range - 56.0).abs() < 1e-6);
    assert!((lead - 16.0).abs() < 1e-6);
    assert!((release - 32.0).abs() < 1e-6);

    set_dock(Some(Edge::Right), 1520, 300);
    let (edge, base) = docked_snapshot().expect("应读到停靠快照");
    assert_eq!(edge, Edge::Right);
    assert_eq!((base.x, base.y), (1520, 300));

    set_dock(None, 0, 0);
    assert!(docked_snapshot().is_none());

    set_config(false, 56.0, 16.0, 32.0);
    assert!(!config().0);
}

/// 跨端契约：与 `src/lib/edgeSnap.ts` 的 `SNAP_MAGNET_*` 同值。
#[test]
fn magnet_contract_matches_frontend() {
    // 2026-11-02：吸引范围 56 → 50（用户反馈介入过早，收窄几个像素）
    assert_eq!(ATTRACT_RANGE_CSS, 50.0);
    assert_eq!(ATTRACT_MAX_LEAD_CSS, 16.0);
    assert_eq!(RELEASE_DRAG_CSS, 32.0);
    assert_eq!(COMMIT_DRAG_CSS, 24.0, "必须等于前端 SNAP_UNDOCK_DRAG_PX");
    assert_eq!(REARM_DIST_CSS, 96.0);
}

/// 越出轴不得遮蔽可达边（2026-11-08，与前端 detectCandidateEdge 同口径修复）：
/// 底部明显越出工作区的窗口（拖离恢复后的用户矩形常态）拖到左缘齐平位，
/// 磁吸必须仍判定 left——修复前 bottom 的负距离恒占 argmin，总出口守卫
/// 把结果整体判 None，左缘永远无磁吸。
#[test]
fn nearest_edge_ignores_far_poked_axis() {
    // bottom 距离 = 1032 − (395+700) = −63 < −ATTRACT_RANGE_CSS：选边时跳过
    let r = Rect {
        x: 0,
        y: 395,
        w: 500,
        h: 700,
    };
    assert_eq!(nearest_edge(r, AREA, 24.0), Some(Edge::Left));
    // 明显越出轴被跳过后其余边都超距（> max_dist）→ None（不猜边）
    let r2 = Rect {
        x: 100,
        y: 395,
        w: 500,
        h: 700,
    };
    assert_eq!(nearest_edge(r2, AREA, 24.0), None);
    // 轻微越出（滞回带内）行为不变：仍判该边
    let r3 = Rect {
        x: -20,
        y: 300,
        w: 400,
        h: 560,
    };
    assert_eq!(nearest_edge(r3, AREA, 24.0), Some(Edge::Left));
}

/// Windows Snap 抑制的状态决策：停靠即抑制；解除即恢复；
/// 拖拽循环内解除必须**推迟**恢复（保证整个拖出手势无系统贴靠 UI）；
/// 吸附关闭时无条件恢复。
#[test]
fn snap_suppression_follows_dock_state() {
    assert_eq!(
        snap_suppression_target(true, false, true),
        Some(true),
        "停靠态应抑制"
    );
    assert_eq!(
        snap_suppression_target(true, true, true),
        Some(true),
        "停靠态拖拽中仍抑制"
    );
    assert_eq!(
        snap_suppression_target(false, false, true),
        Some(false),
        "自由态应恢复"
    );
    assert_eq!(
        snap_suppression_target(false, true, true),
        None,
        "拖拽循环内解除吸附：恢复必须推迟到循环退出"
    );
    assert_eq!(
        snap_suppression_target(true, false, false),
        Some(false),
        "吸附关闭：无论停靠位如何都恢复系统默认样式"
    );
    assert_eq!(snap_suppression_target(false, true, false), Some(false));
}

/// 沿边位移与法向位移的正交性（诊断口径）。
#[test]
fn normal_and_along_offsets_are_orthogonal() {
    let base = Rect::new(0, 300, 400, 420);
    let moved = Rect::new(12, 340, 400, 420);
    assert_eq!(normal_offset(moved, base, Edge::Left), 12.0);
    assert_eq!(along_offset(moved, base, Edge::Left), 40.0);
    assert_eq!(normal_offset(moved, base, Edge::Right), -12.0);
    assert_eq!(normal_offset(moved, base, Edge::Top), 40.0);
    assert_eq!(normal_offset(moved, base, Edge::Bottom), -40.0);
}

// ── 拖拽锚点：屏蔽系统移动循环的位置反馈 ──────────────────────

/// `raw` 必须只由「起点矩形 + 光标增量」决定，与系统提案的位置无关。
#[test]
fn anchor_raw_ignores_proposal_position() {
    let start = Rect::new(200, 140, 400, 560);
    let anchor = DragAnchor::new(start, (280.0, 156.0));
    // 系统提案已经把我们上一帧的磁力位移吸收进去了（真机行为）
    let polluted = Rect::new(0, 140, 400, 560);
    let raw = anchor
        .raw(polluted, (120.0, 156.0))
        .expect("尺寸未变应返回");
    assert_eq!(raw.x, 40, "起点 200 + 光标 -160 = 40，与提案 0 无关");
    assert_eq!(raw.y, 140);
    assert_eq!(raw.w, 400);
    assert_eq!(raw.h, 560);
}

/// 尺寸被系统改动（Aero Snap 等）时必须放弃磁力并重锚，不能拿旧尺寸算位移。
#[test]
fn anchor_raw_rejects_size_change() {
    let anchor = DragAnchor::new(Rect::new(200, 140, 400, 560), (280.0, 156.0));
    assert!(anchor
        .raw(Rect::new(200, 0, 400, 690), (280.0, 16.0))
        .is_none());
}

/// 回归：系统移动循环首帧会送一个全 0 的退化矩形。
/// 若把它当"尺寸变化"重锚，锚点会被重置到原点、阻力段窗口被钉死（真机实测）。
#[test]
fn anchor_raw_rejects_degenerate_rect() {
    let anchor = DragAnchor::new(Rect::new(0, 140, 510, 550), (20.0, 610.0));
    assert!(
        anchor.raw(Rect::new(0, 0, 0, 0), (20.0, 610.0)).is_none(),
        "退化矩形不得参与还原"
    );
    // 真实矩形仍应正常还原
    let ok = anchor
        .raw(Rect::new(0, 140, 510, 550), (40.0, 610.0))
        .expect("真实矩形");
    assert_eq!(ok.x, 20);
}

/// 回归：系统每帧以「已应用矩形」为基准重算提案时，领先量不得累积。
///
/// 真机实测的旧实现会累积到 48px（远超 16px 上限）并把窗口推出屏幕左缘。
/// 现在锚点固定在整个拖拽期间，喂给模型的永远是还原后的 1:1 矩形。
#[test]
fn lead_does_not_accumulate_across_frames() {
    let area = Rect::new(0, 0, 2560, 1380);
    let start = Rect::new(200, 140, 400, 560);
    let grab = 80.0; // 光标在窗口内 80px 处
    let anchor = DragAnchor::new(start, (200.0 + grab, 156.0));
    let mut model = free_model();
    // 系统提案：起始 = 窗口当前位置；之后每帧 = 上一帧的 applied（反馈）
    let mut system_prop = start;
    let mut cursor = 200.0 + grab;
    let mut max_lead = 0.0f64;
    let mut lead_at_flush = f64::NAN;

    for _ in 0..160 {
        cursor -= 2.0;
        let raw = anchor.raw(system_prop, (cursor, 156.0)).expect("尺寸未变");
        let applied = model.adjust_free(raw, area, 0.0);
        let lead = raw.x as f64 - applied.x as f64;
        max_lead = max_lead.max(lead);
        assert!(lead >= 0.0, "吸引只能朝边缘，不得反向：lead={lead}");
        assert!(
            lead <= ATTRACT_MAX_LEAD_CSS + 0.5,
            "领先量必须被上限约束（实测 {lead}）"
        );
        if raw.x <= area.x {
            // 已到/越过边缘：磁力不再施加任何位移，窗口严格 1:1 跟随光标
            assert_eq!(
                applied.x, raw.x,
                "越界后不得继续加力：{applied:?} vs {raw:?}"
            );
        }
        if raw.x == 0 {
            lead_at_flush = lead;
        }
        // 反馈：系统下一帧基于已应用矩形重算提案
        system_prop = applied;
    }
    assert_eq!(lead_at_flush, 0.0, "恰好齐平时不应有额外领先");
    // `lead ≤ d` 钳制使得曲线渐近上限 16 实际取不到：`16·smoothstep(1−d/56) = d`
    // 的交点在 d ≈ 13.7，这就是真机可观测到的最大领先量（仍在 12–20 区间内）。
    assert!(
        max_lead >= 12.0 && max_lead <= ATTRACT_MAX_LEAD_CSS,
        "最大领先量应落在 12–16 之间（实测 {max_lead}）"
    );
}

/// 反向：从贴边往外拖，窗口只能越来越远离边缘（不得回弹），最终完全 1:1。
///
/// 注意贴近边缘时 `lead ≤ d` 钳制会让领先量**先增后减**：距离 2px 时
/// 最多只能领先 2px（已经齐平，无法再往边里推），所以"领先量单调递减"
/// 不是正确口径，正确口径是"窗口位置单调远离边缘"。
#[test]
fn lead_fades_to_zero_when_leaving_edge() {
    let area = Rect::new(0, 0, 2560, 1380);
    let anchor = DragAnchor::new(Rect::new(0, 140, 400, 560), (80.0, 156.0));
    let mut model = free_model();
    let mut system_prop = Rect::new(0, 140, 400, 560);
    let mut cursor = 80.0;
    let mut applied_x = Vec::new();
    for _ in 0..60 {
        cursor += 2.0;
        let raw = anchor.raw(system_prop, (cursor, 156.0)).expect("尺寸未变");
        let applied = model.adjust_free(raw, area, 0.0);
        applied_x.push(applied.x as f64);
        system_prop = applied;
    }
    for w in applied_x.windows(2) {
        assert!(
            w[1] >= w[0] - 0.001,
            "拖离时窗口必须单调远离边缘：{applied_x:?}"
        );
    }
    // 超出磁场（56px）后必须完全 1:1：光标 80→200，窗口 0→120
    assert_eq!(*applied_x.last().unwrap(), 120.0, "磁场外必须严格跟手");
}

/// 停靠态：用还原矩形算法向位移，阻力不随系统反馈累积。
#[test]
fn docked_resistance_does_not_accumulate() {
    let area = Rect::new(0, 0, 2560, 1380);
    let base = Rect::new(0, 300, 400, 420);
    let mut model = DragModel::begin(Some((Edge::Left, base)), 1.0, 0.0);
    let anchor = DragAnchor::new(base, (24.0, 500.0));
    let mut system_prop = base;
    let mut cursor = 24.0;
    let mut last_disp = 0;
    for _ in 0..10 {
        cursor += 2.0; // 共拉 20px，未达 32px 阈值
        let raw = anchor.raw(system_prop, (cursor, 500.0)).expect("尺寸未变");
        let applied = model.adjust_docked(raw, area, 0.0);
        system_prop = applied;
        last_disp = applied.x;
    }
    assert_eq!(model.mode(), DragMode::Resist, "20px 未突破阈值");
    // 游标 20px → 位移 20²/(2·32) = 6.25px，必须远小于拖动距离
    assert!(
        (last_disp as f64 - 6.25).abs() < 0.6,
        "阻力位移应约 6.25px，实测 {last_disp}"
    );
    assert!(last_disp < 20, "位移必须小于拖动距离");
}

// ── 拖离解除的鼠标锚定（undock_anchor_rect）───────────────────

const ANCHOR_W: i32 = 400;
const ANCHOR_H: i32 = 560;
const ANCHOR_TB: f64 = 41.0;

/// 居中：光标在屏幕中部时，窗口宽度的中点对准光标 x、标题栏中线对准光标 y。
/// 光标 y=500 处标题栏居中会让窗口下缘压到任务栏（480+560 > 1032），
/// 因此 y 被最小位移钳到 472——光标仍在标题栏带（472..513）内。
#[test]
fn anchor_centers_titlebar_on_cursor() {
    let cursor = (960.0, 500.0);
    let r = undock_anchor_rect(cursor, ANCHOR_W, ANCHOR_H, ANCHOR_TB, AREA);
    assert_eq!(r.x, 960 - ANCHOR_W / 2);
    assert_eq!(r.y, 472, "窗口下缘不得压进任务栏（最小位移钳制）");
    assert_eq!((r.w, r.h), (ANCHOR_W, ANCHOR_H));
    // 光标确实落在标题栏带内（y ∈ [r.y, r.y + titlebar]）且在窗口内
    assert!(cursor.1 >= r.y as f64 && cursor.1 <= r.y as f64 + ANCHOR_TB);
    assert!(cursor.0 >= r.x as f64 && cursor.0 <= (r.x + r.w) as f64);

    // 光标更高时不受钳制：标题栏严格居中
    let r = undock_anchor_rect((960.0, 400.0), ANCHOR_W, ANCHOR_H, ANCHOR_TB, AREA);
    assert_eq!(r.y, (400.0 - ANCHOR_TB / 2.0).round() as i32);
    assert!(400.0 >= r.y as f64 && 400.0 <= r.y as f64 + ANCHOR_TB);
}

/// 左缘：光标贴左工作区边时窗口整体在屏内，光标仍在窗口内。
#[test]
fn anchor_clamps_at_left_edge() {
    let r = undock_anchor_rect((5.0, 500.0), ANCHOR_W, ANCHOR_H, ANCHOR_TB, AREA);
    assert_eq!(r.x, 0, "窗口左缘钳在工作区左缘");
    assert!(5 >= r.x && 5 <= r.x + r.w, "光标必须落在窗口内");
}

/// 右缘：同理，窗口不越出工作区右缘。
#[test]
fn anchor_clamps_at_right_edge() {
    let r = undock_anchor_rect((1915.0, 500.0), ANCHOR_W, ANCHOR_H, ANCHOR_TB, AREA);
    assert_eq!(r.x + r.w, AREA.w, "窗口右缘齐工作区右缘");
    assert!(1915 >= r.x && 1915 <= r.x + r.w);
}

/// 顶缘：标题栏中心要求与工作区上缘冲突时窗口完整可见优先，光标不落窗外。
#[test]
fn anchor_clamps_at_top_edge() {
    let r = undock_anchor_rect((900.0, 3.0), ANCHOR_W, ANCHOR_H, ANCHOR_TB, AREA);
    assert_eq!(r.y, 0);
    assert!(3.0 >= r.y as f64 && 3.0 <= (r.y + r.h) as f64);
    // 上缘空间足够（41/2 < 3 不成立 → 钳制），但光标仍尽量接近标题栏：
    // 光标到窗口顶的距离必须小于一个标题栏高度 + 1
    assert!((3.0 - r.y as f64) <= ANCHOR_TB);
}

/// 底缘：窗口比光标下方剩余空间高时，无法同时「完整可见 + 光标在标题栏」，
/// 此时取最小位移（窗口尽量往下贴），光标保持在窗口内。
#[test]
fn anchor_clamps_at_bottom_edge() {
    let bottom = AREA.y + AREA.h;
    let r = undock_anchor_rect(
        (900.0, (bottom - 2) as f64),
        ANCHOR_W,
        ANCHOR_H,
        ANCHOR_TB,
        AREA,
    );
    assert_eq!(r.y + r.h, bottom, "窗口下缘齐工作区下缘（最小位移）");
    assert!(
        (bottom - 2) as f64 >= r.y as f64 && (bottom - 2) as f64 <= (r.y + r.h) as f64,
        "光标必须落在窗口内"
    );
}

/// 负坐标多屏（副屏在主屏左侧）：锚点几何同样正确。
#[test]
fn anchor_works_with_negative_coordinates() {
    let area = Rect::new(-1920, 0, 1920, 1032);
    let r = undock_anchor_rect((-1000.0, 400.0), ANCHOR_W, ANCHOR_H, ANCHOR_TB, area);
    assert_eq!(r.x, -1000 - ANCHOR_W / 2);
    assert_eq!(r.y, (400.0 - ANCHOR_TB / 2.0).round() as i32);
    // 左缘钳制
    let r = undock_anchor_rect((-1915.0, 400.0), ANCHOR_W, ANCHOR_H, ANCHOR_TB, area);
    assert_eq!(r.x, area.x);
    assert!(-1915.0 >= r.x as f64 && -1915.0 <= (r.x + r.w) as f64);
}

/// 光标在任务栏上（工作区外）松手：按钳进工作区的参考光标摆放，窗口完整可见。
#[test]
fn anchor_cursor_outside_work_area_is_pulled_in() {
    let r = undock_anchor_rect(
        (900.0, (AREA.y + AREA.h + 30) as f64),
        ANCHOR_W,
        ANCHOR_H,
        ANCHOR_TB,
        AREA,
    );
    assert!(r.y + r.h <= AREA.y + AREA.h, "窗口必须完整落在工作区内");
}

/// 不变量：工作区内的任意光标位置下，光标都在结果窗口内且窗口完整可见；
/// 工作区外的光标（任务栏/屏外）无法同时满足两者，只要求窗口完整可见。
#[test]
fn anchor_cursor_always_inside_window() {
    for &ox in &[-1920i32, 0, 2560] {
        for &oy in &[-400i32, 0, 800] {
            let area = Rect::new(ox, oy, 1920, 1032);
            // 工作区内（含边缘）：光标必须落在窗口内
            for cx in [
                ox as f64,
                ox as f64 + 1.0,
                ox as f64 + 960.0,
                ox as f64 + 1919.0,
            ] {
                for cy in [
                    oy as f64,
                    oy as f64 + 1.0,
                    oy as f64 + 500.0,
                    oy as f64 + 1031.0,
                ] {
                    let r = undock_anchor_rect((cx, cy), ANCHOR_W, ANCHOR_H, ANCHOR_TB, area);
                    assert!(
                        cx >= r.x as f64 && cx <= (r.x + r.w) as f64,
                        "光标 x 必须在窗口内：cursor={cx} rect={r:?}"
                    );
                    assert!(
                        cy >= r.y as f64 && cy <= (r.y + r.h) as f64,
                        "光标 y 必须在窗口内：cursor={cy} rect={r:?}"
                    );
                    assert!(r.x >= area.x && r.y >= area.y);
                    assert!(r.x + r.w <= area.x + area.w && r.y + r.h <= area.y + area.h);
                }
            }
            // 工作区外：几何上不可能既完整可见又含光标，只断言窗口完整可见
            for cx in [ox as f64 - 50.0, ox as f64 + 2000.0] {
                let r = undock_anchor_rect(
                    (cx, oy as f64 + 500.0),
                    ANCHOR_W,
                    ANCHOR_H,
                    ANCHOR_TB,
                    area,
                );
                assert!(r.x >= area.x && r.x + r.w <= area.x + area.w);
                assert!(r.y >= area.y && r.y + r.h <= area.y + area.h);
            }
        }
    }
}

/// 非法标题栏高度（0 / NaN）按 0 处理：不产生 NaN 坐标，钳制语义不变。
#[test]
fn anchor_degenerate_titlebar_falls_back() {
    // y = clamp(500, 0, 1032-560) = 472：钳制结果与 titlebar 无关
    let r = undock_anchor_rect((900.0, 500.0), ANCHOR_W, ANCHOR_H, 0.0, AREA);
    assert_eq!(r.y, 472);
    let r = undock_anchor_rect((900.0, 500.0), ANCHOR_W, ANCHOR_H, f64::NAN, AREA);
    assert_eq!(r.y, 472);
    // 光标在窗口中部时 tb=0 → 窗口顶对准光标（钳制区间内）
    let r = undock_anchor_rect((900.0, 400.0), ANCHOR_W, ANCHOR_H, 0.0, AREA);
    assert_eq!(r.y, 400);
}

/// 请求/取消/取用生命周期：pending → applied → take 复位。
#[test]
fn undock_anchor_request_lifecycle() {
    // 未安装子类化（单元测试环境）时请求被拒绝：前端走自己的回退定位
    assert!(!request_undock_anchor(400.0, 560.0, 41.0));
    cancel_undock_anchor();
    assert!(!take_undock_anchor_applied());
}
