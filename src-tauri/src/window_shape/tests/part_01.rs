//! 窗口形状测试分片 01/04。

use super::*;

#[test]
fn radius_is_clamped_and_persisted() {
    assert_eq!(set_radius(20.0), 20.0);
    assert_eq!(radius(), 20.0);
    // 越界与非法值都必须收敛到安全范围，不能写坏全局状态
    assert_eq!(set_radius(999.0), 40.0);
    assert_eq!(radius(), 40.0);
    assert_eq!(set_radius(-5.0), 0.0);
    assert_eq!(radius(), 0.0);
    assert_eq!(set_radius(f64::NAN), 18.0);
    assert_eq!(radius(), 18.0);
}

/// 弹窗/Win10 路径的区域半径必须与 CSS 逻辑半径同值换算（不额外内收）。
#[test]
fn rounded_region_radius_matches_css_physical_radius() {
    assert_eq!(rounded_region_radius(18.0, 1.25), 23); // 22.5 → round
    assert_eq!(rounded_region_radius(20.0, 1.25), 25);
    assert_eq!(rounded_region_radius(18.0, 1.0), 18);
    assert_eq!(rounded_region_radius(20.0, 1.0), 20);
    assert_eq!(rounded_region_radius(0.0, 1.25), 0, "直角窗口不产生圆角");
    assert_eq!(
        rounded_region_radius(f64::NAN, 1.25),
        23,
        "非法半径按 18 收敛"
    );
    assert_eq!(rounded_region_radius(18.0, 0.0), 18, "非法 DPI 回退 1");
}

/// 胶囊区域缓存按「尺寸 / DPI / 参数 / hwnd」判定：任一变化都必须重做。
#[test]
fn capsule_stamp_invalidates_on_size_dpi_and_params() {
    let base = CapsuleStamp {
        hwnd: 7,
        width: 72,
        height: 500,
        scale_milli: 1000,
        params: CapsuleParams {
            edge: 0,
            thickness_css: 56,
            length_css: 300,
            panel_w_css: CAPSULE_PANEL_WIDTH_CSS,
            expanded: false,
            tab: false,
        },
    };
    let mut cache = RegionCache::new();
    assert!(!cache.capsule_is_current(&base), "未应用过不得命中");
    cache.update_capsule(base);
    assert!(cache.capsule_is_current(&base), "同参数必须命中");

    let variants = [
        CapsuleStamp {
            params: CapsuleParams {
                expanded: true,
                ..base.params
            },
            ..base
        },
        CapsuleStamp {
            params: CapsuleParams {
                edge: 1,
                ..base.params
            },
            ..base
        },
        CapsuleStamp {
            params: CapsuleParams {
                thickness_css: 60,
                ..base.params
            },
            ..base
        },
        CapsuleStamp {
            params: CapsuleParams {
                length_css: 240,
                ..base.params
            },
            ..base
        },
        CapsuleStamp {
            // 面板宽度变化必须让区域重做（拖拽期间每次改宽都走这条）
            params: CapsuleParams {
                panel_w_css: 400,
                ..base.params
            },
            ..base
        },
        CapsuleStamp {
            height: 501,
            ..base
        },
        CapsuleStamp {
            scale_milli: 1250,
            ..base
        },
        CapsuleStamp { hwnd: 9, ..base },
    ];
    for variant in variants {
        assert!(
            !cache.capsule_is_current(&variant),
            "变化 {variant:?} 必须让缓存失效"
        );
    }

    // 重建成功后重新记录，命中恢复；窗口销毁后整条记录清除。
    cache.update_capsule(variants[0]);
    assert!(cache.capsule_is_current(&variants[0]));
    cache.forget(base.hwnd);
    assert!(!cache.capsule_is_current(&base));
    assert!(!cache.capsule_is_current(&variants[0]));
}

/// 整窗圆角缓存与胶囊缓存互不冒充：同尺寸下两种形态必须各自重建。
#[test]
fn full_and_capsule_stamps_do_not_cross_hit() {
    let mut cache = RegionCache::new();
    cache.update(RegionStamp {
        hwnd: 7,
        width: 500,
        height: 72,
        radius: 20,
        scale_milli: 1000,
        corner: 2000,
    });
    let capsule = CapsuleStamp {
        hwnd: 7,
        width: 500,
        height: 72,
        scale_milli: 1000,
        params: CapsuleParams {
            edge: 2,
            thickness_css: 56,
            length_css: 300,
            panel_w_css: CAPSULE_PANEL_WIDTH_CSS,
            expanded: false,
            tab: false,
        },
    };
    assert!(!cache.capsule_is_current(&capsule));
}

/// 圆角区域必须逐行覆盖 CSS 实际着色像素（含极低 alpha 外沿），
/// 且不覆盖完全透明像素：否则要么切出 GDI 硬边，要么露出非激活态白底。
#[test]
fn css_support_left_matches_real_aa_pixels() {
    // 125% DPI、dream 18px → CSS 物理半径 22.5；真机首着色像素实测值
    // （round3 / round4 截图逐行 profile）：15/13/11/9/7/3。
    let r = 22.5;
    let h = 560;
    for (y, expect) in [(0, 15), (1, 13), (2, 11), (3, 9), (5, 7), (10, 3)] {
        assert_eq!(css_support_left(y, h, r), expect, "top y={y}");
        assert_eq!(
            css_support_left(h - 1 - y, h, r),
            expect,
            "bottom mirror y={y}"
        );
    }
    assert_eq!(css_support_left(100, h, r), 0, "直边中段必须全宽");
    // 125% DPI、liquid 20px → 25 物理半径：切点第一像素 = 17。
    assert_eq!(css_support_left(0, h, 25.0), 17);
    // 100% DPI、18px：第一像素 = 12。
    assert_eq!(css_support_left(0, h, 18.0), 12);
    assert_eq!(css_support_left(0, h, 0.0), 0, "直角窗口全宽");
    assert_eq!(css_support_left(0, 0, r), 0, "退化高度不越界");
}

// ── 苹果式连续圆角（corner-shape: superellipse(K)，数学指数 n = 2^K）────────

/// 指数 2 必须与既有圆弧路径**逐像素相同**：这是"不改动其他窗口行为"的硬约束，
/// 任何差异都会让主窗/右键菜单的既有区域悄然变化。
#[test]
fn corner_profile_two_matches_legacy_circle_exactly() {
    for r in [12.0f64, 18.0, 22.5, 25.0, 27.5, 40.0] {
        for h in [96i32, 560, 760] {
            for y in 0..(r as i32) + 2 {
                assert_eq!(
                    css_support_left_profile(y, h, r, 2.0),
                    css_support_left(y, h, r),
                    "r={r} y={y}"
                );
                assert_eq!(
                    support_from_edge_profile(y, r, 2.0),
                    support_from_edge(y, r),
                    "r={r} y={y} 单边支撑"
                );
            }
        }
    }
}

/// 超椭圆支撑点的解析值：`x = ceil(r − 1 − r·(1 − v^n)^(1/n))`，v = 1 − (row+1)/r。
/// n=4 / r=25 的首行为 9（圆弧是 17）：四角在同半径下更"饱满"，与 CSS
/// `corner-shape: superellipse(2)`（n=2^K=4）把直边延伸进角部的视觉一致。
#[test]
fn continuous_corner_support_matches_superellipse_math() {
    let r = 25.0f64;
    let h = 560;
    // 解析值：ceil(24 − 25·(1 − v^4)^0.25)
    assert_eq!(support_from_edge_profile(0, r, 4.0), 9);
    assert_eq!(support_from_edge_profile(10, r, 4.0), 0, "深行已转直边");
    assert_eq!(css_support_left_profile(0, h, r, 2.0), 17, "圆弧口径不变");
    // 同一行的支撑必须单调收窄，且超椭圆整段都比圆弧更靠外（角更饱满）。
    let mut prev = support_from_edge_profile(0, r, 4.0);
    for y in 1..r as i32 {
        let x4 = support_from_edge_profile(y, r, 4.0);
        let x2 = support_from_edge_profile(y, r, 2.0);
        assert!(x4 <= prev, "y={y} 超椭圆支撑必须单调收窄");
        assert!(x4 <= x2, "y={y} 超椭圆 {x4} 不应比圆弧 {x2} 更靠内");
        prev = x4;
    }
    // 超椭圆仍满足"到半径行即直边"，且不会被裁成负数。
    for r in [12.0f64, 22.5, 27.5, 40.0] {
        let n2 = support_from_edge_profile(r as i32, r, 2.0);
        let n4 = support_from_edge_profile(r as i32, r, 4.0);
        assert_eq!((n2, n4), (0, 0), "r={r} 半径行必须转直边");
    }
}

/// CSS 参数 K 与数学指数 n 是两个概念：`superellipse(K)` 的 n = 2^K。
/// 工作台必须停在 n=4（K=2）；若把 CSS 写成 K=4（n=16）而原生仍按 n=4 裁剪，
/// 原生会把 CSS 更方的角部整段切掉（1px 边框被打断、出现阶梯）。
/// 这里锁住「n=4 与 n=16 在 r=27.5 时差异显著」，防止有人把两者当成同一条曲线。
#[test]
fn css_k_and_math_exponent_are_not_interchangeable() {
    let r = 27.5f64;
    let n4 = support_from_edge_profile(0, r, 4.0);
    let n16 = support_from_edge_profile(0, r, 16.0);
    assert!(
        n16 < n4,
        "n=16 首行 {n16} 必须比 n=4 的 {n4} 更靠外（角更方）"
    );
    assert!(
        n4 - n16 >= 3,
        "r=27.5 时两种曲线至少差 3px；差值过小说明参数被混用"
    );
    // n=4 是工作台默认（corner_milli 2000..4000 的上端由调用方约束）。
    assert_eq!(corner_exponent(4_000), 4.0);
}

/// 区域探针在超椭圆下依然成立：`(1,1)` 在区域外（证明裁掉了角部），    /// `(r,r)` 在区域内（证明没有把内容裁光）。`region_is_current` 依赖这两点。
#[test]
fn continuous_corner_keeps_region_probes_valid() {
    let h = 760;
    for r in [18.0f64, 22.5, 25.0, 27.5] {
        let first4 = support_from_edge_profile(0, r, 4.0);
        let first2 = support_from_edge_profile(0, r, 2.0);
        // 首行起点 > 1 ⇒ (1,1) 必在区域外；起点 < r ⇒ (r,r) 必在区域内。
        assert!(first4 > 1, "r={r} 首行 {first4} 必须切掉 (1,1)");
        assert!(first4 < r as i32, "r={r} 首行 {first4} 不应超过半径行");
        assert!(first2 > 1);
        assert_eq!(
            css_support_left_profile(r as i32, h, r, 4.0),
            0,
            "r={r} 半径行转直边 ⇒ (r,r) 在区域内"
        );
    }
}

/// 指数非法/越界必须收敛到合法区间，避免写出与 CSS 不一致的区域。
#[test]
fn corner_exponent_is_clamped_and_falls_back() {
    assert_eq!(corner_milli(4.0), 4_000);
    assert_eq!(corner_milli(2.0), 2_000);
    assert_eq!(corner_milli(1.0), 2_000, "低于圆弧的指数无意义，回退 2");
    assert_eq!(corner_milli(9.0), 6_000, "上限 6 防止数值退化");
    assert_eq!(corner_milli(f64::NAN), 2_000);
    // 非有限值（含无穷）一律回退圆弧：无穷指数没有对应的 CSS 曲线可对齐。
    assert_eq!(corner_milli(f64::INFINITY), 2_000);
    assert_eq!(corner_exponent(4_000), 4.0);
}

/// 右键菜单弹窗（CSS 16px）在 100/125/150/200% 下的区域几何：
/// 物理半径按 DPI 取整，弧首行必须保留 AA 支撑、逐行单调收窄、
/// 半径行之后转为直边。锁住「菜单圆角不随 DPI 产生阶梯/缺角」。
#[test]
fn popup_support_region_scales_with_dpi() {
    let h = 592;
    for scale in [1.0f64, 1.25, 1.5, 2.0] {
        let r = rounded_region_radius(crate::context_menu::MENU_RADIUS, scale);
        assert!(r > 1, "scale={scale}");
        // 首行必须切掉透明像素（保留 AA 外沿），但不能整行截断
        let first = css_support_left(0, h, r as f64);
        assert!(first > 0 && first < r, "scale={scale} first={first}");
        let mut prev = first;
        for y in 1..r - 1 {
            let x = css_support_left(y, h, r as f64);
            assert!(x <= prev, "scale={scale} y={y} 弧必须单调收窄");
            assert!(x <= r - 1);
            prev = x;
        }
        assert_eq!(css_support_left(r, h, r as f64), 0, "scale={scale} 转直边");
        assert_eq!(
            css_support_left(h - 1, h, r as f64),
            first,
            "scale={scale} 底边镜像"
        );
    }
}

#[test]
fn region_stamp_invalidates_on_every_identity_field() {
    let base = RegionStamp {
        hwnd: 1,
        width: 500,
        height: 700,
        radius: 23,
        scale_milli: 1250,
        corner: 2000,
    };
    assert_ne!(base, RegionStamp { hwnd: 2, ..base });
    assert_ne!(base, RegionStamp { width: 501, ..base });
    assert_ne!(
        base,
        RegionStamp {
            height: 701,
            ..base
        }
    );
    assert_ne!(base, RegionStamp { radius: 24, ..base });
    assert_ne!(
        base,
        RegionStamp {
            scale_milli: 1000,
            ..base
        }
    );
}

/// 回归：主窗与菜单弹窗交错应用区域时，缓存必须按 hwnd 各自命中，
/// 一方的更新不得污染另一方的「已应用」判定（旧实现是单槽全局缓存）。
#[test]
fn region_cache_keeps_windows_independent_under_interleaving() {
    let mut cache = RegionCache::new();
    let main = stamp(100, 500, 700, 23, 1250);
    let menu = stamp(200, 313, 775, 20, 1250);

    cache.update(main);
    cache.update(menu);
    // 交错命中：两个窗口各自都算「已应用」
    assert!(cache.is_current(&main));
    assert!(cache.is_current(&menu));

    // 主窗 resize → 只有主窗失效，菜单缓存不受影响
    let main_resized = stamp(100, 620, 820, 23, 1250);
    assert!(!cache.is_current(&main_resized));
    assert!(cache.is_current(&menu));
    cache.update(main_resized);
    assert!(cache.is_current(&main_resized));
    // 旧尺寸不再命中
    assert!(!cache.is_current(&main));

    // 菜单用自己的半径（16px@1.25=20）更新，主窗仍保持原判定
    let menu_reapplied = stamp(200, 313, 649, 20, 1250);
    assert!(!cache.is_current(&menu_reapplied));
    cache.update(menu_reapplied);
    assert!(cache.is_current(&menu_reapplied));
    assert!(cache.is_current(&main_resized));
}

/// 回归：DPI 变化（scale_milli 改变）必须让该窗口失效，且只影响该窗口。
#[test]
fn region_cache_invalidates_on_dpi_change_per_window() {
    let mut cache = RegionCache::new();
    let main_125 = stamp(100, 500, 700, 23, 1250);
    let menu_125 = stamp(200, 313, 775, 20, 1250);
    cache.update(main_125);
    cache.update(menu_125);

    // 显示器 DPI 变化（如拖到 100% 屏）：两窗几何都要按新缩放重算
    let main_100 = stamp(100, 400, 560, 18, 1000);
    let menu_100 = stamp(200, 250, 519, 16, 1000);
    assert!(!cache.is_current(&main_100));
    assert!(!cache.is_current(&menu_100));
    cache.update(main_100);
    cache.update(menu_100);
    assert!(cache.is_current(&main_100));
    assert!(cache.is_current(&menu_100));
    assert!(!cache.is_current(&main_125));
    assert!(!cache.is_current(&menu_125));
}

/// 回归：窗口销毁清理缓存；句柄复用后旧 stamp 不得再命中。
#[test]
fn region_cache_forget_clears_only_that_window() {
    let mut cache = RegionCache::new();
    let main = stamp(100, 500, 700, 23, 1250);
    let menu = stamp(200, 313, 775, 20, 1250);
    cache.update(main);
    cache.update(menu);
    cache.set_last_pass_size(100, (500, 700));
    cache.set_last_pass_size(200, (313, 775));

    // 菜单销毁
    cache.forget(200);
    assert_eq!(cache.last_pass_size(200), None);
    assert!(!cache.is_current(&menu));
    // 主窗不受影响
    assert!(cache.is_current(&main));
    assert_eq!(cache.last_pass_size(100), Some((500, 700)));

    // 句柄复用：新窗口拿到同一 hwnd，但旧 stamp 不能再命中
    assert!(!cache.is_current(&menu));
}

#[test]
fn region_cache_last_pass_size_tracks_stability_per_window() {
    let mut cache = RegionCache::new();
    cache.set_last_pass_size(100, (500, 700));
    cache.set_last_pass_size(200, (313, 775));
    // 交错 resize：每个窗口比较自己的上一 pass 尺寸
    assert_eq!(cache.last_pass_size(100), Some((500, 700)));
    assert_eq!(cache.last_pass_size(200), Some((313, 775)));
    cache.set_last_pass_size(100, (620, 820));
    assert_eq!(cache.last_pass_size(100), Some((620, 820)));
    cache.set_last_pass_size(200, (313, 775));
    assert_eq!(cache.last_pass_size(200), Some((313, 775)));
}

/// 回归契约（2026-11-02 停靠胶囊「整窗轮廓 + 外阴影」根因）：
/// 胶囊态与整窗正常态都**不得**设置 DWM `DWMWCP_ROUND` —— ROUND 会让 DWM 按
/// **整个窗口矩形**绘制圆角系统边框 + 外部投影（窗口内部仍透明，浅色背景透出
/// 成「白板」观感），`SetWindowRgn` 的胶囊区域裁不到这层（真机同刻 PrintWindow
/// 只有胶囊、CopyFromScreen 是整窗轮廓 + 阴影）。
/// 只有整窗区域写入失败、退回系统圆角的兜底路径才允许 ROUND。
#[test]
fn dwm_round_is_never_used_for_capsule_or_full_region() {
    assert!(
        !dwm_rounded_for(MainRegionShape::Capsule),
        "胶囊态必须 DONOTROUND：否则 DWM 会沿整窗矩形画系统边框/外阴影"
    );
    assert!(
        !dwm_rounded_for(MainRegionShape::Full),
        "整窗正常态必须 DONOTROUND：可见外形由自定义区域定义，8 DIP 系统弧会二次切割"
    );
    assert!(
        dwm_rounded_for(MainRegionShape::FullFallback),
        "只有区域写入失败的系统圆角兜底才允许 ROUND"
    );
}

/// 右键菜单弹窗与主窗同一契约：区域成功后必须 DONOTROUND。
/// 2026-11-04 真机根因：弹窗同时被 Win32 圆角区域（GDI 硬边）与
/// DWM `DWMWCP_ROUND`（8 DIP 系统弧）裁剪，四角出现双弧/月牙缝/阶梯锯齿。
#[test]
fn dwm_round_is_never_used_for_popup_region() {
    assert!(
        !dwm_rounded_for_popup(true),
        "弹窗区域成功时必须 DONOTROUND：可见外形由区域 + CSS AA 弧定义"
    );
    assert!(
        dwm_rounded_for_popup(false),
        "只有弹窗区域写入失败才允许 ROUND 兜底"
    );
}

// ── 重入调度（P2-01）：目标类型 / 半径 / HWND 隔离 ─────────────

#[test]
fn popup_reentry_preserves_target_and_radius() {
    let mut gate = ApplyGate::default();
    assert!(gate.try_enter(11), "首次进入必须成功");
    assert!(!gate.try_enter(11), "同 hwnd 重入必须被拦下");
    gate.defer(11, POPUP_16);
    // 补偿重算只能拿回 Popup/16px，不能回落到 Main/18px。
    assert_eq!(gate.take(11), Some(POPUP_16));
    assert_eq!(POPUP_16.radius_milli as f64 / 1000.0, 16.0);
}

#[test]
fn main_and_popup_requests_do_not_cross() {
    let mut gate = ApplyGate::default();
    assert!(gate.try_enter(1), "主窗进入");
    assert!(gate.try_enter(2), "不同 hwnd 不得被同一把锁阻塞");
    gate.defer(2, POPUP_16);
    gate.defer(1, MAIN_18);
    assert_eq!(
        gate.take(1).map(|p| p.target),
        Some(ShapeTarget::Main),
        "主窗请求不得被弹窗参数覆盖"
    );
    assert_eq!(
        gate.take(2).map(|p| p.target),
        Some(ShapeTarget::Popup),
        "弹窗请求不得被主窗参数覆盖"
    );
    assert_eq!(gate.take(1), None, "取走后不得重复执行");
    gate.leave(1);
    gate.leave(2);
    assert!(gate.try_enter(1), "离开后必须能再次进入");
}

#[test]
fn latest_reentry_request_wins_per_hwnd() {
    let mut gate = ApplyGate::default();
    assert!(gate.try_enter(7));
    gate.defer(7, POPUP_16);
    gate.defer(
        7,
        PendingShape {
            target: ShapeTarget::Popup,
            radius_milli: 20_000,
            corner_milli: 2_000,
        },
    );
    assert_eq!(gate.take(7).unwrap().radius_milli, 20_000);
}
