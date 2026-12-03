//! 窗口目标与前台判定。

use super::write::{window_pid, window_title};
use super::*;

pub fn window_target(hwnd: isize) -> Option<TargetWindow> {
    let pid = window_pid(hwnd)?;
    let title = window_title(hwnd as HWND);
    let exe_path = crate::navigation::window_manager::exe_path_of(pid)?;
    if title.trim().is_empty() {
        return None;
    }
    Some(TargetWindow {
        hwnd,
        pid,
        title,
        exe_path,
    })
}

pub fn foreground_target() -> Option<TargetWindow> {
    unsafe { window_target(GetForegroundWindow() as isize) }
}

pub fn is_foreground(hwnd: isize) -> bool {
    hwnd != 0 && unsafe { GetForegroundWindow() as isize == hwnd }
}

pub fn process_elevated_handle(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut token: HANDLE = null_mut();
        let ok = OpenProcessToken(handle, TOKEN_QUERY, &mut token);
        CloseHandle(handle);
        if ok == 0 || token.is_null() {
            return false;
        }
        let mut elevation: TOKEN_ELEVATION = zeroed();
        let mut len: u32 = 0;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            &mut elevation as *mut _ as *mut c_void,
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        );
        CloseHandle(token);
        ok != 0 && elevation.TokenIsElevated != 0
    }
}

pub fn process_elevated(pid: u32) -> bool {
    process_elevated_handle(pid)
}

pub fn current_elevated() -> bool {
    unsafe { process_elevated_handle(GetCurrentProcessId()) }
}
