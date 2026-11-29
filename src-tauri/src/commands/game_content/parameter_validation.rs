//! 机制结构化参数的类型、单位与数值范围校验。

use crate::error::{AppError, AppResult};
use std::collections::HashSet;

use super::object_types::GameContentParameterInput;
use super::policy::{
    MAX_PARAM_KEY_CHARS, MAX_PARAM_NAME_CHARS, MAX_PARAM_NOTE_CHARS, MAX_PARAM_ROWS,
    MAX_PARAM_UNIT_CHARS, PARAM_VALUE_TYPES,
};
use super::validation::{clean_enum, clean_text};

fn clean_param_key(value: &str) -> AppResult<String> {
    let key = value.trim();
    if key.is_empty() {
        return Err(AppError::Validation("参数 key 不能为空".into()));
    }
    if key.chars().count() > MAX_PARAM_KEY_CHARS {
        return Err(AppError::Validation(format!(
            "参数 key 超过 {MAX_PARAM_KEY_CHARS} 字符上限"
        )));
    }
    let mut chars = key.chars();
    let first = chars.next().unwrap_or_default();
    if !first.is_ascii_lowercase() {
        return Err(AppError::Validation("参数 key 必须以小写字母开头".into()));
    }
    if !chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
        return Err(AppError::Validation(
            "参数 key 只允许小写字母、数字和下划线".into(),
        ));
    }
    Ok(key.to_string())
}

fn normalize_param_unit(value_type: &str, unit: Option<String>) -> AppResult<String> {
    let unit = unit.unwrap_or_default().trim().to_string();
    match value_type {
        "seconds" => match unit.as_str() {
            "s" | "sec" | "second" | "seconds" | "秒" => Ok("s".into()),
            "" => Err(AppError::Validation("秒类型参数必须填写单位 s".into())),
            other => Err(AppError::Validation(format!(
                "秒类型参数单位只允许 s，收到 {other}"
            ))),
        },
        "frames" => match unit.as_str() {
            "frame" | "frames" | "帧" => Ok("frame".into()),
            "" => Err(AppError::Validation("帧类型参数必须填写单位 frame".into())),
            other => Err(AppError::Validation(format!(
                "帧类型参数单位只允许 frame，收到 {other}"
            ))),
        },
        "percent" => match unit.as_str() {
            "%" | "百分比" => Ok("%".into()),
            "" => Err(AppError::Validation("百分比参数必须填写单位 %".into())),
            other => Err(AppError::Validation(format!(
                "百分比参数单位只允许 %，收到 {other}"
            ))),
        },
        "number" | "integer" => {
            if unit.is_empty() {
                return Err(AppError::Validation("数值参数必须填写单位".into()));
            }
            if unit.chars().count() > MAX_PARAM_UNIT_CHARS {
                return Err(AppError::Validation(format!(
                    "参数单位超过 {MAX_PARAM_UNIT_CHARS} 字符上限"
                )));
            }
            if unit.chars().any(|c| c.is_control()) {
                return Err(AppError::Validation("参数单位包含非法控制字符".into()));
            }
            Ok(unit)
        }
        "boolean" | "text" => {
            if !unit.is_empty() {
                return Err(AppError::Validation("布尔或文本参数不能填写单位".into()));
            }
            Ok(String::new())
        }
        _ => unreachable!("value_type 已由 clean_enum 校验"),
    }
}

fn parse_param_f64(value: &str, field: &str) -> AppResult<f64> {
    let raw = value.trim();
    if raw.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    let parsed = raw
        .parse::<f64>()
        .map_err(|_| AppError::Validation(format!("{field}必须是数字: {raw}")))?;
    if !parsed.is_finite() {
        return Err(AppError::Validation(format!("{field}必须是有限数字")));
    }
    Ok(parsed)
}

fn parse_param_i64(value: &str, field: &str) -> AppResult<i64> {
    let raw = value.trim();
    if raw.is_empty() {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    raw.parse::<i64>()
        .map_err(|_| AppError::Validation(format!("{field}必须是整数: {raw}")))
}

fn validate_param_range(
    value_type: &str,
    default_value: &str,
    min_value: &str,
    max_value: &str,
) -> AppResult<()> {
    match value_type {
        "number" | "seconds" | "percent" => {
            let default = parse_param_f64(default_value, "默认值")?;
            let min = if min_value.trim().is_empty() {
                None
            } else {
                Some(parse_param_f64(min_value, "最小值")?)
            };
            let max = if max_value.trim().is_empty() {
                None
            } else {
                Some(parse_param_f64(max_value, "最大值")?)
            };
            if value_type == "seconds" && (default < 0.0 || min.is_some_and(|v| v < 0.0)) {
                return Err(AppError::Validation("秒类型参数不能为负数".into()));
            }
            if value_type == "percent"
                && (default < 0.0
                    || default > 100.0
                    || min.is_some_and(|v| v < 0.0)
                    || max.is_some_and(|v| v > 100.0))
            {
                return Err(AppError::Validation("百分比参数必须在 0–100 范围内".into()));
            }
            if let (Some(min), Some(max)) = (min, max) {
                if min > max {
                    return Err(AppError::Validation("参数最小值不能大于最大值".into()));
                }
            }
            if min.is_some_and(|v| default < v) || max.is_some_and(|v| default > v) {
                return Err(AppError::Validation("参数默认值不在合法范围内".into()));
            }
        }
        "integer" | "frames" => {
            let default = parse_param_i64(default_value, "默认值")?;
            let min = if min_value.trim().is_empty() {
                None
            } else {
                Some(parse_param_i64(min_value, "最小值")?)
            };
            let max = if max_value.trim().is_empty() {
                None
            } else {
                Some(parse_param_i64(max_value, "最大值")?)
            };
            if value_type == "frames" && (default < 0 || min.is_some_and(|v| v < 0)) {
                return Err(AppError::Validation("帧类型参数不能为负数".into()));
            }
            if let (Some(min), Some(max)) = (min, max) {
                if min > max {
                    return Err(AppError::Validation("参数最小值不能大于最大值".into()));
                }
            }
            if min.is_some_and(|v| default < v) || max.is_some_and(|v| default > v) {
                return Err(AppError::Validation("参数默认值不在合法范围内".into()));
            }
        }
        "boolean" => {
            if !matches!(default_value.trim(), "true" | "false") {
                return Err(AppError::Validation(
                    "布尔参数默认值只能是 true 或 false".into(),
                ));
            }
            if !min_value.trim().is_empty() || !max_value.trim().is_empty() {
                return Err(AppError::Validation(
                    "布尔参数不能设置最小值或最大值".into(),
                ));
            }
        }
        "text" => {
            if default_value.trim().is_empty() {
                return Err(AppError::Validation("文本参数默认值不能为空".into()));
            }
            if !min_value.trim().is_empty() || !max_value.trim().is_empty() {
                return Err(AppError::Validation(
                    "文本参数不能设置最小值或最大值".into(),
                ));
            }
        }
        _ => unreachable!("value_type 已由 clean_enum 校验"),
    }
    Ok(())
}

#[derive(Clone, Debug)]
pub(super) struct CleanParameter {
    pub(super) key: String,
    pub(super) display_name: String,
    pub(super) value_type: String,
    pub(super) unit: String,
    pub(super) default_value: String,
    pub(super) min_value: String,
    pub(super) max_value: String,
    pub(super) formula: String,
    pub(super) design_reason: String,
    pub(super) verification_criteria: String,
    pub(super) sort_order: i64,
}

pub(super) fn clean_parameter_rows(
    object_type: &str,
    rows: &[GameContentParameterInput],
) -> AppResult<Vec<CleanParameter>> {
    if rows.len() > MAX_PARAM_ROWS {
        return Err(AppError::Validation(format!(
            "参数行数超过 {MAX_PARAM_ROWS} 上限"
        )));
    }
    if object_type != "mechanic" && !rows.is_empty() {
        return Err(AppError::Validation(
            "只有机制对象可以提交结构化参数".into(),
        ));
    }
    let mut seen = HashSet::new();
    let mut cleaned = Vec::with_capacity(rows.len());
    for (index, row) in rows.iter().enumerate() {
        let key = clean_param_key(&row.key)?;
        if !seen.insert(key.clone()) {
            return Err(AppError::Validation(format!("参数 key 重复: {key}")));
        }
        let display_name = clean_text(
            Some(row.display_name.clone()),
            "参数显示名",
            MAX_PARAM_NAME_CHARS,
            true,
        )?;
        let value_type = clean_enum(&row.value_type, "参数类型", PARAM_VALUE_TYPES)?;
        let unit = normalize_param_unit(&value_type, row.unit.clone())?;
        let default_value = row.default_value.trim().to_string();
        let min_value = row.min_value.clone().unwrap_or_default().trim().to_string();
        let max_value = row.max_value.clone().unwrap_or_default().trim().to_string();
        validate_param_range(&value_type, &default_value, &min_value, &max_value)?;
        let formula = clean_text(row.formula.clone(), "参数公式", MAX_PARAM_NOTE_CHARS, false)?;
        let design_reason = clean_text(
            row.design_reason.clone(),
            "参数设计理由",
            MAX_PARAM_NOTE_CHARS,
            false,
        )?;
        let verification_criteria = clean_text(
            row.verification_criteria.clone(),
            "参数验证标准",
            MAX_PARAM_NOTE_CHARS,
            false,
        )?;
        cleaned.push(CleanParameter {
            key,
            display_name,
            value_type,
            unit,
            default_value,
            min_value,
            max_value,
            formula,
            design_reason,
            verification_criteria,
            sort_order: row.sort_order.unwrap_or(index as i64),
        });
    }
    Ok(cleaned)
}
