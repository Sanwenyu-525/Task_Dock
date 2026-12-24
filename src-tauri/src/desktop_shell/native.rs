//! 桌面壳层的 Windows 原生层：
//! - 隐藏主屏任务栏 `Shell_TrayWnd`（恢复时现查句柄，兼容 Explorer 重启）；
//! - 独立隐藏的顶层宿主窗口：通过 `SPI_SETWORKAREA` 直接把主屏工作区底部收缩
//!   `reserved_px`，每秒自愈校正 + 处理 `TaskbarCreated`/`WM_DISPLAYCHANGE`；
//! - 非 Windows 平台提供空实现（`supported() == false`）。
//!
//! 为什么不用 AppBar：`ABM_QUERYPOS` 始终避开 Windows 任务栏（即使任务栏已被
//! `ShowWindow(SW_HIDE)` 隐藏），且 `ABM_REMOVE` 不会自动还原工作区；实测会被
//! 原生任务栏挤到其上方 20px 而无法占住底边。改为直接读写主屏工作区并保存原值，
//! 退出/恢复时按保存的原值还原。
//!
//! 约束：不注入 Explorer、不改系统文件与注册表；隐藏任务栏前记录原始可见性。

use super::geometry::RectPx;

/// 任务栏探测结果（实时回读，不缓存）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct TaskbarProbe {
    pub found: bool,
    pub visible: bool,
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::mem::size_of;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::mpsc;
    use std::sync::Mutex;
    use std::thread::JoinHandle;
    use std::time::Duration;

    use tauri::{AppHandle, Emitter};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowW,
        GetMessageW, GetSystemMetrics, IsWindowVisible, KillTimer, PostMessageW, PostQuitMessage,
        RegisterClassExW, RegisterWindowMessageW, SetTimer, ShowWindow, SystemParametersInfoW,
        TranslateMessage, MSG, SM_CXSCREEN, SM_CYSCREEN, SPI_GETWORKAREA, SPI_SETWORKAREA,
        SW_HIDE, SW_SHOW, WM_CLOSE, WM_DESTROY, WM_DISPLAYCHANGE, WM_TIMER, WNDCLASSEXW,
        WS_EX_TOOLWINDOW, WS_POPUP,
    };

    /// RegisterClassExW 重复注册时的错误码。
    const ERROR_CLASS_ALREADY_EXISTS: i32 = 1410;
    /// 自愈校正定时器（毫秒）与定时器 ID。
    const ENFORCE_INTERVAL_MS: u32 = 1000;
    const ENFORCE_TIMER_ID: usize = 1;

    static TASKBAR_CREATED_MSG: AtomicU32 = AtomicU32::new(0);
    static HOST_STATE: Mutex<Option<HostShared>> = Mutex::new(None);

    #[derive(Clone)]
    struct HostShared {
        app: AppHandle,
        host_hwnd: isize,
        monitor: RectPx,
        reserved_px: i32,
    }

    pub struct AppBarHost {
        hwnd: isize,
        join: Option<JoinHandle<()>>,
    }

    impl AppBarHost {
        pub fn is_alive(&self) -> bool {
            self.join.as_ref().map(|j| !j.is_finished()).unwrap_or(false)
        }

        /// 关闭宿主窗口：WM_CLOSE → WM_DESTROY（停定时器）→ PostQuitMessage → 线程退出。
        pub fn stop(mut self) {
            unsafe {
                PostMessageW(self.hwnd as HWND, WM_CLOSE, 0, 0);
            }
            if let Some(join) = self.join.take() {
                let _ = join.join();
            }
        }
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn to_rect(r: RectPx) -> RECT {
        RECT {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
        }
    }

    fn from_rect(r: RECT) -> RectPx {
        RectPx {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
        }
    }

    fn find_primary_taskbar() -> HWND {
        let class_name = wide("Shell_TrayWnd");
        unsafe { FindWindowW(class_name.as_ptr(), std::ptr::null()) }
    }

    pub fn probe_taskbar() -> TaskbarProbe {
        let hwnd = find_primary_taskbar();
        if hwnd.is_null() {
            return TaskbarProbe {
                found: false,
                visible: false,
            };
        }
        let visible = unsafe { IsWindowVisible(hwnd) != 0 };
        TaskbarProbe {
            found: true,
            visible,
        }
    }

    /// 隐藏主屏任务栏，返回隐藏前的可见状态（供恢复时按原样还原）。
    pub fn hide_primary_taskbar() -> Result<bool, String> {
        let hwnd = find_primary_taskbar();
        if hwnd.is_null() {
            return Err("未找到 Windows 任务栏窗口（Shell_TrayWnd）".into());
        }
        let was_visible = unsafe { IsWindowVisible(hwnd) != 0 };
        if was_visible {
            unsafe {
                ShowWindow(hwnd, SW_HIDE);
            }
        }
        let still_visible = unsafe { IsWindowVisible(hwnd) != 0 };
        if still_visible {
            return Err("隐藏 Windows 任务栏失败（ShowWindow 后仍可见）".into());
        }
        Ok(was_visible)
    }

    /// 显示主屏任务栏（每次现查句柄：Explorer 重启后 HWND 会变化）。
    pub fn show_primary_taskbar() {
        let hwnd = find_primary_taskbar();
        if !hwnd.is_null() {
            unsafe {
                ShowWindow(hwnd, SW_SHOW);
            }
        }
    }

    /// 读取主屏当前工作区（物理像素）。
    pub fn primary_work_area() -> Result<RectPx, String> {
        unsafe {
            let mut rect: RECT = std::mem::zeroed();
            let ok = SystemParametersInfoW(
                SPI_GETWORKAREA,
                0,
                &mut rect as *mut RECT as *mut std::ffi::c_void,
                0,
            );
            if ok == 0 {
                return Err(format!(
                    "读取主屏工作区失败：{}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(from_rect(rect))
        }
    }

    /// 设置主屏工作区（物理像素）。
    pub fn set_primary_work_area(rect: RectPx) -> Result<(), String> {
        unsafe {
            let mut native = to_rect(rect);
            let ok = SystemParametersInfoW(
                SPI_SETWORKAREA,
                0,
                &mut native as *mut RECT as *mut std::ffi::c_void,
                0,
            );
            if ok == 0 {
                return Err(format!(
                    "设置主屏工作区失败：{}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(())
        }
    }

    /// 还原保存的工作区；失败时记录告警（任务栏已恢复，不阻塞清理）。
    pub fn restore_primary_work_area(rect: RectPx) {
        if let Err(error) = set_primary_work_area(rect) {
            tracing::warn!("恢复主屏工作区失败: {error}");
        }
    }

    /// 截取主屏物理矩形区域并编码为 PNG（用于 Dock 胶囊的真实磨砂背景快照）。
    /// 必须在显示 Dock 之前调用，截到的是 Dock 背后的桌面壁纸/画面。
    pub fn capture_region_png(rect: RectPx) -> Result<Vec<u8>, String> {
        use std::ffi::c_void;
        use windows_sys::Win32::Graphics::Gdi::{
            BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
            GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BI_RGB, DIB_RGB_COLORS, HBITMAP,
            HGDIOBJ, SRCCOPY,
        };
        let width = rect.width();
        let height = rect.height();
        if width <= 0 || height <= 0 {
            return Err("背景快照区域为空".into());
        }
        unsafe {
            let screen_dc = GetDC(std::ptr::null_mut());
            if screen_dc.is_null() {
                return Err("获取屏幕 DC 失败".into());
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_null() {
                ReleaseDC(std::ptr::null_mut(), screen_dc);
                return Err("创建背景快照 DC 失败".into());
            }
            let bitmap: HBITMAP = CreateCompatibleBitmap(screen_dc, width, height);
            if bitmap.is_null() {
                DeleteDC(mem_dc);
                ReleaseDC(std::ptr::null_mut(), screen_dc);
                return Err("创建背景快照位图失败".into());
            }
            let old: HGDIOBJ = SelectObject(mem_dc, bitmap as HGDIOBJ);
            let copied = BitBlt(
                mem_dc,
                0,
                0,
                width,
                height,
                screen_dc,
                rect.left,
                rect.top,
                SRCCOPY,
            );
            let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
            let mut info = BITMAPINFO::default();
            info.bmiHeader.biSize = std::mem::size_of_val(&info.bmiHeader) as u32;
            info.bmiHeader.biWidth = width;
            // 负高度 = 自上而下，省一次翻转。
            info.bmiHeader.biHeight = -height;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;
            let lines = if copied != 0 {
                GetDIBits(
                    mem_dc,
                    bitmap,
                    0,
                    height as u32,
                    pixels.as_mut_ptr() as *mut c_void,
                    &mut info,
                    DIB_RGB_COLORS,
                )
            } else {
                0
            };
            SelectObject(mem_dc, old);
            DeleteObject(bitmap as HGDIOBJ);
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            if copied == 0 {
                return Err(format!(
                    "BitBlt 截取背景快照失败：{}",
                    std::io::Error::last_os_error()
                ));
            }
            if lines == 0 {
                return Err("读取背景快照像素失败".into());
            }
            // 抓取时若桌面尚未重绘或被前台窗口遮挡，快照会是大块纯黑/纯白；
            // 这种结果会把胶囊玻璃洗成灰底，直接判为无效、让前端退回渐变玻璃。
            let total = (width as usize) * (height as usize);
            let mut near_black = 0usize;
            let mut near_white = 0usize;
            for chunk in pixels.chunks_exact(4) {
                let sum = chunk[0] as u32 + chunk[1] as u32 + chunk[2] as u32;
                if sum < 12 {
                    near_black += 1;
                } else if sum > 735 {
                    near_white += 1;
                }
            }
            if near_black * 2 > total {
                return Err("背景快照无效：大面积纯黑（桌面未重绘或被窗口遮挡）".into());
            }
            if near_white * 10 > total * 8 {
                return Err("背景快照无效：大面积纯白（桌面被窗口遮挡）".into());
            }
            let mut rgba = Vec::with_capacity(pixels.len());
            for chunk in pixels.chunks_exact(4) {
                rgba.extend_from_slice(&[chunk[2], chunk[1], chunk[0], 255]);
            }
            let mut png_bytes = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut png_bytes, width as u32, height as u32);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder
                    .write_header()
                    .map_err(|error| format!("编码背景快照失败：{error}"))?;
                writer
                    .write_image_data(&rgba)
                    .map_err(|error| format!("写入背景快照失败：{error}"))?;
            }
            Ok(png_bytes)
        }
    }

    /// 等待隐藏原生任务栏后的桌面壁纸重绘落到 DWM 合成表面（约 360ms）。
    /// `BitBlt` 读取的是屏幕合成结果；隐藏 `Shell_TrayWnd` 后若立刻截图，会把尚未重绘的旧任务栏/窗口
    /// 残留像素抓进背景快照（表现为胶囊顶部发白、整颗胶囊变成不透明的灰底矩形）。
    pub fn wait_for_desktop_repaint() {
        use windows_sys::Win32::Graphics::Dwm::DwmFlush;
        for _ in 0..3 {
            unsafe {
                let _ = DwmFlush();
            }
            std::thread::sleep(Duration::from_millis(110));
        }
        unsafe {
            let _ = DwmFlush();
        }
    }

    fn desired_work_area(monitor: RectPx, reserved_px: i32) -> RectPx {
        RectPx {
            left: monitor.left,
            top: monitor.top,
            right: monitor.right,
            bottom: monitor.bottom - reserved_px.max(1),
        }
    }

    /// 让壳层占位生效：任务栏不可见 + 工作区底部等于 `monitor.bottom - reserved_px`。
    /// v3：原生任务栏临时预览期间只校准工作区，不隐藏任务栏。
    fn enforce_shell_rect(monitor: RectPx, reserved_px: i32) -> Result<(), String> {
        let preview = crate::desktop_shell::native_preview_active();
        if !preview {
            let probe = probe_taskbar();
            if probe.found && probe.visible {
                hide_primary_taskbar()?;
            }
        }
        let desired = desired_work_area(monitor, reserved_px);
        let current = primary_work_area()?;
        if current != desired {
            set_primary_work_area(desired)?;
        }
        Ok(())
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_DESTROY {
            KillTimer(hwnd, ENFORCE_TIMER_ID);
            PostQuitMessage(0);
            return 0;
        }
        let snapshot: Option<HostShared> = HOST_STATE
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().cloned());
        if let Some(shared) = snapshot {
            if shared.host_hwnd == hwnd as isize {
                if msg == WM_TIMER {
                    if wparam == ENFORCE_TIMER_ID {
                        let _ = enforce_shell_rect(shared.monitor, shared.reserved_px);
                    }
                    return 0;
                }
                if msg == WM_DISPLAYCHANGE {
                    let width = GetSystemMetrics(SM_CXSCREEN);
                    let height = GetSystemMetrics(SM_CYSCREEN);
                    if width > 0 && height > 0 {
                        let monitor = RectPx {
                            left: 0,
                            top: 0,
                            right: width,
                            bottom: height,
                        };
                        if let Ok(mut guard) = HOST_STATE.lock() {
                            if let Some(state) = guard.as_mut() {
                                state.monitor = monitor;
                            }
                        }
                        let _ = enforce_shell_rect(monitor, shared.reserved_px);
                    }
                    return 0;
                }
                let created = TASKBAR_CREATED_MSG.load(Ordering::Relaxed);
                if created != 0 && msg == created {
                    // Explorer 重启：原任务栏窗口重建且工作区被重置 → 重新隐藏并收缩工作区。
                    let result = std::panic::catch_unwind(|| {
                        enforce_shell_rect(shared.monitor, shared.reserved_px)
                    });
                    let ok = matches!(result, Ok(Ok(())));
                    let _ = shared.app.emit(
                        "desktop-shell://status-changed",
                        serde_json::json!({
                            "reason": "taskbar-created",
                            "ok": ok,
                        }),
                    );
                    return 0;
                }
            }
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    fn host_thread(
        app: AppHandle,
        monitor: RectPx,
        reserved_px: i32,
        tx: mpsc::Sender<Result<isize, String>>,
    ) {
        unsafe {
            let hinstance = GetModuleHandleW(std::ptr::null());
            let class_name = wide("TaskDockDesktopShellHost");
            let title = wide("TaskDockDesktopShellHost");
            let wc = WNDCLASSEXW {
                cbSize: size_of::<WNDCLASSEXW>() as u32,
                style: 0,
                lpfnWndProc: Some(wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: std::ptr::null_mut(),
                lpszMenuName: std::ptr::null(),
                lpszClassName: class_name.as_ptr(),
                hIconSm: std::ptr::null_mut(),
            };
            let atom = RegisterClassExW(&wc);
            if atom == 0 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() != Some(ERROR_CLASS_ALREADY_EXISTS) {
                    let _ = tx.send(Err(format!("注册壳层宿主窗口类失败：{err}")));
                    return;
                }
            }
            // 不可见顶层窗口（不是 message-only）：才能收到 TaskbarCreated 广播。
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                class_name.as_ptr(),
                title.as_ptr(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                hinstance,
                std::ptr::null(),
            );
            if hwnd.is_null() {
                let err = std::io::Error::last_os_error();
                let _ = tx.send(Err(format!("创建壳层宿主窗口失败：{err}")));
                return;
            }
            let created_msg = RegisterWindowMessageW(wide("TaskbarCreated").as_ptr());
            TASKBAR_CREATED_MSG.store(created_msg, Ordering::Relaxed);
            if let Ok(mut guard) = HOST_STATE.lock() {
                *guard = Some(HostShared {
                    app,
                    host_hwnd: hwnd as isize,
                    monitor,
                    reserved_px,
                });
            }
            if let Err(error) = enforce_shell_rect(monitor, reserved_px) {
                let _ = tx.send(Err(error));
                DestroyWindow(hwnd);
                if let Ok(mut guard) = HOST_STATE.lock() {
                    *guard = None;
                }
                return;
            }
            let _ = tx.send(Ok(hwnd as isize));
            SetTimer(hwnd, ENFORCE_TIMER_ID, ENFORCE_INTERVAL_MS, None);
            let mut msg = MSG::default();
            loop {
                let ret = GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0);
                if ret <= 0 {
                    break;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            if let Ok(mut guard) = HOST_STATE.lock() {
                *guard = None;
            }
        }
    }

    /// 启动隐藏的壳层宿主线程并让工作区收缩生效；成功前不返回。
    pub fn start_appbar_host(
        app: &AppHandle,
        monitor: RectPx,
        reserved_px: i32,
    ) -> Result<AppBarHost, String> {
        let (tx, rx) = mpsc::channel::<Result<isize, String>>();
        let app_for_thread = app.clone();
        let join = std::thread::Builder::new()
            .name("taskdock-shell-host".into())
            .spawn(move || host_thread(app_for_thread, monitor, reserved_px, tx))
            .map_err(|error| format!("启动壳层宿主线程失败：{error}"))?;
        match rx.recv_timeout(Duration::from_secs(6)) {
            Ok(Ok(hwnd)) => Ok(AppBarHost {
                hwnd,
                join: Some(join),
            }),
            Ok(Err(error)) => {
                let _ = join.join();
                Err(error)
            }
            Err(_) => {
                let _ = join.join();
                Err("壳层宿主窗口创建超时".into())
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    use tauri::AppHandle;

    pub struct AppBarHost;

    impl AppBarHost {
        pub fn is_alive(&self) -> bool {
            false
        }
        pub fn stop(self) {}
    }

    pub fn probe_taskbar() -> TaskbarProbe {
        TaskbarProbe {
            found: false,
            visible: false,
        }
    }

    pub fn hide_primary_taskbar() -> Result<bool, String> {
        Err("桌面壳层仅支持 Windows".into())
    }

    pub fn show_primary_taskbar() {}

    pub fn primary_work_area() -> Result<RectPx, String> {
        Err("桌面壳层仅支持 Windows".into())
    }

    pub fn set_primary_work_area(_rect: RectPx) -> Result<(), String> {
        Err("桌面壳层仅支持 Windows".into())
    }

    pub fn restore_primary_work_area(_rect: RectPx) {}

    pub fn capture_region_png(_rect: RectPx) -> Result<Vec<u8>, String> {
        Err("桌面壳层仅支持 Windows".into())
    }

    pub fn wait_for_desktop_repaint() {}

    pub fn start_appbar_host(
        _app: &AppHandle,
        _monitor: RectPx,
        _reserved_px: i32,
    ) -> Result<AppBarHost, String> {
        Err("桌面壳层仅支持 Windows".into())
    }
}

#[cfg(windows)]
pub use imp::{
    capture_region_png, hide_primary_taskbar, primary_work_area, probe_taskbar,
    restore_primary_work_area, set_primary_work_area, show_primary_taskbar, start_appbar_host,
    wait_for_desktop_repaint, AppBarHost,
};
#[cfg(not(windows))]
pub use imp::{
    capture_region_png, hide_primary_taskbar, primary_work_area, probe_taskbar,
    restore_primary_work_area, set_primary_work_area, show_primary_taskbar, start_appbar_host,
    wait_for_desktop_repaint, AppBarHost,
};

/// 编译期支持的平台（非 Windows 返回 false，壳层相关命令如实报不可用）。
pub fn supported() -> bool {
    cfg!(windows)
}