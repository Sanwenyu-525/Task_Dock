//! 条目载荷读取与目标校验。

use super::*;

pub fn payload_for_item(db: &Db, root: &Path, item: &ClipboardItem) -> AppResult<ClipboardPayload> {
    use super::resolve::{self, ResolvePolicy, ResolvedContent};

    let resolved = resolve::resolve_item(db, root, item, ResolvePolicy::PASTE_ITEM)
        .map_err(|issue| issue.to_app_error())?;
    let content = resolved
        .content
        .ok_or_else(|| AppError::NotFound("内容为空，无法粘贴".into()))?;

    match content {
        ResolvedContent::Image {
            bytes,
            width,
            height,
            ..
        } => Ok(ClipboardPayload::Image {
            png: bytes.to_vec(),
            rgba: None,
            width,
            height,
        }),
        ResolvedContent::Files { paths, .. } => {
            let paths: Vec<String> = paths
                .into_iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            if paths.is_empty() {
                return Err(AppError::NotFound("原文件已不存在".into()));
            }
            Ok(ClipboardPayload::Files { paths })
        }
        ResolvedContent::Html { html, text, .. } => {
            if html.trim().is_empty() {
                // 富文本因单条/整组预算被解析层降级为空 HTML 时，
                // 自动粘贴仍应按文本兜底，而不是让整项失败。
                if text.trim().is_empty() {
                    return Err(AppError::NotFound("富文本内容为空".into()));
                }
                return Ok(ClipboardPayload::Text { text, html: None });
            }
            let text = if text.trim().is_empty() {
                engine::html_to_text(&html)
            } else {
                text
            };
            Ok(ClipboardPayload::Text {
                text,
                html: Some(html),
            })
        }
        ResolvedContent::Url { text, .. } | ResolvedContent::Text { text } => {
            if text.trim().is_empty() {
                return Err(AppError::NotFound("文本内容为空".into()));
            }
            Ok(ClipboardPayload::Text { text, html: None })
        }
    }
}

/// HWND 会被系统复用：聚焦/按键前必须确认窗口仍属于启动时校验过的进程。
pub(crate) fn ensure_target_pid(actual: Option<u32>, expected: u32) -> AppResult<()> {
    match actual {
        Some(pid) if pid == expected => Ok(()),
        _ => Err(AppError::Validation(
            "目标窗口已关闭或已被其他窗口复用，已停止发送".into(),
        )),
    }
}

/// 按键前的最终门：仍是同一进程且仍在前台（写入期间焦点可能被抢走）。
pub(crate) fn ensure_send_target(
    actual_pid: Option<u32>,
    expected_pid: u32,
    foreground: bool,
) -> AppResult<()> {
    ensure_target_pid(actual_pid, expected_pid)?;
    if !foreground {
        return Err(AppError::Validation(
            "目标窗口已失去焦点，按键未发送".into(),
        ));
    }
    Ok(())
}

pub(crate) fn focus_target(hwnd: isize, pid: u32, cancel: &AtomicBool) -> AppResult<()> {
    ensure_target_pid(platform::window_pid(hwnd), pid)?;
    let mut last_reason: Option<String> = None;
    for attempt in 0..3 {
        if canceled(cancel) {
            return Err(AppError::Validation("已取消".into()));
        }
        // 复用导航的聚焦实现：内部已校验句柄有效、恢复最小化、置前并核实前台。
        // 失败原因必须保留，不能统一吞成「切换失败」。
        match crate::navigation::window_manager::focus_window(hwnd) {
            Ok(_) => {}
            Err(e) => last_reason = Some(e.reason_cn().to_string()),
        }
        for _ in 0..10 {
            ensure_target_pid(platform::window_pid(hwnd), pid)?;
            if platform::is_foreground(hwnd) {
                return Ok(());
            }
            if canceled(cancel) {
                return Err(AppError::Validation("已取消".into()));
            }
            std::thread::sleep(Duration::from_millis(60));
        }
        if attempt < 2 {
            std::thread::sleep(Duration::from_millis(150));
        }
    }
    Err(AppError::Validation(match last_reason {
        Some(reason) => format!("无法将目标窗口切换到前台：{reason}"),
        None => "无法将目标窗口切换到前台（可能被系统焦点保护拦截）".into(),
    }))
}
