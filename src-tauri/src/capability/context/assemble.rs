//! 上下文装配与预算。

use super::*;

pub(crate) struct Budget {
    max: usize,
    used: usize,
    truncated: bool,
}

impl Budget {
    pub(crate) fn take(&mut self, text: &str) -> Option<String> {
        if self.used >= self.max {
            self.truncated = true;
            return None;
        }
        let remaining = self.max - self.used;
        let count = text.chars().count();
        if count <= remaining {
            self.used += count;
            return Some(text.to_string());
        }
        self.truncated = true;
        let excerpt = truncate_chars(text, remaining);
        self.used += excerpt.chars().count();
        Some(excerpt)
    }
}

pub(crate) fn push_section(
    sections: &mut Vec<BundleSection>,
    sources: &mut Vec<BundleSource>,
    budget: &mut Budget,
    kind: &str,
    title: &str,
    items: Vec<(BundleItem, Option<String>)>,
) {
    let mut kept = Vec::new();
    let mut chars = 0usize;
    for (item, path) in items {
        let Some(excerpt) = budget.take(&item.excerpt) else {
            break;
        };
        let chars_item = excerpt.chars().count();
        chars += chars_item;
        sources.push(BundleSource {
            kind: kind.to_string(),
            id: item.id.clone(),
            label: item.title.clone(),
            path,
        });
        kept.push(BundleItem {
            excerpt,
            chars: chars_item,
            ..item
        });
    }
    if !kept.is_empty() {
        sections.push(BundleSection {
            kind: kind.to_string(),
            title: title.to_string(),
            items: kept,
            chars,
        });
    }
}

/// 读取 Profile，不存在返回 `None`；其他错误（含数据库错误）原样上抛。
pub(crate) fn read_context_optional(db: &Db, id: &str) -> AppResult<Option<ContextProfile>> {
    match get_impl(db, id) {
        Ok(profile) => Ok(Some(profile)),
        Err(AppError::NotFound(_)) => Ok(None),
        Err(err) => Err(err),
    }
}

pub fn assemble_impl(
    db: &Db,
    id: Option<&str>,
    config: Option<ContextConfig>,
    project_id: Option<&str>,
    agent_row_id: Option<&str>,
    query: Option<&str>,
    max_chars: Option<usize>,
) -> AppResult<ContextBundle> {
    let id = id.map(str::trim).filter(|v| !v.is_empty());
    let requested_project = project_id.map(str::trim).filter(|v| !v.is_empty());
    // 草稿装配（UI 预览）：`config` 代表调用方当前看到的草稿配置，**必须优先于**
    // 库内已保存的 config_json，否则「改完规则/知识库/项目立刻预览」会看到旧结果。
    // `id` 在草稿路径只用于确认 Profile 是否存在并读取其归属项目。
    // 按 ID 装配（MCP / CLI 等无草稿调用方）仍读库内配置，行为不变。
    let draft_mode = config.is_some();
    let (config, profile_project, profile_orphaned, orphan_project_id): (
        ContextConfig,
        Option<String>,
        bool,
        Option<String>,
    ) = match config {
        Some(draft) => {
            let saved = match id {
                Some(id) => read_context_optional(db, id)?,
                None => None,
            };
            match saved {
                Some(profile) => (
                    draft,
                    profile.project_id,
                    profile.scope_kind == "orphaned",
                    profile.orphan_project_id,
                ),
                None => (draft, None, false, None),
            }
        }
        None => match id {
            Some(id) => {
                let profile = get_impl(db, id)?;
                (
                    profile.config,
                    profile.project_id,
                    profile.scope_kind == "orphaned",
                    profile.orphan_project_id,
                )
            }
            None => {
                return Err(AppError::Validation(
                    "装配上下文需要配置 id 或临时 config".into(),
                ))
            }
        },
    };
    // 孤儿 Profile（原项目已删除）绝不能退化成全局上下文：按 ID 装配直接拒绝；
    // 草稿装配只有在调用方明确选定新项目时才允许（即重新绑定的预览）。
    if profile_orphaned && !(draft_mode && requested_project.is_some()) {
        return Err(AppError::Validation(format!(
            "上下文配置所属项目已删除（{}），请重新绑定项目后再装配",
            orphan_project_id.unwrap_or_default()
        )));
    }
    // 草稿自带作用域：调用方在草稿里改过项目归属时必须按新项目重新校验，
    // 因此草稿路径以请求项目为准（不要求与已保存 Profile 的项目一致，
    // 但项目本身必须真实存在，跨项目资源仍由 validate_config 拒绝）。
    // 只有「按 ID 装配已保存 Profile」才要求两者一致，避免上下文错位。
    let project: Option<String> = if draft_mode {
        requested_project.map(str::to_string)
    } else {
        match (profile_project.as_deref(), requested_project) {
            (Some(saved), Some(requested)) if saved != requested => {
                return Err(AppError::Validation(
                    "上下文配置的项目与请求项目不一致，请先保存后再装配".into(),
                ))
            }
            (Some(saved), _) => Some(saved.to_string()),
            (None, requested) => requested.map(str::to_string),
        }
    };
    let scope = ContextScope::from_project(project.as_deref());

    // 装配前重新判定：保存时通过不代表资源仍有权限（项目删除 / 资源移动 / 共享撤销）。
    db.with_read(|conn| {
        if let Some(project) = scope.project_id() {
            check_project(conn, Some(project))?;
        }
        validate_config(conn, &config, scope, agent_row_id)
    })?;

    let query = query.map(str::trim).filter(|v| !v.is_empty());
    if let Some(q) = query {
        if q.chars().count() > 200 {
            return Err(AppError::Validation("查询词超过 200 字符".into()));
        }
    }
    let max = max_chars
        .unwrap_or(12_000)
        .clamp(200, MAX_CONTEXT_CHARS_LIMIT);
    let mut budget = Budget {
        max,
        used: 0,
        truncated: false,
    };
    let mut sections = Vec::new();
    let mut sources = Vec::new();

    // 1) 规则
    if !config.rules.trim().is_empty() {
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "rules",
            "项目规则",
            vec![(
                BundleItem {
                    id: "rules".into(),
                    title: "规则与角色".into(),
                    source: "上下文配置".into(),
                    excerpt: config.rules.trim().to_string(),
                    chars: 0,
                },
                None,
            )],
        );
    }

    // 2) 知识
    if !config.kb_ids.is_empty() {
        let items: Vec<(BundleItem, Option<String>)> = db.with_read(|conn| {
            if let Some(q) = query {
                // 复用知识库检索（不在本模块复制检索逻辑）；项目作用域下检索本身
                // 就会排除其他项目私有库和未关联的全局文档。
                let page = super::knowledge::search_in_conn(
                    conn,
                    q,
                    &config.kb_ids,
                    None,
                    scope.project_id(),
                    8,
                    0,
                )?;
                Ok(page
                    .hits
                    .into_iter()
                    .map(|hit| {
                        (
                            BundleItem {
                                id: hit.doc_id,
                                title: hit.title,
                                source: format!("知识库：{}", hit.kb_name),
                                excerpt: hit.snippet,
                                chars: 0,
                            },
                            hit.source_path,
                        )
                    })
                    .collect())
            } else {
                let placeholders = vec!["?"; config.kb_ids.len()].join(",");
                let project_param = config.kb_ids.len() + 1;
                // 项目作用域下知识正文也必须按同一口径过滤：全局库只取明确关联到
                // 该项目的文档，其他项目私有内容不会进入装配包。
                let sql = format!(
                    "SELECT d.id, d.title, d.source_path, kb.name, substr(d.content, 1, 400) \
                     FROM knowledge_documents d JOIN knowledge_bases kb ON kb.id=d.kb_id \
                     WHERE d.kb_id IN ({placeholders}) AND d.status='indexed' \
                       AND (?{project_param} IS NULL OR {}) \
                     ORDER BY d.updated_at DESC LIMIT 8",
                    super::knowledge::project_doc_visibility("d", "kb", project_param)
                );
                let mut stmt = conn.prepare(&sql)?;
                let mut refs: Vec<&dyn rusqlite::ToSql> = config
                    .kb_ids
                    .iter()
                    .map(|v| v as &dyn rusqlite::ToSql)
                    .collect();
                let project_value = scope.project_id();
                refs.push(&project_value);
                let rows = stmt.query_map(refs.as_slice(), |r| {
                    let id: String = r.get(0)?;
                    let title: String = r.get(1)?;
                    let path: Option<String> = r.get(2)?;
                    let kb_name: String = r.get(3)?;
                    let excerpt: String = r.get(4)?;
                    Ok((
                        BundleItem {
                            id,
                            title,
                            source: format!("知识库：{kb_name}"),
                            excerpt: excerpt.replace('\n', " "),
                            chars: 0,
                        },
                        path,
                    ))
                })?;
                rows.collect::<Result<Vec<_>, _>>().map_err(AppError::from)
            }
        })?;
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "knowledge",
            "相关知识",
            items,
        );
    }

    // 3) Skill（只列启用、未丢失且作用域匹配的绑定项）
    if !config.skill_ids.is_empty() {
        let access = super::skills::SkillAccessContext {
            project_id: scope.project_id(),
            // 现有 Workspace 身份复用 workspace_projects.id，与项目同源。
            workspace_id: scope.project_id(),
            // 预览（UI）没有具体 Agent 身份：agent 级 Skill 不进入预览；
            // MCP 真实装配路径由调用方传入身份。
            agent_row_id,
        };
        let items: Vec<(BundleItem, Option<String>)> = db.with_read(|conn| {
            let mut out = Vec::new();
            for id in &config.skill_ids {
                let row = conn
                    .query_row(
                        "SELECT name, description, source_path, content, enabled, missing, \
                                scope, project_id, workspace_id, agent_id \
                         FROM capability_skills WHERE id=?1",
                        [id],
                        |r| {
                            Ok((
                                r.get::<_, String>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, String>(2)?,
                                r.get::<_, String>(3)?,
                                r.get::<_, i64>(4)? != 0,
                                r.get::<_, i64>(5)? != 0,
                                r.get::<_, String>(6)?,
                                r.get::<_, Option<String>>(7)?,
                                r.get::<_, Option<String>>(8)?,
                                r.get::<_, Option<String>>(9)?,
                            ))
                        },
                    )
                    .optional()?;
                let Some((
                    name,
                    description,
                    path,
                    content,
                    enabled,
                    missing,
                    skill_scope,
                    skill_project,
                    skill_workspace,
                    skill_agent,
                )) = row
                else {
                    continue;
                };
                if !enabled || missing {
                    continue;
                }
                if !super::skills::is_applicable(
                    &skill_scope,
                    skill_project.as_deref(),
                    skill_workspace.as_deref(),
                    skill_agent.as_deref(),
                    &access,
                ) {
                    continue;
                }
                let excerpt = if description.trim().is_empty() {
                    truncate_chars(&content, 600)
                } else {
                    truncate_chars(
                        &format!("{description}\n{}", truncate_chars(&content, 500)),
                        700,
                    )
                };
                out.push((
                    BundleItem {
                        id: id.clone(),
                        title: name,
                        source: "Skill".into(),
                        excerpt,
                        chars: 0,
                    },
                    Some(path),
                ));
            }
            Ok(out)
        })?;
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "skills",
            "适用 Skill",
            items,
        );
    }

    // 4) MCP 工具（只列已启用 Server 的已发现工具；工具不存在时如实说明）
    if !config.mcp_tools.is_empty() {
        let items: Vec<(BundleItem, Option<String>)> = db.with_read(|conn| {
            let mut out = Vec::new();
            for tool_ref in &config.mcp_tools {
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
                    continue;
                };
                if !enabled {
                    continue;
                }
                let tools: Vec<serde_json::Value> =
                    serde_json::from_str(&tools_json).unwrap_or_default();
                let found = tools
                    .into_iter()
                    .find(|t| t.get("name").and_then(|v| v.as_str()) == Some(&tool_ref.tool_name));
                let excerpt = match found {
                    Some(tool) => {
                        let description = tool
                            .get("description")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let schema = tool
                            .get("inputSchema")
                            .cloned()
                            .unwrap_or(serde_json::json!({}));
                        truncate_chars(
                            &format!(
                                "{}\n参数结构：{}",
                                description,
                                truncate_chars(&schema.to_string(), 1200)
                            ),
                            1400,
                        )
                    }
                    None => "工具快照不存在（Server 可能已变更），请重新测试连接".to_string(),
                };
                out.push((
                    BundleItem {
                        id: format!("{}:{}", tool_ref.server_id, tool_ref.tool_name),
                        title: format!("{server_name} / {}", tool_ref.tool_name),
                        source: "外部 MCP".into(),
                        excerpt,
                        chars: 0,
                    },
                    None,
                ));
            }
            Ok(out)
        })?;
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "mcp",
            "可用 MCP 工具",
            items,
        );
    }

    // 5) 任务（项目作用域下只装配确属该项目的任务；全局作用域排除项目私有任务）
    if !config.task_ids.is_empty() {
        let items: Vec<(BundleItem, Option<String>)> = db.with_read(|conn| {
            let mut out = Vec::new();
            for id in &config.task_ids {
                let row = match scope {
                    ContextScope::Global => conn
                        .query_row(
                            "SELECT title, status, priority, description FROM tasks t WHERE t.id=?1 \
                             AND NOT EXISTS(SELECT 1 FROM workspace_task_links l WHERE l.task_id=t.id)",
                            [id],
                            |r| {
                                Ok((
                                    r.get::<_, String>(0)?,
                                    r.get::<_, String>(1)?,
                                    r.get::<_, i64>(2)?,
                                    r.get::<_, String>(3)?,
                                ))
                            },
                        )
                        .optional()?,
                    ContextScope::Project(project) => conn
                        .query_row(
                            "SELECT title, status, priority, description FROM tasks t WHERE t.id=?1 \
                             AND EXISTS(SELECT 1 FROM workspace_task_links l \
                                         WHERE l.task_id=t.id AND l.project_id=?2)",
                            params![id, project],
                            |r| {
                                Ok((
                                    r.get::<_, String>(0)?,
                                    r.get::<_, String>(1)?,
                                    r.get::<_, i64>(2)?,
                                    r.get::<_, String>(3)?,
                                ))
                            },
                        )
                        .optional()?,
                };
                let Some((title, status, priority, description)) = row else {
                    continue;
                };
                out.push((
                    BundleItem {
                        id: id.clone(),
                        title,
                        source: format!("任务（{status}，优先级 {priority}）"),
                        excerpt: truncate_chars(&description, 300),
                        chars: 0,
                    },
                    None,
                ));
            }
            Ok(out)
        })?;
        push_section(
            &mut sections,
            &mut sources,
            &mut budget,
            "tasks",
            "关联任务",
            items,
        );
    }

    // 项目名只作为来源说明，不复制项目数据。
    if let Some(project_id) = scope.project_id() {
        if let Ok(name) = db.with_read(|conn| {
            conn.query_row(
                "SELECT name FROM workspace_projects WHERE id=?1",
                [project_id],
                |r| r.get::<_, String>(0),
            )
            .map_err(AppError::from)
        }) {
            sources.push(BundleSource {
                kind: "project".into(),
                id: project_id.to_string(),
                label: name,
                path: None,
            });
        }
    }

    Ok(ContextBundle {
        sections,
        total_chars: budget.used,
        truncated: budget.truncated,
        sources,
    })
}
