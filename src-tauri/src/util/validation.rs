//! 文本校验。
//!
//! 仓里 `validate_text` 名义上有十几份，但按行为只分四族，本模块只收「同一份实现被
//! 原样复制多遍」的两族（其余两族见文末「不并入」）：
//!
//! - [`validate_text`]：trim + 非空 + 字符上限 + **控制字符检查**，6 处字符级相同
//!   （`project_workspace`、`comic_workspace`、`game_workspace`、`general_workspace`、
//!   `novel_workspace::gate`、`novel_story_planning`）；
//! - [`validate_text_len`]：同样 trim + 非空 + 字符上限，但**不查控制字符**，
//!   文案是「{field}不能超过 {max} 个字符」，2 处相同
//!   （`novel_continuity`、`novel_timeline_scene`），用于允许换行的长文本。
//!
//! 两族的差别是真实口径差别，不是历史遗留：并入 [`validate_text`] 会让带换行的
//! 长文本（连续性说明、时间线描述）被判「含非法控制字符」，同时也改了前端可见文案。
//!
//! 不并入的另外两族：`collab::util::validate_text`（参数名 `required`、文案不同）、
//! `commands::life::validate_text`（不 trim、返回 `AppResult<()>`），合并都会改行为。

use crate::error::{AppError, AppResult};

/// 单行文本：trim 后校验非空、字符上限与控制字符。
///
/// 文案与原先 6 份副本逐字一致（「{field}不能为空」/「{field}超过 {max} 字符」/
/// 「{field}含非法控制字符」），前端展示不变。
pub fn validate_text(
    value: &str,
    field: &str,
    max_chars: usize,
    allow_empty: bool,
) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() && !allow_empty {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{field}超过 {max_chars} 字符"
        )));
    }
    if value.chars().any(|c| c.is_control()) {
        return Err(AppError::Validation(format!("{field}含非法控制字符")));
    }
    Ok(value.to_string())
}

/// 长文本：trim 后校验非空与字符上限，**不查控制字符**（换行、制表符可用）。
///
/// 文案与原先 2 份副本逐字一致（「{field}不能超过 {max} 个字符」）。
pub fn validate_text_len(
    value: &str,
    field: &str,
    max_chars: usize,
    allow_empty: bool,
) -> AppResult<String> {
    let value = value.trim();
    if value.is_empty() && !allow_empty {
        return Err(AppError::Validation(format!("{field}不能为空")));
    }
    if value.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{field}不能超过 {max_chars} 个字符"
        )));
    }
    Ok(value.to_string())
}

/// 枚举取值：trim 后必须命中 `allowed`，否则报错并说清「允许什么、收到什么」。
///
/// 文案取全仓既有多数派（`commands/settings.rs`、`dev_workbench` 里同名检查也是这一句）：
/// `"{field} 只允许 a | b 之一，收到 \"x\""`。原先另外三种文案（「{field}必须是 a / b 之一」、
/// 「{field}取值非法」、「{field} 非法：x（允许 a/b）」）信息量更少且各自为政，统一时收敛到这一句。
pub fn validate_enum(value: &str, field: &str, allowed: &[&str]) -> AppResult<String> {
    let value = value.trim();
    if allowed.contains(&value) {
        return Ok(value.to_string());
    }
    let allowed_text = allowed.join(" | ");
    Err(AppError::Validation(format!(
        "{field} 只允许 {allowed_text} 之一，收到 {value:?}"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(result: AppResult<String>) -> String {
        match result {
            Ok(value) => panic!("期望校验失败，实际通过：{value}"),
            Err(err) => err.to_string(),
        }
    }

    #[test]
    fn validate_text_trims_and_rejects_empty() {
        assert_eq!(
            validate_text("  标题  ", "名称", 10, false).unwrap(),
            "标题"
        );
        // 首个失败分支决定文案：空优先于长度。
        let empty = message(validate_text("   ", "名称", 10, false));
        assert!(empty.contains("名称不能为空"), "实际：{empty}");
        assert_eq!(
            validate_text("", "名称", 10, true).unwrap(),
            "",
            "allow_empty 时允许空串"
        );
    }

    #[test]
    fn validate_text_counts_chars_not_bytes() {
        // 5 个汉字 = 15 字节，字符口径下不应触发上限。
        assert!(validate_text("天地玄黄宇", "名称", 5, false).is_ok());
        let over = message(validate_text("天地玄黄宇宙", "名称", 5, false));
        assert!(over.contains("超过 5 字符"), "实际：{over}");
    }

    #[test]
    fn validate_text_rejects_control_chars_but_allows_newline_only_in_len_variant() {
        let control = message(validate_text("第一行\n第二行", "说明", 100, false));
        assert!(control.contains("含非法控制字符"), "实际：{control}");

        // 长度族放行换行，只查长度。
        assert_eq!(
            validate_text_len("第一行\n第二行", "说明", 100, false).unwrap(),
            "第一行\n第二行"
        );
        let over = message(validate_text_len("abcd", "说明", 3, false));
        assert!(over.contains("不能超过 3 个字符"), "实际：{over}");
    }

    #[test]
    fn validate_enum_trims_and_quotes_received_value() {
        assert_eq!(
            validate_enum("  draft ", "状态", &["draft", "published"]).unwrap(),
            "draft"
        );
        let err = message(validate_enum("unknown", "状态", &["draft", "published"]));
        assert!(
            err.contains("状态 只允许 draft | published 之一"),
            "实际：{err}"
        );
        // 收到值用 {:?} 引号包住，便于区分空串与空白。
        assert!(err.contains("收到 \"unknown\""), "实际：{err}");

        let empty = message(validate_enum("", "状态", &["draft"]));
        assert!(empty.contains("收到 \"\""), "实际：{empty}");
    }
}
