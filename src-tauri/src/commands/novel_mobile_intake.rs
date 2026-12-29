//! 桌面端「手机批注」收件箱命令：列表、详情、处理（收入资料 / 忽略 / 恢复待处理）。
//!
//! 批注由手机通过同步实体 `novel_mobile_intake` 推送（见
//! `mobile_sync::sync::novel_intake_sync`），这里只负责桌面端审阅与处理：
//! - 收入资料：把批注时的摘录快照与想法存成笔记，并关联到一本进行中的小说；
//!   来源章节后来的修改或删除都不影响已冻结的快照，笔记里如实标注来源现状；
//! - 忽略 / 恢复待处理：只改收件记录的状态，不产生任何目标；
//! - 处理一律带版本号（CAS）：同一动作重复提交返回原结果、不建第二份；换动作、
//!   换目标或版本过期一律冲突，绝不覆盖已处理的记录。手机通过回执接口读到结果。

use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::project_workspace::ensure_novel_project;
use crate::commands::workspace_resources::save_in_conn;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::mobile_sync::sync::{
    iso_to_ms, load_intake_in_conn, load_intake_page_in_conn, load_original_chapters,
    resolve_intake_in_conn, IntakeResolution, IntakeRow, OriginalChapter,
};
use crate::notes::store::{create_in_conn, CreateNoteInput, MAX_TITLE as NOTE_MAX_TITLE};

const ACTION_IGNORE: &str = "ignore";
const ACTION_REOPEN: &str = "reopen";
const ACTION_MATERIALIZE_NOTE: &str = "materialize_note";
const STATUS_PENDING: &str = "pending";
const STATUS_MATERIALIZED: &str = "materialized";
const STATUS_IGNORED: &str = "ignored";
const STATUSES: [&str; 3] = [STATUS_PENDING, STATUS_MATERIALIZED, STATUS_IGNORED];
const MAX_BATCH_ITEMS: usize = 200;
const MAX_REASON_CHARS: usize = 500;
const MAX_ID_CHARS: usize = 120;
const DEFAULT_PAGE_SIZE: u32 = 100;
const MAX_PAGE_SIZE: u32 = 500;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelMobileIntakeItem {
    pub id: String,
    pub project_id: String,
    /// 作品 / 章节被删除后为 null，记录与快照照常显示。
    pub project_name: Option<String>,
    pub chapter_id: String,
    pub chapter_title: Option<String>,
    /// 从 0 起的段落序号。
    pub paragraph_index: i64,
    pub excerpt: String,
    pub idea: String,
    pub client_saved_at: i64,
    pub client_sent_at: i64,
    pub received_at: String,
    pub status: String,
    pub revision: i64,
    pub resolved_at: Option<String>,
    pub resolution_reason: String,
    pub resolution_note: String,
    pub target_kind: String,
    pub target_id: Option<String>,
    pub target_project_id: Option<String>,
    /// 手机批注时记下的章节版本：更新时间（epoch ms 字符串）与正文摘要。
    pub chapter_updated_at: Option<String>,
    pub chapter_hash: Option<String>,
    /// 来源章节当前是否存在且仍属于该作品。
    pub source_available: bool,
    /// 手机批注后原稿已更新：摘录是当时的快照，可能与当前正文对不上。
    pub source_changed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelMobileIntakeList {
    pub items: Vec<NovelMobileIntakeItem>,
    /// 下一页游标；没有更多数据时为 null。
    pub next_cursor: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelMobileIntakeProcessResult {
    pub id: String,
    pub status: String,
    pub revision: i64,
    pub resolved_at: Option<String>,
    pub target_kind: String,
    pub target_id: Option<String>,
    pub target_project_id: Option<String>,
    /// 本次调用是否改动了记录；重复提交同一动作时为 false。
    pub changed: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelMobileIntakeBatchItem {
    pub id: String,
    pub expected_revision: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelMobileIntakeBatchOutcome {
    pub id: String,
    /// applied / unchanged / not_found / conflict / rejected
    pub outcome: String,
    pub message: String,
    pub result: Option<NovelMobileIntakeProcessResult>,
}

fn build_item(
    conn: &Connection,
    row: IntakeRow,
    original: Option<&OriginalChapter>,
) -> AppResult<NovelMobileIntakeItem> {
    let project_name: Option<String> = conn
        .query_row(
            "SELECT name FROM workspace_projects WHERE id = ?1",
            params![row.project_id],
            |r| r.get(0),
        )
        .optional()?;
    // 手机镜像没有章节哈希列，实际以更新时间（epoch ms）为准；两者任一不同即视为原稿已变。
    let source_changed = original.is_some_and(|current| {
        let frozen_ms = row
            .chapter_updated_at
            .as_deref()
            .and_then(|at| at.parse::<i64>().ok());
        let frozen_hash = row.chapter_hash.as_deref().filter(|hash| !hash.is_empty());
        frozen_ms
            .zip(iso_to_ms(&current.updated_at_raw))
            .is_some_and(|(frozen, now)| frozen != now)
            || frozen_hash.is_some_and(|hash| hash != current.content_sha256)
    });
    let chapter_title = original.map(|value| value.title.clone());
    Ok(NovelMobileIntakeItem {
        id: row.id,
        source_available: original.is_some(),
        source_changed,
        project_name,
        chapter_title,
        project_id: row.project_id,
        chapter_id: row.chapter_id,
        paragraph_index: row.paragraph_index,
        excerpt: row.excerpt_text,
        idea: row.idea_text,
        client_saved_at: row.client_saved_at,
        client_sent_at: row.client_sent_at,
        received_at: row.received_at,
        status: row.status,
        revision: row.revision,
        resolved_at: row.resolved_at,
        resolution_reason: row.resolution_reason,
        resolution_note: row.resolution_note,
        target_kind: row.target_kind,
        target_id: row.target_id,
        target_project_id: row.target_project_id,
        chapter_updated_at: row.chapter_updated_at,
        chapter_hash: row.chapter_hash,
    })
}

fn load_items(conn: &Connection, rows: Vec<IntakeRow>) -> AppResult<Vec<NovelMobileIntakeItem>> {
    let chapter_ids: Vec<String> = rows.iter().map(|row| row.chapter_id.clone()).collect();
    let originals = load_original_chapters(conn, &chapter_ids)?;
    rows.into_iter()
        .map(|row| {
            let original = originals
                .get(&row.chapter_id)
                .filter(|value| value.project_id == row.project_id);
            build_item(conn, row, original)
        })
        .collect()
}

fn valid_id(value: &str) -> bool {
    let value = value.trim();
    !value.is_empty()
        && value.chars().count() <= MAX_ID_CHARS
        && !value.chars().any(char::is_control)
}

/// 校验整批共用的参数：动作、目标作品与备注；返回规范化后的目标作品与备注。
fn validate_common(
    action: &str,
    target_project_id: Option<&str>,
    reason: Option<&str>,
) -> AppResult<(Option<String>, String)> {
    if ![ACTION_IGNORE, ACTION_REOPEN, ACTION_MATERIALIZE_NOTE].contains(&action) {
        return Err(AppError::Validation("不支持的批注处理动作".into()));
    }
    let target = target_project_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    if let Some(target) = target.as_deref() {
        if action != ACTION_MATERIALIZE_NOTE {
            return Err(AppError::Validation("只有收入资料可以指定目标作品".into()));
        }
        if !valid_id(target) {
            return Err(AppError::Validation("目标作品标识无效".into()));
        }
    }
    let reason = reason.unwrap_or("").trim();
    if reason.chars().count() > MAX_REASON_CHARS || reason.contains('\0') {
        return Err(AppError::Validation("处理备注不能超过 500 个字符".into()));
    }
    Ok((target, reason.to_owned()))
}

fn truncate_chars(value: String, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value;
    }
    value.chars().take(max_chars).collect()
}

fn note_title(row: &IntakeRow, original: Option<&OriginalChapter>) -> String {
    let chapter = original
        .map(|value| value.title.as_str())
        .filter(|title| !title.trim().is_empty())
        .unwrap_or("章节已删除");
    truncate_chars(
        format!("批注 · {chapter} · 第 {} 段", row.paragraph_index + 1),
        NOTE_MAX_TITLE,
    )
}

/// 笔记正文：引用快照 + 用户想法 + 明示的来源（作品 / 章节 / 段落 / 批注时版本）。
fn note_content(
    row: &IntakeRow,
    source_project_name: Option<&str>,
    original: Option<&OriginalChapter>,
) -> String {
    let mut out = String::new();
    if !row.excerpt_text.trim().is_empty() {
        out.push_str("> ");
        out.push_str(&row.excerpt_text.replace('\n', "\n> "));
        out.push_str("\n\n");
    }
    if !row.idea_text.trim().is_empty() {
        out.push_str(&row.idea_text);
        out.push_str("\n\n");
    }
    let chapter = original
        .map(|value| value.title.as_str())
        .filter(|title| !title.trim().is_empty())
        .unwrap_or("（章节已删除）");
    let project = source_project_name.unwrap_or("（作品已删除）");
    out.push_str("---\n来源：手机小说批注\n");
    out.push_str(&format!(
        "- 作品：{project}\n- 章节：{chapter}\n- 段落：第 {} 段\n",
        row.paragraph_index + 1
    ));
    if let Some(at) = &row.chapter_updated_at {
        out.push_str(&format!("- 批注时章节版本：{at}\n"));
    }
    if let Some(hash) = row.chapter_hash.as_deref().filter(|hash| !hash.is_empty()) {
        out.push_str(&format!("- 批注时正文摘要：{hash}\n"));
    }
    out.push_str(&format!("- 批注 ID：{}\n", row.id));
    out
}

/// 建笔记并关联到目标作品；任一步失败都由外层事务整体回滚，不留孤儿笔记或关联。
fn materialize_note(
    conn: &Connection,
    row: &IntakeRow,
    target_project_id: &str,
) -> AppResult<String> {
    let originals = load_original_chapters(conn, &[row.chapter_id.clone()])?;
    let original = originals
        .get(&row.chapter_id)
        .filter(|value| value.project_id == row.project_id);
    let source_project_name: Option<String> = conn
        .query_row(
            "SELECT name FROM workspace_projects WHERE id = ?1",
            params![row.project_id],
            |r| r.get(0),
        )
        .optional()?;
    let title = note_title(row, original);
    let note = create_in_conn(
        conn,
        CreateNoteInput {
            title: Some(title.clone()),
            content: Some(note_content(row, source_project_name.as_deref(), original)),
            category_id: None,
        },
    )?;
    save_in_conn(
        conn,
        target_project_id,
        "note",
        &note.id,
        &format!("手机批注 · {title}"),
        &format!("由手机批注收入资料；批注 ID {}", row.id),
    )?;
    Ok(note.id)
}

fn process_result(row: &IntakeRow, changed: bool) -> NovelMobileIntakeProcessResult {
    NovelMobileIntakeProcessResult {
        id: row.id.clone(),
        status: row.status.clone(),
        revision: row.revision,
        resolved_at: row.resolved_at.clone(),
        target_kind: row.target_kind.clone(),
        target_id: row.target_id.clone(),
        target_project_id: row.target_project_id.clone(),
        changed,
    }
}

fn process_in_conn(
    conn: &Connection,
    id: &str,
    expected_revision: i64,
    action: &str,
    target_project_id: Option<&str>,
    reason: &str,
) -> AppResult<NovelMobileIntakeProcessResult> {
    let row = load_intake_in_conn(conn, id)?
        .ok_or_else(|| AppError::NotFound("手机批注不存在".into()))?;
    let target_project_id = target_project_id.unwrap_or(row.project_id.as_str());
    // 同一动作重复提交（含版本号已过期的重放）：返回当前结果，不建第二份。
    let already_done = match action {
        ACTION_IGNORE => row.status == STATUS_IGNORED,
        ACTION_REOPEN => row.status == STATUS_PENDING,
        _ => {
            row.status == STATUS_MATERIALIZED
                && row.target_kind == "note"
                && row.target_project_id.as_deref() == Some(target_project_id)
        }
    };
    if already_done {
        return Ok(process_result(&row, false));
    }
    // 已处理的记录只接受「恢复待处理」，换动作、换目标都拒绝，不覆盖历史。
    if row.status != STATUS_PENDING && !(row.status == STATUS_IGNORED && action == ACTION_REOPEN) {
        return Err(AppError::Conflict(
            "这条批注已按其他方式处理，不会被覆盖；如需改判，先恢复为待处理".into(),
        ));
    }
    if row.revision != expected_revision {
        return Err(AppError::Conflict("批注刚被处理过，请刷新后重试".into()));
    }

    let resolution = match action {
        ACTION_MATERIALIZE_NOTE => {
            ensure_novel_project(conn, target_project_id, true)?;
            let note_id = materialize_note(conn, &row, target_project_id)?;
            IntakeResolution {
                status: STATUS_MATERIALIZED,
                target_kind: "note",
                target_id: Some(note_id),
                target_project_id: Some(target_project_id.to_owned()),
                reason: "materialized_note".into(),
                note: reason.to_owned(),
            }
        }
        ACTION_IGNORE => IntakeResolution {
            status: STATUS_IGNORED,
            target_kind: "none",
            target_id: None,
            target_project_id: None,
            reason: "ignored".into(),
            note: reason.to_owned(),
        },
        _ => IntakeResolution {
            status: STATUS_PENDING,
            target_kind: "none",
            target_id: None,
            target_project_id: None,
            reason: String::new(),
            note: String::new(),
        },
    };
    let row = resolve_intake_in_conn(conn, id, expected_revision, &resolution)?;
    Ok(process_result(&row, true))
}

pub fn list_impl(
    db: &Db,
    project_id: Option<String>,
    status: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
) -> AppResult<NovelMobileIntakeList> {
    let project_filter = project_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let status = match status
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(value) if STATUSES.contains(&value) => Some(value),
        Some(_) => return Err(AppError::Validation("批注状态筛选值无效".into())),
        None => None,
    };
    let limit = limit.unwrap_or(DEFAULT_PAGE_SIZE).clamp(1, MAX_PAGE_SIZE) as usize;
    let cursor = cursor
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    db.with_read(|conn| {
        let page = load_intake_page_in_conn(conn, project_filter, status, cursor, limit + 1)?;
        let has_more = page.len() > limit;
        let rows: Vec<IntakeRow> = page.into_iter().take(limit).collect();
        let next_cursor = has_more
            .then(|| rows.last().map(|row| row.id.clone()))
            .flatten();
        let items = load_items(conn, rows)?;
        Ok(NovelMobileIntakeList { items, next_cursor })
    })
}

pub fn get_impl(db: &Db, id: &str) -> AppResult<NovelMobileIntakeItem> {
    let id = id.trim();
    if !valid_id(id) {
        return Err(AppError::Validation("批注 ID 无效".into()));
    }
    db.with_read(|conn| {
        let row = load_intake_in_conn(conn, id)?
            .ok_or_else(|| AppError::NotFound("手机批注不存在".into()))?;
        let mut items = load_items(conn, vec![row])?;
        Ok(items.pop().expect("one row in, one item out"))
    })
}

pub fn process_impl(
    db: &Db,
    id: &str,
    expected_revision: i64,
    action: &str,
    target_project_id: Option<&str>,
    reason: Option<&str>,
) -> AppResult<NovelMobileIntakeProcessResult> {
    if !valid_id(id) {
        return Err(AppError::Validation("批注 ID 无效".into()));
    }
    if expected_revision < 1 {
        return Err(AppError::Validation("批注版本号无效".into()));
    }
    let (target_project_id, reason) = validate_common(action, target_project_id, reason)?;
    db.with_transaction(|conn| {
        process_in_conn(
            conn,
            id.trim(),
            expected_revision,
            action,
            target_project_id.as_deref(),
            &reason,
        )
    })
}

/// 逐条独立事务处理，返回每条的真实结果；只有系统级错误（如数据库故障）才让整批失败。
pub fn process_batch_impl(
    db: &Db,
    items: &[NovelMobileIntakeBatchItem],
    action: &str,
    target_project_id: Option<&str>,
    reason: Option<&str>,
) -> AppResult<Vec<NovelMobileIntakeBatchOutcome>> {
    if items.is_empty() || items.len() > MAX_BATCH_ITEMS {
        return Err(AppError::Validation(
            "单批最多处理 200 条批注，且不能为空".into(),
        ));
    }
    if items
        .iter()
        .any(|item| !valid_id(&item.id) || item.expected_revision < 1)
    {
        return Err(AppError::Validation(
            "批处理列表里有无效的批注 ID 或版本号".into(),
        ));
    }
    let (target_project_id, reason) = validate_common(action, target_project_id, reason)?;
    let mut outcomes = Vec::with_capacity(items.len());
    for item in items {
        let outcome =
            |status: &str, message: &str, result: Option<NovelMobileIntakeProcessResult>| {
                NovelMobileIntakeBatchOutcome {
                    id: item.id.clone(),
                    outcome: status.to_owned(),
                    message: message.to_owned(),
                    result,
                }
            };
        let result = process_impl(
            db,
            &item.id,
            item.expected_revision,
            action,
            target_project_id.as_deref(),
            Some(reason.as_str()),
        );
        outcomes.push(match result {
            Ok(result) => outcome(
                if result.changed {
                    "applied"
                } else {
                    "unchanged"
                },
                "",
                Some(result),
            ),
            Err(AppError::NotFound(message)) => outcome("not_found", &message, None),
            Err(AppError::Conflict(message)) => outcome("conflict", &message, None),
            Err(AppError::Validation(message)) => outcome("rejected", &message, None),
            Err(other) => return Err(other),
        });
    }
    Ok(outcomes)
}

#[tauri::command]
pub fn novel_mobile_intake_list(
    db: State<'_, Arc<Db>>,
    project_id: Option<String>,
    status: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
) -> AppResult<NovelMobileIntakeList> {
    list_impl(&db, project_id, status, cursor, limit)
}

#[tauri::command]
pub fn novel_mobile_intake_get(
    db: State<'_, Arc<Db>>,
    id: String,
) -> AppResult<NovelMobileIntakeItem> {
    get_impl(&db, &id)
}

#[tauri::command]
pub fn novel_mobile_intake_process(
    db: State<'_, Arc<Db>>,
    id: String,
    expected_revision: i64,
    action: String,
    target_project_id: Option<String>,
    reason: Option<String>,
) -> AppResult<NovelMobileIntakeProcessResult> {
    process_impl(
        &db,
        &id,
        expected_revision,
        &action,
        target_project_id.as_deref(),
        reason.as_deref(),
    )
}

#[tauri::command]
pub fn novel_mobile_intake_process_batch(
    db: State<'_, Arc<Db>>,
    items: Vec<NovelMobileIntakeBatchItem>,
    action: String,
    target_project_id: Option<String>,
    reason: Option<String>,
) -> AppResult<Vec<NovelMobileIntakeBatchOutcome>> {
    process_batch_impl(
        &db,
        &items,
        &action,
        target_project_id.as_deref(),
        reason.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::project_workspace as workspace;
    use crate::mobile_sync::sync::{apply_push, SyncOp};
    use serde_json::json;

    const INTAKE_A: &str = "0b0f6a1e-8f2d-4c3b-9a57-1d2e3f4a5b6c";
    const INTAKE_B: &str = "7c1e4b92-5f3a-4d8e-9a10-2b6c7d8e9f01";
    const INTAKE_C: &str = "9d4a1c7e-2b5f-4e8a-b3c1-5f6a7b8c9d02";

    fn seed() -> (Db, String, String, String) {
        let db = Db::open_in_memory().unwrap();
        let project = workspace::workspace_project_save_impl(
            &db,
            None,
            "雾港纪事".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        let other = workspace::workspace_project_save_impl(
            &db,
            None,
            "另一本书".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        let chapter = workspace::novel_chapter_save_impl(
            &db,
            None,
            project.clone(),
            None,
            "雾里的灯塔".into(),
            None,
        )
        .unwrap()
        .id;
        workspace::novel_chapter_save_content_impl(
            &db,
            &chapter,
            "灯塔在雾里眨了三下。初稿正文".into(),
        )
        .unwrap();
        (db, project, other, chapter)
    }

    /// 像手机那样推送一条批注；`chapter_hash` 为 None 时按手机实际情况送 null。
    fn submit(db: &Db, project: &str, chapter: &str, op_id: &str, chapter_hash: Option<&str>) {
        let updated_at: String = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT updated_at FROM novel_chapters WHERE id = ?1",
                    params![chapter],
                    |row| row.get(0),
                )?)
            })
            .unwrap();
        let patch = json!({
            "kind": "excerpt",
            "projectId": project,
            "chapterId": chapter,
            "paragraphIndex": 3,
            "excerpt": "灯塔在雾里眨了三下",
            "idea": "这里是不是该埋一个伏笔？",
            "clientSavedAt": 1766830000000i64,
            "clientSentAt": 1766830001000i64,
            "chapterUpdatedAt": iso_to_ms(&updated_at).map(|ms| ms.to_string()),
            "chapterHash": chapter_hash,
            "destination": "dev-a"
        });
        let op = SyncOp {
            op_id: op_id.into(),
            entity: "novel_mobile_intake".into(),
            id: op_id.into(),
            base_rev: 0,
            patch: patch.as_object().cloned().unwrap(),
            deleted: false,
            base_fields: serde_json::Map::new(),
        };
        let result = apply_push(db, "device-1", &[op]).unwrap();
        assert_eq!(
            result.ack,
            vec![op_id.to_string()],
            "{:?}",
            result.conflicts
        );
    }

    fn note_count(db: &Db) -> i64 {
        db.with_conn(|conn| Ok(conn.query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))?))
            .unwrap()
    }

    fn intake(db: &Db, id: &str) -> NovelMobileIntakeItem {
        get_impl(db, id).unwrap()
    }

    fn assert_conflict<T: std::fmt::Debug>(result: AppResult<T>) {
        assert!(
            matches!(result, Err(AppError::Conflict(_))),
            "expected conflict, got {result:?}"
        );
    }

    #[test]
    fn materialize_creates_one_note_with_link_and_replays_are_idempotent() {
        let (db, project, other, chapter) = seed();
        submit(&db, &project, &chapter, INTAKE_A, None);

        let result = process_impl(&db, INTAKE_A, 1, ACTION_MATERIALIZE_NOTE, None, None).unwrap();
        assert!(result.changed);
        assert_eq!(result.status, STATUS_MATERIALIZED);
        assert_eq!(result.revision, 2);
        assert_eq!(result.target_kind, "note");
        assert_eq!(result.target_project_id.as_deref(), Some(project.as_str()));
        let note_id = result.target_id.clone().unwrap();
        assert_eq!(note_count(&db), 1);

        let (title, content): (String, String) = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT title, content FROM notes WHERE id = ?1",
                    params![note_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?)
            })
            .unwrap();
        assert_eq!(title, "批注 · 雾里的灯塔 · 第 4 段");
        assert!(content.contains("> 灯塔在雾里眨了三下"));
        assert!(content.contains("这里是不是该埋一个伏笔？"));
        assert!(content.contains("- 作品：雾港纪事"));
        assert!(content.contains("- 章节：雾里的灯塔"));
        assert!(content.contains("- 段落：第 4 段"));
        assert!(content.contains(&format!("- 批注 ID：{INTAKE_A}")));
        assert!(
            !content.contains("初稿正文"),
            "笔记不复制原稿，只含摘录快照"
        );
        let linked: i64 = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM workspace_resource_links
                     WHERE project_id = ?1 AND kind = 'note' AND target = ?2",
                    params![project, note_id],
                    |row| row.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(linked, 1);

        // 重复提交（哪怕带着过期的版本号）：返回原结果，不建第二份笔记。
        let replay = process_impl(&db, INTAKE_A, 1, ACTION_MATERIALIZE_NOTE, None, None).unwrap();
        assert!(!replay.changed);
        assert_eq!(replay.target_id.as_deref(), Some(note_id.as_str()));
        assert_eq!(replay.revision, 2);
        assert_eq!(note_count(&db), 1);
        // 换目标、换动作都冲突，不覆盖已处理的记录。
        assert_conflict(process_impl(
            &db,
            INTAKE_A,
            2,
            ACTION_MATERIALIZE_NOTE,
            Some(&other),
            None,
        ));
        assert_conflict(process_impl(&db, INTAKE_A, 2, ACTION_IGNORE, None, None));
        assert_conflict(process_impl(&db, INTAKE_A, 2, ACTION_REOPEN, None, None));
        assert_eq!(intake(&db, INTAKE_A).status, STATUS_MATERIALIZED);
        assert_eq!(note_count(&db), 1);
    }

    #[test]
    fn ignore_and_reopen_are_cas_protected() {
        let (db, project, _, chapter) = seed();
        submit(&db, &project, &chapter, INTAKE_A, None);

        assert_conflict(process_impl(&db, INTAKE_A, 7, ACTION_IGNORE, None, None));
        let ignored = process_impl(
            &db,
            INTAKE_A,
            1,
            ACTION_IGNORE,
            None,
            Some("  这段已经改掉了  "),
        )
        .unwrap();
        assert_eq!(ignored.status, STATUS_IGNORED);
        assert_eq!(ignored.revision, 2);
        assert!(ignored.resolved_at.is_some());
        let item = intake(&db, INTAKE_A);
        assert_eq!(item.resolution_note, "这段已经改掉了");
        assert_eq!(item.target_kind, "none");

        let replay = process_impl(&db, INTAKE_A, 1, ACTION_IGNORE, None, None).unwrap();
        assert!(!replay.changed);
        // 已忽略的记录不能直接改判为收入资料，必须先恢复为待处理。
        assert_conflict(process_impl(
            &db,
            INTAKE_A,
            2,
            ACTION_MATERIALIZE_NOTE,
            None,
            None,
        ));

        let reopened = process_impl(&db, INTAKE_A, 2, ACTION_REOPEN, None, None).unwrap();
        assert_eq!(reopened.status, STATUS_PENDING);
        assert_eq!(reopened.revision, 3);
        assert!(reopened.resolved_at.is_none());
        let item = intake(&db, INTAKE_A);
        assert!(item.resolution_note.is_empty());
        assert_eq!(note_count(&db), 0, "忽略与恢复都不产生笔记");

        let materialized = process_impl(
            &db,
            INTAKE_A,
            3,
            ACTION_MATERIALIZE_NOTE,
            Some(&format!("  {project}  ")),
            None,
        )
        .unwrap();
        assert!(materialized.changed);
        assert_eq!(materialized.revision, 4);
        assert_eq!(
            materialized.target_project_id.as_deref(),
            Some(project.as_str())
        );
    }

    #[test]
    fn materialize_links_to_the_chosen_active_novel_or_rejects_without_side_effects() {
        let (db, project, other, chapter) = seed();
        submit(&db, &project, &chapter, INTAKE_A, None);
        let into_other = process_impl(
            &db,
            INTAKE_A,
            1,
            ACTION_MATERIALIZE_NOTE,
            Some(&other),
            None,
        )
        .unwrap();
        assert_eq!(
            into_other.target_project_id.as_deref(),
            Some(other.as_str())
        );
        let (source, target): (String, String) = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT project_id, target FROM workspace_resource_links WHERE kind = 'note'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?)
            })
            .unwrap();
        assert_eq!(source, other, "关联落在选定的作品，而不是批注来源作品");
        assert_eq!(target, into_other.target_id.unwrap());
        // 笔记里的来源仍指向批注的原作品。
        let content: String = db
            .with_conn(
                |conn| Ok(conn.query_row("SELECT content FROM notes", [], |row| row.get(0))?),
            )
            .unwrap();
        assert!(content.contains("- 作品：雾港纪事"));

        // 目标作品归档：整笔拒绝，笔记与关联都不留下，批注仍是待处理。
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
                params![other],
            )?;
            Ok(())
        })
        .unwrap();
        submit(&db, &project, &chapter, INTAKE_B, None);
        let rejected = process_impl(
            &db,
            INTAKE_B,
            1,
            ACTION_MATERIALIZE_NOTE,
            Some(&other),
            None,
        );
        assert!(
            matches!(rejected, Err(AppError::Validation(_))),
            "归档作品的转换写操作应被拒绝，got {rejected:?}"
        );
        assert_eq!(note_count(&db), 1);
        assert_eq!(intake(&db, INTAKE_B).status, STATUS_PENDING);
        assert_eq!(intake(&db, INTAKE_B).revision, 1);
    }

    #[test]
    fn materialize_survives_a_deleted_source_with_honest_provenance() {
        let (db, project, _, chapter) = seed();
        submit(&db, &project, &chapter, INTAKE_A, None);
        workspace::novel_chapter_delete_impl(&db, &chapter).unwrap();

        let item = intake(&db, INTAKE_A);
        assert!(!item.source_available);
        assert!(item.chapter_title.is_none());
        assert!(!item.source_changed, "来源已删除时无从判断是否变化");

        let result = process_impl(&db, INTAKE_A, 1, ACTION_MATERIALIZE_NOTE, None, None).unwrap();
        let (title, content): (String, String) = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT title, content FROM notes WHERE id = ?1",
                    params![result.target_id.clone().unwrap()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )?)
            })
            .unwrap();
        assert_eq!(title, "批注 · 章节已删除 · 第 4 段");
        assert!(content.contains("> 灯塔在雾里眨了三下"));
        assert!(content.contains("- 章节：（章节已删除）"));
        assert_eq!(result.target_project_id.as_deref(), Some(project.as_str()));
    }

    #[test]
    fn get_reports_whether_the_source_changed_since_the_annotation() {
        let (db, project, _, chapter) = seed();
        submit(&db, &project, &chapter, INTAKE_A, None);
        submit(&db, &project, &chapter, INTAKE_B, Some("stale-hash"));
        let item = intake(&db, INTAKE_A);
        assert!(item.source_available);
        assert!(!item.source_changed, "刚批注完原稿未变");
        assert!(
            item.chapter_updated_at.is_some(),
            "手机送的是 epoch ms 字符串"
        );
        assert_eq!(item.chapter_title.as_deref(), Some("雾里的灯塔"));
        assert!(
            intake(&db, INTAKE_B).source_changed,
            "正文摘要对不上即视为原稿已变"
        );

        assert!(matches!(
            get_impl(&db, "missing"),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn list_filters_orders_and_pages_with_a_cursor() {
        let (db, project, other, chapter) = seed();
        submit(&db, &project, &chapter, INTAKE_A, None);
        submit(&db, &project, &chapter, INTAKE_B, None);
        submit(&db, &other, &chapter, INTAKE_C, None);
        // 三条批注可能落在同一毫秒：显式排定到达时间，排序与分页断言才是确定的。
        for (index, id) in [INTAKE_A, INTAKE_B, INTAKE_C].iter().enumerate() {
            db.with_conn(|conn| {
                conn.execute(
                    "UPDATE novel_mobile_intake SET received_at = ?2 WHERE id = ?1",
                    params![id, format!("2026-12-27T10:00:0{index}.000Z")],
                )?;
                Ok(())
            })
            .unwrap();
        }

        let all = list_impl(&db, None, None, None, None).unwrap();
        assert_eq!(all.items.len(), 3);
        assert!(all.next_cursor.is_none());
        // 到达时间倒序：最后到达的排最前。
        assert_eq!(all.items[0].id, INTAKE_C);
        assert_eq!(all.items[2].id, INTAKE_A);
        assert_eq!(all.items[0].project_name.as_deref(), Some("另一本书"));

        let scoped = list_impl(&db, Some(format!("  {project} ")), None, None, None).unwrap();
        assert_eq!(
            scoped
                .items
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            vec![INTAKE_B, INTAKE_A]
        );

        let first = list_impl(&db, None, None, None, Some(2)).unwrap();
        assert_eq!(first.items.len(), 2);
        assert_eq!(first.next_cursor.as_deref(), Some(INTAKE_B));
        let second = list_impl(&db, None, None, first.next_cursor, Some(2)).unwrap();
        assert_eq!(
            second
                .items
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            vec![INTAKE_A]
        );
        assert!(second.next_cursor.is_none());
        assert!(matches!(
            list_impl(&db, None, None, Some("missing-cursor".into()), None),
            Err(AppError::Validation(_))
        ));

        process_impl(&db, INTAKE_A, 1, ACTION_IGNORE, None, None).unwrap();
        let ignored = list_impl(&db, None, Some(STATUS_IGNORED.into()), None, None).unwrap();
        assert_eq!(ignored.items.len(), 1);
        assert_eq!(ignored.items[0].id, INTAKE_A);
        assert!(matches!(
            list_impl(&db, None, Some("superseded".into()), None, None),
            Err(AppError::Validation(_))
        ));
    }

    #[test]
    fn batch_reports_each_item_and_leaves_the_rest_untouched() {
        let (db, project, _, chapter) = seed();
        submit(&db, &project, &chapter, INTAKE_A, None);
        submit(&db, &project, &chapter, INTAKE_B, None);
        let items = [
            NovelMobileIntakeBatchItem {
                id: INTAKE_A.into(),
                expected_revision: 1,
            },
            // 版本号过期：这一条冲突，不影响其他条目。
            NovelMobileIntakeBatchItem {
                id: INTAKE_B.into(),
                expected_revision: 9,
            },
            NovelMobileIntakeBatchItem {
                id: INTAKE_C.into(),
                expected_revision: 1,
            },
            NovelMobileIntakeBatchItem {
                id: INTAKE_A.into(),
                expected_revision: 1,
            },
        ];
        let outcomes =
            process_batch_impl(&db, &items, ACTION_IGNORE, None, Some("批量忽略")).unwrap();
        let summary: Vec<(&str, &str)> = outcomes
            .iter()
            .map(|outcome| (outcome.id.as_str(), outcome.outcome.as_str()))
            .collect();
        assert_eq!(
            summary,
            vec![
                (INTAKE_A, "applied"),
                (INTAKE_B, "conflict"),
                (INTAKE_C, "not_found"),
                (INTAKE_A, "unchanged")
            ]
        );
        assert_eq!(intake(&db, INTAKE_A).status, STATUS_IGNORED);
        assert_eq!(intake(&db, INTAKE_A).resolution_note, "批量忽略");
        assert_eq!(intake(&db, INTAKE_B).status, STATUS_PENDING);
        assert_eq!(intake(&db, INTAKE_B).revision, 1);

        let materialize = process_batch_impl(
            &db,
            &[NovelMobileIntakeBatchItem {
                id: INTAKE_B.into(),
                expected_revision: 1,
            }],
            ACTION_MATERIALIZE_NOTE,
            None,
            None,
        )
        .unwrap();
        assert_eq!(materialize[0].outcome, "applied");
        assert_eq!(note_count(&db), 1);

        assert!(matches!(
            process_batch_impl(&db, &[], ACTION_IGNORE, None, None),
            Err(AppError::Validation(_))
        ));
        let too_many = vec![
            NovelMobileIntakeBatchItem {
                id: INTAKE_A.into(),
                expected_revision: 2
            };
            MAX_BATCH_ITEMS + 1
        ];
        assert!(matches!(
            process_batch_impl(&db, &too_many, ACTION_IGNORE, None, None),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            process_batch_impl(&db, &items, "delete_everything", None, None),
            Err(AppError::Validation(_))
        ));
        assert!(matches!(
            process_batch_impl(&db, &items, ACTION_IGNORE, Some(&project), None),
            Err(AppError::Validation(_))
        ));
    }
}
