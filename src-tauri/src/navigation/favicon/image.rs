//! 图标格式校验：栅格魔数、真实解码与尺寸上限、ICO 规范化、SVG 静态白名单。
//!
//! 魔数正确不等于可显示：所有栅格格式都必须真正解码，拒绝损坏文件与解压炸弹。
//! SVG 不走 `image` 解码，改用静态白名单，只允许纯图形进入 `<img>` 数据 URL。

use std::io::Cursor;

use super::MAX_ICON_DIMENSION;
/// 只接受安全的栅格图片格式，以及根部为 `<svg>` 的静态矢量图标；HTML/未知内容返回 None。
pub(super) fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 3 && &bytes[..3] == [0xFF, 0xD8, 0xFF] {
        return Some("image/jpeg");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 6 && &bytes[..4] == [0x00, 0x00, 0x01, 0x00] {
        return Some("image/x-icon");
    }
    if bytes.len() >= 2 && &bytes[..2] == b"BM" {
        return Some("image/bmp");
    }
    if looks_like_svg(bytes) {
        return Some("image/svg+xml");
    }
    None
}

/// 根元素是否为 `<svg>`（允许 BOM、`<?xml …?>` 声明与前导注释）。
///
/// 只做根元素判定，不做完整 XML 解析：SVG 的真实安全边界在 `sanitize_svg`
/// 的静态白名单里，这里只负责把「明显不是 SVG」的内容（HTML/纯文本）挡在门外。
fn looks_like_svg(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let mut rest = text.trim_start_matches('\u{feff}').trim_start();
    if rest.starts_with("<?xml") {
        let Some(end) = rest.find("?>") else {
            return false;
        };
        rest = rest[end + 2..].trim_start();
    }
    while rest.starts_with("<!--") {
        let Some(end) = rest.find("-->") else {
            return false;
        };
        rest = rest[end + 3..].trim_start();
    }
    let mut chars = rest.chars();
    let head: String = chars
        .by_ref()
        .take(4)
        .collect::<String>()
        .to_ascii_lowercase();
    if head != "<svg" {
        return false;
    }
    matches!(chars.next(), Some(c) if c.is_whitespace() || c == '>' || c == '/')
}

/// 只接受安全栅格图；魔数正确还必须真正解码：损坏文件 / 伪造头 / 解压炸弹一律拒绝。
///
/// 返回规范化后的 `(bytes, mime)`：ICO 内最大的 PNG 子图会被单独取出
/// （WebView 对 `image/x-icon` 的渲染不一致，PNG 子图更可靠）。
pub(super) fn normalize_decodable_icon(
    bytes: &[u8],
    mime: &'static str,
) -> Option<(Vec<u8>, &'static str)> {
    if mime == "image/x-icon" {
        return normalize_ico(bytes);
    }
    if mime == "image/svg+xml" {
        // SVG 不能交给 `image` 解码，改走静态白名单：通过后原样作为 data URL 交给 <img>。
        return sanitize_svg(bytes);
    }
    decode_dimensions(bytes).map(|_| (bytes.to_vec(), mime))
}

/// SVG 静态白名单：只允许「纯图形」的 SVG 进入 `<img>`，任何可执行或外部引用内容一律拒绝。
///
/// 检查项：
/// - 根元素必须是 `<svg>`（`looks_like_svg` 已做）；
/// - 拒绝 `<script>` / `<foreignObject>` / `<iframe>` / `<embed>` / `<object>` / `<applet>`
///   这类可嵌入 HTML 或脚本的元素；
/// - 拒绝 `<!DOCTYPE>` / `<!ENTITY>`，避免实体展开类攻击；
/// - 拒绝 `javascript:` / `vbscript:` / `@import` / `url(http…)`；
/// - 拒绝任何指向 `http(s)://` 或协议相对 `//` 的 `href`，以及 SVG 事件属性 `on*=`。
///
/// 通过后仍只在 `<img src="data:image/svg+xml;base64,…">` 的静态图片上下文渲染，
/// 不把 SVG 文本插入 DOM，也不允许它发起任何外部请求。
fn sanitize_svg(bytes: &[u8]) -> Option<(Vec<u8>, &'static str)> {
    let text = std::str::from_utf8(bytes).ok()?;
    if !looks_like_svg(bytes) {
        return None;
    }
    let lower = text.to_ascii_lowercase();
    const BLOCKED: &[&str] = &[
        "<!doctype",
        "<!entity",
        "<script",
        "<foreignobject",
        "<iframe",
        "<embed",
        "<object",
        "<applet",
        "<link",
        "javascript:",
        "vbscript:",
        "@import",
    ];
    if BLOCKED.iter().any(|needle| lower.contains(needle)) {
        return None;
    }
    if lower.contains("url(http") || lower.contains("url('http") || lower.contains("url(\"http") {
        return None;
    }
    if has_external_href(&lower) || has_event_attribute(&lower) {
        return None;
    }
    Some((bytes.to_vec(), "image/svg+xml"))
}

/// 是否出现指向站外/协议的 `href` 值（`xlink:href` 也包含 `href` 子串，一并覆盖）。
fn has_external_href(lower: &str) -> bool {
    let mut from = 0usize;
    while let Some(offset) = lower[from..].find("href") {
        let index = from + offset;
        if let Some(value) = lower[index + 4..].trim_start().strip_prefix('=') {
            let value = value.trim_start();
            let value = value
                .strip_prefix('"')
                .or_else(|| value.strip_prefix('\''))
                .unwrap_or(value)
                .trim_start();
            if value.starts_with("http://")
                || value.starts_with("https://")
                || value.starts_with("//")
                || value.starts_with("javascript:")
                || value.starts_with("vbscript:")
            {
                return true;
            }
        }
        from = index + 4;
    }
    false
}

/// 是否出现 SVG 事件属性（`onload=` / `onerror=` 等）。
fn has_event_attribute(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    for index in 0..bytes.len() {
        if bytes[index] != b'o' || index + 2 >= bytes.len() || bytes[index + 1] != b'n' {
            continue;
        }
        let prev_ok =
            index == 0 || bytes[index - 1].is_ascii_whitespace() || bytes[index - 1] == b'<';
        if !prev_ok {
            continue;
        }
        let mut end = index + 2;
        while end < bytes.len() && bytes[end].is_ascii_alphanumeric() {
            end += 1;
        }
        if end > index + 2 && end < bytes.len() && bytes[end] == b'=' {
            return true;
        }
    }
    false
}

fn decode_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let cursor = Cursor::new(bytes);
    let mut reader = image::ImageReader::new(cursor).with_guessed_format().ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_ICON_DIMENSION);
    limits.max_image_height = Some(MAX_ICON_DIMENSION);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let decoded = reader.decode().ok()?;
    let (width, height) = (decoded.width(), decoded.height());
    if width == 0 || height == 0 || width > MAX_ICON_DIMENSION || height > MAX_ICON_DIMENSION {
        return None;
    }
    Some((width, height))
}

/// 按面积降序选择能解码的 ICO 条目，保留 PNG 或仅含所选 DIB 的 ICO。
fn normalize_ico(bytes: &[u8]) -> Option<(Vec<u8>, &'static str)> {
    const HEADER: usize = 6;
    const ROW: usize = 16;
    if bytes.len() < HEADER || bytes[..4] != [0, 0, 1, 0] {
        return None;
    }
    let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
    let directory_end = HEADER + count * ROW;
    if count == 0 || count > 64 || directory_end > bytes.len() {
        return None;
    }
    let dimension = |value: u8| if value == 0 { 256 } else { u32::from(value) };
    let mut candidates: Vec<_> = bytes[HEADER..directory_end].chunks_exact(ROW).collect();
    candidates.sort_by_key(|row| std::cmp::Reverse(dimension(row[0]) * dimension(row[1])));
    for row in candidates {
        let size = u32::from_le_bytes(row[8..12].try_into().ok()?) as usize;
        let offset = u32::from_le_bytes(row[12..16].try_into().ok()?) as usize;
        if size == 0 || offset < directory_end {
            continue;
        }
        let Some(data) = offset
            .checked_add(size)
            .and_then(|end| bytes.get(offset..end))
        else {
            continue;
        };
        let expected = (dimension(row[0]), dimension(row[1]));
        if data.starts_with(b"\x89PNG\r\n\x1a\n") {
            if decode_dimensions(data) == Some(expected) {
                return Some((data.to_vec(), "image/png"));
            }
        } else {
            let mut icon = Vec::with_capacity(HEADER + ROW + size);
            icon.extend_from_slice(&[0, 0, 1, 0, 1, 0]);
            icon.extend_from_slice(&row[..12]);
            icon.extend_from_slice(&((HEADER + ROW) as u32).to_le_bytes());
            icon.extend_from_slice(data);
            if decode_dimensions(&icon) == Some(expected) {
                return Some((icon, "image/x-icon"));
            }
        }
    }
    None
}
