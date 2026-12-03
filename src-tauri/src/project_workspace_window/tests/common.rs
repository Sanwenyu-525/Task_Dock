//! 文件工作空间测试共享夹具。

use super::*;

/// 导航队列是进程级全局状态：并行测试必须串行访问，否则互相清空/推进。
pub(crate) static NAV_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 外部普通应用窗口（桌面/记事本/浏览器）：无特殊扩展样式、非全屏。
pub(crate) fn regular_probe() -> ForegroundProbe {
    ForegroundProbe {
        hwnd: 0x1000,
        pid: 4321,
        own_process: false,
        exe: "notepad.exe".into(),
        class_name: "Notepad".into(),
        ex_toolwindow: false,
        ex_noactivate: false,
        ex_layered: false,
        ex_topmost: false,
        cloaked: false,
        visible: true,
        covers_monitor: false,
    }
}

pub(crate) fn area() -> WorkArea {
    WorkArea {
        x: -1920,
        y: 0,
        width: 1920,
        height: 1080,
    }
}
