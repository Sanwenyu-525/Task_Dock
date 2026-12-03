//! 窗口形状测试分片 02/04。

/// 同参数重入：请求按最新一条记录，外层只能取走一次（不丢、不重复执行）。
use super::*;

#[test]
fn same_shape_reentry_is_kept_and_consumed_once() {
    let mut gate = ApplyGate::default();
    assert!(gate.try_enter(9));
    assert!(!gate.try_enter(9), "同 hwnd 重入必须被拦下");
    gate.defer(9, POPUP_16);
    assert_eq!(gate.take(9), Some(POPUP_16));
    assert_eq!(gate.take(9), None, "补偿不得重复执行");
    gate.leave(9);
    assert!(gate.try_enter(9), "收敛后必须能再次进入");
}

/// 期间多次请求（含目标变化）：下一 pass 只能用最新参数，旧请求不得回写。
#[test]
fn latest_pending_replaces_older_target_and_radius() {
    let mut gate = ApplyGate::default();
    assert!(gate.try_enter(3));
    gate.defer(3, POPUP_16);
    gate.defer(3, MAIN_18);
    assert_eq!(gate.take(3), Some(MAIN_18), "必须以最新请求为准");
    assert_eq!(gate.take(3), None, "旧请求不得残留");
}

/// P3-01：销毁清理必须覆盖重入调度状态；句柄复用后不得命中旧未决请求。
#[test]
fn gate_forget_clears_pending_and_applying_before_hwnd_reuse() {
    let mut gate = ApplyGate::default();
    assert!(gate.try_enter(42));
    assert!(!gate.try_enter(42));
    gate.defer(42, POPUP_16);
    gate.forget(42);
    assert_eq!(gate.take(42), None, "销毁后不得留下未决补偿请求");
    // 句柄被系统复用：新窗口必须能进入，且不受旧状态影响
    assert!(gate.try_enter(42));
    assert_eq!(gate.take(42), None);
}

/// 真线程同步（channel 作同步点，不 sleep）：同 hwnd 后到请求被延后记录，
/// 外层取走后不得丢失。
#[test]
fn gate_serializes_same_hwnd_across_threads() {
    use std::sync::{mpsc, Arc};
    use std::time::Duration;

    let shared = Arc::new(Mutex::new(ApplyGate::default()));
    assert!(shared.lock().unwrap().try_enter(5));
    let (tx, rx) = mpsc::channel();
    let second = Arc::clone(&shared);
    let handle = std::thread::spawn(move || {
        let mut gate = second.lock().unwrap();
        let entered = gate.try_enter(5);
        if !entered {
            gate.defer(5, POPUP_16);
        }
        tx.send(entered).unwrap();
    });
    let entered = rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert!(!entered, "同 hwnd 后到调用必须被延后");
    let mut gate = shared.lock().unwrap();
    gate.leave(5);
    assert_eq!(gate.take(5), Some(POPUP_16), "延后请求不得丢失");
    drop(gate);
    handle.join().unwrap();
}

/// 真线程同步（Barrier 在同一临界点放行）：不同 hwnd 互不阻塞。
#[test]
fn gate_allows_different_hwnds_concurrently() {
    use std::sync::{mpsc, Arc, Barrier};

    let shared = Arc::new(Mutex::new(ApplyGate::default()));
    let barrier = Arc::new(Barrier::new(2));
    let (tx, rx) = mpsc::channel();
    let handles: Vec<_> = [1isize, 2isize]
        .into_iter()
        .map(|hwnd| {
            let gate = Arc::clone(&shared);
            let barrier = Arc::clone(&barrier);
            let tx = tx.clone();
            std::thread::spawn(move || {
                barrier.wait();
                let entered = gate.lock().unwrap().try_enter(hwnd);
                tx.send((hwnd, entered)).unwrap();
            })
        })
        .collect();
    for _ in 0..2 {
        let (hwnd, entered) = rx.recv().unwrap();
        assert!(entered, "hwnd {hwnd} 被其它窗口阻塞");
    }
    for handle in handles {
        handle.join().unwrap();
    }
}

/// 连续尺寸变化只保留最新一次 pass 的尺寸，用于稳定性判定。
#[test]
fn repeated_resize_passes_settle_on_latest_size_per_hwnd() {
    let mut cache = RegionCache::new();
    for (w, h) in [(300, 700), (313, 751), (280, 640), (313, 751)] {
        cache.set_last_pass_size(7, (w, h));
    }
    assert_eq!(cache.last_pass_size(7), Some((313, 751)));
    assert_eq!(cache.last_pass_size(8), None, "其它窗口不得共享稳定性记录");
}

#[test]
fn radius_milli_clamps_and_rounds_like_set_radius() {
    assert_eq!(radius_milli(f64::NAN), 18_000, "非法值回退 18");
    assert_eq!(radius_milli(-1.0), 0);
    assert_eq!(radius_milli(40.5), 40_000);
    assert_eq!(radius_milli(16.0), 16_000);
    assert_eq!(radius_milli(16.0004), 16_000);
}

/// 窗口销毁后，尺寸/DPI/半径缓存（含稳定性记录）必须一并清除；
/// 句柄被系统复用后不得误判为「已应用」。
#[test]
fn forget_window_clears_stamp_and_stability() {
    let mut cache = RegionCache::new();
    let stamp = RegionStamp {
        hwnd: 5,
        width: 300,
        height: 700,
        radius: 20,
        scale_milli: 1250,
        corner: 2000,
    };
    cache.update(stamp);
    cache.set_last_pass_size(5, (300, 700));
    assert!(cache.is_current(&stamp));
    cache.forget(5);
    assert!(!cache.is_current(&stamp));
    assert!(cache.last_pass_size(5).is_none());
}

/// DPI 变化必须让弹窗区域缓存失效并重算（半径物理像素随 scale 变化）。
#[test]
fn popup_stamp_invalidates_on_dpi_change() {
    let stamp = RegionStamp {
        hwnd: 5,
        width: 300,
        height: 700,
        radius: 20,
        scale_milli: 1250,
        corner: 2000,
    };
    let mut cache = RegionCache::new();
    cache.update(stamp);
    assert!(cache.is_current(&stamp));
    for scale in [1000, 1500, 2000] {
        assert!(
            !cache.is_current(&RegionStamp {
                scale_milli: scale,
                ..stamp
            }),
            "scale={scale} 必须失效"
        );
    }
}

// ── 分类胶囊区域几何 ──────────────────────────────────────

/// CSS → 物理像素：与前端 `toPhysical`（`round(css×scale)`，最小 1）一致。

/// 展开态面板必须完整包含在窗口内（四边 × 1.0/1.25/1.5 DPI）。
///
/// 历史缺陷日志：`w=500 h=700 edge=0 px=80 py=75 pw=425 ph=550`
/// （1.25 DPI 下右边界超出 5px），面板被窗口裁掉。当前实现在越界时返回
/// `None`；本测试锁定「按容器尺寸撑窗后，四边、多 DPI 都必须成功，且面板
/// 四边不越界、尺寸不被钳小」的契约，防止再次退化成静默裁剪。
#[test]
fn expanded_panel_is_contained_on_all_edges_and_dpis() {
    for scale in [1.0f64, 1.25, 1.5] {
        for edge in 0u8..4 {
            let horizontal = edge >= 2;
            let (w, h) = if horizontal {
                (
                    container_physical(CONTAINER_W_HORIZ, scale),
                    container_physical(CONTAINER_H_HORIZ, scale),
                )
            } else {
                (
                    container_physical(CONTAINER_W, scale),
                    container_physical(CONTAINER_H, scale),
                )
            };
            let set = capsule_regions(
                w,
                h,
                scale,
                &CapsuleParams {
                    edge,
                    expanded: true,
                    ..CAP
                },
            )
            .unwrap_or_else(|| panic!("edge={edge} scale={scale} 容器 {w}x{h} 内展开必须成功"));
            let panel = set
                .panel
                .unwrap_or_else(|| panic!("edge={edge} scale={scale} 展开态必须有面板"));
            assert!(
                panel.x >= 0
                    && panel.y >= 0
                    && panel.x + panel.width <= w
                    && panel.y + panel.height <= h,
                "edge={edge} scale={scale} 面板越界: panel=({}, {}, {}x{}) window={w}x{h}",
                panel.x,
                panel.y,
                panel.width,
                panel.height
            );
            // 面板必须保持设计尺寸：越界时唯一允许的结果是整体失败（None），
            // 不能把面板钳小后仍报告成功。
            assert_eq!(
                (panel.width, panel.height),
                (
                    container_physical(CAPSULE_PANEL_WIDTH_CSS as i32, scale),
                    container_physical(CAPSULE_PANEL_HEIGHT_CSS as i32, scale),
                ),
                "edge={edge} scale={scale} 面板不得被容器裁剪/缩小"
            );
            // 轨道轮廓（联合区域的另一半）同样不得越界。
            for &(px, py) in &set.rail_polygon {
                assert!(
                    (0..=w).contains(&px) && (0..=h).contains(&py),
                    "edge={edge} scale={scale} 轨道轮廓越界 ({px},{py})"
                );
            }
        }
    }
}

/// 容器差 1px 时展开必须整体失败（宁可展开失败也不能裁掉面板）。
///
/// 关键维度是**堆叠轴**：垂直停靠为窗口宽（轨道+间隙+面板），水平停靠为
/// 窗口高。另一维只是面板尺寸的上限（`panel.min(window)`），减 1px 会把
/// 面板钳小而不会越界，因此不能用来验证拒绝契约。
#[test]
fn expanded_panel_rejects_window_below_container() {
    for scale in [1.0f64, 1.25, 1.5] {
        for edge in 0u8..4 {
            let horizontal = edge >= 2;
            let (w, h) = if horizontal {
                (
                    container_physical(CONTAINER_W_HORIZ, scale),
                    container_physical(CONTAINER_H_HORIZ, scale) - 1,
                )
            } else {
                (
                    container_physical(CONTAINER_W, scale) - 1,
                    container_physical(CONTAINER_H, scale),
                )
            };
            assert!(
                capsule_regions(
                    w,
                    h,
                    scale,
                    &CapsuleParams {
                        edge,
                        expanded: true,
                        // 用最大宽度面板验证：容器按最大宽度预留时，
                        // 只有真正放不下的窗口才会失败（默认 340 在 404
                        // 宽的窗口里仍然放得下）。
                        panel_w_css: CAPSULE_PANEL_MAX_WIDTH_CSS,
                        ..CAP
                    }
                )
                .is_none(),
                "edge={edge} scale={scale} 窗口 {w}x{h} 不足容器时必须返回 None"
            );
        }
    }
}
