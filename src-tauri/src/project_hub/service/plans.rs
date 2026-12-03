//! 计划摘要、引用解析与容器。

use super::*;

// ── 计划容器生命周期 ────────────────────────────────────────────────

/// 计划摘要（对外统一读模型）：`project_id` 是所属项目根，`id` 才是计划 ID。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPlanSummary {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub description: String,
    pub status: String,
    pub target_date: Option<String>,
    pub is_active: bool,
    pub archived: bool,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
}

pub const PLAN_SUMMARY_SQL: &str =
    "SELECT p.id, COALESCE(NULLIF(p.workspace_project_id, ''), ''), p.name, p.description,
            p.status, p.target_date, p.is_active, p.archived, p.revision, p.created_at, p.updated_at
     FROM planning_projects p";

pub fn row_to_plan_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectPlanSummary> {
    Ok(ProjectPlanSummary {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        description: row.get(3)?,
        status: row.get(4)?,
        target_date: row.get(5)?,
        is_active: row.get::<_, i64>(6)? != 0,
        archived: row.get::<_, i64>(7)? != 0,
        revision: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

pub fn load_plan_summary(conn: &Connection, plan_id: &str) -> AppResult<ProjectPlanSummary> {
    conn.query_row(
        &format!("{PLAN_SUMMARY_SQL} WHERE p.id = ?1"),
        params![plan_id],
        row_to_plan_summary,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("计划不存在: {plan_id}")))
}

/// 项目的全部计划（含归档），按 active 优先、创建时间升序。
pub fn list_plan_summaries(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<ProjectPlanSummary>> {
    let mut stmt = conn.prepare(&format!(
        "{PLAN_SUMMARY_SQL} WHERE p.workspace_project_id = ?1
         ORDER BY p.is_active DESC, p.archived ASC, p.created_at ASC"
    ))?;
    let rows = stmt.query_map(params![project_id], row_to_plan_summary)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(AppError::from)?);
    }
    Ok(out)
}

/// 项目根 ID（`workspace_projects.id`）。与计划 ID 是两种类型，禁止混用：
/// 授权、持久化归属、操作记录一律用它。
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ProjectId(pub String);

/// 计划 ID（`planning_projects.id`）。只作为**入参兼容**存在：
/// 解析后立刻换成项目根，绝不能写进授权或 `project_id` 字段。
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct PlanId(pub String);

impl ProjectId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl PlanId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// 项目根解析结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProjectRef {
    /// 传入的就是项目根。
    Project(ProjectId),
    /// 传入的是计划 ID，已解析到所属项目根。
    Plan {
        plan_id: PlanId,
        project_id: ProjectId,
    },
}

impl ProjectRef {
    /// 授权与持久化只认项目根。
    pub fn project_id(&self) -> &ProjectId {
        match self {
            ProjectRef::Project(id) => id,
            ProjectRef::Plan { project_id, .. } => project_id,
        }
    }
}

/// 把「项目 ID 或计划 ID」统一解析为项目根。
///
/// 只读，不做修复：旧数据缺项目链时返回 `None`，由调用方在事务内调用
/// [`ensure_project_for_plan_tx`] 补建（见 `agent_access::service`）。
pub fn resolve_project_ref(conn: &Connection, id: &str) -> AppResult<Option<ProjectRef>> {
    let id = id.trim();
    if id.is_empty() {
        return Ok(None);
    }
    let is_root: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM workspace_projects WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()?;
    if is_root.is_some() {
        return Ok(Some(ProjectRef::Project(ProjectId(id.to_string()))));
    }
    let plan: Option<(Option<String>, Option<i64>)> = conn
        .query_row(
            "SELECT NULLIF(trim(workspace_project_id), ''), 1 FROM planning_projects WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(match plan {
        Some((Some(project_id), _)) => Some(ProjectRef::Plan {
            plan_id: PlanId(id.to_string()),
            project_id: ProjectId(project_id),
        }),
        Some((None, _)) => None,
        None => None,
    })
}

/// 只解析项目根 ID（不区分来源）。
pub fn resolve_project_root(conn: &Connection, id: &str) -> AppResult<Option<String>> {
    Ok(resolve_project_ref(conn, id)?.map(|resolved| resolved.project_id().0.clone()))
}

pub struct PlanRow {
    pub(crate) project_id: Option<String>,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) target_date: Option<String>,
    pub(crate) archived: bool,
    pub(crate) is_active: bool,
    pub(crate) status: String,
}

pub fn load_plan_row(conn: &Connection, plan_id: &str) -> AppResult<PlanRow> {
    conn.query_row(
        "SELECT workspace_project_id, name, description, target_date, archived, is_active, status
         FROM planning_projects WHERE id = ?1",
        params![plan_id],
        |r| {
            Ok(PlanRow {
                project_id: r.get(0)?,
                name: r.get(1)?,
                description: r.get(2)?,
                target_date: r.get(3)?,
                archived: r.get::<_, i64>(4)? != 0,
                is_active: r.get::<_, i64>(5)? != 0,
                status: r.get(6)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::Validation(format!("项目不存在: {plan_id}")))
}

pub fn insert_recovered_root_tx(
    conn: &Connection,
    project_id: &str,
    plan: &PlanRow,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO workspace_projects
         (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at,
          description, goal, target_date, active_plan_id)
         VALUES (?1, ?2, 'general', ?3, '', NULL, ?4, ?5, ?5, ?4, '', ?6, NULL)",
        params![
            project_id,
            plan.name,
            if plan.archived { "archived" } else { "active" },
            plan.description,
            now,
            plan.target_date
        ],
    )?;
    Ok(())
}

/// 解析计划所属项目；缺失/失效时补建项目根并回填 `workspace_project_id`。
/// 调用方必须已处于事务中。返回项目根 ID。
pub fn ensure_project_for_plan_tx(conn: &Connection, plan_id: &str) -> AppResult<String> {
    let plan = load_plan_row(conn, plan_id)?;
    let now = now_iso();
    if let Some(project_id) = plan
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let project_id = project_id.to_string();
        if !workspace_exists(conn, &project_id)? {
            insert_recovered_root_tx(conn, &project_id, &plan, &now)?;
        }
        if plan.is_active && !plan.archived {
            // active_plan_id 为空或指向失效计划时，用当前计划修正。
            conn.execute(
                "UPDATE workspace_projects SET active_plan_id = ?2, updated_at = ?3
                 WHERE id = ?1
                   AND (active_plan_id IS NULL OR active_plan_id NOT IN (
                     SELECT id FROM planning_projects
                     WHERE workspace_project_id = ?1 AND is_active = 1
                   ))",
                params![project_id, plan_id, now],
            )?;
        }
        return Ok(project_id);
    }

    // 旧数据没有项目根：按 v78 迁移同一规则补建（同 ID 优先，冲突加 plan- 前缀）。
    let candidate = if workspace_exists(conn, plan_id)? {
        format!("plan-{plan_id}")
    } else {
        plan_id.to_string()
    };
    insert_recovered_root_tx(conn, &candidate, &plan, &now)?;
    conn.execute(
        "UPDATE planning_projects
         SET workspace_project_id = ?1, is_active = 1, updated_at = ?2
         WHERE id = ?3",
        params![candidate, now, plan_id],
    )?;
    conn.execute(
        "UPDATE workspace_projects SET active_plan_id = ?2 WHERE id = ?1",
        params![candidate, plan_id],
    )?;
    Ok(candidate)
}

/// 保证项目有一个 active 计划：已有则修正指针，没有计划则创建默认计划。
/// 用于旧数据修复与「工作空间项目被编辑」时的渐进收敛。
pub fn ensure_project_plan_tx(conn: &Connection, project_id: &str) -> AppResult<String> {
    let (name, description, target_date): (String, String, Option<String>) = conn
        .query_row(
            "SELECT name, description, target_date FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
    if let Some(existing) = conn
        .query_row(
            "SELECT id FROM planning_projects
             WHERE workspace_project_id = ?1 AND is_active = 1 AND archived = 0
             ORDER BY updated_at DESC LIMIT 1",
            params![project_id],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        conn.execute(
            "UPDATE workspace_projects SET active_plan_id = ?2 WHERE id = ?1",
            params![project_id, existing],
        )?;
        return Ok(existing);
    }
    // 只有未归档计划可以作为继任；全部归档时新建计划，绝不静默复活归档计划。
    if let Some(existing) = conn
        .query_row(
            "SELECT id FROM planning_projects
             WHERE workspace_project_id = ?1 AND archived = 0
             ORDER BY sort_order, updated_at DESC LIMIT 1",
            params![project_id],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        activate_plan_tx(conn, &existing)?;
        return Ok(existing);
    }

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
         VALUES (?1, ?2, ?3, 'planning', 0, ?4, ?5, ?6, ?6, 1, ?7, '', 1)",
        params![
            plan_id,
            name,
            description,
            target_date,
            sort_order,
            now,
            project_id
        ],
    )?;
    conn.execute(
        "UPDATE workspace_projects SET active_plan_id = ?2, updated_at = ?3 WHERE id = ?1",
        params![project_id, plan_id, now],
    )?;
    Ok(plan_id)
}
