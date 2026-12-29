//! 手机小说批注回传（手机 push → 桌面端「手机批注」待处理收件表，v175）。
//!
//! 边界：
//! - 实体 `novel_mobile_intake` 只写入独立的 `novel_mobile_intake` 表，绝不直接改
//!   章节、审校或笔记；收入资料 / 忽略由桌面端用户显式发起；
//! - 行 id 使用手机生成的幂等 op_id：同一 id、同一设备、同一冻结载荷重试只 ACK；
//!   载荷不同或换设备一律拒绝，绝不覆盖已有行；
//! - 新入列必须能核实来源：作品是进行中的小说且章节属于该作品，否则以
//!   `source_missing` 冲突保留手机端副本；已受理的旧请求不受此限制；
//! - 所有权映射 `novel_mobile_submission_owners` 记录已鉴权的设备与载荷哈希，
//!   是回执查询的唯一归属依据；只存本机，不随可移植备份迁移。

use super::*;
use rusqlite::Row;
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// 摘录上限与手机端 `ANNOTATION_EXCERPT_MAX` 保持一致。
pub(crate) const MAX_EXCERPT_CHARS: usize = 120;
/// 想法上限与手机端 `ANNOTATION_NOTE_MAX` 保持一致。
pub(crate) const MAX_IDEA_CHARS: usize = 500;
pub(crate) const INTAKE_KIND_EXCERPT: &str = "excerpt";
const MAX_ID_CHARS: usize = 120;
const MAX_HASH_CHARS: usize = 128;
/// 段落序号上界，只用于拒绝明显非法的输入。
const MAX_PARAGRAPH_INDEX: i64 = 1_000_000;

/// 冻结载荷的键。`destination` 是手机端的配对门禁信息，服务端只校验类型。
const PATCH_KEYS: [&str; 10] = [
    "kind",
    "projectId",
    "chapterId",
    "paragraphIndex",
    "excerpt",
    "idea",
    "clientSavedAt",
    "clientSentAt",
    "chapterUpdatedAt",
    "chapterHash",
];

/// v175：手机小说批注待处理收件表与提交所有权映射。
///
/// 收件表对作品 / 章节只用弱引用：删除项目或章节不能级联抹掉用户已经收到的
/// 批注；历史照常显示，处理前再核实来源。所有权映射只在本机有意义。
pub const MIGRATION_175: (i64, &str) = (
    175,
    r#"
CREATE TABLE IF NOT EXISTS novel_mobile_intake (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('excerpt', 'inspiration')),
  payload_version INTEGER NOT NULL DEFAULT 1,
  snapshot_hash TEXT NOT NULL,
  project_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  paragraph_index INTEGER NOT NULL DEFAULT 0,
  chapter_updated_at TEXT,
  chapter_hash TEXT,
  excerpt_text TEXT NOT NULL DEFAULT '',
  idea_text TEXT NOT NULL DEFAULT '',
  client_saved_at INTEGER NOT NULL,
  client_sent_at INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'materialized', 'ignored')),
  revision INTEGER NOT NULL DEFAULT 1,
  resolved_at TEXT,
  target_kind TEXT NOT NULL DEFAULT 'none'
    CHECK (target_kind IN ('none', 'note', 'review_issue')),
  target_id TEXT,
  target_project_id TEXT,
  resolution_reason TEXT NOT NULL DEFAULT '',
  resolution_note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_novel_mobile_intake_inbox
  ON novel_mobile_intake(kind, status, received_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_novel_mobile_intake_project
  ON novel_mobile_intake(project_id, status, received_at DESC, id);

CREATE TABLE IF NOT EXISTS novel_mobile_submission_owners (
  submission_kind TEXT NOT NULL
    CHECK (submission_kind IN ('draft', 'excerpt', 'inspiration')),
  submission_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  PRIMARY KEY (submission_kind, submission_id)
);
"#,
);

/// 一条已通过结构与上限校验的冻结载荷。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct IntakeSubmission {
    pub kind: String,
    pub project_id: String,
    pub chapter_id: String,
    pub paragraph_index: i64,
    pub excerpt: String,
    pub idea: String,
    pub client_saved_at: i64,
    pub client_sent_at: i64,
    pub chapter_updated_at: Option<String>,
    pub chapter_hash: Option<String>,
}

fn text_field<'a>(patch: &'a Map<String, Value>, key: &str) -> Result<&'a str, ()> {
    match patch.get(key) {
        Some(Value::String(value)) => Ok(value.as_str()),
        _ => Err(()),
    }
}

fn count_field(patch: &Map<String, Value>, key: &str) -> Result<i64, ()> {
    match patch.get(key) {
        Some(Value::Number(number)) => number.as_i64().ok_or(()),
        _ => Err(()),
    }
}

fn optional_text_field<'a>(
    patch: &'a Map<String, Value>,
    key: &str,
) -> Result<Option<&'a str>, ()> {
    match patch.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.as_str())),
        _ => Err(()),
    }
}

/// 标识不能为空、不能带首尾空白；缺字段或类型错误都不按空值兜底。
fn bounded_id(value: &str) -> bool {
    !value.is_empty() && value.trim() == value && value.chars().count() <= MAX_ID_CHARS
}

fn bounded_optional_text(value: Option<&str>, max_chars: usize) -> bool {
    value
        .map(|text| text.chars().count() <= max_chars && !text.contains('\0'))
        .unwrap_or(true)
}

/// op_id 必须是规范的小写 UUID，且与 op.id 一致；它就是收件表的行 id。
fn canonical_op_id(op: &SyncOp) -> Option<&str> {
    let op_id = op.op_id.trim();
    if op_id.is_empty() || op.id.trim() != op_id {
        return None;
    }
    Uuid::parse_str(op_id)
        .ok()
        .filter(|uuid| uuid.to_string() == op_id)
        .map(|_| op_id)
}

/// 严格校验冻结载荷：键集合、类型、上限全部符合才返回，否则按 invalid_patch 拒绝。
pub(crate) fn parse_intake_patch(op: &SyncOp) -> Result<IntakeSubmission, ()> {
    if op.deleted {
        return Err(());
    }
    for key in op.patch.keys() {
        if key != "destination" && !PATCH_KEYS.contains(&key.as_str()) {
            return Err(());
        }
    }
    if let Some(destination) = op.patch.get("destination") {
        if !matches!(destination, Value::String(_) | Value::Null) {
            return Err(());
        }
    }
    let kind = text_field(&op.patch, "kind")?;
    if kind != INTAKE_KIND_EXCERPT {
        return Err(());
    }
    let project_id = text_field(&op.patch, "projectId")?;
    let chapter_id = text_field(&op.patch, "chapterId")?;
    let paragraph_index = count_field(&op.patch, "paragraphIndex")?;
    let excerpt = text_field(&op.patch, "excerpt")?;
    let idea = text_field(&op.patch, "idea")?;
    let client_saved_at = count_field(&op.patch, "clientSavedAt")?;
    let client_sent_at = count_field(&op.patch, "clientSentAt")?;
    let chapter_updated_at = optional_text_field(&op.patch, "chapterUpdatedAt")?;
    let chapter_hash = optional_text_field(&op.patch, "chapterHash")?;
    let valid = bounded_id(project_id)
        && bounded_id(chapter_id)
        && (0..=MAX_PARAGRAPH_INDEX).contains(&paragraph_index)
        && excerpt.chars().count() <= MAX_EXCERPT_CHARS
        && idea.chars().count() <= MAX_IDEA_CHARS
        && !excerpt.contains('\0')
        && !idea.contains('\0')
        && (!excerpt.trim().is_empty() || !idea.trim().is_empty())
        && client_saved_at >= 0
        && client_sent_at >= 0
        && bounded_optional_text(chapter_updated_at, MAX_ID_CHARS)
        && bounded_optional_text(chapter_hash, MAX_HASH_CHARS);
    if !valid {
        return Err(());
    }
    Ok(IntakeSubmission {
        kind: kind.to_owned(),
        project_id: project_id.to_owned(),
        chapter_id: chapter_id.to_owned(),
        paragraph_index,
        excerpt: excerpt.to_owned(),
        idea: idea.to_owned(),
        client_saved_at,
        client_sent_at,
        chapter_updated_at: chapter_updated_at.map(str::to_owned),
        chapter_hash: chapter_hash.map(str::to_owned),
    })
}

/// 冻结载荷摘要：数组各元素按固定顺序序列化为紧凑 JSON 后取 SHA-256，
/// 与手机端 `JSON.stringify([...])` 的输出逐字节一致（可空字段为 null）。
pub(crate) fn intake_snapshot_hash(submission: &IntakeSubmission) -> String {
    let canonical = serde_json::to_string(&serde_json::json!([
        submission.kind.as_str(),
        submission.project_id.as_str(),
        submission.chapter_id.as_str(),
        submission.paragraph_index,
        submission.excerpt.as_str(),
        submission.idea.as_str(),
        submission.client_saved_at,
        submission.client_sent_at,
        &submission.chapter_updated_at,
        &submission.chapter_hash,
    ]))
    .unwrap_or_default();
    format!("{:x}", Sha256::digest(canonical.as_bytes()))
}

pub(crate) fn load_submission_owner_in_conn(
    conn: &Connection,
    kind: &str,
    id: &str,
) -> AppResult<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT device_id FROM novel_mobile_submission_owners
             WHERE submission_kind = ?1 AND submission_id = ?2",
            params![kind, id],
            |row| row.get(0),
        )
        .optional()?)
}

/// 接收一条手机批注：幂等与归属先于来源校验，只有新入列才写收件表与所有权。
pub(crate) fn apply_novel_intake_op(
    conn: &Connection,
    device_id: &str,
    op: &SyncOp,
    ack: &mut Vec<String>,
    conflicts: &mut Vec<SyncConflict>,
) -> AppResult<()> {
    let (op_id, submission) = match (canonical_op_id(op), parse_intake_patch(op)) {
        (Some(id), Ok(parsed)) => (id, parsed),
        _ => {
            conflicts.push(conflict(op, "invalid_patch", None));
            return Ok(());
        }
    };
    let snapshot_hash = intake_snapshot_hash(&submission);

    // sync_ops 是瞬时表；持久行与所有权映射才是幂等的最终判据。
    let stored_hash: Option<String> = conn
        .query_row(
            "SELECT snapshot_hash FROM novel_mobile_intake WHERE id = ?1",
            params![op_id],
            |row| row.get(0),
        )
        .optional()?;
    let owner = load_submission_owner_in_conn(conn, INTAKE_KIND_EXCERPT, op_id)?;
    if owner.as_deref().is_some_and(|known| known != device_id) {
        conflicts.push(conflict(op, "permission_denied", None));
        return Ok(());
    }
    if let Some(stored) = stored_hash {
        if stored == snapshot_hash {
            // 已受理的请求在来源被删除 / 归档后仍可重放 ACK，且不改处理状态。
            ack_op(conn, device_id, op, ack)?;
        } else {
            conflicts.push(conflict(op, "invalid_patch", None));
        }
        return Ok(());
    }
    let receipt_owner: Option<String> = conn
        .query_row(
            "SELECT device_id FROM sync_ops WHERE op_id = ?1",
            params![op_id],
            |row| row.get(0),
        )
        .optional()?;
    if receipt_owner
        .as_deref()
        .is_some_and(|known| known != device_id)
    {
        conflicts.push(conflict(op, "permission_denied", None));
        return Ok(());
    }
    if owner.is_some() || receipt_owner.is_some() {
        // 已受理过的操作 id 在持久行缺失时不能再建一行。
        conflicts.push(conflict(op, "invalid_patch", None));
        return Ok(());
    }

    let target_valid: bool = conn.query_row(
        "SELECT EXISTS(
           SELECT 1 FROM novel_active_chapters c
           JOIN workspace_projects p ON p.id = c.project_id
           WHERE p.id = ?1 AND p.kind = 'novel' AND p.status = 'active' AND c.id = ?2
         )",
        params![submission.project_id, submission.chapter_id],
        |row| row.get(0),
    )?;
    if !target_valid {
        conflicts.push(conflict(op, "source_missing", None));
        return Ok(());
    }

    let now = now_iso();
    conn.execute(
        "INSERT INTO novel_mobile_intake
           (id, kind, payload_version, snapshot_hash, project_id, chapter_id, paragraph_index,
            chapter_updated_at, chapter_hash, excerpt_text, idea_text,
            client_saved_at, client_sent_at, received_at)
         VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            op_id,
            submission.kind,
            snapshot_hash,
            submission.project_id,
            submission.chapter_id,
            submission.paragraph_index,
            submission.chapter_updated_at,
            submission.chapter_hash,
            submission.excerpt,
            submission.idea,
            submission.client_saved_at,
            submission.client_sent_at,
            now,
        ],
    )?;
    conn.execute(
        "INSERT INTO novel_mobile_submission_owners
           (submission_kind, submission_id, device_id, payload_hash, accepted_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![INTAKE_KIND_EXCERPT, op_id, device_id, snapshot_hash, now],
    )?;
    ack_op(conn, device_id, op, ack)?;
    Ok(())
}

const INTAKE_COLUMNS: &str =
    "id, kind, project_id, chapter_id, paragraph_index, chapter_updated_at,
       chapter_hash, excerpt_text, idea_text, client_saved_at, client_sent_at, received_at,
       status, revision, resolved_at, target_kind, target_id, target_project_id,
       resolution_reason, resolution_note";

/// 收件表的原始行；章节标题与来源是否变化由读取方按需联查。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct IntakeRow {
    pub id: String,
    pub kind: String,
    pub project_id: String,
    pub chapter_id: String,
    pub paragraph_index: i64,
    pub chapter_updated_at: Option<String>,
    pub chapter_hash: Option<String>,
    pub excerpt_text: String,
    pub idea_text: String,
    pub client_saved_at: i64,
    pub client_sent_at: i64,
    pub received_at: String,
    pub status: String,
    pub revision: i64,
    pub resolved_at: Option<String>,
    pub target_kind: String,
    pub target_id: Option<String>,
    pub target_project_id: Option<String>,
    pub resolution_reason: String,
    pub resolution_note: String,
}

impl IntakeRow {
    pub(crate) fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            kind: row.get(1)?,
            project_id: row.get(2)?,
            chapter_id: row.get(3)?,
            paragraph_index: row.get(4)?,
            chapter_updated_at: row.get(5)?,
            chapter_hash: row.get(6)?,
            excerpt_text: row.get(7)?,
            idea_text: row.get(8)?,
            client_saved_at: row.get(9)?,
            client_sent_at: row.get(10)?,
            received_at: row.get(11)?,
            status: row.get(12)?,
            revision: row.get(13)?,
            resolved_at: row.get(14)?,
            target_kind: row.get(15)?,
            target_id: row.get(16)?,
            target_project_id: row.get(17)?,
            resolution_reason: row.get(18)?,
            resolution_note: row.get(19)?,
        })
    }
}

pub(crate) fn load_intake_in_conn(conn: &Connection, id: &str) -> AppResult<Option<IntakeRow>> {
    Ok(conn
        .query_row(
            &format!("SELECT {INTAKE_COLUMNS} FROM novel_mobile_intake WHERE id = ?1"),
            params![id],
            IntakeRow::from_row,
        )
        .optional()?)
}

/// 收件箱分页读取：按到达时间倒序（同一毫秒按 id 定序），从游标行之后继续。
/// 游标行已不存在时显式报错，避免悄悄回到第一页。
pub(crate) fn load_intake_page_in_conn(
    conn: &Connection,
    project_id: Option<&str>,
    status: Option<&str>,
    cursor_id: Option<&str>,
    limit: usize,
) -> AppResult<Vec<IntakeRow>> {
    let mut cursor_at = None;
    if let Some(id) = cursor_id {
        cursor_at = Some(
            conn.query_row(
                "SELECT received_at FROM novel_mobile_intake WHERE id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional()?
            .ok_or_else(|| AppError::Validation("批注列表游标已失效，请刷新".into()))?,
        );
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT {INTAKE_COLUMNS} FROM novel_mobile_intake
          WHERE (?1 IS NULL OR project_id = ?1)
            AND (?2 IS NULL OR status = ?2)
            AND (?3 IS NULL OR received_at < ?3 OR (received_at = ?3 AND id > ?4))
          ORDER BY received_at DESC, id ASC
          LIMIT ?5"
    ))?;
    let rows = stmt.query_map(
        params![project_id, status, cursor_at, cursor_id, limit as i64],
        IntakeRow::from_row,
    )?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

/// 桌面端一次处理要写入的结果；`pending` 表示恢复待处理（不带目标与时间）。
#[derive(Debug, Clone)]
pub(crate) struct IntakeResolution {
    pub status: &'static str,
    pub target_kind: &'static str,
    pub target_id: Option<String>,
    pub target_project_id: Option<String>,
    pub reason: String,
    pub note: String,
}

/// 带版本号的状态流转：`expected_revision` 与当前版本不一致时不改任何行。
pub(crate) fn resolve_intake_in_conn(
    conn: &Connection,
    id: &str,
    expected_revision: i64,
    resolution: &IntakeResolution,
) -> AppResult<IntakeRow> {
    let now = now_iso();
    let resolved_at: Option<&str> = (resolution.status != "pending").then_some(now.as_str());
    let updated = conn.execute(
        "UPDATE novel_mobile_intake
            SET status = ?2, resolved_at = ?3, target_kind = ?4, target_id = ?5,
                target_project_id = ?6, resolution_reason = ?7, resolution_note = ?8,
                revision = revision + 1
          WHERE id = ?1 AND revision = ?9",
        params![
            id,
            resolution.status,
            resolved_at,
            resolution.target_kind,
            resolution.target_id,
            resolution.target_project_id,
            resolution.reason,
            resolution.note,
            expected_revision,
        ],
    )?;
    if updated != 1 {
        return Err(AppError::Conflict("批注刚被处理过，请刷新后重试".into()));
    }
    load_intake_in_conn(conn, id)?.ok_or_else(|| AppError::NotFound("手机批注不存在".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile_sync::sync::apply_push;

    const OP_A: &str = "0b0f6a1e-8f2d-4c3b-9a57-1d2e3f4a5b6c";

    fn test_db() -> Db {
        Db::open_in_memory().unwrap()
    }

    fn insert_novel(db: &Db) {
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects
                   (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES ('p1', '雾港纪事', 'novel', 'active', '', NULL, '',
                         '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
                [],
            )?;
            conn.execute(
                "INSERT INTO novel_chapters
                   (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES ('c1', 'p1', NULL, '雾里的灯塔', '初稿正文', 4, 0,
                         '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn valid_patch() -> Value {
        serde_json::json!({
            "kind": "excerpt",
            "projectId": "p1",
            "chapterId": "c1",
            "paragraphIndex": 3,
            "excerpt": "灯塔在雾里眨了三下",
            "idea": "这里是不是该埋一个伏笔？",
            "clientSavedAt": 1766830000000i64,
            "clientSentAt": 1766830001000i64,
            "chapterUpdatedAt": "2026-12-01T08:00:00.000Z",
            "chapterHash": null,
            "destination": "[\"instance-a\",\"dev-a\",\"9f:2c:7e\"]"
        })
    }

    fn intake_op(op_id: &str, patch: Value) -> SyncOp {
        SyncOp {
            op_id: op_id.into(),
            entity: "novel_mobile_intake".into(),
            id: op_id.into(),
            base_rev: 0,
            patch: patch.as_object().cloned().unwrap_or_default(),
            deleted: false,
            base_fields: Map::new(),
        }
    }

    fn push(db: &Db, device: &str, op: SyncOp) -> PushResponse {
        apply_push(db, device, &[op]).unwrap()
    }

    fn count(db: &Db, table: &str) -> i64 {
        db.with_conn(|conn| {
            Ok(
                conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })?,
            )
        })
        .unwrap()
    }

    #[test]
    fn push_of_intake_lands_pending_with_owner_and_no_change_log() {
        let db = test_db();
        insert_novel(&db);
        let before = count(&db, "sync_changes");

        let result = push(&db, "device-1", intake_op(OP_A, valid_patch()));

        assert_eq!(result.ack, vec![OP_A.to_string()]);
        assert!(result.conflicts.is_empty());
        assert_eq!(count(&db, "sync_changes"), before, "批注回传不进入变更流");
        let row = db
            .with_conn(|conn| load_intake_in_conn(conn, OP_A))
            .unwrap()
            .expect("收件行应存在");
        assert_eq!(row.status, "pending");
        assert_eq!(row.revision, 1);
        assert_eq!(row.paragraph_index, 3);
        assert_eq!(row.idea_text, "这里是不是该埋一个伏笔？");
        let owner = db
            .with_conn(|conn| load_submission_owner_in_conn(conn, INTAKE_KIND_EXCERPT, OP_A))
            .unwrap();
        assert_eq!(owner.as_deref(), Some("device-1"));
    }

    #[test]
    fn replay_is_idempotent_but_changed_payload_or_other_device_is_rejected() {
        let db = test_db();
        insert_novel(&db);
        push(&db, "device-1", intake_op(OP_A, valid_patch()));

        let replay = push(&db, "device-1", intake_op(OP_A, valid_patch()));
        assert_eq!(replay.ack, vec![OP_A.to_string()]);
        assert_eq!(count(&db, "novel_mobile_intake"), 1);

        let mut changed = valid_patch();
        changed["idea"] = Value::String("改过的想法".into());
        let changed = push(&db, "device-1", intake_op(OP_A, changed));
        assert!(changed.ack.is_empty());
        assert_eq!(changed.conflicts[0].reason, "invalid_patch");

        let other_device = push(&db, "device-2", intake_op(OP_A, valid_patch()));
        assert!(other_device.ack.is_empty());
        assert_eq!(other_device.conflicts[0].reason, "permission_denied");
        assert_eq!(count(&db, "novel_mobile_intake"), 1);
        assert_eq!(count(&db, "sync_ops"), 1);
    }

    #[test]
    fn invalid_patches_are_rejected_without_writing() {
        let db = test_db();
        insert_novel(&db);
        let mut bad: Vec<(&str, SyncOp)> = Vec::new();
        let mut add = |label: &'static str, mutate: Box<dyn Fn(&mut Value)>| {
            let mut patch = valid_patch();
            mutate(&mut patch);
            bad.push((label, intake_op(OP_A, patch)));
        };
        add(
            "kind",
            Box::new(|p: &mut Value| p["kind"] = Value::String("draft".into())),
        );
        add(
            "missing key",
            Box::new(|p: &mut Value| {
                p.as_object_mut().unwrap().remove("idea");
            }),
        );
        add(
            "unknown key",
            Box::new(|p: &mut Value| p["extra"] = Value::Bool(true)),
        );
        add(
            "wrong destination type",
            Box::new(|p: &mut Value| p["destination"] = Value::Bool(true)),
        );
        add(
            "empty project",
            Box::new(|p: &mut Value| p["projectId"] = Value::String("".into())),
        );
        add(
            "padded chapter",
            Box::new(|p: &mut Value| p["chapterId"] = Value::String(" c1".into())),
        );
        add(
            "negative paragraph",
            Box::new(|p: &mut Value| p["paragraphIndex"] = Value::from(-1)),
        );
        add(
            "float paragraph",
            Box::new(|p: &mut Value| p["paragraphIndex"] = serde_json::json!(1.5)),
        );
        add(
            "excerpt too long",
            Box::new(|p: &mut Value| p["excerpt"] = Value::String("字".repeat(121))),
        );
        add(
            "idea too long",
            Box::new(|p: &mut Value| p["idea"] = Value::String("字".repeat(501))),
        );
        add(
            "both blank",
            Box::new(|p: &mut Value| {
                p["excerpt"] = Value::String("  ".into());
                p["idea"] = Value::String("".into());
            }),
        );
        add(
            "negative savedAt",
            Box::new(|p: &mut Value| p["clientSavedAt"] = Value::from(-1)),
        );
        add(
            "wrong updatedAt type",
            Box::new(|p: &mut Value| p["chapterUpdatedAt"] = Value::from(17)),
        );
        add(
            "nul in idea",
            Box::new(|p: &mut Value| p["idea"] = Value::String("a\0b".into())),
        );
        for (label, op) in bad {
            let result = push(&db, "device-1", op);
            assert!(result.ack.is_empty(), "{label}");
            assert_eq!(result.conflicts[0].reason, "invalid_patch", "{label}");
        }

        let mut deleted = intake_op(OP_A, valid_patch());
        deleted.deleted = true;
        let result = push(&db, "device-1", deleted);
        assert_eq!(result.conflicts[0].reason, "invalid_patch", "deleted");

        let mut mismatched = intake_op(OP_A, valid_patch());
        mismatched.id = "p1:c1".into();
        let result = push(&db, "device-1", mismatched);
        assert_eq!(result.conflicts[0].reason, "invalid_patch", "id mismatch");

        let result = push(&db, "device-1", intake_op("not-a-uuid", valid_patch()));
        assert_eq!(result.conflicts[0].reason, "invalid_patch", "op id shape");

        assert_eq!(count(&db, "novel_mobile_intake"), 0);
        assert_eq!(count(&db, "novel_mobile_submission_owners"), 0);
        assert_eq!(count(&db, "sync_ops"), 0);
    }

    #[test]
    fn new_intake_needs_verifiable_source_while_acknowledged_replays_survive() {
        let db = test_db();
        insert_novel(&db);

        let mut unknown_chapter = valid_patch();
        unknown_chapter["chapterId"] = Value::String("missing".into());
        let result = push(&db, "device-1", intake_op(OP_A, unknown_chapter));
        assert!(result.ack.is_empty());
        assert_eq!(result.conflicts[0].reason, "source_missing");

        push(&db, "device-1", intake_op(OP_A, valid_patch()));
        // 来源章节被删除后：旧行保持、同一请求仍可 ACK、新请求被拒。
        db.with_conn(|conn| {
            conn.execute("DELETE FROM novel_chapters WHERE id = 'c1'", [])?;
            Ok(())
        })
        .unwrap();
        let replay = push(&db, "device-1", intake_op(OP_A, valid_patch()));
        assert_eq!(replay.ack, vec![OP_A.to_string()]);
        let fresh = push(
            &db,
            "device-1",
            intake_op("7c1e4b92-5f3a-4d8e-9a10-2b6c7d8e9f01", valid_patch()),
        );
        assert_eq!(fresh.conflicts[0].reason, "source_missing");

        // 作品归档同样只拦新入列。
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO novel_chapters
                   (id, project_id, volume_id, title, content, word_count, sort_order, created_at, updated_at)
                 VALUES ('c2', 'p1', NULL, '第二章', '正文', 2, 1,
                         '2026-12-01T08:00:00.000Z', '2026-12-01T08:00:00.000Z')",
                [],
            )?;
            conn.execute(
                "UPDATE workspace_projects SET status = 'archived' WHERE id = 'p1'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        let mut other_chapter = valid_patch();
        other_chapter["chapterId"] = Value::String("c2".into());
        let archived = push(
            &db,
            "device-1",
            intake_op("7c1e4b92-5f3a-4d8e-9a10-2b6c7d8e9f02", other_chapter),
        );
        assert_eq!(archived.conflicts[0].reason, "source_missing");
        assert_eq!(count(&db, "novel_mobile_intake"), 1);
    }

    #[test]
    fn orphan_receipts_never_create_a_second_row() {
        let db = test_db();
        insert_novel(&db);
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO sync_ops (op_id, device_id, applied_at) VALUES (?1, 'device-1', '2026-12-27T08:00:00.000Z')",
                params![OP_A],
            )?;
            Ok(())
        })
        .unwrap();

        let same_device = push(&db, "device-1", intake_op(OP_A, valid_patch()));
        assert!(same_device.ack.is_empty());
        assert_eq!(same_device.conflicts[0].reason, "invalid_patch");

        let other_device = push(&db, "device-2", intake_op(OP_A, valid_patch()));
        assert_eq!(other_device.conflicts[0].reason, "permission_denied");
        assert_eq!(count(&db, "novel_mobile_intake"), 0);

        // 没有瞬时回执时由持久行与所有权映射兜底（例如恢复了不含 sync_ops 的备份）。
        db.with_conn(|conn| {
            conn.execute("DELETE FROM sync_ops", [])?;
            Ok(())
        })
        .unwrap();
        push(&db, "device-1", intake_op(OP_A, valid_patch()));
        db.with_conn(|conn| {
            conn.execute("DELETE FROM sync_ops", [])?;
            Ok(())
        })
        .unwrap();
        let without_receipt = push(&db, "device-1", intake_op(OP_A, valid_patch()));
        assert_eq!(without_receipt.ack, vec![OP_A.to_string()]);
        assert_eq!(count(&db, "novel_mobile_intake"), 1);
    }

    #[test]
    fn snapshot_hash_matches_phone_json_stringify() {
        let submission = IntakeSubmission {
            kind: "excerpt".into(),
            project_id: "p1".into(),
            chapter_id: "c1".into(),
            paragraph_index: 3,
            excerpt: "他说：\"走\\吧\"\n——第二行".into(),
            idea: "想法\r\t".into(),
            client_saved_at: 1766830000000,
            client_sent_at: 1766830001000,
            chapter_updated_at: Some("2026-12-01T08:00:00.000Z".into()),
            chapter_hash: None,
        };
        // 期望值由 Node 对同一数组做真实 JSON.stringify 后取 SHA-256 得到。
        assert_eq!(
            intake_snapshot_hash(&submission),
            "bd887c53e738ad90cbe2278b2da04c3d8c4f68c87fa5bfe058e3a1200195dfaf"
        );
    }
}
