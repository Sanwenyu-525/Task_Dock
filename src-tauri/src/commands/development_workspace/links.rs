//! 开发项目摘要、显式关联表读写与任务接续。

use super::*;

// ── E1：开发项目关联摘要 ──────────────────────────────────────────────

/// 关联到本开发项目的一个开发仓库（**只含库内事实**，不做 Git 探测）。
///
/// 拆出这一层是为了让「摘要」「风险探测」「台账解析」共用同一份仓库清单，
/// 同时避免重复探测：摘要需要分支摘要，风险探测需要逐文件改动，各取所需。
#[derive(Clone, Debug)]
pub struct DwsDevProjectBase {
    pub dev_project_id: String,
    pub name: String,
    pub root_path: String,
    pub note: String,
    pub link_origin: String,
}

pub fn dev_project_bases(conn: &Connection, project_id: &str) -> AppResult<Vec<DwsDevProjectBase>> {
    let weak: Option<String> = conn
        .query_row(
            "SELECT dev_project_id FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();

    // 收集 (dev_project_id, link_origin)，按 ID 去重，weak_ref 优先。
    let mut collected: Vec<(String, String)> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    if let Some(id) = weak {
        if !id.is_empty() && seen.insert(id.clone()) {
            collected.push((id, "weak_ref".to_string()));
        }
    }
    let mut stmt = conn.prepare(
        "SELECT dev_project_id FROM dws_task_links
         WHERE project_id = ?1 AND dev_project_id IS NOT NULL",
    )?;
    let links = stmt.query_map(params![project_id], |r| r.get::<_, Option<String>>(0))?;
    for l in links {
        if let Some(id) = l.map_err(AppError::from)? {
            if seen.insert(id.clone()) {
                collected.push((id, "manual".to_string()));
            }
        }
    }

    let mut out = Vec::new();
    for (id, origin) in collected {
        let row: Option<(String, String, String)> = conn
            .query_row(
                "SELECT name, root_path, note FROM dev_projects WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let (name, root_path, note) = match row {
            Some((n, p, note)) => (n, p, note),
            // 弱引用目标已删除：保留占位行，exists=false，不伪造名称/路径。
            None => (id.clone(), String::new(), String::new()),
        };
        out.push(DwsDevProjectBase {
            dev_project_id: id,
            name,
            root_path,
            note,
            link_origin: origin,
        });
    }
    Ok(out)
}

pub fn dev_project_refs(conn: &Connection, project_id: &str) -> AppResult<Vec<DwsDevProjectRef>> {
    let mut out = Vec::new();
    for base in dev_project_bases(conn, project_id)? {
        let exists = !base.root_path.is_empty() && Path::new(&base.root_path).is_dir();
        let git = if exists {
            git::probe(&base.root_path)
        } else {
            DevGitInfo {
                status: DevGitStatus::PathMissing,
                branch: None,
                detached: false,
                is_worktree: false,
                main_repo_path: None,
                head_sha: None,
                dirty_count: None,
                probed_at: now_iso(),
            }
        };
        out.push(DwsDevProjectRef {
            dev_project_id: base.dev_project_id,
            name: base.name,
            root_path: base.root_path,
            exists,
            note: base.note,
            link_origin: base.link_origin,
            git,
        });
    }
    Ok(out)
}

#[derive(Clone, Debug)]
struct TaskSource {
    origins: Vec<String>,
    plan_phase_id: Option<String>,
    plan_phase_current: bool,
}

impl TaskSource {
    fn add_origin(&mut self, origin: &str) {
        if !self.origins.iter().any(|item| item == origin) {
            self.origins.push(origin.to_string());
        }
    }
}

fn collect_task_source<'a>(
    collected: &'a mut Vec<(String, TaskSource)>,
    index: &mut std::collections::HashMap<String, usize>,
    task_id: String,
) -> &'a mut TaskSource {
    let pos = *index.entry(task_id.clone()).or_insert_with(|| {
        collected.push((
            task_id,
            TaskSource {
                origins: Vec::new(),
                plan_phase_id: None,
                plan_phase_current: false,
            },
        ));
        collected.len() - 1
    });
    &mut collected[pos].1
}

pub fn task_refs(conn: &Connection, project_id: &str) -> AppResult<Vec<DwsTaskRef>> {
    let active_plan_id: Option<String> = conn
        .query_row(
            "SELECT active_plan_id FROM workspace_projects WHERE id = ?1",
            params![project_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten()
        .filter(|id| !id.trim().is_empty());

    // 当前有效计划里的阶段集合：只用于标注 plan_phase_current，不把旧计划阶段隐藏。
    let mut active_phases: std::collections::HashSet<String> = std::collections::HashSet::new();
    if let Some(plan_id) = active_plan_id.as_deref() {
        let mut stmt = conn.prepare(
            "SELECT id FROM planning_milestones
             WHERE project_id = ?1 AND kind = 'phase'",
        )?;
        let rows = stmt.query_map(params![plan_id], |r| r.get::<_, String>(0))?;
        for row in rows {
            active_phases.insert(row.map_err(AppError::from)?);
        }
    }

    let mut collected: Vec<(String, TaskSource)> = Vec::new();
    let mut index: std::collections::HashMap<String, usize> = std::collections::HashMap::new();

    // 来源 1：Project Hub 计划阶段关联（task_plan_links）。空 phase 仍算计划来源。
    let mut stmt = conn.prepare(
        "SELECT task_id, phase_id FROM task_plan_links
         WHERE project_id = ?1
         ORDER BY created_at, rowid",
    )?;
    let plan = stmt.query_map(params![project_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in plan {
        let (task_id, phase_id) = row.map_err(AppError::from)?;
        let source = collect_task_source(&mut collected, &mut index, task_id);
        source.add_origin("plan");
        let phase = phase_id.trim();
        if source.plan_phase_id.is_none() && !phase.is_empty() {
            source.plan_phase_id = Some(phase.to_string());
            source.plan_phase_current = active_phases.contains(phase);
        } else if source.plan_phase_id.is_some()
            && !source.plan_phase_current
            && active_phases.contains(phase)
        {
            // 同一任务同时挂在旧计划阶段与当前阶段时，优先显示当前阶段归属。
            source.plan_phase_id = Some(phase.to_string());
            source.plan_phase_current = true;
        }
    }

    // 来源 2：通用工作空间任务关联。
    let mut stmt = conn.prepare(
        "SELECT task_id FROM workspace_task_links WHERE project_id = ?1
         ORDER BY created_at, rowid",
    )?;
    let ws = stmt.query_map(params![project_id], |r| r.get::<_, String>(0))?;
    for w in ws {
        let tid = w.map_err(AppError::from)?;
        collect_task_source(&mut collected, &mut index, tid).add_origin("workspace_link");
    }

    // 来源 3：开发工作空间手工关联（弱引用，目标删除后仍保留）。
    let mut stmt = conn.prepare(
        "SELECT task_id FROM dws_task_links
         WHERE project_id = ?1 AND task_id <> ''
         ORDER BY created_at, rowid",
    )?;
    let ls = stmt.query_map(params![project_id], |r| r.get::<_, String>(0))?;
    for l in ls {
        let tid = l.map_err(AppError::from)?;
        collect_task_source(&mut collected, &mut index, tid).add_origin("manual");
    }

    let mut out = Vec::new();
    for (task_id, source) in collected {
        let row: Option<(String, String, i64, Option<String>)> = conn
            .query_row(
                "SELECT title, status, priority, due_at FROM tasks WHERE id = ?1",
                params![task_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let (title, status, priority, due_at) = match row {
            Some(t) => t,
            None => (task_id.clone(), "missing".to_string(), 2, None),
        };
        let link_origin = source
            .origins
            .first()
            .cloned()
            .unwrap_or_else(|| "manual".to_string());
        out.push(DwsTaskRef {
            task_id,
            title,
            status,
            priority,
            due_at,
            link_origin,
            link_origins: source.origins,
            plan_phase_id: source.plan_phase_id,
            plan_phase_current: source.plan_phase_current,
        });
    }
    Ok(out)
}

pub fn dws_development_summary_impl(db: &Db, project_id: &str) -> AppResult<DwsDevelopmentSummary> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("project_id 不能为空".into()));
    }
    db.with_read(|conn| {
        let (_, status) = ensure_development_project(conn, project_id, false)?;
        let row: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT name, dev_project_id FROM workspace_projects WHERE id = ?1",
                params![project_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (name, weak_dev_project_id) =
            row.ok_or_else(|| AppError::NotFound(format!("工作空间项目不存在: {project_id}")))?;
        let dev_projects = dev_project_refs(conn, project_id)?;
        let tasks = task_refs(conn, project_id)?;
        Ok(DwsDevelopmentSummary {
            project_id: project_id.to_string(),
            project_name: name,
            kind: "development".to_string(),
            archived: status != "active",
            weak_dev_project_id,
            dev_projects,
            tasks,
        })
    })
}

// ── E1/E2/E3：显式关联表读写 ──────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
pub fn dws_task_link_save_impl(
    db: &Db,
    project_id: &str,
    task_id: Option<String>,
    dev_project_id: Option<String>,
    handoff_pack_id: Option<String>,
    build_id: Option<String>,
    acceptance_record_id: Option<String>,
    note: Option<String>,
) -> AppResult<DwsTaskLink> {
    db.with_transaction(|conn| {
        dws_task_link_save_in_conn(
            conn,
            project_id,
            task_id,
            dev_project_id,
            handoff_pack_id,
            build_id,
            acceptance_record_id,
            note,
            false,
        )
    })
}

#[allow(clippy::too_many_arguments)]
pub fn dws_task_link_save_in_conn(
    conn: &Connection,
    project_id: &str,
    task_id: Option<String>,
    dev_project_id: Option<String>,
    handoff_pack_id: Option<String>,
    build_id: Option<String>,
    acceptance_record_id: Option<String>,
    note: Option<String>,
    create_only: bool,
) -> AppResult<DwsTaskLink> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("project_id 不能为空".into()));
    }
    let task_id = task_id.unwrap_or_default().trim().to_string();
    let dev_project_id = trim_optional(dev_project_id);
    let handoff_pack_id = handoff_pack_id.unwrap_or_default().trim().to_string();
    let build_id = build_id.unwrap_or_default().trim().to_string();
    let acceptance_record_id = acceptance_record_id.unwrap_or_default().trim().to_string();
    let note = note.unwrap_or_default().trim().to_string();
    if note.chars().count() > MAX_NOTE_CHARS {
        return Err(AppError::Validation("备注超过长度上限".into()));
    }
    if task_id.is_empty()
        && dev_project_id.is_none()
        && handoff_pack_id.is_empty()
        && build_id.is_empty()
        && acceptance_record_id.is_empty()
    {
        return Err(AppError::Validation(
            "至少需要关联一个仓库 / 任务 / 交接包 / 构建 / 验收记录".to_string(),
        ));
    }

    {
        ensure_development_project(conn, &project_id, true)?;

        // 存在性校验：外键约束之外，弱引用目标缺失也要在写入前如实报错，不挂悬空引用。
        if let Some(ref dev_id) = dev_project_id {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM dev_projects WHERE id = ?1)",
                params![dev_id],
                |r| r.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!("开发项目仓库不存在: {dev_id}")));
            }
        }
        // 项目级独立关联保留原语义。明确指定任务时，证据必须属于同一任务。
        if !handoff_pack_id.is_empty() {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM dev_handoff_packs
                 WHERE id = ?1 AND (?2 = '' OR task_id = ?2))",
                params![handoff_pack_id, task_id],
                |r| r.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "交接包不存在或不属于所选任务: {handoff_pack_id}"
                )));
            }
        }
        if !acceptance_record_id.is_empty() {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM dev_acceptance_records
                 WHERE id = ?1 AND (?2 = '' OR (subject_kind = 'task' AND subject_id = ?2)))",
                params![acceptance_record_id, task_id],
                |r| r.get(0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!(
                    "验收记录不存在或不属于所选任务: {acceptance_record_id}"
                )));
            }
        }

        // 同键幂等：已存在则更新备注与时间，不重复插入。
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM dws_task_links
                 WHERE project_id = ?1 AND COALESCE(dev_project_id, '') = COALESCE(?2, '')
                   AND task_id = ?3 AND handoff_pack_id = ?4
                   AND build_id = ?5 AND acceptance_record_id = ?6",
                params![
                    project_id,
                    dev_project_id,
                    task_id,
                    handoff_pack_id,
                    build_id,
                    acceptance_record_id
                ],
                |r| r.get(0),
            )
            .optional()?;

        let now = now_iso();
        let link_id = match existing {
            Some(_) if create_only => {
                return Err(AppError::Conflict("此任务证据关联已存在".into()));
            }
            Some(id) => {
                conn.execute(
                    "UPDATE dws_task_links SET note = ?1, updated_at = ?2 WHERE id = ?3",
                    params![note, now, id],
                )?;
                id
            }
            None => {
                // Build targets are weak references, but new IDs must be readable by
                // the same ledger contract. Existing history can still be read/updated.
                if !build_id.is_empty() && !valid_linked_build_id(&build_id) {
                    return Err(AppError::Validation(
                        "构建编号须为 1～128 个字母、数字、点、下划线或短横线，末尾不能为点".into(),
                    ));
                }
                let id = uuid::Uuid::new_v4().to_string();
                conn.execute(
                    "INSERT INTO dws_task_links
                     (id, project_id, dev_project_id, task_id, handoff_pack_id,
                      build_id, acceptance_record_id, note, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
                    params![
                        id,
                        project_id,
                        dev_project_id,
                        task_id,
                        handoff_pack_id,
                        build_id,
                        acceptance_record_id,
                        note,
                        now
                    ],
                )?;
                id
            }
        };

        let raw = conn.query_row(
            "SELECT id, project_id, dev_project_id, task_id, handoff_pack_id,
              build_id, acceptance_record_id, note, created_at, updated_at
             FROM dws_task_links WHERE id = ?1",
            params![link_id],
            |r| {
                Ok(RawLink {
                    id: r.get(0)?,
                    project_id: r.get(1)?,
                    dev_project_id: r.get(2)?,
                    task_id: r.get(3)?,
                    handoff_pack_id: r.get(4)?,
                    build_id: r.get(5)?,
                    acceptance_record_id: r.get(6)?,
                    note: r.get(7)?,
                    created_at: r.get(8)?,
                    updated_at: r.get(9)?,
                })
            },
        )?;
        raw_to_link(conn, raw)
    }
}

pub fn dws_task_link_list_impl(
    db: &Db,
    project_id: &str,
    task_id: Option<String>,
) -> AppResult<Vec<DwsTaskLink>> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("project_id 不能为空".into()));
    }
    let task_id = trim_optional(task_id);
    db.with_read(|conn| {
        ensure_development_project(conn, project_id, false)?;
        list_links_impl(conn, project_id, task_id.as_deref())
    })
}

pub fn dws_task_link_delete_impl(db: &Db, project_id: &str, link_id: &str) -> AppResult<()> {
    let project_id = project_id.trim();
    if project_id.is_empty() || link_id.trim().is_empty() {
        return Err(AppError::Validation(
            "project_id 与 link_id 不能为空".into(),
        ));
    }
    let link_id = link_id.trim();
    db.with_transaction(|conn| {
        ensure_development_project(conn, project_id, true)?;
        let deleted = conn.execute(
            "DELETE FROM dws_task_links WHERE id = ?1 AND project_id = ?2",
            params![link_id, project_id],
        )?;
        if deleted == 0 {
            return Err(AppError::NotFound(format!("关联不存在: {link_id}")));
        }
        Ok(())
    })
}

// ── E2：Agent 任务接续（交接包 / 轮次候选 / 验收记录）──────────────────

/// 任务是否落在当前开发项目的工作范围内。
///
/// 任一项目级关联即可：
/// - `task_plan_links`：项目计划中的任务；
/// - `workspace_task_links`：项目 ↔ 任务的既有关联（通用「任务关联」模块写入）；
/// - `dws_task_links.task_id`：本面板手工关联（仓库 / 交接包 / 构建 / 验收记录）。
///
/// 只认**项目级关系**：`tasks` 表里存在该任务只是全局事实，任何项目都能查到，
/// 不能据此授权读取别项目的交接包与验收记录。任务实体被删除后关联仍在（弱引用），
/// 因此这里不以 `tasks` 是否存在为前提，历史交接数据不会因此丢失。
pub fn task_in_project_scope(
    conn: &Connection,
    project_id: &str,
    task_id: &str,
) -> AppResult<bool> {
    let linked: bool = conn.query_row(
        "SELECT EXISTS(
             SELECT 1 FROM task_plan_links WHERE project_id = ?1 AND task_id = ?2
         ) OR EXISTS(
             SELECT 1 FROM workspace_task_links WHERE project_id = ?1 AND task_id = ?2
         ) OR EXISTS(
             SELECT 1 FROM dws_task_links
             WHERE project_id = ?1 AND task_id = ?2 AND task_id <> ''
         )",
        params![project_id, task_id],
        |r| r.get(0),
    )?;
    Ok(linked)
}

pub fn dws_task_handoff_impl(
    db: &Db,
    project_id: &str,
    task_id: &str,
) -> AppResult<DwsTaskHandoff> {
    let project_id = project_id.trim();
    let task_id = task_id.trim();
    if project_id.is_empty() {
        return Err(AppError::Validation("project_id 不能为空".into()));
    }
    if task_id.is_empty() {
        return Err(AppError::Validation("task_id 不能为空".into()));
    }
    // 门禁与项目级范围校验先在自己的读连接上取；dev_workbench 实现内部另开读连接，
    // 不在本闭包内嵌套调用，避免内存库（无读池）重复锁写 mutex 自锁。
    let task_row: Option<(String, String)> = db.with_read(|conn| {
        ensure_development_project(conn, project_id, false)?;
        // 未关联当前项目的任务一律拒绝：不读取任何交接包 / 轮次 / 验收记录，
        // 也不回显标题，避免把别项目的任务事实泄漏给当前项目。
        if !task_in_project_scope(conn, project_id, task_id)? {
            return Err(AppError::NotFound(format!(
                "任务 {task_id} 未关联到当前开发项目，无法读取接续记录"
            )));
        }
        Ok(conn
            .query_row(
                "SELECT title, status FROM tasks WHERE id = ?1",
                params![task_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    })?;

    // 复用既有 dev_workbench 关联链：交接包、Agent 完成轮次候选、人工验收记录。
    let packs = dev::dev_handoff_list_impl(db, Some(task_id.to_string()), Some(50))?;
    let candidates = dev::dev_acceptance_agent_runs_impl(db, task_id.to_string(), Some(20))?;
    // 同一条查询返回总数和最近 50 条明细，避免并发追加时两者不一致。
    let (records, acceptance_record_count) = db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT r.*, (SELECT COUNT(*) FROM dev_acceptance_records
                           WHERE subject_kind = 'task' AND subject_id = ?1) AS total
             FROM dev_acceptance_records r
             WHERE r.subject_kind = 'task' AND r.subject_id = ?1
             ORDER BY created_at DESC, id ASC LIMIT 50",
        )?;
        let mut rows = stmt.query(params![task_id])?;
        let mut records = Vec::new();
        let mut total = 0;
        while let Some(row) = rows.next()? {
            total = row.get("total")?;
            records.push(dev::row_to_acceptance(row)?);
        }
        Ok((records, total))
    })?;
    let links = db.with_read(|conn| list_links_impl(conn, project_id, Some(task_id)))?;

    let latest_acceptance_verdict = records.first().map(|r| r.verdict.clone());
    let agent_self_reported_completed = !candidates.runs.is_empty();

    Ok(DwsTaskHandoff {
        task_id: task_id.to_string(),
        task_title: task_row.as_ref().map(|(t, _)| t.clone()),
        task_status: task_row.as_ref().map(|(_, s)| s.clone()),
        packs,
        agent_candidates: candidates.runs,
        acceptance_records: records,
        links,
        latest_acceptance_verdict,
        acceptance_record_count,
        agent_self_reported_completed,
    })
}
