use super::*;

/// 数据目录：与无头 CLI / stdio 子命令遵循同一隔离规则（`TASK_DOCK_DATA_DIR` 优先）。
pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("TASK_DOCK_DATA_DIR") {
        return PathBuf::from(dir);
    }
    std::env::var("APPDATA")
        .map(|a| PathBuf::from(a).join("com.taskdock.desktop"))
        .unwrap_or_else(|_| PathBuf::from("."))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDetail {
    /// 项目根 ID（canonical）。
    pub project_id: String,
    /// 本次返回的功能/里程碑所属计划（可能来自入参计划 ID）。
    pub plan_id: Option<String>,
    pub active_plan_id: Option<String>,
    /// 该项目的全部计划（含归档）。
    pub plans: Vec<crate::project_hub::service::ProjectPlanSummary>,
    pub summary: ProjectSummary,
    pub project: Value,
    pub milestones: Vec<PlanningMilestone>,
    pub features: Vec<PlanningFeature>,
    pub items: Vec<Value>,
    pub tasks: Vec<Value>,
    pub activity: Vec<PlanningActivity>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectStatus {
    pub project_id: String,
    pub plan_id: Option<String>,
    pub active_plan_id: Option<String>,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub progress_percent: i64,
    pub counts: Value,
    pub blocked: Vec<Value>,
    pub next_steps: Vec<String>,
    pub updated_at: String,
    pub revision: i64,
}

/// 统一项目摘要：`id` 恒为项目根，计划只作为 `activePlanId` 出现。
///
/// 旧的 `kind=planning|workspace` 不再返回：那是两个「伪实体」，同一项目会出现两行。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    /// 项目类型（general / novel / game / ai_comic / development）
    pub kind: String,
    pub status: String,
    /// 项目描述：事实源是 `workspace_projects.description` 列（PATCH /projects 可写），
    /// 不再混用工作空间「备注」（note）。
    pub description: String,
    /// 项目目标：事实源是 `workspace_projects.goal` 列（PATCH /projects 可写）。
    pub goal: String,
    pub root_path: String,
    pub root_exists: bool,
    pub active_plan_id: Option<String>,
    pub plan_count: i64,
    pub updated_at: String,
    pub revision: i64,
    pub feature_total: i64,
    pub feature_done: i64,
    pub task_total: i64,
    pub item_total: i64,
}

pub fn project_summary(db: &Db, project: &WorkspaceProject) -> AppResult<ProjectSummary> {
    // 项目根 revision 唯一事实源 = workspace_projects.revision（v93 列），
    // 与 REST PATCH /projects/{id} 的并发判定同一来源；计划 revision 只保护计划行。
    let (plan_count, feature_total, feature_done, active_plan_id, revision, description, goal) = db
        .with_read(|conn| {
            let row = conn.query_row(
                "SELECT
               (SELECT COUNT(*) FROM planning_projects WHERE workspace_project_id = ?1),
               (SELECT COUNT(*) FROM planning_features f
                  JOIN planning_projects p ON p.id = f.project_id
                 WHERE p.workspace_project_id = ?1),
               (SELECT COUNT(*) FROM planning_features f
                  JOIN planning_projects p ON p.id = f.project_id
                 WHERE p.workspace_project_id = ?1 AND f.status = 'completed'),
               (SELECT active_plan_id FROM workspace_projects WHERE id = ?1),
               (SELECT revision FROM workspace_projects WHERE id = ?1),
               (SELECT COALESCE(description, '') FROM workspace_projects WHERE id = ?1),
               (SELECT COALESCE(goal, '') FROM workspace_projects WHERE id = ?1)
             ",
                rusqlite::params![project.id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                },
            )?;
            Ok(row)
        })?;
    Ok(ProjectSummary {
        id: project.id.clone(),
        name: project.name.clone(),
        kind: project.kind.clone(),
        status: project.status.clone(),
        description,
        goal,
        root_path: project.root_path.clone(),
        root_exists: project.root_exists,
        active_plan_id,
        plan_count,
        updated_at: project.updated_at.clone(),
        revision,
        feature_total,
        feature_done,
        task_total: project.task_link_count,
        item_total: project.item_count,
    })
}

/// 项目列表：**每个项目根一行**，计划不再作为独立项目出现。
///
/// 授权过滤（统一模型）：全局 `projects.read`（readonly 或授权了全部项目）返回所有项目；
/// 只有项目级授权（能力 resource_id 或 `mcp_agent_grants`）的 Agent 只看到被授权的项目；
/// 什么授权都没有返回 FORBIDDEN。`total` 是过滤后的数量。
///
/// `kind` 参数保留兼容：`planning` / `workspace` 是旧调用方的伪类型，按「全部项目」处理；
/// 其他值按项目类型过滤（general / novel / ...）。
pub fn list_projects(
    db: &Db,
    principal: &Principal,
    kind: Option<&str>,
    q: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<ProjectSummary>, Page)> {
    let reads = perms::authorized_reads(db, principal)?;
    if reads.projects.is_empty() {
        return Err(perms::denial(Capability::ProjectsRead));
    }
    let keyword = q.map(|v| v.trim().to_lowercase()).filter(|v| !v.is_empty());
    let kind_filter = kind
        .map(str::trim)
        .filter(|v| !v.is_empty() && *v != "planning" && *v != "workspace");
    let mut out: Vec<ProjectSummary> = Vec::new();
    for project in workspace_project_list_impl(db, None)? {
        if !reads.projects.allows(&project.id) {
            continue;
        }
        let summary = project_summary(db, &project)?;
        if let Some(kind) = kind_filter {
            if summary.kind != kind {
                continue;
            }
        }
        if let Some(keyword) = &keyword {
            if !summary.name.to_lowercase().contains(keyword)
                && !summary.description.to_lowercase().contains(keyword)
            {
                continue;
            }
        }
        out.push(summary);
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(b.id.cmp(&a.id)));
    let total = out.len() as u32;
    let page = Page::new(limit, offset, total);
    let start = (offset as usize).min(out.len());
    let end = (start + limit as usize).min(out.len());
    Ok((out[start..end].to_vec(), page))
}

/// 解析合法项目根；旧计划缺项目根时在事务内补建（与 v78 迁移同一规则）。
pub fn resolve_or_repair_project(db: &Db, id: &str) -> AppResult<Option<(String, Option<String>)>> {
    let resolved =
        db.with_read(|conn| crate::project_hub::service::resolve_project_ref(conn, id))?;
    match resolved {
        Some(crate::project_hub::service::ProjectRef::Project(project_id)) => {
            Ok(Some((project_id.0, None)))
        }
        Some(crate::project_hub::service::ProjectRef::Plan {
            plan_id,
            project_id,
        }) => Ok(Some((project_id.0, Some(plan_id.0)))),
        None => {
            let repaired = db.with_transaction(|conn| {
                crate::project_hub::service::ensure_project_for_plan_tx(conn, id)
            });
            match repaired {
                Ok(project_id) => Ok(Some((project_id, Some(id.to_string())))),
                Err(AppError::Validation(_)) | Err(AppError::NotFound(_)) => Ok(None),
                Err(error) => Err(error),
            }
        }
    }
}

pub fn get_project(db: &Db, principal: &Principal, id: &str) -> AppResult<ProjectDetail> {
    let id = id.trim();
    if id.is_empty() {
        return Err(missing_arg("project_id"));
    }
    let (project_id, requested_plan) = resolve_or_repair_project(db, id)?
        .ok_or_else(|| AppError::NotFound(format!("项目不存在: {id}")))?;
    // 授权一律按项目根判定：计划 ID 只是入参兼容，不能成为跨项目授权的入口。
    perms::require(db, principal, Capability::ProjectsRead, &project_id)?;

    let project = workspace_project_get_impl(db, &project_id)?;
    let active_plan_id: Option<String> = db.with_read(|conn| {
        conn.query_row(
            "SELECT active_plan_id FROM workspace_projects WHERE id = ?1",
            rusqlite::params![project_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(AppError::from)
    })?;
    let plans =
        db.with_read(|conn| crate::project_hub::service::list_plan_summaries(conn, &project_id))?;
    let plan_id = requested_plan
        .or_else(|| {
            plans
                .iter()
                .find(|plan| plan.is_active && !plan.archived)
                .map(|plan| plan.id.clone())
        })
        .or_else(|| plans.first().map(|plan| plan.id.clone()));

    let (milestones, features, activity) = match plan_id.as_deref() {
        Some(plan_id) => {
            let milestones = list_milestones_impl(db, plan_id.to_string())?;
            let features = list_features_impl(db, plan_id.to_string())?;
            let activity =
                activity_page_impl(db, plan_id.to_string(), None, Some(20), Some(0))?.items;
            (milestones, features, activity)
        }
        None => (Vec::new(), Vec::new(), Vec::new()),
    };
    let links = workspace_task_link_list_impl(db, &project_id)?;
    let items = workspace_item_list_impl(db, &project_id)?;
    let mut project_value = serde_json::to_value(&project)?;
    if let Some(object) = project_value.as_object_mut() {
        object.insert("projectId".into(), json!(project_id));
        object.insert("activePlanId".into(), json!(active_plan_id));
        object.insert("planCount".into(), json!(plans.len()));
    }
    Ok(ProjectDetail {
        project_id: project_id.clone(),
        plan_id: plan_id.clone(),
        active_plan_id: active_plan_id.clone(),
        plans,
        summary: project_summary(db, &project)?,
        project: project_value,
        milestones,
        features,
        items: links
            .iter()
            .map(|l| json!({ "kind": "task_link", "task_id": l.task_id, "title": l.title }))
            .chain(
                items
                    .iter()
                    .map(|i| serde_json::to_value(i).unwrap_or(Value::Null)),
            )
            .collect(),
        tasks: links
            .iter()
            .map(|l| {
                json!({
                    "task_id": l.task_id,
                    "title": l.title,
                    "status": l.status,
                    "priority": l.priority,
                    "due_at": l.due_at,
                })
            })
            .collect(),
        activity,
    })
}

pub fn project_status(db: &Db, principal: &Principal, id: &str) -> AppResult<ProjectStatus> {
    let detail = get_project(db, principal, id)?;
    let mut blocked = Vec::new();
    let mut next_steps = Vec::new();
    let mut progress = 0i64;
    let mut by_status = std::collections::BTreeMap::<String, i64>::new();
    for feature in &detail.features {
        *by_status.entry(feature.status.clone()).or_insert(0) += 1;
        if feature.status == "blocked" {
            blocked.push(json!({ "feature_id": feature.id, "title": feature.title, "priority": feature.priority }));
        }
        if feature.status != "completed" && feature.status != "paused" {
            for step in &feature.steps {
                if !step.done {
                    next_steps.push(format!("{} / {}", feature.title, step.title));
                }
            }
        }
    }
    if !detail.features.is_empty() {
        let done = by_status.get("completed").copied().unwrap_or(0);
        progress = done * 100 / detail.features.len() as i64;
    }
    next_steps.truncate(20);
    Ok(ProjectStatus {
        project_id: detail.project_id.clone(),
        plan_id: detail.plan_id.clone(),
        active_plan_id: detail.active_plan_id.clone(),
        name: detail.summary.name.clone(),
        kind: detail.summary.kind.clone(),
        status: detail.summary.status.clone(),
        progress_percent: progress,
        counts: json!({
            "features": by_status,
            "milestones": detail.milestones.len(),
            "plans": detail.plans.len(),
            "tasks": detail.tasks.len(),
            "items": detail.summary.item_total,
        }),
        blocked,
        next_steps,
        updated_at: detail.summary.updated_at.clone(),
        revision: detail.summary.revision,
    })
}

#[derive(Serialize)]
pub struct ProjectCloseout {
    pub project_id: String,
    pub revision: i64,
    pub status: String,
    pub pending_tasks: i64,
    pub unfinished_features: i64,
    pub unaccepted_plans: i64,
    pub open_issues: i64,
    pub pending_handoffs: i64,
    pub ready: bool,
}

pub fn project_closeout_in_conn(
    conn: &rusqlite::Connection,
    principal: &Principal,
    project_ref: &str,
) -> AppResult<ProjectCloseout> {
    let (root, agent) = perms::project_task_scope(conn, principal, project_ref, false)?;
    if let Some(agent) = agent {
        // 汇总覆盖整个项目，不能把无权读取的记录当成零条。
        perms::require_agent_in_conn(conn, agent, Capability::TasksRead, "")?;
        perms::require_agent_in_conn(conn, agent, Capability::HandoffsRead, &root)?;
    }
    conn.query_row(
        "WITH project_plans AS (
             SELECT id FROM planning_projects WHERE workspace_project_id = ?1 AND archived = 0
         ), project_tasks AS (
             SELECT task_id FROM workspace_task_links WHERE project_id = ?1
             UNION
             SELECT task_id FROM task_plan_links WHERE project_id = ?1
         )
         SELECT p.revision, p.status,
             (SELECT COUNT(*) FROM tasks t JOIN project_tasks l ON l.task_id = t.id
              WHERE t.status <> 'completed'),
             (SELECT COUNT(*) FROM planning_features f JOIN project_plans pp ON pp.id = f.project_id
              WHERE f.status <> 'completed'),
             (SELECT COUNT(*) FROM collab_plans cp JOIN project_plans pp ON pp.id = cp.project_id
              WHERE cp.status NOT IN ('completed', 'archived')),
             (SELECT COUNT(*) FROM collab_issues i JOIN project_plans pp ON pp.id = i.project_id
              WHERE i.status NOT IN ('verified', 'closed', 'archived')
                AND (i.kind = 'bug' OR i.status <> 'resolved')),
             (SELECT COUNT(*) FROM agent_handoffs h
              WHERE h.status IN ('pending', 'accepted')
                AND (h.project_id = p.id OR (
                    h.project_kind = 'planning' AND h.project_id IN (
                        SELECT id FROM planning_projects WHERE workspace_project_id = p.id
                    )
                )))
         FROM workspace_projects p WHERE p.id = ?1",
        [&root],
        |row| {
            let pending_tasks = row.get(2)?;
            let unfinished_features = row.get(3)?;
            let unaccepted_plans = row.get(4)?;
            let open_issues = row.get(5)?;
            let pending_handoffs = row.get(6)?;
            Ok(ProjectCloseout {
                project_id: root.clone(),
                revision: row.get(0)?,
                status: row.get(1)?,
                pending_tasks,
                unfinished_features,
                unaccepted_plans,
                open_issues,
                pending_handoffs,
                ready: pending_tasks == 0
                    && unfinished_features == 0
                    && unaccepted_plans == 0
                    && open_issues == 0
                    && pending_handoffs == 0,
            })
        },
    )
    .map_err(AppError::from)
}

pub fn project_closeout(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
) -> AppResult<ProjectCloseout> {
    db.with_read(|conn| {
        let snapshot = conn.unchecked_transaction()?;
        project_closeout_in_conn(&snapshot, principal, project_ref)
    })
}

pub fn list_tasks(
    db: &Db,
    principal: &Principal,
    filter: TaskFilter,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<Task>, Page)> {
    perms::require(db, principal, Capability::TasksRead, "")?;
    let mut filter = filter;
    filter.limit = None;
    let all = list_tasks_inner(db, filter)?;
    let total = all.len() as u32;
    let page = Page::new(limit, offset, total);
    let start = (offset as usize).min(all.len());
    let end = (start + limit as usize).min(all.len());
    let mut items = all[start..end].to_vec();
    attach_task_revisions(db, &mut items)?;
    Ok((items, page))
}

pub fn fetch_task(db: &Db, principal: &Principal, id: &str) -> AppResult<Task> {
    perms::require(db, principal, Capability::TasksRead, id)?;
    let mut task = get_task(db, id)?;
    attach_task_revisions(db, std::slice::from_mut(&mut task))?;
    Ok(task)
}

pub fn list_project_tasks(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    filter: TaskFilter,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<Task>, Page)> {
    db.with_read(|conn| {
        let snapshot = conn.unchecked_transaction()?;
        let conn = &snapshot;
        let (root, actor) = perms::project_task_scope(conn, principal, project_ref, false)?;
        if let Some(actor) = actor {
            let granted: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM mcp_agent_capabilities
                 WHERE agent_row_id = ?1 AND capability = 'tasks.read')",
                [actor],
                |row| row.get(0),
            )?;
            if !granted {
                return Err(perms::denial(Capability::TasksRead));
            }
        }
        let (mut items, total) = crate::commands::tasks::list_project_tasks_in_conn(
            conn, &root, actor, filter, limit, offset,
        )?;
        for task in &mut items {
            let (counter, updated_at, _) = store::read_revision(conn, "task", &task.id)?;
            task.revision = Some(store::effective_revision(
                counter,
                &updated_at,
                &task.updated_at,
            ));
        }
        snapshot.commit()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

#[derive(Serialize)]
pub struct TaskProjectLink {
    pub project_id: String,
    pub task_id: String,
    pub linked: bool,
}

pub fn set_project_task_link_in_conn(
    conn: &rusqlite::Connection,
    principal: &Principal,
    project_ref: &str,
    task_id: &str,
    linked: bool,
) -> AppResult<TaskProjectLink> {
    let task_id = task_id.trim();
    if task_id.is_empty() {
        return Err(validation("任务 ID 不能为空"));
    }
    let root = perms::authorize_project_task_write(conn, principal, project_ref, task_id)?;
    let changed = if linked {
        // 复用本机工作空间已有的关联校验与幂等插入。
        crate::commands::project_workspace::workspace_task_link_add_tx(conn, &root, task_id)?;
        conn.changes()
    } else {
        get_task_in_conn(conn, task_id)?;
        conn.execute(
            "DELETE FROM workspace_task_links WHERE project_id = ?1 AND task_id = ?2",
            rusqlite::params![root, task_id],
        )? as u64
    };
    if changed != 0 {
        store::write_activity(
            conn,
            &store::ActivityEntry {
                principal,
                action: if linked { "task.link" } else { "task.unlink" },
                resource_kind: "task",
                resource_id: task_id,
                project_id: &root,
                request_id: "",
                success: true,
                error_code: "",
                detail: "修改项目任务关联",
                revision: None,
                duration_ms: 0,
            },
        )?;
    }
    Ok(TaskProjectLink {
        project_id: root,
        task_id: task_id.to_string(),
        linked,
    })
}

pub fn set_project_task_link(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    task_id: &str,
    linked: bool,
    guard: &dyn store::WriteGuard,
) -> AppResult<TaskProjectLink> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let result = set_project_task_link_in_conn(conn, principal, project_ref, task_id, linked)?;
        guard.record_operation(conn, "task_link", &result.task_id)?;
        guard.complete(conn)?;
        Ok(result)
    })
}

/// 给任务补上 Agent 入口需要的有效 revision（不改变桌面端既有 Task 契约）。
pub fn task_revision(db: &Db, task: &Task) -> AppResult<i64> {
    db.with_read(|conn| {
        let (counter, counter_at, _) = store::read_revision(conn, "task", &task.id)?;
        Ok(store::effective_revision(
            counter,
            &counter_at,
            &task.updated_at,
        ))
    })
}

pub fn attach_task_revisions(db: &Db, tasks: &mut [Task]) -> AppResult<()> {
    if tasks.is_empty() {
        return Ok(());
    }
    db.with_read(|conn| {
        for task in tasks.iter_mut() {
            let (counter, counter_at, _) = store::read_revision(conn, "task", &task.id)?;
            task.revision = Some(store::effective_revision(
                counter,
                &counter_at,
                &task.updated_at,
            ));
        }
        Ok(())
    })
}

/// 任务的当前版本（计数器 + 业务 `updated_at` 双校验）。
pub fn task_version(db: &Db, id: &str) -> AppResult<(i64, String)> {
    db.with_read(|conn| {
        let task = get_task_in_conn(conn, id)?;
        let (counter, counter_at, _) = store::read_revision(conn, "task", id)?;
        let revision = store::effective_revision(counter, &counter_at, &task.updated_at);
        Ok((revision, task.updated_at))
    })
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct TaskCreateInput {
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub priority: Option<u8>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub remind_at: Option<String>,
    #[serde(default)]
    pub advance_minutes: Option<i64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct TaskPatch {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub priority: Option<u8>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub clear_due_at: bool,
    #[serde(default)]
    pub remind_at: Option<String>,
    #[serde(default)]
    pub clear_remind_at: bool,
    #[serde(default)]
    pub advance_minutes: Option<i64>,
}

pub fn validate_task_input(title: &str, tags: &Option<Vec<String>>) -> AppResult<()> {
    if title.trim().is_empty() {
        return Err(validation("任务标题不能为空"));
    }
    store::check_text("title", title, 200)?;
    if let Some(tags) = tags {
        let owned = tags.clone();
        store::check_items("tags", &owned)?;
    }
    Ok(())
}

pub fn create_task(db: &Db, principal: &Principal, input: TaskCreateInput) -> AppResult<Task> {
    create_task_guarded(db, principal, input, &store::NoGuard, "")
}

/// 带**事务内守卫**的创建（v82 文件导入用）。
///
/// `guard.check(conn)` 与业务写入、`guard.complete(conn)` 位于**同一个写事务**内：
/// 校验不通过 → 整个事务回滚，业务数据零写入；租约与业务数据同时提交。
///
/// `project_id` 非空时，任务与项目关联也在同一事务内落库，
/// 避免「任务已建、关联失败」造成重试时重复建任务。
pub fn create_task_guarded(
    db: &Db,
    principal: &Principal,
    input: TaskCreateInput,
    guard: &dyn store::WriteGuard,
    project_id: &str,
) -> AppResult<Task> {
    perms::require(db, principal, Capability::TasksWrite, "")?;
    validate_task_input(&input.title, &input.tags)?;
    let task_input = TaskInput {
        title: input.title,
        description: input.description,
        priority: input.priority,
        category: input.category,
        tags: input.tags,
        due_at: input.due_at.map(Some),
        remind_at: input.remind_at.map(Some),
        advance_minutes: input.advance_minutes,
        recurrence: None,
    };
    let project_id = project_id.trim().to_string();
    let (mut task, revision, project_id) = db.with_transaction(|conn| {
        guard.check(conn)?;
        let project_id = if !project_id.is_empty() && principal.import.is_none() {
            perms::authorize_project_task_write(conn, principal, &project_id, "")?
        } else {
            project_id
        };
        let id = create_task_tx(conn, task_input)?;
        if !project_id.is_empty() {
            crate::commands::project_workspace::workspace_task_link_add_tx(conn, &project_id, &id)?;
        }
        let task = get_task_in_conn(conn, &id)?;
        let revision = store::bump_revision(conn, "task", &id, principal, &task.updated_at, "")?;
        guard.record_operation(conn, "task", &id)?;
        guard.complete(conn)?;
        Ok((task, revision, project_id))
    })?;
    task.revision = Some(revision);
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "task.create",
            resource_kind: "task",
            resource_id: &task.id,
            project_id: &project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: "创建任务",
            revision: Some(revision),
            duration_ms: 0,
        },
    );
    Ok(task)
}

/// 局部更新：未给字段保持原值（复用既有 `update_task_in_conn` 的三态语义）。
pub fn update_task(
    db: &Db,
    principal: &Principal,
    id: &str,
    patch: TaskPatch,
    base_revision: Option<i64>,
) -> AppResult<Task> {
    update_task_guarded(db, principal, id, patch, base_revision, &store::NoGuard)
}

/// 带**事务内守卫**的局部更新（v82 文件导入用）。
///
/// 守卫与业务写入同事务：租约失效时更新整体回滚，不会产生「版本已推进但业务未改」。
pub fn update_task_guarded(
    db: &Db,
    principal: &Principal,
    id: &str,
    patch: TaskPatch,
    base_revision: Option<i64>,
    guard: &dyn store::WriteGuard,
) -> AppResult<Task> {
    perms::require(db, principal, Capability::TasksWrite, id)?;
    let (mut task, revision, prior) = db.with_transaction(|conn| {
        guard.check(conn)?;
        let existing = get_task_in_conn(conn, id)?;
        let (counter, counter_at, _) = store::read_revision(conn, "task", id)?;
        let effective = store::effective_revision(counter, &counter_at, &existing.updated_at);
        if let Some(base) = base_revision {
            if base != effective {
                return Err(AppError::Conflict(format!(
                    "任务版本已变化（当前 revision={effective}，updated_at={}，提交 base_revision={base}）",
                    existing.updated_at
                )));
            }
        }
        let title = patch.title.clone().unwrap_or_else(|| existing.title.clone());
        validate_task_input(&title, &patch.tags)?;
        let due_at = if patch.clear_due_at {
            Some(None)
        } else {
            patch.due_at.clone().map(Some)
        };
        let remind_at = if patch.clear_remind_at {
            Some(None)
        } else {
            patch.remind_at.clone().map(Some)
        };
        let input = TaskInput {
            title,
            description: patch
                .description
                .clone()
                .unwrap_or_else(|| existing.description.clone()),
            priority: patch.priority.or(Some(existing.priority)),
            category: patch.category.clone().or(Some(existing.category.clone())),
            tags: patch.tags.clone().or(Some(existing.tags.clone())),
            due_at,
            remind_at,
            advance_minutes: patch.advance_minutes.or(Some(existing.advance_minutes)),
            recurrence: None,
        };
        let task = update_task_in_conn(conn, id, input)?;
        let revision =
            store::bump_revision(conn, "task", id, principal, &task.updated_at, "")?;
        guard.record_operation(conn, "task", id)?;
        guard.complete(conn)?;
        Ok((task, revision, existing.updated_at))
    })?;
    let _ = prior;
    task.revision = Some(revision);
    let project_id = task_project_id(db, id);
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "task.update",
            resource_kind: "task",
            resource_id: id,
            project_id: &project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: "更新任务",
            revision: Some(revision),
            duration_ms: 0,
        },
    );
    Ok(task)
}

/// 完成任务：**完成语义**，绝不触发「重新打开」。
///
/// 普通入口与文件导入入口共用 [`complete_task_guarded`]：状态切换、提醒、
/// 重复任务期次推进、版本推进与守卫全部落在**同一个写事务**里。已完成任务
/// 再次调用是幂等终态（不写库、不推进 revision）。
pub fn complete_task(
    db: &Db,
    principal: &Principal,
    id: &str,
    base_revision: Option<i64>,
) -> AppResult<Task> {
    complete_task_guarded(db, principal, id, base_revision, &store::NoGuard)
}
