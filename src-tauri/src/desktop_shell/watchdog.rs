//! 看护进程：`task-dock --taskbar-watchdog <parent_pid> [left top right bottom]`。
//!
//! 父进程（Task Dock 主进程）启用桌面壳层时拉起本进程；本进程不初始化 Tauri、
//! 不写库、不弹窗，只等待父进程句柄。父进程退出（正常、崩溃或被强杀）后
//! 强制显示主屏任务栏并还原原始工作区，保证不会残留「任务栏消失 / 工作区缩小」状态。

use std::process::{Child, Command, Stdio};
use std::time::Duration;

use super::geometry::RectPx;

/// 拉起看护子进程（无控制台窗口、继承环境以便定位同一用户任务栏窗口）。
pub fn spawn_watchdog(original_work_area: RectPx) -> Result<Child, String> {
    let exe = std::env::current_exe().map_err(|error| format!("无法获取当前程序路径：{error}"))?;
    let mut command = Command::new(exe);
    command
        .arg("--taskbar-watchdog")
        .arg(std::process::id().to_string())
        .arg(original_work_area.left.to_string())
        .arg(original_work_area.top.to_string())
        .arg(original_work_area.right.to_string())
        .arg(original_work_area.bottom.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
        .spawn()
        .map_err(|error| format!("启动看护进程失败：{error}"))
}

/// 看护子进程主流程：等待父进程退出后显示任务栏、还原工作区并退出。
pub fn run(parent_pid: u32, original_work_area: Option<RectPx>) -> i32 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};
        const SYNCHRONIZE: u32 = 0x0010_0000;
        const INFINITE: u32 = 0xFFFF_FFFF;
        unsafe {
            let handle = OpenProcess(SYNCHRONIZE, 0, parent_pid);
            if handle.is_null() {
                // 父进程已不存在（或无权打开）：直接恢复任务栏后退出。
                restore_taskbar_with_retry(original_work_area);
                return 0;
            }
            WaitForSingleObject(handle, INFINITE);
            CloseHandle(handle);
        }
        restore_taskbar_with_retry(original_work_area);
    }
    #[cfg(not(windows))]
    {
        let _ = (parent_pid, original_work_area);
    }
    0
}

#[cfg(windows)]
fn restore_taskbar_with_retry(original_work_area: Option<RectPx>) {
    for attempt in 0..3 {
        crate::desktop_shell::native::show_primary_taskbar();
        if let Some(rect) = original_work_area {
            crate::desktop_shell::native::restore_primary_work_area(rect);
        }
        crate::desktop_shell::secondary::restore_all_native();
        if attempt < 2 {
            std::thread::sleep(Duration::from_millis(200));
        }
    }
}