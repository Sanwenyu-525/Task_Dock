//! 小说草稿回传（手机 push → 桌面端「待接收草稿」收件箱，v171）。
//!
//! 边界：
//! - 实体 `novel_draft` 只写入独立的 `novel_draft_inbox` 收件箱表，绝不直接改
//!   `novel_chapters`（原稿只能由用户在收件箱审阅后显式套用）；
//! - 同章只保留最新一条待接收快照：新快照到达时把旧的 pending 标记为 superseded，
//!   已套用 / 已退回的历史记录保持不动；
//! - 快照 id 使用客户端幂等 op_id：重试同一 op 在 `sync_ops` 就返回 ack，不会重复入列；
//! - 字段名沿用同步协议 camelCase，时间一律 epoch ms；`baseUpdatedAt` 是手机编辑时
//!   拿到的原稿更新时间，用于桌面端提示「原稿已更新」冲突，不在这里自动合并。

use std::collections::HashMap;

use super::*;

/// 单章草稿标题上限与手机端 `DRAFT_TITLE_MAX` 保持一致。
const MAX_DRAFT_TITLE_CHARS: usize = 80;
/// 单章草稿正文上限与手机端 `DRAFT_CONTENT_MAX` 保持一致。
const MAX_DRAFT_CONTENT_CHARS: usize = 200_000;
/// 手机编辑时上传的原稿基线正文上限（契约 §2）；空串合法（无基线）。
const MAX_BASE_CONTENT_CHARS: usize = 200_000;
/// 一条草稿关联的审校意见 id 数量上限与单个 id 长度上限（契约 §2）。
const MAX_REVIEW_ISSUE_IDS: usize = 20;
const MAX_REVIEW_ISSUE_ID_CHARS: usize = 120;

/// v171：手机小说草稿待接收收件箱。
///
/// 没有硬外键：原章节被删除后，收件箱仍保留待接收快照供用户查看 / 退回；
/// 备份恢复顺序在 `commands/backup/schema.rs` 中登记为 `workspace_projects`、
/// `novel_chapters` 之后。
pub const MIGRATION_171: (i64, &str) = (
    171,
    r#"
CREATE TABLE IF NOT EXISTS novel_draft_inbox (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  word_count INTEGER NOT NULL DEFAULT 0,
  draft_saved_at INTEGER NOT NULL,
  base_updated_at INTEGER,
  sent_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'applied', 'rejected', 'superseded')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_novel_draft_inbox_status
  ON novel_draft_inbox(status, sent_at DESC);
CREATE INDEX IF NOT EXISTS idx_novel_draft_inbox_chapter
  ON novel_draft_inbox(chapter_id, status, sent_at DESC);
"#,
);

/// v172：第二批 E–H 原型接入（2026-12-23 共享契约）。
///
/// - `novel_draft_inbox` 增加手机编辑基线正文、关联审校意见、处理原因/备注、
///   是否合并套用五列；旧记录由列默认值兜底（`base_content=''`、
///   `review_issue_ids='[]'`、`resolution_*=''`、`merged=0`）。
/// - `novel_mobile_snapshots` 保存桌面端推送给手机的设定/审校快照整包
///   （`payload` 为 JSON 字符串），由 `novel_mobile_companion_push` 写入，
///   并通过 `novel_companion` 同步实体下发。
pub const MIGRATION_172: (i64, &str) = (
    172,
    r#"
ALTER TABLE novel_draft_inbox ADD COLUMN base_content TEXT NOT NULL DEFAULT '';
ALTER TABLE novel_draft_inbox ADD COLUMN review_issue_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE novel_draft_inbox ADD COLUMN resolution_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE novel_draft_inbox ADD COLUMN resolution_note TEXT NOT NULL DEFAULT '';
ALTER TABLE novel_draft_inbox ADD COLUMN merged INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS novel_mobile_snapshots (
  project_id TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL,
  generated_at INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT ''
);
"#,
);

fn required_string<'a>(op: &'a SyncOp, key: &str) -> Result<&'a str, String> {
    match op.patch.get(key) {
        Some(Value::String(value)) => Ok(value.as_str()),
        _ => Err(format!("missing_or_invalid_{key}")),
    }
}

fn required_i64(op: &SyncOp, key: &str) -> Result<i64, String> {
    match op.patch.get(key) {
        Some(Value::Number(number)) => number
            .as_i64()
            .ok_or_else(|| format!("invalid_{key}")),
        _ => Err(format!("missing_or_invalid_{key}")),
    }
}

fn optional_i64(op: &SyncOp, key: &str) -> Result<Option<i64>, String> {
    match op.patch.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(number)) => number
            .as_i64()
            .map(Some)
            .ok_or_else(|| format!("invalid_{key}")),
        _ => Err(format!("invalid_{key}")),
    }
}

fn optional_string<'a>(op: &'a SyncOp, key: &str) -> Result<Option<&'a str>, String> {
    match op.patch.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.as_str())),
        _ => Err(format!("invalid_{key}")),
    }
}

fn optional_string_array(op: &SyncOp, key: &str) -> Result<Option<Vec<String>>, String> {
    match op.patch.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    Value::String(value) => out.push(value.clone()),
                    _ => return Err(format!("invalid_{key}")),
                }
            }
            Ok(Some(out))
        }
        _ => Err(format!("invalid_{key}")),
    }
}

/// 解析收件箱中存储的 `review_issue_ids` JSON 数组；坏数据按空数组处理，
/// 避免单条历史脏数据让列表/详情命令整体失败。
pub(crate) fn parse_review_issue_ids(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_default()
}

fn count_words(content: &str) -> i64 {
    content.chars().filter(|ch| !ch.is_whitespace()).count() as i64
}

/// 接收一条手机小说草稿快照，仅进入收件箱；同章旧 pending 置为 superseded。
pub(crate) fn apply_novel_draft_op(
    conn: &Connection,
    device_id: &str,
    op: &SyncOp,
    ack: &mut Vec<String>,
    conflicts: &mut Vec<SyncConflict>,
) -> AppResult<()> {
    if op.deleted {
        conflicts.push(conflict(op, "invalid_patch", None));
        return Ok(());
    }
    let project_id = required_string(op, "projectId").map(str::trim).unwrap_or("");
    let chapter_id = required_string(op, "chapterId").map(str::trim).unwrap_or("");
    let title_raw = required_string(op, "title").unwrap_or("");
    let title = title_raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let content = match op.patch.get("content") {
        Some(Value::String(value)) => value.as_str(),
        _ => "",
    };
    let draft_saved_at = required_i64(op, "draftSavedAt").unwrap_or(-1);
    let sent_at = required_i64(op, "sentAt").unwrap_or(-1);
    let base_updated_at = optional_i64(op, "baseUpdatedAt").unwrap_or(None);
    // 第二批 E–H：可选的手机编辑基线正文与关联审校意见 id（缺省沿用空值）。
    let base_content = optional_string(op, "baseContent").unwrap_or(None);
    let review_issue_ids = optional_string_array(op, "reviewIssueIds").unwrap_or(None);
    let mut extra_valid = true;
    if let Some(content) = base_content {
        if content.chars().count() > MAX_BASE_CONTENT_CHARS {
            extra_valid = false;
        }
    }
    if let Some(ids) = &review_issue_ids {
        if ids.len() > MAX_REVIEW_ISSUE_IDS
            || ids
                .iter()
                .any(|id| id.chars().count() > MAX_REVIEW_ISSUE_ID_CHARS)
        {
            extra_valid = false;
        }
    }
    let valid = !op.op_id.trim().is_empty()
        && !project_id.is_empty()
        && !chapter_id.is_empty()
        && !title.is_empty()
        && title.chars().count() <= MAX_DRAFT_TITLE_CHARS
        && content.chars().count() <= MAX_DRAFT_CONTENT_CHARS
        && !content.contains('\0')
        && draft_saved_at >= 0
        && sent_at >= 0
        && base_updated_at.map(|value| value >= 0).unwrap_or(true)
        && extra_valid;
    if !valid {
        conflicts.push(conflict(op, "invalid_patch", None));
        return Ok(());
    }

    let base_content = base_content.unwrap_or("");
    let review_issue_ids_json =
        serde_json::to_string(review_issue_ids.as_deref().unwrap_or(&[]))
            .unwrap_or_else(|_| "[]".to_string());

    let now = now_ms();
    // 同章只保留最新待接收快照；已处理记录保持历史，退回后手机再次保存会产生新快照。
    conn.execute(
        "UPDATE novel_draft_inbox
            SET status = 'superseded', resolved_at = ?1
          WHERE project_id = ?2 AND chapter_id = ?3 AND status = 'pending'",
        params![now, project_id, chapter_id],
    )?;
    conn.execute(
        "INSERT OR REPLACE INTO novel_draft_inbox
           (id, project_id, chapter_id, title, content, word_count,
            draft_saved_at, base_updated_at, sent_at, status, created_at, resolved_at,
            base_content, review_issue_ids)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', ?10, NULL, ?11, ?12)",
        params![
            op.op_id.trim(),
            project_id,
            chapter_id,
            title,
            content,
            count_words(content),
            draft_saved_at,
            base_updated_at,
            sent_at,
            now,
            base_content,
            review_issue_ids_json,
        ],
    )?;
    ack_op(conn, device_id, op, ack)?;
    Ok(())
}

/// 供桌面端收件箱读取的原始行；原稿实时联查由命令层完成。
#[derive(Debug, Clone)]
pub(crate) struct DraftInboxRow {
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub title: String,
    pub content: String,
    pub word_count: i64,
    pub draft_saved_at: i64,
    pub base_updated_at: Option<i64>,
    pub sent_at: i64,
    pub status: String,
    pub created_at: i64,
    pub resolved_at: Option<i64>,
    /// 手机编辑时上传的原稿基线正文（空串表示无基线）。
    pub base_content: String,
    /// 关联审校意见 id 的 JSON 数组原文（坏数据由命令层兜底为空数组）。
    pub review_issue_ids: String,
    /// 处理原因：applied / merged / rejected（旧记录可能为空）。
    pub resolution_reason: String,
    /// 退回备注（快捷理由之外的补充说明）。
    pub resolution_note: String,
    /// 是否以三栏合并方式套用（0/1）。
    pub merged: i64,
}

/// 收件箱写入 / 状态流转辅助查询使用；保留与迁移文件同处的表结构知识。
pub(crate) fn load_rows(
    conn: &Connection,
    project_id: Option<&str>,
    include_resolved: bool,
) -> AppResult<Vec<DraftInboxRow>> {
    let mut stmt = if include_resolved {
        conn.prepare(
            "SELECT id, project_id, chapter_id, title, content, word_count,
                    draft_saved_at, base_updated_at, sent_at, status, created_at, resolved_at,
                    base_content, review_issue_ids, resolution_reason, resolution_note, merged
               FROM novel_draft_inbox
              WHERE (?1 IS NULL OR project_id = ?1)
                AND status <> 'superseded'
              ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,
                       sent_at DESC, created_at DESC, id ASC",
        )?
    } else {
        conn.prepare(
            "SELECT id, project_id, chapter_id, title, content, word_count,
                    draft_saved_at, base_updated_at, sent_at, status, created_at, resolved_at,
                    base_content, review_issue_ids, resolution_reason, resolution_note, merged
               FROM novel_draft_inbox
              WHERE (?1 IS NULL OR project_id = ?1) AND status = 'pending'
              ORDER BY sent_at DESC, created_at DESC, id ASC",
        )?
    };
    let rows = stmt.query_map(params![project_id], |row| {
        Ok(DraftInboxRow {
            id: row.get(0)?,
            project_id: row.get(1)?,
            chapter_id: row.get(2)?,
            title: row.get(3)?,
            content: row.get(4)?,
            word_count: row.get(5)?,
            draft_saved_at: row.get(6)?,
            base_updated_at: row.get(7)?,
            sent_at: row.get(8)?,
            status: row.get(9)?,
            created_at: row.get(10)?,
            resolved_at: row.get(11)?,
            base_content: row.get(12)?,
            review_issue_ids: row.get(13)?,
            resolution_reason: row.get(14)?,
            resolution_note: row.get(15)?,
            merged: row.get(16)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

/// 收件箱条目与当前原稿联查需要的章节快照。
#[derive(Debug, Clone)]
pub(crate) struct OriginalChapter {
    pub title: String,
    pub content: String,
    pub updated_at_ms: i64,
    pub content_sha256: String,
    pub volume_id: Option<String>,
    pub sort_order: i64,
    pub word_count: i64,
}

pub(crate) fn load_original_chapters(
    conn: &Connection,
    chapter_ids: &[String],
) -> AppResult<HashMap<String, OriginalChapter>> {
    let mut out = HashMap::new();
    for id in chapter_ids {
        let row = conn
            .query_row(
                "SELECT title, content, updated_at, content_sha256, volume_id, sort_order, word_count
                   FROM novel_chapters WHERE id = ?1",
                params![id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, i64>(5)?,
                        row.get::<_, i64>(6)?,
                    ))
                },
            )
            .optional()?;
        if let Some((title, content, updated_at, hash, volume_id, sort_order, word_count)) = row {
            let updated_at_ms = iso_to_ms(&updated_at).unwrap_or(0);
            let content_sha256 = hash
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| crate::commands::project_workspace::content_sha256(&content));
            out.insert(
                id.clone(),
                OriginalChapter {
                    title,
                    content,
                    updated_at_ms,
                    content_sha256,
                    volume_id,
                    sort_order,
                    word_count,
                },
            );
        }
    }
    Ok(out)
}

/// 原稿冲突判定：手机编辑时记录的原稿更新时间与当前原稿不一致，说明手机基线已过期。
pub(crate) fn draft_has_conflict(base_updated_at: Option<i64>, original: Option<&OriginalChapter>) -> bool {
    match (base_updated_at, original) {
        (Some(base), Some(original)) => base > 0 && original.updated_at_ms > 0 && base != original.updated_at_ms,
        _ => false,
    }
}