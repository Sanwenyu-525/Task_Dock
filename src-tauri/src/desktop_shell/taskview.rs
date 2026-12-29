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

use tauri::{AppHandle, Emitter, Manager};

use crate::error::{AppError, AppResult};
use crate::navigation::window_manager;

use super::windows;

pub(crate) use taskview_model::*;

// ── 打开/关闭状态 ──────────────────────────────────────────

static OPENED: Mutex<bool> = Mutex::new(false);
static FOREGROUND_BEFORE: Mutex<Option<isize>> = Mutex::new(None);

fn foreground_before() -> Option<isize> {
    *FOREGROUND_BEFORE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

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
    let previously_open = is_open();
    let current = window_manager::foreground_hwnd();
    // 先保存外部前台，任务视图置前后 Win32 foreground 已变为自己的窗口。
    if !previously_open || current.is_some() {
        *FOREGROUND_BEFORE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = current;
    }
    // 首次 WebView 页面可能在 show 之前已经发出读取 IPC。
    set_open(true);
    let result = (|| {
        let window = windows::get_or_create_taskview(app)?;
        if !windows::place_taskview_fullscreen(app, source_label) {
            return Err("无法定位任务视图窗口".into());
        }
        show_window(&window)?;
        // 原 WebView 在 close 后仍挂载；每次成功唤起重新读取真实窗口列表。
        if let Err(error) = app.emit_to(
            windows::TASKVIEW_LABEL,
            "desktop-shell://taskview-opened",
            (),
        ) {
            tracing::warn!("通知任务视图刷新失败：{error}");
        }
        Ok(())
    })();
    if result.is_err() {
        if !previously_open {
            if let Some(window) = app.get_webview_window(windows::TASKVIEW_LABEL) {
                let _ = window.hide();
            }
        }
        set_open(previously_open);
    }
    result
}

fn show_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    window
        .show()
        .map_err(|error| format!("显示任务视图失败：{error}"))?;
    window
        .set_focus()
        .map_err(|error| format!("聚焦任务视图失败：{error}"))?;
    Ok(())
}

/// 系统动作提交失败，复用原窗口和原屏幕位置，让失败信息可见；不是新一轮打开。
pub fn reopen_after_failed_action(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window(windows::TASKVIEW_LABEL)
        .ok_or_else(|| "任务视图窗口不存在".to_string())?;
    set_open(true);
    if let Err(error) = show_window(&window) {
        let _ = window.hide();
        set_open(false);
        return Err(error);
    }
    Ok(())
}

/// 隐藏任务视图窗口（不销毁，再次打开可复用）。
pub fn close(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(windows::TASKVIEW_LABEL) {
        window
            .hide()
            .map_err(|error| format!("收起任务视图失败：{error}"))?;
    }
    set_open(false);
    Ok(())
}

/// 销毁任务视图窗口（停用/退出/重建清理路径）。
pub fn destroy(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(windows::TASKVIEW_LABEL) {
        let _ = window.destroy();
    }
    set_open(false);
}

// The shared focus API distinguishes dispatch acceptance from actual foreground readback.
// This TaskView caller may hide only after a confirmed activation.
fn confirmed_taskview_activation(
    outcome: Result<window_manager::FocusOutcome, window_manager::FocusError>,
) -> Result<(), String> {
    match outcome {
        Ok(window_manager::FocusOutcome::Confirmed) => Ok(()),
        Ok(window_manager::FocusOutcome::Unverified) => {
            Err("Windows 已接受切换请求，但未确认目标窗口处于前台，请重试".into())
        }
        Err(error) => Err(error.reason_cn().to_string()),
    }
}

// ── 窗口枚举 / 缩略图 / 激活 / 关闭 ─────────────────────────

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ffi::c_void;

    use base64::Engine as _;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, SRCCOPY, BITMAPINFO, BI_RGB, DIB_RGB_COLORS,
        HBITMAP, HDC, HGDIOBJ,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, GetWindowThreadProcessId, IsWindow, IsWindowVisible,
        PostMessageW, PW_RENDERFULLCONTENT, WM_CLOSE,
    };

    // Win32 GetDIBits requires the bitmap not to be selected into any DC.
    // Handle and bitmap ownership are explicit on every early return.
    struct WindowDc {
        hwnd: HWND,
        dc: HDC,
    }

    impl WindowDc {
        fn acquire(hwnd: HWND) -> Option<Self> {
            let dc = unsafe { GetDC(hwnd) };
            (!dc.is_null()).then_some(Self { hwnd, dc })
        }

        fn close(&mut self) -> bool {
            let dc = std::mem::replace(&mut self.dc, std::ptr::null_mut());
            if dc.is_null() {
                return true;
            }
            if unsafe { ReleaseDC(self.hwnd, dc) } == 0 {
                tracing::warn!("任务视图缩略图释放窗口 DC 失败");
                false
            } else {
                true
            }
        }
    }

    impl Drop for WindowDc {
        fn drop(&mut self) {
            let _ = self.close();
        }
    }

    struct CaptureSurface {
        dc: HDC,
        bitmap: HBITMAP,
        previous: Option<HGDIOBJ>,
        restore_failed: bool,
    }

    impl CaptureSurface {
        fn create(compatible: HDC, width: i32, height: i32) -> Option<Self> {
            let mut owned = Self {
                dc: unsafe { CreateCompatibleDC(compatible) },
                bitmap: std::ptr::null_mut(),
                previous: None,
                restore_failed: false,
            };
            if owned.dc.is_null() {
                return None;
            }
            owned.bitmap = unsafe { CreateCompatibleBitmap(compatible, width, height) };
            if owned.bitmap.is_null() {
                return None;
            }
            let previous = unsafe { SelectObject(owned.dc, owned.bitmap as HGDIOBJ) };
            // SelectObject returns null for failed bitmap selection; guard the
            // HGDI_ERROR sentinel too. A failed selection leaves it unselected.
            if previous.is_null() || previous as usize == usize::MAX {
                return None;
            }
            owned.previous = Some(previous);
            Some(owned)
        }

        fn deselect(&mut self) -> bool {
            let Some(previous) = self.previous.take() else {
                return !self.restore_failed;
            };
            let displaced = unsafe { SelectObject(self.dc, previous) };
            self.restore_failed = displaced != self.bitmap as HGDIOBJ;
            if self.restore_failed {
                tracing::warn!("任务视图缩略图恢复 DC 原位图失败");
            }
            !self.restore_failed
        }

        fn close(&mut self) -> bool {
            if self.dc.is_null() && self.bitmap.is_null() {
                return true;
            }
            let restored = self.deselect();
            // Delete the memory DC first, so even a failed restore cannot lead
            // to deletion of a bitmap still selected in a live DC.
            let dc = std::mem::replace(&mut self.dc, std::ptr::null_mut());
            let dc_ok = dc.is_null() || unsafe { DeleteDC(dc) } != 0;
            if !dc_ok {
                tracing::warn!("任务视图缩略图释放内存 DC 失败");
            }
            let bitmap = std::mem::replace(&mut self.bitmap, std::ptr::null_mut());
            let bitmap_ok = bitmap.is_null()
                || ((restored || dc_ok) && unsafe { DeleteObject(bitmap as HGDIOBJ) } != 0);
            if !bitmap_ok {
                tracing::warn!("任务视图缩略图无法确认释放位图");
            }
            restored && dc_ok && bitmap_ok
        }
    }

    impl Drop for CaptureSurface {
        fn drop(&mut self) {
            let _ = self.close();
        }
    }

    fn matching_window(hwnd: HWND, expected_pid: u32) -> bool {
        if expected_pid == 0 || unsafe { IsWindow(hwnd) } == 0
            || unsafe { IsWindowVisible(hwnd) } == 0 {
            return false;
        }
        let mut pid = 0u32;
        let thread = unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        thread != 0 && pid == expected_pid
    }

    /// PrintWindow captures the target itself. A failed native capture is
    /// always None: screen BitBlt could return a covering unrelated window.
    fn capture_thumbnail(hwnd: isize, expected_pid: u32) -> Option<String> {
        let hwnd = hwnd as HWND;
        if !matching_window(hwnd, expected_pid) {
            return None;
        }
        let mut rect: RECT = unsafe { std::mem::zeroed() };
        if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
            return None;
        }
        let (src_w, src_h) = thumbnail_source_size(rect.left, rect.top, rect.right, rect.bottom)?;
        let (thumb_w, thumb_h) = fit_thumbnail(src_w as u32, src_h as u32);
        let (thumb_w, thumb_h) = (thumb_w as i32, thumb_h as i32);

        let mut window_dc = WindowDc::acquire(hwnd)?;
        let mut full = CaptureSurface::create(window_dc.dc, src_w, src_h)?;
        let mut thumb = CaptureSurface::create(window_dc.dc, thumb_w, thumb_h)?;
        if !matching_window(hwnd, expected_pid)
            || unsafe { PrintWindow(hwnd, full.dc, PW_RENDERFULLCONTENT) } == 0 {
            return None;
        }
        if !matching_window(hwnd, expected_pid) {
            return None;
        }
        if unsafe {
            windows_sys::Win32::Graphics::Gdi::StretchBlt(
                thumb.dc, 0, 0, thumb_w, thumb_h,
                full.dc, 0, 0, src_w, src_h, SRCCOPY,
            )
        } == 0 || !thumb.deselect() {
            return None;
        }

        let mut pixels = vec![0u8; (thumb_w as usize) * (thumb_h as usize) * 4];
        let mut info = BITMAPINFO::default();
        info.bmiHeader.biSize = std::mem::size_of_val(&info.bmiHeader) as u32;
        info.bmiHeader.biWidth = thumb_w;
        info.bmiHeader.biHeight = -thumb_h;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let lines = unsafe {
            GetDIBits(
                window_dc.dc, thumb.bitmap, 0, thumb_h as u32,
                pixels.as_mut_ptr() as *mut c_void, &mut info, DIB_RGB_COLORS,
            )
        };
        // All owners close even if a preceding native cleanup failed. An
        // uncertain GDI result must never become a published thumbnail.
        let cleaned = thumb.close() & full.close() & window_dc.close();
        if lines != thumb_h || !cleaned || !matching_window(hwnd, expected_pid) {
            return None;
        }

        // BGRA → RGBA; PrintWindow does not guarantee alpha.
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

    /// 枚举任务视图候选窗口（顶层、可见、有标题、非工具窗口、非壳层自身与系统层窗口）。
    pub fn list_windows(with_thumbnails: bool) -> Vec<TaskViewWindow> {
        let foreground = foreground_before().unwrap_or_else(window_manager::foreground_window);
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
                capture_thumbnail(w.hwnd, w.pid)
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
        confirmed_taskview_activation(window_manager::focus_window(hwnd))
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
            if PostMessageW(h, WM_CLOSE, 0, 0) == 0 {
                return Err(format!(
                    "无法投递关闭窗口请求：{}",
                    std::io::Error::last_os_error()
                ));
            }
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
