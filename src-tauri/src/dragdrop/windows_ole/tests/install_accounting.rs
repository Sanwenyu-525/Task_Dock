//! 安装账目测试。

use windows::Win32::Foundation::HWND;

use super::super::{install_slots, InstallReport, TargetSlot};

fn slot(id: usize, top_level: bool) -> TargetSlot {
    TargetSlot {
        hwnd: HWND(id as *mut core::ffi::c_void),
        top_level,
    }
}

#[test]
fn 全部注册成功() {
    let slots = [slot(1, true), slot(2, false), slot(3, false)];
    let (report, err) = install_slots(&slots, |_| Ok(()));
    assert_eq!(
        report,
        InstallReport {
            total: 3,
            installed: 3,
            failed: 0,
            recovered: 0,
            top_level_ok: true,
        }
    );
    assert!(!report.partial());
    assert!(err.is_none());
}

#[test]
fn 顶层成功子窗口失败时如实计失败() {
    let slots = [slot(1, true), slot(2, false), slot(3, false)];
    let (report, err) = install_slots(&slots, |s| {
        if s.top_level {
            Ok(())
        } else {
            Err("child failed".into())
        }
    });
    assert_eq!(report.installed, 1);
    assert_eq!(report.failed, 2);
    assert_eq!(report.recovered, 0, "失败重试各一次，仍未成功");
    assert!(report.top_level_ok);
    assert!(report.partial());
    assert_eq!(err.as_deref(), Some("child failed"));
}

#[test]
fn 顶层失败子窗口成功时标记部分接管() {
    let slots = [slot(1, true), slot(2, false)];
    let (report, _) = install_slots(&slots, |s| {
        if s.top_level {
            Err("top failed".into())
        } else {
            Ok(())
        }
    });
    assert_eq!(report.installed, 1, "子窗口接管仍然可用");
    assert_eq!(report.failed, 1);
    assert!(!report.top_level_ok);
    assert!(
        report.partial(),
        "顶层失败必须暴露为部分接管，不能报全部成功"
    );
}

#[test]
fn 全部失败返回最后的错误() {
    let slots = [slot(1, true), slot(2, false)];
    let (report, err) = install_slots(&slots, |_| Err("no ole".into()));
    assert_eq!(report.installed, 0);
    assert_eq!(report.failed, 2);
    assert!(!report.top_level_ok);
    assert!(!report.partial(), "全失败不是部分接管");
    assert_eq!(err.as_deref(), Some("no ole"));
}

#[test]
fn 首次失败重试成功计入_recovered() {
    let slots = [slot(1, true), slot(2, false)];
    let mut attempts = std::collections::HashMap::new();
    let (report, err) = install_slots(&slots, |s| {
        let n = attempts.entry(s.hwnd.0 as usize).or_insert(0);
        *n += 1;
        if *n == 1 {
            Err("transient".into())
        } else {
            Ok(())
        }
    });
    assert_eq!(report.installed, 2);
    assert_eq!(report.recovered, 2);
    assert_eq!(report.failed, 0);
    assert!(err.is_none());
}

#[test]
fn 重复安装账目一致且不累加() {
    let slots = [slot(1, true), slot(2, false)];
    let (first, _) = install_slots(&slots, |_| Ok(()));
    let (second, _) = install_slots(&slots, |_| Ok(()));
    assert_eq!(first, second);
    assert_eq!(second.installed, 2, "重复安装按本次结果计数，不累加上一次");
}
