//! 选择器选项与排除项。

use super::*;

// ── 选择器候选（picker options）─────────────────────────────────────

/// 按项目作用域返回真实可绑定资源候选；不返回跨项目私有资源，全局模板也不自动获得
/// 项目资源。复用知识 / Skill / MCP 既有查询口径，不在本模块复制过滤规则。
pub fn picker_options_impl(db: &Db, project_id: Option<&str>) -> AppResult<PickerOptions> {
    let scope = ContextScope::from_project(project_id);

    // 知识库：项目视图返回本项目私有库 + 明确关联到本项目的全局库；全局视图只返回全局库。
    let kb_scope = match scope {
        ContextScope::Project(_) => Some("project"),
        ContextScope::Global => Some("global"),
    };
    let knowledge_bases =
        super::knowledge::list_bases_scoped_impl(db, None, None, kb_scope, scope.project_id())?
            .into_iter()
            .map(|kb| PickerKbOption {
                id: kb.id,
                name: kb.name,
                scope: kb.kind,
            })
            .collect();

    // Skill：复用可见性口径；UI 选择器没有 Agent 身份，agent 级 Skill 不进入候选。
    let access = super::skills::SkillAccessContext {
        project_id: scope.project_id(),
        workspace_id: scope.project_id(),
        agent_row_id: None,
    };
    let skills = db
        .with_read(|conn| super::skills::list_applicable_conn(conn, &access))?
        .into_iter()
        .map(|skill| PickerSkillOption {
            id: skill.id,
            name: skill.name,
            scope: skill.scope,
            risk_level: skill.risk_level,
        })
        .collect();

    // MCP 工具：只列已启用 Server 的已发现工具；禁用 Server 不进入候选。
    let mut mcp_tools = Vec::new();
    for server in super::external_mcp::list_servers_impl(db)? {
        if !server.enabled {
            continue;
        }
        for tool in server.tools {
            mcp_tools.push(PickerMcpToolOption {
                server_id: server.id.clone(),
                server_name: server.name.clone(),
                tool_name: tool.name,
                risk_level: tool.risk_level,
            });
        }
    }

    // 任务：项目作用域只列关联到该项目的任务；全局作用域只列未关联项目的任务。
    let tasks = db.with_read(|conn| {
        let rows: Vec<PickerTaskOption> = match scope {
            ContextScope::Project(project) => {
                let mut stmt = conn.prepare(
                    "SELECT t.id, t.title, t.status FROM tasks t \
                     WHERE EXISTS(SELECT 1 FROM workspace_task_links l \
                                  WHERE l.task_id=t.id AND l.project_id=?1) \
                     ORDER BY t.updated_at DESC",
                )?;
                let rows = stmt
                    .query_map([project], |r| {
                        Ok(PickerTaskOption {
                            id: r.get(0)?,
                            title: r.get(1)?,
                            status: r.get(2)?,
                        })
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            }
            ContextScope::Global => {
                let mut stmt = conn.prepare(
                    "SELECT t.id, t.title, t.status FROM tasks t \
                     WHERE NOT EXISTS(SELECT 1 FROM workspace_task_links l WHERE l.task_id=t.id) \
                     ORDER BY t.updated_at DESC",
                )?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok(PickerTaskOption {
                            id: r.get(0)?,
                            title: r.get(1)?,
                            status: r.get(2)?,
                        })
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                rows
            }
        };
        Ok::<_, AppError>(rows)
    })?;

    Ok(PickerOptions {
        knowledge_bases,
        skills,
        mcp_tools,
        tasks,
    })
}

// ── 装配预览（preview）─────────────────────────────────────────────

/// 检查单个绑定资源为何未进入装配包；返回 `None` 表示未发现排除原因。
pub(crate) fn exclusion_for_kb(
    conn: &Connection,
    kb_id: &str,
    scope: ContextScope<'_>,
) -> AppResult<Option<ContextExclusion>> {
    let row = conn
        .query_row(
            "SELECT kind, project_id, workspace_id FROM knowledge_bases WHERE id=?1",
            [kb_id],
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
        return Ok(Some(ContextExclusion {
            kind: "knowledge".into(),
            id: kb_id.into(),
            label: kb_id.into(),
            reason: "缺失：知识库不存在或已被删除".into(),
        }));
    };
    let is_global = kind == "personal" && kb_project.is_none() && kb_workspace.is_none();
    let allowed = match scope {
        ContextScope::Global => is_global,
        ContextScope::Project(project) => {
            is_global
                || kb_project.as_deref() == Some(project)
                || kb_workspace.as_deref() == Some(project)
        }
    };
    Ok(if allowed {
        None
    } else {
        Some(ContextExclusion {
            kind: "knowledge".into(),
            id: kb_id.into(),
            label: kb_id.into(),
            reason: "不在作用域：该知识库不属于当前上下文作用域".into(),
        })
    })
}

pub(crate) fn exclusion_for_skill(
    conn: &Connection,
    skill_id: &str,
    scope: ContextScope<'_>,
) -> AppResult<Option<ContextExclusion>> {
    let row = conn
        .query_row(
            "SELECT name, enabled, missing, scope, project_id, workspace_id, agent_id, access_status \
             FROM capability_skills WHERE id=?1",
            [skill_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? != 0,
                    r.get::<_, i64>(2)? != 0,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, String>(7)?,
                ))
            },
        )
        .optional()?;
    let Some((
        name,
        enabled,
        missing,
        skill_scope,
        skill_project,
        skill_workspace,
        skill_agent,
        access_status,
    )) = row
    else {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: skill_id.into(),
            reason: "缺失：Skill 不存在或已被删除".into(),
        }));
    };
    if !enabled {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "未启用：Skill 已被停用".into(),
        }));
    }
    if missing {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "缺失：Skill 目录已丢失，无法纳入上下文".into(),
        }));
    }
    if access_status == "permission_denied" {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "权限不足：Skill 访问被拒绝，未纳入上下文".into(),
        }));
    }
    // UI 预览没有真实 Agent 身份：agent 级 Skill 不纳入，并注明原因。
    if skill_scope == "agent" {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "UI 预览无 Agent 身份，agent 级 Skill 未纳入".into(),
        }));
    }
    let access = super::skills::SkillAccessContext {
        project_id: scope.project_id(),
        workspace_id: scope.project_id(),
        agent_row_id: None,
    };
    if !super::skills::is_applicable(
        &skill_scope,
        skill_project.as_deref(),
        skill_workspace.as_deref(),
        skill_agent.as_deref(),
        &access,
    ) {
        return Ok(Some(ContextExclusion {
            kind: "skill".into(),
            id: skill_id.into(),
            label: name,
            reason: "不在作用域：Skill 不属于当前项目/全局作用域".into(),
        }));
    }
    Ok(None)
}

pub(crate) fn exclusion_for_mcp_tool(
    conn: &Connection,
    tool_ref: &McpToolRef,
) -> AppResult<Option<ContextExclusion>> {
    let row = conn
        .query_row(
            "SELECT name, enabled, tools_json FROM external_mcp_servers WHERE id=?1",
            [&tool_ref.server_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? != 0,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    let Some((server_name, enabled, tools_json)) = row else {
        return Ok(Some(ContextExclusion {
            kind: "mcp".into(),
            id: format!("{}:{}", tool_ref.server_id, tool_ref.tool_name),
            label: tool_ref.tool_name.clone(),
            reason: "缺失：外部 MCP Server 不存在".into(),
        }));
    };
    if !enabled {
        return Ok(Some(ContextExclusion {
            kind: "mcp".into(),
            id: format!("{}:{}", tool_ref.server_id, tool_ref.tool_name),
            label: format!("{server_name} / {}", tool_ref.tool_name),
            reason: "未启用：Server 已禁用，工具不可用".into(),
        }));
    }
    let tools: Vec<serde_json::Value> = serde_json::from_str(&tools_json).unwrap_or_default();
    let found = tools
        .iter()
        .any(|t| t.get("name").and_then(|v| v.as_str()) == Some(tool_ref.tool_name.as_str()));
    Ok(if found {
        None
    } else {
        Some(ContextExclusion {
            kind: "mcp".into(),
            id: format!("{}:{}", tool_ref.server_id, tool_ref.tool_name),
            label: format!("{server_name} / {}", tool_ref.tool_name),
            reason: "缺失：工具快照不存在（Server 可能已变更），请重新测试连接".into(),
        })
    })
}

pub(crate) fn exclusion_for_task(
    conn: &Connection,
    task_id: &str,
    scope: ContextScope<'_>,
) -> AppResult<Option<ContextExclusion>> {
    let row = conn
        .query_row("SELECT title FROM tasks WHERE id=?1", [task_id], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    let Some(title) = row else {
        return Ok(Some(ContextExclusion {
            kind: "task".into(),
            id: task_id.into(),
            label: task_id.into(),
            reason: "缺失：任务不存在或已被删除".into(),
        }));
    };
    let linked: Vec<String> = {
        let mut stmt =
            conn.prepare("SELECT project_id FROM workspace_task_links WHERE task_id=?1")?;
        let rows = stmt.query_map([task_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let allowed = match scope {
        ContextScope::Global => linked.is_empty(),
        ContextScope::Project(project) => linked.iter().any(|p| p == project),
    };
    Ok(if allowed {
        None
    } else {
        Some(ContextExclusion {
            kind: "task".into(),
            id: task_id.into(),
            label: title,
            reason: "不在作用域：任务不属于当前上下文作用域".into(),
        })
    })
}

/// 装配预览：调用真实装配逻辑，返回 Profile 标识、段落、来源、排除原因与预算。
///
/// 预览不带 Agent 身份（agent 级 Skill 在此处标注排除）；`agent_access::context` 的
/// Agent 会话上下文注入职责不在本模块内。
pub fn preview_impl(
    db: &Db,
    id: Option<&str>,
    project_id: Option<&str>,
    query: Option<&str>,
    max_chars: Option<usize>,
) -> AppResult<AssemblyPreview> {
    let id = id.map(str::trim).filter(|v| !v.is_empty());
    let project_id = project_id.map(str::trim).filter(|v| !v.is_empty());

    let profile = match id {
        Some(id) => read_context_optional(db, id)?,
        None => None,
    };
    let profile_id = profile.as_ref().map(|p| p.id.clone());
    let profile_name = profile.as_ref().map(|p| p.name.clone()).unwrap_or_default();
    let effective_project = profile
        .as_ref()
        .and_then(|p| p.project_id.clone())
        .or_else(|| project_id.map(str::to_string));

    // 真实装配；若装配被拒绝（孤儿化 / 跨项目漂移等），预览返回空装配并把拒绝原因列入排除项。
    let assemble = assemble_impl(db, id, None, project_id, None, query, max_chars);
    let (bundle, blocked_message) = match assemble {
        Ok(bundle) => (bundle, None),
        Err(err) => (
            ContextBundle {
                sections: Vec::new(),
                total_chars: 0,
                truncated: false,
                sources: Vec::new(),
            },
            Some(truncate_chars(&err.to_string(), 500)),
        ),
    };

    let scope = ContextScope::from_project(effective_project.as_deref());
    let mut excluded = Vec::new();

    if let Some(message) = blocked_message {
        excluded.push(ContextExclusion {
            kind: "assembly".into(),
            id: String::new(),
            label: "装配被拒绝".into(),
            reason: message,
        });
    }

    if let Some(profile) = &profile {
        db.with_read(|conn| {
            for kb_id in &profile.config.kb_ids {
                if let Some(item) = exclusion_for_kb(conn, kb_id, scope)? {
                    excluded.push(item);
                }
            }
            for skill_id in &profile.config.skill_ids {
                if let Some(item) = exclusion_for_skill(conn, skill_id, scope)? {
                    excluded.push(item);
                }
            }
            for tool_ref in &profile.config.mcp_tools {
                if let Some(item) = exclusion_for_mcp_tool(conn, tool_ref)? {
                    excluded.push(item);
                }
            }
            for task_id in &profile.config.task_ids {
                if let Some(item) = exclusion_for_task(conn, task_id, scope)? {
                    excluded.push(item);
                }
            }
            Ok::<_, AppError>(())
        })?;
    }

    Ok(finish_preview(profile_id, profile_name, None, effective_project, bundle, excluded, max_chars.unwrap_or(12_000)))
}

pub(super) fn finish_preview(
    profile_id: Option<String>,
    profile_name: String,
    profile_source: Option<TaskProfileSource>,
    project_id: Option<String>,
    bundle: ContextBundle,
    mut excluded: Vec<ContextExclusion>,
    max_chars: usize,
) -> AssemblyPreview {
    if bundle.truncated {
        excluded.push(ContextExclusion {
            kind: "budget".into(),
            id: String::new(),
            label: "上下文预算".into(),
            reason: "部分内容因上下文预算上限被截断，未完整纳入装配包".into(),
        });
    }

    let max = max_chars.clamp(200, MAX_CONTEXT_CHARS_LIMIT);
    let budget = ContextBudget {
        max_chars: max,
        used_chars: bundle.total_chars,
        truncated: bundle.truncated,
        sections: bundle
            .sections
            .iter()
            .map(|s| ContextBudgetSection {
                kind: s.kind.clone(),
                chars: s.chars,
            })
            .collect(),
    };

    AssemblyPreview {
        profile_id,
        profile_source,
        profile_name,
        project_id,
        sections: bundle.sections,
        sources: bundle.sources,
        excluded,
        budget,
        generated_at: now_iso(),
    }
}
