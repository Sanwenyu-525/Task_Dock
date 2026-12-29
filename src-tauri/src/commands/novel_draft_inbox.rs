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
    /// 当前待接收草稿是否可套用；历史记录不具有写入资格。
    pub original_exists: bool,
    pub original_availability: &'static str,
    pub original_source: &'static str,
    pub pre_apply_revision_id: Option<String>,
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
    /// Opaque token of the exact original displayed in this detail; never infer it from milliseconds.
    pub original_revision: Option<String>,
    /// 手机编辑时上传的基线正文（空串 = 无基线，三栏合并不可用）。
    pub base_content: String,
    /// 协议未捕获基线标题；空串表示未知。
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

struct PreApplyReceipt {
    revision_id: String,
    title: String,
    content: String,
    sha256: String,
    updated_at: String,
}

// Receipts survive revision/chapter deletion. A legacy or incomplete receipt
// never substitutes the current chapter for the original before application.
fn load_pre_apply_receipt(conn: &Connection, row: &DraftInboxRow) -> AppResult<Option<PreApplyReceipt>> {
    if row.status != "applied" {
        return Ok(None);
    }
    let receipt = conn.query_row(
        "SELECT pre_apply_revision_id, pre_apply_title, pre_apply_content,
                pre_apply_sha256, pre_apply_updated_at
           FROM novel_draft_inbox WHERE id=?1 AND project_id=?2 AND chapter_id=?3
             AND pre_apply_revision_id IS NOT NULL AND pre_apply_title IS NOT NULL
             AND pre_apply_content IS NOT NULL AND pre_apply_sha256 IS NOT NULL
             AND pre_apply_updated_at IS NOT NULL",
        params![row.id, row.project_id, row.chapter_id],
        |r| Ok(PreApplyReceipt {
            revision_id: r.get(0)?, title: r.get(1)?, content: r.get(2)?,
            sha256: r.get(3)?, updated_at: r.get(4)?,
        }),
    ).optional()?;
    Ok(receipt.filter(|r| !r.revision_id.is_empty() && content_sha256(&r.content) == r.sha256))
}

fn original_availability(
    conn: &Connection, row: &DraftInboxRow, original: Option<&OriginalChapter>,
) -> AppResult<&'static str> {
    if original.is_none() {
        return Ok("deleted");
    }
    let (active, project_status): (bool, Option<String>) = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM novel_active_chapters WHERE id=?2 AND project_id=?1),
                (SELECT status FROM workspace_projects WHERE id=?1 AND kind='novel')",
        params![row.project_id, row.chapter_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(match (active, project_status.as_deref()) {
        (_, None) => "deleted",
        (false, _) => "retired",
        (true, Some("active")) => "active",
        (true, _) => "archived",
    })
}

// A fresh phone draft can send the raw baseline. A saved one can send the
// desktop text with every CRLF or lone CR converted to LF. Only this comparison
// accepts that conversion; the preview token, history and replay use raw bytes.
fn matches_mobile_baseline(desktop: &str, received: &str) -> bool {
    if desktop == received {
        return true;
    }
    let mut bytes = desktop.bytes().peekable();
    std::iter::from_fn(|| match bytes.next()? {
        b'\r' => {
            let _ = bytes.next_if_eq(&b'\n');
            Some(b'\n')
        }
        byte => Some(byte),
    })
    .eq(received.bytes())
}

fn has_draft_conflict(row: &DraftInboxRow, original: Option<&OriginalChapter>) -> bool {
    // A differing timestamp still conflicts: the phone has no captured title
    // or other metadata.
    draft_has_conflict(row.base_updated_at, original)
        || (!row.base_content.is_empty()
            && original.is_some_and(|o| !matches_mobile_baseline(&o.content, &row.base_content)))
}

fn build_item(row: &DraftInboxRow, project_name: String, original: Option<&OriginalChapter>,
              availability: &'static str, receipt: Option<&PreApplyReceipt>) -> NovelDraftInboxItem {
    let pending = row.status == "pending";
    let original = original.filter(|_| pending);
    let has_conflict = pending && availability == "active" && has_draft_conflict(row, original);
    let source = if receipt.is_some() { "pre_apply_snapshot" }
        else if original.is_some() && availability == "active" { "current" }
        else if original.is_some() && availability == "retired" { "retired" }
        else if original.is_some() && availability == "archived" { "archived" }
        else { "unavailable" };
    NovelDraftInboxItem {
        id: row.id.clone(),
        project_id: row.project_id.clone(),
        project_name,
        chapter_id: row.chapter_id.clone(),
        chapter_title: receipt.map(|r| r.title.clone())
            .or_else(|| original.map(|value| value.title.clone()))
            .unwrap_or_else(|| if pending { "原章节已删除".into() } else { row.title.clone() }),
        proposed_title: row.title.clone(),
        status: row.status.clone(),
        word_count: row.word_count,
        draft_saved_at: row.draft_saved_at,
        base_updated_at: row.base_updated_at,
        sent_at: row.sent_at,
        resolved_at: row.resolved_at,
        original_exists: pending && availability == "active",
        original_availability: availability,
        original_source: source,
        pre_apply_revision_id: receipt.map(|r| r.revision_id.clone()),
        has_conflict,
        original_updated_at: receipt.and_then(|r| crate::mobile_sync::sync::iso_to_ms(&r.updated_at))
            .or_else(|| original.map(|value| value.updated_at_ms)),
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
        let tx = conn.unchecked_transaction()?;
        let conn: &Connection = &tx;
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
            let original = originals
                .get(&row.chapter_id)
                .filter(|value| value.project_id == row.project_id);
            let availability = original_availability(conn, row, original)?;
            let receipt = load_pre_apply_receipt(conn, row)?;
            items.push(build_item(row, name, original, availability, receipt.as_ref()));
        }
        tx.commit()?;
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
        // A read transaction pins the inbox row, original, and local restore epoch to
        // one SQLite snapshot even while another connection is importing a backup.
        let tx = conn.unchecked_transaction()?;
        let conn: &Connection = &tx;
        let rows = load_rows(conn, None, true)?;
        let row = rows
            .into_iter()
            .find(|row| row.id == id)
            .ok_or_else(|| AppError::NotFound("待接收草稿不存在或已被新快照替换".into()))?;
        let epoch = preview_epoch(conn)?;
        let chapter_ids = vec![row.chapter_id.clone()];
        let originals = load_original_chapters(conn, &chapter_ids)?;
        let original = originals
            .get(&row.chapter_id)
            .filter(|value| value.project_id == row.project_id);
        let availability = original_availability(conn, &row, original)?;
        let receipt = load_pre_apply_receipt(conn, &row)?;
        let item = build_item(&row, project_name(conn, &row.project_id), original, availability, receipt.as_ref());
        let original = original.filter(|_| row.status == "pending");
        let original_revision = original.filter(|_| availability == "active").map(|value| {
            original_revision(&epoch, &value.project_id, &row.chapter_id, &value.title,
                &value.content, &value.updated_at_raw, value.volume_id.as_deref(), value.sort_order)
        });
        let detail = NovelDraftInboxDetail {
            item,
            content: row.content,
            original_content: receipt.as_ref().map(|r| r.content.clone())
                .or_else(|| original.map(|v| v.content.clone())).unwrap_or_default(),
            original_title: receipt.as_ref().map(|r| r.title.clone())
                .or_else(|| original.map(|v| v.title.clone())).unwrap_or_default(),
            original_word_count: receipt.as_ref().map(|r| count_content_words(&r.content))
                .or_else(|| original.map(|v| v.word_count)).unwrap_or(0),
            original_sha256: receipt.as_ref().map(|r| r.sha256.clone())
                .or_else(|| original.map(|v| content_sha256(&v.content))),
            original_revision,
            base_content: row.base_content.clone(),
            // 手机上传的协议并无基线标题，不能拿当前标题冒充。
            base_title: String::new(),
        };
        tx.commit()?;
        Ok(detail)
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
           FROM novel_active_chapters
          WHERE id = ?1 AND EXISTS (SELECT 1 FROM workspace_projects p
              WHERE p.id=novel_active_chapters.project_id AND p.kind='novel' AND p.status='active')",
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

// Canonical token for the exact visible desktop state. Raw RFC3339 timestamp precision
// is preserved; digest the actual body, not just a potentially stale cached hash.
fn original_revision(
    epoch: &str,
    project_id: &str,
    chapter_id: &str,
    title: &str,
    content: &str,
    updated_at: &str,
    volume_id: Option<&str>,
    sort_order: i64,
) -> String {
    content_sha256(
        &serde_json::json!([
            "novel-draft-original-v2",
            epoch,
            project_id,
            chapter_id,
            title,
            content_sha256(content),
            updated_at,
            volume_id,
            sort_order,
        ])
        .to_string(),
    )
}

fn preview_epoch(conn: &Connection) -> AppResult<String> {
    Ok(conn
        .query_row(
            "SELECT value FROM application_settings WHERE key=?1",
            [crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .unwrap_or_default())
}

fn require_original_revision(
    conn: &Connection,
    chapter_id: &str,
    baseline: &ApplyBaseline,
    expected: Option<&str>,
) -> AppResult<()> {
    let current = original_revision(
        &preview_epoch(conn)?,
        &baseline.project_id,
        chapter_id,
        &baseline.title,
        &baseline.content,
        &baseline.updated_at,
        baseline.volume_id.as_deref(),
        baseline.sort_order,
    );
    if expected != Some(current.as_str()) {
        return Err(AppError::Conflict(
            "draft_conflict: 电脑端原稿已更新或未核对当前版本，请重新预览后确认".into(),
        ));
    }
    Ok(())
}

fn count_content_words(content: &str) -> i64 {
    content.chars().filter(|ch| !ch.is_whitespace()).count() as i64
}

/// 把待套用的标题/正文写回已存在章节：标题变化时先存标题，再存正文，
/// 并复用与普通套用相同的修订留痕（note_ui_write）与写作活动记录。
/// 返回 `(saved_at, content_sha256, new_word_count)`。
fn capture_pre_apply_revision(conn: &Connection, row: &DraftInboxRow, baseline: &ApplyBaseline) -> AppResult<String> {
    let actor = crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
    Ok(crate::commands::novel_revisions::insert_revision_record(
        conn, &row.project_id, &row.chapter_id, &baseline.content, "milestone",
        "手机草稿套用前原稿（自动保护）", true, &actor,
    )?.id)
}

fn finish_apply(conn: &Connection, row: &DraftInboxRow, baseline: &ApplyBaseline,
                revision_id: &str, merged: bool) -> AppResult<()> {
    let changed = conn.execute(
        "UPDATE novel_draft_inbox SET status='applied', resolved_at=?1,
            resolution_reason=?2, merged=?3, pre_apply_revision_id=?4,
            pre_apply_title=?5, pre_apply_content=?6, pre_apply_sha256=?7,
            pre_apply_updated_at=?8 WHERE id=?9 AND status='pending'
            AND pre_apply_revision_id IS NULL AND pre_apply_title IS NULL
            AND pre_apply_content IS NULL AND pre_apply_sha256 IS NULL
            AND pre_apply_updated_at IS NULL",
        params![crate::util::time::now_ms(), if merged { "merged" } else { "applied" },
                i64::from(merged), revision_id, baseline.title, baseline.content,
                content_sha256(&baseline.content), baseline.updated_at, row.id],
    )?;
    if changed != 1 {
        return Err(AppError::Conflict("草稿已处理或原稿保护收据已存在".into()));
    }
    Ok(())
}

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
    expected_original_revision: Option<&str>,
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
                "原章节不存在、已删除、已退役或项目不可写，无法套用；可以退回这条草稿".into(),
            ));
        };
        if baseline.project_id != row.project_id {
            return Err(AppError::NotFound(
                "草稿与原章节所属作品不一致，无法套用；可以退回这条草稿".into(),
            ));
        }
        require_original_revision(conn, &row.chapter_id, &baseline, expected_original_revision)?;

        let original_for_conflict = OriginalChapter {
            project_id: baseline.project_id.clone(),
            updated_at_raw: baseline.updated_at.clone(),
            title: baseline.title.clone(),
            content: baseline.content.clone(),
            updated_at_ms: baseline.updated_at_ms,
            content_sha256: baseline.content_sha256.clone(),
            volume_id: baseline.volume_id.clone(),
            sort_order: baseline.sort_order,
            word_count: baseline.word_count,
        };
        if has_draft_conflict(&row, Some(&original_for_conflict)) && !confirm_conflict
        {
            return Err(AppError::Conflict(
                "draft_conflict: 电脑端原稿在手机编辑后已更新，确认覆盖后才能套用".into(),
            ));
        }

        let revision_id = capture_pre_apply_revision(conn, &row, &baseline)?;
        let (saved_at, new_hash, _new_words) = persist_title_content_to_chapter(
            conn,
            &row.chapter_id,
            &row.project_id,
            &row.title,
            &row.content,
            &baseline,
        )?;
        finish_apply(conn, &row, &baseline, &revision_id, false)?;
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
    expected_original_revision: Option<&str>,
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
                "原章节不存在、已删除、已退役或项目不可写，无法套用；可以退回这条草稿".into(),
            ));
        };
        if baseline.project_id != row.project_id {
            return Err(AppError::NotFound(
                "草稿与原章节所属作品不一致，无法套用；可以退回这条草稿".into(),
            ));
        }

        require_original_revision(conn, &row.chapter_id, &baseline, expected_original_revision)?;

        let revision_id = capture_pre_apply_revision(conn, &row, &baseline)?;
        let (saved_at, new_hash, _new_words) = persist_title_content_to_chapter(
            conn,
            &row.chapter_id,
            &row.project_id,
            &title,
            content,
            &baseline,
        )?;
        finish_apply(conn, &row, &baseline, &revision_id, true)?;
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
    expected_original_revision: Option<String>,
) -> AppResult<NovelDraftInboxApplyResult> {
    apply_impl(
        &db,
        &id,
        confirm_conflict.unwrap_or(false),
        expected_original_revision.as_deref(),
    )
}

#[tauri::command]
pub fn novel_draft_inbox_apply_merged(
    db: State<'_, Arc<Db>>,
    id: String,
    title: String,
    content: String,
    expected_original_revision: Option<String>,
) -> AppResult<NovelDraftInboxApplyResult> {
    apply_merged_impl(
        &db,
        &id,
        &title,
        &content,
        expected_original_revision.as_deref(),
    )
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
        let base = crate::mobile_sync::sync::iso_to_ms("2026-12-20T08:00:00.000Z").unwrap();
        push_draft(&db, "op-1", "手机旧标题", "第一版草稿", 1000, base);
        push_draft(&db, "op-2", "手机新标题", "第二版草稿", 2000, base);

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
        push_draft(
            &db,
            "op-conflict",
            "手机改的标题",
            "全新的正文\n第二段",
            3000,
            2000,
        );

        let revision = detail_impl(&db, "op-conflict")
            .unwrap()
            .original_revision
            .unwrap();
        let err = apply_impl(&db, "op-conflict", false, Some(&revision)).unwrap_err();
        // Display prefixes AppError::Conflict with the localized error category.
        // Check the actual typed error payload and the confirmation-specific guard,
        // not the formatting of the outer error wrapper.
        match err {
            AppError::Conflict(message) => assert_eq!(
                message,
                "draft_conflict: 电脑端原稿在手机编辑后已更新，确认覆盖后才能套用"
            ),
            other => panic!("expected draft confirmation conflict, got {other}"),
        }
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

        let result = apply_impl(&db, "op-conflict", true, Some(&revision)).unwrap();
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
        assert!(apply_impl(&db, "op-conflict", true, Some(&revision)).is_err());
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
        assert!(apply_impl(&db, "op-orphan", true, None).is_err());
    }

    #[test]
    fn compare_and_swap_rejects_stale_merge_and_confirmed_overwrite_even_same_millisecond() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db, "op-cas", "手机标题", "手机内容", 1000, 1);
        let seen = detail_impl(&db, "op-cas").unwrap();
        let token = seen.original_revision.as_deref().unwrap();
        // No content/hash changes: even a sub-millisecond version change must invalidate the preview.
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET updated_at='2026-12-20T08:00:00.000900Z' WHERE id='c1'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        let changed = detail_impl(&db, "op-cas").unwrap();
        assert_eq!(
            changed.item.original_updated_at,
            seen.item.original_updated_at
        );
        assert_ne!(changed.original_revision.as_deref().unwrap(), token);
        for err in [
            apply_impl(&db, "op-cas", true, Some(token)).unwrap_err(),
            apply_merged_impl(&db, "op-cas", "合并标题", "合并正文", Some(token)).unwrap_err(),
            apply_impl(&db, "op-cas", true, None).unwrap_err(),
            apply_merged_impl(&db, "op-cas", "合并标题", "合并正文", None).unwrap_err(),
        ] {
            assert!(err.to_string().contains("draft_conflict"), "{err}");
        }
        assert_eq!(
            detail_impl(&db, "op-cas").unwrap().original_content,
            "旧的正文"
        );
        assert_eq!(detail_impl(&db, "op-cas").unwrap().item.status, "pending");

        let fresh = detail_impl(&db, "op-cas").unwrap();
        let fresh_token = fresh.original_revision.as_deref().unwrap();
        // Title-only change is material even when the stored updated_at stays unchanged.
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET title='另一窗口标题' WHERE id='c1'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(apply_merged_impl(&db, "op-cas", "误覆盖", "合并正文", Some(fresh_token)).is_err());
        let fresh = detail_impl(&db, "op-cas").unwrap();
        assert_eq!(fresh.original_title, "另一窗口标题");
        assert_eq!(fresh.item.status, "pending");
        apply_merged_impl(
            &db,
            "op-cas",
            "新确认标题",
            "新确认合并稿",
            fresh.original_revision.as_deref(),
        )
        .unwrap();
        let done = detail_impl(&db, "op-cas").unwrap();
        assert_eq!(done.item.status, "applied");
        assert_eq!(done.original_content, fresh.original_content);
        assert_eq!(done.item.original_source, "pre_apply_snapshot");
    }


    #[test]
    fn pre_apply_receipt_preserves_exact_original_even_after_revision_and_chapter_deletion() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        let old = "  旧稿\r\n\r\n末尾  \r\n";
        db.with_transaction(|conn| {
            conn.execute("UPDATE novel_chapters SET content=?1 WHERE id='c1'", [old])?;
            Ok(())
        }).unwrap();
        push_draft(&db, "receipt", "新标题", "新稿", 1000, 1);
        let before = detail_impl(&db, "receipt").unwrap();
        apply_impl(&db, "receipt", true, before.original_revision.as_deref()).unwrap();
        let done = detail_impl(&db, "receipt").unwrap();
        assert_eq!(done.item.original_source, "pre_apply_snapshot");
        assert!(!done.item.original_exists);
        assert!(done.original_revision.is_none());
        assert_eq!(done.original_title, "第一章");
        assert_eq!(done.original_content.as_bytes(), old.as_bytes());
        assert_eq!(done.original_sha256.as_deref(), Some(content_sha256(old).as_str()));
        let revision_id = done.item.pre_apply_revision_id.unwrap();
        db.with_transaction(|conn| {
            let saved: (String, String) = conn.query_row(
                "SELECT content,source FROM novel_manuscript_revisions WHERE id=?1 AND chapter_id='c1' AND project_id='p1'",
                [&revision_id], |r| Ok((r.get(0)?,r.get(1)?)))?;
            assert_eq!(saved, (old.into(), "milestone".into()));
            conn.execute("UPDATE novel_chapters SET title='又改标题',content='后续稿' WHERE id='c1'", [])?;
            Ok(())
        }).unwrap();
        assert_eq!(detail_impl(&db,"receipt").unwrap().original_content,old);
        assert!(apply_impl(&db,"receipt",true,before.original_revision.as_deref()).is_err());
        db.with_transaction(|conn| {
            let count:i64=conn.query_row("SELECT COUNT(*) FROM novel_manuscript_revisions WHERE chapter_id='c1'",[],|r|r.get(0))?;
            assert_eq!(count,1);
            conn.execute("DELETE FROM novel_manuscript_revisions WHERE id=?1",[&revision_id])?;
            conn.execute("DELETE FROM novel_chapters WHERE id='c1'",[])?;
            Ok(())
        }).unwrap();
        let historic = detail_impl(&db,"receipt").unwrap();
        assert_eq!(historic.original_content,old);
        assert_eq!(historic.item.original_availability,"deleted");
        assert_eq!(historic.item.original_source,"pre_apply_snapshot");
        assert_eq!(historic.item.pre_apply_revision_id.as_deref(),Some(revision_id.as_str()));
    }

    #[test]
    fn failed_body_write_rolls_back_pre_apply_snapshot_and_receipt() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db,"rollback","手机标题","手机稿",1000,1);
        let before=detail_impl(&db,"rollback").unwrap();
        db.with_transaction(|conn| {
            conn.execute_batch("CREATE TRIGGER reject_draft_body BEFORE UPDATE OF content ON novel_chapters
              WHEN NEW.id='c1' BEGIN SELECT RAISE(ABORT,'injected draft body failure'); END;")?;
            Ok(())
        }).unwrap();
        assert!(apply_impl(&db,"rollback",true,before.original_revision.as_deref()).is_err());
        let after=detail_impl(&db,"rollback").unwrap();
        assert_eq!(after.item.status,"pending");
        assert_eq!(after.original_content,before.original_content);
        assert_eq!(after.original_title,before.original_title);
        assert_eq!(after.original_revision,before.original_revision);
        assert!(after.item.pre_apply_revision_id.is_none());
        db.with_read(|conn| {
            let count:i64=conn.query_row("SELECT COUNT(*) FROM novel_manuscript_revisions WHERE chapter_id='c1'",[],|r|r.get(0))?;
            assert_eq!(count,0);
            Ok(())
        }).unwrap();
    }

    #[test]
    fn legacy_resolved_and_archived_pending_do_not_use_current_body_as_historical_original() {
        let db=Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db,"legacy","手机标题","手机稿",1000,1);
        db.with_transaction(|conn| {
            conn.execute("UPDATE novel_draft_inbox SET status='applied' WHERE id='legacy'",[])?;
            Ok(())
        }).unwrap();
        let legacy=detail_impl(&db,"legacy").unwrap();
        assert_eq!(legacy.item.original_source,"unavailable");
        assert_eq!(legacy.original_content,"");
        assert!(legacy.original_sha256.is_none());
        push_draft(&db,"archived","新手机标题","新手机稿",2000,1);
        db.with_transaction(|conn| {
            conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='p1'",[])?;
            Ok(())
        }).unwrap();
        let archived=detail_impl(&db,"archived").unwrap();
        assert_eq!(archived.item.original_availability,"archived");
        assert_eq!(archived.item.original_source,"archived");
        assert!(!archived.item.original_exists);
        assert!(archived.original_revision.is_none());
        assert!(apply_impl(&db,"archived",true,None).is_err());
        assert!(apply_merged_impl(&db,"archived","新稿","正文",None).is_err());
    }


    #[test]
    fn earlier_pending_receipt_after_chapter_merge_remains_readable_but_ineligible() {
        let db=Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db,"pending-retired","手机标题","手机稿",1000,1);
        let initial=detail_impl(&db,"pending-retired").unwrap();
        db.with_transaction(|conn| {
            conn.execute("INSERT INTO novel_chapters
                (id,project_id,title,content,word_count,sort_order,created_at,updated_at)
                VALUES ('target','p1','目标','目标正文',4,1,'2026-12-20T08:00:00Z','2026-12-20T08:00:00Z')",[])?;
            let actor=crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
            let snapshot=|chapter,body| crate::commands::novel_revisions::insert_revision_record(
                conn,"p1",chapter,body,"milestone","test",true,&actor);
            let source_before=snapshot("c1","旧的正文")?.id;
            let target_before=snapshot("target","目标正文")?.id;
            let target_after=snapshot("target","目标正文\n\n旧的正文")?.id;
            conn.execute("INSERT INTO novel_chapter_merges (id,project_id,source_chapter_id,target_chapter_id,
                target_title,source_title,target_volume_title,source_volume_title,target_before_revision_id,
                source_before_revision_id,target_after_revision_id,separator,join_offset_scalar,join_offset_utf16,created_at)
                VALUES ('merge','p1','c1','target','目标','第一章','','',?1,?2,?3,char(10)||char(10),6,6,'2026-12-20T08:00:00Z')",
                params![target_before,source_before,target_after])?;
            Ok(())
        }).unwrap();
        let after=detail_impl(&db,"pending-retired").unwrap();
        assert_eq!(after.item.original_source,"retired");
        assert_eq!(after.item.original_availability,"retired");
        assert_eq!(after.original_content,initial.original_content);
        assert_eq!(after.content,initial.content);
        assert!(!after.item.original_exists);
        assert!(after.original_revision.is_none());
        assert!(apply_impl(&db,"pending-retired",true,initial.original_revision.as_deref()).is_err());
        assert!(apply_merged_impl(&db,"pending-retired","误写","误写",initial.original_revision.as_deref()).is_err());
        assert_eq!(detail_impl(&db,"pending-retired").unwrap().item.status,"pending");
    }

    #[test]
    fn known_baseline_detects_same_millisecond_change_but_preserves_line_ending_equivalence() {
        let db=Db::open_in_memory().unwrap();
        seed_novel(&db);
        let base=crate::mobile_sync::sync::iso_to_ms("2026-12-20T08:00:00.000Z").unwrap();
        push_draft(&db,"same-ms","手机标题","手机稿",1000,base);
        db.with_transaction(|conn| {
            conn.execute("UPDATE novel_draft_inbox SET base_content=?1 WHERE id='same-ms'",["  甲\n\n乙  "])?;
            conn.execute("UPDATE novel_chapters SET content=?1 WHERE id='c1'",["  甲\r\n\r\n乙  "])?;
            Ok(())
        }).unwrap();
        assert!(!detail_impl(&db,"same-ms").unwrap().item.has_conflict);
        db.with_transaction(|conn| {
            conn.execute("UPDATE novel_chapters SET content=?1 WHERE id='c1'",["甲\n\n乙  "])?;
            Ok(())
        }).unwrap();
        let changed=detail_impl(&db,"same-ms").unwrap();
        assert!(changed.item.has_conflict);
        assert!(apply_impl(&db,"same-ms",false,changed.original_revision.as_deref()).is_err());
    }

    fn set_original_at_same_time(db: &Db, body: &str) {
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET content=?1,word_count=?2,content_sha256=?3 WHERE id='c1'",
                params![body, count_content_words(body), content_sha256(body)],
            )?;
            Ok(())
        }).unwrap();
    }

    fn assert_original_and_history(db: &Db, body: &str, snapshots: i64) {
        db.with_read(|conn| {
            let actual: (String, i64) = conn.query_row(
                "SELECT content,(SELECT COUNT(*) FROM novel_manuscript_revisions WHERE chapter_id='c1')
                 FROM novel_chapters WHERE id='c1'", [], |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            assert_eq!(actual, (body.to_string(), snapshots));
            Ok(())
        }).unwrap();
    }

    #[test]
    fn mobile_baseline_accepts_only_exact_or_fully_converted_desktop_text() {
        let raw = "\t甲\r\n乙\r　\n";
        let wire = "\t甲\n乙\n　\n";
        assert!(matches_mobile_baseline(raw, raw));
        assert!(matches_mobile_baseline(raw, wire));
        assert!(matches_mobile_baseline("\r\r\n\n\r", "\n\n\n\n"));
        assert!(!matches_mobile_baseline(wire, raw));
        assert!(!matches_mobile_baseline("甲\n乙", "甲\r\n乙"));
        assert!(!matches_mobile_baseline("甲\r\n乙\r\n丙", "甲\n乙\r\n丙"));
        for changed in [
            "\t甲\n乙\r　\n",
            "甲\n乙\n　\n",
            "\t甲\n乙\n \n",
            "\t甲\n乙\n　",
        ] {
            assert!(!matches_mobile_baseline(raw, changed), "{changed:?}");
        }
    }

    #[test]
    fn wire_equivalence_preserves_exact_preview_snapshot_and_restore() {
        use crate::mobile_sync::sync::apply_push;
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        let before = "\t甲\r\n乙\r　\n";
        let after = "\t甲\r乙\r\n　\n";
        let wire = "\t甲\n乙\n　\n";
        set_original_at_same_time(&db, before);
        let mut op = scoped_draft_op("wire", "p1", "c1", wire);
        op.patch.insert("baseContent".into(), json!(wire));
        let timestamp = crate::mobile_sync::sync::iso_to_ms("2026-12-20T08:00:00.000Z").unwrap();
        op.patch.insert("baseUpdatedAt".into(), json!(timestamp));
        assert_eq!(apply_push(&db, "phone", &[op]).unwrap().ack, vec!["wire"]);
        let initial = detail_impl(&db, "wire").unwrap();
        assert!(!initial.item.has_conflict);
        let stale = initial.original_revision.as_deref().unwrap();

        // Same timestamp, same transmitted baseline, different desktop bytes.
        set_original_at_same_time(&db, after);
        assert!(matches!(
            apply_impl(&db, "wire", true, Some(stale)),
            Err(AppError::Conflict(_))
        ));
        assert!(matches!(
            apply_merged_impl(&db, "wire", "标题", "合并", Some(stale)),
            Err(AppError::Conflict(_))
        ));
        assert_original_and_history(&db, after, 0);
        let fresh = detail_impl(&db, "wire").unwrap();
        assert_ne!(initial.original_revision, fresh.original_revision);
        assert!(!fresh.item.has_conflict);
        assert!(!list_impl(&db, None, false).unwrap().items[0].has_conflict);
        let result = apply_impl(&db, "wire", false, fresh.original_revision.as_deref()).unwrap();
        let done = detail_impl(&db, "wire").unwrap();
        assert_eq!(done.item.status, "applied");
        assert_eq!(done.original_content, after);
        assert_eq!(done.original_sha256, Some(content_sha256(after)));
        assert_eq!(done.base_content, wire);
        assert_eq!(result.content_sha256, content_sha256(wire));
        crate::commands::novel_revisions::revision_restore_impl(
            &db,
            "p1",
            done.item.pre_apply_revision_id.as_deref().unwrap(),
            &result.content_sha256,
        )
        .unwrap();
        assert_original_and_history(&db, after, 2);
    }

    #[test]
    fn reverse_crlf_requires_confirmation_and_resolved_replay_stays_exact() {
        use crate::mobile_sync::sync::apply_push;
        let desktop = "甲\n乙";
        let baseline = "甲\r\n乙";
        for mode in ["applied", "merged", "rejected"] {
            let db = Db::open_in_memory().unwrap();
            seed_novel(&db);
            set_original_at_same_time(&db, desktop);
            let mut op = scoped_draft_op("raw", "p1", "c1", "新\n稿");
            op.patch.insert("baseContent".into(), json!(baseline));
            let push =
                |input: &SyncOp| apply_push(&db, "phone", std::slice::from_ref(input)).unwrap();
            assert_eq!(push(&op).ack, vec!["raw"]);
            let preview = detail_impl(&db, "raw").unwrap();
            assert!(preview.item.has_conflict);
            assert!(list_impl(&db, None, false).unwrap().items[0].has_conflict);
            let token = preview.original_revision.as_deref();
            assert!(matches!(
                apply_impl(&db, "raw", false, token),
                Err(AppError::Conflict(_))
            ));
            let expected = match mode {
                "applied" => {
                    apply_impl(&db, "raw", true, token).unwrap();
                    "新\n稿"
                }
                "merged" => {
                    apply_merged_impl(&db, "raw", "合并标题", "合并稿", token).unwrap();
                    "合并稿"
                }
                _ => {
                    reject_impl(&db, "raw", Some("暂不采用"), None).unwrap();
                    desktop
                }
            };
            let done = detail_impl(&db, "raw").unwrap();
            let retry = push(&op);
            assert_eq!(retry.ack, vec!["raw"]);
            assert!(retry.conflicts.is_empty());
            for (field, value) in [("baseContent", desktop), ("content", "新\r\n稿")] {
                let mut changed = op.clone();
                changed.patch.insert(field.into(), json!(value));
                let response = push(&changed);
                assert!(response.ack.is_empty());
                assert_eq!(response.conflicts.len(), 1);
                assert_eq!(response.conflicts[0].op_id, "raw");
                assert_eq!(response.conflicts[0].reason, "invalid_patch");
            }
            let replay = detail_impl(&db, "raw").unwrap();
            let rejected = mode == "rejected";
            let status = if rejected { "rejected" } else { "applied" };
            let reason = if rejected { "暂不采用" } else { mode };
            assert_eq!(replay.item.status, status);
            assert_eq!(replay.item.resolution_reason.as_deref(), Some(reason));
            assert!(replay.original_revision.is_none());
            assert_eq!(replay.item.pre_apply_revision_id.is_some(), !rejected);
            assert_eq!(replay.item.merged, mode == "merged");
            assert_eq!(replay.item.resolved_at, done.item.resolved_at);
            assert_eq!(
                replay.item.pre_apply_revision_id,
                done.item.pre_apply_revision_id
            );
            assert_eq!(replay.base_content, baseline);
            assert_eq!(replay.content, "新\n稿");
            assert_eq!(replay.original_content, if rejected { "" } else { desktop });
            assert_original_and_history(&db, expected, i64::from(!rejected));
        }
    }

    #[test]
    fn delayed_old_mobile_draft_cannot_replace_newer_inbox_snapshot() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db, "new-op", "新稿", "最新正文", 2000, 1);
        push_draft(&db, "old-op", "旧稿", "迟到正文", 1000, 1);
        push_draft(&db, "same-time-op", "同时间稿", "无法证明更新", 2000, 1);
        let items = list_impl(&db, Some("p1".into()), false).unwrap().items;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "new-op");
        assert_eq!(detail_impl(&db, "new-op").unwrap().content, "最新正文");
        db.with_conn(|conn| {
            let row: (String, String) = conn.query_row(
                "SELECT status,content FROM novel_draft_inbox WHERE id='old-op'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            assert_eq!(row, ("superseded".into(), "迟到正文".into()));
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn durable_inbox_id_prevents_reactivation_after_sync_ops_is_cleared() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db, "same-op", "标题", "同一快照", 1000, 1);
        let original = detail_impl(&db, "same-op").unwrap();
        apply_impl(&db, "same-op", true, original.original_revision.as_deref()).unwrap();
        let resolved = detail_impl(&db, "same-op").unwrap().item.resolved_at;
        db.with_conn(|conn| {
            conn.execute("DELETE FROM sync_ops", [])?;
            Ok(())
        })
        .unwrap();
        push_draft(&db, "same-op", "标题", "同一快照", 1000, 1);
        let replay = detail_impl(&db, "same-op").unwrap();
        assert_eq!(replay.item.status, "applied");
        assert_eq!(replay.item.resolved_at, resolved);
        assert!(list_impl(&db, Some("p1".into()), false)
            .unwrap()
            .items
            .is_empty());
        push_draft(&db, "older-op", "旧标题", "更早稿", 999, 1);
        assert!(list_impl(&db, Some("p1".into()), false)
            .unwrap()
            .items
            .is_empty());
    }

    #[test]
    fn malformed_draft_content_or_baseline_cannot_supersede_pending_snapshot() {
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        push_draft(&db, "saved-op", "章", "必须保留", 1000, 1);
        let valid = Map::from_iter([
            ("projectId".into(), json!("p1")),
            ("chapterId".into(), json!("c1")),
            ("title".into(), json!("章")),
            ("content".into(), json!("新稿")),
            ("draftSavedAt".into(), json!(2000)),
            ("sentAt".into(), json!(2000)),
            ("baseUpdatedAt".into(), json!(1)),
        ]);
        let mut no_content = valid.clone();
        no_content.remove("content");
        let mut wrong_content = valid.clone();
        wrong_content.insert("content".into(), json!({"bad":true}));
        let mut wrong_base = valid.clone();
        wrong_base.insert("baseUpdatedAt".into(), json!("invalid"));
        for (index, patch) in [no_content, wrong_content, wrong_base]
            .into_iter()
            .enumerate()
        {
            let op = SyncOp {
                op_id: format!("invalid-{index}"),
                entity: "novel_draft".into(),
                id: "p1:c1".into(),
                base_rev: 0,
                patch,
                deleted: false,
                base_fields: Map::new(),
            };
            db.with_transaction(|conn| {
                let mut ack = Vec::new();
                let mut conflicts = Vec::new();
                apply_novel_draft_op(conn, "device-1", &op, &mut ack, &mut conflicts)?;
                assert!(ack.is_empty());
                assert_eq!(conflicts[0].reason, "invalid_patch");
                Ok(())
            })
            .unwrap();
        }
        let pending = list_impl(&db, Some("p1".into()), false).unwrap();
        assert_eq!(pending.items.len(), 1);
        assert_eq!(pending.items[0].id, "saved-op");
        assert_eq!(detail_impl(&db, "saved-op").unwrap().content, "必须保留");
    }

    fn scoped_draft_op(id: &str, project: &str, chapter: &str, content: &str) -> SyncOp {
        SyncOp {
            op_id: id.into(),
            entity: "novel_draft".into(),
            id: format!("{project}:{chapter}"),
            base_rev: 0,
            patch: Map::from_iter([
                ("projectId".into(), json!(project)),
                ("chapterId".into(), json!(chapter)),
                ("title".into(), json!("新章")),
                ("content".into(), json!(content)),
                ("draftSavedAt".into(), json!(2000)),
                ("sentAt".into(), json!(2000)),
            ]),
            deleted: false,
            base_fields: Map::new(),
        }
    }


    // Actual portable bundle and restore pipeline, not a mocked importer. Each
    // test owns a unique temporary directory and synthetic in-memory source.
    struct DraftBackupScratch(std::path::PathBuf);
    impl DraftBackupScratch {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("td-draft-receipt-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for DraftBackupScratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const RECEIPT_COLUMNS: [&str; 5] = [
        "pre_apply_revision_id", "pre_apply_title", "pre_apply_content",
        "pre_apply_sha256", "pre_apply_updated_at",
    ];

    #[test]
    fn current_receipt_roundtrips_full_and_quick_after_revision_and_chapter_deleted() {
        use crate::commands::backup::{self, BackupKind, BackupSources};
        use crate::commands::restore::{restore_bundle, RestoreOptions, RestoreState};

        let source = Db::open_in_memory().unwrap();
        seed_novel(&source);
        let original = "  合成原稿\r\n\r\n结尾空白  \r\n";
        source.with_transaction(|conn| {
            conn.execute("UPDATE novel_chapters SET title='原稿标题',content=?1 WHERE id='c1'", [original])?;
            // An independent project provides a real second scope, not just a missing id.
            conn.execute("INSERT INTO workspace_projects
                (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
                SELECT 'p2','另一作品','novel','active',root_path,dev_project_id,note,created_at,updated_at
                FROM workspace_projects WHERE id='p1'", [])?;
            conn.execute("INSERT INTO novel_chapters
                (id,project_id,title,content,word_count,sort_order,created_at,updated_at)
                VALUES ('c2','p2','另一章节','另一作品正文',6,0,'2026-12-20T08:00:00Z','2026-12-20T08:00:00Z')", [])?;
            let op = scoped_draft_op("other-scope", "p2", "c2", "另一作品草稿");
            let (mut ack, mut conflicts) = (Vec::new(), Vec::new());
            apply_novel_draft_op(conn, "device-2", &op, &mut ack, &mut conflicts)?;
            assert_eq!(ack, vec!["other-scope"]);
            assert!(conflicts.is_empty());
            Ok(())
        }).unwrap();
        push_draft(&source, "backup-receipt", "手机标题", "手机正文", 1000, 1);
        let before = detail_impl(&source, "backup-receipt").unwrap();
        apply_impl(&source, "backup-receipt", true, before.original_revision.as_deref()).unwrap();
        let applied = detail_impl(&source, "backup-receipt").unwrap();
        let revision_id = applied.item.pre_apply_revision_id.clone().unwrap();
        source.with_transaction(|conn| {
            conn.execute("DELETE FROM novel_manuscript_revisions WHERE id=?1", [&revision_id])?;
            conn.execute("DELETE FROM novel_chapters WHERE id='c1'", [])?;
            Ok(())
        }).unwrap();
        let expected = serde_json::to_value(detail_impl(&source, "backup-receipt").unwrap()).unwrap();
        let original_hash = content_sha256(original);
        let scratch = DraftBackupScratch::new();
        for kind in [BackupKind::Full, BackupKind::Quick] {
            let bundle = scratch.0.join(format!("{}.jsonl", kind.as_str()));
            let written = backup::write_bundle(&source, BackupSources::default(), &bundle, kind).unwrap();
            assert_eq!(written.counts["novel_draft_inbox"], 2);
            let read = backup::read_bundle(&bundle, &scratch.0.join(format!("read-{}", kind.as_str()))).unwrap();
            let mut matched = 0;
            backup::for_each_spilled_row(&read.rows_dir, "novel_draft_inbox", |_, row| {
                if row["id"] == "backup-receipt" {
                    matched += 1;
                    assert_eq!(row["project_id"], "p1");
                    assert_eq!(row["chapter_id"], "c1");
                    assert_eq!(row["pre_apply_revision_id"], revision_id);
                    assert_eq!(row["pre_apply_title"], "原稿标题");
                    assert_eq!(row["pre_apply_content"].as_str().unwrap().as_bytes(), original.as_bytes());
                    assert_eq!(row["pre_apply_sha256"], original_hash);
                    assert_eq!(row["pre_apply_updated_at"], "2026-12-20T08:00:00.000Z");
                }
                Ok(())
            }).unwrap();
            assert_eq!(matched, 1);
            let target_dir = scratch.0.join(format!("target-{}", kind.as_str()));
            std::fs::create_dir(&target_dir).unwrap();
            let target_path = target_dir.join("restore.db");
            let target = Db::open(&target_path).unwrap();
            let result = restore_bundle(&target_dir, &target, &bundle, &RestoreOptions {
                allow_partial: kind == BackupKind::Quick, ..Default::default()
            }).unwrap();
            assert_eq!(result.state, RestoreState::Completed);
            drop(target);
            let target = Db::open(&target_path).unwrap();
            assert_eq!(serde_json::to_value(detail_impl(&target, "backup-receipt").unwrap()).unwrap(), expected);
            let own = list_impl(&target, Some("p1".into()), true).unwrap();
            let other = list_impl(&target, Some("p2".into()), true).unwrap();
            assert_eq!(own.items.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(), ["backup-receipt"]);
            assert_eq!(other.items.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(), ["other-scope"]);
        }
    }

    #[test]
    fn pre_v179_bundle_column_shape_restores_null_receipt_without_fabricated_original() {
        use crate::commands::backup::{self, BackupKind, BackupSources};
        use crate::commands::restore::{restore_bundle, RestoreOptions, RestoreState};

        let source = Db::open_in_memory().unwrap();
        seed_novel(&source);
        push_draft(&source, "legacy-applied", "历史手机标题", "历史手机正文", 1000, 1);
        source.with_transaction(|conn| {
            conn.execute("UPDATE novel_draft_inbox SET status='applied',resolved_at=2000 WHERE id='legacy-applied'", [])?;
            conn.execute("UPDATE novel_chapters SET content='后来的电脑正文' WHERE id='c1'", [])?;
            // The exact v178 table shape, only on this synthetic source. The
            // real writer reads the actual schema; no forged integrity/checksum.
            for column in RECEIPT_COLUMNS {
                conn.execute_batch(&format!("ALTER TABLE novel_draft_inbox DROP COLUMN {column};"))?;
            }
            Ok(())
        }).unwrap();
        let scratch = DraftBackupScratch::new();
        for kind in [BackupKind::Full, BackupKind::Quick] {
            let bundle = scratch.0.join(format!("legacy-{}.jsonl", kind.as_str()));
            backup::write_bundle(&source, BackupSources::default(), &bundle, kind).unwrap();
            let read = backup::read_bundle(&bundle, &scratch.0.join(format!("read-{}", kind.as_str()))).unwrap();
            let mut matched = 0;
            backup::for_each_spilled_row(&read.rows_dir, "novel_draft_inbox", |_, row| {
                if row["id"] == "legacy-applied" {
                    matched += 1;
                    assert!(RECEIPT_COLUMNS.iter().all(|name| row.get(*name).is_none()));
                }
                Ok(())
            }).unwrap();
            assert_eq!(matched, 1);
            let target_dir = scratch.0.join(format!("target-{}", kind.as_str()));
            std::fs::create_dir(&target_dir).unwrap();
            let target = Db::open(&target_dir.join("restore.db")).unwrap();
            let result = restore_bundle(&target_dir, &target, &bundle, &RestoreOptions {
                allow_partial: kind == BackupKind::Quick, ..Default::default()
            }).unwrap();
            assert_eq!(result.state, RestoreState::Completed);
            let legacy = detail_impl(&target, "legacy-applied").unwrap();
            assert_eq!(legacy.item.original_source, "unavailable");
            assert_eq!(legacy.original_content, "");
            assert_eq!(legacy.content, "历史手机正文");
            assert!(legacy.item.pre_apply_revision_id.is_none());
            assert!(legacy.original_sha256.is_none());
            target.with_read(|conn| {
                let null_receipt: bool = conn.query_row(
                    "SELECT pre_apply_revision_id IS NULL AND pre_apply_title IS NULL
                     AND pre_apply_content IS NULL AND pre_apply_sha256 IS NULL
                     AND pre_apply_updated_at IS NULL FROM novel_draft_inbox WHERE id='legacy-applied'",
                    [], |row| row.get(0),
                )?;
                assert!(null_receipt);
                let live: String = conn.query_row("SELECT content FROM novel_chapters WHERE id='c1'", [], |r| r.get(0))?;
                assert_eq!(live, "后来的电脑正文");
                Ok(())
            }).unwrap();
        }
    }


    #[test]
    fn large_receipts_backup_split_into_readable_sections_and_keep_existing_bundle_on_single_row_limit() {
        use crate::commands::backup::{self, BackupKind, BackupSources};
        let source = Db::open_in_memory().unwrap();
        seed_novel(&source);
        // Each of three source texts is <8 MiB, but escaped JSON across the
        // three receipts exceeds the legacy 16 MiB per-section bound.
        let payload = "汉\r\n\"\\".repeat(720_000);
        let mut expected = std::collections::BTreeMap::new();
        for i in 0..3 {
            let id = format!("large-{i}");
            let original = format!("{i}{payload}");
            let hash = content_sha256(&original);
            expected.insert(id.clone(), hash);
            source.with_transaction(|conn| {
                conn.execute("UPDATE novel_chapters SET content=?1,word_count=?2 WHERE id='c1'",
                    params![original, count_content_words(&original)])?;
                Ok(())
            }).unwrap();
            push_draft(&source, &id, "手机标题", "小手机稿", 1000 + i, 1);
            let pending = detail_impl(&source, &id).unwrap();
            apply_impl(&source, &id, true, pending.original_revision.as_deref()).unwrap();
        }
        let scratch = DraftBackupScratch::new();
        for kind in [BackupKind::Full, BackupKind::Quick] {
            let file = scratch.0.join(format!("large-{}.jsonl", kind.as_str()));
            let written = backup::write_bundle(&source, BackupSources::default(), &file, kind).unwrap();
            assert_eq!(written.counts["novel_draft_inbox"], 3);
            let read = backup::read_bundle(&file, &scratch.0.join(format!("large-{}", kind.as_str()))).unwrap();
            let mut actual = std::collections::BTreeMap::new();
            backup::for_each_spilled_row(&read.rows_dir, "novel_draft_inbox", |_, row| {
                let content = row["pre_apply_content"].as_str().unwrap();
                let hash = content_sha256(content);
                assert_eq!(row["pre_apply_sha256"], hash);
                actual.insert(row["id"].as_str().unwrap().to_owned(), hash);
                Ok(())
            }).unwrap();
            assert_eq!(actual, expected);
        }
        // An individually oversized serialized row cannot be split inside a
        // v1 section. A failed export must not replace a previously valid
        // bundle. Use a separate synthetic DB to isolate the boundary case.
        let over = Db::open_in_memory().unwrap();
        seed_novel(&over);
        let file = scratch.0.join("existing.jsonl");
        backup::write_bundle(&over, BackupSources::default(), &file, BackupKind::Full).unwrap();
        let valid = std::fs::read(&file).unwrap();
        let body = "\"".repeat(8 * 1024 * 1024);
        over.with_transaction(|conn| {
            conn.execute("UPDATE novel_chapters SET content=?1 WHERE id='c1'", [&body])?;
            Ok(())
        }).unwrap();
        push_draft(&over, "single-limit", "手机标题", "手机稿", 1000, 1);
        let pending = detail_impl(&over, "single-limit").unwrap();
        apply_impl(&over, "single-limit", true, pending.original_revision.as_deref()).unwrap();
        let error = backup::write_bundle(&over, BackupSources::default(), &file, BackupKind::Full).unwrap_err().to_string();
        assert!(error.contains("novel_draft_inbox") && error.contains("单条记录"), "{error}");
        assert_eq!(std::fs::read(&file).unwrap(), valid);
        backup::read_bundle(&file, &scratch.0.join("valid-after-failed-export")).unwrap();
    }

    #[test]
    fn new_novel_draft_requires_exact_active_novel_chapter_and_replay_survives_deletion() {
        use crate::mobile_sync::sync::apply_push;
        let db = Db::open_in_memory().unwrap();
        seed_novel(&db);
        db.with_transaction(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects
                   (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
                 SELECT 'p2','别的书','novel','active',root_path,dev_project_id,note,created_at,updated_at
                 FROM workspace_projects WHERE id='p1'",
                [],
            )?;
            conn.execute(
                "INSERT INTO workspace_projects
                   (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
                 SELECT 'p3','非小说','general','active',root_path,dev_project_id,note,created_at,updated_at
                 FROM workspace_projects WHERE id='p1'",
                [],
            )?;
            conn.execute(
                "INSERT INTO novel_chapters
                   (id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at)
                 SELECT 'c3','p3',NULL,title,content,word_count,sort_order,created_at,updated_at
                 FROM novel_chapters WHERE id='c1'",
                [],
            )?;
            conn.execute(
                "INSERT INTO sync_ops(op_id,device_id,applied_at) VALUES ('used-by-other-op','phone-a','1')",
                [],
            )?;
            Ok(())
        }).unwrap();
        for (index, (project, chapter)) in [
            ("missing-project", "c1"),
            ("p2", "c1"),
            ("p1", "missing-chapter"),
            ("p3", "c3"),
        ]
        .into_iter()
        .enumerate()
        {
            let result = apply_push(
                &db,
                "phone-a",
                &[scoped_draft_op(
                    &format!("bad-{index}"),
                    project,
                    chapter,
                    "不可接收",
                )],
            )
            .unwrap();
            assert!(result.ack.is_empty());
            assert_eq!(result.conflicts[0].reason, "record_missing");
        }
        let mut wrong_id = scoped_draft_op("wrong-id", "p1", "c1", "不可接收");
        wrong_id.id = "p2:c1".into();
        for invalid in [
            wrong_id,
            scoped_draft_op("used-by-other-op", "p1", "c1", "不可接收"),
        ] {
            let result = apply_push(&db, "phone-a", &[invalid]).unwrap();
            assert!(result.ack.is_empty());
            assert_eq!(result.conflicts[0].reason, "invalid_patch");
        }
        let accepted = scoped_draft_op("accepted", "p1", "c1", "已受理正文");
        assert_eq!(
            apply_push(&db, "phone-a", &[accepted]).unwrap().ack,
            vec!["accepted".to_string()]
        );
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET status='archived' WHERE id='p1'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(apply_push(
            &db,
            "phone-a",
            &[scoped_draft_op("archived", "p1", "c1", "不可接收"),]
        )
        .unwrap()
        .ack
        .is_empty());
        db.with_transaction(|conn| {
            conn.execute("UPDATE novel_draft_inbox SET status='rejected',resolved_at=123 WHERE id='accepted'", [])?;
            conn.execute("DELETE FROM novel_chapters WHERE id='c1'", [])?;
            Ok(())
        }).unwrap();
        let replay = || scoped_draft_op("accepted", "p1", "c1", "已受理正文");
        assert_eq!(
            apply_push(&db, "phone-a", &[replay()]).unwrap().ack,
            vec!["accepted".to_string()]
        );
        let changed = apply_push(
            &db,
            "phone-a",
            &[scoped_draft_op("accepted", "p1", "c1", "伪造正文")],
        )
        .unwrap();
        assert!(changed.ack.is_empty());
        assert_eq!(changed.conflicts[0].reason, "invalid_patch");
        let foreign = apply_push(&db, "phone-b", &[replay()]).unwrap();
        assert!(foreign.ack.is_empty());
        assert_eq!(foreign.conflicts[0].reason, "permission_denied");
        db.with_transaction(|conn| {
            conn.execute("DELETE FROM sync_ops", [])?;
            Ok(())
        })
        .unwrap();
        assert_eq!(
            apply_push(&db, "phone-a", &[replay()]).unwrap().ack,
            vec!["accepted".to_string()]
        );
        db.with_conn(|conn| {
            let row: (i64, String, String, i64) = conn.query_row(
                "SELECT COUNT(*),content,status,resolved_at FROM novel_draft_inbox",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )?;
            assert_eq!(row, (1, "已受理正文".into(), "rejected".into(), 123));
            Ok(())
        })
        .unwrap();
    }
}
