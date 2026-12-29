//! 计划激活、归档、创建与删除。

use super::*;

fn require_writable_plan_root(status: &str) -> AppResult<()> {
    if status == "archived" {
        return Err(AppError::Validation("已归档项目的计划只读".into()));
    }
    Ok(())
}

/// 在同一事务内切换 active 计划：先清零其余计划，再置一，并同步项目指针。
///
/// 不变量：active 计划不得处于 archived 状态。归档计划必须显式恢复
/// （`archive_plan(..., false)`）后才能激活，避免「归档即隐藏」被静默绕过。
pub fn activate_plan_tx(conn: &Connection, plan_id: &str) -> AppResult<String> {
    let plan = load_plan_row(conn, plan_id)?;
    if plan.archived {
        return Err(AppError::Conflict(
            "计划已归档，不能直接设为当前计划；请先恢复该计划".into(),
        ));
    }
    // An existing owner needs no legacy reconciliation here: that helper can
    // silently fill its pointer before the revisioned activation observes it.
    let project_id = match plan.project_id.as_deref().map(str::trim) {
        Some(id) if !id.is_empty() && workspace_exists(conn, id)? => id.to_string(),
        _ => ensure_project_for_plan_tx(conn, plan_id)?,
    };
    let (root_status, _) = plan_container_root(conn, &project_id)?;
    require_writable_plan_root(&root_status)?;
    if plan.is_active {
        let current: Option<String> = conn.query_row(
            "SELECT active_plan_id FROM workspace_projects WHERE id=?1",
            params![project_id],
            |row| row.get(0),
        )?;
        if current.as_deref() != Some(plan_id) {
            // A legacy root may have lost its pointer while the plan's flag is still valid.
            // Repair only root identity/revision; do not rewrite an unchanged plan revision.
            conn.execute(
                "UPDATE workspace_projects SET active_plan_id=?2, updated_at=?3, revision=revision+1 WHERE id=?1",
                params![project_id, plan_id, now_iso()],
            )?;
        }
        return Ok(project_id);
    }
    let now = now_iso();
    conn.execute(
        "UPDATE planning_projects SET is_active = 0, updated_at = ?2, revision = revision + 1
         WHERE workspace_project_id = ?1 AND is_active = 1 AND id <> ?3",
        params![project_id, now, plan_id],
    )?;
    conn.execute(
        "UPDATE planning_projects SET is_active = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
        params![plan_id, now],
    )?;
    conn.execute(
        "UPDATE workspace_projects SET active_plan_id = ?2, updated_at = ?3, revision = revision + 1 WHERE id = ?1",
        params![project_id, plan_id, now],
    )?;
    Ok(project_id)
}

pub fn activate_plan(db: &Db, plan_id: &str) -> AppResult<String> {
    db.with_transaction(|conn| activate_plan_tx(conn, plan_id))
}

/// 归档 / 恢复计划容器（不变量内核）。
///
/// - 归档非当前计划：直接归档；
/// - 归档当前计划且存在未归档继任者：同一事务内切换 active 并更新项目指针；
/// - 归档当前计划且没有未归档继任者：返回 `Conflict`，不允许把项目变成「无 active 计划」；
/// - 恢复归档计划：只清 `archived`，不自动激活（激活仍需显式调用 `activate_plan`）。
pub fn archive_plan_tx(conn: &Connection, plan_id: &str, archived: bool) -> AppResult<()> {
    let plan = load_plan_row(conn, plan_id)?;
    if archived && plan.archived {
        // A repeated archive makes no changes, even if the parent is now read-only.
        return Ok(());
    }
    let project_id = plan
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(project_id) = project_id {
        // The shared lifecycle operation must keep the actual parent read-only.
        let root_status: Option<String> = conn
            .query_row(
                "SELECT status FROM workspace_projects WHERE id=?1",
                params![project_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(status) = root_status.as_deref() {
            require_writable_plan_root(status)?;
        }
    }
    let now = now_iso();
    if !archived {
        conn.execute(
            "UPDATE planning_projects SET archived = 0, updated_at = ?2, revision = revision + 1 WHERE id = ?1 AND archived = 1",
            params![plan_id, now],
        )?;
        return Ok(());
    }
    let Some(project_id) = project_id else {
        // 尚无项目根的遗留计划：直接归档，补链在下次写入时完成。
        conn.execute(
            "UPDATE planning_projects SET archived = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
            params![plan_id, now],
        )?;
        return Ok(());
    };
    if !plan.is_active {
        conn.execute(
            "UPDATE planning_projects SET archived = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
            params![plan_id, now],
        )?;
        conn.execute(
            "UPDATE workspace_projects SET updated_at = ?2 WHERE id = ?1",
            params![project_id, now],
        )?;
        return Ok(());
    }

    // 归档当前计划：必须存在同项目、未归档的继任者。
    let successor: Option<String> = conn
        .query_row(
            &format!(
                "SELECT id FROM planning_projects
                 WHERE ({OWNED_PLANS_WHERE}) AND id <> ?2 AND archived = 0
                 ORDER BY sort_order, updated_at DESC, id ASC LIMIT 1"
            ),
            params![project_id, plan_id],
            |r| r.get(0),
        )
        .optional()?;
    let Some(next) = successor else {
        return Err(AppError::Conflict(
            "当前计划没有未归档的继任计划，已拒绝归档；请先新建或恢复一个计划".into(),
        ));
    };
    // 唯一索引要求同一项目最多一个 is_active=1：先清当前计划，再置继任。
    conn.execute(
        "UPDATE planning_projects SET is_active = 0 WHERE id = ?1",
        params![plan_id],
    )?;
    conn.execute(
        "UPDATE planning_projects SET is_active = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
        params![next, now],
    )?;
    conn.execute(
        "UPDATE workspace_projects SET active_plan_id = ?2, updated_at = ?3, revision = revision + 1 WHERE id = ?1",
        params![project_id, next, now],
    )?;
    conn.execute(
        "UPDATE planning_projects SET archived = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
        params![plan_id, now],
    )?;
    Ok(())
}

pub fn archive_plan(db: &Db, plan_id: &str, archived: bool) -> AppResult<()> {
    db.with_transaction(|conn| archive_plan_tx(conn, plan_id, archived))
}

/// 新建计划容器；`make_active=true` 时在同一事务切换 active 计划。
pub fn create_project_plan(db: &Db, input: CreatePlanInput) -> AppResult<String> {
    db.with_transaction(|conn| create_project_plan_tx(conn, input))
}

pub fn create_project_plan_tx(conn: &Connection, input: CreatePlanInput) -> AppResult<String> {
    let project_id = input.project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    let (project_name, project_description, project_target, project_status): (
        String, String, Option<String>, String,
    ) = conn
        .query_row(
            "SELECT name, description, target_date, status FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
    require_writable_plan_root(&project_status)?;
    // 名称契约（v87）：项目名称是唯一事实来源，计划名称只是镜像。
    // 允许省略（默认取项目名），但拒绝独立命名——否则项目重命名时
    // 要么覆盖用户自定义名称，要么让两处名称长期互相矛盾。
    let name = match input.name {
        Some(value) => {
            let value = clean_text(&value, "计划名称", MAX_NAME, false)?;
            if value != project_name {
                return Err(AppError::Validation(
                    "计划名称跟随项目名称，不支持单独命名；请先修改项目名称".into(),
                ));
            }
            value
        }
        None => project_name,
    };
    let description = match input.description {
        Some(value) => clean_text(&value, "计划描述", MAX_DESCRIPTION, true)?,
        None => project_description,
    };
    let target_date = match input.target_date {
        Some(value) => clean_date(Some(value), "目标日期")?,
        None => project_target,
    };
    let status = clean_enum(
        input.status.as_deref().unwrap_or("planning"),
        "计划状态",
        PLAN_STATUSES,
    )?;
    let template_id = input
        .template_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_default();
    let now = now_iso();
    let plan_id = uuid::Uuid::new_v4().to_string();
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM planning_projects",
        [],
        |r| r.get(0),
    )?;
    conn.execute(
        "INSERT INTO planning_projects
         (id, name, description, status, archived, target_date, sort_order,
          created_at, updated_at, revision, workspace_project_id, template_id, is_active)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?7, 1, ?8, ?9, 0)",
        params![
            plan_id,
            name,
            description,
            status,
            target_date,
            sort_order,
            now,
            project_id,
            template_id
        ],
    )?;
    if input.make_active {
        activate_plan_tx(conn, &plan_id)?;
    }
    Ok(plan_id)
}

fn plan_container_root(conn: &Connection, project_id: &str) -> AppResult<(String, i64)> {
    conn.query_row(
        "SELECT status, revision FROM workspace_projects WHERE id=?1",
        params![project_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("工作空间项目不存在".into()))
}

/// Direct plan mutations that already resolve the actual parent must observe
/// its lifecycle state in the same transaction, without changing root metadata.
pub(crate) fn require_writable_plan_root_by_id(
    conn: &Connection,
    project_id: &str,
) -> AppResult<()> {
    let (status, _) = plan_container_root(conn, project_id)?;
    require_writable_plan_root(&status)
}

fn check_plan_container_write(
    conn: &Connection,
    project_id: &str,
    expected_root_revision: i64,
) -> AppResult<()> {
    let (status, revision) = plan_container_root(conn, project_id)?;
    require_writable_plan_root(&status)?;
    if revision != expected_root_revision {
        return Err(AppError::Conflict(
            "项目版本已变化，请重新读取后再试".into(),
        ));
    }
    Ok(())
}

/// Lists only the plans with this exact workspace-project ownership.
pub fn list_project_plan_containers(
    db: &Db,
    project_id: &str,
) -> AppResult<Vec<ProjectPlanSummary>> {
    db.with_conn(|conn| {
        plan_container_root(conn, project_id)?;
        list_plan_summaries(conn, project_id)
    })
}

// The existing event log also records the durable local-UI operation receipt.
// A namespaced primary key makes the same project/request pair unique without a migration.
fn plan_creation_receipt_key(project_id: &str, request_id: &str) -> AppResult<String> {
    let request_id = clean_text(request_id, "计划创建请求 ID", 200, false)?;
    let mut digest = Sha256::new();
    digest.update((project_id.len() as u64).to_be_bytes());
    digest.update(project_id.as_bytes());
    digest.update(request_id.as_bytes());
    Ok(format!("plan-create-v1:{:x}", digest.finalize()))
}

fn load_owned_container(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
) -> AppResult<ProjectPlanSummary> {
    let plan = load_plan_summary(conn, plan_id)?;
    if plan.project_id != project_id {
        return Err(AppError::Validation("不能操作其他项目的计划".into()));
    }
    Ok(plan)
}

/// Durable result of a plan creation attempt. Database failures are IPC errors,
/// never a successful lookup reporting that the plan was not created.
#[derive(Serialize, Debug)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ProjectPlanCreateReceipt {
    Created { plan: ProjectPlanSummary },
    NotCreated,
    CreatedButDeleted,
}

fn read_plan_creation_receipt(
    conn: &Connection,
    project_id: &str,
    receipt_key: &str,
) -> AppResult<ProjectPlanCreateReceipt> {
    let plan_id: Option<String> = conn
        .query_row(
            "SELECT json_extract(payload_json, '$.planId') FROM project_events
             WHERE id=?1 AND project_id=?2 AND kind='plan_created' AND actor='user'",
            params![receipt_key, project_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(plan_id) = plan_id else {
        return Ok(ProjectPlanCreateReceipt::NotCreated);
    };
    match load_owned_container(conn, project_id, &plan_id) {
        Ok(plan) => Ok(ProjectPlanCreateReceipt::Created { plan }),
        Err(AppError::NotFound(_)) => Ok(ProjectPlanCreateReceipt::CreatedButDeleted),
        Err(error) => Err(error),
    }
}

/// Read-only reconciliation for a client whose write response may have been lost.
pub fn find_created_project_plan(
    db: &Db,
    project_id: &str,
    client_request_id: &str,
) -> AppResult<ProjectPlanCreateReceipt> {
    let key = plan_creation_receipt_key(project_id, client_request_id)?;
    db.with_conn(|conn| {
        plan_container_root(conn, project_id)?;
        read_plan_creation_receipt(conn, project_id, &key)
    })
}

/// Validate, create and activate, then persist the receipt in a single write transaction.
pub fn create_active_project_plan(
    db: &Db,
    project_id: &str,
    expected_root_revision: i64,
    client_request_id: &str,
) -> AppResult<ProjectPlanSummary> {
    let key = plan_creation_receipt_key(project_id, client_request_id)?;
    db.with_transaction(|conn| {
        // Check the committed receipt first: successful creation changes root revision.
        // Replaying only reads the original plan; it never reactivates or changes revisions.
        match read_plan_creation_receipt(conn, project_id, &key)? {
            ProjectPlanCreateReceipt::Created { plan } => return Ok(plan),
            ProjectPlanCreateReceipt::CreatedButDeleted => {
                return Err(AppError::Conflict(
                    "计划已创建，但后来被删除；不会重复创建".into(),
                ));
            }
            ProjectPlanCreateReceipt::NotCreated => {}
        }
        check_plan_container_write(conn, project_id, expected_root_revision)?;
        let id = create_project_plan_tx(
            conn,
            CreatePlanInput {
                project_id: project_id.to_string(),
                name: None,
                description: None,
                target_date: None,
                status: None,
                template_id: None,
                make_active: true,
            },
        )?;
        conn.execute(
            "INSERT INTO project_events
             (id, project_id, kind, actor, summary, payload_json, created_at)
             VALUES (?1, ?2, 'plan_created', 'user', '创建并激活计划', ?3, ?4)",
            params![
                key,
                project_id,
                serde_json::json!({ "planId": id }).to_string(),
                now_iso()
            ],
        )?;
        load_plan_summary(conn, &id)
    })
}

/// Validates the two distinct identifiers before reusing the activation transaction.
pub fn select_project_plan(
    db: &Db,
    project_id: &str,
    plan_id: &str,
    expected_root_revision: i64,
) -> AppResult<ProjectPlanSummary> {
    db.with_transaction(|conn| {
        check_plan_container_write(conn, project_id, expected_root_revision)?;
        load_owned_container(conn, project_id, plan_id)?;
        activate_plan_tx(conn, plan_id)?;
        load_plan_summary(conn, plan_id)
    })
}

/// Restore only, or restore and activate atomically when explicitly requested.
pub fn restore_project_plan(
    db: &Db,
    project_id: &str,
    plan_id: &str,
    expected_root_revision: i64,
    activate: bool,
) -> AppResult<ProjectPlanSummary> {
    db.with_transaction(|conn| {
        check_plan_container_write(conn, project_id, expected_root_revision)?;
        load_owned_container(conn, project_id, plan_id)?;
        archive_plan_tx(conn, plan_id, false)?;
        if activate {
            activate_plan_tx(conn, plan_id)?;
        }
        load_plan_summary(conn, plan_id)
    })
}

/// 删除单个计划：最后一个计划受保护；删除 active 计划时在同一事务内选继任计划。
/// 项目根永不由本函数删除。
///
/// 弱引用处置（同一事务，不静默丢业务数据）：
/// - `task_plan_links`：删除该计划的阶段/里程碑关联，但先把任务补登到
///   `workspace_task_links`，保证任务作为项目级实体继续存在；
/// - `plan_dependencies`：删除指向被删阶段的依赖（依赖本身没有独立业务含义）；
/// - `project_capability_requirements.phase_id` / `project_deliverables.phase_id`：
///   **清空阶段归属、保留实体**。交付物与能力需求是项目级业务数据，
///   不因计划删除而消失；需要继续挂阶段的，由用户在继任计划中重新指定；
/// - `plan_versions`：保留为历史快照（只读历史，不随计划删除）。
fn delete_plan_unchecked_tx(conn: &Connection, plan_id: &str) -> AppResult<()> {
    let plan = load_plan_row(conn, plan_id)?;
    let project_id = plan
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let now = now_iso();
    if let Some(project_id) = project_id.as_deref() {
        require_writable_plan_root_by_id(conn, project_id)?;
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM planning_projects WHERE {OWNED_PLANS_WHERE}"),
            params![project_id],
            |r| r.get(0),
        )?;
        if total <= 1 {
            return Err(AppError::Conflict(
                "这是项目最后一个计划，已拒绝删除；如需删除整个项目，请在项目工作空间执行".into(),
            ));
        }
        if plan.is_active {
            // 继任者只能从未归档计划中选择；没有合法继任者则拒绝删除。
            let successor: Option<String> = conn
                .query_row(
                    &format!(
                        "SELECT id FROM planning_projects
                         WHERE ({OWNED_PLANS_WHERE}) AND id <> ?2 AND archived = 0
                         ORDER BY sort_order, updated_at DESC, id ASC LIMIT 1"
                    ),
                    params![project_id, plan_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(next) = successor else {
                return Err(AppError::Conflict(
                    "当前计划没有未归档的继任计划，已拒绝删除；请先新建或恢复一个计划".into(),
                ));
            };
            // 唯一索引要求同一项目最多一个 is_active=1：先清当前计划，再置继任。
            conn.execute(
                "UPDATE planning_projects SET is_active = 0 WHERE id = ?1",
                params![plan_id],
            )?;
            conn.execute(
                "UPDATE planning_projects SET is_active = 1, updated_at = ?2, revision = revision + 1 WHERE id = ?1",
                params![next, now],
            )?;
            conn.execute(
                "UPDATE workspace_projects SET active_plan_id = ?2, updated_at = ?3, revision = revision + 1 WHERE id = ?1",
                params![project_id, next, now],
            )?;
        }
    }

    // ── 计划级弱引用清理（先收集 ID，再按 ID 清理）────────────────────
    let phase_ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM planning_milestones WHERE project_id = ?1 AND kind = 'phase'",
        )?;
        let rows = stmt.query_map(params![plan_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(AppError::from)?
    };
    let milestone_ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM planning_milestones WHERE project_id = ?1 AND kind = 'milestone'",
        )?;
        let rows = stmt.query_map(params![plan_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(AppError::from)?
    };
    let mut preserved_tasks = 0usize;
    let mut removed_task_links = 0usize;
    let mut removed_dependencies = 0usize;
    let mut detached_capabilities = 0usize;
    let mut detached_deliverables = 0usize;
    if let Some(project_id) = project_id.as_deref() {
        // 任务必须继续存在：先把仅靠计划关联的任务补登到项目级关联。
        for phase_id in &phase_ids {
            preserved_tasks += conn.execute(
                "INSERT OR IGNORE INTO workspace_task_links (project_id, task_id, created_at)
                 SELECT ?1, l.task_id, ?3 FROM task_plan_links l
                  WHERE l.project_id = ?1 AND l.phase_id = ?2",
                params![project_id, phase_id, now],
            )?;
        }
        for milestone_id in &milestone_ids {
            preserved_tasks += conn.execute(
                "INSERT OR IGNORE INTO workspace_task_links (project_id, task_id, created_at)
                 SELECT ?1, l.task_id, ?3 FROM task_plan_links l
                  WHERE l.project_id = ?1 AND l.milestone_id = ?2",
                params![project_id, milestone_id, now],
            )?;
        }
        // 计划级任务关联整体删除：phase_id / milestone_id 属于被删计划的行。
        for phase_id in &phase_ids {
            removed_task_links += conn.execute(
                "DELETE FROM task_plan_links WHERE project_id = ?1 AND phase_id = ?2",
                params![project_id, phase_id],
            )?;
        }
        for milestone_id in &milestone_ids {
            removed_task_links += conn.execute(
                "DELETE FROM task_plan_links WHERE project_id = ?1 AND milestone_id = ?2",
                params![project_id, milestone_id],
            )?;
        }
        for phase_id in &phase_ids {
            removed_dependencies += conn.execute(
                "DELETE FROM plan_dependencies
                  WHERE project_id = ?1 AND (phase_id = ?2 OR depends_on_phase_id = ?2)",
                params![project_id, phase_id],
            )?;
        }
        // 能力需求与交付物：清空阶段归属，保留实体（项目级业务数据）。
        for phase_id in &phase_ids {
            detached_capabilities += conn.execute(
                "UPDATE project_capability_requirements SET phase_id = NULL, revision = revision + 1, updated_at = ?3
                  WHERE project_id = ?1 AND phase_id = ?2",
                params![project_id, phase_id, now],
            )?;
            detached_deliverables += conn.execute(
                "UPDATE project_deliverables SET phase_id = NULL, revision = revision + 1, updated_at = ?3
                  WHERE project_id = ?1 AND phase_id = ?2",
                params![project_id, phase_id, now],
            )?;
        }
        // 兜底：清理指向「已不属于本项目任何计划」的阶段 ID（历史脏数据）。
        // 只清能力/交付物的阶段归属；任务关联不动其他计划的行。
        conn.execute(
            "UPDATE project_capability_requirements SET phase_id = NULL, revision = revision + 1, updated_at = ?2
              WHERE project_id = ?1 AND phase_id IS NOT NULL
                AND phase_id NOT IN (SELECT id FROM planning_milestones
                                      WHERE project_id IN (SELECT id FROM planning_projects
                                                            WHERE workspace_project_id = ?1))",
            params![project_id, now],
        )?;
        conn.execute(
            "UPDATE project_deliverables SET phase_id = NULL, revision = revision + 1, updated_at = ?2
              WHERE project_id = ?1 AND phase_id IS NOT NULL
                AND phase_id NOT IN (SELECT id FROM planning_milestones
                                      WHERE project_id IN (SELECT id FROM planning_projects
                                                            WHERE workspace_project_id = ?1))",
            params![project_id, now],
        )?;
    }

    conn.execute(
        "DELETE FROM planning_projects WHERE id = ?1",
        params![plan_id],
    )?;
    if let Some(project_id) = project_id {
        conn.execute(
            "INSERT INTO project_events
             (id, project_id, kind, actor, summary, payload_json, created_at)
             VALUES (?1, ?2, 'plan_deleted', 'user', ?3, ?4, ?5)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                format!("删除计划「{}」并清理计划级关联", plan.name),
                serde_json::json!({
                    "planId": plan_id,
                    "phases": phase_ids.len(),
                    "milestones": milestone_ids.len(),
                    "tasksPreserved": preserved_tasks,
                    "taskLinksRemoved": removed_task_links,
                    "dependenciesRemoved": removed_dependencies,
                    "capabilitiesDetached": detached_capabilities,
                    "deliverablesDetached": detached_deliverables,
                })
                .to_string(),
                now
            ],
        )?;
        conn.execute(
            "UPDATE workspace_projects SET updated_at = ?2 WHERE id = ?1",
            params![project_id, now],
        )?;
    }
    Ok(())
}

// Every id-only route must use the same actual hidden-effect guard.
// Only checked deletion can reach the private body after an exact preview.
pub fn delete_plan_tx(conn: &Connection, plan_id: &str) -> AppResult<()> {
    delete_plan_legacy_guarded_tx(conn, plan_id)
}

pub fn delete_plan_legacy_guarded_tx(conn: &Connection, plan_id: &str) -> AppResult<()> {
    super::plan_delete_impact::require_legacy_no_hidden(conn, plan_id)?;
    delete_plan_unchecked_tx(conn, plan_id)
}

pub fn delete_plan_legacy_guarded(db: &Db, plan_id: &str) -> AppResult<()> {
    db.with_transaction(|conn| delete_plan_legacy_guarded_tx(conn, plan_id))
}

/// Caller supplies the consistent read snapshot; IPC checks authority inside it.
pub(crate) fn preview_plan_delete_in_conn(
    conn: &Connection, project_id: &str, plan_id: &str,
) -> AppResult<PlanDeletePreview> {
    super::plan_delete_impact::preview_in_conn(conn, project_id, plan_id)
}

pub fn preview_plan_delete(db: &Db, project_id: &str, plan_id: &str) -> AppResult<PlanDeletePreview> {
    db.with_read(|conn| {
        // Multiple SELECTs must observe a single consistent snapshot.
        let tx = conn.unchecked_transaction()?;
        let preview = preview_plan_delete_in_conn(&tx, project_id, plan_id)?;
        tx.commit()?;
        Ok(preview)
    })
}

/// Caller supplies the single write transaction, including its authority check.
/// The private destructive body is unreachable until the exact preview matches.
pub(crate) fn delete_plan_checked_in_conn(
    conn: &Connection, request: &PlanDeleteConfirmation,
) -> AppResult<PlanDeleteResult> {
    let preview = super::plan_delete_impact::verify_in_conn(conn, request)?;
    delete_plan_unchecked_tx(conn, &preview.plan_id)?;
    Ok(PlanDeleteResult {
        project_id: preview.project_id,
        plan_id: preview.plan_id,
        deleted: true,
        impact: preview.impact,
        successor_id: preview.successor_id,
    })
}

pub fn delete_plan_checked(db: &Db, request: &PlanDeleteConfirmation) -> AppResult<PlanDeleteResult> {
    db.with_transaction(|conn| delete_plan_checked_in_conn(conn, request))
}

pub fn delete_plan(db: &Db, plan_id: &str) -> AppResult<()> {
    db.with_transaction(|conn| delete_plan_tx(conn, plan_id))
}

#[cfg(test)]
mod containers_tests;

#[cfg(test)]
mod archive_gate_tests;
