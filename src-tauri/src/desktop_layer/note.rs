//! 桌面便签：速记面板的持久化读写。
//!
//! 存既有 `application_settings` 键（不建表、不加迁移）；读取容错忽略损坏值，
//! 写入整段校验、超长整体拒绝。不跨窗口共享，仅桌面舱窗口可读写。

use serde::Serialize;

use crate::db::Db;
use crate::error::{AppError, AppResult};

/// 便签设置键。
pub const NOTE_KEY: &str = "desktop_layer_note";
/// 便签正文上限（字符数）。
pub const MAX_NOTE_CHARS: usize = 20_000;

/// 便签快照：`updated_at` 为 RFC 3339；无保存记录时为空串。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DesktopNote {
    pub text: String,
    pub updated_at: String,
}

impl Default for DesktopNote {
    fn default() -> Self {
        Self {
            text: String::new(),
            updated_at: String::new(),
        }
    }
}

/// 校验便签正文：空文本允许；超出上限整体拒绝，不做截断。
pub fn validate_note_text(text: &str) -> AppResult<()> {
    if text.chars().count() > MAX_NOTE_CHARS {
        return Err(AppError::Validation(format!(
            "桌面便签最多保存 {MAX_NOTE_CHARS} 字"
        )));
    }
    Ok(())
}

/// 读取持久化 JSON：`{ version: 1, text, updated_at }`；损坏、非对象或非字符串正文一律回到空便签。
pub fn decode_note(value: Option<&serde_json::Value>) -> DesktopNote {
    let Some(object) = value.and_then(|value| value.as_object()) else {
        return DesktopNote::default();
    };
    let text = object
        .get("text")
        .and_then(|text| text.as_str())
        .unwrap_or_default()
        .to_string();
    let updated_at = object
        .get("updated_at")
        .and_then(|updated_at| updated_at.as_str())
        .unwrap_or_default()
        .to_string();
    DesktopNote { text, updated_at }
}

/// 编码持久化 JSON：保留版本号便于后续兼容扩展。
pub fn encode_note(text: &str, updated_at: &str) -> serde_json::Value {
    serde_json::json!({ "version": 1, "text": text, "updated_at": updated_at })
}

/// 读取便签；库缺失或损坏时返回空便签，不阻塞舱内面板。
pub fn read_note(db: &Db) -> AppResult<DesktopNote> {
    let value = db.get_setting(NOTE_KEY)?;
    Ok(decode_note(value.as_ref()))
}

/// 校验并保存便签正文；超长整体拒绝，不做截断。返回保存后的快照。
pub fn save_note(db: &Db, text: &str) -> AppResult<DesktopNote> {
    validate_note_text(text)?;
    let updated_at = crate::agents::now_iso();
    db.set_setting(NOTE_KEY, encode_note(text, &updated_at))?;
    Ok(DesktopNote {
        text: text.to_string(),
        updated_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_read_returns_empty_note() {
        let db = Db::open_in_memory().unwrap();
        let note = read_note(&db).expect("空库读取不应失败");
        assert_eq!(note.text, "");
        assert_eq!(note.updated_at, "");
        assert!(decode_note(None).text.is_empty());
        assert!(decode_note(Some(&serde_json::json!("bad"))).text.is_empty());
        assert!(decode_note(Some(&serde_json::json!({ "text": 12 }))).text.is_empty());
    }

    #[test]
    fn note_round_trips_with_version_and_timestamp() {
        let db = Db::open_in_memory().unwrap();
        let saved = save_note(&db, "先记一句：周报周五交。").expect("合法正文应保存");
        assert_eq!(saved.text, "先记一句：周报周五交。");
        assert!(!saved.updated_at.is_empty());

        let loaded = read_note(&db).expect("回读不应失败");
        assert_eq!(loaded, saved);

        let encoded = encode_note("x", saved.updated_at.as_str());
        assert_eq!(encoded["version"], 1);
        assert_eq!(decode_note(Some(&encoded)), loaded);
    }

    #[test]
    fn over_length_text_is_rejected_without_truncation() {
        let db = Db::open_in_memory().unwrap();
        let too_long = "a".repeat(MAX_NOTE_CHARS + 1);
        let result = save_note(&db, &too_long);
        assert!(matches!(result, Err(AppError::Validation(_))));
        // 拒绝后库里仍是空便签，未写入截断内容。
        let loaded = read_note(&db).unwrap();
        assert_eq!(loaded.text, "");
    }

    #[test]
    fn corrupt_stored_value_falls_back_to_empty() {
        let db = Db::open_in_memory().unwrap();
        db.set_setting(NOTE_KEY, serde_json::json!({ "version": 1, "text": ["x"], "updated_at": 7 }))
            .unwrap();
        let note = read_note(&db).unwrap();
        assert_eq!(note.text, "");
        assert_eq!(note.updated_at, "");
    }

    #[test]
    fn empty_text_can_clear_previous_note() {
        let db = Db::open_in_memory().unwrap();
        save_note(&db, "旧便签内容").unwrap();
        let cleared = save_note(&db, "").expect("清空不应失败");
        assert_eq!(cleared.text, "");
        assert_eq!(read_note(&db).unwrap().text, "");
    }
}
