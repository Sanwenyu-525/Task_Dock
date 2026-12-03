//! 窗口形状测试分片 03/04。

use super::*;

#[test]
fn capsule_contract_matches_frontend_constants() {
    // 跨端契约：与 src/lib/capsuleLayout.ts 同一组数字（两端各有单测）
    assert_eq!(CAP.thickness_css, 56);
    assert_eq!(CAP.length_css, 300);
    assert_eq!(CAPSULE_SHOULDER_CSS, 88);
    assert_eq!(WING_SAMPLES, 18);
    assert_eq!(CAPSULE_PANEL_WIDTH_CSS, 340);
    assert_eq!(CAPSULE_PANEL_MIN_WIDTH_CSS, 280);
    assert_eq!(CAPSULE_PANEL_MAX_WIDTH_CSS, 480);
    assert_eq!(CAPSULE_PANEL_HEIGHT_CSS, 440);
    assert_eq!(CAPSULE_GAP_CSS, 8);
    assert_eq!(CAPSULE_PANEL_RADIUS_CSS, 24);
    // 前端 capsuleContainerSize：垂直 56+8+480 = 544、水平 max(476,480) = 480
    assert_eq!(
        CAP.thickness_css + CAPSULE_GAP_CSS + CAPSULE_PANEL_MAX_WIDTH_CSS,
        544
    );
}

/// 射线法点内判定（与 `CreatePolygonRgn` 的填充语义一致，仅测试用）。

#[test]
fn wing_outline_golden_points_match_frontend() {
    // 金标准点位（100%、bottom、inflate=0）：前端 capsuleShape.test.ts 断言同一组
    // 数字。任何一侧改动采样段数/映射/参数都会让这里先红。
    let (bw, bh, pts) = wing_outline(3, 1.0, 56, 300, 0.0);
    assert_eq!((bw, bh), (476, 56), "外框 = 平直主体 300 + 两侧肩部 88");
    assert_eq!(pts.len(), 38, "两侧各 19 个贝塞尔采样点（含端点）");
    let at = |i: usize| (pts[i].0.round() as i32, pts[i].1.round() as i32);
    // 贴边尖端：切线水平，落在下缘（局部 y = 高度）
    assert_eq!(at(0), (0, 56));
    assert_eq!(at(37), (476, 56));
    // 肩部中段（v = 厚度/2）与接近贴边处
    assert_eq!(at(9), (48, 28));
    assert_eq!(at(13), (63, 11));
    // 平直主体两端：顶边完整 300px
    assert_eq!(at(18), (88, 0));
    assert_eq!(at(19), (388, 0));
    // 左右对称：镜像点逐点重合（浮点比较，容差 1e-9）
    for i in 0..pts.len() {
        let a = pts[i];
        let b = pts[pts.len() - 1 - i];
        assert!(
            (a.0 - (bw as f64 - b.0)).abs() < 1e-9,
            "对称性在第 {i} 点破裂"
        );
        assert!((a.1 - b.1).abs() < 1e-9, "对称性在第 {i} 点破裂");
    }
}

#[test]
fn wing_region_is_flush_not_bounding_box() {
    // 折叠态：区域必须是翼片轮廓，而不是外框矩形——缺角探针在区域外。
    let s = capsule_regions(CONTAINER_W, CONTAINER_H, 1.0, &CAP).unwrap();
    let (nx, ny) = s.notch_probe.expect("应有缺角探针");
    assert!(s.rail.contains(nx, ny), "缺角探针必须落在轨道外框内");
    assert!(
        !poly_contains(&s.rail_polygon, nx, ny),
        "缺角必须落在翼片之外"
    );
    // 轨道中心（图标区）在区域内
    let (cx, cy) = s.rail.center();
    assert!(poly_contains(&s.rail_polygon, cx, cy));
    // 贴边侧整条都是形状（与屏幕边缘齐平，无缝）：沿边中线附近逐点命中
    for y in [s.rail.y + 2, 210, s.rail.y + s.rail.height - 2] {
        assert!(poly_contains(&s.rail_polygon, 1, y), "flush x=1 y={y}");
    }
}

#[test]
fn capsule_rail_is_flush_to_dock_side_and_centered() {
    // 100%：left → 轨道贴窗口左缘、垂直居中、外框 56×476（主体 300 + 两侧肩部 88）
    let s = capsule_regions(CONTAINER_W, CONTAINER_H, 1.0, &CAP).unwrap();
    assert_eq!(
        (s.rail.x, s.rail.y, s.rail.width, s.rail.height),
        (0, (476 - 476) / 2, 56, 476)
    );
    assert!(s.panel.is_none(), "折叠态不得包含面板区域");
    // 区域多边形含 2px AA 外扩：内侧与两端各多 2px，贴边侧被窗口裁掉
    assert_eq!(s.bounds(), (0, 0, 58, 476));

    // right → 贴窗口右缘
    let s = capsule_regions(
        CONTAINER_W,
        CONTAINER_H,
        1.0,
        &CapsuleParams { edge: 1, ..CAP },
    )
    .unwrap();
    assert_eq!((s.rail.x, s.rail.y), (CONTAINER_W - 56, 0));
    // top → 贴窗口上缘的横向轨道 476×56（x 由容器宽度居中）
    let s = capsule_regions(
        CONTAINER_W_HORIZ,
        CONTAINER_H_HORIZ,
        1.0,
        &CapsuleParams { edge: 2, ..CAP },
    )
    .unwrap();
    assert_eq!(
        (s.rail.x, s.rail.y, s.rail.width, s.rail.height),
        ((CONTAINER_W_HORIZ - 476) / 2, 0, 476, 56)
    );
    // bottom → 贴窗口下缘
    let s = capsule_regions(
        CONTAINER_W_HORIZ,
        CONTAINER_H_HORIZ,
        1.0,
        &CapsuleParams { edge: 3, ..CAP },
    )
    .unwrap();
    assert_eq!(
        (s.rail.x, s.rail.y, s.rail.width, s.rail.height),
        ((CONTAINER_W_HORIZ - 476) / 2, 504 - 56, 476, 56)
    );
}

#[test]
fn wing_mirrors_across_four_edges() {
    // 四边同一套形状：外框沿边尺寸相同、贴边侧坐标一致，只是朝向不同。
    for (edge, expect_flush) in [(0u8, (0, 0)), (1, (CONTAINER_W - 56, 0))] {
        let s = capsule_regions(
            CONTAINER_W,
            CONTAINER_H,
            1.0,
            &CapsuleParams { edge, ..CAP },
        )
        .unwrap();
        assert_eq!((s.rail.x, s.rail.y), expect_flush, "edge={edge}");
        assert_eq!((s.rail.width, s.rail.height), (56, 476), "edge={edge}");
        let (nx, ny) = s.notch_probe.unwrap();
        assert!(
            !poly_contains(&s.rail_polygon, nx, ny),
            "edge={edge} 缺角在外"
        );
    }
    for (edge, expect_flush) in [
        (2u8, ((CONTAINER_W_HORIZ - 476) / 2, 0)),
        (3, ((CONTAINER_W_HORIZ - 476) / 2, 504 - 56)),
    ] {
        let s = capsule_regions(
            CONTAINER_W_HORIZ,
            CONTAINER_H_HORIZ,
            1.0,
            &CapsuleParams { edge, ..CAP },
        )
        .unwrap();
        assert_eq!((s.rail.x, s.rail.y), expect_flush, "edge={edge}");
        assert_eq!((s.rail.width, s.rail.height), (476, 56), "edge={edge}");
        let (nx, ny) = s.notch_probe.unwrap();
        assert!(
            !poly_contains(&s.rail_polygon, nx, ny),
            "edge={edge} 缺角在外"
        );
    }
}

#[test]
fn edge_tab_regions_are_flush_and_inside_on_all_edges() {
    let tab_w = CAPSULE_TAB_WIDTH_CSS as i32;
    let tab_h = CAPSULE_TAB_HEIGHT_CSS as i32;
    for (edge, w, h) in [
        (0u8, CONTAINER_W, CONTAINER_H),
        (1, CONTAINER_W, CONTAINER_H),
        (2, CONTAINER_W_HORIZ, CONTAINER_H_HORIZ),
        (3, CONTAINER_W_HORIZ, CONTAINER_H_HORIZ),
    ] {
        let s = capsule_regions(
            w,
            h,
            1.0,
            &CapsuleParams {
                edge,
                tab: true,
                ..CAP
            },
        )
        .unwrap();
        let vertical = edge <= 1;
        let (rect_w, rect_h) = if vertical {
            (tab_w, tab_h)
        } else {
            (tab_h, tab_w)
        };
        assert_eq!(
            (s.rail.width, s.rail.height),
            (rect_w, rect_h),
            "edge={edge}"
        );
        let expect = match edge {
            0 => (0, (h - rect_h) / 2),
            1 => (w - rect_w, (h - rect_h) / 2),
            2 => ((w - rect_w) / 2, 0),
            _ => ((w - rect_w) / 2, h - rect_h),
        };
        assert_eq!((s.rail.x, s.rail.y), expect, "edge={edge} 应贴边");
        for &(px, py) in &s.rail_polygon {
            assert!(
                (0..=w).contains(&px) && (0..=h).contains(&py),
                "edge={edge} 轮廓越界 ({px},{py})"
            );
        }
        let (nx, ny) = s.notch_probe.expect("标签应有缺角探针");
        assert!(
            !poly_contains(&s.rail_polygon, nx, ny),
            "edge={edge} 靠内两角应为圆角（缺角在区域外）"
        );
    }
}

/// 标签区域半径必须等于 CSS 物理半径（含非整数 DPI 取整），且不能被
/// 「厚度一半」的钳制压小。2026-11-09 回归：1.25 缩放下区域半径被压到 6
/// （CSS 10），标签圆角外露出约 4px 的窗口底/转场残影（「外面多一层」）。
#[test]
fn tab_region_radius_matches_css_radius_on_every_dpi() {
    for scale in [1.0f64, 1.25, 1.5, 2.0] {
        let radius = (CAPSULE_TAB_RADIUS_CSS as f64 * scale).round() as i32;
        let thickness = (CAPSULE_TAB_WIDTH_CSS as f64 * scale).round() as i32;
        for (edge, w, h) in [
            (0u8, CONTAINER_W, CONTAINER_H),
            (1, CONTAINER_W, CONTAINER_H),
            (2, CONTAINER_W_HORIZ, CONTAINER_H_HORIZ),
            (3, CONTAINER_W_HORIZ, CONTAINER_H_HORIZ),
        ] {
            let s = capsule_regions(
                w,
                h,
                scale,
                &CapsuleParams {
                    edge,
                    tab: true,
                    ..CAP
                },
            )
            .unwrap();
            let (x0, y0) = (s.rail.x, s.rail.y);
            // 内侧两角的圆角起点：距角的偏移必须等于 CSS 半径。
            let corner = match edge {
                0 => (x0 + thickness, y0 + radius),
                1 => (x0, y0 + radius),
                2 => (x0 + radius, y0 + thickness),
                _ => (x0 + radius, y0),
            };
            assert!(
                s.rail_polygon.iter().any(|&(x, y)| (x, y) == corner),
                "scale={scale} edge={edge} 应有圆角起点 {corner:?}（实际点集 {:?}）",
                s.rail_polygon
            );
        }
    }
}

#[test]
fn capsule_expanded_region_is_rail_or_panel_with_gap() {
    // left 展开：面板在轨道内侧（右），同轴居中，间隙 8px
    let s = capsule_regions(
        CONTAINER_W,
        CONTAINER_H,
        1.0,
        &CapsuleParams {
            expanded: true,
            ..CAP
        },
    )
    .unwrap();
    let p = s.panel.expect("展开态必须有面板区域");
    assert_eq!(
        (p.x, p.y, p.width, p.height),
        (56 + 8, (476 - 440) / 2, CAPSULE_PANEL_WIDTH_CSS as i32, 440)
    );
    assert_eq!(
        p.radius, 24,
        "面板区域半径必须与 CSS 24px 一致（减小半径会让角部成为超集，露出圆角外背景）"
    );
    // 联合包围盒 = 整块容器
    assert_eq!(s.bounds(), (0, 0, 404, 476));
    // 间隙中点必须落在区域之外（两块区域不连通）
    let (gx, gy) = s.gap_probe.expect("展开态应有间隙探针");
    assert!(!poly_contains(&s.rail_polygon, gx, gy));
    assert!(!p.contains(gx, gy));

    // right 展开：面板在轨道左侧，同样不越界
    let s = capsule_regions(
        CONTAINER_W,
        CONTAINER_H,
        1.0,
        &CapsuleParams {
            edge: 1,
            expanded: true,
            ..CAP
        },
    )
    .unwrap();
    let p = s.panel.unwrap();
    assert_eq!(
        (p.x, p.width),
        (
            CONTAINER_W - 56 - 8 - CAPSULE_PANEL_WIDTH_CSS as i32,
            CAPSULE_PANEL_WIDTH_CSS as i32
        )
    );
    assert_eq!(s.rail.x, CONTAINER_W - 56);

    // top 展开：面板在轨道下方
    let s = capsule_regions(
        CONTAINER_W_HORIZ,
        CONTAINER_H_HORIZ,
        1.0,
        &CapsuleParams {
            edge: 2,
            expanded: true,
            ..CAP
        },
    )
    .unwrap();
    let p = s.panel.unwrap();
    assert_eq!(
        (p.x, p.y, p.width, p.height),
        (
            (CONTAINER_W_HORIZ - CAPSULE_PANEL_WIDTH_CSS as i32) / 2,
            56 + 8,
            CAPSULE_PANEL_WIDTH_CSS as i32,
            440
        )
    );

    // bottom 展开：面板在轨道上方
    let s = capsule_regions(
        CONTAINER_W_HORIZ,
        CONTAINER_H_HORIZ,
        1.0,
        &CapsuleParams {
            edge: 3,
            expanded: true,
            ..CAP
        },
    )
    .unwrap();
    let p = s.panel.unwrap();
    assert_eq!(
        (p.x, p.y),
        (
            (CONTAINER_W_HORIZ - CAPSULE_PANEL_WIDTH_CSS as i32) / 2,
            504 - 56 - 8 - 440
        )
    );
}

/// 2026-11-09：面板宽度可在 280–480 拖拽。窗口按最大容器预留后，四边都必须
/// 按当前宽度生成面板；宽度不合法时收敛（0 → 默认 340），旧 404 窗口放不下
/// 480 面板时必须整体失败，绝不静默裁小。
#[test]
fn panel_width_is_resizable_within_limits() {
    for width in [
        CAPSULE_PANEL_MIN_WIDTH_CSS,
        CAPSULE_PANEL_WIDTH_CSS,
        CAPSULE_PANEL_MAX_WIDTH_CSS,
    ] {
        for edge in 0u8..4 {
            let horizontal = edge >= 2;
            let (w, h) = if horizontal {
                (CONTAINER_W_HORIZ, CONTAINER_H_HORIZ)
            } else {
                (CONTAINER_W, CONTAINER_H)
            };
            let set = capsule_regions(
                w,
                h,
                1.0,
                &CapsuleParams {
                    edge,
                    panel_w_css: width,
                    expanded: true,
                    ..CAP
                },
            )
            .unwrap_or_else(|| panic!("edge={edge} width={width} 容器 {w}x{h} 展开必须成功"));
            let p = set.panel.expect("展开态必须有面板区域");
            assert_eq!(
                (p.width, p.height),
                (width as i32, CAPSULE_PANEL_HEIGHT_CSS as i32),
                "edge={edge} 面板尺寸必须等于当前宽度"
            );
            assert!(
                p.x >= 0 && p.y >= 0 && p.x + p.width <= w && p.y + p.height <= h,
                "edge={edge} width={width} 面板越界: ({}, {}, {}x{})",
                p.x,
                p.y,
                p.width,
                p.height
            );
            // 间隙中点仍必须在区域外（宽度变化不能把两块区域连起来）
            let (gx, gy) = set.gap_probe.expect("展开态应有间隙探针");
            assert!(!p.contains(gx, gy), "edge={edge} 间隙中点落入面板");
            assert!(!poly_contains(&set.rail_polygon, gx, gy));
        }
    }

    // 缺省（0）按默认宽度处理；越界宽度按上下限收敛
    let set = capsule_regions(
        CONTAINER_W,
        CONTAINER_H,
        1.0,
        &CapsuleParams {
            panel_w_css: 0,
            expanded: true,
            ..CAP
        },
    )
    .unwrap();
    assert_eq!(set.panel.unwrap().width, CAPSULE_PANEL_WIDTH_CSS as i32);
    assert_eq!(clamp_capsule_panel_width(0), CAPSULE_PANEL_WIDTH_CSS);
    assert_eq!(clamp_capsule_panel_width(1), CAPSULE_PANEL_MIN_WIDTH_CSS);
    assert_eq!(clamp_capsule_panel_width(999), CAPSULE_PANEL_MAX_WIDTH_CSS);
    assert_eq!(
        clamp_capsule_panel_width(CAPSULE_PANEL_MIN_WIDTH_CSS),
        CAPSULE_PANEL_MIN_WIDTH_CSS
    );

    // 旧容器（404 宽）放不下 480 面板：必须整体失败，而不是把面板裁小
    assert!(capsule_regions(
        404,
        476,
        1.0,
        &CapsuleParams {
            panel_w_css: CAPSULE_PANEL_MAX_WIDTH_CSS,
            expanded: true,
            ..CAP
        },
    )
    .is_none());
}

#[test]
fn capsule_region_scales_with_dpi() {
    // 厚度 56→70→84；沿边外框 = 主体 + 2×肩宽（100%: 300+176=476，
    // 125%: 375+220=595，150%: 450+264=714）
    for (scale, t, along) in [(1.0f64, 56i32, 476i32), (1.25, 70, 595), (1.5, 84, 714)] {
        let s = capsule_regions(2000, 2000, scale, &CAP).unwrap();
        assert_eq!((s.rail.width, s.rail.height), (t, along), "scale={scale}");
        // 缺角探针在任何 DPI 下都必须落在翼片之外
        let (nx, ny) = s.notch_probe.unwrap();
        assert!(!poly_contains(&s.rail_polygon, nx, ny), "scale={scale}");
    }
}

/// 面板区域半径必须等于 CSS 物理半径（含非整数 DPI 取整）。
/// 2026-11-08 回归：此前 `- REGION_AA_INSET` 让半径偏小，凸圆角上区域反而
/// 超出 CSS 弧，面板右上角露出圆角外的白色背景缺口。
#[test]
fn panel_region_radius_matches_css_radius_on_every_dpi() {
    for scale in [1.0f64, 1.25, 1.5, 2.0] {
        let s = capsule_regions(
            2000,
            2000,
            scale,
            &CapsuleParams {
                expanded: true,
                ..CAP
            },
        )
        .unwrap();
        let p = s.panel.expect("展开态必须有面板区域");
        assert_eq!(
            p.radius as f64,
            (CAPSULE_PANEL_RADIUS_CSS as f64 * scale).round(),
            "scale={scale} 面板区域半径必须等于 CSS 物理半径（不能内收）"
        );
    }
}

#[test]
fn capsule_region_rejects_degenerate_and_drops_overflow_panel() {
    assert!(capsule_regions(
        400,
        420,
        1.0,
        &CapsuleParams {
            thickness_css: 0,
            ..CAP
        }
    )
    .is_none());
    assert!(capsule_regions(0, 420, 1.0, &CAP).is_none());
    assert!(capsule_regions(400, -5, 1.0, &CAP).is_none());
    assert!(
        capsule_regions(400, 420, 0.0, &CAP).is_some(),
        "非法 DPI 回退 1"
    );

    // 窗口太窄放不下面板：展开请求必须整体失败，不能退化成「只裁轨道」后
    // 仍报告成功（否则前端提交 docked-revealed，面板控件被裁进翼片）。
    assert!(capsule_regions(
        120,
        420,
        1.0,
        &CapsuleParams {
            expanded: true,
            ..CAP
        }
    )
    .is_none());
    // 折叠态同样宽度只要求容纳轨道，仍应成功
    assert!(capsule_regions(120, 420, 1.0, &CAP).is_some());
    // 窗口太矮：轨道长度钳制到窗口高
    let s = capsule_regions(400, 90, 1.0, &CAP).unwrap();
    assert_eq!((s.rail.y, s.rail.height), (0, 90));
}
