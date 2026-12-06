//! 桌面任务预览和 MCP 共用生效配置；外部 Agent 仍由 MCP 按授权裁剪。

use super::*;
use crate::capability::skills::{SkillAccessContext, SkillSummary};

pub(crate) struct ResolvedTaskContext {
    pub profile_id: Option<String>,
    pub profile_name: String,
    pub source: TaskProfileSource,
    pub config: ContextConfig,
    pub title: String,
    pub excluded: Vec<ContextExclusion>,
}

impl ResolvedTaskContext {
    pub fn search_query(&self, query: Option<&str>) -> String {
        query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.title)
            .chars()
            .take(200)
            .collect()
    }
}

pub(crate) fn resolve_task_context(
    db: &Db,
    task_id: &str,
    project: Option<&str>,
    applicable: &[SkillSummary],
) -> AppResult<ResolvedTaskContext> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        // 项目由入口确定。每次读取重新核验任务归属，避免沿用已解绑的项目或孤儿配置。
        let title = tx.query_row(
            "SELECT title FROM tasks t WHERE t.id=?1 AND (
                (?2 IS NULL AND NOT EXISTS (SELECT 1 FROM workspace_task_links WHERE task_id=t.id))
                OR EXISTS (SELECT 1 FROM workspace_task_links WHERE task_id=t.id AND project_id=?2))",
            params![task_id, project], |r| r.get::<_, String>(0),
        ).optional()?.ok_or_else(|| AppError::NotFound("任务不存在或不可访问".into()))?;
        let selected = tx.query_row(
            "SELECT c.id, c.name, c.config_json, b.task_id IS NOT NULL
             FROM capability_contexts c LEFT JOIN capability_context_task_bindings b
               ON b.profile_id=c.id AND b.task_id=?1 AND b.project_id IS c.project_id
             WHERE c.project_id IS ?2 AND (?2 IS NOT NULL OR (c.scope_kind='global' AND c.orphan_project_id IS NULL))
               AND (b.task_id IS NOT NULL OR c.is_default=1)
             ORDER BY (b.task_id IS NOT NULL) DESC LIMIT 1",
            params![task_id, project],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, bool>(3)?)),
        ).optional()?;
        let (profile_id, profile_name, source, mut config) = match selected {
            Some((id, name, raw, bound)) => {
                let source = if bound { TaskProfileSource::TaskBinding }
                    else if project.is_some() { TaskProfileSource::ProjectDefault }
                    else { TaskProfileSource::GlobalDefault };
                let config = serde_json::from_str(&raw)
                    .map_err(|_| AppError::Validation("任务使用的上下文配置无法读取".into()))?;
                (Some(id), name, source, config)
            }
            None => {
                let mut stmt = tx.prepare("SELECT id FROM knowledge_bases
                    WHERE project_id=?1 OR workspace_id=?1 ORDER BY favorite DESC, updated_at DESC, id LIMIT ?2")?;
                let kb_ids = stmt.query_map(params![project, MAX_KB_IDS as i64], |r| r.get(0))?
                    .collect::<Result<Vec<String>, _>>()?;
                let skill_ids = applicable.iter().take(MAX_SKILL_IDS).map(|s| s.id.clone()).collect();
                (None, String::new(), TaskProfileSource::SafeDefault, ContextConfig {
                    kb_ids, skill_ids, ..Default::default()
                })
            }
        };
        // 当前任务也占一项预算，优先于配置附带的其他任务。
        config.task_ids.retain(|id| id != task_id);
        config.task_ids.insert(0, task_id.to_string());
        let scope = ContextScope::from_project(project);
        let mut excluded = Vec::new();
        retain_visible(&mut config.kb_ids, &mut excluded, |id| {
            picker::exclusion_for_kb(&tx, id, scope)
        })?;
        retain_visible(&mut config.task_ids, &mut excluded, |id| {
            picker::exclusion_for_task(&tx, id, scope)
        })?;
        retain_visible(&mut config.mcp_tools, &mut excluded, |tool| {
            picker::exclusion_for_mcp_tool(&tx, tool)
        })?;
        if config.task_ids.len() > MAX_TASK_IDS {
            for id in config.task_ids.drain(MAX_TASK_IDS..) {
                excluded.push(ContextExclusion {
                    kind: "task".into(),
                    label: id.clone(),
                    id,
                    reason: format!("任务已达 {MAX_TASK_IDS} 项上限，当前任务优先"),
                });
            }
        }
        tx.commit()?;
        Ok(ResolvedTaskContext { profile_id, profile_name, source, config, title, excluded })
    })
}

pub fn task_preview_impl(
    db: &Db,
    task_id: &str,
    project: Option<&str>,
    query: Option<&str>,
    max_chars: Option<usize>,
) -> AppResult<AssemblyPreview> {
    let access = SkillAccessContext {
        project_id: project,
        workspace_id: project,
        agent_row_id: None,
    };
    let applicable = db.with_read(|conn| skills::list_applicable_conn(conn, &access))?;
    let mut resolved = resolve_task_context(db, task_id, project, &applicable)?;
    let query = resolved.search_query(query);
    let max = max_chars.unwrap_or(8000);
    let scope = ContextScope::from_project(project);
    db.with_read(|conn| {
        retain_visible(
            &mut resolved.config.skill_ids,
            &mut resolved.excluded,
            |id| picker::exclusion_for_skill(conn, id, scope),
        )
    })?;
    let bundle = assemble_impl(
        db,
        None,
        Some(resolved.config),
        project,
        None,
        Some(&query),
        Some(max),
    )?;
    Ok(picker::finish_preview(
        resolved.profile_id,
        resolved.profile_name,
        Some(resolved.source),
        project.map(str::to_string),
        bundle,
        resolved.excluded,
        max,
    ))
}

fn retain_visible<T>(
    items: &mut Vec<T>,
    excluded: &mut Vec<ContextExclusion>,
    mut check: impl FnMut(&T) -> AppResult<Option<ContextExclusion>>,
) -> AppResult<()> {
    for item in std::mem::take(items) {
        match check(&item)? {
            Some(reason) => excluded.push(reason),
            None => items.push(item),
        }
    }
    Ok(())
}
