//! 开始菜单搜索历史：持久化到既有 `application_settings` 表。
//!
//! 只保存用户主动打开结果时的搜索词：规范化空白、忽略大小写去重、最新在前、
//! 最多 8 条、单项最多 80 字符；损坏 JSON 或非字符串数组按空历史处理，
//! 数据库读取失败则返回错误，不把未知历史当成空历史覆盖。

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

pub fn load(db: &Db) -> AppResult<Vec<String>> {
    let value = db.get_setting(SEARCH_HISTORY_SETTING)?;
    Ok(history_from_value(value.as_ref()))
}

/// 记录一次搜索；空关键词不写库，返回当前历史。
pub fn record(db: &Db, keyword: &str) -> AppResult<Vec<String>> {
    let existing = load(db)?;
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

    const PRIOR_HISTORY_BLOB: &[u8] = br#"["fixture-kept-A","fixture-kept-B"]"#;

    // SQLite 动态类型允许 BLOB 写入 TEXT 列；这与可读但 JSON 格式损坏不同，
    // Db::get_setting 的 String 读取会失败。只在内存测试库注入此故障。
    fn seed_blob_history(db: &Db) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO application_settings(key,value,updated_at) VALUES (?1,?2,'fixture')
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                rusqlite::params![SEARCH_HISTORY_SETTING, PRIOR_HISTORY_BLOB],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn stored_history(db: &Db) -> (String, Vec<u8>) {
        db.with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT typeof(value),CAST(value AS BLOB) FROM application_settings WHERE key=?1",
                [SEARCH_HISTORY_SETTING],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?)
        })
        .unwrap()
    }

    #[test]
    fn load_reports_sqlite_read_error_instead_of_empty_history() {
        let db = Db::open_in_memory().unwrap();
        seed_blob_history(&db);

        let error = load(&db).expect_err("数据库读取失败不能冒充空历史");
        assert_eq!(error.code(), "DATABASE_ERROR");
        let serialized = serde_json::to_string(&error).unwrap();
        assert!(!serialized.contains("fixture-kept-A"));
        assert!(!serialized.contains("fixture-kept-B"));
        assert_eq!(
            stored_history(&db),
            ("blob".into(), PRIOR_HISTORY_BLOB.to_vec())
        );
    }

    #[test]
    fn record_read_error_does_not_overwrite_prior_and_retry_after_type_repair() {
        let db = Db::open_in_memory().unwrap();
        seed_blob_history(&db);

        assert!(record(&db, "fixture-new").is_err());
        assert!(record(&db, "   ").is_err());
        assert_eq!(
            stored_history(&db),
            ("blob".into(), PRIOR_HISTORY_BLOB.to_vec())
        );

        // 模拟存储恢复为可读类型后，重试仍能保留此前记录。
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE application_settings SET value=CAST(value AS TEXT) WHERE key=?1",
                [SEARCH_HISTORY_SETTING],
            )?;
            Ok(())
        })
        .unwrap();
        let expected = vec!["fixture-new", "fixture-kept-A", "fixture-kept-B"];
        assert_eq!(record(&db, "fixture-new").unwrap(), expected);
        assert_eq!(load(&db).unwrap(), expected);
    }

    #[test]
    fn preserve_missing_or_intentionally_corrupt_json_text_tolerance() {
        let db = Db::open_in_memory().unwrap();
        assert!(load(&db).unwrap().is_empty());
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO application_settings(key,value,updated_at) VALUES (?1,'not-json','fixture')
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                [SEARCH_HISTORY_SETTING],
            )?;
            Ok(())
        })
        .unwrap();

        assert!(load(&db).unwrap().is_empty());
        assert_eq!(
            record(&db, "fixture-keyword").unwrap(),
            vec!["fixture-keyword"]
        );
        assert!(clear(&db).unwrap().is_empty());
        assert!(load(&db).unwrap().is_empty());
    }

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
        let next = push_history(full.clone(), "new");
        assert_eq!(next.len(), SEARCH_HISTORY_LIMIT);
        // 较新的 q3 保留一次，后置副本去重；插入新词仅淘汰最旧的 q7。
        assert_eq!(next, vec!["new", "q0", "q1", "q2", "q3", "q4", "q5", "q6"]);
        assert_eq!(next.iter().filter(|item| item.as_str() == "q3").count(), 1);
        assert!(!next.iter().any(|item| item == "q7"));

        // 满容量时复用已有词（忽略大小写）只移动到最前，不淘汰其他历史。
        assert_eq!(
            push_history(full, "  Q3  "),
            vec!["Q3", "q0", "q1", "q2", "q4", "q5", "q6", "q7"]
        );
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
