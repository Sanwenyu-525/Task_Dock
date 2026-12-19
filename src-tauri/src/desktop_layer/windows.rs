//! 桌面层窗口：一个透明、无边框、铺满主屏的 Tauri 窗口，挂到桌面壁纸层后画在
//! 原生桌面图标之下。窗口不放文本输入；鼠标经插件的原始输入转发到达。
//!
//! 坐标全部按主显示器物理像素计算，挂载（`SetParent`）不改窗口尺寸与位置。

use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

pub const LAYER_LABEL: &str = "desktop-layer";
const LAYER_URL: &str = "desktop-layer.html";

/// 主显示器矩形（物理像素）。
pub fn primary_monitor_rect(
    app: &AppHandle,
) -> Result<(PhysicalPosition<i32>, PhysicalSize<u32>), String> {
    let monitor = app
        .primary_monitor()
        .ok()
        .flatten()
        .ok_or_else(|| "无法读取主显示器信息".to_string())?;
    let position = monitor.position();
    let size = monitor.size();
    Ok((
        PhysicalPosition::new(position.x, position.y),
        PhysicalSize::new(size.width, size.height),
    ))
}

/// 创建隐藏的桌面层窗口并铺满主屏；调用方挂载成功后再显示。
/// 必须在主线程之外调用（插件的挂载会与主线程互等）。
pub fn create_layer_window(app: &AppHandle) -> Result<(), String> {
    let (position, size) = primary_monitor_rect(app)?;
    let window = WebviewWindowBuilder::new(app, LAYER_LABEL, WebviewUrl::App(LAYER_URL.into()))
        .title("Task Dock · 桌面层")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|error| format!("创建桌面层窗口失败：{error}"))?;
    // 桌面层不抢前台焦点：鼠标经转发到达，窗口里没有文本输入。
    let _ = window.set_focusable(false);
    let _ = window.set_size(size);
    let _ = window.set_position(position);
    Ok(())
}

/// 销毁桌面层窗口（不存在时忽略）。
pub fn destroy_layer_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LAYER_LABEL) {
        let _ = window.destroy();
    }
}

/// 主屏工作区（物理像素，`[left, top, right, bottom]`）：胶囊避开任务栏的依据。
/// 读不到时返回 `None`，页面退回固定的右下留白。
#[cfg(windows)]
pub fn primary_work_area() -> Option<[i32; 4]> {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETWORKAREA};
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let ok =
        unsafe { SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut rect as *mut RECT as *mut _, 0) };
    (ok != 0).then(|| [rect.left, rect.top, rect.right, rect.bottom])
}

#[cfg(not(windows))]
pub fn primary_work_area() -> Option<[i32; 4]> {
    None
}
