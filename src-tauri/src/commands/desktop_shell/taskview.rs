//! 桌面壳层任务视图命令：打开 / 收起、窗口列表、激活与关闭窗口（按窗口标签白名单校验）。

use tauri::AppHandle;

use crate::desktop_shell::{taskview as taskview_core, windows as shell_windows};
use crate::error::{AppError, AppResult};

use super::{assert_allowed, ISLAND_WINDOWS};

/// 任务视图窗口专属命令白名单：读取/激活/关闭只允许任务视图窗口自身调用。
const TASKVIEW_WINDOWS: &[&str] = &[shell_windows::TASKVIEW_LABEL];
/// 可打开任务视图的窗口：Dock 与三岛（副屏任务栏复用岛权限）。
const TASKVIEW_OPEN_WINDOWS: &[&str] = ISLAND_WINDOWS;
/// 可关闭任务视图的窗口：三岛 + 任务视图窗口自身（Esc 收起）。
const TASKVIEW_CLOSE_WINDOWS: &[&str] = &[
    shell_windows::DOCK_LABEL,
    shell_windows::WEATHER_LABEL,
    shell_windows::TRAY_LABEL,
    shell_windows::TASKVIEW_LABEL,
];

/// 打开自绘任务视图（全屏窗口概览；已有则刷新并置前）。
#[tauri::command]
pub async fn desktop_shell_open_taskview(app: AppHandle, window: tauri::Window) -> AppResult<()> {
    assert_allowed(&window, TASKVIEW_OPEN_WINDOWS)?;
    taskview_core::open(&app, Some(window.label())).map_err(AppError::Unavailable)?;
    Ok(())
}

/// 收起任务视图（隐藏窗口，不销毁）。
#[tauri::command]
pub async fn desktop_shell_close_taskview(app: AppHandle, window: tauri::Window) -> AppResult<()> {
    assert_allowed(&window, TASKVIEW_CLOSE_WINDOWS)?;
    taskview_core::close(&app).map_err(AppError::Unavailable)
}

/// 读取任务视图窗口列表（含缩略图；抓取失败的窗口缩略图为 null）。
#[tauri::command]
pub async fn desktop_shell_taskview_windows(
    window: tauri::Window,
) -> AppResult<Vec<taskview_core::TaskViewWindow>> {
    assert_allowed(&window, TASKVIEW_WINDOWS)?;
    taskview_core::ensure_open()?;
    tauri::async_runtime::spawn_blocking(|| taskview_core::list_windows(true))
        .await
        .map_err(|error| AppError::Agent(format!("读取任务视图窗口列表失败：{error}")))
}

/// 激活指定窗口并收起任务视图。
#[tauri::command]
pub async fn desktop_shell_taskview_activate(
    app: AppHandle,
    window: tauri::Window,
    hwnd: isize,
) -> AppResult<()> {
    assert_allowed(&window, TASKVIEW_WINDOWS)?;
    taskview_core::ensure_open()?;
    taskview_core::activate_window(hwnd).map_err(AppError::Unavailable)?;
    taskview_core::close(&app).map_err(AppError::Unavailable)
}

/// 虚拟桌面动作（上一/下一/新建/关闭当前）：收起任务视图后转发 Windows 系统快捷键。
#[tauri::command]
pub async fn desktop_shell_taskview_desktop_action(
    app: AppHandle,
    window: tauri::Window,
    action: String,
) -> AppResult<()> {
    assert_allowed(&window, TASKVIEW_WINDOWS)?;
    if !crate::desktop_shell::controls::VIRTUAL_DESKTOP_ACTIONS.contains(&action.as_str()) {
        return Err(AppError::Validation(format!("不支持的虚拟桌面动作：{action}")));
    }
    taskview_core::ensure_open()?;
    desktop_action_with_recovery(
        || taskview_core::close(&app),
        || crate::desktop_shell::controls::virtual_desktop_action(&action),
        || taskview_core::reopen_after_failed_action(&app),
    )
    .map_err(AppError::Unavailable)
}

fn desktop_action_with_recovery(
    close: impl FnOnce() -> Result<(), String>,
    send: impl FnOnce() -> Result<(), String>,
    reopen: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    close()?;
    match send() {
        Ok(()) => Ok(()),
        Err(error) => match reopen() {
            Ok(()) => Err(error),
            Err(reopen_error) => Err(format!("{error}；恢复任务视图失败：{reopen_error}")),
        },
    }
}

/// 把任务视图中的指定窗口移动到下一个虚拟桌面（不收起任务视图，由前端刷新列表）。
#[tauri::command]
pub async fn desktop_shell_taskview_move_window_to_next_desktop(
    window: tauri::Window,
    hwnd: isize,
) -> AppResult<()> {
    assert_allowed(&window, TASKVIEW_WINDOWS)?;
    taskview_core::ensure_open()?;
    tauri::async_runtime::spawn_blocking(move || taskview_core::move_window_to_next_desktop(hwnd))
        .await
        .map_err(|error| AppError::Agent(format!("移动窗口到下一虚拟桌面失败：{error}")))?
        .map_err(AppError::Unavailable)
}

/// 关闭指定窗口（投递 WM_CLOSE，不结束进程）。
#[tauri::command]
pub async fn desktop_shell_taskview_close_window(
    window: tauri::Window,
    hwnd: isize,
) -> AppResult<()> {
    assert_allowed(&window, TASKVIEW_WINDOWS)?;
    taskview_core::ensure_open()?;
    taskview_core::close_window(hwnd).map_err(AppError::Unavailable)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_must_succeed_before_dispatch_and_failed_dispatch_reopens() {
        use std::cell::RefCell;
        let calls = RefCell::new(Vec::new());
        let failure = desktop_action_with_recovery(
            || {
                calls.borrow_mut().push("close");
                Ok(())
            },
            || {
                calls.borrow_mut().push("send");
                Err("send failed".into())
            },
            || {
                calls.borrow_mut().push("reopen");
                Ok(())
            },
        );
        assert_eq!(calls.into_inner(), vec!["close", "send", "reopen"]);
        assert_eq!(failure.unwrap_err(), "send failed");
        let failure = desktop_action_with_recovery(
            || Err("close failed".into()),
            || panic!("close failed, must not send inputs"),
            || panic!("close failed, must not reopen"),
        );
        assert_eq!(failure.unwrap_err(), "close failed");
        let result = desktop_action_with_recovery(
            || Ok(()),
            || Ok(()),
            || panic!("successful dispatch must not reopen"),
        );
        assert!(result.is_ok());
    }

    #[test]
    fn taskview_whitelists_are_least_privilege() {
        assert!(TASKVIEW_WINDOWS.contains(&shell_windows::TASKVIEW_LABEL));
        assert!(!TASKVIEW_WINDOWS.contains(&shell_windows::DOCK_LABEL));
        assert!(TASKVIEW_CLOSE_WINDOWS.contains(&shell_windows::TASKVIEW_LABEL));
        assert!(TASKVIEW_OPEN_WINDOWS.contains(&shell_windows::DOCK_LABEL));
    }
}