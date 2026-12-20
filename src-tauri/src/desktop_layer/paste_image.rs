//! 桌面层图片粘贴：读取系统剪贴板的图片载荷并保存为桌面上的新 PNG 文件。
//!
//! 边界：只读剪贴板、不入采集历史；只排他创建新文件（同名自动加序号），绝不覆盖
//! 桌面已有文件。文件剪贴板优先，剪贴板同时含文件与图片时不按图片处理。

use std::path::Path;

use chrono::{DateTime, Local};
use serde::Serialize;

use crate::clipboard::platform::{read_clipboard, ClipboardRead};
use crate::error::{AppError, AppResult};

const MAX_NAME_ATTEMPTS: u32 = 999;
const NAME_PREFIX: &str = "截图";

/// 剪贴板图片元数据（供空白菜单判断是否显示「粘贴图片」）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ClipboardImageInfo {
    pub width: u32,
    pub height: u32,
}

/// 图片粘贴结果；前端按 `status` 映射文案，不解析错误字符串。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ClipboardImagePaste {
    Saved {
        path: String,
        name: String,
        width: u32,
        height: u32,
    },
    NotImage,
    Empty,
    Busy,
}

/// 只读探测到的剪贴板状态（图片字节只在粘贴时保留，探测只取元数据）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipboardImageRead {
    Image {
        png: Vec<u8>,
        width: u32,
        height: u32,
    },
    NotImage,
    Empty,
    Busy,
}

impl ClipboardImageRead {
    pub fn info(&self) -> Option<ClipboardImageInfo> {
        match self {
            Self::Image { width, height, .. } => Some(ClipboardImageInfo {
                width: *width,
                height: *height,
            }),
            _ => None,
        }
    }
}

/// 将平台只读结果映射为图片粘贴语义：文件优先，其次图片；被占用与空/跳过区分。
pub fn image_read_from_clipboard(read: ClipboardRead) -> ClipboardImageRead {
    match read {
        ClipboardRead::Content { content, .. } => {
            if !content.file_paths.is_empty() {
                return ClipboardImageRead::NotImage;
            }
            match content.image {
                Some(image) if !image.png.is_empty() => ClipboardImageRead::Image {
                    png: image.png,
                    width: image.width,
                    height: image.height,
                },
                _ => ClipboardImageRead::NotImage,
            }
        }
        ClipboardRead::Empty(_) => ClipboardImageRead::Empty,
        ClipboardRead::Skip(reason) if reason.contains("占用") => ClipboardImageRead::Busy,
        ClipboardRead::Skip(_) => ClipboardImageRead::Empty,
    }
}

pub fn read_clipboard_image() -> ClipboardImageRead {
    image_read_from_clipboard(read_clipboard(true))
}

pub fn screenshot_stem(now: &DateTime<Local>) -> String {
    format!("{} {}", NAME_PREFIX, now.format("%Y-%m-%d %H%M%S"))
}

/// 首个候选为原始名，之后依次加 ` (2)`、` (3)`…；`attempt` 从 1 开始。
pub fn candidate_png_name(stem: &str, attempt: u32) -> String {
    if attempt <= 1 {
        format!("{stem}.png")
    } else {
        format!("{stem} ({attempt}).png")
    }
}

/// 把剪贴板图片写入桌面目录并返回实际落盘名；只新建文件，不覆盖已有文件。
pub fn save_png_to_desktop(
    desktop_dir: &Path,
    png: &[u8],
    width: u32,
    height: u32,
    now: &DateTime<Local>,
) -> AppResult<ClipboardImagePaste> {
    save_png_with_limit(desktop_dir, png, width, height, now, MAX_NAME_ATTEMPTS)
}

fn save_png_with_limit(
    desktop_dir: &Path,
    png: &[u8],
    width: u32,
    height: u32,
    now: &DateTime<Local>,
    max_attempts: u32,
) -> AppResult<ClipboardImagePaste> {
    if png.is_empty() {
        return Err(AppError::Validation("剪贴板图片为空，无法粘贴".into()));
    }
    if !desktop_dir.is_dir() {
        return Err(AppError::NotFound(format!(
            "桌面目录不存在或不可用：{}",
            desktop_dir.display()
        )));
    }
    let stem = screenshot_stem(now);
    let limit = max_attempts.max(1);
    for attempt in 1..=limit {
        let name = candidate_png_name(&stem, attempt);
        let target = desktop_dir.join(&name);
        match crate::clipboard::export::save_png_bytes(&target, png, false) {
            Ok(_) => {
                return Ok(ClipboardImagePaste::Saved {
                    path: target.to_string_lossy().into_owned(),
                    name,
                    width,
                    height,
                });
            }
            Err(AppError::Conflict(_)) => continue,
            Err(err) => return Err(err),
        }
    }
    Err(AppError::Conflict(format!(
        "桌面已有过多同名截图（{stem}），无法生成新文件名"
    )))
}

/// 命令入口的阻塞线程主体：读取剪贴板并按图片保存到桌面。
pub fn paste_image_to_desktop(desktop_dir: &Path) -> AppResult<ClipboardImagePaste> {
    match read_clipboard_image() {
        ClipboardImageRead::Image { png, width, height } => {
            save_png_to_desktop(desktop_dir, &png, width, height, &Local::now())
        }
        ClipboardImageRead::NotImage => Ok(ClipboardImagePaste::NotImage),
        ClipboardImageRead::Empty => Ok(ClipboardImagePaste::Empty),
        ClipboardImageRead::Busy => Ok(ClipboardImagePaste::Busy),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use crate::clipboard::{CapturedContent, CapturedImage};

    struct TempDir {
        path: std::path::PathBuf,
    }

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "task-dock-paste-image-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::create_dir_all(&path).expect("创建测试临时目录");
            Self { path }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    fn fixed_time() -> DateTime<Local> {
        Local
            .with_ymd_and_hms(2026, 12, 20, 16, 45, 1)
            .single()
            .expect("固定本地时间")
    }

    fn read_with(image: Option<CapturedImage>, files: Vec<String>) -> ClipboardRead {
        ClipboardRead::Content {
            sequence: 7,
            content: Box::new(CapturedContent {
                kind: "image".into(),
                text: String::new(),
                html: String::new(),
                preview: String::new(),
                file_paths: files,
                image,
                source_app: "test".into(),
                source_title: String::new(),
                source_kind: "unknown".into(),
                byte_size: 1,
            }),
        }
    }

    fn sample_image() -> CapturedImage {
        CapturedImage {
            png: b"png-bytes".to_vec(),
            width: 800,
            height: 600,
            rgba: Vec::new(),
        }
    }

    #[test]
    fn image_read_maps_clipboard_states_and_prefers_files() {
        let read = read_with(Some(sample_image()), Vec::new());
        let mapped = image_read_from_clipboard(read);
        assert_eq!(
            mapped.info(),
            Some(ClipboardImageInfo {
                width: 800,
                height: 600
            })
        );
        assert!(matches!(
            mapped,
            ClipboardImageRead::Image { ref png, .. } if png == b"png-bytes"
        ));

        let with_files = read_with(Some(sample_image()), vec!["C:\\a.txt".into()]);
        assert_eq!(image_read_from_clipboard(with_files), ClipboardImageRead::NotImage);

        let text_only = read_with(None, Vec::new());
        assert_eq!(image_read_from_clipboard(text_only), ClipboardImageRead::NotImage);

        assert_eq!(
            image_read_from_clipboard(ClipboardRead::Empty("empty")),
            ClipboardImageRead::Empty
        );
        assert_eq!(
            image_read_from_clipboard(ClipboardRead::Skip("剪贴板被其他程序占用")),
            ClipboardImageRead::Busy
        );
        assert_eq!(
            image_read_from_clipboard(ClipboardRead::Skip("文本超过采集上限")),
            ClipboardImageRead::Empty
        );
    }

    #[test]
    fn candidate_names_start_with_plain_stem_then_numbered_suffix() {
        let stem = screenshot_stem(&fixed_time());
        assert_eq!(stem, "截图 2026-12-20 164501");
        assert_eq!(candidate_png_name(&stem, 1), "截图 2026-12-20 164501.png");
        assert_eq!(candidate_png_name(&stem, 2), "截图 2026-12-20 164501 (2).png");
        assert_eq!(candidate_png_name(&stem, 3), "截图 2026-12-20 164501 (3).png");
    }

    #[test]
    fn save_png_skips_existing_names_and_never_overwrites() {
        let dir = TempDir::new();
        let now = fixed_time();
        let first = dir.path.join("截图 2026-12-20 164501.png");
        let second = dir.path.join("截图 2026-12-20 164501 (2).png");
        std::fs::write(&first, b"old-1").unwrap();
        std::fs::write(&second, b"old-2").unwrap();
        let first_mtime = std::fs::metadata(&first).unwrap().modified().unwrap();
        let second_mtime = std::fs::metadata(&second).unwrap().modified().unwrap();

        let result = save_png_to_desktop(&dir.path, b"new-png", 800, 600, &now).unwrap();
        let expected_name = "截图 2026-12-20 164501 (3).png";
        match &result {
            ClipboardImagePaste::Saved {
                path,
                name,
                width,
                height,
            } => {
                assert_eq!(name, expected_name);
                assert_eq!(width, &800);
                assert_eq!(height, &600);
                assert_eq!(Path::new(path), dir.path.join(expected_name));
                assert_eq!(std::fs::read(path).unwrap(), b"new-png");
            }
            other => panic!("应保存成功，实际 {other:?}"),
        }
        assert_eq!(std::fs::read(&first).unwrap(), b"old-1");
        assert_eq!(std::fs::read(&second).unwrap(), b"old-2");
        assert_eq!(std::fs::metadata(&first).unwrap().modified().unwrap(), first_mtime);
        assert_eq!(std::fs::metadata(&second).unwrap().modified().unwrap(), second_mtime);
    }

    #[test]
    fn save_png_rejects_empty_bytes_missing_dir_and_name_exhaustion() {
        let dir = TempDir::new();
        let now = fixed_time();
        assert!(matches!(
            save_png_to_desktop(&dir.path, b"", 1, 1, &now),
            Err(AppError::Validation(_))
        ));
        let missing = dir.path.join("missing");
        assert!(matches!(
            save_png_to_desktop(&missing, b"data", 1, 1, &now),
            Err(AppError::NotFound(_))
        ));

        std::fs::write(dir.path.join("截图 2026-12-20 164501.png"), b"a").unwrap();
        std::fs::write(dir.path.join("截图 2026-12-20 164501 (2).png"), b"b").unwrap();
        let exhausted = save_png_with_limit(&dir.path, b"new", 2, 3, &now, 2);
        assert!(matches!(exhausted, Err(AppError::Conflict(_))));
        assert_eq!(
            std::fs::read(dir.path.join("截图 2026-12-20 164501.png")).unwrap(),
            b"a"
        );
    }
}