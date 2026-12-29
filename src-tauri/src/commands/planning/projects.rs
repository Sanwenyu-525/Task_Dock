use super::*;

pub fn check_name(name: &str, what: &str, max: usize) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::Validation(format!("{}名称不能为空", what)));
    }
    if name.chars().count() > max {
        return Err(AppError::Validation(format!(
            "{}名称超过 {} 字符",
            what, max
        )));
    }
    Ok(name.to_string())
}

pub fn check_text(text: &str, what: &str, max: usize) -> AppResult<String> {
    if text.chars().count() > max {
        return Err(AppError::Validation(format!("{}超过 {} 字符", what, max)));
    }
    Ok(text.to_string())
}

/// 目标日期统一为 `YYYY-MM-DD`（仅日期，不带时区；空串视为清除）。
pub fn normalize_date(date: &Option<String>) -> AppResult<Option<String>> {
    match date {
        None => Ok(None),
        Some(d) if d.trim().is_empty() => Ok(None),
        Some(d) => {
            let d = d.trim();
            chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d")
                .map_err(|_| AppError::Validation(format!("目标日期格式应为 YYYY-MM-DD：{}", d)))?;
            Ok(Some(d.to_string()))
        }
    }
}

/// 日期字段的更新意图（由三态 `Option<Option<String>>` 解析而来）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DateUpdate {
    /// 请求未提及该字段：保持库中原值
    Keep,
    /// 写入新值（None = 清除）
    Set(Option<String>),
}

pub fn parse_date_update(v: &Option<Option<String>>) -> AppResult<DateUpdate> {
    match v {
        None => Ok(DateUpdate::Keep),
        Some(inner) => Ok(DateUpdate::Set(normalize_date(inner)?)),
    }
}

pub fn resolve_date(current: &Option<String>, upd: &DateUpdate) -> Option<String> {
    match upd {
        DateUpdate::Keep => current.clone(),
        DateUpdate::Set(v) => v.clone(),
    }
}

pub fn check_status(status: &str, allowed: &[&str], what: &str) -> AppResult<()> {
    if !allowed.contains(&status) {
        return Err(AppError::Validation(format!(
            "非法{}状态: {}",
            what, status
        )));
    }
    Ok(())
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// 追加到排序末尾。
pub fn next_sort_order(
    conn: &Connection,
    table: &str,
    scope: Option<(&str, &str)>,
) -> AppResult<i64> {
    let n: i64 = match scope {
        // 无占位符的分支不能绑参数（rusqlite 严格校验参数个数）
        None => conn
            .query_row(
                &format!("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM {}", table),
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?,
        Some((col, id)) => conn
            .query_row(
                &format!(
                    "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM {} WHERE {} = ?1",
                    table, col
                ),
                rusqlite::params![id],
                |r| r.get(0),
            )
            .map_err(AppError::from)?,
    };
    Ok(n)
}

pub fn project_exists(conn: &Connection, id: &str) -> AppResult<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM planning_projects WHERE id = ?1",
            rusqlite::params![id],
            |_| Ok(()),
        )
        .optional()
        .map_err(AppError::from)?
        .is_some())
}

/// Resolve the owning plan and project under the same write transaction as the
/// content mutation. Explicit missing owners fail closed; only truly standalone
/// legacy plans (no explicit owner and no legacy same-id root) remain writable.
pub(super) fn require_plan_content_writable(
    conn: &Connection,
    plan_id: &str,
    what: &str,
) -> AppResult<Option<String>> {
    let (archived, workspace_id, root_id, workspace_status): (
        i64,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = conn
        .query_row(
            "SELECT p.archived, p.workspace_project_id, w.id, w.status
               FROM planning_projects p
               LEFT JOIN workspace_projects w ON w.id = COALESCE(NULLIF(p.workspace_project_id, ''), p.id)
              WHERE p.id = ?1",
            [plan_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::Validation(format!("项目不存在: {plan_id}")))?;
    if archived != 0 {
        return Err(AppError::Forbidden(format!("归档计划的{what}为只读")));
    }
    match workspace_status.as_deref() {
        Some("archived") => Err(AppError::Forbidden(format!("归档项目的{what}为只读"))),
        None if workspace_id.as_deref().is_some_and(|id| !id.is_empty()) => {
            Err(AppError::NotFound("计划所属项目不存在或已删除".into()))
        }
        // A truly standalone legacy plan has neither an explicit owner nor a legacy root.
        _ => Ok(root_id),
    }
}

pub fn project_stats_from(
    total: i64,
    completed: i64,
    in_progress: i64,
    blocked: i64,
    planned: i64,
    review: i64,
    paused: i64,
) -> ProjectStats {
    let has_features = total > 0;
    ProjectStats {
        feature_total: total,
        feature_completed: completed,
        feature_in_progress: in_progress,
        feature_blocked: blocked,
        feature_planned: planned,
        feature_review: review,
        feature_paused: paused,
        has_features,
        progress_percent: if has_features {
            completed * 100 / total
        } else {
            0
        },
    }
}

pub fn row_to_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<PlanningProject> {
    let stats = project_stats_from(
        row.get(9)?,
        row.get(10)?,
        row.get(11)?,
        row.get(12)?,
        row.get(13)?,
        row.get(14)?,
        row.get(15)?,
    );
    Ok(PlanningProject {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        status: row.get(3)?,
        archived: row.get::<_, i64>(4)? != 0,
        target_date: row.get(5)?,
        sort_order: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        revision: row.get(16)?,
        workspace_project_id: row.get(17)?,
        project_revision: row.get(18)?,
        stats,
    })
}

/// 事务内按 id 读取项目（含统计）；不存在返回错误。
pub fn load_project_tx(conn: &Connection, id: &str) -> AppResult<PlanningProject> {
    let sql = format!("{} WHERE p.id = ?1", PROJECT_SELECT);
    conn.query_row(&sql, rusqlite::params![id], row_to_project)
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::Validation(format!("项目不存在: {}", id)))
}

pub fn row_to_feature(row: &rusqlite::Row<'_>) -> rusqlite::Result<PlanningFeature> {
    Ok(PlanningFeature {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        description: row.get(3)?,
        acceptance_criteria: row.get(13)?,
        status: row.get(4)?,
        priority: row.get(5)?,
        milestone_id: row.get(6)?,
        milestone_name: row.get(7)?,
        target_date: row.get(8)?,
        sort_order: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        completed_at: row.get(12)?,
        revision: row.get(14)?,
        steps: Vec::new(),
        step_total: 0,
        step_done: 0,
    })
}

/// 事务内按 id 读取功能（含步骤与进度）；不存在返回错误。
pub fn load_feature_tx(conn: &Connection, id: &str) -> AppResult<PlanningFeature> {
    let sql = format!("{} WHERE f.id = ?1", FEATURE_SELECT);
    let mut feature = conn
        .query_row(&sql, rusqlite::params![id], row_to_feature)
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::Validation(format!("功能不存在: {}", id)))?;
    attach_steps(conn, &mut feature)?;
    Ok(feature)
}

/// 读取功能下的步骤并计算步骤进度。
pub fn attach_steps(conn: &Connection, feature: &mut PlanningFeature) -> AppResult<()> {
    let mut stmt = conn.prepare(
        "SELECT id, feature_id, title, done, sort_order, created_at, updated_at, completed_at
         FROM planning_feature_steps WHERE feature_id = ?1 ORDER BY sort_order, created_at",
    )?;
    let rows = stmt.query_map(rusqlite::params![feature.id], |row| {
        Ok(PlanningStep {
            id: row.get(0)?,
            feature_id: row.get(1)?,
            title: row.get(2)?,
            done: row.get::<_, i64>(3)? != 0,
            sort_order: row.get(4)?,
            created_at: row.get(5)?,
            updated_at: row.get(6)?,
            completed_at: row.get(7)?,
        })
    })?;
    let mut done = 0i64;
    for step in rows {
        let step = step.map_err(AppError::from)?;
        if step.done {
            done += 1;
        }
        feature.steps.push(step);
    }
    feature.step_total = feature.steps.len() as i64;
    feature.step_done = done;
    Ok(())
}

pub fn row_to_milestone(row: &rusqlite::Row<'_>) -> rusqlite::Result<PlanningMilestone> {
    Ok(PlanningMilestone {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        description: row.get(3)?,
        target_date: row.get(4)?,
        kind: row.get(5)?,
        phase_id: row.get(6)?,
        start_date: row.get(7)?,
        sort_order: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        feature_total: row.get(11)?,
        feature_completed: row.get(12)?,
        revision: row.get(13)?,
    })
}

/// 事务内按 id 读取里程碑（含关联功能统计）。
pub fn load_milestone_tx(conn: &Connection, id: &str) -> AppResult<PlanningMilestone> {
    let sql = format!("{} WHERE ms.id = ?1", MILESTONE_SELECT);
    conn.query_row(&sql, rusqlite::params![id], row_to_milestone)
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::Validation(format!("里程碑不存在: {}", id)))
}

/// 同一事务写入功能状态变化历史（spec 第五章：重要状态变更必须同事务留痕）。
pub fn record_status_change_tx(
    conn: &Connection,
    project_id: &str,
    feature_id: &str,
    old_status: &str,
    new_status: &str,
    message: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO planning_activity (id, project_id, feature_id, kind, old_status, new_status, message, created_at)
         VALUES (?1, ?2, ?3, 'status_change', ?4, ?5, ?6, ?7)",
        rusqlite::params![new_id(), project_id, feature_id, old_status, new_status, message, now_iso()],
    )
    .map_err(AppError::from)?;
    Ok(())
}

/// 同一事务写入步骤完成/重开事件。
pub fn record_step_event_tx(
    conn: &Connection,
    project_id: &str,
    feature_id: &str,
    message: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO planning_activity (id, project_id, feature_id, kind, message, created_at)
         VALUES (?1, ?2, ?3, 'step_done', ?4, ?5)",
        rusqlite::params![new_id(), project_id, feature_id, message, now_iso()],
    )
    .map_err(AppError::from)?;
    Ok(())
}

pub fn list_projects_impl(
    db: &Db,
    include_archived: Option<bool>,
) -> AppResult<Vec<PlanningProject>> {
    let include_all = include_archived.unwrap_or(true);
    // 只列出「项目当前计划」：每个项目一个 active 计划；v78 之前/旧代码写入、
    // 尚未补链的孤立计划仍保留可见，直到下一次写入自动补链。
    let canonical =
        "(p.is_active = 1 OR p.workspace_project_id IS NULL OR p.workspace_project_id = '')";
    let sql = if include_all {
        format!(
            "{} WHERE {} ORDER BY p.archived ASC, p.sort_order ASC, p.created_at ASC",
            PROJECT_SELECT, canonical
        )
    } else {
        format!(
            "{} WHERE p.archived = 0 AND {} ORDER BY p.sort_order ASC, p.created_at ASC",
            PROJECT_SELECT, canonical
        )
    };
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], row_to_project)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

/// 规划入口的创建结果：项目根与计划 ID 同时返回。
///
/// `plan` 是旧版 `planning_create_project` 的返回结构（计划视图）；`project_id` /
/// `active_plan_id` 是统一契约，调用方不得再拿 `plan.id` 当项目 ID 使用。
#[derive(serde::Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectOutcome {
    pub project_id: String,
    pub active_plan_id: String,
    pub plan: PlanningProject,
    pub active_plan: crate::project_hub::service::ProjectPlanSummary,
}

/// 统一创建（事务内）：项目根 + 初始计划 + 规划数据同事务。
pub fn create_project_outcome_tx(
    conn: &Connection,
    input: ProjectInput,
) -> AppResult<CreateProjectOutcome> {
    let name = check_name(&input.name, "项目", 100)?;
    let description = check_text(&input.description, "项目描述", 2000)?;
    let status = input.status.as_deref().unwrap_or("planning");
    check_status(status, PROJECT_STATUSES, "项目")?;
    let target_date = normalize_date(&input.target_date)?;
    let planned_goal = crate::project_hub::creation::CreateProjectRequest {
        client_request_id: String::new(),
        name: name.clone(),
        kind: "general".into(),
        description: description.clone(),
        goal: String::new(),
        target_date,
        template_id: None,
        root_path: None,
        directory_mode: crate::project_hub::creation::DirectoryMode::MetadataOnly,
        dev_project_id: None,
        note: Some(description.clone()),
        plan_name: Some(name),
        plan_description: Some(description),
        plan_status: Some(status.to_string()),
        draft: Default::default(),
        agent_access_policy: crate::project_hub::creation::AgentAccessPolicy::None,
        principal: crate::project_hub::creation::RequestPrincipal::local_human(),
    };
    let created = crate::project_hub::creation::create_with_conn(conn, planned_goal)?;
    let plan = load_project_tx(conn, &created.active_plan.id)?;
    Ok(CreateProjectOutcome {
        project_id: created.project.id,
        active_plan_id: created.active_plan.id.clone(),
        plan,
        active_plan: created.active_plan,
    })
}

pub fn create_project_tx(conn: &Connection, input: ProjectInput) -> AppResult<PlanningProject> {
    Ok(create_project_outcome_tx(conn, input)?.plan)
}

pub fn create_project_outcome_impl(
    db: &Db,
    input: ProjectInput,
) -> AppResult<CreateProjectOutcome> {
    db.with_transaction(|conn| create_project_outcome_tx(conn, input))
}

pub fn create_project_impl(db: &Db, input: ProjectInput) -> AppResult<PlanningProject> {
    db.with_transaction(|conn| create_project_tx(conn, input))
}

/// 计划聚合写（只改计划自身字段）。
///
/// 不变量：
/// - 入参必须是**计划 ID**（项目根 ID → Validation，不猜测调用方意图）；
/// - 只改执行状态 / 排序，镜像列（name/description/target_date）与项目根归
///   ProjectService 管，本函数不提供这些字段；
/// - 必须携带 `expected_plan_revision`；空补丁返回 Validation（不递增 revision）；
/// - 只推进计划 revision，项目根 revision 不变。
pub fn update_plan_tx(
    conn: &Connection,
    plan_id: &str,
    patch: PlanPatch,
) -> AppResult<PlanningProject> {
    let plan_id = plan_id.trim();
    if plan_id.is_empty() {
        return Err(AppError::Validation("计划 ID 不能为空".into()));
    }
    // 身份防混用：项目根 ID 不是计划，不自动解析成 active 计划。
    match crate::project_hub::service::resolve_project_ref(conn, plan_id)? {
        Some(crate::project_hub::service::ProjectRef::Project(_)) => {
            return Err(AppError::Validation(format!(
                "{plan_id} 是项目根 ID，不是计划；项目根字段请更新项目，计划执行状态请传计划 ID"
            )));
        }
        Some(crate::project_hub::service::ProjectRef::Plan { project_id, .. }) => {
            crate::project_hub::service::require_writable_plan_root_by_id(
                conn,
                project_id.as_str(),
            )?;
        }
        None => return Err(AppError::NotFound(format!("计划不存在: {plan_id}"))),
    }
    if patch.is_empty() {
        return Err(AppError::Validation("没有可更新的字段".into()));
    }
    // 独立于项目根生命周期：归档计划的执行字段只读，恢复后才能继续修改。
    require_plan_content_writable(conn, plan_id, "计划执行信息")?;
    if let Some(status) = &patch.execution_status {
        check_status(status, PROJECT_STATUSES, "计划")?;
    }
    let expected = patch.expected_plan_revision.ok_or_else(|| {
        AppError::Validation(
            "缺少 expectedPlanRevision：计划更新必须携带读取时获得的计划 revision".into(),
        )
    })?;
    crate::project_hub::service::check_expected_revision_tx(
        conn,
        "planning_projects",
        plan_id,
        Some(expected),
    )?;
    let now = now_iso();
    // 只改计划自身字段与计划 revision；项目根与镜像列不在本函数职责内。
    conn.execute(
        "UPDATE planning_projects SET
           status = COALESCE(?1, status),
           sort_order = COALESCE(?2, sort_order),
           revision = revision + 1,
           updated_at = ?3
         WHERE id = ?4",
        rusqlite::params![patch.execution_status, patch.sort_order, now, plan_id],
    )
    .map_err(AppError::from)?;
    load_project_tx(conn, plan_id)
}

pub fn update_plan_impl(db: &Db, id: String, patch: PlanPatch) -> AppResult<PlanningProject> {
    db.with_transaction(|conn| update_plan_tx(conn, &id, patch))
}

/// 组合写结果：项目根聚合（revision = 根 revision）与计划聚合（revision = 计划 revision）。
#[derive(Serialize, Clone, Debug)]
pub struct ProjectAndPlanOutcome {
    pub project: crate::project_hub::service::ProjectSummary,
    pub plan: PlanningProject,
}

/// 项目根 + 计划在**同一事务**内更新（桌面端编辑器一次改两个聚合时使用）。
///
/// 1) 先校验项目根 revision（update_project_fields_tx 内）；
/// 2) 再校验计划 revision（update_plan_tx 内）；
/// 3) 任一冲突 → 整个事务回滚，绝不留「名称已改、状态未改」的半提交。
pub fn update_project_and_plan_tx(
    conn: &Connection,
    plan_id: &str,
    project_patch: crate::project_hub::service::ProjectRootPatch,
    plan_patch: PlanPatch,
) -> AppResult<ProjectAndPlanOutcome> {
    if project_patch.is_empty() && plan_patch.is_empty() {
        return Err(AppError::Validation("没有可更新的字段".into()));
    }
    let plan_id = plan_id.trim();
    if plan_id.is_empty() {
        return Err(AppError::Validation("计划 ID 不能为空".into()));
    }
    // 计划必须存在且必须是计划 ID（根 ID → Validation）。
    match crate::project_hub::service::resolve_project_ref(conn, plan_id)? {
        Some(crate::project_hub::service::ProjectRef::Project(_)) => {
            return Err(AppError::Validation(format!(
                "{plan_id} 是项目根 ID，不是计划；组合更新需要计划 ID"
            )));
        }
        Some(crate::project_hub::service::ProjectRef::Plan { .. }) => {}
        None => return Err(AppError::NotFound(format!("计划不存在: {plan_id}"))),
    }
    // 旧数据补链：计划没有根时在同一事务内补建（补链后根 revision 从 1 起）。
    let root = crate::project_hub::service::ensure_project_for_plan_tx(conn, plan_id)?;
    if !project_patch.is_empty() {
        crate::project_hub::service::update_project_fields_tx(conn, &root, project_patch)?;
    }
    if !plan_patch.is_empty() {
        update_plan_tx(conn, plan_id, plan_patch)?;
    }
    Ok(ProjectAndPlanOutcome {
        project: crate::project_hub::service::load_summary(conn, &root)?,
        plan: load_project_tx(conn, plan_id)?,
    })
}

pub fn update_project_and_plan_impl(
    db: &Db,
    plan_id: String,
    project: crate::project_hub::service::ProjectRootPatch,
    plan: PlanPatch,
) -> AppResult<ProjectAndPlanOutcome> {
    db.with_transaction(|conn| update_project_and_plan_tx(conn, &plan_id, project, plan))
}

/// 项目根写（桌面端编辑器：名称/描述/目标日期/生命周期）。
///
/// 入参是计划 ID（项目上下文通常只有计划）；直接传项目根 ID 也接受。
/// 解析/补链出项目根后，只有**本次补链前没有根**的旧数据允许不带
/// expectedProjectRevision（首次写入），已有根一律要求版本令牌。
pub fn update_project_root_impl(
    db: &Db,
    id: String,
    patch: crate::project_hub::service::ProjectRootPatch,
) -> AppResult<ProjectAndPlanOutcome> {
    if patch.is_empty() {
        return Err(AppError::Validation("没有可更新的字段".into()));
    }
    db.with_transaction(|conn| {
        let (root, plan_id, had_root) =
            match crate::project_hub::service::resolve_project_ref(conn, &id)? {
                Some(crate::project_hub::service::ProjectRef::Project(root)) => {
                    // 已是项目根：镜像同步覆盖该根下的全部计划，回读 active 计划。
                    let plan_id = crate::project_hub::service::load_summary(conn, &root.0)?
                        .active_plan_id
                        .ok_or_else(|| AppError::Validation("项目缺少 active 计划".into()))?;
                    (root.0, plan_id, true)
                }
                Some(crate::project_hub::service::ProjectRef::Plan { .. }) => {
                    let had_root =
                        crate::project_hub::service::resolve_project_root(conn, &id)?.is_some();
                    let root = crate::project_hub::service::ensure_project_for_plan_tx(conn, &id)?;
                    (root, id.clone(), had_root)
                }
                None => return Err(AppError::NotFound(format!("项目/计划不存在: {id}"))),
            };
        if had_root {
            crate::project_hub::service::update_project_fields_tx(conn, &root, patch)?;
        } else {
            // 补链后的首次写入：根 revision 从 1 起，没有「读取过的版本」可携带。
            crate::project_hub::service::apply_project_root_fields_tx(conn, &root, patch, None)?;
        }
        Ok(ProjectAndPlanOutcome {
            project: crate::project_hub::service::load_summary(conn, &root)?,
            plan: load_project_tx(conn, &plan_id)?,
        })
    })
}

/// 归档 / 恢复：只改变计划的 `archived` 标记，**不修改项目根生命周期状态**
/// （项目归档统一走 ProjectService / 工作空间项目状态接口）。
///
/// 不变量由 `archive_plan_tx` 保证：归档当前计划必须存在未归档继任者并在同一事务内切换，
/// 否则返回 `Conflict`；恢复只清标记，不自动激活。
pub fn archive_project_impl(db: &Db, id: String, archived: bool) -> AppResult<PlanningProject> {
    db.with_transaction(|tx| {
        // 写操作顺带把旧数据补链到项目根，保证计划始终有合法 workspace_project_id。
        crate::project_hub::service::ensure_project_for_plan_tx(tx, &id)?;
        crate::project_hub::service::archive_plan_tx(tx, &id, archived)
    })?;
    db.with_read(|conn| load_project_tx(conn, &id))
}

/// 删除计划（兼容命令）：**只删除计划容器及其功能/步骤/历史，不删除项目根**。
/// 最后一个计划受保护：返回 Conflict，避免把项目变成没有计划的空壳。
/// 删除整个项目请使用项目工作空间 / 项目中枢的删除入口。
pub fn delete_project_impl(db: &Db, id: String) -> AppResult<()> {
    db.with_transaction(|conn| {
        // Known roots use the same actual user authority; unbound legacy plans
        // retain their existing compatibility path, but never bypass hidden effects.
        let owner: Option<String> = conn.query_row(
            "SELECT workspace_project_id FROM planning_projects WHERE id=?1",
            [&id], |row| row.get(0),
        ).optional()?.flatten();
        if let Some(root) = owner.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            require_plan_delete_project_scope(conn, root, true)?;
        }
        crate::project_hub::service::delete_plan_tx(conn, &id)
    })
}

/// The server chooses the local UI principal. Do not accept a caller-supplied
/// actor or silently rewrite an alias into a canonical project ID.
fn require_plan_delete_project_scope(
    conn: &Connection, project_id: &str, write: bool,
) -> AppResult<()> {
    let actor = crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
    let root = crate::agent_access::domains::policy::resolve_workspace_project(
        conn, &actor, project_id, None, write,
    )?;
    if root != project_id {
        return Err(AppError::Validation("删除计划需要真实项目 ID，请重新打开计划".into()));
    }
    Ok(())
}

pub fn preview_plan_delete_impl(
    db: &Db, project_id: &str, plan_id: &str,
) -> AppResult<crate::project_hub::service::PlanDeletePreview> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        require_plan_delete_project_scope(&tx, project_id, false)?;
        let preview = crate::project_hub::service::preview_plan_delete_in_conn(
            &tx, project_id, plan_id,
        )?;
        tx.commit()?;
        Ok(preview)
    })
}

pub fn delete_plan_checked_impl(
    db: &Db, confirmation: &crate::project_hub::service::PlanDeleteConfirmation,
) -> AppResult<crate::project_hub::service::PlanDeleteResult> {
    db.with_transaction(|conn| {
        require_plan_delete_project_scope(conn, &confirmation.project_id, true)?;
        crate::project_hub::service::delete_plan_checked_in_conn(conn, confirmation)
    })
}

/// 项目排序：按传入 id 顺序写入 sort_order；只允许调整已存在项目。
pub fn reorder_projects_impl(db: &Db, ids: Vec<String>) -> AppResult<()> {
    let now = now_iso();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        for (i, id) in ids.iter().enumerate() {
            let n = tx
                .execute(
                    "UPDATE planning_projects SET sort_order = ?1, updated_at = ?3 WHERE id = ?2",
                    rusqlite::params![i as i64, id, now],
                )
                .map_err(AppError::from)?;
            if n == 0 {
                return Err(AppError::Validation(format!("项目不存在: {}", id)));
            }
        }
        tx.commit().map_err(AppError::from)?;
        Ok(())
    })
}

pub fn list_features_impl(db: &Db, project_id: String) -> AppResult<Vec<PlanningFeature>> {
    db.with_read(|conn| {
        if !project_exists(conn, &project_id)? {
            return Err(AppError::Validation(format!("项目不存在: {}", project_id)));
        }
        // 功能主列表 + 项目内全部步骤一次取回，Rust 端按 feature_id 分组
        let sql = format!(
            "{} WHERE f.project_id = ?1 ORDER BY f.sort_order, f.created_at",
            FEATURE_SELECT
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params![project_id], row_to_feature)?;
        let mut features: Vec<PlanningFeature> = Vec::new();
        for r in rows {
            features.push(r.map_err(AppError::from)?);
        }
        let mut step_stmt = conn.prepare(
            "SELECT s.id, s.feature_id, s.title, s.done, s.sort_order, s.created_at, s.updated_at, s.completed_at
             FROM planning_feature_steps s
             JOIN planning_features f ON f.id = s.feature_id
             WHERE f.project_id = ?1 ORDER BY s.sort_order, s.created_at",
        )?;
        let step_rows = step_stmt.query_map(rusqlite::params![project_id], |row| {
            Ok(PlanningStep {
                id: row.get(0)?,
                feature_id: row.get(1)?,
                title: row.get(2)?,
                done: row.get::<_, i64>(3)? != 0,
                sort_order: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
                completed_at: row.get(7)?,
            })
        })?;
        let mut steps_by_feature: std::collections::HashMap<String, Vec<PlanningStep>> =
            std::collections::HashMap::new();
        for s in step_rows {
            let step = s.map_err(AppError::from)?;
            steps_by_feature.entry(step.feature_id.clone()).or_default().push(step);
        }
        for f in features.iter_mut() {
            let mut done = 0i64;
            if let Some(steps) = steps_by_feature.get_mut(&f.id) {
                for s in steps.iter() {
                    if s.done {
                        done += 1;
                    }
                }
                f.steps = std::mem::take(steps);
            }
            f.step_total = f.steps.len() as i64;
            f.step_done = done;
        }
        Ok(features)
    })
}

#[cfg(test)]
mod plan_delete_ipc_tests {
    use super::*;
    use serde_json::{json, Value};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY};
    use tauri::{LogicalPosition, LogicalSize, WebviewUrl};

    fn fixture() -> Db {
        let db = Db::open_in_memory().unwrap();
        db.with_transaction(|c| {
            c.execute_batch("
                INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                VALUES('ipc-r40-root','Root','development','active','t','t'),
                      ('ipc-r40-other','Other','development','active','t','t');
                INSERT INTO planning_projects(id,name,workspace_project_id,is_active,created_at,updated_at)
                VALUES('ipc-r40-plan','Plan','ipc-r40-root',1,'t','t'),
                      ('ipc-r40-next','Next','ipc-r40-root',0,'t','t'),
                      ('ipc-r40-foreign','Foreign','ipc-r40-other',1,'t','t');
                UPDATE workspace_projects SET active_plan_id='ipc-r40-plan' WHERE id='ipc-r40-root';
                UPDATE workspace_projects SET active_plan_id='ipc-r40-foreign' WHERE id='ipc-r40-other';
                INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,created_at,updated_at)
                VALUES('ipc-r40-issue','ipc-r40-plan','ipc-r40-root','bug','Issue','t','t');
            ")?;
            Ok(())
        }).unwrap();
        db
    }
    fn counts(db: &Db) -> (i64, i64, String) {
        db.with_read(|c| Ok((
            c.query_row("SELECT COUNT(*) FROM planning_projects", [], |r|r.get(0))?,
            c.query_row("SELECT COUNT(*) FROM collab_issues", [], |r|r.get(0))?,
            c.query_row("SELECT active_plan_id FROM workspace_projects WHERE id='ipc-r40-root'", [], |r|r.get(0))?,
        ))).unwrap()
    }
    #[test]
    fn plan_delete_impl_requires_canonical_scope_and_guards_every_legacy_wrapper() {
        let db=fixture();
        let before=counts(&db);
        assert!(preview_plan_delete_impl(&db,"ipc-r40-plan","ipc-r40-plan").is_err());
        assert!(preview_plan_delete_impl(&db,"ipc-r40-other","ipc-r40-plan").is_err());
        assert!(delete_project_impl(&db,"ipc-r40-plan".into()).is_err());
        assert!(crate::project_hub::service::delete_plan(&db,"ipc-r40-plan").is_err());
        assert_eq!(counts(&db),before);
    }

    struct ChildView(tauri::Webview<MockRuntime>);
    impl AsRef<tauri::Webview<MockRuntime>> for ChildView {
        fn as_ref(&self)->&tauri::Webview<MockRuntime>{&self.0}
    }
    fn call<W: AsRef<tauri::Webview<MockRuntime>>>(
        view:&W, cmd:&str,args:Value,url:tauri::Url,
    )->Result<Value,Value>{
        let webview=view.as_ref();
        webview.navigate(url.clone()).unwrap();
        assert_eq!(webview.url().unwrap(),url);
        get_ipc_response(view,tauri::webview::InvokeRequest{
            cmd:cmd.into(),callback:tauri::ipc::CallbackFn(0),error:tauri::ipc::CallbackFn(1),
            url,body:tauri::ipc::InvokeBody::Json(args),headers:Default::default(),
            invoke_key:INVOKE_KEY.into(),
        }).map(|body|body.deserialize().unwrap())
    }
    #[test]
    fn checked_plan_delete_ipc_requires_trusted_workbench_and_preserves_exact_scope() {
        let db=Arc::new(fixture());
        let before=counts(&db);
        let mut context=mock_context::<MockRuntime,_>(noop_assets());
        context.config_mut().build.dev_url=Some("http://localhost:1420".parse().unwrap());
        let app=mock_builder().manage(db.clone())
            .register_uri_scheme_protocol("taskdock-preview",|_,_|tauri::http::Response::new(Vec::<u8>::new()))
            .invoke_handler(tauri::generate_handler![
                crate::commands::planning::planning_preview_plan_delete,
                crate::commands::planning::planning_delete_plan_checked,
                crate::commands::planning::planning_delete_project,
            ]).build(context).unwrap();
        let main=tauri::WebviewWindowBuilder::new(&app,"main",WebviewUrl::App("index.html".into())).build().unwrap();
        let workspace=tauri::WebviewWindowBuilder::new(&app,"workspace",WebviewUrl::App("workspace.html".into())).build().unwrap();
        let other=tauri::WebviewWindowBuilder::new(&app,"preview-fixture",WebviewUrl::App("index.html".into())).build().unwrap();
        let child=ChildView(workspace.as_ref().window().add_child(
            tauri::WebviewBuilder::new("browser-tab-fixture",WebviewUrl::App("index.html".into())),
            LogicalPosition::new(0.0,0.0),LogicalSize::new(100.0,100.0),
        ).unwrap());
        assert_eq!(child.0.window().label(),"workspace");
        let url:tauri::Url=if cfg!(any(windows,target_os="android")){"http://tauri.localhost/index.html"}
            else{"tauri://localhost/index.html"}.parse().unwrap();
        let preview_origin:tauri::Url=if cfg!(any(windows,target_os="android")){"http://taskdock-preview.localhost/test-token"}
            else{"taskdock-preview://localhost/test-token"}.parse().unwrap();
        let read=json!({"projectId":"ipc-r40-root","planId":"ipc-r40-plan"});
        let p=call(&main,"planning_preview_plan_delete",read.clone(),url.clone()).unwrap();
        assert_eq!(p["projectId"],"ipc-r40-root");
        assert_eq!(p["planId"],"ipc-r40-plan");
        assert_eq!(p["requiresChecked"],true);
        let confirmation=json!({"confirmation":{
            "projectId":p["projectId"],"planId":p["planId"],
            "expectedPlanRevision":p["planRevision"],"expectedRootRevision":p["rootRevision"],
            "previewHash":p["previewHash"],"confirm":true
        }});
        let legacy=json!({"id":"ipc-r40-plan"});
        for (cmd,args) in [("planning_preview_plan_delete",&read),("planning_delete_plan_checked",&confirmation),("planning_delete_project",&legacy)] {
            assert_eq!(call(&main,cmd,args.clone(),preview_origin.clone()).unwrap_err()["code"],"PERMISSION_DENIED");
            assert_eq!(call(&other,cmd,args.clone(),url.clone()).unwrap_err()["code"],"PERMISSION_DENIED");
            assert_eq!(call(&child,cmd,args.clone(),url.clone()).unwrap_err()["code"],"PERMISSION_DENIED");
        }
        assert_eq!(counts(&db),before);
        assert!(call(&main,"planning_delete_project",legacy,url.clone()).is_err());
        assert_eq!(counts(&db),before);
        let mut wrong=confirmation.clone();
        wrong["confirmation"]["projectId"]=json!("ipc-r40-other");
        assert!(call(&workspace,"planning_delete_plan_checked",wrong,url.clone()).is_err());
        assert_eq!(counts(&db),before);
        let result=call(&workspace,"planning_delete_plan_checked",confirmation,url).unwrap();
        assert_eq!(result["deleted"],true);
        assert_eq!(result["projectId"],"ipc-r40-root");
        assert_eq!(result["planId"],"ipc-r40-plan");
        assert_eq!(result["successorId"],"ipc-r40-next");
        assert_eq!(counts(&db),(2,0,"ipc-r40-next".into()));
    }
}
