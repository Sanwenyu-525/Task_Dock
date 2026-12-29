//! 三岛磨砂背景快照：启用壳层时、显示岛屿之前抓取主屏底部三块区域的真实画面，
//! 保存为 PNG；前端在各岛屿内铺开 + CSS 模糊/饱和滤镜，得到「真实壁纸被磨砂」的玻璃效果。
//!
//! 不依赖未公开的窗口模糊 API，也不产生 DWM 亚克力把圆角窗口填成矩形的副作用；
//! 快照只在启用时抓一次（此时任务栏与岛屿均未显示），禁用时清除。

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use sha2::{Digest, Sha256};

use tauri::AppHandle;

use super::geometry::{self, RectPx};
use super::native;

const DOCK_FILE: &str = "desktop-shell-backdrop.png";
const WEATHER_FILE: &str = "desktop-shell-backdrop-weather.png";
const TRAY_FILE: &str = "desktop-shell-backdrop-tray.png";
/// Dock 快照宽度（DIP）：覆盖 Dock 胶囊可能的最大宽度并向两侧留余量。
pub const CAPTURE_WIDTH_DIP: f64 = 1200.0;
/// 无本次已保存真实快照或非居中时，仅保留旧保守容量。
pub const LEGACY_CAPTURE_WIDTH_DIP: f64 = 800.0;

#[derive(Debug, Clone, Copy, PartialEq)]
struct DockCaptureReceipt {
    monitor: RectPx, scale: f64, rect: RectPx,
    png_len: usize, png_sha256: [u8; 32],
}
static DOCK_CAPTURE_RECEIPT: Mutex<Option<DockCaptureReceipt>> = Mutex::new(None);
fn dock_capture_receipt() -> MutexGuard<'static, Option<DockCaptureReceipt>> {
    DOCK_CAPTURE_RECEIPT.lock().unwrap_or_else(|p| p.into_inner())
}

fn png_is_valid_for_rect(bytes: &[u8], rect: RectPx) -> bool {
    if rect.width() <= 0 || rect.height() <= 0 { return false; }
    let decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    let Ok(mut reader) = decoder.read_info() else { return false; };
    let info = reader.info();
    if info.width != rect.width() as u32 || info.height != rect.height() as u32
        || info.color_type != png::ColorType::Rgba || info.bit_depth != png::BitDepth::Eight { return false; }
    let Some(expected) = (rect.width() as usize).checked_mul(rect.height() as usize).and_then(|n| n.checked_mul(4)) else { return false; };
    if reader.output_buffer_size() != Some(expected) { return false; }
    // 只在抓取后验证一次完整原始帧；不能把仅有IHDR的损坏文件当已成功采样。
    reader.next_frame(&mut vec![0; expected]).is_ok()
}

fn png_digest(bytes: &[u8]) -> [u8; 32] { Sha256::digest(bytes).into() }

impl DockCaptureReceipt {
    fn from_capture(monitor: RectPx, scale: f64, rect: RectPx, bytes: &[u8]) -> Option<Self> {
        if !scale.is_finite() || scale <= 0.0 || rect != capture_rect(BackdropKind::Dock, monitor, scale)
            || rect.left < monitor.left || rect.top < monitor.top || rect.right > monitor.right || rect.bottom > monitor.bottom
            || !png_is_valid_for_rect(bytes, rect) { return None; }
        Some(Self { monitor, scale, rect, png_len: bytes.len(), png_sha256: png_digest(bytes) })
    }
    fn matches(&self, monitor: RectPx, scale: f64) -> bool {
        self.monitor == monitor && self.scale == scale
    }
    fn matches_bytes(&self, bytes: &[u8]) -> bool {
        self.png_len == bytes.len() && self.png_sha256 == png_digest(bytes)
    }
}

fn capture_width_limit_css(receipt: Option<DockCaptureReceipt>, monitor: RectPx, scale: f64, position: geometry::DockPosition) -> f64 {
    if position != geometry::DockPosition::Center { return LEGACY_CAPTURE_WIDTH_DIP; }
    receipt.filter(|r| r.matches(monitor, scale)).map(|r| {
        (r.rect.width() as f64 / scale).floor().min(CAPTURE_WIDTH_DIP)
    }).unwrap_or(LEGACY_CAPTURE_WIDTH_DIP)
}

/// 只使用本次成功保存、与真实主屏/DPI相符的快照收据提升容量。未拿到收据不扩大。
pub(super) fn dock_width_limit_css(monitor: RectPx, scale: f64, position: geometry::DockPosition) -> f64 {
    capture_width_limit_css(*dock_capture_receipt(), monitor, scale, position)
}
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
            // 真正扩大居中采样，不越过主屏；极窄/小屏安全夹取，不抓邻屏。
            let width = geometry::scale_px(CAPTURE_WIDTH_DIP, scale).min(monitor.width().max(0));
            let gap = geometry::scale_px(geometry::DOCK_BOTTOM_GAP, scale).min(monitor.height().max(0));
            let bottom = monitor.bottom - gap;
            let height = geometry::scale_px(geometry::DOCK_HEIGHT, scale).min((bottom - monitor.top).max(0));
            let center_x = monitor.left + monitor.width() / 2;
            let left = center_x - width / 2;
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
    // 扩宽收据与该文件的生命周期串行；本次失败/清理时不得沿用旧宽度。
    let mut dock_receipt = (kind == BackdropKind::Dock).then(dock_capture_receipt);
    if let Some(guard) = dock_receipt.as_mut() { **guard = None; }
    let rect = capture_rect(kind, monitor, scale);
    match native::capture_region_png(rect) {
        Ok(bytes) => {
            let path = capture_path(app, kind);
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let verified = if kind == BackdropKind::Dock {
                let Some(receipt) = DockCaptureReceipt::from_capture(monitor, scale, rect, &bytes) else {
                    tracing::warn!("Dock 快照与实际采样矩形不符，退回保守容量");
                    return;
                };
                Some(receipt)
            } else { None };
            if let Err(error) = std::fs::write(&path, bytes) {
                tracing::warn!("保存桌面壳层背景快照（{kind:?}）失败: {error}");
            } else if let Some(guard) = dock_receipt.as_mut() {
                **guard = verified;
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
    let mut receipt = dock_capture_receipt();
    *receipt = None;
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
    let bytes = if kind == BackdropKind::Dock {
        let (monitor, scale) = super::windows::primary_monitor_info(app)?;
        let guard = dock_capture_receipt();
        let receipt = guard.as_ref().filter(|r| r.matches(monitor, scale))?;
        let bytes = std::fs::read(capture_path(app, kind)).ok()?;
        if !receipt.matches_bytes(&bytes) { return None; }
        bytes
    } else { std::fs::read(capture_path(app, kind)).ok()? };
    use base64::Engine as _;
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.write_header().unwrap().write_image_data(&vec![98; (width*height*4) as usize]).unwrap();
        }
        bytes
    }

    #[test]
    fn dock_capture_widens_real_physical_strip_and_clamps_small_or_negative_monitors() {
        let main = RectPx { left: 0, top: 0, right: 2048, bottom: 1152 };
        let shot = capture_rect(BackdropKind::Dock, main, 1.0);
        assert_eq!(shot.width(), 1200);
        assert_eq!(shot.height(), 56);
        assert_eq!((shot.left + shot.right)/2, 1024);
        let small = RectPx { left: -960, top: -20, right: 0, bottom: 700 };
        let shot = capture_rect(BackdropKind::Dock, small, 1.25);
        assert_eq!((shot.left, shot.right), (-960, 0));
        assert_eq!(shot.height(), 70);
        assert!(shot.top >= small.top && shot.bottom <= small.bottom);
        let small_receipt = DockCaptureReceipt::from_capture(small,1.25,shot,&fixture_png(960,70)).unwrap();
        assert_eq!(capture_width_limit_css(Some(small_receipt),small,1.25,geometry::DockPosition::Center),768.);
    }

    #[test]
    fn dock_capture_receipt_requires_png_dimensions_and_corresponding_monitor_scale() {
        let main = RectPx { left: -2048, top: 0, right: 0, bottom: 1152 };
        let scale = 1.25;
        let shot = capture_rect(BackdropKind::Dock, main, scale);
        let data = fixture_png(1500,70);
        let receipt = DockCaptureReceipt::from_capture(main,scale,shot,&data).unwrap();
        assert_eq!(capture_width_limit_css(Some(receipt),main,scale,geometry::DockPosition::Center),1200.);
        assert_eq!(capture_width_limit_css(Some(receipt),main,scale,geometry::DockPosition::Left),800.);
        assert_eq!(capture_width_limit_css(Some(receipt),main,scale,geometry::DockPosition::Right),800.);
        assert_eq!(capture_width_limit_css(None,main,scale,geometry::DockPosition::Center),800.);
        assert_eq!(capture_width_limit_css(Some(receipt),main,1.0,geometry::DockPosition::Center),800.);
        let moved = RectPx { left: 0, top: 0, right: 2048, bottom: 1152 };
        assert_eq!(capture_width_limit_css(Some(receipt),moved,scale,geometry::DockPosition::Center),800.);
        assert!(DockCaptureReceipt::from_capture(main,scale,shot,&fixture_png(1000,70)).is_none());
        assert!(DockCaptureReceipt::from_capture(main,scale,shot,b"not a png").is_none());
        assert!(DockCaptureReceipt::from_capture(main,scale,shot,&data[..data.len()/2]).is_none());
        assert!(receipt.matches_bytes(&data));
        let mut modified = data.clone(); *modified.last_mut().unwrap() ^= 1;
        assert!(!receipt.matches_bytes(&modified));
    }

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