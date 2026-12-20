//! 开始菜单搜索历史：持久化到既有 `application_settings` 表。
//!
//! 只保存用户主动打开结果时的搜索词：规范化空白、忽略大小写去重、最新在前、
//! 最多 8 条、单项最多 80 字符；损坏或非字符串数组按空历史处理。

use std::collections::HashSet;

use serde_json::{json, Value};

use crate::db::Db;
use crate::error::AppResult;

pub const SEARCH_HISTORY_SETTING: &str = "desktop_shell_search_history";
pub const SEARCH_HISTORY_LIMIT: usize = 8;
const KEYWORD_MAX_CHARS: usize = 80;

/// 纯函数：折叠空白并限制长度；空串返回 None。
pub fn normalize_keyword(input: &str) -> Option<String> {
    let collapsed = input.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    Some(collapsed.chars().take(KEYWORD_MAX_CHARS).collect())
}

/// 纯函数：清洗历史（规范化、去重、截断上限），保持输入顺序。
pub fn normalize_history(items: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in items {
        let Some(item) = normalize_keyword(&raw) else {
            continue;
        };
        if !seen.insert(item.to_lowercase()) {
            continue;
        }
        out.push(item);
        if out.len() >= SEARCH_HISTORY_LIMIT {
            break;
        }
    }
    out
}

/// 纯函数：把新关键词放到最前；已存在（忽略大小写）时移动到最前。
pub fn push_history(existing: Vec<String>, keyword: &str) -> Vec<String> {
    let Some(keyword) = normalize_keyword(keyword) else {
        return normalize_history(existing);
    };
    let key = keyword.to_lowercase();
    let mut next = Vec::with_capacity(SEARCH_HISTORY_LIMIT);
    next.push(keyword);
    for item in normalize_history(existing) {
        if item.to_lowercase() == key {
            continue;
        }
        if next.len() >= SEARCH_HISTORY_LIMIT {
            break;
        }
        next.push(item);
    }
    next
}

/// 纯函数：从设置 JSON 解析历史；非数组或混合类型元素安全忽略。
pub fn history_from_value(value: Option<&Value>) -> Vec<String> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    normalize_history(
        items
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect::<Vec<_>>(),
    )
}

pub fn load(db: &Db) -> Vec<String> {
    let value = db.get_setting(SEARCH_HISTORY_SETTING).ok().flatten();
    history_from_value(value.as_ref())
}

/// 记录一次搜索；空关键词不写库，返回当前历史。
pub fn record(db: &Db, keyword: &str) -> AppResult<Vec<String>> {
    let existing = load(db);
    let Some(normalized) = normalize_keyword(keyword) else {
        return Ok(existing);
    };
    let next = push_history(existing, &normalized);
    db.set_setting(SEARCH_HISTORY_SETTING, json!(&next))?;
    Ok(next)
}

pub fn clear(db: &Db) -> AppResult<Vec<String>> {
    db.set_setting(SEARCH_HISTORY_SETTING, json!([]))?;
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_keyword_collapses_whitespace_and_caps_length() {
        assert_eq!(normalize_keyword("  "), None);
        assert_eq!(
            normalize_keyword("  周报\t复盘  ").as_deref(),
            Some("周报 复盘")
        );
        let long = "字".repeat(120);
        assert_eq!(
            normalize_keyword(&long).map(|s| s.chars().count()),
            Some(80)
        );
    }

    #[test]
    fn push_history_moves_duplicate_to_front_and_caps_at_limit() {
        let existing = vec!["a".into(), "b".into(), "c".into()];
        assert_eq!(push_history(existing, "  B  "), vec!["B", "a", "c"]);

        let mut full: Vec<String> = (0..SEARCH_HISTORY_LIMIT).map(|i| format!("q{i}")).collect();
        full.push("q3".into());
        let next = push_history(full, "new");
        assert_eq!(next.len(), SEARCH_HISTORY_LIMIT);
        assert_eq!(next[0], "new");
        assert!(!next.iter().any(|item| item == "q3"));
        assert_eq!(next.last().map(String::as_str), Some("q6"));
    }

    #[test]
    fn empty_keyword_keeps_existing_history() {
        let existing = vec!["周报".into(), "vscode".into()];
        assert_eq!(push_history(existing.clone(), "   "), existing);
    }

    #[test]
    fn history_from_value_ignores_corrupt_or_mixed_values() {
        assert!(history_from_value(None).is_empty());
        assert!(history_from_value(Some(&json!("bad"))).is_empty());
        let mixed = json!(["周报", 3, null, "  周报 ", "VS Code", "vs code", ""]);
        assert_eq!(history_from_value(Some(&mixed)), vec!["周报", "VS Code"]);
    }
}
