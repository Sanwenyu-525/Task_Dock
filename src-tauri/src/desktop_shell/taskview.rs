//! 任务视图（壳层自绘全屏窗口概览）：枚举真实顶层窗口、抓取窗口缩略图、
//! 激活切换与单窗口关闭；打开/关闭/刷新任务视图窗口的生命周期由本模块维护。
//!
//! 边界：
//! - 不实现虚拟桌面条：Windows 未提供公开的虚拟桌面枚举/切换接口，本模块不伪造桌面数量；
//! - 缩略图优先 PrintWindow(PW_RENDERFULLCONTENT)，失败/无权限窗口如实返回 null 占位；
//! - 枚举与缩略图抓取只在打开任务视图时按需执行一次，不常驻轮询。
//!
//! 纯函数与数据结构见 [`taskview_model`]；单测见 [`tests`]。

#[path = "taskview_model.rs"]
mod taskview_model;
#[cfg(test)]
#[path = "taskview_tests.rs"]
mod tests;

use std::sync::Mutex;

use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::navigation::window_manager;

use super::windows;

pub(crate) use taskview_model::*;

// ── 打开/关闭状态 ──────────────────────────────────────────

static OPENED: Mutex<bool> = Mutex::new(false);

fn set_open(value: bool) {
    *OPENED.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = value;
}

/// 任务视图当前是否处于打开状态。
pub fn is_open() -> bool {
    *OPENED.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 停用/退出/重建时复位打开标记（窗口由 `windows::destroy_shell_windows` 统一销毁）。
pub fn reset_open() {
    set_open(false);
}

/// 读取/激活/关闭命令只允许在任务视图打开后调用；未打开如实拒绝。
pub fn ensure_open() -> AppResult<()> {
    if !is_open() {
        return Err(AppError::Unavailable("任务视图未打开".into()));
    }
    Ok(())
}

/// 打开（或已打开时刷新并置前）任务视图全屏窗口；来源窗口在副屏任务栏时铺满该副屏。
pub fn open(app: &AppHandle, source_label: Option<&str>) -> Result<(), String> {
    let window = windows::get_or_create_taskview(app)?;
    windows::place_taskview_fullscreen(app, source_label);
    let _ = window.show();
    let _ = window.set_focus();
    set_open(true);
    Ok(())
}

/// 隐藏任务视图窗口（不销毁，再次打开可复用）。
pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(windows::TASKVIEW_LABEL) {
        let _ = window.hide();
    }
    set_open(false);
}

/// 销毁任务视图窗口（停用/退出/重建清理路径）。
pub fn destroy(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(windows::TASKVIEW_LABEL) {
        let _ = window.destroy();
    }
    set_open(false);
}

// ── 窗口枚举 / 缩略图 / 激活 / 关闭 ─────────────────────────

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ffi::c_void;

    use base64::Engine as _;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, SRCCOPY, BITMAPINFO, BI_RGB, DIB_RGB_COLORS,
        HGDIOBJ,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, IsWindow, IsWindowVisible, PostMessageW, PW_RENDERFULLCONTENT, WM_CLOSE,
    };

    /// 缩略图抓取：PrintWindow 优先，失败回退屏幕区域 BitBlt；仍失败返回 None。
    fn capture_thumbnail(hwnd: isize) -> Option<String> {
        unsafe {
            let h = hwnd as HWND;
            if IsWindow(h) == 0 || IsWindowVisible(h) == 0 {
                return None;
            }
            let mut rect: RECT = std::mem::zeroed();
            if GetWindowRect(h, &mut rect) == 0 {
                return None;
            }
            let src_w = rect.right - rect.left;
            let src_h = rect.bottom - rect.top;
            if src_w < 80 || src_h < 60 {
                return None;
            }

            let thumb_w = THUMB_MAX_WIDTH;
            let thumb_h = THUMB_MAX_HEIGHT;
            let win_dc = GetDC(h);
            if win_dc.is_null() {
                return None;
            }
            let full_dc = CreateCompatibleDC(win_dc);
            let full_bmp = CreateCompatibleBitmap(win_dc, src_w, src_h);
            let full_old = SelectObject(full_dc, full_bmp as HGDIOBJ);

            let thumb_dc = CreateCompatibleDC(win_dc);
            let thumb_bmp = CreateCompatibleBitmap(win_dc, thumb_w, thumb_h);
            let thumb_old = SelectObject(thumb_dc, thumb_bmp as HGDIOBJ);

            let printed = PrintWindow(h, full_dc, PW_RENDERFULLCONTENT);
            if printed == 0 {
                // 回退：从屏幕合成区域拷图（被遮挡/最小化时画面可能不完整，如实占位）。
                let screen_dc = GetDC(std::ptr::null_mut());
                if !screen_dc.is_null() {
                    BitBlt(
                        full_dc,
                        0,
                        0,
                        src_w,
                        src_h,
                        screen_dc,
                        rect.left,
                        rect.top,
                        SRCCOPY,
                    );
                    ReleaseDC(std::ptr::null_mut(), screen_dc);
                }
            }
            // 拉伸到缩略图尺寸后读取像素。
            windows_sys::Win32::Graphics::Gdi::StretchBlt(
                thumb_dc,
                0,
                0,
                thumb_w,
                thumb_h,
                full_dc,
                0,
                0,
                src_w,
                src_h,
                SRCCOPY,
            );

            let mut pixels = vec![0u8; (thumb_w as usize) * (thumb_h as usize) * 4];
            let mut info = BITMAPINFO::default();
            info.bmiHeader.biSize = std::mem::size_of_val(&info.bmiHeader) as u32;
            info.bmiHeader.biWidth = thumb_w;
            info.bmiHeader.biHeight = -thumb_h;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;
            let lines = GetDIBits(
                thumb_dc,
                thumb_bmp,
                0,
                thumb_h as u32,
                pixels.as_mut_ptr() as *mut c_void,
                &mut info,
                DIB_RGB_COLORS,
            );

            SelectObject(full_dc, full_old);
            SelectObject(thumb_dc, thumb_old);
            DeleteObject(full_bmp as HGDIOBJ);
            DeleteObject(thumb_bmp as HGDIOBJ);
            DeleteDC(full_dc);
            DeleteDC(thumb_dc);
            ReleaseDC(h, win_dc);

            if lines == 0 {
                return None;
            }
            // BGRA → RGBA；PrintWindow 不保证 alpha，统一不透明。
            let mut rgba = Vec::with_capacity(pixels.len());
            for chunk in pixels.chunks_exact(4) {
                rgba.extend_from_slice(&[chunk[2], chunk[1], chunk[0], 255]);
            }
            let mut png = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut png, thumb_w as u32, thumb_h as u32);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder.write_header().ok()?;
                writer.write_image_data(&rgba).ok()?;
            }
            Some(format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(png)
            ))
        }
    }

    /// 枚举任务视图候选窗口（顶层、可见、有标题、非工具窗口、非壳层自身与系统层窗口）。
    pub fn list_windows(with_thumbnails: bool) -> Vec<TaskViewWindow> {
        let foreground = window_manager::foreground_window();
        let own_pid = std::process::id();
        let own_exe = std::env::current_exe()
            .ok()
            .map(|path| path.to_string_lossy().to_string());
        let mut out = Vec::new();
        for w in window_manager::top_windows_force() {
            // 壳层自身窗口（本进程的 Tauri 窗口）不进入概览。
            if w.pid == own_pid {
                continue;
            }
            if is_ignored_class(&w.class_name) {
                continue;
            }
            if let Some(exe) = &w.exe_path {
                if is_ignored_exe(exe) {
                    continue;
                }
            }
            // 排除与本进程同 exe 的宿主（极端复用进程名场景）。
            if let (Some(exe), Some(own)) = (&w.exe_path, &own_exe) {
                if exe.eq_ignore_ascii_case(own) {
                    continue;
                }
            }
            let app_name = friendly_name(w.exe_path.as_deref().unwrap_or(""), &w.title);
            let thumbnail = if with_thumbnails {
                capture_thumbnail(w.hwnd)
            } else {
                None
            };
            out.push(TaskViewWindow {
                hwnd: w.hwnd,
                title: w.title,
                app_name,
                exe_path: w.exe_path,
                is_foreground: w.hwnd == foreground,
                is_minimized: w.is_minimized,
                thumbnail_data_url: thumbnail,
            });
        }
        sort_by_z_order(out)
    }

    /// 激活指定窗口：恢复最小化 → 置前并核实；失败返回准确原因。
    pub fn activate_window(hwnd: isize) -> Result<(), String> {
        window_manager::focus_window(hwnd)
            .map(|_| ())
            .map_err(|error| error.reason_cn().to_string())
    }

    /// 向指定窗口投递 WM_CLOSE（等价点标题栏 ×）；窗口必须仍在枚举内。
    pub fn close_window(hwnd: isize) -> Result<(), String> {
        let exists = window_manager::top_windows_force()
            .iter()
            .any(|window| window.hwnd == hwnd);
        if !exists {
            return Err("窗口已关闭或已切换，请重试".into());
        }
        unsafe {
            let h = hwnd as HWND;
            if IsWindow(h) == 0 {
                return Err("窗口已关闭或已切换，请重试".into());
            }
            PostMessageW(h, WM_CLOSE, 0, 0);
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn list_windows(_with_thumbnails: bool) -> Vec<TaskViewWindow> {
        Vec::new()
    }

    pub fn activate_window(_hwnd: isize) -> Result<(), String> {
        Err("桌面壳层仅支持 Windows".into())
    }

    pub fn close_window(_hwnd: isize) -> Result<(), String> {
        Err("桌面壳层仅支持 Windows".into())
    }
}

/// 读取任务视图窗口列表（含缩略图；抓取失败的窗口缩略图为 null）。
pub fn list_windows(with_thumbnails: bool) -> Vec<TaskViewWindow> {
    imp::list_windows(with_thumbnails)
}

/// 激活指定窗口（切换后由前端收起任务视图）。
pub fn activate_window(hwnd: isize) -> Result<(), String> {
    imp::activate_window(hwnd)
}

/// 关闭指定窗口（投递 WM_CLOSE，不结束进程）。
pub fn close_window(hwnd: isize) -> Result<(), String> {
    imp::close_window(hwnd)
}

/// 指定窗口当前是否属于任务视图枚举范围（用于移动虚拟桌面前的白名单校验）。
pub fn contains_window(hwnd: isize) -> bool {
    imp::list_windows(false).iter().any(|window| window.hwnd == hwnd)
}

/// 把指定窗口移动到下一个虚拟桌面（循环）；窗口必须仍在任务视图枚举内。
#[cfg(windows)]
pub fn move_window_to_next_desktop(hwnd: isize) -> Result<(), String> {
    if !contains_window(hwnd) {
        return Err("窗口已关闭或已切换，请重试".into());
    }
    super::controls::move_window_to_next_desktop(hwnd)
}

#[cfg(not(windows))]
pub fn move_window_to_next_desktop(_hwnd: isize) -> Result<(), String> {
    Err("桌面壳层仅支持 Windows".into())
}
