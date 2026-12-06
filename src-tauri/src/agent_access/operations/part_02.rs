use super::*;

/// 组合守卫：业务守卫（严格）在前，操作收尾（best-effort）在后。
///
/// 顺序不可颠倒：业务守卫失败必须让事务整体回滚，此时操作收尾也随之回滚。
pub struct CompositeGuard<'a> {
    business: &'a (dyn crate::agent_access::store::WriteGuard + Sync),
    operation: &'a OperationGuard,
}

impl<'a> CompositeGuard<'a> {
    pub fn new(
        business: &'a (dyn crate::agent_access::store::WriteGuard + Sync),
        operation: &'a OperationGuard,
    ) -> Self {
        Self {
            business,
            operation,
        }
    }
}

impl crate::agent_access::store::WriteGuard for CompositeGuard<'_> {
    fn check(&self, conn: &Connection) -> AppResult<()> {
        self.business.check(conn)?;
        self.operation.check(conn)
    }

    fn record_operation(&self, conn: &Connection, kind: &str, id: &str) -> AppResult<()> {
        self.business.record_operation(conn, kind, id)?;
        self.operation.record_operation(conn, kind, id)
    }

    fn complete(&self, conn: &Connection) -> AppResult<()> {
        self.business.complete(conn)?;
        self.operation.complete(conn)
    }
}

/// 业务失败/回滚后收敛状态：`Conflict` → conflict，其余 → failed。
pub fn fail(db: &Db, operation_id: &str, error: &AppError) -> AppResult<Option<AgentOperation>> {
    let status = if matches!(error, AppError::Conflict(_)) {
        OperationStatus::Conflict
    } else {
        OperationStatus::Failed
    };
    fail_with(
        db,
        operation_id,
        status,
        error_code(error),
        &error.user_message(),
    )
}

/// 以明确的错误码收敛为终态（例如人工拒绝：status=failed + error_code=REJECTED）。
///
/// 只允许终态：调用方不能用它把已 committed 的操作改回失败。
pub fn fail_with(
    db: &Db,
    operation_id: &str,
    status: OperationStatus,
    code: &str,
    detail: &str,
) -> AppResult<Option<AgentOperation>> {
    if operation_id.is_empty() {
        return Ok(None);
    }
    if !status.is_terminal() || status == OperationStatus::Committed {
        return Err(AppError::Validation(
            "fail_with 只接受 failed/conflict/interrupted".into(),
        ));
    }
    let now = crate::agents::now_iso();
    let detail = sanitize_detail(detail);
    let changed = db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_operations
                SET status = ?2, phase = 'done', error_code = ?3, detail = ?4,
                    finished_at = ?5, updated_at = ?5, state_revision = state_revision + 1,
                    lease_expires_at = NULL
              WHERE id = ?1 AND status IN ('running','interrupted')",
            rusqlite::params![operation_id, status.as_str(), code, detail, now],
        )
        .map_err(AppError::from)
    })?;
    if changed == 0 {
        return Ok(None);
    }
    untrack(operation_id);
    let operation = get(db, operation_id)?;
    if let Some(op) = &operation {
        notify(db, op);
    }
    Ok(operation)
}

/// 找出租约过期且从未正常结束的操作，标记为 interrupted。
///
/// 只处理 `running` 且租约确实过期的行：仍在执行的长任务只要按约定续租就不会被误判。
/// 扫描分两步（SELECT 候选 → 逐条 UPDATE），UPDATE **重新校验**
/// `status='running'` 与 `lease_expires_at < now`：
/// 扫描期间刚成功续租的操作不会被覆盖成 interrupted。
pub fn interrupt_stale(db: &Db) -> AppResult<u32> {
    let now = crate::agents::now_iso();
    let ids: Vec<String> = db.with_read(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id FROM agent_operations
                  WHERE status = 'running'
                    AND lease_expires_at IS NOT NULL
                    AND lease_expires_at < ?1
                  ORDER BY updated_at ASC
                  LIMIT ?2",
            )
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(rusqlite::params![now, MAX_SWEEP as i64], |r| {
                r.get::<_, String>(0)
            })
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })?;
    let mut affected = 0u32;
    for id in ids {
        let changed = db.with_conn(|conn| {
            conn.execute(
                "UPDATE agent_operations
                    SET status = 'interrupted', phase = 'done', error_code = 'INTERRUPTED',
                        detail = CASE WHEN detail = '' THEN '租约过期，未收到完成结果' ELSE detail END,
                        finished_at = ?2, updated_at = ?2, state_revision = state_revision + 1,
                        lease_expires_at = NULL
                  WHERE id = ?1 AND status = 'running'
                    AND lease_expires_at IS NOT NULL AND lease_expires_at < ?2",
                rusqlite::params![id, now],
            )
            .map_err(AppError::from)
        })?;
        if changed > 0 {
            affected += 1;
            untrack(&id);
            if let Ok(Some(op)) = get(db, &id) {
                notify(db, &op);
            }
        }
    }
    Ok(affected)
}

/// 清理超过保留期的终态记录（running 永不清理）。
pub fn prune(db: &Db, retention_days: i64) -> AppResult<u32> {
    let days = retention_days.clamp(1, 365);
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339();
    let deleted = db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM agent_operations
              WHERE status <> 'running' AND updated_at < ?1",
            rusqlite::params![cutoff],
        )
        .map_err(AppError::from)
    })?;
    Ok(deleted as u32)
}

pub fn read_operation(conn: &Connection, id: &str) -> AppResult<Option<AgentOperation>> {
    conn.query_row(
        &format!("{SELECT_COLUMNS} WHERE id = ?1"),
        rusqlite::params![id],
        map_row,
    )
    .optional()
    .map_err(AppError::from)
}

pub fn map_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AgentOperation> {
    let status_raw: String = row.get(8)?;
    let phase_raw: String = row.get(9)?;
    Ok(AgentOperation {
        id: row.get(0)?,
        agent_id: row.get(1)?,
        actor_kind: row.get(2)?,
        interface: row.get(3)?,
        action: row.get(4)?,
        resource_kind: row.get(5)?,
        resource_id: row.get(6)?,
        project_id: row.get(7)?,
        status: OperationStatus::parse(&status_raw).unwrap_or(OperationStatus::Interrupted),
        phase: OperationPhase::parse(&phase_raw).unwrap_or(OperationPhase::Done),
        state_revision: row.get(10)?,
        revision: row.get(11)?,
        request_id: row.get(12)?,
        error_code: row.get(13)?,
        detail: row.get(14)?,
        started_at: row.get(15)?,
        updated_at: row.get(16)?,
        finished_at: row.get(17)?,
        lease_expires_at: row.get(18)?,
    })
}

pub fn get(db: &Db, operation_id: &str) -> AppResult<Option<AgentOperation>> {
    db.with_read(|conn| read_operation(conn, operation_id))
}

/// 当前运行中的操作（按更新时间倒序，数量受限）。
pub fn active(db: &Db, filter: &ActiveFilter) -> AppResult<Vec<AgentOperation>> {
    let limit = if filter.limit == 0 {
        20
    } else {
        filter.limit.min(MAX_ACTIVE_LIMIT)
    };
    db.with_read(|conn| {
        let mut stmt = conn
            .prepare(&format!(
                "{SELECT_COLUMNS}
                  WHERE status = 'running'
                    AND (?1 IS NULL OR project_id = ?1)
                    AND (?2 IS NULL OR resource_kind = ?2)
                    AND (?3 IS NULL OR resource_id = ?3)
                  ORDER BY updated_at DESC, id DESC
                  LIMIT ?4"
            ))
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(
                rusqlite::params![
                    filter.project_id,
                    filter.resource_kind,
                    filter.resource_id,
                    limit as i64
                ],
                map_row,
            )
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok(out)
    })
}

pub fn active_count(db: &Db) -> AppResult<u32> {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM agent_operations WHERE status = 'running'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map(|n| n.max(0) as u32)
        .map_err(AppError::from)
    })
}

/// 历史分页（按 Agent / 资源类型 / 状态 / 时间范围筛选）。
pub fn list(db: &Db, query: &OperationQuery) -> AppResult<(Vec<AgentOperation>, Page)> {
    let limit = if query.limit == 0 {
        50
    } else {
        query.limit.min(MAX_LIST_LIMIT)
    };
    let status = query
        .status
        .clone()
        .filter(|s| OperationStatus::parse(s).is_some());
    db.with_read(|conn| {
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM agent_operations
                  WHERE (?1 IS NULL OR agent_id = ?1)
                    AND (?2 IS NULL OR resource_kind = ?2)
                    AND (?3 IS NULL OR status = ?3)
                    AND (?4 IS NULL OR started_at >= ?4)
                    AND (?5 IS NULL OR started_at <= ?5)",
                rusqlite::params![
                    query.agent_id,
                    query.resource_kind,
                    status,
                    query.since,
                    query.until
                ],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        let mut stmt = conn
            .prepare(&format!(
                "{SELECT_COLUMNS}
                  WHERE (?1 IS NULL OR agent_id = ?1)
                    AND (?2 IS NULL OR resource_kind = ?2)
                    AND (?3 IS NULL OR status = ?3)
                    AND (?4 IS NULL OR started_at >= ?4)
                    AND (?5 IS NULL OR started_at <= ?5)
                  ORDER BY started_at DESC, id DESC
                  LIMIT ?6 OFFSET ?7"
            ))
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(
                rusqlite::params![
                    query.agent_id,
                    query.resource_kind,
                    status,
                    query.since,
                    query.until,
                    limit as i64,
                    query.offset as i64
                ],
                map_row,
            )
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok((out, Page::new(limit, query.offset, total.max(0) as u32)))
    })
}

/// 游标增量同步：只返回游标之后的变更，供跨进程（独立 CLI）与事件丢失恢复使用。
pub fn sync_since(
    db: &Db,
    cursor: Option<&OperationCursor>,
    limit: u32,
) -> AppResult<OperationSync> {
    let limit = if limit == 0 {
        50
    } else {
        limit.min(MAX_SYNC_LIMIT)
    };
    let (after_at, after_id) = match cursor {
        Some(c) => (c.updated_at.clone(), c.id.clone()),
        None => (String::new(), String::new()),
    };
    let bootstrap = cursor.is_none();
    let operations = db.with_read(|conn| {
        // 首次同步（没有游标）不是「只看最近 N 条」：
        // 仍然在运行的操作**无论多旧**都必须恢复到 Store（否则 UI 永远看不到它），
        // 最近历史只取一页，其余通过历史分页查询（`has_more` 明确告知）。
        // 有游标后严格按 (updated_at, id) keyset 递增，不重复也不跳行。
        let mut out = Vec::new();
        if bootstrap {
            // 启动恢复分两段，**运行中的操作不受历史条数限制**：
            // 1) 全部 running（硬上限 MAX_BOOTSTRAP_ACTIVE，防止异常数据拖垮 UI）；
            // 2) 最近一页终态历史（供「最近记录」列表）。
            // 若只按 updated_at 取最近 N 条，长时间运行且很少变更的操作会被
            // 大量新终态挤出窗口，UI 就再也看不到它——这是 v86 的 P1 缺陷。
            let running_limit = MAX_BOOTSTRAP_ACTIVE;
            let history_limit = limit.max(1);
            let mut running_stmt = conn
                .prepare(&format!(
                    "{SELECT_COLUMNS} WHERE status = 'running'
                      ORDER BY updated_at DESC, id DESC LIMIT ?1"
                ))
                .map_err(AppError::from)?;
            let rows = running_stmt
                .query_map(rusqlite::params![running_limit as i64], map_row)
                .map_err(AppError::from)?;
            for row in rows {
                out.push(row.map_err(AppError::from)?);
            }
            let mut history_stmt = conn
                .prepare(&format!(
                    "{SELECT_COLUMNS} WHERE status <> 'running'
                      ORDER BY updated_at DESC, id DESC LIMIT ?1"
                ))
                .map_err(AppError::from)?;
            let rows = history_stmt
                .query_map(rusqlite::params![history_limit as i64], map_row)
                .map_err(AppError::from)?;
            for row in rows {
                let op = row.map_err(AppError::from)?;
                if !out.iter().any(|existing| existing.id == op.id) {
                    out.push(op);
                }
            }
            // 统一按时间正序返回，前端合并逻辑只有一条路径。
            out.sort_by(|left, right| {
                (left.updated_at.as_str(), left.id.as_str())
                    .cmp(&(right.updated_at.as_str(), right.id.as_str()))
            });
            Ok(out)
        } else {
            let mut stmt = conn
                .prepare(&format!(
                    "{SELECT_COLUMNS}
                      WHERE (updated_at > ?1 OR (updated_at = ?1 AND id > ?2))
                      ORDER BY updated_at ASC, id ASC
                      LIMIT ?3"
                ))
                .map_err(AppError::from)?;
            let rows = stmt
                .query_map(rusqlite::params![after_at, after_id, limit as i64], map_row)
                .map_err(AppError::from)?;
            for row in rows {
                out.push(row.map_err(AppError::from)?);
            }
            Ok(out)
        }
    })?;
    // 启动恢复已经把全部运行中操作 + 一页历史一次返回；`has_more` 只表示
    // 「终态历史还有更多」——前端不需要为历史翻页（最近记录只保留 20 条），
    // 但必须能如实告知调用方还有未读历史。
    let has_more = if bootstrap {
        let terminal_total: i64 = db.with_read(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM agent_operations WHERE status <> 'running'",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)
        })?;
        terminal_total > limit as i64
    } else {
        operations.len() as u32 >= limit
    };
    let next = operations.last().map(|op| OperationCursor {
        updated_at: op.updated_at.clone(),
        id: op.id.clone(),
    });
    let active_count = active_count(db)?;
    Ok(OperationSync {
        operations,
        // 没有新行时保留调用方游标，避免回退到起点造成重复全量读取。
        cursor: next.or_else(|| cursor.cloned()),
        active_count,
        has_more,
    })
}

/// 截断到 500 字符（保留可读摘要，不切断 UTF-8）。
pub fn truncate_detail(raw: String) -> String {
    if raw.chars().count() <= 500 {
        return raw;
    }
    let trimmed: String = raw.chars().take(500).collect();
    format!("{trimmed}…")
}

/// 操作详情只保留可复核摘要：截断、去换行、替换明显的凭据片段。
pub fn sanitize_detail(raw: &str) -> String {
    if raw.trim().is_empty() {
        return String::new();
    }
    let mut parts: Vec<String> = Vec::new();
    let mut redact_next = false;
    for word in raw.split_whitespace() {
        if redact_next {
            parts.push("***".to_string());
            redact_next = false;
            continue;
        }
        let lower = word.to_lowercase();
        if SECRET_MARKERS.iter().any(|m| lower.starts_with(m)) {
            parts.push(format!(
                "{}=***",
                word.split(['=', ':']).next().unwrap_or("secret")
            ));
            continue;
        }
        if lower == "bearer" {
            parts.push(word.to_string());
            redact_next = true;
            continue;
        }
        parts.push(word.to_string());
    }
    let joined = parts.join(" ");
    let trimmed: String = joined.chars().take(500).collect();
    if joined.chars().count() > 500 {
        format!("{trimmed}…")
    } else {
        trimmed
    }
}

/// MCP 工具名 → 资源类型（用于在业务结果返回前就能展示「正在改什么」）。
pub fn resource_kind_for_tool(tool: &str) -> &'static str {
    if matches!(
        tool,
        "taskdock_link_project_task" | "taskdock_unlink_project_task"
    ) {
        return "task_link";
    }
    let name = tool.to_ascii_lowercase();
    if name.contains("knowledge") {
        return "knowledge";
    }
    if name.contains("note") {
        return "note";
    }
    if name.contains("milestone") {
        return "milestone";
    }
    if name.contains("step") {
        return "step";
    }
    if name.contains("feature") {
        return "feature";
    }
    // 计划聚合的写工具名包含 "plan"；必须在 "task" 之前判定
    // （taskdock_update_plan 以 task 开头，否则会被误判成任务）。
    if name.contains("plan") {
        return "plan";
    }
    if name.contains("project") {
        return "project";
    }
    if name.contains("task") {
        return "task";
    }
    if name.contains("skill") {
        return "skill";
    }
    ""
}

/// REST 路径 → (action, resource_kind)。未识别的写路径返回 None（不创建操作）。
pub fn describe_rest_write(method: &str, path: &str) -> Option<(&'static str, &'static str)> {
    let rest = path.trim_matches('/').split('/').collect::<Vec<_>>();
    if rest.len() < 3 || rest[0] != "api" || rest[1] != "v1" {
        return None;
    }
    let tail = &rest[2..];
    let collection = tail.first().copied().unwrap_or("");
    let sub_action = tail.get(2).copied().unwrap_or("");
    // 领域写路由（v100）：PUT 章节正文 / PUT 素材版本 / POST 采用素材。
    if collection == "projects" {
        match (method, tail) {
            ("POST", ["projects", _, "game", "facts"]) => {
                return Some(("game.facts.confirm", "game.facts"))
            }
            ("POST", ["projects", _, "game", "assets"]) => {
                return Some(("game.asset.save", "game.asset"))
            }
            ("POST", ["projects", _, "game", "builds"]) => {
                return Some(("game.build.create", "game.build"))
            }
            ("POST", ["projects", _, "game", "tests"]) => {
                return Some(("game.test.create", "game.test"))
            }
            ("POST", ["projects", _, "comic", "generation-runs"]) => {
                return Some(("comic.generation.create", "comic.generation_run"))
            }
            ("POST", ["projects", _, "general", "milestones"]) => {
                return Some(("general.milestone.save", "general.milestone"))
            }
            ("POST", ["projects", _, "general", "materials"]) => {
                return Some(("general.material.save", "general.material"))
            }
            ("POST", ["projects", _, "development", "task-links"]) => {
                return Some(("development.task_link.create", "development.task_link"))
            }
            ("POST", ["projects", _, "development", "items"]) => {
                return Some(("development.item.save", "development.item"))
            }
            ("PUT", ["projects", _, "development", "items", _]) => {
                return Some(("development.item.save", "development.item"))
            }
            _ => {}
        }
        if method == "PUT"
            && tail.get(2) == Some(&"novel")
            && tail.get(3) == Some(&"chapters")
            && tail.get(5) == Some(&"content")
        {
            return Some(("novel.chapter.content.update", "novel.chapter"));
        }
        if method == "PUT"
            && tail.get(2) == Some(&"comic")
            && tail.get(3) == Some(&"episodes")
            && tail.get(5) == Some(&"script")
        {
            return Some(("comic.episode.script.update", "comic.episode"));
        }
        if method == "PUT"
            && tail.get(2) == Some(&"comic")
            && tail.get(3) == Some(&"media-versions")
        {
            return Some(("comic.media.update", "comic.media_version"));
        }
        if method == "POST"
            && tail.get(2) == Some(&"comic")
            && tail.get(3) == Some(&"media-versions")
            && tail.get(5) == Some(&"adopt")
        {
            return Some(("comic.media.adopt", "comic.media_version"));
        }
    }
    let action = match (method, collection) {
        // `/tasks/:id/complete` 是完成语义，不能记成创建。
        ("POST", "tasks") if sub_action == "complete" => ("task.complete", "task"),
        ("POST", "tasks") if sub_action == "link" => ("task.link", "task_link"),
        ("POST", "tasks") if sub_action == "unlink" => ("task.unlink", "task_link"),
        ("POST", "tasks") => ("task.create", "task"),
        ("PATCH", "tasks") => ("task.update", "task"),
        ("DELETE", "tasks") => ("task.delete", "task"),
        ("POST", "features") => ("feature.create", "feature"),
        ("PATCH", "features") => ("feature.update", "feature"),
        ("DELETE", "features") => ("feature.delete", "feature"),
        ("POST", "milestones") => ("milestone.create", "milestone"),
        ("PATCH", "milestones") => ("milestone.update", "milestone"),
        ("POST", "notes") => ("note.create", "note"),
        ("PATCH", "notes") => ("note.update", "note"),
        ("POST", "knowledge") => ("knowledge.create", "knowledge"),
        ("PATCH", "knowledge") => ("knowledge.update", "knowledge"),
        ("POST", "decisions") => ("decision.create", "decision"),
        // 项目创建是独立操作：结果必须能落到项目根 ID（不是计划 ID）。
        ("POST", "projects") => ("project.create", "project"),
        // 项目更新（v92 projects.write 链路）：同样以项目根为资源。
        ("PATCH", "projects") => ("project.update", "project"),
        // 计划更新：资源是计划（PlanId），项目根只作归属字段。
        ("PATCH", "plans") => ("plan.update", "plan"),
        ("POST", "handoffs") => ("handoff.create", "handoff"),
        ("POST", "reports") => ("report.create", "report"),
        ("POST", "imports") => ("import.decide", "import"),
        ("POST", "sync") => ("sync.run", "sync"),
        _ => return None,
    };
    Some(action)
}

/// REST 写请求的资源 ID。
///
/// 规则（与 `ROUTES` 的路径形态一致）：
/// - `/api/v1/tasks/t1` → `t1`；
/// - `/api/v1/tasks/t1/complete` → `t1`（子动作不是资源 ID）；
/// - 集合端点 `/api/v1/tasks` → 空（创建后由响应对象回填真实 ID）。
pub fn rest_target_id(path: &str) -> String {
    const SUB_ACTIONS: &[&str] = &[
        "complete", "link", "unlink", "accept", "approve", "reject", "run", "scan", "export",
        "resolve",
    ];
    let rest = path.trim_matches('/').split('/').collect::<Vec<_>>();
    if rest.len() < 4 || rest[0] != "api" || rest[1] != "v1" {
        return String::new();
    }
    // 领域路由：/projects/<p>/novel/chapters/<id>[/content]
    //           /projects/<p>/comic/media-versions/<id>[/adopt]
    if rest.get(2) == Some(&"projects") {
        if rest.get(4) == Some(&"novel") && rest.get(5) == Some(&"chapters") {
            return rest.get(6).cloned().unwrap_or_default().to_string();
        }
        if rest.get(4) == Some(&"comic") && rest.get(5) == Some(&"episodes") {
            return rest.get(6).cloned().unwrap_or_default().to_string();
        }
        if rest.get(4) == Some(&"comic") && rest.get(5) == Some(&"media-versions") {
            return rest.get(6).cloned().unwrap_or_default().to_string();
        }
        if rest.get(4) == Some(&"development") && rest.get(5) == Some(&"items") {
            return rest.get(6).cloned().unwrap_or_default().to_string();
        }
    }
    const COLLECTIONS: &[&str] = &[
        "tasks",
        "features",
        "milestones",
        "notes",
        "knowledge",
        "decisions",
        "agents",
        "handoffs",
        "reports",
        "imports",
        "sync",
        "plans",
        "projects",
    ];
    let last = rest[rest.len() - 1];
    if SUB_ACTIONS.contains(&last) {
        // /api/v1/<collection>/<id>/<sub-action>（允许 /agents/handoffs/<id>/<action>）：
        // ID 紧邻子动作之前；若前一段仍是集合名（如 /sync/scan），说明没有资源 ID。
        if rest.len() < 5 {
            return String::new();
        }
        let candidate = rest[rest.len() - 2];
        return if COLLECTIONS.contains(&candidate) {
            String::new()
        } else {
            candidate.to_string()
        };
    }
    if rest.len() != 4 {
        return String::new();
    }
    last.to_string()
}

/// REST 路径中的项目引用（项目根或计划 ID），用于 Operation 的 project_id 归属。
/// 集合端点（如 `POST /projects`）没有项目引用，返回 None。
pub fn rest_project_ref(path: &str) -> Option<String> {
    let rest = path.trim_matches('/').split('/').collect::<Vec<_>>();
    if rest.len() < 4 || rest[0] != "api" || rest[1] != "v1" || rest[2] != "projects" {
        return None;
    }
    let candidate = rest[3];
    if candidate.is_empty() || candidate == "domain-manifest" {
        return None;
    }
    Some(candidate.to_string())
}
