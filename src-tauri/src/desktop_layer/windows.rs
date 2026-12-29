//! 桌面层窗口：一个透明、无边框、铺满主屏的 Tauri 窗口，挂到桌面壁纸层后画在
//! 原生桌面图标之下。窗口不放文本输入；鼠标经插件的原始输入转发到达。
//!
//! 坐标全部按主显示器物理像素计算，挂载（`SetParent`）不改窗口尺寸与位置。

use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

use super::geometry;

pub const LAYER_LABEL: &str = "desktop-layer";
/// 桌面舱窗口 label：普通可聚焦窗口，不挂到桌面壁纸层。
pub const CABIN_LABEL: &str = "desktop-layer-cabin";
/// 重命名输入窗口 label：临时普通可聚焦窗口，只在桌面层触发重命名时创建。
pub const PROMPT_LABEL: &str = "desktop-layer-prompt";
const LAYER_URL: &str = "desktop-layer.html";
const CABIN_URL: &str = "desktop-layer-cabin.html";
const PROMPT_URL: &str = "desktop-layer-prompt.html";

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

/// 创建隐藏的桌面舱窗口（普通可聚焦窗口，不挂壁纸层，不入任务栏与 Alt+Tab）。
pub fn create_cabin_window(app: &AppHandle) -> Result<(), String> {
    let window = WebviewWindowBuilder::new(app, CABIN_LABEL, WebviewUrl::App(CABIN_URL.into()))
        .title("Task Dock · 桌面舱")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .focused(false)
        .visible(false)
        .inner_size(geometry::CABIN_WIDTH, geometry::CABIN_HEIGHT)
        .build()
        .map_err(|error| format!("创建桌面舱窗口失败：{error}"))?;
    apply_cabin_frame(app);
    let app_for_focus = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Focused(false) = event {
            super::cabin::on_cabin_blur(&app_for_focus);
        }
    });
    Ok(())
}

/// 按主屏工作区居中摆放桌面舱窗口（固定逻辑尺寸，随工作区夹取）。
pub fn apply_cabin_frame(app: &AppHandle) -> bool {
    let Some(monitor) = app.primary_monitor().ok().flatten() else {
        return false;
    };
    let position = monitor.position();
    let size = monitor.size();
    let monitor_rect = [
        position.x,
        position.y,
        position.x + size.width as i32,
        position.y + size.height as i32,
    ];
    let rect =
        geometry::cabin_window_rect(monitor_rect, primary_work_area(), monitor.scale_factor());
    let Some(window) = app.get_webview_window(CABIN_LABEL) else {
        return false;
    };
    let _ = window.set_size(PhysicalSize::new(
        (rect[2] - rect[0]).max(1) as u32,
        (rect[3] - rect[1]).max(1) as u32,
    ));
    let _ = window.set_position(PhysicalPosition::new(rect[0], rect[1]));
    true
}

/// 销毁桌面层窗口（不存在时忽略）。
pub fn destroy_layer_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LAYER_LABEL) {
        let _ = window.destroy();
    }
}

/// 销毁桌面舱窗口（不存在时忽略）。
pub fn destroy_cabin_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(CABIN_LABEL) {
        let _ = window.destroy();
    }
}

/// 创建隐藏的临时重命名窗口（普通可聚焦、置顶、不入任务栏）；每次打开重建。
pub fn create_prompt_window(app: &AppHandle, request_id: &str) -> Result<WebviewWindow, String> {
    let window = WebviewWindowBuilder::new(app, PROMPT_LABEL, WebviewUrl::App(PROMPT_URL.into()))
        .title("Task Dock · 重命名")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .focused(false)
        .visible(false)
        .inner_size(380.0, 130.0)
        .build()
        .map_err(|error| format!("创建重命名窗口失败：{error}"))?;
    let app_for_blur = app.clone();
    let request_id = request_id.to_owned();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(focused) => {
            super::prompt::on_prompt_focus_changed(&app_for_blur, &request_id, *focused);
        }
        WindowEvent::Destroyed => super::prompt::on_prompt_destroyed(&request_id),
        _ => {}
    });
    Ok(window)
}

/// 居中显示并聚焦对应请求的重命名窗口（不按可复用 label 重新查找）。
pub fn show_prompt_window(window: &WebviewWindow) -> Result<(), String> {
    window
        .center()
        .map_err(|error| format!("定位重命名窗口失败：{error}"))?;
    window
        .show()
        .map_err(|error| format!("显示重命名窗口失败：{error}"))?;
    let _ = window.set_focus();
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        super::cabin::force_foreground(hwnd.0 as isize);
    }
    Ok(())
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
