//! 文本、枚举、状态与标识符输入校验。

use crate::error::{AppError, AppResult};

use super::policy::MAX_SLUG_CHARS;

// ── 校验工具 ────────────────────────────────────────────────────────────

pub(super) fn clean_text(
    value: Option<String>,
    field: &str,
    max: usize,
    required: bool,
) -> AppResult<String> {
    let value = value.unwrap_or_default().trim().to_string();
    if required && value.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max {
        return Err(AppError::Validation(format!("{field}超过 {max} 字符上限")));
    }
    Ok(value)
}

pub(super) fn clean_enum(value: &str, field: &str, allowed: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if !allowed.contains(&value) {
        return Err(AppError::Validation(format!("{field}取值非法: {value}")));
    }
    Ok(value.to_string())
}

pub(super) fn resolve_status(
    input: Option<String>,
    current: Option<&str>,
    field: &str,
    allowed: &[&str],
    default: &str,
) -> AppResult<String> {
    match input {
        Some(value) if !value.trim().is_empty() => clean_enum(&value, field, allowed),
        _ => Ok(current.unwrap_or(default).to_string()),
    }
}

pub(super) fn clean_slug(value: Option<String>) -> AppResult<String> {
    let value = value.unwrap_or_default().trim().to_string();
    if value.is_empty() {
        return Ok(value);
    }
    if value.chars().count() > MAX_SLUG_CHARS {
        return Err(AppError::Validation(format!(
            "定位名超过 {MAX_SLUG_CHARS} 字符上限"
        )));
    }
    if !value
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err(AppError::Validation(
            "定位名只允许小写字母、数字、连字符和下划线".into(),
        ));
    }
    Ok(value)
}

pub(super) fn optional_id(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}
