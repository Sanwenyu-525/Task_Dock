//! 项目根创建、更新与删除。

use super::*;

/// 项目中枢创建入口（自然语言/模板/手动）。
///
/// 只做「把草案转成统一请求」，事务、幂等、目录初始化全部交给
/// `project_hub::creation`——本函数不含任何创建 SQL。
pub fn create_project(db: &Db, input: CreateProjectInput) -> AppResult<ProjectHubSnapshot> {
    let mode = super::super::creation::DirectoryMode::default_for(
        input.root_path.as_deref().unwrap_or_default(),
    );
    let request = super::super::creation::CreateProjectRequest::from_hub_input(input, mode);
    let result = super::super::creation::create(db, request)?;
    db.with_read(|conn| load_snapshot(conn, &result.project.id))
}

// ── 项目根写入：唯一创建入口 ────────────────────────────────────────

/// 「本项目的计划」过滤器：新数据按 workspace_project_id 归属；
/// 兼容 v78 之前或旧代码写入、尚未补链但同 ID 的遗留计划。
pub const OWNED_PLANS_WHERE: &str =
    "workspace_project_id = ?1 OR (id = ?1 AND (workspace_project_id IS NULL OR workspace_project_id = ''))";

pub fn workspace_exists(conn: &Connection, id: &str) -> AppResult<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM workspace_projects WHERE id = ?1",
            params![id],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

pub fn load_summary(conn: &Connection, project_id: &str) -> AppResult<ProjectSummary> {
    conn.query_row(
        &format!("{} WHERE p.id = ?1", summary_sql()),
        params![project_id],
        row_to_summary,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("项目不存在或已删除".into()))
}

/// 项目根 + 初始计划的唯一写入内核。
///
/// 调用方必须已处于事务中；任一步失败整体回滚，不允许出现「有项目无计划」。
pub fn insert_project_root_tx(
    conn: &Connection,
    input: &CreateProjectRootInput,
) -> AppResult<(String, String)> {
    let name = clean_text(&input.name, "项目名称", MAX_NAME, false)?;
    let kind = clean_enum(&input.kind, "项目类型", PROJECT_KINDS)?;
    let description = clean_text(&input.description, "项目描述", MAX_DESCRIPTION, true)?;
    let goal = clean_text(&input.goal, "项目目标", MAX_GOAL, true)?;
    let target_date = clean_date(input.target_date.clone(), "目标日期")?;
    let root_path = clean_root_path(input.root_path.clone())?;
    let note = match input.note.clone() {
        Some(value) => clean_text(&value, "项目备注", MAX_DESCRIPTION, true)?,
        None => description.clone(),
    };
    let template_id = input
        .template_id
        .clone()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_default();
    let plan_name = match input.plan_name.clone() {
        Some(value) => clean_text(&value, "计划名称", MAX_NAME, false)?,
        None => name.clone(),
    };
    let plan_description = match input.plan_description.clone() {
        Some(value) => clean_text(&value, "计划描述", MAX_DESCRIPTION, true)?,
        None => description.clone(),
    };
    let plan_status = clean_enum(
        input.plan_status.as_deref().unwrap_or("planning"),
        "计划状态",
        PLAN_STATUSES,
    )?;
    let now = now_iso();
    let plan_sort_order = match input.plan_sort_order {
        Some(value) => value,
        None => conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM planning_projects",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?,
    };
    let project_id = uuid::Uuid::new_v4().to_string();
    let plan_id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO workspace_projects
         (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at,
          description, goal, target_date, active_plan_id)
         VALUES (?1, ?2, ?3, 'active', ?4, ?5, ?6, ?7, ?7, ?8, ?9, ?10, ?11)",
        params![
            project_id,
            name,
            kind,
            root_path,
            input.dev_project_id,
            note,
            now,
            description,
            goal,
            target_date,
            plan_id
        ],
    )?;
    conn.execute(
        "INSERT INTO planning_projects
         (id, name, description, status, archived, target_date, sort_order,
          created_at, updated_at, revision, workspace_project_id, template_id, is_active)
         VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?7, 1, ?8, ?9, 1)",
        params![
            plan_id,
            plan_name,
            plan_description,
            plan_status,
            target_date,
            plan_sort_order,
            now,
            project_id,
            template_id
        ],
    )?;
    Ok((project_id, plan_id))
}

/// 创建工作空间项目（含初始计划）：供 `workspace_project_save` 等执行环境入口复用。
///
/// 同样收敛到统一创建服务：目录模式按「有路径 = 关联已有目录」推断，
/// `workspace_project_save` 不负责创建目录（快速创建的新目录走 `project_create`）。
pub fn create_project_root(db: &Db, input: CreateProjectRootInput) -> AppResult<ProjectSummary> {
    let root = input.root_path.clone().unwrap_or_default();
    let request = super::super::creation::CreateProjectRequest {
        client_request_id: String::new(),
        name: input.name,
        kind: input.kind,
        description: input.description,
        goal: input.goal,
        target_date: input.target_date,
        template_id: input.template_id,
        root_path: input.root_path,
        directory_mode: super::super::creation::DirectoryMode::default_for(&root),
        dev_project_id: input.dev_project_id,
        note: input.note,
        plan_name: input.plan_name,
        plan_description: input.plan_description,
        plan_status: input.plan_status,
        draft: super::super::creation::InitialPlanDraft::default(),
        agent_access_policy: super::super::creation::AgentAccessPolicy::None,
        principal: super::super::creation::RequestPrincipal::local_human(),
    };
    let result = super::super::creation::create(db, request)?;
    Ok(result.project)
}

// ── 项目根读/改/删 ─────────────────────────────────────────────────

pub fn list_projects(db: &Db) -> AppResult<Vec<ProjectSummary>> {
    list_projects_filtered(db, false)
}

/// 项目列表；`include_archived=false` 时只返回 active。默认按更新时间倒序。
pub fn list_projects_filtered(db: &Db, include_archived: bool) -> AppResult<Vec<ProjectSummary>> {
    db.with_read(|conn| {
        let sql = format!(
            "{} WHERE (?1 = 1 OR p.status = 'active') ORDER BY p.updated_at DESC, p.name",
            summary_sql()
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![include_archived as i64], row_to_summary)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

pub fn get_project(db: &Db, project_id: &str) -> AppResult<ProjectSummary> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_read(|conn| load_summary(conn, project_id))
}

/// 乐观并发（v37 计划 / v93 项目根）：校验 expected_revision 与当前 revision 一致。
/// 不匹配返回 Conflict（携带当前 revision），防止客户端后写无声覆盖。
/// 不传（None）保持旧行为——UI 命令向后兼容，MCP/REST 工具层对根更新强制传值。
pub fn check_expected_revision_tx(
    conn: &Connection,
    table: &str,
    id: &str,
    expected: Option<i64>,
) -> AppResult<()> {
    let Some(expected) = expected else {
        return Ok(());
    };
    let current: i64 = conn
        .query_row(
            &format!("SELECT revision FROM {table} WHERE id = ?1"),
            rusqlite::params![id],
            |r| r.get(0),
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::Validation(format!("对象不存在: {}", id)))?;
    if current != expected {
        return Err(AppError::Conflict(format!(
            "版本冲突：期望 revision {expected}，当前 {current}（请重新读取后再提交）"
        )));
    }
    Ok(())
}

/// 修改项目根字段（名称/类型/描述/目标/日期/生命周期），并把兼容镜像列
/// （`planning_projects.name/description/target_date`）同步到该项目下的全部计划。
///
/// **只写项目根**：不同步写计划的执行状态/排序，也不推进计划 revision——
/// 两个聚合的版本令牌彼此独立（ADR-0011）。
///
/// 通用更新入口（REST / MCP / CLI / IPC / 组合用例）必须走本函数：
/// 没有 `expected_project_revision` 直接 `Validation`，不允许「不传就跳过检查」。
/// 调用方必须已处于事务中。
pub fn update_project_fields_tx(
    conn: &Connection,
    project_id: &str,
    patch: ProjectRootPatch,
) -> AppResult<()> {
    let Some(expected) = patch.expected_project_revision else {
        return Err(AppError::Validation(
            "缺少 expectedProjectRevision：项目根更新必须携带读取时获得的 revision".into(),
        ));
    };
    apply_project_root_fields_tx(conn, project_id, patch, Some(expected))
}

/// 内部实现：`expected` 为 None 只允许**明确区分的内部/领域方法**使用
/// （项目状态切换、工作空间编辑器的根路径保存、旧计划补链后的首次写入）。
/// 普通业务更新一律经 [`update_project_fields_tx`] 强制携带版本令牌。
pub fn apply_project_root_fields_tx(
    conn: &Connection,
    project_id: &str,
    patch: ProjectRootPatch,
    expected: Option<i64>,
) -> AppResult<()> {
    if patch.is_empty() {
        return Err(AppError::Validation("没有可更新的字段".into()));
    }
    let (
        current_name,
        current_kind,
        current_description,
        current_goal,
        current_target,
        current_status,
    ): (String, String, String, String, Option<String>, String) = conn
        .query_row(
            "SELECT name, kind, description, goal, target_date, status
             FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
    // 项目根 revision（v93）：同一事务内「读 → 比对 → 递增」，不匹配即 Conflict。
    check_expected_revision_tx(conn, "workspace_projects", project_id, expected)?;

    let name = match patch.name {
        Some(value) => clean_text(&value, "项目名称", MAX_NAME, false)?,
        None => current_name,
    };
    let kind = match patch.kind {
        Some(value) => clean_enum(&value, "项目类型", PROJECT_KINDS)?,
        None => current_kind,
    };
    let description = match patch.description {
        Some(value) => clean_text(&value, "项目描述", MAX_DESCRIPTION, true)?,
        None => current_description,
    };
    let goal = match patch.goal {
        Some(value) => clean_text(&value, "项目目标", MAX_GOAL, true)?,
        None => current_goal,
    };
    let target_date = match patch.target_date {
        Some(value) => clean_date(value, "目标日期")?,
        None => current_target,
    };
    let status = match patch.lifecycle_status {
        Some(value) => clean_enum(&value, "项目状态", WORKSPACE_PROJECT_STATUSES)?,
        None => current_status,
    };
    let now = now_iso();
    conn.execute(
        "UPDATE workspace_projects
         SET name = ?1, kind = ?2, description = ?3, goal = ?4, target_date = ?5,
             status = ?6, updated_at = ?7, revision = revision + 1
         WHERE id = ?8",
        params![
            name,
            kind,
            description,
            goal,
            target_date,
            status,
            now,
            project_id
        ],
    )?;
    // 计划容器上的同名字段只是兼容镜像，唯一事实来源是项目根。
    // 只同步镜像列，不推进计划 revision（计划聚合的版本令牌只随计划自身写入变化）。
    conn.execute(
        "UPDATE planning_projects
         SET name = ?1, description = ?2, target_date = ?3, updated_at = ?4
         WHERE workspace_project_id = ?5",
        params![name, description, target_date, now, project_id],
    )?;
    Ok(())
}

pub fn update_project(
    db: &Db,
    project_id: &str,
    patch: ProjectRootPatch,
) -> AppResult<ProjectSummary> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_transaction(|conn| {
        update_project_fields_tx(conn, &project_id, patch)?;
        load_summary(conn, &project_id)
    })
}

pub fn set_project_status(db: &Db, project_id: &str, status: &str) -> AppResult<ProjectSummary> {
    // 领域方法（归档/恢复）自带不变量，不要求调用方提供版本令牌；
    // 但它仍然是项目根写入，revision 照常 +1。
    db.with_transaction(|conn| {
        apply_project_root_fields_tx(
            conn,
            project_id,
            ProjectRootPatch {
                lifecycle_status: Some(status.to_string()),
                ..Default::default()
            },
            None,
        )?;
        load_summary(conn, project_id)
    })
}

/// 归档 / 恢复项目根。只改项目生命周期状态，不修改计划执行状态。
pub fn archive_project(db: &Db, project_id: &str, archived: bool) -> AppResult<ProjectSummary> {
    set_project_status(db, project_id, if archived { "archived" } else { "active" })
}

/// 统一删除内核：先删计划容器（级联阶段/功能/步骤/历史/协作数据），再删项目根
/// （级联项目域与工作空间域）。任务、知识库、Skill、MCP、共享能力一律只解除关联。
pub fn delete_project_tx(conn: &Connection, project_id: &str) -> AppResult<ProjectDeleteOutcome> {
    if !workspace_exists(conn, project_id)? {
        return Err(AppError::NotFound(format!(
            "工作空间项目不存在: {project_id}"
        )));
    }
    // Local-only recovery checkpoints are not covered by portable backups.
    // Protect the exact root inside the same transaction as its FK cascades.
    crate::commands::novel_delete_impact::ensure_no_pending_project_recovery_in_conn(
        conn, project_id,
    )?;
    let deleted_plans: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM planning_projects WHERE {OWNED_PLANS_WHERE}"),
        params![project_id],
        |r| r.get(0),
    )?;
    let unlinked_tasks: i64 = conn.query_row(
        "SELECT COUNT(*) FROM (
           SELECT task_id FROM workspace_task_links WHERE project_id = ?1
           UNION SELECT task_id FROM task_plan_links WHERE project_id = ?1
         )",
        params![project_id],
        |r| r.get(0),
    )?;
    let released_knowledge: i64 = conn.query_row(
        "SELECT COUNT(*) FROM knowledge_bases WHERE project_id = ?1 OR workspace_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    let released_skills: i64 = conn.query_row(
        "SELECT COUNT(*) FROM capability_skills WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;

    conn.execute(
        &format!("DELETE FROM planning_projects WHERE {OWNED_PLANS_WHERE}"),
        params![project_id],
    )?;
    // 项目删除后知识文档的项目关联会变成幽灵引用（knowledge_links.target_id 没有外键），
    // 必须显式清理；知识库本身由 project_id/workspace_id 的 ON DELETE SET NULL 保留，
    // 并在列表里显示为「未归属」，不会被误当成全局库。
    conn.execute(
        "DELETE FROM knowledge_links WHERE target_kind = 'project' AND target_id = ?1",
        params![project_id],
    )?;
    // 项目 Context 配置绝不级联删除用户数据：归属该项目的 Profile 保留原项目 id 并
    // 标记为孤儿（迁移 v100 的 BEFORE DELETE 触发器同语义兜底），既不会被静默当成
    // 全局上下文，也不会让用户配置凭空消失；重新绑定项目后即可再次装配。
    conn.execute(
        "UPDATE capability_contexts
            SET scope_kind='orphaned', orphan_project_id=?1, project_id=NULL
          WHERE project_id=?1",
        params![project_id],
    )?;
    conn.execute(
        "DELETE FROM workspace_projects WHERE id = ?1",
        params![project_id],
    )?;
    // 活跃项目已被删除：清掉指向不存在项目的键，避免下次打开落空。
    conn.execute(
        "DELETE FROM application_settings
         WHERE key = 'workspace_active_project' AND value = ?1",
        params![serde_json::to_string(project_id)?],
    )?;

    Ok(ProjectDeleteOutcome {
        deleted_plans,
        unlinked_tasks,
        released_knowledge,
        released_skills,
    })
}

pub fn delete_project(db: &Db, project_id: &str) -> AppResult<ProjectDeleteOutcome> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".into()));
    }
    db.with_transaction(|conn| delete_project_tx(conn, &project_id))
}
