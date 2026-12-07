//! textarea 使用 LF 和 UTF-16 半开区间；禁止把 surrogate 中间位置猜成合法边界。
use super::*;

pub(super) fn normalize_newlines(value: &str) -> String {
    value.replace("\r\n", "\n").replace('\r', "\n")
}

fn utf16_byte_offset(value: &str, target: u32) -> Option<usize> {
    let mut units = 0;
    for (byte, ch) in value.char_indices() {
        if units == target {
            return Some(byte);
        }
        units += ch.len_utf16() as u32;
        if units > target {
            return None;
        }
    }
    (units == target).then_some(value.len())
}

pub(super) fn validate_anchor(
    stored_content: &str,
    mut anchor: ChapterResearchAnchor,
) -> AppResult<ChapterResearchAnchor> {
    anchor.text = normalize_newlines(&anchor.text);
    if anchor.start >= anchor.end
        || anchor.text.is_empty()
        || anchor.text.chars().count() > MAX_ANCHOR_CHARS
    {
        return Err(AppError::Validation(
            "正文锚点为空、范围非法或超过 20000 字符".into(),
        ));
    }
    let content = normalize_newlines(stored_content);
    let start = utf16_byte_offset(&content, anchor.start)
        .ok_or_else(|| AppError::Validation("正文锚点起点越界或落在代理对中间".into()))?;
    let end = utf16_byte_offset(&content, anchor.end)
        .ok_or_else(|| AppError::Validation("正文锚点终点越界或落在代理对中间".into()))?;
    if content.get(start..end) != Some(anchor.text.as_str()) {
        return Err(AppError::Conflict(
            "正文锚点与已保存正文不一致，请重新选取".into(),
        ));
    }
    Ok(anchor)
}
