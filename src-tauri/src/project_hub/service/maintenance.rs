//! 项目管理业务闭环的写入服务（v126）。
//!
//! 三个子模块分别承接「结构化目标 / 能力需求 / 正式交付物」的生产写入，
//! 全部复用 v78 既有表，**不新建业务表**：
//!
//! | 子模块 | 表 | 语义 |
//! |---|---|---|
//! | [`goals`] | `project_goals` | 结构化目标的 CRUD、父子关系、衡量指标、状态、排序 |
//! | [`capabilities`] | `project_capability_requirements` + `project_capabilities` | 项目 × 能力需求关系的 CRUD |
//! | [`deliverables`] | `project_deliverables` | 交付物登记与验收状态机 |
//!
//! ## 共同不变量
//!
//! 1. **归档只读**：项目 `status='archived'` 时全部写操作返回 `Validation`。
//!    前端同时禁用控件，但后端门禁是唯一事实来源。
//! 2. **行级乐观并发**：三张表各自带 `revision`（v126），写操作必须携带读取时获得的
//!    `expected_revision`；不匹配返回 `Conflict`。这与项目根 revision（v93）、
//!    计划 revision（v37）三者互不替代。
//! 3. **项目隔离**：任何写操作都校验目标行属于当前 `project_id`，跨项目一律 `Forbidden`，
//!    与 `resources::require_capability_in_project` 同一口径。
//! 4. **不删共享资产**：删除能力需求不删 `project_capabilities` 定义；删除交付物登记
//!    不删操作系统文件；解绑资源不删资源本体。
//! 5. **审计只增不改**：全部写操作在 `project_events` 追加一条记录，不删除、不改写历史。
//!    不新建历史表（`project_events` 已有 `payload_json` 与 `idx_pevent_project`，
//!    且 `plan_ops` 已有 `plan_created` 复用先例）。

use super::*;

pub(crate) mod capabilities;
pub(crate) mod deliverables;
pub(crate) mod goals;
pub(crate) mod plan_goals;

pub use capabilities::*;
pub use deliverables::*;
pub use goals::*;
pub use plan_goals::*;

// ── 共享常量 ────────────────────────────────────────────────────────

/// `project_goals.kind` 的合法取值（表 CHECK 约束）。
pub const GOAL_KINDS: &[&str] = &["goal", "subgoal"];
/// `project_goals.status` 的合法取值（表 CHECK 约束）。
pub const GOAL_STATUSES: &[&str] = &["active", "achieved", "dropped"];
/// `project_goals.priority` 的合法取值（v164，与规划功能优先级同一口径）。
pub const GOAL_PRIORITIES: &[&str] = &["P0", "P1", "P2"];
/// 目标可关联的研发生命周期阶段 key（与 `game_lifecycle_activity.stage` 同一枚举）。
pub const GOAL_LIFECYCLE_STAGES: &[&str] = &[
    "concept",
    "pre_production",
    "prototype",
    "vertical_slice",
    "alpha",
    "beta",
    "rc",
    "release",
];
/// `project_capability_requirements.status` 的合法取值（表 CHECK 约束）。
pub const REQUIREMENT_STATUSES: &[&str] = &["open", "resolved", "waived"];
/// `project_deliverables.kind` 的合法取值（表 CHECK 约束）。
pub const DELIVERABLE_KINDS: &[&str] = &["file", "document", "build", "asset", "link", "other"];
/// `project_deliverables.status` 的合法取值（表 CHECK 约束）。
pub const DELIVERABLE_STATUSES: &[&str] = &["planned", "produced", "accepted", "rejected"];

/// 单项目目标条数上限（与创建流程 `MAX_GOALS` 同量级）。
pub const MAX_PROJECT_GOALS: i64 = 200;
/// 单项目能力需求条数上限（与创建流程 `MAX_CAPABILITIES` 同量级）。
pub const MAX_PROJECT_REQUIREMENTS: i64 = 200;
/// 单项目交付物条数上限。
pub const MAX_PROJECT_DELIVERABLES: i64 = 500;
/// 指标 / 单位 / URL 等短文本上限。
pub const MAX_SHORT_TEXT: usize = 240;
/// 目标层级最大深度：防止父子链被写成超长链，同时给环检测一个确定上界。
pub const MAX_GOAL_DEPTH: usize = 16;

// ── 共享门禁 ────────────────────────────────────────────────────────

/// 项目写入门禁：项目必须存在，且未归档。
///
/// 与 `plan_ops::check_plan_container_write` / `workspace_resources::project_gate` 同一口径，
/// 但**不**校验项目根 revision —— 行级并发由各表的 `revision` 负责，
/// 不允许用项目根版本令牌替代行级令牌。
pub fn require_writable_project(conn: &Connection, project_id: &str) -> AppResult<()> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let status: Option<String> = conn
        .query_row(
            "SELECT status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |row| row.get(0),
        )
        .optional()?;
    match status.as_deref() {
        None => Err(AppError::NotFound("项目不存在或已删除".into())),
        Some("archived") => Err(AppError::Validation(
            "项目已归档：目标、能力需求与交付物均为只读；请先恢复项目".into(),
        )),
        Some(_) => Ok(()),
    }
}

/// 行级乐观并发校验：读取当前 `revision` 并与期望值比对。
///
/// 不匹配返回 `Conflict`（携带当前值），让调用方能提示「重新读取后再提交」，
/// 而不是静默覆盖别人刚提交的数据。
pub fn check_row_revision(
    conn: &Connection,
    table: &str,
    id: &str,
    expected: i64,
) -> AppResult<i64> {
    // table 只来自本模块的固定白名单（三个 project_* 表），id 始终参数绑定。
    let current: Option<i64> = conn
        .query_row(
            &format!("SELECT revision FROM {table} WHERE id = ?1"),
            params![id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(current) = current else {
        return Err(AppError::NotFound("对象不存在或已删除".into()));
    };
    if current != expected {
        return Err(AppError::Conflict(format!(
            "版本冲突：期望 revision {expected}，当前 {current}（请重新读取后再提交）"
        )));
    }
    Ok(current)
}

/// 校验阶段归属：`phase_id` 必须属于**本项目任一计划**下的阶段行。
///
/// `None` 表示「不关联阶段」，直接放行。跨项目阶段返回 `Validation`，
/// 不允许把别的项目的阶段 ID 写进本项目的行。
pub fn require_phase_in_project(
    conn: &Connection,
    project_id: &str,
    phase_id: Option<&str>,
) -> AppResult<Option<String>> {
    let Some(raw) = phase_id else {
        return Ok(None);
    };
    let phase_id = raw.trim();
    if phase_id.is_empty() {
        return Ok(None);
    }
    let exists: Option<String> = conn
        .query_row(
            "SELECT m.id FROM planning_milestones m
             JOIN planning_projects p ON p.id = m.project_id
             WHERE m.id = ?1 AND m.kind = 'phase' AND p.workspace_project_id = ?2",
            params![phase_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(AppError::Validation(
            "阶段不属于当前项目的任何计划，无法关联".into(),
        ));
    }
    Ok(Some(phase_id.to_string()))
}

/// 追加一条项目事件（审计记录）。
///
/// 只 `INSERT`，**不**删除、不改写历史；`payload_json` 承载结构化字段，
/// 供 `deliverable_history` 等按对象查询。
pub fn append_project_event(
    conn: &Connection,
    project_id: &str,
    kind: &str,
    summary: &str,
    payload: serde_json::Value,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO project_events
         (id, project_id, kind, actor, summary, payload_json, created_at)
         VALUES (?1, ?2, ?3, 'user', ?4, ?5, ?6)",
        params![
            uuid::Uuid::new_v4().to_string(),
            project_id,
            kind,
            summary,
            payload.to_string(),
            now_iso()
        ],
    )?;
    Ok(())
}

/// 清洗可空短文本（指标 / 单位 / URL 等）：`None` 或空串统一成 `None`。
pub fn clean_optional_text(
    value: Option<String>,
    field: &str,
    max: usize,
) -> AppResult<Option<String>> {
    let Some(value) = value else {
        return Ok(None);
    };
    let text = value.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.chars().count() > max {
        return Err(AppError::Validation(format!("{field}过长")));
    }
    Ok(Some(text.to_string()))
}

/// 清洗可空数值（目标值）：非有限值与负数一律拒绝，不做静默截断。
pub fn clean_optional_number(value: Option<f64>, field: &str) -> AppResult<Option<f64>> {
    let Some(value) = value else {
        return Ok(None);
    };
    if !value.is_finite() {
        return Err(AppError::Validation(format!("{field}必须是有限数值")));
    }
    if value < 0.0 {
        return Err(AppError::Validation(format!("{field}不能为负数")));
    }
    Ok(Some(value))
}

/// 外部链接校验：非空时必须是 `http://` 或 `https://`。
///
/// 不做网络探测（离线/内网链接不算错误），只做协议白名单。
pub fn clean_external_url(value: Option<String>) -> AppResult<String> {
    let Some(value) = value else {
        return Ok(String::new());
    };
    let text = value.trim();
    if text.is_empty() {
        return Ok(String::new());
    }
    if text.chars().count() > MAX_SHORT_TEXT {
        return Err(AppError::Validation("外部链接过长".into()));
    }
    let lower = text.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err(AppError::Validation(
            "外部链接必须以 http:// 或 https:// 开头".into(),
        ));
    }
    Ok(text.to_string())
}
