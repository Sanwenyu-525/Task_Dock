//! 人物长文本保留段落；姓名、别名等单行字段继续使用原校验。
use super::*;

pub(super) fn normalize_newlines(value: &str) -> String {
    value.replace("\r\n", "\n").replace('\r', "\n")
}

pub(super) fn validate_character_text(value: &str, field: &str) -> AppResult<String> {
    let normalized = normalize_newlines(value);
    let value = normalized.trim();
    if value.chars().count() > MAX_LONG_TEXT_CHARS {
        return Err(AppError::Validation(format!(
            "{field}超过 {MAX_LONG_TEXT_CHARS} 字符"
        )));
    }
    if value
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err(AppError::Validation(format!("{field}含非法控制字符")));
    }
    Ok(value.to_string())
}
