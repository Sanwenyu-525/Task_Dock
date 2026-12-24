//! 桌面端「待接收草稿」收件箱命令：列表、详情、套用、退回。
//!
//! 收件箱由手机通过同步协议 `novel_draft` 实体自动推送（见
//! `mobile_sync::sync::novel_draft_sync`），这里只负责桌面端审阅与处理：
//! - 套用：把手机草稿写入已存在的 `novel_chapters`（标题 + 正文），保留版本推进、
//!   写作活动与保存基线；若电脑端原稿在手机编辑后已更新，需 `confirm_conflict` 二次确认。
//! - 退回：只标记收件箱记录为 rejected，不改原稿；手机端仅在本地草稿再次保存后产生新快照。
//! - 已处理记录保持只读历史；`superseded` 快照不在界面展示。

use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::commands::project_workspace::{
    content_sha256, novel_chapter_save_content_in_conn, novel_chapter_save_in_conn,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::mobile_sync::sync::{
    draft_has_conflict, load_original_chapters, load_rows, parse_review_issue_ids,
    DraftInboxRow, OriginalChapter,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelDraftInboxItem {
    pub id: String,
    pub project_id: String,
    pub project_name: String,
    pub chapter_id: String,
    pub chapter_title: String,
    pub proposed_title: String,
    pub status: String,
    pub word_count: i64,
    pub draft_saved_at: i64,
    pub base_updated_at: Option<i64>,
    pub sent_at: i64,
    pub resolved_at: Option<i64>,
    pub original_exists: bool,
    pub has_conflict: bool,
    pub original_updated_at: Option<i64>,
    /// 手机上传了编辑基线正文（三栏合并的前提）。
    pub has_baseline: bool,
    /// 已处理原因：applied / merged / rejected；旧记录可能为空（序列化为 null）。
    pub resolution_reason: Option<String>,
    pub resolution_note: Option<String>,
    /// 是否以合并方式套用。
    pub merged: bool,
    /// 关联的电脑端审校意见 id。
    pub review_issue_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelDraftInboxList {
    pub items: Vec<NovelDraftInboxItem>,
    pub paired_devices: u32,
    pub server_time: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelDraftInboxDetail {
    #[serde(flatten)]
    pub item: NovelDraftInboxItem,
    pub content: String,
    pub original_content: String,
    pub original_title: String,
    pub original_word_count: i64,
    pub original_sha256: Option<String>,
    /// 手机编辑时上传的基线正文（空串 = 无基线，三栏合并不可用）。
    pub base_content: String,
    /// 基线对应章节标题；旧数据未存标题，原章节仍在时回退当前标题，否则为空串。
    pub base_title: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NovelDraftInboxApplyResult {
    pub chapter_id: String,
    pub updated_at: String,
    pub content_sha256: String,
}

fn project_name(conn: &Connection, project_id: &str) -> String {
    conn.query_row(
        "SELECT name FROM workspace_projects WHERE id = ?1",
        params![project_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
    .unwrap_or_else(|| "未知作品".to_string())
}

fn optional_nonempty(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn build_item(row: &DraftInboxRow, project_name: String, original: Option<&OriginalChapter>) -> NovelDraftInboxItem {
    let has_conflict = draft_has_conflict(row.base_updated_at, original);
    NovelDraftInboxItem {
        id: row.id.clone(),
        project_id: row.project_id.clone(),
        project_name,
        chapter_id: row.chapter_id.clone(),
        chapter_title: original
            .map(|value| value.title.clone())
            .unwrap_or_else(|| "原章节已删除".to_string()),
        proposed_title: row.title.clone(),
        status: row.status.clone(),
        word_count: row.word_count,
        draft_saved_at: row.draft_saved_at,
        base_updated_at: row.base_updated_at,
        sent_at: row.sent_at,
        resolved_at: row.resolved_at,
        original_exists: original.is_some(),
        has_conflict,
        original_updated_at: original.map(|value| value.updated_at_ms),
        has_baseline: !row.base_content.is_empty(),
        resolution_reason: optional_nonempty(&row.resolution_reason),
        resolution_note: optional_nonempty(&row.resolution_note),
        merged: row.merged != 0,
        review_issue_ids: parse_review_issue_ids(&row.review_issue_ids),
    }
}

fn unique_chapter_ids(rows: &[DraftInboxRow]) -> Vec<String> {
    let mut ids: Vec<String> = rows.iter().map(|row| row.chapter_id.clone()).collect();
    ids.sort();
    ids.dedup();
    ids
}

pub fn list_impl(
    db: &Db,
    project_id: Option<String>,
    include_resolved: bool,
) -> AppResult<NovelDraftInboxList> {
    let project_filter = project_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    db.with_read(|conn| {
        let rows = load_rows(conn, project_filter, include_resolved)?;
        let chapter_ids = unique_chapter_ids(&rows);
        let originals = load_original_chapters(conn, &chapter_ids)?;
        let paired_devices = conn
            .query_row(
                "SELECT COUNT(*) FROM mobile_devices WHERE revoked_at IS NULL",
                [],
                |row| row.get::<_, u32>(0),
            )
            .unwrap_or(0);
        let mut names: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        let mut items = Vec::with_capacity(rows.len());
        for row in &rows {
            let name = names
                .entry(row.project_id.clone())
                .or_insert_with(|| project_name(conn, &row.project_id))
                .clone();
            items.push(build_item(row, name, originals.get(&row.chapter_id)));
        }
        Ok(NovelDraftInboxList {
            items,
            paired_devices,
            server_time: crate::util::time::now_ms(),
        })
    })
}

pub fn detail_impl(db: &Db, id: &str) -> AppResult<NovelDraftInboxDetail> {
    let id = id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("草稿 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        let rows = load_rows(conn, None, true)?;
        let row = rows
            .into_iter()
            .find(|row| row.id == id)
            .ok_or_else(|| AppError::NotFound("待接收草稿不存在或已被新快照替换".into()))?;
        let chapter_ids = vec![row.chapter_id.clone()];
        let originals = load_original_chapters(conn, &chapter_ids)?;
        let original = originals.get(&row.chapter_id);
        let item = build_item(&row, project_name(conn, &row.project_id), original);
        Ok(NovelDraftInboxDetail {
            item,
            content: row.content,
            original_content: original.map(|value| value.content.clone()).unwrap_or_default(),
            original_title: original.map(|value| value.title.clone()).unwrap_or_default(),
            original_word_count: original.map(|value| value.word_count).unwrap_or(0),
            original_sha256: original.map(|value| value.content_sha256.clone()),
            base_content: row.base_content.clone(),
            // v172 未单独保存基线标题：原章节仍在时回退当前标题，章节已删则为空串。
            base_title: original.map(|value| value.title.clone()).unwrap_or_default(),
        })
    })
}

struct ApplyBaseline {
    project_id: String,
    title: String,
    content: String,
    word_count: i64,
    content_sha256: String,
    volume_id: Option<String>,
    sort_order: i64,
    updated_at: String,
    updated_at_ms: i64,
}

fn load_apply_baseline(conn: &Connection, chapter_id: &str) -> AppResult<Option<ApplyBaseline>> {
    conn.query_row(
        "SELECT project_id, title, content, word_count, content_sha256,
                volume_id, sort_order, updated_at
           FROM novel_chapters
          WHERE id = ?1",
        params![chapter_id],
        |row| {
            let content: String = row.get(2)?;
            let stored_hash: Option<String> = row.get(4)?;
            let content_sha256 = stored_hash
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| content_sha256(&content));
            let updated_at: String = row.get(7)?;
            Ok(ApplyBaseline {
                project_id: row.get(0)?,
                title: row.get(1)?,
                content,
                word_count: row.get(3)?,
                content_sha256,
                volume_id: row.get(5)?,
                sort_order: row.get(6)?,
                updated_at_ms: crate::mobile_sync::sync::iso_to_ms(&updated_at).unwrap_or(0),
                updated_at,
            })
        },
    )
    .optional()
    .map_err(AppError::from)
}

fn count_content_words(content: &str) -> i64 {
    content.chars().filter(|ch| !ch.is_whitespace()).count() as i64
}

/// 把待套用的标题/正文写回已存在章节：标题变化时先存标题，再存正文，
/// 并复用与普通套用相同的修订留痕（note_ui_write）与写作活动记录。
/// 返回 `(saved_at, content_sha256, new_word_count)`。
fn persist_title_content_to_chapter(
    conn: &Connection,
    chapter_id: &str,
    project_id: &str,
    title: &str,
    content: &str,
    baseline: &ApplyBaseline,
) -> AppResult<(String, String, i64)> {
    let previous_at = baseline.updated_at.clone();
    if baseline.title != title {
        novel_chapter_save_in_conn(
            conn,
            Some(chapter_id.to_string()),
            project_id.to_string(),
            baseline.volume_id.clone(),
            title.to_string(),
            Some(baseline.sort_order),
        )?;
    }
    let previous_hash = baseline.content_sha256.clone();
    let previous_words = baseline.word_count;
    let new_hash = content_sha256(content);
    let new_words = count_content_words(content);
    let (saved_project_id, saved_at) =
        novel_chapter_save_content_in_conn(conn, chapter_id, content.to_string())?;
    crate::agent_access::domains::revision::note_ui_write(
        conn,
        "novel.chapter",
        chapter_id,
        &previous_at,
        &saved_at,
    )?;
    if previous_hash != new_hash || previous_words != new_words {
        crate::commands::novel_writing_activity::record_desktop_save_in_conn(
            conn,
            &saved_project_id,
            chapter_id,
            previous_words,
            new_words,
            &saved_at,
        )?;
    }
    Ok((saved_at, new_hash, new_words))
}

pub fn apply_impl(
    db: &Db,
    id: &str,
    confirm_conflict: bool,
) -> AppResult<NovelDraftInboxApplyResult> {
    let id = id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("草稿 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        let rows = load_rows(conn, None, true)?;
        let row = rows
            .into_iter()
            .find(|row| row.id == id)
            .ok_or_else(|| AppError::NotFound("待接收草稿不存在或已被新快照替换".into()))?;
        if row.status != "pending" {
            return Err(AppError::Conflict("草稿已处理，不能重复套用".into()));
        }
        let Some(baseline) = load_apply_baseline(conn, &row.chapter_id)? else {
            return Err(AppError::NotFound(
                "原章节不存在或已被删除，无法套用；可以退回这条草稿".into(),
            ));
        };
        if baseline.project_id != row.project_id {
            return Err(AppError::NotFound(
                "草稿与原章节所属作品不一致，无法套用；可以退回这条草稿".into(),
            ));
        }
        let original_for_conflict = OriginalChapter {
            title: baseline.title.clone(),
            content: baseline.content.clone(),
            updated_at_ms: baseline.updated_at_ms,
            content_sha256: baseline.content_sha256.clone(),
            volume_id: baseline.volume_id.clone(),
            sort_order: baseline.sort_order,
            word_count: baseline.word_count,
        };
        if draft_has_conflict(row.base_updated_at, Some(&original_for_conflict))
            && !confirm_conflict
        {
            return Err(AppError::Conflict(
                "draft_conflict: 电脑端原稿在手机编辑后已更新，确认覆盖后才能套用".into(),
            ));
        }

        let (saved_at, new_hash, _new_words) = persist_title_content_to_chapter(
            conn,
            &row.chapter_id,
            &row.project_id,
            &row.title,
            &row.content,
            &baseline,
        )?;
        let now = crate::util::time::now_ms();
        conn.execute(
            "UPDATE novel_draft_inbox
                SET status = 'applied', resolved_at = ?1, resolution_reason = 'applied'
              WHERE id = ?2 AND status = 'pending'",
            params![now, row.id],
        )?;
        Ok(NovelDraftInboxApplyResult {
            chapter_id: row.chapter_id,
            updated_at: saved_at,
            content_sha256: new_hash,
        })
    })
}

/// 三栏合并确认后的套用：把用户在合并视图中确认的标题/正文写回章节，
/// 修订留痕与写作活动与普通套用一致；收件箱标记 `merged=1`、
/// `resolution_reason='merged'`。无基线也允许调用（前端负责禁用入口）。
pub fn apply_merged_impl(
    db: &Db,
    id: &str,
    title: &str,
    content: &str,
) -> AppResult<NovelDraftInboxApplyResult> {
    let id = id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("草稿 ID 不能为空".into()));
    }
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.is_empty() {
        return Err(AppError::Validation("章节标题不能为空".into()));
    }
    if title.chars().count() > 80 {
        return Err(AppError::Validation("章节标题不能超过 80 个字符".into()));
    }
    if content.chars().count() > 200_000 {
        return Err(AppError::Validation("正文不能超过 200000 个字符".into()));
    }
    db.with_transaction(|conn| {
        let rows = load_rows(conn, None, true)?;
        let row = rows
            .into_iter()
            .find(|row| row.id == id)
            .ok_or_else(|| AppError::NotFound("待接收草稿不存在或已被新快照替换".into()))?;
        if row.status != "pending" {
            return Err(AppError::Conflict("草稿已处理，不能重复套用".into()));
        }
        let Some(baseline) = load_apply_baseline(conn, &row.chapter_id)? else {
            return Err(AppError::NotFound(
                "原章节不存在或已被删除，无法套用；可以退回这条草稿".into(),
            ));
        };
        if baseline.project_id != row.project_id {
            return Err(AppError::NotFound(
                "草稿与原章节所属作品不一致，无法套用；可以退回这条草稿".into(),
            ));
        }

        let (saved_at, new_hash, _new_words) = persist_title_content_to_chapter(
            conn,
            &row.chapter_id,
            &row.project_id,
            &title,
            content,
            &baseline,
        )?;
        let now = crate::util::time::now_ms();
        conn.execute(
            "UPDATE novel_draft_inbox
                SET status = 'applied', resolved_at = ?1,
                    merged = 1, resolution_reason = 'merged'
              WHERE id = ?2 AND status = 'pending'",
            params![now, row.id],
        )?;
        Ok(NovelDraftInboxApplyResult {
            chapter_id: row.chapter_id,
            updated_at: saved_at,
            content_sha256: new_hash,
        })
    })
}

/// 退回草稿：可选保存快捷理由（≤40 字）与补充备注（≤80 字）。
pub fn reject_impl(
    db: &Db,
    id: &str,
    reason: Option<&str>,
    note: Option<&str>,
) -> AppResult<()> {
    let id = id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("草稿 ID 不能为空".into()));
    }
    let reason = normalize_reject_text(reason, "退回理由", 40)?;
    let note = normalize_reject_text(note, "退回备注", 80)?;
    let now = crate::util::time::now_ms();
    let changed = db.with_transaction(|conn| {
        Ok(conn.execute(
            "UPDATE novel_draft_inbox
                SET status = 'rejected', resolved_at = ?1,
                    resolution_reason = ?2, resolution_note = ?3
              WHERE id = ?4 AND status = 'pending'",
            params![now, reason, note, id],
        )?)
    })?;
    if changed == 0 {
        return Err(AppError::Conflict("草稿已处理或不存在".into()));
    }
    Ok(())
}

fn normalize_reject_text(
    value: Option<&str>,
    label: &str,
    max_chars: usize,
) -> AppResult<String> {
    let trimmed = value.unwrap_or("").trim();
    if trimmed.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{label}不能超过 {max_chars} 个字符"
        )));
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
pub fn novel_draft_inbox_list(
    db: State<'_, Arc<Db>>,
    project_id: Option<String>,
    include_resolved: Option<bool>,
) -> AppResult<NovelDraftInboxList> {
    list_impl(&db, project_id, include_resolved.unwrap_or(true))
}

#[tauri::command]
pub fn novel_draft_inbox_get(
    db: State<'_, Arc<Db>>,
    id: String,
) -> AppResult<NovelDraftInboxDetail> {
    detail_impl(&db, &id)
}

#[tauri::command]
pub fn novel_draft_inbox_apply(
    db: State<'_, Arc<Db>>,
    id: String,
    confirm_conflict: Option<bool>,
) -> AppResult<NovelDraftInboxApplyResult> {
    apply_impl(&db, &id, confirm_conflict.unwrap_or(false))
}

#[tauri::command]
pub fn novel_draft_inbox_apply_merged(
    db: State<'_, Arc<Db>>,
    id: String,
    title: String,
    content: String,
) -> AppResult<NovelDraftInboxApplyResult> {
    apply_merged_impl(&db, &id, &title, &content)
}

#[tauri::command]
pub fn novel_draft_inbox_reject(
    db: State<'_, Arc<Db>>,
    id: String,
    reason: Option<String>,
    note: Option<String>,
) -> AppResult<()> {
    reject_impl(
        &db,
        &id,
        reason.as_deref(),
        note.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile_sync::sync::{apply_novel_draft_op, SyncOp};
    use rusqlite::params;
    use serde_json::{json, Map, Value};

    fn seed_novel(db: &Db) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects
                   (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES ('p1', '测试书', 'novel', 'active', '', NULL, '', '2026-12-20T08:00:00.000Z', '2026-12-20T08:00:00.000Z')",
                [],
            )?;
            conn.execute(
                "INSERT INTO novel_chapters
                   (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES ('c1', 'p1', NULL, '第一章', '旧的正文', 4, 0, '2026-12-20T08:00:00.000Z', '2026-12-20T08:00:00.000Z')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn push_draft(
        db: &Db,
        op_id: &str,
        title: &str,
        content: &str,
        sent_at: i64,
        base_updated_at: i64,
    ) {
        let mut patch = Map::new();
        patch.insert("projectId".into(), json!("p1"));
        patch.insert("chapterId".into(), json!("c1"));
        patch.insert("title".into(), json!(title));
        patch.insert("content".into(), json!(content));
        patch.insert("draftSavedAt".into(), json!(sent_at));
        patch.insert("baseUpdatedAt".into(), json!(base_updated_at));
        patch.insert("sentAt".into(), json!(sent_at));
        let op = SyncOp {
            op_id: op_id.into(),
            entity: "novel_draft".into(),
            id: format!("p1:c1"),
            base_rev: 0,
            patch,
            deleted: false,
            base_fields: Map::new(),
        };
        db.with_transaction(|conn| {
            let mut ack = Vec::new();
            let mut conflicts = Vec::new();
            apply_novel_draft_op(conn, "device-1", &op, &mut ack, &mut conflicts)?;
            assert_eq!(ack, vec![op_id.to_string()]);
            assert!(conflicts.is_empty());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn push_supersedes_previous_pending_snapshot_for_same_chapter() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db, "op-1", "手机旧标题", "第一版草稿", 1000, 1);
        push_draft(&db, "op-2", "手机新标题", "第二版草稿", 2000, 1);

        let list = list_impl(&db, Some("p1".into()), true).unwrap();
        assert_eq!(list.items.len(), 1);
        assert_eq!(list.items[0].id, "op-2");
        assert_eq!(list.items[0].proposed_title, "手机新标题");
        assert_eq!(list.items[0].status, "pending");
        assert_eq!(list.items[0].word_count, 5);

        // 旧快照不在待接收列表中，详情也不可读取。
        assert!(detail_impl(&db, "op-1").is_err());
        let detail = detail_impl(&db, "op-2").unwrap();
        assert_eq!(detail.original_content, "旧的正文");
        assert_eq!(detail.content, "第二版草稿");
        assert!(!detail.item.has_conflict);
    }

    #[test]
    fn apply_requires_confirmation_on_conflict_then_updates_original_and_marks_applied() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        // base_updated_at=2000 与原稿 updated_at 2026-12-20T08:00:00Z 不一致 → 冲突。
        push_draft(&db, "op-conflict", "手机改的标题", "全新的正文\n第二段", 3000, 2000);

        let err = apply_impl(&db, "op-conflict", false).unwrap_err();
        assert!(format!("{err}").starts_with("draft_conflict"));
        // 未确认时原稿不变。
        db.with_conn(|conn| {
            let content: String = conn.query_row(
                "SELECT content FROM novel_chapters WHERE id = 'c1'",
                [],
                |row| row.get(0),
            )?;
            assert_eq!(content, "旧的正文");
            Ok(())
        })
        .unwrap();

        let result = apply_impl(&db, "op-conflict", true).unwrap();
        assert_eq!(result.chapter_id, "c1");
        db.with_conn(|conn| {
            let (title, content, words, sha): (String, String, i64, String) = conn.query_row(
                "SELECT title, content, word_count, content_sha256 FROM novel_chapters WHERE id = 'c1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )?;
            assert_eq!(title, "手机改的标题");
            assert_eq!(content, "全新的正文\n第二段");
            assert_eq!(words, 8);
            assert_eq!(sha, result.content_sha256);
            Ok(())
        })
        .unwrap();

        let detail = detail_impl(&db, "op-conflict").unwrap();
        assert_eq!(detail.item.status, "applied");
        // 重复套用被拒绝。
        assert!(apply_impl(&db, "op-conflict", true).is_err());
    }

    #[test]
    fn reject_keeps_original_and_records_history() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db, "op-reject", "退回标题", "退回正文", 1000, 1);
        reject_impl(&db, "op-reject", Some("暂不采用"), Some("请补充设定")).unwrap();

        let list = list_impl(&db, Some("p1".into()), true).unwrap();
        assert_eq!(list.items.len(), 1);
        assert_eq!(list.items[0].status, "rejected");
        assert!(list_impl(&db, Some("p1".into()), false).unwrap().items.is_empty());
        db.with_conn(|conn| {
            let content: String = conn.query_row(
                "SELECT content FROM novel_chapters WHERE id = 'c1'",
                [],
                |row| row.get(0),
            )?;
            assert_eq!(content, "旧的正文");
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn invalid_draft_patch_is_reported_as_conflict_not_written() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        let op = SyncOp {
            op_id: "op-bad".into(),
            entity: "novel_draft".into(),
            id: "p1:c1".into(),
            base_rev: 0,
            patch: Map::from_iter([("title".to_string(), Value::String("".into()))]),
            deleted: false,
            base_fields: Map::new(),
        };
        let (ack, conflicts) = db
            .with_transaction(|conn| {
                let mut ack = Vec::new();
                let mut conflicts = Vec::new();
                apply_novel_draft_op(conn, "device-1", &op, &mut ack, &mut conflicts)?;
                Ok((ack, conflicts))
            })
            .unwrap();
        assert!(ack.is_empty());
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].reason, "invalid_patch");
        assert!(list_impl(&db, Some("p1".into()), true).unwrap().items.is_empty());
    }

    #[test]
    fn list_reports_original_missing_without_dropping_draft() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db, "op-orphan", "孤儿草稿", "正文", 1000, 1);
        db.with_conn(|conn| {
            conn.execute("DELETE FROM novel_chapters WHERE id = 'c1'", params![])?;
            Ok(())
        })
        .unwrap();
        let list = list_impl(&db, Some("p1".into()), true).unwrap();
        let item = &list.items[0];
        assert!(!item.original_exists);
        assert_eq!(item.chapter_title, "原章节已删除");
        assert!(apply_impl(&db, "op-orphan", true).is_err());
    }
}