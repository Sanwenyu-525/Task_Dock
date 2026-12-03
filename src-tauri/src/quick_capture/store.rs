//! 全局快速捕获（v0.7）：收集箱与草稿的 SQLite 存储层。
//!
//! 约束（对应 PLAN 第 3–5 节）：
//! - **单事务幂等提交**：`client_id` 唯一索引 + 事务内查重，重复提交只返回已有
//!   记录，绝不重复建任务；task/todo 的任务与收集箱条目同事务写入，任何一步
//!   失败整体回滚（不留孤儿任务，也不丢草稿）。
//! - **正文只存库**：错误信息、日志都不回显捕获正文，长度校验只报上限。
//! - 时间统一 UTC RFC3339（`crate::agents::now_iso`），列表按 `created_at DESC`。
//! - `source` 记录入口来源（当前固定 `capture`），供后续统计/排查，不含身份信息。

use chrono::Utc;
use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};

use super::attachments::{self, CaptureAttachment, CaptureFiles};
use crate::agents::now_iso;
use crate::commands::tasks::{create_task_tx, TaskInput};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::nlp;

/// 合法捕获类型（与迁移 v17 的 CHECK、settings 白名单保持一致）。
pub const KINDS: &[&str] = &["task", "idea", "text", "todo", "link"];
/// 合法收集箱状态。
pub const STATUSES: &[&str] = &["inbox", "handled", "converted"];
/// 默认类型（设置缺失/非法时的回退值）。
pub const DEFAULT_KIND: &str = "task";
/// 设置键：上次选择的捕获类型。
pub const SETTING_LAST_TYPE: &str = "quick_capture_last_type";

/// 正文上限（trim 后字符数）。
pub const MAX_CONTENT: usize = 4000;
/// 链接上限。
pub const MAX_URL: usize = 2048;
/// 备注上限。
pub const MAX_NOTE: usize = 2000;
/// `client_id` 上限（前端 uuid，留足余量）。
pub const MAX_CLIENT_ID: usize = 128;
/// 任务标题上限（与 tasks::check_title 一致）。
pub const MAX_TITLE: usize = 200;
/// 任务描述上限（超出截断；标题绝不截断）。
pub const MAX_DESCRIPTION: usize = 1000;
/// 列表默认条数与上限。
pub const DEFAULT_LIST_LIMIT: u32 = 50;
pub const MAX_LIST_LIMIT: u32 = 200;
/// 收集箱搜索词上限；与全局搜索输入约束保持一致。
pub const MAX_SEARCH_CHARS: usize = 200;
/// 入口来源标记。
const SOURCE_CAPTURE: &str = "capture";

const ITEM_COLUMNS: &str =
    "id, client_id, kind, content, url, note, status, task_id, source, created_at, updated_at";

// ── 数据模型（IPC 序列化，字段 snake_case，与仓库既有命令一致）──

/// 收集箱条目。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureItem {
    pub id: String,
    pub client_id: String,
    pub kind: String,
    pub content: String,
    pub url: Option<String>,
    pub note: Option<String>,
    /// inbox（待处理）/ handled（已处理）/ converted（已转任务）
    pub status: String,
    pub task_id: Option<String>,
    pub source: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// 图片附件元数据（按粘贴顺序）；旧记录为空数组。
    pub attachments: Vec<CaptureAttachment>,
}

/// 单行草稿（`quick_capture_state` 恢复用）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureDraft {
    pub kind: String,
    pub content: String,
    pub updated_at: String,
    /// 草稿期间粘贴的图片；正文为空但有附件时草稿仍然有效。
    pub attachments: Vec<CaptureAttachment>,
}

/// 快速捕获窗口初始状态。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureState {
    pub draft: Option<CaptureDraft>,
    pub last_type: String,
    pub inbox_count: u32,
    /// 收集箱全部条目数（含已处理/已转任务），供列表「全部」计数使用：
    /// 列表是分页的，前端不能拿已加载条数冒充总数。
    pub total_count: u32,
}

/// 专注处理页：keyset 分页，游标为上一页最后一条的 `(created_at, id)`。
/// `session_token` 由首次调用生成并携带 rowid 高水位；前端翻页时原样回传，
/// 用于冻结本次会话的条目集合与初始总数。
#[derive(Debug, Clone, Serialize)]
pub struct CaptureFocusPage {
    pub items: Vec<CaptureItem>,
    pub total: u32,
    pub next_cursor: Option<String>,
    pub has_more: bool,
    pub session_token: String,
}

/// 批量操作失败项：`id` 与用户可读错误，不回显正文。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureBatchFailure {
    pub id: String,
    pub error: String,
}

/// 批量操作结果：成功 / 幂等跳过 / 失败逐项列出，不静默截断。
#[derive(Debug, Clone, Serialize, Default)]
pub struct CaptureBatchReport {
    pub requested: usize,
    pub succeeded: usize,
    pub skipped: usize,
    pub succeeded_ids: Vec<String>,
    pub failed: Vec<CaptureBatchFailure>,
    /// 批量转任务：本次真正新建的任务数（其余 succeeded 为已存在任务）。
    #[serde(default)]
    pub created: Option<usize>,
    /// 批量转任务：命中已有任务、只补标记的条数。
    #[serde(default)]
    pub existing: Option<usize>,
}

/// 收集箱 → 暂存分区投递结果。`duplicate = true` 表示同一条目已投递到该分区，
/// 本次只返回既有暂存条目，不重复创建。
#[derive(Debug, Clone, Serialize)]
pub struct CaptureShelfDelivery {
    pub capture_id: String,
    pub group_id: String,
    pub shelf_item_id: String,
    pub delivery_count: i64,
    pub duplicate: bool,
}

/// 批量投递单条结果：与前端 `CaptureBatchDeliveryItem` 契约一致。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureBatchDeliveryItem {
    pub capture_id: String,
    /// delivered（新建暂存条目）/ duplicate（已投递过）/ failed / skipped
    pub status: String,
    /// 目标暂存分区 id；失败项也回填请求的分区，便于重试。
    pub target_id: String,
    pub reason: Option<String>,
    pub shelf_item_id: Option<String>,
}

/// 批量投递汇总：成功 / 已投递 / 失败分区，失败项保留原因可单独重试。
#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
pub struct CaptureBatchDeliveryReport {
    pub requested: usize,
    pub delivered: usize,
    pub duplicate: usize,
    pub failed: usize,
    pub items: Vec<CaptureBatchDeliveryItem>,
}

/// 收集箱专注页 / 批量操作单次上限。
pub const MAX_FOCUS_LIMIT: u32 = 100;
/// 批量处理单次上限。
pub const MAX_BATCH: usize = 100;

/// 提交入参（前端每次打开窗口生成一个 `client_id`，重试复用同一个）。
#[derive(Debug, Clone, Deserialize)]
pub struct SubmitCaptureInput {
    pub client_id: String,
    pub kind: String,
    pub content: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    /// 草稿附件的 ID 列表：与正文一起在提交事务内转成条目附件。
    /// 旧前端不传视为无附件（向后兼容）。
    #[serde(default)]
    pub attachment_ids: Vec<String>,
}

/// 提交结果。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SubmitCaptureResult {
    pub id: String,
    pub kind: String,
    pub status: String,
    pub task_id: Option<String>,
    /// true = 同一 `client_id` 已提交过，本次未新建任何数据
    pub duplicate: bool,
    pub created_at: String,
}

/// 草稿保存结果：前端只有拿到 `saved_at` 才显示「已保存」。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DraftSaved {
    pub saved_at: String,
}

// ── 校验 ────────────────────────────────────────────────────

fn is_kind(kind: &str) -> bool {
    KINDS.contains(&kind)
}

fn is_status(status: &str) -> bool {
    STATUSES.contains(&status)
}

/// 把搜索词转成 LIKE 字面量模式：`%` `_` `\` 不再有通配语义。
fn like_pattern(query: &str) -> String {
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{}%", escaped)
}

/// 可选字段归一化：空白 → None；超长 → Validation（不回显正文）。
fn normalize_opt(v: Option<String>, max: usize, label: &str) -> AppResult<Option<String>> {
    match v {
        None => Ok(None),
        Some(s) => {
            let t = s.trim();
            if t.is_empty() {
                Ok(None)
            } else if t.chars().count() > max {
                Err(AppError::Validation(format!("{}超过 {} 字符", label, max)))
            } else {
                Ok(Some(t.to_string()))
            }
        }
    }
}

struct ValidatedSubmit {
    client_id: String,
    kind: String,
    content: String,
    url: Option<String>,
    note: Option<String>,
    attachment_ids: Vec<String>,
}

fn validate_submit(input: SubmitCaptureInput) -> AppResult<ValidatedSubmit> {
    let client_id = input.client_id.trim().to_string();
    if client_id.is_empty() {
        return Err(AppError::Validation("client_id 不能为空".into()));
    }
    if client_id.chars().count() > MAX_CLIENT_ID {
        return Err(AppError::Validation(format!(
            "client_id 超过 {} 字符",
            MAX_CLIENT_ID
        )));
    }
    let kind = input.kind.trim().to_string();
    if !is_kind(&kind) {
        return Err(AppError::Validation("未知的捕获类型".into()));
    }
    let content = input.content.trim().to_string();
    if content.is_empty() {
        return Err(AppError::Validation("内容不能为空".into()));
    }
    if content.chars().count() > MAX_CONTENT {
        return Err(AppError::Validation(format!(
            "内容超过 {} 字符",
            MAX_CONTENT
        )));
    }
    let url = normalize_opt(input.url, MAX_URL, "链接")?;
    let note = normalize_opt(input.note, MAX_NOTE, "备注")?;
    // 附件 ID：去空、去重（同一张图重复提交只挂一次），数量与附件模块同口径。
    let mut attachment_ids: Vec<String> = Vec::new();
    for id in input.attachment_ids {
        let id = id.trim().to_string();
        if id.is_empty() || attachment_ids.contains(&id) {
            continue;
        }
        attachment_ids.push(id);
    }
    if attachment_ids.len() > attachments::MAX_ATTACHMENTS {
        return Err(AppError::Validation(format!(
            "最多携带 {} 张图片",
            attachments::MAX_ATTACHMENTS
        )));
    }
    Ok(ValidatedSubmit {
        client_id,
        kind,
        content,
        url,
        note,
        attachment_ids,
    })
}

/// 按字符截断（标题/正文校验之外，仅描述允许截断）。
fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        s.chars().take(max).collect()
    }
}

/// 取正文首行（trim）与剩余内容（trim）。
fn split_first_line(content: &str) -> (&str, &str) {
    match content.split_once('\n') {
        Some((first, rest)) => (first.trim(), rest.trim()),
        None => (content.trim(), ""),
    }
}

/// 构造任务入参：
/// - task：复用自然语言解析（时间/重复/提前提醒），标题取解析结果；
/// - todo：只取标题与描述，不解析时间、不写提醒（PLAN §3.1）。
fn build_task_input(kind: &str, content: &str) -> AppResult<TaskInput> {
    let (first, rest) = split_first_line(content);
    if first.is_empty() {
        return Err(AppError::Validation("内容不能为空".into()));
    }
    // 标题不静默截断：超长直接拒绝（错误信息不含正文）
    if first.chars().count() > MAX_TITLE {
        return Err(AppError::Validation(format!(
            "任务标题超过 {} 字符",
            MAX_TITLE
        )));
    }
    let description = truncate_chars(rest, MAX_DESCRIPTION);
    if kind == "todo" {
        return Ok(TaskInput {
            title: first.to_string(),
            description,
            ..Default::default()
        });
    }
    let parsed = nlp::parse(first);
    let parsed_title = parsed.title.trim();
    let title = if parsed_title.is_empty() {
        first.to_string()
    } else {
        parsed_title.to_string()
    };
    Ok(TaskInput {
        title,
        description,
        priority: None,
        category: None,
        tags: None,
        due_at: parsed
            .due_at
            .map(|d| Some(d.with_timezone(&Utc).to_rfc3339())),
        remind_at: None,
        advance_minutes: parsed.advance_minutes,
        recurrence: parsed.recurrence.map(Some),
    })
}

/// 在调用方事务内按类型建任务：task/todo 建任务，其余只进收集箱。
fn create_task_for(
    tx: &rusqlite::Transaction<'_>,
    kind: &str,
    content: &str,
) -> AppResult<Option<String>> {
    if kind != "task" && kind != "todo" {
        return Ok(None);
    }
    let input = build_task_input(kind, content)?;
    let task_id = create_task_tx(tx, input)?;
    Ok(Some(task_id))
}

fn to_submit_result(item: CaptureItem, duplicate: bool) -> SubmitCaptureResult {
    SubmitCaptureResult {
        id: item.id,
        kind: item.kind,
        status: item.status,
        task_id: item.task_id,
        duplicate,
        created_at: item.created_at,
    }
}

// ── 行映射与查询 ────────────────────────────────────────────

fn row_to_item(r: &rusqlite::Row<'_>) -> rusqlite::Result<CaptureItem> {
    Ok(CaptureItem {
        id: r.get(0)?,
        client_id: r.get(1)?,
        kind: r.get(2)?,
        content: r.get(3)?,
        url: r.get(4)?,
        note: r.get(5)?,
        status: r.get(6)?,
        task_id: r.get(7)?,
        source: r.get(8)?,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
        attachments: Vec::new(),
    })
}

fn find_by_id(conn: &rusqlite::Connection, id: &str) -> AppResult<Option<CaptureItem>> {
    let mut item = conn
        .query_row(
            &format!("SELECT {ITEM_COLUMNS} FROM quick_capture_items WHERE id = ?1"),
            rusqlite::params![id],
            row_to_item,
        )
        .optional()
        .map_err(AppError::from)?;
    if let Some(found) = item.as_mut() {
        found.attachments = attachments::list_for_item(conn, id)?;
    }
    Ok(item)
}

fn find_by_client(conn: &rusqlite::Connection, client_id: &str) -> AppResult<Option<CaptureItem>> {
    let mut item = conn
        .query_row(
            &format!("SELECT {ITEM_COLUMNS} FROM quick_capture_items WHERE client_id = ?1"),
            rusqlite::params![client_id],
            row_to_item,
        )
        .optional()
        .map_err(AppError::from)?;
    if let Some(found) = item.as_mut() {
        found.attachments = attachments::list_for_item(conn, &found.id)?;
    }
    Ok(item)
}

/// 唯一索引冲突判定（SQLITE_CONSTRAINT_UNIQUE = 2067）。
fn is_unique_violation(err: &rusqlite::Error) -> bool {
    match err {
        rusqlite::Error::SqliteFailure(e, _) => {
            e.code == rusqlite::ErrorCode::ConstraintViolation && e.extended_code == 2067
        }
        _ => false,
    }
}

/// 读取上次选择的捕获类型：缺失/非法一律回退默认 task。
pub fn last_type(db: &Db) -> String {
    db.get_setting(SETTING_LAST_TYPE)
        .ok()
        .flatten()
        .and_then(|v| v.as_str().map(str::to_string))
        .filter(|s| is_kind(s))
        .unwrap_or_else(|| DEFAULT_KIND.to_string())
}

// ── 公开操作 ────────────────────────────────────────────────

/// 窗口初始状态：草稿、上次类型、收集箱待处理数。
pub fn state(db: &Db) -> AppResult<CaptureState> {
    let (draft, draft_attachments) = db.with_read(|conn| {
        let draft = conn
            .query_row(
                "SELECT kind, content, updated_at FROM quick_capture_draft WHERE id = 'active'",
                [],
                |r| {
                    Ok(CaptureDraft {
                        kind: r.get(0)?,
                        content: r.get(1)?,
                        updated_at: r.get(2)?,
                        attachments: Vec::new(),
                    })
                },
            )
            .optional()
            .map_err(AppError::from)?;
        let attachments = attachments::list_draft(conn)?;
        Ok::<_, AppError>((draft, attachments))
    })?;
    // 只粘了图、还没打字就关闭窗口：数据库没有草稿行，但图片仍然存在。
    // 这里合成一条空正文草稿，保证再次唤起能恢复附件（不丢用户内容）。
    let draft = match draft {
        Some(mut draft) => {
            draft.attachments = draft_attachments;
            Some(draft)
        }
        None if !draft_attachments.is_empty() => {
            let updated_at = db
                .with_read(|conn| attachments::draft_latest_created_at(conn))?
                .unwrap_or_else(now_iso);
            Some(CaptureDraft {
                kind: last_type(db),
                content: String::new(),
                updated_at,
                attachments: draft_attachments,
            })
        }
        None => None,
    };
    let inbox_count = db.with_read(|conn| {
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM quick_capture_items WHERE status = 'inbox'",
            [],
            |r| r.get(0),
        )?;
        Ok::<_, AppError>(n.max(0) as u32)
    })?;
    let total_count = db.with_read(|conn| {
        let n: i64 =
            conn.query_row("SELECT COUNT(*) FROM quick_capture_items", [], |r| r.get(0))?;
        Ok::<_, AppError>(n.max(0) as u32)
    })?;
    Ok(CaptureState {
        draft,
        last_type: last_type(db),
        inbox_count,
        total_count,
    })
}

/// 保存草稿：内容 trim 为空则清空草稿；否则单行 upsert（原始内容保留）。
/// 返回 `saved_at`（前端据此显示「已保存」，不猜测）。
///
/// 有附件时即使正文为空也保留草稿行：否则「只粘一张图就关窗」会丢掉图片。
pub fn save_draft(db: &Db, kind: &str, content: &str) -> AppResult<DraftSaved> {
    let kind = kind.trim();
    if !is_kind(kind) {
        return Err(AppError::Validation("未知的捕获类型".into()));
    }
    let trimmed = content.trim();
    if !trimmed.is_empty() && trimmed.chars().count() > MAX_CONTENT {
        return Err(AppError::Validation(format!(
            "内容超过 {} 字符",
            MAX_CONTENT
        )));
    }
    let now = now_iso();
    db.with_conn(|conn| {
        let has_attachments = attachments::draft_count(conn)? > 0;
        if trimmed.is_empty() && !has_attachments {
            conn.execute("DELETE FROM quick_capture_draft WHERE id = 'active'", [])?;
        } else {
            conn.execute(
                "INSERT INTO quick_capture_draft (id, kind, content, updated_at)
                 VALUES ('active', ?1, ?2, ?3)
                 ON CONFLICT(id) DO UPDATE SET
                   kind = excluded.kind,
                   content = excluded.content,
                   updated_at = excluded.updated_at",
                rusqlite::params![kind, content, now],
            )?;
        }
        Ok::<_, AppError>(())
    })?;
    Ok(DraftSaved { saved_at: now })
}

/// 清空草稿（用户显式丢弃）：连同草稿附件一起删除。
pub fn clear_draft(db: &Db, files: &CaptureFiles) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM quick_capture_draft WHERE id = 'active'", [])?;
        Ok::<_, AppError>(())
    })?;
    attachments::clear_draft(db, files)?;
    Ok(())
}

/// 记录上次选择的类型（只写设置，不写草稿）。
pub fn set_last_type(db: &Db, kind: &str) -> AppResult<()> {
    let kind = kind.trim();
    if !is_kind(kind) {
        return Err(AppError::Validation("未知的捕获类型".into()));
    }
    db.set_setting(
        SETTING_LAST_TYPE,
        serde_json::Value::String(kind.to_string()),
    )
}

/// 提交捕获（单事务、幂等）。
///
/// 顺序：client_id 查重 → 插入条目（inbox）→ task/todo 同事务建任务 →
/// 回写 converted/task_id → 删草稿 → 提交。任一步失败整体回滚；唯一索引
/// 冲突（并发重复提交）回查已有记录并标记 duplicate。
pub fn submit(db: &Db, input: SubmitCaptureInput) -> AppResult<SubmitCaptureResult> {
    let v = validate_submit(input)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        if let Some(existing) = find_by_client(&tx, &v.client_id)? {
            // 幂等重试已成功过：若草稿仍是本次提交的 kind/content（trim 后），
            // 一并清掉——否则下次唤起会恢复旧草稿，用户再提交会生成新
            // client_id 而重复建任务。草稿已被用户改写时保留，避免误删。
            tx.execute(
                "DELETE FROM quick_capture_draft
                 WHERE id = 'active' AND kind = ?1
                   AND TRIM(content, ' ' || char(9) || char(10) || char(13)) = ?2",
                rusqlite::params![v.kind, v.content],
            )?;
            tx.commit()?;
            return Ok(to_submit_result(existing, true));
        }
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_iso();
        let inserted = tx.execute(
            "INSERT INTO quick_capture_items
               (id, client_id, kind, content, url, note, status, task_id, source, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'inbox', NULL, ?7, ?8, ?8)",
            rusqlite::params![
                id,
                v.client_id,
                v.kind,
                v.content,
                v.url,
                v.note,
                SOURCE_CAPTURE,
                now
            ],
        );
        if let Err(err) = inserted {
            if !is_unique_violation(&err) {
                return Err(AppError::from(err));
            }
            // 并发下同一 client_id 已被另一请求提交：回查返回 duplicate
            drop(tx);
            let existing = find_by_client(conn, &v.client_id)?
                .ok_or_else(|| AppError::Conflict("捕获提交冲突，请重试".into()))?;
            // 同上：仅清理与本次提交内容一致的草稿
            conn.execute(
                "DELETE FROM quick_capture_draft
                 WHERE id = 'active' AND kind = ?1
                   AND TRIM(content, ' ' || char(9) || char(10) || char(13)) = ?2",
                rusqlite::params![v.kind, v.content],
            )?;
            return Ok(to_submit_result(existing, true));
        }
        let task_id = create_task_for(&tx, &v.kind, &v.content)?;
        if let Some(tid) = &task_id {
            tx.execute(
                "UPDATE quick_capture_items
                 SET status = 'converted', task_id = ?1, updated_at = ?2
                 WHERE id = ?3",
                rusqlite::params![tid, now, id],
            )?;
        }
        // 附件与正文同事务转正：任一附件已失效（被删除/已被另一次提交转走）就整体
        // 回滚，草稿与图片都留在原处，用户重试不会丢图。
        if !v.attachment_ids.is_empty() {
            let moved = attachments::transfer_to_item(&tx, &v.attachment_ids, &id)?;
            if moved != v.attachment_ids.len() {
                return Err(AppError::Conflict(
                    "图片附件已失效，请重新粘贴后再保存".into(),
                ));
            }
        }
        // 提交成功才清草稿（同一事务，失败时草稿保留供重试）
        tx.execute("DELETE FROM quick_capture_draft WHERE id = 'active'", [])?;
        let item = find_by_id(&tx, &id)?
            .ok_or_else(|| AppError::NotFound("捕获记录不存在".into()))?;
        // 触发器应在本事务内分配不可复用的 ingest_seq；读回断言非空，
        // 缺失即说明序号分配链路异常，整体回滚而不是留下无序号记录。
        let ingest_seq: Option<i64> = tx
            .query_row(
                "SELECT ingest_seq FROM quick_capture_items WHERE id = ?1",
                params![id],
                |r| r.get::<_, Option<i64>>(0),
            )
            .optional()?
            .flatten();
        if ingest_seq.is_none() {
            return Err(AppError::Conflict("入库序号未分配，请重试".into()));
        }
        tx.commit()?;
        Ok(to_submit_result(item, false))
    })
}

/// 列出收集箱：status 为 None/"all" 时返回全部，否则按状态过滤；
/// kind 为 None/"all" 时不限类型；query 对正文/URL/备注做字面量 LIKE。
pub fn list(
    db: &Db,
    status: Option<&str>,
    kind: Option<&str>,
    query: Option<&str>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<Vec<CaptureItem>> {
    let status = match status.map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(s) if is_status(s) => Some(s.to_string()),
        Some(_) => return Err(AppError::Validation("未知的收集箱状态".into())),
    };
    let kind = match kind.map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(k) if is_kind(k) => Some(k.to_string()),
        Some(_) => return Err(AppError::Validation("未知的捕获类型".into())),
    };
    let query = query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(|q| {
            if q.chars().count() > MAX_SEARCH_CHARS {
                Err(AppError::Validation(format!(
                    "搜索词超过 {} 字符",
                    MAX_SEARCH_CHARS
                )))
            } else {
                Ok(like_pattern(q))
            }
        })
        .transpose()?;
    let limit = limit.unwrap_or(DEFAULT_LIST_LIMIT).clamp(1, MAX_LIST_LIMIT) as i64;
    let offset = offset.unwrap_or(0) as i64;
    db.with_read(|conn| {
        let mut sql = format!(
            "SELECT {ITEM_COLUMNS} FROM quick_capture_items
             WHERE (?1 IS NULL OR status = ?1)
               AND (?2 IS NULL OR kind = ?2)
               AND (?3 IS NULL OR (
                    content LIKE ?3 ESCAPE '\\' OR
                    url LIKE ?3 ESCAPE '\\' OR
                    note LIKE ?3 ESCAPE '\\'
               ))
             ORDER BY created_at DESC, id DESC
             LIMIT ?4 OFFSET ?5"
        );
        // SQL 固定，参数按位置传入；搜索词已在上面转义为字面量模式。
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            rusqlite::params![status, kind, query, limit, offset],
            row_to_item,
        )?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        // 整页附件一次查完（避免每行一次查询）
        let ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
        let mut grouped = attachments::list_for_items(conn, &ids)?;
        for item in &mut items {
            if let Some(list) = grouped.remove(&item.id) {
                item.attachments = list;
            }
        }
        Ok(items)
    })
}

/// 按 ID 读单条捕获（全局搜索越页定位用；不伪造列表上下文）。
pub fn get(db: &Db, id: &str) -> AppResult<CaptureItem> {
    db.with_read(|conn| {
        find_by_id(conn, id)?.ok_or_else(|| AppError::NotFound(format!("捕获记录不存在: {}", id)))
    })
}

fn focus_filters(
    status: Option<&str>,
    kind: Option<&str>,
    query: Option<&str>,
) -> AppResult<(Option<String>, Option<String>, Option<String>)> {
    let status = match status.map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(s) if is_status(s) => Some(s.to_string()),
        Some(_) => return Err(AppError::Validation("未知的收集箱状态".into())),
    };
    let kind = match kind.map(str::trim) {
        None | Some("") | Some("all") => None,
        Some(k) if is_kind(k) => Some(k.to_string()),
        Some(_) => return Err(AppError::Validation("未知的捕获类型".into())),
    };
    let pattern = query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(|q| {
            if q.chars().count() > MAX_SEARCH_CHARS {
                Err(AppError::Validation(format!(
                    "搜索词超过 {} 字符",
                    MAX_SEARCH_CHARS
                )))
            } else {
                Ok(like_pattern(q))
            }
        })
        .transpose()?;
    Ok((status, kind, pattern))
}

fn encode_focus_cursor(item: &CaptureItem) -> String {
    format!("{}\u{1f}{}", item.created_at, item.id)
}

fn parse_focus_cursor(cursor: &str) -> AppResult<(String, String)> {
    let (created_at, id) = cursor
        .split_once('\u{1f}')
        .ok_or_else(|| AppError::Validation("收集箱分页游标无效".into()))?;
    if created_at.trim().is_empty() || id.trim().is_empty() {
        return Err(AppError::Validation("收集箱分页游标无效".into()));
    }
    Ok((created_at.to_string(), id.to_string()))
}

fn parse_focus_session_token(token: &str) -> AppResult<i64> {
    // v1 基于可复用的 rowid 高水位，已废弃；只接受 v2（ingest_seq 高水位）。
    let raw = token
        .strip_prefix("v2:")
        .ok_or_else(|| AppError::Validation("收集箱会话已失效，请重新开始会话".into()))?;
    raw.parse::<i64>()
        .map_err(|_| AppError::Validation("收集箱会话 token 无效".into()))
}

/// 专注处理页：按 `(created_at DESC, id DESC)` keyset 分页。
///
/// 首次调用记录 `ingest_seq` 上界（高水位，只增不减、删除后不复用）并写入
/// session token；后续请求只读取 `ingest_seq <= 上界` 的行，因此会话期间新
/// 加入的捕获不会插入队列，初始总数也不会跳动。游标只负责在同一条时间线上
/// 向更早的记录推进。
pub fn focus_page(
    db: &Db,
    status: Option<&str>,
    kind: Option<&str>,
    query: Option<&str>,
    limit: Option<u32>,
    cursor: Option<&str>,
    session_token: Option<&str>,
) -> AppResult<CaptureFocusPage> {
    let (status, kind, query) = focus_filters(status, kind, query)?;
    let limit = limit.unwrap_or(30).clamp(1, MAX_FOCUS_LIMIT) as i64;
    let cursor = cursor
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(parse_focus_cursor)
        .transpose()?;
    let provided_upper = session_token
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(parse_focus_session_token)
        .transpose()?;

    db.with_read(|conn| {
        let upper = match provided_upper {
            Some(upper) => upper,
            None => conn.query_row(
                "SELECT COALESCE(MAX(ingest_seq), 0) FROM quick_capture_items",
                [],
                |r| r.get::<_, i64>(0),
            )?,
        };
        let total: u32 = conn.query_row(
            "SELECT COUNT(*) FROM quick_capture_items
             WHERE (?1 IS NULL OR status = ?1)
               AND (?2 IS NULL OR kind = ?2)
               AND (?3 IS NULL OR (
                    content LIKE ?3 ESCAPE '\\' OR
                    url LIKE ?3 ESCAPE '\\' OR
                    note LIKE ?3 ESCAPE '\\'
               ))
               AND ingest_seq <= ?4",
            params![status, kind, query, upper],
            |r| r.get::<_, i64>(0).map(|n| n.max(0) as u32),
        )?;

        let mut sql = format!(
            "SELECT {ITEM_COLUMNS} FROM quick_capture_items
             WHERE (?1 IS NULL OR status = ?1)
               AND (?2 IS NULL OR kind = ?2)
               AND (?3 IS NULL OR (
                    content LIKE ?3 ESCAPE '\\' OR
                    url LIKE ?3 ESCAPE '\\' OR
                    note LIKE ?3 ESCAPE '\\'
               ))
               AND ingest_seq <= ?4
               AND (?5 IS NULL OR created_at < ?5 OR (created_at = ?5 AND id < ?6))
             ORDER BY created_at DESC, id DESC
             LIMIT ?7"
        );
        let (cursor_at, cursor_id) = match &cursor {
            Some((at, id)) => (Some(at.clone()), Some(id.clone())),
            None => (None, None),
        };
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(
            params![status, kind, query, upper, cursor_at, cursor_id, limit + 1],
            row_to_item,
        )?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        let has_more = items.len() as i64 > limit;
        if has_more {
            items.truncate(limit as usize);
        }
        let ids: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
        let mut grouped = attachments::list_for_items(conn, &ids)?;
        for item in &mut items {
            if let Some(list) = grouped.remove(&item.id) {
                item.attachments = list;
            }
        }
        let next_cursor = if has_more {
            items.last().map(encode_focus_cursor)
        } else {
            None
        };
        Ok(CaptureFocusPage {
            items,
            total,
            next_cursor,
            has_more,
            session_token: format!("v2:{upper}"),
        })
    })
}

fn normalize_batch_ids(ids: &[String]) -> AppResult<Vec<String>> {
    if ids.is_empty() {
        return Err(AppError::Validation("至少选择 1 条收集记录".into()));
    }
    if ids.len() > MAX_BATCH {
        return Err(AppError::Validation(format!(
            "批量操作最多 {MAX_BATCH} 条，请分批处理"
        )));
    }
    let mut seen = std::collections::HashSet::with_capacity(ids.len());
    let unique: Vec<String> = ids
        .iter()
        .map(|id| id.trim())
        .filter(|id| !id.is_empty() && seen.insert(*id))
        .map(str::to_string)
        .collect();
    if unique.is_empty() {
        return Err(AppError::Validation("收集记录 ID 不能为空".into()));
    }
    Ok(unique)
}

/// 批量标记已处理：converted 条目保持 converted（计入 skipped），不存在逐项报告。
pub fn batch_mark_handled(db: &Db, ids: &[String]) -> AppResult<CaptureBatchReport> {
    let unique = normalize_batch_ids(ids)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut report = CaptureBatchReport {
            requested: unique.len(),
            succeeded: 0,
            skipped: 0,
            succeeded_ids: Vec::new(),
            failed: Vec::new(),
            created: None,
            existing: None,
        };
        let now = now_iso();
        for id in &unique {
            let item = match find_by_id(&tx, id) {
                Ok(Some(item)) => item,
                Ok(None) => {
                    report.failed.push(CaptureBatchFailure {
                        id: id.clone(),
                        error: "收集记录不存在或已删除".into(),
                    });
                    continue;
                }
                Err(err) => {
                    report.failed.push(CaptureBatchFailure {
                        id: id.clone(),
                        error: err.to_string(),
                    });
                    continue;
                }
            };
            if item.status == "converted" {
                report.skipped += 1;
                continue;
            }
            if item.status == "handled" {
                report.skipped += 1;
                continue;
            }
            tx.execute(
                "UPDATE quick_capture_items SET status = 'handled', updated_at = ?1 WHERE id = ?2",
                params![now, id],
            )?;
            report.succeeded += 1;
            report.succeeded_ids.push(id.clone());
        }
        tx.commit()?;
        Ok(report)
    })
}

/// 批量转任务：每条用 SAVEPOINT 隔离，单条失败不回滚其余成功项。
/// 已 converted（命中已有任务）计入 `existing`，本次新建计入 `created`；
/// existing 不算失败。
pub fn batch_convert_to_task(db: &Db, ids: &[String]) -> AppResult<CaptureBatchReport> {
    let unique = normalize_batch_ids(ids)?;
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let mut report = CaptureBatchReport {
            requested: unique.len(),
            succeeded: 0,
            skipped: 0,
            succeeded_ids: Vec::new(),
            failed: Vec::new(),
            created: Some(0),
            existing: Some(0),
        };
        for (index, id) in unique.iter().enumerate() {
            let savepoint = format!("capture_batch_{index}");
            tx.execute_batch(&format!("SAVEPOINT {savepoint}"))?;
            // 转换前状态：已 converted 的条目没有新建任务，属于幂等命中。
            let prior = find_by_id(&tx, id)?;
            let prior_converted = prior
                .as_ref()
                .map(|p| p.status == "converted")
                .unwrap_or(false);
            match convert_to_task_tx(&tx, id) {
                Ok(_) => {
                    tx.execute_batch(&format!("RELEASE {savepoint}"))?;
                    if prior_converted {
                        report.existing = Some(report.existing.unwrap_or(0) + 1);
                    } else {
                        report.created = Some(report.created.unwrap_or(0) + 1);
                    }
                    report.succeeded += 1;
                    report.succeeded_ids.push(id.clone());
                }
                Err(err) => {
                    tx.execute_batch(&format!("ROLLBACK TO {savepoint}; RELEASE {savepoint}"))?;
                    report.failed.push(CaptureBatchFailure {
                        id: id.clone(),
                        error: err.to_string(),
                    });
                }
            }
        }
        tx.commit()?;
        Ok(report)
    })
}

/// 把收集箱条目投递到暂存分区：同一条目 + 分区只创建一个暂存文本条目，
/// 重复调用返回已有条目并累加 `delivery_count`（幂等但不丢操作次数）。
pub fn deliver_to_shelf(
    db: &Db,
    capture_id: &str,
    group_id: &str,
) -> AppResult<CaptureShelfDelivery> {
    let capture_id = capture_id.trim();
    let group_id = group_id.trim();
    if capture_id.is_empty() || group_id.is_empty() {
        return Err(AppError::Validation("收集记录与目标分区不能为空".into()));
    }
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let item = find_by_id(&tx, capture_id)?
            .ok_or_else(|| AppError::NotFound("收集记录不存在或已删除".into()))?;
        let existing: Option<(Option<String>, i64)> = tx
            .query_row(
                "SELECT shelf_item_id, delivery_count FROM capture_shelf_deliveries \
                 WHERE capture_id = ?1 AND group_id = ?2",
                params![capture_id, group_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((Some(shelf_id), count)) = &existing {
            let still_exists: i64 = tx.query_row(
                "SELECT COUNT(*) FROM shelf_items WHERE id = ?1",
                [shelf_id],
                |r| r.get(0),
            )?;
            if still_exists > 0 {
                let now = now_iso();
                tx.execute(
                    "UPDATE capture_shelf_deliveries SET delivery_count = delivery_count + 1, \
                     updated_at = ?1 WHERE capture_id = ?2 AND group_id = ?3",
                    params![now, capture_id, group_id],
                )?;
                tx.commit()?;
                return Ok(CaptureShelfDelivery {
                    capture_id: capture_id.to_string(),
                    group_id: group_id.to_string(),
                    shelf_item_id: shelf_id.clone(),
                    delivery_count: count + 1,
                    duplicate: true,
                });
            }
        }

        let mut body = item.content.trim().to_string();
        if let Some(url) = item.url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if !body.contains(url) {
                body.push('\n');
                body.push_str(url);
            }
        }
        if let Some(note) = item
            .note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            body.push_str("\n备注：");
            body.push_str(note);
        }
        if body.trim().is_empty() {
            return Err(AppError::Validation("收集记录没有可投递的正文".into()));
        }
        let shelf_item = crate::shelf::add_text_in_conn(&tx, &body, "manual", Some(group_id))?;
        let now = now_iso();
        if existing.is_some() {
            tx.execute(
                "UPDATE capture_shelf_deliveries SET shelf_item_id = ?1, \
                 delivery_count = delivery_count + 1, updated_at = ?2 \
                 WHERE capture_id = ?3 AND group_id = ?4",
                params![shelf_item.id, now, capture_id, group_id],
            )?;
        } else {
            tx.execute(
                "INSERT INTO capture_shelf_deliveries \
                 (capture_id, group_id, shelf_item_id, created_at, updated_at, delivery_count) \
                 VALUES (?1, ?2, ?3, ?4, ?4, 1)",
                params![capture_id, group_id, shelf_item.id, now],
            )?;
        }
        let count = existing.map(|(_, n)| n + 1).unwrap_or(1);
        tx.commit()?;
        Ok(CaptureShelfDelivery {
            capture_id: capture_id.to_string(),
            group_id: group_id.to_string(),
            shelf_item_id: shelf_item.id,
            delivery_count: count,
            duplicate: false,
        })
    })
}

/// 批量投递到暂存分区：逐条复用 `deliver_to_shelf` 的幂等投递。
///
/// - 新建成 → `delivered`；同一条目 + 分区已投递过 → `duplicate`；
/// - 单条失败 → `failed` + `reason`，不整体失败，其余条目照常投递；
/// - 空列表 / 超过 `MAX_BATCH`（100）明确报错；
/// - 附件生命周期不变：仍留在原收集箱条目，不随投递迁移。
pub fn batch_deliver_to_shelf(
    db: &Db,
    ids: &[String],
    group_id: &str,
) -> AppResult<CaptureBatchDeliveryReport> {
    let group_id = group_id.trim().to_string();
    if group_id.is_empty() {
        return Err(AppError::Validation("目标分区不能为空".into()));
    }
    let unique = normalize_batch_ids(ids)?;
    let mut report = CaptureBatchDeliveryReport {
        requested: unique.len(),
        ..Default::default()
    };
    for id in &unique {
        match deliver_to_shelf(db, id, &group_id) {
            Ok(delivery) => {
                if delivery.duplicate {
                    report.duplicate += 1;
                    report.items.push(CaptureBatchDeliveryItem {
                        capture_id: id.clone(),
                        status: "duplicate".into(),
                        target_id: group_id.clone(),
                        reason: None,
                        shelf_item_id: Some(delivery.shelf_item_id),
                    });
                } else {
                    report.delivered += 1;
                    report.items.push(CaptureBatchDeliveryItem {
                        capture_id: id.clone(),
                        status: "delivered".into(),
                        target_id: group_id.clone(),
                        reason: None,
                        shelf_item_id: Some(delivery.shelf_item_id),
                    });
                }
            }
            Err(err) => {
                report.failed += 1;
                report.items.push(CaptureBatchDeliveryItem {
                    capture_id: id.clone(),
                    status: "failed".into(),
                    target_id: group_id.clone(),
                    reason: Some(err.to_string()),
                    shelf_item_id: None,
                });
            }
        }
    }
    Ok(report)
}

/// 标记已处理。已 converted 的条目保持 converted（任务已存在，不降级）。
pub fn mark_handled(db: &Db, id: &str) -> AppResult<CaptureItem> {
    db.with_conn(|conn| {
        let item = find_by_id(conn, id)?
            .ok_or_else(|| AppError::NotFound(format!("捕获记录不存在: {}", id)))?;
        if item.status == "converted" {
            return Ok(item);
        }
        let now = now_iso();
        conn.execute(
            "UPDATE quick_capture_items SET status = 'handled', updated_at = ?1 WHERE id = ?2",
            rusqlite::params![now, id],
        )?;
        Ok(CaptureItem {
            status: "handled".into(),
            updated_at: now,
            ..item
        })
    })
}

/// 删除收集箱条目（已 converted 的条目删除不影响已建任务）。
/// 关联的图片在同一个事务里删行、提交后删文件：行与文件不会出现「半删」。
pub fn delete(db: &Db, id: &str, files: &CaptureFiles) -> AppResult<()> {
    let removed_files = db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let n = tx.execute(
            "DELETE FROM quick_capture_items WHERE id = ?1",
            rusqlite::params![id],
        )?;
        if n == 0 {
            return Err(AppError::NotFound(format!("捕获记录不存在: {}", id)));
        }
        let attachments = attachments::take_item_attachments(&tx, id)?;
        tx.commit()?;
        Ok::<_, AppError>(attachments)
    })?;
    attachments::remove_files(files, &removed_files);
    Ok(())
}

/// 把收集箱条目转为任务：任务与状态回写同事务；已 converted 幂等返回。
pub fn convert_to_task(db: &Db, id: &str) -> AppResult<CaptureItem> {
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let item = convert_to_task_tx(&tx, id)?;
        tx.commit()?;
        Ok(item)
    })
}

/// 在调用方事务内转任务；批量操作以 SAVEPOINT 包裹实现逐项成功/失败。
fn convert_to_task_tx(tx: &Transaction<'_>, id: &str) -> AppResult<CaptureItem> {
    let item =
        find_by_id(tx, id)?.ok_or_else(|| AppError::NotFound(format!("捕获记录不存在: {}", id)))?;
    if item.status == "converted" {
        return Ok(item);
    }
    let input = build_task_input("task", &item.content)?;
    let task_id = create_task_tx(tx, input)?;
    let now = now_iso();
    tx.execute(
        "UPDATE quick_capture_items
         SET status = 'converted', task_id = ?1, updated_at = ?2
         WHERE id = ?3",
        rusqlite::params![task_id, now, id],
    )?;
    Ok(CaptureItem {
        status: "converted".into(),
        task_id: Some(task_id),
        updated_at: now,
        ..item
    })
}

// ── 单测 ────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::tasks::get_task;

    /// 临时数据目录 + 文件库（与 db::tests 的 temp_dir 范式一致）。
    fn temp_db(tag: &str) -> (std::path::PathBuf, Db) {
        let dir = std::env::temp_dir().join(format!("td-qc-{}-{}", tag, uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("创建临时目录失败");
        let db = Db::open(&dir.join("t.db")).expect("打开临时数据库失败");
        (dir, db)
    }

    /// 与临时目录配套的附件目录（删除/清空草稿需要它来回收文件）。
    fn files_for(dir: &std::path::Path) -> CaptureFiles {
        CaptureFiles::new(dir.join("attachments")).expect("创建附件目录失败")
    }

    fn cleanup(dir: &std::path::Path) {
        let _ = std::fs::remove_dir_all(dir);
    }

    fn input(client_id: &str, kind: &str, content: &str) -> SubmitCaptureInput {
        SubmitCaptureInput {
            client_id: client_id.into(),
            kind: kind.into(),
            content: content.into(),
            url: None,
            note: None,
            attachment_ids: Vec::new(),
        }
    }

    /// 生成一张最小合法 PNG 的 base64（用于附件集成测试）。
    fn png_base64(width: u32, height: u32) -> String {
        use base64::Engine as _;
        let rgba = vec![0x80u8; (width * height * 4) as usize];
        let png = crate::clipboard::image::encode_png(&rgba, width, height).expect("编码 PNG");
        base64::engine::general_purpose::STANDARD.encode(png)
    }

    fn count_rows(db: &Db, table: &str) -> i64 {
        db.with_read(|conn| {
            let n: i64 =
                conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
            Ok::<_, AppError>(n)
        })
        .expect("统计行数失败")
    }

    #[test]
    fn migration_creates_quick_capture_tables_and_indexes() {
        let (dir, db) = temp_db("migrate");
        let tables: Vec<String> = db
            .with_read(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT name FROM sqlite_master WHERE type = 'table'
                     AND name IN ('quick_capture_items', 'quick_capture_draft')",
                )?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .expect("查询表失败");
        assert_eq!(tables.len(), 2, "两张新表都应存在: {:?}", tables);

        let indexes: Vec<String> = db
            .with_read(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT name FROM sqlite_master WHERE type = 'index'
                     AND name IN ('idx_quick_capture_client',
                                  'idx_quick_capture_status_created',
                                  'idx_quick_capture_task')",
                )?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                let mut out = Vec::new();
                for row in rows {
                    out.push(row?);
                }
                Ok(out)
            })
            .expect("查询索引失败");
        assert_eq!(indexes.len(), 3, "三个新索引都应存在: {:?}", indexes);
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn all_five_kinds_land_in_expected_place() {
        let (dir, db) = temp_db("kinds");
        // 非任务类型：只进收集箱，status = inbox
        for kind in ["idea", "text", "link"] {
            let mut inp = input(&format!("c-{kind}"), kind, "随手记一条");
            if kind == "link" {
                inp.url = Some("https://example.com/a".into());
                inp.note = Some("待读".into());
            }
            let r = submit(&db, inp).expect("提交应成功");
            assert_eq!(r.status, "inbox", "{kind} 应进收集箱");
            assert!(r.task_id.is_none(), "{kind} 不应建任务");
            assert!(!r.duplicate);
        }
        // task/todo：建任务并转 converted
        for kind in ["task", "todo"] {
            let r = submit(&db, input(&format!("c-{kind}"), kind, "写周报")).expect("提交应成功");
            assert_eq!(r.status, "converted", "{kind} 应转任务");
            let tid = r.task_id.expect("应有 task_id");
            let task = get_task(&db, &tid).expect("任务应可查询");
            assert_eq!(task.title, "写周报");
        }
        // link 的 url/note 落库
        let items = list(&db, Some("inbox"), None, None, None, None).expect("列表应成功");
        let link = items
            .iter()
            .find(|i| i.kind == "link")
            .expect("应有 link 条目");
        assert_eq!(link.url.as_deref(), Some("https://example.com/a"));
        assert_eq!(link.note.as_deref(), Some("待读"));
        assert_eq!(count_rows(&db, "quick_capture_items"), 5);
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn empty_and_overlong_content_rejected_without_rows() {
        let (dir, db) = temp_db("validate");
        for content in ["", "   ", "\n\t "] {
            let err = submit(&db, input("c-empty", "text", content)).unwrap_err();
            assert!(matches!(err, AppError::Validation(_)), "空内容应拒绝");
        }
        let too_long = "字".repeat(MAX_CONTENT + 1);
        let err = submit(&db, input("c-long", "text", &too_long)).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)), "超长内容应拒绝");
        // 标题超长：不静默截断
        let long_title = "标".repeat(MAX_TITLE + 1);
        let err = submit(&db, input("c-title", "task", &long_title)).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)), "超长标题应拒绝");
        assert_eq!(count_rows(&db, "quick_capture_items"), 0, "拒绝不得落行");
        assert_eq!(count_rows(&db, "tasks"), 0, "拒绝不得建任务");
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn duplicate_submit_is_idempotent_and_does_not_create_task_twice() {
        let (dir, db) = temp_db("idempotent");
        let first = submit(&db, input("same-client", "task", "交周报")).expect("首次提交");
        assert!(!first.duplicate);
        assert_eq!(first.status, "converted");
        let again = submit(&db, input("same-client", "task", "交周报")).expect("重复提交");
        assert!(again.duplicate, "重复提交应标记 duplicate");
        assert_eq!(again.id, first.id);
        assert_eq!(again.task_id, first.task_id);
        assert_eq!(count_rows(&db, "quick_capture_items"), 1);
        assert_eq!(count_rows(&db, "tasks"), 1, "不得重复建任务");
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn duplicate_retry_clears_matching_draft_but_keeps_edited_draft() {
        let (dir, db) = temp_db("duplicate-draft");
        // 模拟「首次提交成功但响应丢失 → 前端用同一 client_id 重试」：
        // 重试前草稿仍停在提交内容上（前端失败路径会 flush 草稿）。
        let first = submit(&db, input("retry-client", "task", "交周报")).expect("首次提交");
        assert!(!first.duplicate);
        save_draft(&db, "task", "交周报  ").expect("保存草稿");
        let again = submit(&db, input("retry-client", "task", "交周报")).expect("重试提交");
        assert!(again.duplicate, "重试应返回 duplicate");
        assert!(
            state(&db).expect("状态").draft.is_none(),
            "重试成功（duplicate）应清掉与提交内容一致的草稿，否则下次唤起会重复建任务"
        );

        // 用户在失败重试期间改写过草稿：duplicate 不得误删这份新草稿。
        save_draft(&db, "text", "改过的新想法").expect("保存新草稿");
        let third = submit(&db, input("retry-client", "task", "交周报")).expect("再次重试");
        assert!(third.duplicate);
        let draft = state(&db).expect("状态").draft.expect("新草稿应保留");
        assert_eq!(draft.kind, "text");
        assert_eq!(draft.content, "改过的新想法");
        assert_eq!(count_rows(&db, "quick_capture_items"), 1, "不得新增条目");
        assert_eq!(count_rows(&db, "tasks"), 1, "不得重复建任务");
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn failed_task_creation_rolls_back_item_and_keeps_draft() {
        let (dir, db) = temp_db("rollback");
        save_draft(&db, "task", "草稿正文").expect("保存草稿");
        // 首行超 200 字符 → 建任务校验失败 → 整个提交事务回滚
        let long_title = "长".repeat(MAX_TITLE + 1);
        let err = submit(&db, input("c-rollback", "task", &long_title)).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert_eq!(count_rows(&db, "quick_capture_items"), 0, "条目应回滚");
        assert_eq!(count_rows(&db, "tasks"), 0, "任务应回滚");
        let st = state(&db).expect("状态应可读");
        assert!(st.draft.is_some(), "提交失败不得丢草稿");
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn draft_save_restore_clear_and_not_confused_with_items() {
        let (dir, db) = temp_db("draft");
        // 初始无草稿
        assert!(state(&db).expect("状态").draft.is_none());
        // 保存 → 恢复
        let saved = save_draft(&db, "idea", "半截想法").expect("保存草稿");
        assert!(!saved.saved_at.is_empty());
        let st = state(&db).expect("状态");
        let draft = st.draft.expect("应有草稿");
        assert_eq!(draft.kind, "idea");
        assert_eq!(draft.content, "半截想法");
        // 草稿不是收集箱条目
        assert_eq!(count_rows(&db, "quick_capture_items"), 0);
        // 空内容 = 清空草稿
        let cleared = save_draft(&db, "idea", "   ").expect("清空草稿");
        assert!(!cleared.saved_at.is_empty());
        assert!(state(&db).expect("状态").draft.is_none());
        // clear_draft 幂等
        let files = files_for(&dir);
        clear_draft(&db, &files).expect("清空应成功");
        assert!(state(&db).expect("状态").draft.is_none());
        // 提交成功在事务内清草稿
        save_draft(&db, "text", "待提交").expect("保存草稿");
        submit(&db, input("c-draft", "text", "待提交")).expect("提交");
        assert!(
            state(&db).expect("状态").draft.is_none(),
            "提交成功应清草稿"
        );
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn mark_handled_delete_and_convert() {
        let (dir, db) = temp_db("ops");
        let idea = submit(&db, input("c-idea", "idea", "灵感")).expect("提交");
        let handled = mark_handled(&db, &idea.id).expect("标记已处理");
        assert_eq!(handled.status, "handled");
        assert_eq!(count_rows(&db, "quick_capture_items"), 1);

        let link = submit(&db, input("c-link", "link", "https://example.com")).expect("提交");
        let converted = convert_to_task(&db, &link.id).expect("转任务");
        assert_eq!(converted.status, "converted");
        let tid = converted.task_id.expect("应有 task_id");
        assert_eq!(
            get_task(&db, &tid).expect("任务应可查").title,
            "https://example.com"
        );
        // 幂等：再次转换不新建任务
        let again = convert_to_task(&db, &link.id).expect("再次转任务");
        assert_eq!(again.task_id.as_deref(), Some(tid.as_str()));
        assert_eq!(count_rows(&db, "tasks"), 1, "不得重复建任务");

        let files = files_for(&dir);
        delete(&db, &idea.id, &files).expect("删除应成功");
        let err = delete(&db, &idea.id, &files).unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "重复删除应 NotFound");
        // 删除 converted 条目不删除任务
        delete(&db, &link.id, &files).expect("删除应成功");
        assert_eq!(count_rows(&db, "tasks"), 1);
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn task_and_todo_submit_create_queryable_tasks() {
        let (dir, db) = temp_db("tasks");
        // task：复用自然语言解析（时间进入 due_at）
        let r = submit(&db, input("c-task", "task", "明天下午三点开会")).expect("提交 task");
        let task = get_task(&db, &r.task_id.expect("task_id")).expect("任务应可查");
        assert_eq!(task.title, "开会");
        assert!(task.due_at.is_some(), "task 类型应解析时间");
        // todo：只建任务，不解析时间/提醒
        let r = submit(&db, input("c-todo", "todo", "明天下午三点写周报")).expect("提交 todo");
        let todo = get_task(&db, &r.task_id.expect("task_id")).expect("任务应可查");
        assert_eq!(todo.title, "明天下午三点写周报");
        assert!(todo.due_at.is_none(), "todo 不解析时间");
        assert!(todo.remind_at.is_none(), "todo 不写提醒");
        // 多行正文：首行进标题，其余进描述
        let r = submit(&db, input("c-multi", "todo", "写周报\n第二行说明\n第三行")).expect("提交");
        let multi = get_task(&db, &r.task_id.expect("task_id")).expect("任务应可查");
        assert_eq!(multi.title, "写周报");
        assert!(multi.description.contains("第二行说明"));
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn list_filters_and_limits() {
        let (dir, db) = temp_db("list");
        for i in 0..3 {
            submit(&db, input(&format!("c-inbox-{i}"), "idea", "想法")).expect("提交");
        }
        let r = submit(&db, input("c-task", "task", "任务")).expect("提交");
        assert_eq!(r.status, "converted");

        let inbox = list(&db, Some("inbox"), None, None, None, None).expect("列表");
        assert_eq!(inbox.len(), 3);
        assert!(inbox.iter().all(|i| i.status == "inbox"));
        let all = list(&db, None, None, None, None, None).expect("列表");
        assert_eq!(all.len(), 4);
        let all_explicit = list(&db, Some("all"), None, None, None, None).expect("列表");
        assert_eq!(all_explicit.len(), 4);
        let page = list(&db, None, None, None, Some(2), Some(1)).expect("分页");
        assert_eq!(page.len(), 2);
        // 非法状态拒绝
        assert!(matches!(
            list(&db, Some("bogus"), None, None, None, None),
            Err(AppError::Validation(_))
        ));
        // 上限夹取：请求超大 limit 不应报错
        let capped = list(&db, None, None, None, Some(9999), None).expect("夹取上限");
        assert_eq!(capped.len(), 4);
        // 类型 + 搜索 + 状态组合；% 按字面量
        let ideas = list(&db, None, Some("idea"), None, None, None).expect("按类型");
        assert_eq!(ideas.len(), 3);
        let hit = list(&db, None, None, Some("想法"), None, None).expect("搜索正文");
        assert_eq!(hit.len(), 3);
        let miss = list(&db, None, None, Some("%"), None, None).expect("字面量搜索");
        assert_eq!(miss.len(), 0);
        assert!(matches!(
            list(&db, None, Some("bogus"), None, None, None),
            Err(AppError::Validation(_))
        ));
        assert_eq!(get(&db, &all[0].id).expect("按 ID 读取").id, all[0].id);
        assert!(matches!(get(&db, "missing"), Err(AppError::NotFound(_))));
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn last_type_setting_and_state() {
        let (dir, db) = temp_db("settings");
        assert_eq!(last_type(&db), "task", "缺失时回退 task");
        set_last_type(&db, "todo").expect("写设置");
        assert_eq!(last_type(&db), "todo");
        assert_eq!(state(&db).expect("状态").last_type, "todo");
        assert!(matches!(
            set_last_type(&db, "bogus"),
            Err(AppError::Validation(_))
        ));
        // 直接写非法值：读取时回退默认，不 panic
        db.set_setting(SETTING_LAST_TYPE, serde_json::Value::String("bogus".into()))
            .expect("写设置");
        assert_eq!(last_type(&db), "task");
        drop(db);
        cleanup(&dir);
    }

    // ── 图片附件与草稿/提交联动（v80）──────────────────────────

    #[test]
    fn draft_with_only_images_survives_and_restores() {
        let (dir, db) = temp_db("att-draft");
        let files = files_for(&dir);
        let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加图片");
        // 没有任何正文：save_draft 不能把草稿行删掉，否则图片无法恢复
        save_draft(&db, "task", "").expect("保存空草稿");
        let st = state(&db).expect("状态");
        let draft = st.draft.expect("有附件时草稿必须存在");
        assert_eq!(draft.content, "");
        assert_eq!(draft.attachments.len(), 1);
        assert_eq!(draft.attachments[0].id, a.id);
        // 正常正文 + 附件
        save_draft(&db, "task", "买菜").expect("保存正文");
        let draft = state(&db).expect("状态").draft.expect("草稿");
        assert_eq!(draft.content, "买菜");
        assert_eq!(draft.attachments.len(), 1);
        // 显式清空草稿：附件行与文件一起回收
        clear_draft(&db, &files).expect("清空");
        assert!(state(&db).expect("状态").draft.is_none());
        assert!(!files.image_abs(&a.id).exists());
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn focus_page_keyset_keeps_same_timestamp_items_stable() {
        let (dir, db) = temp_db("focus");
        let created = "2026-12-02T01:00:00.000Z";
        for (id, content) in [
            ("f1", "第一条"),
            ("f2", "第二条"),
            ("f3", "第三条"),
            ("f4", "第四条"),
        ] {
            db.with_conn(|conn| {
                conn.execute(
                    "INSERT INTO quick_capture_items \
                     (id, client_id, kind, content, status, created_at, updated_at) \
                     VALUES (?1, ?1, 'text', ?2, 'inbox', ?3, ?3)",
                    params![id, content, created],
                )?;
                Ok(())
            })
            .unwrap();
        }

        let first = focus_page(&db, Some("inbox"), None, None, Some(2), None, None).unwrap();
        assert_eq!(first.total, 4);
        assert_eq!(first.items.len(), 2);
        assert!(first.has_more);
        assert!(first.next_cursor.is_some());
        assert!(first.session_token.starts_with("v2:"));
        // 会话开始后新加入的捕获（更高 rowid）不得进入本次会话，初始总数也不跳动。
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO quick_capture_items \
                 (id, client_id, kind, content, status, created_at, updated_at) \
                 VALUES ('late', 'late', 'text', '会话开始后新增', 'inbox', \
                         '2026-12-02T02:00:00.000Z', '2026-12-02T02:00:00.000Z')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        let second = focus_page(
            &db,
            Some("inbox"),
            None,
            None,
            Some(2),
            first.next_cursor.as_deref(),
            Some(&first.session_token),
        )
        .unwrap();
        assert_eq!(second.total, 4, "会话总数必须冻结");
        assert_eq!(second.items.len(), 2);
        assert!(!second.has_more);
        let mut ids = first.items.iter().map(|i| i.id.clone()).collect::<Vec<_>>();
        ids.extend(second.items.iter().map(|i| i.id.clone()));
        assert_eq!(ids.len(), 4);
        assert_eq!(
            ids.iter().collect::<std::collections::HashSet<_>>().len(),
            4
        );
        assert!(!ids.iter().any(|id| id == "late"));
        // v1（rowid 高水位）已废弃，必须按失效会话拒绝；v2 非数字同样拒绝。
        assert!(
            focus_page(
                &db,
                Some("inbox"),
                None,
                None,
                Some(10),
                None,
                Some("v1:bad")
            )
            .is_err(),
            "废弃的 v1 会话 token 必须拒绝"
        );
        assert!(
            focus_page(
                &db,
                Some("inbox"),
                None,
                None,
                Some(10),
                None,
                Some("v2:bad")
            )
            .is_err(),
            "非法会话 token 必须拒绝"
        );
        assert!(
            focus_page(&db, Some("bogus"), None, None, Some(10), None, None).is_err(),
            "非法状态必须拒绝"
        );
        cleanup(&dir);
    }

    #[test]
    fn batch_actions_report_per_item_results() {
        let (dir, db) = temp_db("batch");
        for (id, status) in [
            ("b1", "inbox"),
            ("b2", "inbox"),
            ("b3", "handled"),
            ("b4", "converted"),
        ] {
            db.with_conn(|conn| {
                conn.execute(
                    "INSERT INTO quick_capture_items \
                     (id, client_id, kind, content, status, created_at, updated_at) \
                     VALUES (?1, ?1, 'text', ?1, ?2, '2026-12-02T01:00:00Z', '2026-12-02T01:00:00Z')",
                    params![id, status],
                )?;
                Ok(())
            })
            .unwrap();
        }

        let report = batch_mark_handled(
            &db,
            &[
                "b1".into(),
                "b2".into(),
                "b3".into(),
                "b4".into(),
                "missing".into(),
            ],
        )
        .unwrap();
        assert_eq!(report.requested, 5);
        assert_eq!(report.succeeded, 2);
        assert_eq!(report.skipped, 2);
        assert_eq!(report.failed.len(), 1);
        assert_eq!(report.succeeded_ids.len(), 2);

        let convert = batch_convert_to_task(&db, &["b1".into(), "missing".into()]).unwrap();
        assert_eq!(convert.succeeded, 1);
        assert_eq!(convert.failed.len(), 1);
        assert!(batch_mark_handled(&db, &[]).is_err());
        cleanup(&dir);
    }

    #[test]
    fn deliver_to_shelf_is_idempotent_and_keeps_capture() {
        let (dir, db) = temp_db("deliver");
        let group = crate::shelf::group_create(&db, "收集投递").unwrap();
        let capture = submit(&db, input("d1", "text", "投递正文")).unwrap();

        let first = deliver_to_shelf(&db, &capture.id, &group.id).unwrap();
        assert!(!first.duplicate);
        assert_eq!(first.delivery_count, 1);
        let second = deliver_to_shelf(&db, &capture.id, &group.id).unwrap();
        assert!(second.duplicate);
        assert_eq!(second.shelf_item_id, first.shelf_item_id);
        assert_eq!(second.delivery_count, 2);

        let item = get(&db, &capture.id).unwrap();
        assert_eq!(item.status, "inbox", "投递不改变捕获状态");
        assert_eq!(count_rows(&db, "shelf_items"), 1, "重复投递不重复创建");
        assert_eq!(count_rows(&db, "capture_shelf_deliveries"), 1);
        assert!(deliver_to_shelf(&db, "missing", &group.id).is_err());
        cleanup(&dir);
    }

    #[test]
    fn submit_moves_draft_attachments_onto_the_item() {
        let (dir, db) = temp_db("att-submit");
        let files = files_for(&dir);
        let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
        save_draft(&db, "text", "带图的想法").expect("保存草稿");
        let mut inp = input("att-client", "text", "带图的想法");
        inp.attachment_ids = vec![a.id.clone()];
        let r = submit(&db, inp).expect("提交");
        assert_eq!(r.status, "inbox");
        let items = list(&db, None, None, None, None, None).expect("列表");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].attachments.len(), 1);
        assert_eq!(items[0].attachments[0].id, a.id);
        assert!(files.image_abs(&a.id).is_file(), "转正后原图仍在");
        assert!(state(&db).expect("状态").draft.is_none(), "提交后草稿清空");
        // 再读一次：附件归属已从草稿转到条目
        let item = list(&db, None, None, None, None, None).expect("列表")[0].clone();
        assert_eq!(item.attachments.len(), 1);
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn duplicate_submit_never_duplicates_attachments() {
        let (dir, db) = temp_db("att-dup");
        let files = files_for(&dir);
        let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
        let mut inp = input("att-dup-client", "text", "图");
        inp.attachment_ids = vec![a.id.clone()];
        let first = submit(&db, inp.clone()).expect("首次提交");
        let again = submit(&db, inp).expect("重复提交");
        assert!(again.duplicate);
        assert_eq!(again.id, first.id);
        let items = list(&db, None, None, None, None, None).expect("列表");
        assert_eq!(items.len(), 1, "不得新增条目");
        assert_eq!(items[0].attachments.len(), 1, "不得重复挂附件");
        // 文件只有一个
        let count = std::fs::read_dir(files.root.join("images"))
            .unwrap()
            .count();
        assert_eq!(count, 1);
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn submit_with_stale_attachment_rolls_back_and_keeps_draft() {
        let (dir, db) = temp_db("att-stale");
        let files = files_for(&dir);
        let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
        save_draft(&db, "text", "正文").expect("草稿");
        // 用户在另一个入口删掉了这张图（或已提交过）：ID 失效
        attachments::remove_draft(&db, &files, &a.id).expect("删除附件");
        let mut inp = input("att-stale-client", "text", "正文");
        inp.attachment_ids = vec![a.id.clone()];
        let err = submit(&db, inp).expect_err("附件失效应失败");
        assert!(matches!(err, AppError::Conflict(_)));
        assert_eq!(count_rows(&db, "quick_capture_items"), 0, "整体回滚");
        assert!(state(&db).expect("状态").draft.is_some(), "草稿保留供重试");
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn failed_task_submit_keeps_attachments_as_draft() {
        let (dir, db) = temp_db("att-rollback");
        let files = files_for(&dir);
        let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
        save_draft(&db, "task", "长标题").expect("草稿");
        // 标题超长 → 建任务失败 → 整个事务回滚，附件仍属于草稿
        let long_title = "长".repeat(MAX_TITLE + 1);
        let mut inp = input("att-rollback-client", "task", &long_title);
        inp.attachment_ids = vec![a.id.clone()];
        assert!(submit(&db, inp).is_err());
        let draft = state(&db).expect("状态").draft.expect("草稿保留");
        assert_eq!(draft.attachments.len(), 1, "提交失败不得丢图");
        assert!(files.image_abs(&a.id).is_file());
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn deleting_item_removes_attachment_rows_and_files() {
        let (dir, db) = temp_db("att-delete");
        let files = files_for(&dir);
        let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
        let mut inp = input("att-del-client", "idea", "带图");
        inp.attachment_ids = vec![a.id.clone()];
        let item = submit(&db, inp).expect("提交");
        delete(&db, &item.id, &files).expect("删除条目");
        assert_eq!(count_rows(&db, "quick_capture_attachments"), 0);
        assert!(!files.image_abs(&a.id).exists());
        assert!(!files.thumb_abs(&a.id).exists());
        drop(db);
        cleanup(&dir);
    }

    #[test]
    fn attachments_survive_mark_handled_and_convert() {
        let (dir, db) = temp_db("att-ops");
        let files = files_for(&dir);
        let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加");
        let mut inp = input("att-ops-client", "idea", "带图");
        inp.attachment_ids = vec![a.id.clone()];
        let item = submit(&db, inp).expect("提交");
        let handled = mark_handled(&db, &item.id).expect("已处理");
        assert_eq!(handled.attachments.len(), 1, "已处理记录仍能看原图");
        let converted = convert_to_task(&db, &item.id).expect("转任务");
        assert_eq!(converted.attachments.len(), 1, "已转任务仍能看原图");
        drop(db);
        cleanup(&dir);
    }

    // ── ingest_seq 会话快照（v123）─────────────────────────────

    fn read_ingest_seq(db: &Db, id: &str) -> Option<i64> {
        db.with_read(|conn| {
            let seq = conn
                .query_row(
                    "SELECT ingest_seq FROM quick_capture_items WHERE id = ?1",
                    params![id],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?;
            Ok::<_, AppError>(seq)
        })
        .unwrap()
    }

    #[test]
    fn ingest_seq_monotonic_and_assigned_within_submit_transaction() {
        let (dir, db) = temp_db("seq-monotonic");
        let a = submit(&db, input("seq-a", "idea", "甲条")).expect("提交甲");
        let b = submit(&db, input("seq-b", "idea", "乙条")).expect("提交乙");
        let seq_a = read_ingest_seq(&db, &a.id).expect("甲应有序号");
        let seq_b = read_ingest_seq(&db, &b.id).expect("乙应有序号");
        assert!(seq_b > seq_a, "序号必须单调递增，不得复用");
        cleanup(&dir);
    }

    #[test]
    fn focus_session_excludes_late_capture_after_deleting_max_seq() {
        let (dir, db) = temp_db("focus-del");
        for (id, content) in [("d1", "第一条"), ("d2", "第二条"), ("d3", "第三条")] {
            submit(&db, input(id, "idea", content)).expect("提交");
        }
        let first = focus_page(&db, Some("inbox"), None, None, Some(10), None, None).unwrap();
        assert_eq!(first.total, 3);

        // 记录并删除当前 ingest_seq 最大的那条。
        let (deleted_id, deleted_seq): (String, i64) = db
            .with_read(|conn| {
                let row = conn.query_row(
                    "SELECT id, ingest_seq FROM quick_capture_items \
                     ORDER BY ingest_seq DESC LIMIT 1",
                    [],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
                )?;
                Ok::<_, AppError>(row)
            })
            .unwrap();
        let files = files_for(&dir);
        delete(&db, &deleted_id, &files).expect("删除应成功");

        // 会话开始后新捕获：序号必须严格大于被删除序号，不复用被删序号。
        let late = submit(&db, input("d-late", "idea", "会话后新增")).expect("提交迟到记录");
        let late_seq = read_ingest_seq(&db, &late.id).expect("迟到记录应有序号");
        assert!(late_seq > deleted_seq, "新记录序号不得复用被删除序号");

        // 继续旧会话：迟到记录序号高于会话高水位，不得混入。被删除的最大序号条目
        // 已不在库中，存活的会话内条目为 d1/d2 两条；迟到记录不得把总数抬高。
        let second = focus_page(
            &db,
            Some("inbox"),
            None,
            None,
            Some(10),
            first.next_cursor.as_deref(),
            Some(&first.session_token),
        )
        .unwrap();
        assert_eq!(second.total, 2, "迟到记录不得计入旧会话总数");
        let all_ids: Vec<String> = first
            .items
            .iter()
            .chain(second.items.iter())
            .map(|i| i.id.clone())
            .collect();
        assert!(!all_ids.contains(&"d-late".to_string()));
        cleanup(&dir);
    }

    // ── 批量投递 / 批量转任务报告 ──────────────────────────────

    #[test]
    fn batch_deliver_partitions_delivered_duplicate_failed_and_validates_limits() {
        let (dir, db) = temp_db("batch-deliver");
        let group = crate::shelf::group_create(&db, "投递分区").unwrap();
        let c1 = submit(&db, input("bd1", "text", "投递正文一")).unwrap();
        let c2 = submit(&db, input("bd2", "text", "投递正文二")).unwrap();
        // c1 已投递过一次：批量内第二次投递为 duplicate。
        deliver_to_shelf(&db, &c1.id, &group.id).unwrap();

        let report = batch_deliver_to_shelf(
            &db,
            &[c1.id.clone(), c2.id.clone(), "missing".into()],
            &group.id,
        )
        .unwrap();
        assert_eq!(report.requested, 3);
        assert_eq!(report.delivered, 1);
        assert_eq!(report.duplicate, 1);
        assert_eq!(report.failed, 1);
        let failed = report
            .items
            .iter()
            .find(|i| i.status == "failed")
            .expect("应有失败项");
        assert_eq!(failed.capture_id, "missing");
        assert!(failed.reason.is_some());
        assert!(failed.shelf_item_id.is_none());
        let dup = report
            .items
            .iter()
            .find(|i| i.status == "duplicate")
            .unwrap();
        assert_eq!(dup.target_id, group.id);

        // 空列表与超限（>100）明确报错；空分区报错。
        assert!(batch_deliver_to_shelf(&db, &[], &group.id).is_err());
        let too_many: Vec<String> = (0..=MAX_BATCH).map(|i| format!("x{i}")).collect();
        assert!(batch_deliver_to_shelf(&db, &too_many, &group.id).is_err());
        assert!(batch_deliver_to_shelf(&db, &[c2.id.clone()], "  ").is_err());
        cleanup(&dir);
    }

    #[test]
    fn batch_convert_reports_created_existing_and_failed() {
        let (dir, db) = temp_db("batch-convert");
        let a = submit(&db, input("bc1", "idea", "新建任务甲")).unwrap();
        let b = submit(&db, input("bc2", "idea", "已有任务乙")).unwrap();
        // b 先单独转一次：批量内属于命中已有任务（existing）。
        convert_to_task(&db, &b.id).unwrap();

        let report =
            batch_convert_to_task(&db, &[a.id.clone(), b.id.clone(), "missing".into()]).unwrap();
        assert_eq!(report.succeeded, 2);
        assert_eq!(report.created, Some(1));
        assert_eq!(report.existing, Some(1));
        assert_eq!(report.failed.len(), 1);
        assert_eq!(report.failed[0].id, "missing");
        cleanup(&dir);
    }

    #[test]
    fn batch_deliver_does_not_migrate_attachments() {
        let (dir, db) = temp_db("batch-deliver-att");
        let files = files_for(&dir);
        let a = attachments::add(&db, &files, &png_base64(4, 4), "image/png").expect("添加图片");
        let mut inp = input("bd-att-client", "idea", "带图条目");
        inp.attachment_ids = vec![a.id.clone()];
        let item = submit(&db, inp).expect("提交");
        let group = crate::shelf::group_create(&db, "附件分区").unwrap();

        let report = batch_deliver_to_shelf(&db, &[item.id.clone()], &group.id).unwrap();
        assert_eq!(report.delivered, 1);

        // 附件仍挂在原收集箱条目上，没有随投递迁走；原图文件仍在。
        let after = get(&db, &item.id).expect("重读条目");
        assert_eq!(after.attachments.len(), 1, "附件留在原条目");
        assert!(files.image_abs(&a.id).is_file());
        drop(db);
        cleanup(&dir);
    }
}
