//! 校验、读写与任务绑定。

use super::*;

/// 校验配置中的资源是否在当前作用域内可用。
///
/// 只检查「存在」不足以证明可访问：知识库、任务、Skill 都必须按真实归属判定，
/// 且不允许把其他项目的私有资源绑进当前上下文。保存与装配共用本函数。
pub(crate) fn validate_config(
    conn: &Connection,
    config: &ContextConfig,
    scope: ContextScope<'_>,
    agent_row_id: Option<&str>,
) -> AppResult<()> {
    if config.kb_ids.len() > MAX_KB_IDS {
        return Err(AppError::Validation(format!(
            "绑定的知识库最多 {MAX_KB_IDS} 个"
        )));
    }
    if config.skill_ids.len() > MAX_SKILL_IDS {
        return Err(AppError::Validation(format!(
            "绑定的 Skill 最多 {MAX_SKILL_IDS} 个"
        )));
    }
    if config.mcp_tools.len() > MAX_MCP_TOOLS {
        return Err(AppError::Validation(format!(
            "绑定的 MCP 工具最多 {MAX_MCP_TOOLS} 个"
        )));
    }
    if config.task_ids.len() > MAX_TASK_IDS {
        return Err(AppError::Validation(format!(
            "绑定的任务最多 {MAX_TASK_IDS} 个"
        )));
    }
    if config.rules.chars().count() > MAX_RULES_CHARS || config.rules.contains('\0') {
        return Err(AppError::Validation(format!(
            "上下文规则超过 {MAX_RULES_CHARS} 字符或含非法字符"
        )));
    }

    // 1) 知识库：全局只能绑全局库；项目可绑全局库 + 本项目库。
    for id in &config.kb_ids {
        let row = conn
            .query_row(
                "SELECT kind, project_id, workspace_id FROM knowledge_bases WHERE id=?1",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((kind, kb_project, kb_workspace)) = row else {
            return Err(AppError::NotFound(format!("知识库不存在: {id}")));
        };
        let is_global = kind == "personal" && kb_project.is_none() && kb_workspace.is_none();
        let owned = match scope {
            ContextScope::Global => false,
            ContextScope::Project(project) => {
                kb_project.as_deref() == Some(project) || kb_workspace.as_deref() == Some(project)
            }
        };
        let allowed = match scope {
            ContextScope::Global => is_global,
            ContextScope::Project(_) => is_global || owned,
        };
        if !allowed {
            return Err(AppError::Validation(match scope {
                ContextScope::Global => {
                    format!("全局上下文只能绑定全局知识库，不能绑定项目/工作区私有知识库: {id}")
                }
                ContextScope::Project(_) => {
                    format!("项目上下文不能绑定其他项目的私有知识库: {id}")
                }
            }));
        }
    }

    // 2) Skill：复用现有 global/project/workspace/agent 作用域判定。
    let access = super::skills::SkillAccessContext {
        project_id: scope.project_id(),
        // 现有 Workspace 身份复用 workspace_projects.id，与项目同源。
        workspace_id: scope.project_id(),
        // Profile 没有Agent 身份（None）；真实 Agent 装配路径由调用方传入，
        // agent 级 Skill 只对具体 Agent 可见。
        agent_row_id,
    };
    for id in &config.skill_ids {
        let row = conn
            .query_row(
                "SELECT scope, project_id, workspace_id, agent_id FROM capability_skills WHERE id=?1",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((skill_scope, skill_project, skill_workspace, skill_agent)) = row else {
            return Err(AppError::NotFound(format!("Skill 不存在: {id}")));
        };
        if !super::skills::is_applicable(
            &skill_scope,
            skill_project.as_deref(),
            skill_workspace.as_deref(),
            skill_agent.as_deref(),
            &access,
        ) {
            return Err(AppError::Validation(format!(
                "Skill 不在当前上下文作用域内: {id}"
            )));
        }
    }

    // 3) MCP 工具（只校验 Server 存在与工具名）。
    for tool in &config.mcp_tools {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM external_mcp_servers WHERE id=?1)",
            [&tool.server_id],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound(format!(
                "外部 MCP Server 不存在: {}",
                tool.server_id
            )));
        }
        if tool.tool_name.trim().is_empty() {
            return Err(AppError::Validation("绑定的 MCP 工具名称不能为空".into()));
        }
    }

    // 4) 任务：全局上下文不得绑定项目私有任务；项目上下文必须确属该项目。
    for id in &config.task_ids {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1)",
            [id],
            |r| r.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound(format!("任务不存在: {id}")));
        }
        let mut stmt = conn.prepare(
            "SELECT project_id FROM workspace_task_links WHERE task_id=?1 ORDER BY created_at",
        )?;
        let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
        let linked = rows.collect::<Result<Vec<_>, _>>()?;
        match scope {
            ContextScope::Global => {
                if !linked.is_empty() {
                    return Err(AppError::Validation(format!(
                        "全局上下文不能绑定项目私有任务: {id}"
                    )));
                }
            }
            ContextScope::Project(project) => {
                if !linked.iter().any(|item| item == project) {
                    return Err(AppError::Validation(format!(
                        "项目上下文只能绑定属于当前项目的任务: {id}"
                    )));
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn row_to_context(row: &rusqlite::Row<'_>) -> rusqlite::Result<ContextProfile> {
    let raw: String = row.get(4)?;
    let project_id: Option<String> = row.get(3)?;
    let raw_kind: String = row.get(7)?;
    let orphan_project_id: Option<String> = row.get(8)?;
    let is_default: i64 = row.get(9)?;
    // 归一化：project_id 存在即项目归属；orphaned 标记或原项目 id 存在即孤儿；
    // 其余才是真正的全局 Context。任何情况下孤儿都不会被当成 Global。
    let scope_kind = if project_id.is_some() {
        "project".to_string()
    } else if raw_kind == "orphaned" || raw_kind == "project" || orphan_project_id.is_some() {
        "orphaned".to_string()
    } else {
        "global".to_string()
    };
    Ok(ContextProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        project_id,
        config: serde_json::from_str(&raw).unwrap_or_default(),
        scope_kind,
        orphan_project_id,
        is_default: is_default != 0,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

pub(crate) const CONTEXT_COLUMNS: &str =
    "id, name, description, project_id, config_json, created_at, updated_at, scope_kind, orphan_project_id, is_default";

pub(crate) fn read_context(conn: &Connection, id: &str) -> AppResult<ContextProfile> {
    conn.query_row(
        &format!("SELECT {CONTEXT_COLUMNS} FROM capability_contexts WHERE id=?1"),
        [id],
        row_to_context,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("上下文配置不存在: {id}")))
}

pub fn list_impl(db: &Db, project_id: Option<&str>) -> AppResult<Vec<ContextProfile>> {
    let project = project_id.map(str::trim).filter(|v| !v.is_empty());
    db.with_read(|conn| {
        let mut stmt = conn.prepare(&format!(
            "SELECT {CONTEXT_COLUMNS} FROM capability_contexts \
             WHERE (?1 IS NULL OR project_id=?1) ORDER BY updated_at DESC, name"
        ))?;
        let rows = stmt.query_map(params![project], row_to_context)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
    })
}

pub fn get_impl(db: &Db, id: &str) -> AppResult<ContextProfile> {
    db.with_read(|conn| read_context(conn, id))
}

pub fn save_impl(db: &Db, input: ContextInput) -> AppResult<ContextProfile> {
    let name = check_text(&input.name, "上下文名称", 80)?;
    if input.description.chars().count() > 1000 {
        return Err(AppError::Validation("上下文描述超过 1000 字符".into()));
    }
    let config_json = serde_json::to_string(&input.config)?;
    let now = now_iso();
    // 项目校验、资源归属校验与写入在同一个写事务内完成：
    // 避免「先检查资源、后写入」之间资源被移动/删除造成的竞态。
    db.with_transaction(|conn| {
        let project_id = check_project(conn, input.project_id.as_deref())?;
        let scope = ContextScope::from_project(project_id.as_deref());
        validate_config(conn, &input.config, scope, None)?;
        // 归属标记：指定项目 → project；清除项目时保留原 orphan 身份（编辑孤儿配置的
        // 名称/规则不能把它静默变成全局）；其余才是 global。
        let existing = match &input.id {
            Some(id) => Some(read_context(conn, id)?),
            None => None,
        };
        let (scope_kind, orphan_project_id) = match project_id.as_deref() {
            Some(_) => ("project", None),
            None => match existing.as_ref() {
                Some(profile) if profile.scope_kind == "orphaned" => {
                    ("orphaned", profile.orphan_project_id.clone())
                }
                _ => ("global", None),
            },
        };
        if let Some(id) = &input.id {
            let n = conn.execute(
                "UPDATE capability_contexts SET name=?2, description=?3, project_id=?4, \
                 config_json=?5, updated_at=?6, scope_kind=?7, orphan_project_id=?8 WHERE id=?1",
                params![
                    id,
                    name,
                    input.description.trim(),
                    project_id,
                    config_json,
                    now,
                    scope_kind,
                    orphan_project_id
                ],
            )?;
            if n == 0 {
                return Err(AppError::NotFound(format!("上下文配置不存在: {id}")));
            }
            read_context(conn, id)
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO capability_contexts(id,name,description,project_id,config_json,created_at,updated_at,scope_kind,orphan_project_id) \
                 VALUES (?1,?2,?3,?4,?5,?6,?6,?7,?8)",
                params![
                    id,
                    name,
                    input.description.trim(),
                    project_id,
                    config_json,
                    now,
                    scope_kind,
                    orphan_project_id
                ],
            )?;
            read_context(conn, &id)
        }
    })
}

/// 把孤儿 Profile 显式转为全局上下文（仅用于「原项目已删除」的配置）。
///
/// 只在调用方明确触发时执行，绝不因为编辑/清空项目而静默转换；转全局前必须按全局
/// 作用域重新校验资源归属，项目私有知识库、跨项目任务等配置会被拒绝（fail-closed）。
pub fn orphan_to_global_impl(db: &Db, id: &str) -> AppResult<ContextProfile> {
    db.with_transaction(|conn| {
        let profile = read_context(conn, id)?;
        if profile.scope_kind != "orphaned" {
            return Err(AppError::Validation(
                "只有所属项目已删除的上下文可以转为全局".into(),
            ));
        }
        validate_config(conn, &profile.config, ContextScope::Global, None)?;
        conn.execute(
            "UPDATE capability_contexts SET scope_kind='global', orphan_project_id=NULL, \
             project_id=NULL, updated_at=?2 WHERE id=?1",
            params![id, now_iso()],
        )?;
        read_context(conn, id)
    })
}

/// 显式设置默认 Profile。
///
/// 事务内先把同一作用域（同项目 / 全局组）的旧默认置 0，再把目标置 1，
/// 遵守 `idx_context_default_project` / `idx_context_default_global` 部分唯一索引。
/// 孤儿 Profile（原项目已删除）必须先重新绑定项目，不能直接设为默认。
pub fn set_default_impl(db: &Db, id: &str) -> AppResult<ContextProfile> {
    db.with_transaction(|conn| {
        let profile = read_context(conn, id)?;
        if profile.scope_kind == "orphaned" {
            return Err(AppError::Validation(
                "所属项目已删除的上下文不能设为默认，请先重新绑定项目".into(),
            ));
        }
        match profile.project_id.as_deref() {
            Some(project) => conn.execute(
                "UPDATE capability_contexts SET is_default=0 \
                 WHERE project_id IS NOT NULL AND project_id=?1",
                [project],
            )?,
            None => conn.execute(
                "UPDATE capability_contexts SET is_default=0 WHERE project_id IS NULL",
                [],
            )?,
        };
        conn.execute(
            "UPDATE capability_contexts SET is_default=1, updated_at=?2 WHERE id=?1",
            params![id, now_iso()],
        )?;
        read_context(conn, id)
    })
}

pub fn delete_impl(db: &Db, id: &str) -> AppResult<ContextDeleteReport> {
    db.with_transaction(|conn| {
        let profile = read_context(conn, id)?;
        conn.execute("DELETE FROM capability_contexts WHERE id=?1", [id])?;
        // 删除默认 Profile 必须给出明确回退提示；不按 updated_at 静默推断新默认。
        // 删除非默认但已是最后一个 Profile 时，也要提示"当前作用域已无可用上下文"。
        let next: Option<(String, String)> = conn
            .query_row(
                "SELECT id, name FROM capability_contexts \
                 WHERE (?1 IS NULL OR project_id IS ?1) ORDER BY name LIMIT 1",
                params![profile.project_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        let fallback = if profile.is_default {
            Some(match next {
                Some((next_id, next_name)) => DefaultFallback {
                    kind: "next_profile".into(),
                    profile_id: Some(next_id),
                    profile_name: Some(next_name),
                    message: "默认上下文已删除；可在剩余上下文中重新指定默认项。".into(),
                },
                None => DefaultFallback {
                    kind: "none".into(),
                    profile_id: None,
                    profile_name: None,
                    message: "默认上下文已删除，当前项目没有其它可用上下文，请重新创建或指定。"
                        .into(),
                },
            })
        } else if next.is_none() {
            Some(DefaultFallback {
                kind: "none".into(),
                profile_id: None,
                profile_name: None,
                message: "当前项目已没有可用上下文，请重新创建或指定。".into(),
            })
        } else {
            None
        };
        Ok(ContextDeleteReport {
            deleted: true,
            fallback,
        })
    })
}

// ── 任务级绑定 ─────────────────────────────────────────────────────

/// 读取任务绑定；Profile 已删除（级联清理）或无绑定返回 `None`。
pub fn task_binding_get_impl(db: &Db, task_id: &str) -> AppResult<Option<TaskBinding>> {
    db.with_read(|conn| {
        let row = conn
            .query_row(
                "SELECT task_id, profile_id, project_id, updated_at \
                 FROM capability_context_task_bindings WHERE task_id=?1",
                [task_id],
                |r| {
                    Ok(TaskBinding {
                        task_id: r.get(0)?,
                        profile_id: r.get(1)?,
                        project_id: r.get(2)?,
                        updated_at: r.get(3)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    })
}

/// 写入任务级绑定。
///
/// 校验：任务存在；Profile 归属项目与任务所属项目一致；全局 Profile 只能绑定
/// 未关联任何项目的全局任务。显式传入的 `project_id` 若与 Profile 归属不一致则拒绝。
pub fn task_binding_set_impl(
    db: &Db,
    task_id: &str,
    profile_id: &str,
    project_id: Option<&str>,
) -> AppResult<TaskBinding> {
    let task_id = task_id.trim().to_string();
    if task_id.is_empty() {
        return Err(AppError::Validation("任务 id 不能为空".into()));
    }
    db.with_transaction(|conn| {
        // 空串语义：解绑该任务上的上下文绑定（07 §2 修订）。
        if profile_id.trim().is_empty() {
            if let Some(project) = project_id {
                let other_project: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM capability_context_task_bindings
                     WHERE task_id=?1 AND project_id IS NOT ?2)",
                    params![task_id, project],
                    |row| row.get(0),
                )?;
                if other_project {
                    return Err(AppError::Conflict("任务绑定已切换到其他项目，请刷新后重试".into()));
                }
            }
            conn.execute(
                "DELETE FROM capability_context_task_bindings WHERE task_id=?1",
                [&task_id],
            )?;
            let now = now_iso();
            return Ok(TaskBinding {
                task_id,
                profile_id: String::new(),
                project_id: None,
                updated_at: now,
            });
        }
        let task_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM tasks WHERE id=?1)",
            [&task_id],
            |r| r.get(0),
        )?;
        if !task_exists {
            return Err(AppError::NotFound(format!("任务不存在: {task_id}")));
        }
        let profile = read_context(conn, profile_id)?;
        if profile.scope_kind == "orphaned" {
            return Err(AppError::Validation("上下文所属项目已删除，请先重新指定归属".into()));
        }

        // 任务当前关联的项目集合。
        let linked: Vec<String> = {
            let mut stmt =
                conn.prepare("SELECT project_id FROM workspace_task_links WHERE task_id=?1")?;
            let rows = stmt.query_map([&task_id], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };

        match profile.project_id.as_deref() {
            Some(profile_project) => {
                if linked.is_empty() {
                    return Err(AppError::Validation(
                        "项目上下文只能绑定属于该项目的任务".into(),
                    ));
                }
                if !linked.iter().any(|p| p == profile_project) {
                    return Err(AppError::Validation(
                        "任务所属项目与上下文归属项目不一致，拒绝绑定".into(),
                    ));
                }
            }
            None => {
                if !linked.is_empty() {
                    return Err(AppError::Validation(
                        "全局上下文不能绑定项目私有任务".into(),
                    ));
                }
            }
        }
        if let Some(requested) = project_id.map(str::trim).filter(|v| !v.is_empty()) {
            match profile.project_id.as_deref() {
                Some(profile_project) => {
                    if profile_project != requested {
                        return Err(AppError::Validation(
                            "传入项目与上下文归属项目不一致".into(),
                        ));
                    }
                }
                None => {
                    return Err(AppError::Validation("全局上下文不能绑定到具体项目".into()));
                }
            }
        }

        let now = now_iso();
        conn.execute(
            "INSERT INTO capability_context_task_bindings \
                (task_id, profile_id, project_id, updated_at) \
             VALUES (?1,?2,?3,?4) \
             ON CONFLICT(task_id) DO UPDATE SET \
                profile_id=excluded.profile_id, project_id=excluded.project_id, \
                updated_at=excluded.updated_at",
            params![task_id, profile_id, profile.project_id, now],
        )?;
        Ok(TaskBinding {
            task_id,
            profile_id: profile_id.to_string(),
            project_id: profile.project_id,
            updated_at: now,
        })
    })
}

pub fn duplicate_impl(db: &Db, id: &str) -> AppResult<ContextProfile> {
    let source = get_impl(db, id)?;
    // 孤儿配置的原项目已不存在，直接复制会静默变成全局上下文，必须先重新绑定。
    if source.scope_kind == "orphaned" {
        return Err(AppError::Validation(
            "上下文所属项目已删除，请先重新绑定项目后再复制".into(),
        ));
    }
    save_impl(
        db,
        ContextInput {
            id: None,
            name: format!("{}（副本）", source.name),
            description: source.description,
            project_id: source.project_id,
            config: source.config,
        },
    )
}

// ── 装配 ─────────────────────────────────────────────────────────
