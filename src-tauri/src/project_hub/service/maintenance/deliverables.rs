//! 正式交付物的登记与验收状态机（v126）。
//!
//! 复用 v78 既有 `project_deliverables` 表，**不新建交付物表**；此前该表只有读模型
//! （`snapshot::load_deliverables`），没有任何生产写入 API。
//!
//! 状态机（`docs/project-hub/13-项目管理业务闭环规范.md` §5）：
//!
//! ```text
//!         提交                通过
//! planned ──────▶ produced ──────▶ accepted
//!                   │  ▲
//!              驳回 │  │ 重新提交
//!                   ▼  │
//!                 rejected
//! ```
//!
//! 非法转换一律 `Conflict`；**不得**只改前端状态绕过服务端校验。
//!
//! 硬约束：
//! 1. 删除交付物登记**绝不**删除操作系统中的原始文件（`target_path` 只建引用）。
//! 2. 不写 `workspace_resource_links`：交付物登记与「项目现场产物」是两套语义，
//!    不合并（ADR-0027 §3.7）。
//! 3. 审计记录复用 `project_events`，只增不改；不新建历史表。

use super::*;

// ── 输入 ────────────────────────────────────────────────────────────

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeliverableInput {
    pub title: String,
    /// `file` / `document` / `build` / `asset` / `link` / `other`（表 CHECK 约束）。
    #[serde(default = "default_deliverable_kind")]
    pub kind: String,
    pub phase_id: Option<String>,
    /// 本地文件路径：只建引用，允许相对项目根的路径；不做存在性断言。
    #[serde(default)]
    pub target_path: String,
    #[serde(default)]
    pub external_url: String,
    #[serde(default)]
    pub evidence: String,
    pub sort_order: Option<i64>,
}

fn default_deliverable_kind() -> String {
    "file".into()
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeliverablePatch {
    pub expected_revision: i64,
    pub title: Option<String>,
    pub kind: Option<String>,
    /// 三态：`None` = 保持；`Some(None)` = 取消阶段关联。
    #[serde(default, deserialize_with = "double_option")]
    pub phase_id: Option<Option<String>>,
    pub target_path: Option<String>,
    pub external_url: Option<String>,
    pub evidence: Option<String>,
    pub sort_order: Option<i64>,
}

impl DeliverablePatch {
    fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.kind.is_none()
            && self.phase_id.is_none()
            && self.target_path.is_none()
            && self.external_url.is_none()
            && self.evidence.is_none()
            && self.sort_order.is_none()
    }
}

/// 状态流转动作。
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DeliverableAction {
    /// `planned → produced`、`rejected → produced`。
    Submit,
    /// `produced → accepted`。
    Accept,
    /// `produced → rejected`（必须填驳回原因）。
    Reject,
}

impl DeliverableAction {
    fn as_str(self) -> &'static str {
        match self {
            Self::Submit => "submit",
            Self::Accept => "accept",
            Self::Reject => "reject",
        }
    }

    /// 动作对应的目标状态。
    fn target_status(self) -> &'static str {
        match self {
            Self::Submit => "produced",
            Self::Accept => "accepted",
            Self::Reject => "rejected",
        }
    }
}

/// 状态流转的附加输入。
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeliverableTransitionInput {
    /// 验收意见（通过 / 驳回均可填）。
    pub review_note: Option<String>,
    /// 驳回原因；`Reject` 时必填。
    pub reject_reason: Option<String>,
    /// 提交时可一并更新证据。
    pub evidence: Option<String>,
}

/// 单条验收历史（来自 `project_events`）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDeliverableHistoryItem {
    pub id: String,
    pub kind: String,
    pub actor: String,
    pub summary: String,
    pub created_at: String,
    /// `payload_json` 里的结构化字段；解析失败时为 `null`，不伪造。
    pub payload: Option<serde_json::Value>,
}

fn double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

// ── 读取 ────────────────────────────────────────────────────────────

pub fn load_deliverable_row(
    conn: &Connection,
    deliverable_id: &str,
) -> AppResult<Option<ProjectDeliverable>> {
    conn.query_row(
        "SELECT id, title, kind, status, phase_id, target_path, external_url, evidence,
                produced_at, accepted_at, submitted_at, review_note, reject_reason,
                rejected_at, revision
         FROM project_deliverables WHERE id = ?1",
        params![deliverable_id],
        |r| {
            Ok(ProjectDeliverable {
                id: r.get(0)?,
                title: r.get(1)?,
                kind: r.get(2)?,
                status: r.get(3)?,
                phase_id: r.get(4)?,
                target_path: r.get(5)?,
                external_url: r.get(6)?,
                evidence: r.get(7)?,
                produced_at: r.get(8)?,
                accepted_at: r.get(9)?,
                submitted_at: r.get(10)?,
                review_note: r.get(11)?,
                reject_reason: r.get(12)?,
                rejected_at: r.get(13)?,
                revision: r.get(14)?,
            })
        },
    )
    .optional()
    .map_err(AppError::from)
}

fn load_owned_deliverable(
    conn: &Connection,
    project_id: &str,
    deliverable_id: &str,
) -> AppResult<ProjectDeliverable> {
    let deliverable = load_deliverable_row(conn, deliverable_id)?
        .ok_or_else(|| AppError::NotFound("交付物不存在或已删除".into()))?;
    let owner: String = conn.query_row(
        "SELECT project_id FROM project_deliverables WHERE id = ?1",
        params![deliverable_id],
        |r| r.get(0),
    )?;
    if owner != project_id {
        return Err(AppError::Forbidden(
            "该交付物不属于当前项目，拒绝操作".into(),
        ));
    }
    Ok(deliverable)
}

/// 合法状态转换表：唯一事实来源。
///
/// 返回 `true` 表示允许。非法转换（含自环、`accepted → *`、`planned → accepted`）
/// 一律由调用方转成 `Conflict`。
fn transition_allowed(from: &str, action: DeliverableAction) -> bool {
    matches!(
        (from, action),
        ("planned", DeliverableAction::Submit)
            | ("produced", DeliverableAction::Accept)
            | ("produced", DeliverableAction::Reject)
            | ("rejected", DeliverableAction::Submit)
    )
}

// ── 写入内核 ────────────────────────────────────────────────────────

pub fn create_deliverable_tx(
    conn: &Connection,
    project_id: &str,
    input: &DeliverableInput,
) -> AppResult<ProjectDeliverable> {
    require_writable_project(conn, project_id)?;
    let title = clean_text(&input.title, "交付物名称", MAX_NAME, false)?;
    let kind = clean_enum(&input.kind, "交付物类型", DELIVERABLE_KINDS)?;
    let phase_id = require_phase_in_project(conn, project_id, input.phase_id.as_deref())?;
    let target_path = clean_text(&input.target_path, "本地文件路径", MAX_DESCRIPTION, true)?;
    let external_url = clean_external_url(Some(input.external_url.clone()))?;
    let evidence = clean_text(&input.evidence, "交付证据", MAX_DESCRIPTION, true)?;

    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_deliverables WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    if total >= MAX_PROJECT_DELIVERABLES {
        return Err(AppError::Validation(format!(
            "项目交付物数量已达上限（{MAX_PROJECT_DELIVERABLES}）"
        )));
    }

    let sort_order = match input.sort_order {
        Some(value) => value,
        None => conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM project_deliverables
             WHERE project_id = ?1",
            params![project_id],
            |r| r.get(0),
        )?,
    };

    let deliverable_id = uuid::Uuid::new_v4().to_string();
    let now = now_iso();
    conn.execute(
        "INSERT INTO project_deliverables
         (id, project_id, phase_id, title, kind, target_path, external_url, status,
          evidence, produced_at, accepted_at, sort_order, created_at, updated_at,
          submitted_at, review_note, reject_reason, rejected_at, revision)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'planned', ?8, NULL, NULL, ?9, ?10, ?10,
                 NULL, '', '', NULL, 1)",
        params![
            deliverable_id,
            project_id,
            phase_id,
            title,
            kind,
            target_path,
            external_url,
            evidence,
            sort_order,
            now
        ],
    )?;
    append_project_event(
        conn,
        project_id,
        "deliverable_created",
        &format!("登记交付物「{title}」"),
        serde_json::json!({
            "deliverableId": deliverable_id,
            "title": title,
            "kind": kind,
            "phaseId": phase_id,
        }),
    )?;
    load_deliverable_row(conn, &deliverable_id)?
        .ok_or_else(|| AppError::NotFound("交付物写入后不可读".into()))
}

/// 编辑交付物内容。已验收（`accepted`）的交付物内容只读：验收结论是既成事实。
pub fn update_deliverable_tx(
    conn: &Connection,
    project_id: &str,
    deliverable_id: &str,
    patch: &DeliverablePatch,
) -> AppResult<ProjectDeliverable> {
    require_writable_project(conn, project_id)?;
    if patch.is_empty() {
        return Err(AppError::Validation("没有可更新的字段".into()));
    }
    let current = load_owned_deliverable(conn, project_id, deliverable_id)?;
    if current.status == "accepted" {
        return Err(AppError::Conflict(
            "交付物已验收通过，内容只读；如需修改请先重新登记一份交付物".into(),
        ));
    }
    check_row_revision(
        conn,
        "project_deliverables",
        deliverable_id,
        patch.expected_revision,
    )?;

    let title = match patch.title.as_deref() {
        Some(value) => clean_text(value, "交付物名称", MAX_NAME, false)?,
        None => current.title.clone(),
    };
    let kind = match patch.kind.as_deref() {
        Some(value) => clean_enum(value, "交付物类型", DELIVERABLE_KINDS)?,
        None => current.kind.clone(),
    };
    let phase_id = match &patch.phase_id {
        Some(Some(raw)) => require_phase_in_project(conn, project_id, Some(raw.as_str()))?,
        Some(None) => None,
        None => current.phase_id.clone(),
    };
    let target_path = match patch.target_path.as_deref() {
        Some(value) => clean_text(value, "本地文件路径", MAX_DESCRIPTION, true)?,
        None => current.target_path.clone(),
    };
    let external_url = match patch.external_url.as_deref() {
        Some(value) => clean_external_url(Some(value.to_string()))?,
        None => current.external_url.clone(),
    };
    let evidence = match patch.evidence.as_deref() {
        Some(value) => clean_text(value, "交付证据", MAX_DESCRIPTION, true)?,
        None => current.evidence.clone(),
    };
    // 读模型不暴露 sort_order（排序由 SQL 决定），这里单独读当前值再合并补丁。
    let current_sort_order: i64 = conn.query_row(
        "SELECT sort_order FROM project_deliverables WHERE id = ?1",
        params![deliverable_id],
        |r| r.get(0),
    )?;
    let sort_order = patch.sort_order.unwrap_or(current_sort_order);

    let mut changed: Vec<&'static str> = Vec::new();
    if title != current.title {
        changed.push("title");
    }
    if kind != current.kind {
        changed.push("kind");
    }
    if phase_id != current.phase_id {
        changed.push("phaseId");
    }
    if target_path != current.target_path {
        changed.push("targetPath");
    }
    if external_url != current.external_url {
        changed.push("externalUrl");
    }
    if evidence != current.evidence {
        changed.push("evidence");
    }
    if sort_order != current_sort_order {
        changed.push("sortOrder");
    }

    conn.execute(
        "UPDATE project_deliverables
         SET phase_id = ?2, title = ?3, kind = ?4, target_path = ?5, external_url = ?6,
             evidence = ?7, sort_order = ?8, updated_at = ?9, revision = revision + 1
         WHERE id = ?1",
        params![
            deliverable_id,
            phase_id,
            title,
            kind,
            target_path,
            external_url,
            evidence,
            sort_order,
            now_iso()
        ],
    )?;
    append_project_event(
        conn,
        project_id,
        "deliverable_updated",
        &format!("修改交付物「{title}」"),
        serde_json::json!({ "deliverableId": deliverable_id, "changed": changed }),
    )?;
    load_deliverable_row(conn, deliverable_id)?
        .ok_or_else(|| AppError::NotFound("交付物更新后不可读".into()))
}

/// 状态流转：唯一合法转换 + 必填项校验 + 时间戳与审计记录。
pub fn transition_deliverable_tx(
    conn: &Connection,
    project_id: &str,
    deliverable_id: &str,
    action: DeliverableAction,
    expected_revision: i64,
    input: &DeliverableTransitionInput,
) -> AppResult<ProjectDeliverable> {
    require_writable_project(conn, project_id)?;
    let current = load_owned_deliverable(conn, project_id, deliverable_id)?;
    check_row_revision(
        conn,
        "project_deliverables",
        deliverable_id,
        expected_revision,
    )?;
    if !transition_allowed(&current.status, action) {
        return Err(AppError::Conflict(format!(
            "当前状态「{}」不允许执行「{}」",
            current.status,
            action.as_str()
        )));
    }

    let review_note = match action {
        // 提交（含重新提交）清空**当前**验收意见；上一轮驳回原因/时间保留为「上次驳回」，
        // 历史里的验收意见仍在 `project_events`，不通过删事件来「修显示」。
        DeliverableAction::Submit => String::new(),
        DeliverableAction::Accept | DeliverableAction::Reject => match input.review_note.as_deref() {
            Some(value) => clean_text(value, "验收意见", MAX_DESCRIPTION, true)?,
            None => current.review_note.clone(),
        },
    };
    let reject_reason = clean_optional_text(
        input.reject_reason.clone(),
        "驳回原因",
        MAX_DESCRIPTION,
    )?
    .unwrap_or_default();
    if action == DeliverableAction::Reject && reject_reason.trim().is_empty() {
        return Err(AppError::Validation(
            "驳回必须填写驳回原因".into(),
        ));
    }
    let evidence = match input.evidence.as_deref() {
        Some(value) => clean_text(value, "交付证据", MAX_DESCRIPTION, true)?,
        None => current.evidence.clone(),
    };

    let now = now_iso();
    let to_status = action.target_status();
    match action {
        DeliverableAction::Submit => {
            // 首次提交写 produced_at；重新提交只更新 submitted_at，保留首次产出时间。
            conn.execute(
                "UPDATE project_deliverables
                 SET status = ?2, evidence = ?3, review_note = ?4,
                     produced_at = COALESCE(produced_at, ?5), submitted_at = ?5,
                     accepted_at = NULL, updated_at = ?5, revision = revision + 1
                 WHERE id = ?1",
                params![deliverable_id, to_status, evidence, review_note, now],
            )?;
        }
        DeliverableAction::Accept => {
            conn.execute(
                "UPDATE project_deliverables
                 SET status = ?2, evidence = ?3, review_note = ?4, accepted_at = ?5,
                     rejected_at = NULL, reject_reason = '', updated_at = ?5,
                     revision = revision + 1
                 WHERE id = ?1",
                params![deliverable_id, to_status, evidence, review_note, now],
            )?;
        }
        DeliverableAction::Reject => {
            conn.execute(
                "UPDATE project_deliverables
                 SET status = ?2, evidence = ?3, review_note = ?4, reject_reason = ?5,
                     rejected_at = ?6, accepted_at = NULL, updated_at = ?6,
                     revision = revision + 1
                 WHERE id = ?1",
                params![
                    deliverable_id,
                    to_status,
                    evidence,
                    review_note,
                    reject_reason,
                    now
                ],
            )?;
        }
    }

    let event_kind = match action {
        DeliverableAction::Submit => "deliverable_submitted",
        DeliverableAction::Accept => "deliverable_accepted",
        DeliverableAction::Reject => "deliverable_rejected",
    };
    append_project_event(
        conn,
        project_id,
        event_kind,
        &format!(
            "交付物「{}」{} → {}",
            current.title, current.status, to_status
        ),
        serde_json::json!({
            "deliverableId": deliverable_id,
            "from": current.status,
            "to": to_status,
            "action": action.as_str(),
            "reviewNote": review_note,
            "rejectReason": reject_reason,
        }),
    )?;
    load_deliverable_row(conn, deliverable_id)?
        .ok_or_else(|| AppError::NotFound("交付物状态更新后不可读".into()))
}

/// 删除交付物登记：只删登记表行，**绝不**删除 OS 文件、**不**触碰
/// `workspace_resource_links`、**不**删除 `project_events` 历史。
pub fn delete_deliverable_tx(
    conn: &Connection,
    project_id: &str,
    deliverable_id: &str,
    expected_revision: i64,
) -> AppResult<()> {
    require_writable_project(conn, project_id)?;
    let deliverable = load_owned_deliverable(conn, project_id, deliverable_id)?;
    check_row_revision(
        conn,
        "project_deliverables",
        deliverable_id,
        expected_revision,
    )?;
    conn.execute(
        "DELETE FROM project_deliverables WHERE id = ?1 AND project_id = ?2",
        params![deliverable_id, project_id],
    )?;
    append_project_event(
        conn,
        project_id,
        "deliverable_deleted",
        &format!("删除交付物登记「{}」（原始文件未删除）", deliverable.title),
        serde_json::json!({
            "deliverableId": deliverable_id,
            "title": deliverable.title,
            "status": deliverable.status,
            "targetPath": deliverable.target_path,
        }),
    )?;
    Ok(())
}

/// 单个交付物的验收历史：按 `payload_json.deliverableId` 从 `project_events` 过滤。
///
/// 快照里的 `events` 只取最近 20 条且不含 payload，不足以做单对象审计；
/// 本函数是交付物验收记录的权威查询入口。
///
/// **删除后仍可读**：历史以事件为准，不以 `project_deliverables` 行存在为前提。
/// 归属规则：
/// - 行仍存在：项目不匹配 → `Forbidden`（跨项目拒绝，不回显对方数据）；
/// - 行已删除：只查本项目事件；有事件 → 返回历史（界面标注「登记已删除」），
///   无事件 → `NotFound`（对象不存在，且本项目没有任何可追溯记录）。
pub fn list_deliverable_history(
    conn: &Connection,
    project_id: &str,
    deliverable_id: &str,
) -> AppResult<Vec<ProjectDeliverableHistoryItem>> {
    let trimmed = deliverable_id.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("交付物 ID 不能为空".into()));
    }
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM project_deliverables WHERE id = ?1",
            params![trimmed],
            |r| r.get(0),
        )
        .optional()?;
    let live = match owner.as_deref() {
        Some(owner) if owner != project_id => {
            return Err(AppError::Forbidden(
                "该交付物不属于当前项目，拒绝读取验收记录".into(),
            ))
        }
        Some(_) => true,
        None => false,
    };

    let mut stmt = conn.prepare(
        "SELECT id, kind, actor, summary, created_at, payload_json
         FROM project_events
         WHERE project_id = ?1
           AND kind LIKE 'deliverable_%'
           AND json_extract(payload_json, '$.deliverableId') = ?2
         ORDER BY created_at DESC, id DESC
         LIMIT 200",
    )?;
    let rows = stmt.query_map(params![project_id, trimmed], |r| {
        let payload_raw: String = r.get(5)?;
        Ok(ProjectDeliverableHistoryItem {
            id: r.get(0)?,
            kind: r.get(1)?,
            actor: r.get(2)?,
            summary: r.get(3)?,
            created_at: r.get(4)?,
            // 解析失败时如实给 null，不伪造结构。
            payload: serde_json::from_str::<serde_json::Value>(&payload_raw).ok(),
        })
    })?;
    let history: Vec<ProjectDeliverableHistoryItem> =
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)?;
    if !live && history.is_empty() {
        return Err(AppError::NotFound(
            "交付物不存在，且本项目没有可追溯的历史记录".into(),
        ));
    }
    Ok(history)
}

/// 已删除的交付物登记（只读历史入口）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeletedDeliverableSummary {
    pub deliverable_id: String,
    pub title: String,
    pub status: String,
    pub target_path: String,
    pub deleted_at: String,
}

/// 从 `deliverable_deleted` 事件派生本项目已删除的登记清单。
///
/// 只读、不提供恢复；同一 ID 若被删除多次（理论上不可能，ID 为 UUID）只保留最新一条；
/// 行若重新存在（防御性）则不再列为「已删除」。绝不跨项目读取。
pub fn list_deleted_deliverables(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<DeletedDeliverableSummary>> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_projects WHERE id = ?1)",
        params![project_id],
        |r| r.get(0),
    )?;
    if !exists {
        return Err(AppError::NotFound("项目不存在或已删除".into()));
    }
    let mut stmt = conn.prepare(
        "SELECT json_extract(payload_json, '$.deliverableId') AS did,
                COALESCE(json_extract(payload_json, '$.title'), ''),
                COALESCE(json_extract(payload_json, '$.status'), ''),
                COALESCE(json_extract(payload_json, '$.targetPath'), ''),
                created_at
         FROM project_events
         WHERE project_id = ?1 AND kind = 'deliverable_deleted'
         ORDER BY created_at DESC, id DESC",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok((
            r.get::<_, Option<String>>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
        ))
    })?;
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for row in rows {
        let (did, title, status, target_path, deleted_at) = row?;
        let Some(deliverable_id) = did else { continue };
        if !seen.insert(deliverable_id.clone()) {
            continue;
        }
        let still_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM project_deliverables
                           WHERE id = ?1 AND project_id = ?2)",
            params![deliverable_id, project_id],
            |r| r.get(0),
        )?;
        if still_exists {
            continue;
        }
        result.push(DeletedDeliverableSummary {
            deliverable_id,
            title,
            status,
            target_path,
            deleted_at,
        });
    }
    Ok(result)
}

// ── 对外服务入口 ────────────────────────────────────────────────────

pub fn create_deliverable(
    db: &Db,
    project_id: &str,
    input: DeliverableInput,
) -> AppResult<ProjectDeliverable> {
    db.with_transaction(|conn| create_deliverable_tx(conn, project_id, &input))
}

pub fn update_deliverable(
    db: &Db,
    project_id: &str,
    deliverable_id: &str,
    patch: DeliverablePatch,
) -> AppResult<ProjectDeliverable> {
    db.with_transaction(|conn| update_deliverable_tx(conn, project_id, deliverable_id, &patch))
}

pub fn transition_deliverable(
    db: &Db,
    project_id: &str,
    deliverable_id: &str,
    action: DeliverableAction,
    expected_revision: i64,
    input: DeliverableTransitionInput,
) -> AppResult<ProjectDeliverable> {
    db.with_transaction(|conn| {
        transition_deliverable_tx(
            conn,
            project_id,
            deliverable_id,
            action,
            expected_revision,
            &input,
        )
    })
}

pub fn delete_deliverable(
    db: &Db,
    project_id: &str,
    deliverable_id: &str,
    expected_revision: i64,
) -> AppResult<()> {
    db.with_transaction(|conn| {
        delete_deliverable_tx(conn, project_id, deliverable_id, expected_revision)
    })
}

pub fn deliverable_history(
    db: &Db,
    project_id: &str,
    deliverable_id: &str,
) -> AppResult<Vec<ProjectDeliverableHistoryItem>> {
    db.with_read(|conn| list_deliverable_history(conn, project_id, deliverable_id))
}

/// 已删除交付物清单（只读）：供界面打开「登记已删除」的验收记录。
pub fn deleted_deliverables(
    db: &Db,
    project_id: &str,
) -> AppResult<Vec<DeletedDeliverableSummary>> {
    db.with_read(|conn| list_deleted_deliverables(conn, project_id))
}
