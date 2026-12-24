//! 三岛磨砂背景快照：启用壳层时、显示岛屿之前抓取主屏底部三块区域的真实画面，
//! 保存为 PNG；前端在各岛屿内铺开 + CSS 模糊/饱和滤镜，得到「真实壁纸被磨砂」的玻璃效果。
//!
//! 不依赖未公开的窗口模糊 API，也不产生 DWM 亚克力把圆角窗口填成矩形的副作用；
//! 快照只在启用时抓一次（此时任务栏与岛屿均未显示），禁用时清除。

use std::path::PathBuf;

use tauri::AppHandle;

use super::geometry::{self, RectPx};
use super::native;

const DOCK_FILE: &str = "desktop-shell-backdrop.png";
const WEATHER_FILE: &str = "desktop-shell-backdrop-weather.png";
const TRAY_FILE: &str = "desktop-shell-backdrop-tray.png";
/// Dock 快照宽度（DIP）：覆盖 Dock 胶囊可能的最大宽度并向两侧留余量。
pub const CAPTURE_WIDTH_DIP: f64 = 800.0;
/// 托盘快照宽度（DIP）：覆盖托盘胶囊最大宽度并留余量（与窗口右对齐裁切显示）。
pub const TRAY_CAPTURE_WIDTH_DIP: f64 = 620.0;

/// 快照种类（与三岛窗口一一对应）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackdropKind {
    Dock,
    Weather,
    Tray,
}

impl BackdropKind {
    pub fn parse(value: Option<&str>) -> Option<Self> {
        match value.unwrap_or("dock") {
            "dock" => Some(Self::Dock),
            "weather" => Some(Self::Weather),
            "tray" => Some(Self::Tray),
            _ => None,
        }
    }

    fn file_name(self) -> &'static str {
        match self {
            Self::Dock => DOCK_FILE,
            Self::Weather => WEATHER_FILE,
            Self::Tray => TRAY_FILE,
        }
    }
}

fn capture_path(app: &AppHandle, kind: BackdropKind) -> PathBuf {
    super::data_dir(app).join(kind.file_name())
}

/// 某个岛屿窗口在屏幕上的物理矩形（快照区域与窗口 1:1 对齐）。
pub fn capture_rect(kind: BackdropKind, monitor: RectPx, scale: f64) -> RectPx {
    match kind {
        BackdropKind::Dock => {
            let width = geometry::scale_px(CAPTURE_WIDTH_DIP, scale);
            let height = geometry::scale_px(geometry::DOCK_HEIGHT, scale);
            let gap = geometry::scale_px(geometry::DOCK_BOTTOM_GAP, scale);
            let center_x = monitor.left + monitor.width() / 2;
            let left = center_x - width / 2;
            let bottom = monitor.bottom - gap;
            RectPx {
                left,
                top: bottom - height,
                right: left + width,
                bottom,
            }
        }
        BackdropKind::Weather => geometry::weather_pill_rect(
            monitor,
            scale,
            geometry::WEATHER_WIDTH,
            geometry::WEATHER_HEIGHT,
        ),
        BackdropKind::Tray => {
            let width = geometry::scale_px(TRAY_CAPTURE_WIDTH_DIP, scale);
            let height = geometry::scale_px(geometry::DOCK_HEIGHT, scale);
            let side = geometry::scale_px(geometry::SIDE_GAP, scale);
            let gap = geometry::scale_px(geometry::DOCK_BOTTOM_GAP, scale);
            let right = monitor.right - side;
            let bottom = monitor.bottom - gap;
            RectPx {
                left: right - width,
                top: bottom - height,
                right,
                bottom,
            }
        }
    }
}

fn save_kind(app: &AppHandle, monitor: RectPx, scale: f64, kind: BackdropKind) {
    let rect = capture_rect(kind, monitor, scale);
    match native::capture_region_png(rect) {
        Ok(bytes) => {
            let path = capture_path(app, kind);
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Err(error) = std::fs::write(&path, bytes) {
                tracing::warn!("保存桌面壳层背景快照（{kind:?}）失败: {error}");
            }
        }
        Err(error) => {
            tracing::warn!("抓取桌面壳层背景快照（{kind:?}）失败（退回渐变背景）: {error}");
        }
    }
}

/// 启用时调用：抓取三岛背后的主屏区域并覆盖保存。
/// 先清掉旧快照，避免本次抓取无效时前端继续沿用上一次的错误画面。
pub fn capture_all(app: &AppHandle, monitor: RectPx, scale: f64) {
    clear(app);
    for kind in [BackdropKind::Weather, BackdropKind::Dock, BackdropKind::Tray] {
        save_kind(app, monitor, scale, kind);
    }
}

/// 兼容首版：只抓 Dock 区域。
pub fn capture_for_dock(app: &AppHandle, monitor: RectPx, scale: f64) {
    save_kind(app, monitor, scale, BackdropKind::Dock);
}

/// 清除全部快照文件（不存在时忽略）。
pub fn clear(app: &AppHandle) {
    for kind in [BackdropKind::Dock, BackdropKind::Weather, BackdropKind::Tray] {
        let path = capture_path(app, kind);
        if let Err(error) = std::fs::remove_file(&path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!("清除桌面壳层背景快照失败: {error}");
            }
        }
    }
}

/// 读取指定快照并编码为 data URL；不存在或读取失败返回 None。
pub fn data_url(app: &AppHandle, kind: BackdropKind) -> Option<String> {
    let bytes = std::fs::read(capture_path(app, kind)).ok()?;
    use base64::Engine as _;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weather_snapshot_matches_weather_pill_rect() {
        let monitor = RectPx { left: 0, top: 0, right: 2560, bottom: 1440 };
        let shot = capture_rect(BackdropKind::Weather, monitor, 1.25);
        let pill = geometry::weather_pill_rect(monitor, 1.25, geometry::WEATHER_WIDTH, geometry::WEATHER_HEIGHT);
        let win = geometry::weather_window_rect(monitor, 1.25, geometry::WEATHER_WIDTH, geometry::WEATHER_HEIGHT);
        assert_eq!(shot, pill);
        // 窗口含透明投影边距，快照必须仍对齐胶囊可视矩形，不能把边距区抓进去。
        assert!(win.width() > shot.width());
    }

    #[test]
    fn tray_snapshot_stays_right_aligned_and_on_screen() {
        let monitor = RectPx { left: -1920, top: 0, right: 0, bottom: 1080 };
        let shot = capture_rect(BackdropKind::Tray, monitor, 1.0);
        assert_eq!(shot.right, monitor.right - geometry::SIDE_GAP as i32);
        assert_eq!(shot.left, monitor.right - geometry::SIDE_GAP as i32 - TRAY_CAPTURE_WIDTH_DIP as i32);
        assert_eq!(shot.height(), geometry::DOCK_HEIGHT as i32);
    }
}