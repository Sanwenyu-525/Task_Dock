use super::*;

/// 带**事务内守卫**的完成任务（v82 文件导入 / REST 幂等共用）。
///
/// 语义固定为 `pending → completed`（重复任务为「消耗当前期次并推进」）：
/// - 已完成任务：幂等返回当前状态，不再写库；
/// - 其它状态（cancelled 等）：`CONFLICT`，不得被静默改成 completed；
/// - revision 校验、业务写入、版本推进、守卫收尾同事务提交，
///   任一步失败整体回滚，不会出现「状态变了但 revision 未变」。
pub fn complete_task_guarded(
    db: &Db,
    principal: &Principal,
    id: &str,
    base_revision: Option<i64>,
    guard: &dyn store::WriteGuard,
) -> AppResult<Task> {
    perms::require(db, principal, Capability::TasksWrite, id)?;
    let now = crate::agents::now_iso();
    let (mut task, next) = db.with_transaction(|conn| {
        guard.check(conn)?;
        let task = get_task_in_conn(conn, id)?;
        let (counter, counter_at, _) = store::read_revision(conn, "task", id)?;
        let effective = store::effective_revision(counter, &counter_at, &task.updated_at);
        if let Some(base) = base_revision {
            if base != effective {
                return Err(AppError::Conflict(format!(
                    "任务版本已变化（当前 revision={effective}，updated_at={}，提交 base_revision={base}）",
                    task.updated_at
                )));
            }
        }
        if task.status == "completed" {
            // 幂等终态：业务不写、版本不推进，只回传当前状态。
            return Ok((task, effective));
        }
        if task.status != "pending" {
            return Err(AppError::Conflict(format!(
                "任务当前状态为 {}，无法完成",
                task.status
            )));
        }
        let updated = if task.recurrence.is_some() {
            // 重复任务：完成即消耗当前期次并推进（期次 CAS 保证不重复推进）。
            let outcome =
                crate::scheduler::advance_recurrence_tx(conn, id, task.due_at.as_deref(), &chrono::Utc::now())?;
            match &outcome {
                crate::scheduler::AdvanceOutcome::Advanced { from_due, .. } => {
                    crate::task_analytics::record_completion(
                        conn,
                        id,
                        &now,
                        from_due.as_deref(),
                        &task.category,
                        task.priority as i64,
                        "recurring",
                    )?;
                    get_task_in_conn(conn, id)?
                }
                // 并发完成同一期：期次已被推进，本次不重复记录完成事件。
                crate::scheduler::AdvanceOutcome::Conflict => {
                    return Err(AppError::Conflict(
                        "重复任务期次已被其他请求推进，请刷新后重试".into(),
                    ))
                }
                // 规则结束 / 无规则：按普通任务完成处理。
                crate::scheduler::AdvanceOutcome::Exhausted
                | crate::scheduler::AdvanceOutcome::NoRule => {
                    mark_task_completed(conn, id, &task, &now)?
                }
            }
        } else {
            mark_task_completed(conn, id, &task, &now)?
        };
        let revision = store::bump_revision(conn, "task", id, principal, &updated.updated_at, "")?;
        guard.record_operation(conn, "task", id)?;
        guard.complete(conn)?;
        Ok((updated, revision))
    })?;
    let project_id = task_project_id(db, id);
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "task.complete",
            resource_kind: "task",
            resource_id: id,
            project_id: &project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: if task.status == "completed" {
                "任务已完成"
            } else {
                "重复任务期次已完成并推进"
            },
            revision: Some(next),
            duration_ms: 0,
        },
    );
    task.revision = Some(next);
    Ok(task)
}

/// 普通任务完成：条件更新 + 提醒关闭 + 完成统计，全部在调用方事务内。
pub fn mark_task_completed(
    conn: &rusqlite::Connection,
    id: &str,
    task: &Task,
    now: &str,
) -> AppResult<Task> {
    let changed = conn.execute(
        "UPDATE tasks SET status='completed', completed_at=?1, updated_at=?1
         WHERE id=?2 AND status='pending' AND updated_at=?3",
        rusqlite::params![now, id, task.updated_at],
    )?;
    if changed != 1 {
        return Err(AppError::Conflict("任务已发生变化，请刷新后重试".into()));
    }
    conn.execute(
        "UPDATE task_reminders SET fired=1, fired_at=?1 WHERE task_id=?2 AND fired=0",
        rusqlite::params![now, id],
    )?;
    crate::task_analytics::record_completion(
        conn,
        id,
        now,
        task.due_at.as_deref(),
        &task.category,
        task.priority as i64,
        "once",
    )?;
    get_task_in_conn(conn, id)
}

/// 任务真实归属项目（活动日志与权限过滤共用）；无关联返回空串。
pub fn task_project_id(db: &Db, task_id: &str) -> String {
    db.with_read(|conn| perms::task_project(conn, task_id))
        .ok()
        .flatten()
        .unwrap_or_default()
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanView {
    /// 计划 ID（`planning_projects.id`）。
    pub id: String,
    /// 所属项目根 ID（`workspace_projects.id`）——授权与上下文一律用它。
    pub project_id: String,
    pub name: String,
    pub status: String,
    pub is_active: bool,
    pub archived: bool,
    pub target_date: Option<String>,
    pub revision: i64,
    pub updated_at: String,
    pub milestones: Vec<PlanningMilestone>,
    pub features: Vec<PlanningFeature>,
    pub activity: Vec<PlanningActivity>,
    pub progress_percent: i64,
}

pub fn plan_view_from_plan(
    db: &Db,
    summary: crate::project_hub::service::ProjectPlanSummary,
    with_activity: bool,
) -> AppResult<PlanView> {
    let milestones = list_milestones_impl(db, summary.id.clone())?;
    let features = list_features_impl(db, summary.id.clone())?;
    let activity = if with_activity {
        activity_page_impl(db, summary.id.clone(), None, Some(30), Some(0))?.items
    } else {
        Vec::new()
    };
    let progress = if features.is_empty() {
        0
    } else {
        let done = features.iter().filter(|f| f.status == "completed").count() as i64;
        done * 100 / features.len() as i64
    };
    Ok(PlanView {
        id: summary.id,
        project_id: summary.project_id,
        name: summary.name,
        status: summary.status,
        is_active: summary.is_active,
        archived: summary.archived,
        target_date: summary.target_date,
        revision: summary.revision,
        updated_at: summary.updated_at,
        milestones,
        features,
        activity,
        progress_percent: progress,
    })
}

pub fn plan_view_from_legacy_project(
    db: &Db,
    project: PlanningProject,
    with_activity: bool,
) -> AppResult<PlanView> {
    let project_id =
        db.with_read(|conn| crate::project_hub::service::resolve_project_root(conn, &project.id))?;
    let summary = crate::project_hub::service::ProjectPlanSummary {
        id: project.id,
        project_id: project_id.unwrap_or_default(),
        name: project.name,
        description: project.description,
        status: project.status,
        target_date: project.target_date,
        is_active: true,
        archived: false,
        revision: project.revision,
        created_at: project.created_at,
        updated_at: project.updated_at,
    };
    plan_view_from_plan(db, summary, with_activity)
}

/// 计划列表（独立于项目列表）。`projectId` 可传项目根或计划 ID 过滤。
pub fn list_plans(
    db: &Db,
    principal: &Principal,
    project_id: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<PlanView>, Page)> {
    let filter_root = match project_id.map(str::trim).filter(|v| !v.is_empty()) {
        Some(id) => Some(
            db.with_read(|conn| crate::project_hub::service::resolve_project_root(conn, id))?
                .ok_or_else(|| AppError::NotFound(format!("项目不存在: {id}")))?,
        ),
        None => None,
    };
    perms::require(
        db,
        principal,
        Capability::PlansRead,
        filter_root.as_deref().unwrap_or(""),
    )?;
    let mut plans = Vec::new();
    match filter_root {
        Some(root) => {
            let summaries =
                db.with_read(|conn| crate::project_hub::service::list_plan_summaries(conn, &root))?;
            for summary in summaries {
                plans.push(plan_view_from_plan(db, summary, false)?);
            }
        }
        None => {
            for project in list_projects_impl(db, Some(true))? {
                plans.push(plan_view_from_legacy_project(db, project, false)?);
            }
        }
    }
    let total = plans.len() as u32;
    let page = Page::new(limit, offset, total);
    let start = (offset as usize).min(plans.len());
    let end = (start + limit as usize).min(plans.len());
    Ok((plans[start..end].to_vec(), page))
}

/// 当前计划：优先 `in_progress`，其次 `planning`；都没有则返回 None（不猜）。
pub fn current_plan(db: &Db, principal: &Principal) -> AppResult<Option<PlanView>> {
    perms::require(db, principal, Capability::PlansRead, "")?;
    let plans = db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT p.id FROM planning_projects p
             WHERE p.archived = 0
             ORDER BY CASE p.status WHEN 'in_progress' THEN 0 WHEN 'planning' THEN 1 ELSE 2 END,
                      p.updated_at DESC
             LIMIT 1",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })?;
    match plans.first() {
        Some(plan_id) => {
            let summary =
                db.with_read(|conn| crate::project_hub::service::load_plan_summary(conn, plan_id))?;
            Ok(Some(plan_view_from_plan(db, summary, true)?))
        }
        None => Ok(None),
    }
}

/// 计划详情：**入参严格是计划 ID**（`planning_projects.id`）。
///
/// 项目根 ID 不再自动解析成 active 计划：同一路径的 GET/PATCH 必须同义，
/// 否则 `/plans/{id}` 的 id 在读写两侧含义不同。项目根 → active 计划请用
/// [`current_plan`]（`GET /api/v1/plans/current`）或 `get_project`（含 activePlanId）。
pub fn get_plan(db: &Db, principal: &Principal, id: &str) -> AppResult<PlanView> {
    let (root, plan_hint) = match db
        .with_read(|conn| crate::project_hub::service::resolve_project_ref(conn, id))?
    {
        Some(crate::project_hub::service::ProjectRef::Project(_)) => {
            return Err(AppError::Validation(format!(
                "{id} 是项目根 ID，不是计划；请使用 GET /api/v1/projects/{id} 读取项目根，或 GET /api/v1/plans/current 读取当前计划"
            )));
        }
        Some(crate::project_hub::service::ProjectRef::Plan {
            plan_id,
            project_id,
        }) => (project_id.0, Some(plan_id.0)),
        None => return Err(AppError::NotFound(format!("计划不存在: {id}"))),
    };
    perms::require(db, principal, Capability::PlansRead, &root)?;
    let plan_id = plan_hint.ok_or_else(|| AppError::NotFound(format!("计划不存在: {id}")))?;
    let summary =
        db.with_read(|conn| crate::project_hub::service::load_plan_summary(conn, &plan_id))?;
    plan_view_from_plan(db, summary, true)
}

#[derive(Clone, Debug, Serialize)]
pub struct KnowledgeBaseInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub document_count: i64,
    pub updated_at: String,
}

pub fn list_knowledge_bases(db: &Db, principal: &Principal) -> AppResult<Vec<KnowledgeBaseInfo>> {
    perms::require(db, principal, Capability::KnowledgeRead, "")?;
    let bases = kb::list_bases_impl(db, None, None)?;
    Ok(bases
        .into_iter()
        .map(|b| KnowledgeBaseInfo {
            id: b.id,
            name: b.name,
            description: b.description,
            kind: b.kind,
            document_count: b.doc_count,
            updated_at: b.updated_at,
        })
        .collect())
}

#[derive(Clone, Debug, Serialize)]
pub struct KnowledgeHit {
    pub doc_id: String,
    pub kb_id: String,
    pub kb_name: String,
    pub title: String,
    pub source_kind: String,
    pub snippet: String,
    pub rank: u8,
    pub updated_at: String,
}

/// 决策列表（授权过滤）。
pub fn list_decisions_authorized(
    db: &Db,
    principal: &Principal,
    project: Option<&str>,
    status: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<store::Decision>, Page)> {
    let limit = limit.clamp(1, 200);
    if let Some(pid) = project.map(str::trim).filter(|v| !v.is_empty()) {
        // 过滤入参兼容计划 ID：解析到项目根后按根判定与查询。
        let root = db
            .with_read(|conn| perms::resolve_project_root(conn, pid))?
            .ok_or_else(|| AppError::NotFound(format!("项目不存在: {pid}")))?;
        // 精确项目读取：能力必须覆盖该项目；未授权直接 FORBIDDEN。
        perms::require(db, principal, Capability::DecisionsRead, &root)?;
        return store::list_decisions(db, Some(&root), status, limit, offset);
    }
    let reads = perms::authorized_reads(db, principal)?;
    if reads.decisions.global {
        return store::list_decisions(db, None, status, limit, offset);
    }
    if reads.decisions.ids.is_empty() {
        return Err(perms::denial(Capability::DecisionsRead));
    }
    let projects: Vec<String> = reads.decisions.ids.iter().cloned().collect();
    store::list_decisions_in_projects(db, &projects, false, status, limit, offset)
}

/// 决策详情（授权过滤）：真实项目归属决定可见性。
pub fn get_decision_authorized(
    db: &Db,
    principal: &Principal,
    id: &str,
) -> AppResult<store::Decision> {
    let decision = store::get_decision(db, id)?;
    let project = decision.project_id.trim();
    if project.is_empty() {
        // 无项目决策只对全局 decisions.read 可见。
        perms::require(db, principal, Capability::DecisionsRead, "")?;
        return Ok(decision);
    }
    // 历史行可能以计划 ID 归属：解析到项目根再判定；解析不出（悬空旧数据）
    // 按无授权处理，不静默放行。
    let scope = db
        .with_read(|conn| perms::resolve_project_root(conn, project))?
        .unwrap_or_default();
    perms::require(db, principal, Capability::DecisionsRead, &scope)?;
    Ok(decision)
}

/// 活动记录（授权过滤）。没有项目范围的活动（`rest.failed` 等）只对本机
/// 身份或对应能力的全局授权可见。
pub fn list_activity_authorized(
    db: &Db,
    principal: &Principal,
    query: &store::ActivityQuery,
) -> AppResult<(Vec<store::ActivityRecord>, Page)> {
    let reads = perms::authorized_reads(db, principal)?;
    if matches!(
        principal.identity,
        crate::agent_access::Identity::LocalHuman | crate::agent_access::Identity::SystemInternal
    ) {
        return store::list_activity_scoped(db, query, None);
    }
    if reads.is_empty() {
        return Err(crate::agent_access::forbidden(
            "没有任何可读取的资源，活动记录不可见",
        ));
    }
    // 项目全局读：活动本质是项目内元数据，可直接放开。
    if reads.projects.global {
        return store::list_activity_scoped(db, query, None);
    }
    let mut scope = store::ActivityScope {
        projects: reads.projects.ids.iter().cloned().collect(),
        tasks: reads.tasks.ids.iter().cloned().collect(),
        knowledge: reads.knowledge.ids.iter().cloned().collect(),
        decisions: reads.decisions.ids.iter().cloned().collect(),
        handoffs: reads.handoffs.ids.iter().cloned().collect(),
        plans: reads.plans.ids.iter().cloned().collect(),
        global_kinds: Vec::new(),
    };
    if reads.tasks.global {
        scope.global_kinds.push("task".into());
    }
    if reads.knowledge.global {
        scope.global_kinds.push("knowledge".into());
    }
    if reads.decisions.global {
        scope.global_kinds.push("decision".into());
    }
    if reads.handoffs.global {
        scope.global_kinds.push("handoff".into());
        scope.global_kinds.push("report".into());
    }
    if reads.plans.global {
        scope.global_kinds.push("plan".into());
    }
    if scope.hides_everything() {
        return Err(crate::agent_access::forbidden(
            "没有任何可读取的资源，活动记录不可见",
        ));
    }
    store::list_activity_scoped(db, query, Some(&scope))
}

/// 授权后的知识库 ID 集合：`None` = 全局授权。
pub fn authorized_knowledge_base_ids(
    db: &Db,
    principal: &Principal,
) -> AppResult<Option<Vec<String>>> {
    let reads = perms::authorized_reads(db, principal)?;
    if reads.knowledge.global {
        return Ok(None);
    }
    if reads.knowledge.ids.is_empty() {
        return Err(perms::denial(Capability::KnowledgeRead));
    }
    let ids: Vec<String> = reads.knowledge.ids.iter().cloned().collect();
    let n = ids.len();
    let block = |start: usize| {
        (start..start + n)
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",")
    };
    let (ph_id, ph_project, ph_workspace) = (block(1), block(n + 1), block(2 * n + 1));
    let allowed = db.with_read(|conn| {
        let mut stmt = conn.prepare(&format!(
            "SELECT id FROM knowledge_bases
             WHERE id IN ({ph_id})
                OR (project_id IS NOT NULL AND project_id <> '' AND project_id IN ({ph_project}))
                OR (workspace_id IS NOT NULL AND workspace_id <> '' AND workspace_id IN ({ph_workspace}))"
        ))?;
        let mut params: Vec<rusqlite::types::Value> = Vec::new();
        for _ in 0..3 {
            params.extend(ids.iter().map(|v| rusqlite::types::Value::Text(v.clone())));
        }
        let rows = stmt.query_map(rusqlite::params_from_iter(params.iter()), |r| {
            r.get::<_, String>(0)
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok::<_, AppError>(out)
    })?;
    Ok(Some(allowed))
}

/// 知识索引（不含正文）授权过滤：权限判定先于数据导出。
pub fn knowledge_index_authorized(db: &Db, principal: &Principal) -> AppResult<Value> {
    let allowed = authorized_knowledge_base_ids(db, principal)?;
    let Some(allowed) = allowed else {
        return crate::agent_access::projection::export_knowledge_snapshot(db);
    };
    let allowed: std::collections::HashSet<String> = allowed.into_iter().collect();
    let snapshot = crate::agent_access::projection::export_knowledge_snapshot(db)?;
    let mut bases = Vec::new();
    if let Some(items) = snapshot.get("bases").and_then(Value::as_array) {
        for base in items {
            let id = base.get("id").and_then(Value::as_str).unwrap_or("");
            if allowed.contains(id) {
                bases.push(base.clone());
            }
        }
    }
    let mut docs = Vec::new();
    if let Some(items) = snapshot.get("documents").and_then(Value::as_array) {
        for doc in items {
            let kb_id = doc.get("kb_id").and_then(Value::as_str).unwrap_or("");
            if allowed.contains(kb_id) {
                docs.push(doc.clone());
            }
        }
    }
    Ok(json!({ "bases": bases, "documents": docs }))
}

pub fn search_knowledge(
    db: &Db,
    principal: &Principal,
    query: &str,
    kb_ids: &[String],
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<KnowledgeHit>, Page)> {
    let allowed = authorized_knowledge_base_ids(db, principal)?;
    let scoped: Vec<String> = if kb_ids.is_empty() {
        match &allowed {
            None => Vec::new(),
            Some(ids) => {
                if ids.is_empty() {
                    return Ok((Vec::new(), Page::new(limit, offset, 0)));
                }
                ids.clone()
            }
        }
    } else {
        for kb_id in kb_ids {
            let id = kb_id.trim();
            if id.is_empty() {
                continue;
            }
            if let Some(allowed) = &allowed {
                if !allowed.iter().any(|v| v == id) {
                    return Err(perms::denial(Capability::KnowledgeRead));
                }
            }
            let exists = db.with_read(|conn| {
                let n: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM knowledge_bases WHERE id = ?1",
                    rusqlite::params![id],
                    |r| r.get(0),
                )?;
                Ok::<_, AppError>(n > 0)
            })?;
            if !exists {
                return Err(AppError::NotFound(format!("知识库不存在: {id}")));
            }
        }
        kb_ids.to_vec()
    };
    let page = kb::search_impl(db, query, &scoped, None, None, limit, offset)?;
    let hits = page
        .hits
        .into_iter()
        .map(|h| KnowledgeHit {
            doc_id: h.doc_id,
            kb_id: h.kb_id,
            kb_name: h.kb_name,
            title: h.title,
            source_kind: h.source_kind,
            snippet: h.snippet,
            rank: h.rank,
            updated_at: h.updated_at,
        })
        .collect();
    Ok((hits, Page::new(limit, offset, page.total.max(0) as u32)))
}

#[derive(Clone, Debug, Serialize)]
pub struct KnowledgeDoc {
    pub id: String,
    pub kb_id: String,
    pub title: String,
    pub source_kind: String,
    pub source_mode: String,
    pub status: String,
    pub chunk_count: i64,
    pub revision: i64,
    pub content: String,
    pub truncated: bool,
    pub created_at: String,
    pub updated_at: String,
}

pub fn doc_out(db: &Db, detail: kb::KnowledgeDocumentDetail) -> AppResult<KnowledgeDoc> {
    let doc = detail.document;
    let (counter, counter_at, _) =
        db.with_read(|conn| store::read_revision(conn, "knowledge", &doc.id))?;
    let revision = store::effective_revision(counter, &counter_at, &doc.updated_at);
    Ok(KnowledgeDoc {
        id: doc.id,
        kb_id: doc.kb_id,
        title: doc.title,
        source_kind: doc.source_kind,
        source_mode: doc.source_mode,
        status: doc.status,
        chunk_count: doc.chunk_count,
        revision,
        content: detail.content,
        truncated: detail.truncated,
        created_at: doc.created_at,
        updated_at: doc.updated_at,
    })
}

pub fn get_knowledge(db: &Db, principal: &Principal, id: &str) -> AppResult<KnowledgeDoc> {
    // 先读文档取真实知识库归属，再按知识库授权判定（资源级，不是前端过滤）。
    let detail = kb::get_document_impl(db, id, None)?;
    let kb_id = detail.document.kb_id.clone();
    match authorized_knowledge_base_ids(db, principal)? {
        None => {}
        Some(allowed) => {
            if !allowed.iter().any(|v| v == &kb_id) {
                return Err(perms::denial(Capability::KnowledgeRead));
            }
        }
    }
    doc_out(db, detail)
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct KnowledgeCreateInput {
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub kb_id: Option<String>,
    #[serde(default)]
    pub kb_name: Option<String>,
}

pub fn resolve_kb(db: &Db, kb_id: Option<&str>, kb_name: Option<&str>) -> AppResult<String> {
    if let Some(id) = kb_id.map(str::trim).filter(|v| !v.is_empty()) {
        db.with_read(|conn| {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM knowledge_bases WHERE id = ?1)",
                rusqlite::params![id],
                |r| r.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!("知识库不存在: {id}")));
            }
            Ok(())
        })?;
        return Ok(id.to_string());
    }
    let name = kb_name
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(AGENT_INBOX_BASE);
    db.with_read(|conn| {
        let found: Option<String> = conn
            .query_row(
                "SELECT id FROM knowledge_bases WHERE name = ?1 ORDER BY created_at LIMIT 1",
                rusqlite::params![name],
                |r| r.get(0),
            )
            .ok();
        Ok(found)
    })?
    .map_or_else(
        || {
            let base = kb::create_base_impl(
                db,
                kb::KnowledgeBaseInput {
                    name: name.to_string(),
                    description: "由 Agent 写入的知识（默认落点）".into(),
                    kind: "personal".into(),
                    project_id: None,
                    workspace_id: None,
                },
            )?;
            Ok(base.id)
        },
        Ok,
    )
}

pub fn create_knowledge(
    db: &Db,
    principal: &Principal,
    input: KnowledgeCreateInput,
) -> AppResult<KnowledgeDoc> {
    create_knowledge_guarded(db, principal, input, &store::NoGuard)
}

/// 带**事务内守卫**的知识写入（v82 文件导入用）。
///
/// 知识文档写入与导入租约校验落在同一个写事务内：租约失效时文档写入整体回滚，
/// 不会留下「文档已存在但租约未完成」的重复导入窗口。
pub fn create_knowledge_guarded(
    db: &Db,
    principal: &Principal,
    input: KnowledgeCreateInput,
    guard: &dyn store::WriteGuard,
) -> AppResult<KnowledgeDoc> {
    perms::require(db, principal, Capability::KnowledgeWrite, "")?;
    store::check_text("title", &input.title, 200)?;
    let kb_id = resolve_kb(db, input.kb_id.as_deref(), input.kb_name.as_deref())?;
    let title = input.title.clone();
    let content = input.content.clone();
    let (report, doc_id, created_revision) = db.with_transaction(|conn| {
        guard.check(conn)?;
        let (report, doc_id) = kb::create_text_impl_in_conn(conn, &kb_id, &title, &content)?;
        // 版本推进与文档写入同事务：不存在「文档已建但版本未记」的窗口。
        let (revision, created_id) = match doc_id.as_deref() {
            Some(id) => {
                let updated_at: String = conn.query_row(
                    "SELECT updated_at FROM knowledge_documents WHERE id=?1",
                    rusqlite::params![id],
                    |r| r.get(0),
                )?;
                let revision =
                    store::bump_revision(conn, "knowledge", id, principal, &updated_at, "")?;
                (Some(revision), Some(id.to_string()))
            }
            None => (None, None),
        };
        if let Some(id) = created_id.as_deref() {
            guard.record_operation(conn, "knowledge", id)?;
        }
        guard.complete(conn)?;
        Ok((report, doc_id, revision))
    })?;
    let doc_id = match doc_id {
        Some(id) => id,
        None => {
            // 内容重复：返回库内同 hash 的既有文档，让调用方拿到稳定 id（不新建副本）。
            let hash_doc = db.with_read(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT id FROM knowledge_documents WHERE kb_id = ?1
                     AND content_hash = (SELECT content_hash FROM knowledge_documents
                       WHERE kb_id = ?1 AND title = ?2 ORDER BY updated_at DESC LIMIT 1)
                     ORDER BY updated_at DESC LIMIT 1",
                        rusqlite::params![kb_id, input.title],
                        |r| r.get::<_, String>(0),
                    )
                    .ok())
            })?;
            match hash_doc {
                Some(id) => id,
                None => {
                    return Err(AppError::Conflict(format!(
                        "知识写入未产生文档（{} 条重复），且无法定位既有文档",
                        report.duplicates
                    )))
                }
            }
        }
    };
    let detail = kb::get_document_impl(db, &doc_id, None)?;
    let revision = match created_revision {
        Some(revision) => revision,
        // 重复内容：既有文档没有新写入，回读当前有效版本，不额外推进。
        None => {
            let (counter, counter_at, _) =
                db.with_read(|conn| store::read_revision(conn, "knowledge", &doc_id))?;
            store::effective_revision(counter, &counter_at, &detail.document.updated_at)
        }
    };
    let project_id = knowledge_project_id(db, &detail.document.kb_id);
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "knowledge.create",
            resource_kind: "knowledge",
            resource_id: &doc_id,
            project_id: &project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: "写入知识文档",
            revision: Some(revision),
            duration_ms: 0,
        },
    );
    doc_out(db, detail)
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct KnowledgePatch {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
}

/// 只允许更新「正文即唯一来源」的文档（text/note/capture）；文件来源必须改原文件后重建索引。
pub fn update_knowledge(
    db: &Db,
    principal: &Principal,
    id: &str,
    patch: KnowledgePatch,
    base_revision: Option<i64>,
) -> AppResult<KnowledgeDoc> {
    update_knowledge_guarded(db, principal, id, patch, base_revision, &store::NoGuard)
}
