use super::*;

/// 带**事务内守卫**的知识更新（v82 文件导入 / REST 幂等共用）。
///
/// 一致性要点：
/// - revision 校验在事务内基于业务行 `updated_at` 重新计算，不信任事务外快照；
/// - 文档更新、`status='pending'` 与 revision 推进**同事务提交**，
///   不会出现「正文已改但 revision 未变」或反向的不一致；
/// - 索引重建在事务外执行（避免长事务）；失败时文档保持 `pending` 且写入
///   `error`，由 [`repair_pending_knowledge`] 在后续检索/状态查询时重试，
///   最终与文档正文一致。
pub fn update_knowledge_guarded(
    db: &Db,
    principal: &Principal,
    id: &str,
    patch: KnowledgePatch,
    base_revision: Option<i64>,
    guard: &dyn store::WriteGuard,
) -> AppResult<KnowledgeDoc> {
    perms::require(db, principal, Capability::KnowledgeWrite, "")?;
    let title = patch.title.clone();
    if let Some(title) = title.as_deref() {
        store::check_text("title", title, 200)?;
    }
    let content = patch.content.clone();
    let content_changed = content.is_some();
    let now = crate::agents::now_iso();
    let next = db.with_transaction(|conn| {
        guard.check(conn)?;
        let (doc_title, source_kind, source_mode, doc_updated_at): (String, String, String, String) =
            conn.query_row(
                "SELECT title, source_kind, source_mode, updated_at FROM knowledge_documents WHERE id=?1",
                rusqlite::params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(AppError::from)?
            .ok_or_else(|| AppError::NotFound(format!("知识文档不存在: {id}")))?;
        let (counter, counter_at, _) = store::read_revision(conn, "knowledge", id)?;
        let revision = store::effective_revision(counter, &counter_at, &doc_updated_at);
        if let Some(base) = base_revision {
            if base != revision {
                return Err(AppError::Conflict(format!(
                    "知识文档版本已变化（当前 revision={revision}，提交 base_revision={base}）"
                )));
            }
        }
        if content_changed && !matches!(source_kind.as_str(), "text" | "note" | "capture") {
            return Err(validation(format!(
                "文档来源为 {source_kind}（{source_mode}），正文由来源文件决定，请更新原文件后重建索引"
            )));
        }
        let title = title.unwrap_or(doc_title);
        if let Some(content) = content {
            let content = content.trim().to_string();
            if content.is_empty() {
                return Err(validation("正文不能为空"));
            }
            let hash = {
                use sha2::Digest;
                let digest = sha2::Sha256::digest(content.as_bytes());
                digest.iter().map(|b| format!("{:02x}", b)).collect::<String>()
            };
            conn.execute(
                "UPDATE knowledge_documents SET title=?2, content=?3, size_bytes=?4,
                   content_hash=?5, status='pending', error='', updated_at=?6 WHERE id=?1",
                rusqlite::params![id, title, content, content.len() as i64, hash, now],
            )?;
        } else {
            conn.execute(
                "UPDATE knowledge_documents SET title=?2, updated_at=?3 WHERE id=?1",
                rusqlite::params![id, title, now],
            )?;
        }
        let next = store::bump_revision(conn, "knowledge", id, principal, &now, "")?;
        guard.record_operation(conn, "knowledge", id)?;
        guard.complete(conn)?;
        Ok(next)
    })?;
    // 索引重建在事务外：失败不撤销正文（正文已提交），但留下可恢复的 pending 状态。
    if content_changed {
        if let Err(err) = kb::reindex_document_impl(db, &data_dir(), id) {
            tracing::warn!("知识文档 {id} 索引重建失败，保持 pending 待重试: {err}");
            let _ = db.with_conn(|conn| {
                conn.execute(
                    "UPDATE knowledge_documents SET status='pending', error=?2 WHERE id=?1",
                    rusqlite::params![id, truncate(&err.user_message(), 500)],
                )
                .map(|_| ())
                .map_err(AppError::from)
            });
        }
    }
    let detail = kb::get_document_impl(db, id, None)?;
    let project_id = knowledge_project_id(db, &detail.document.kb_id);
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "knowledge.update",
            resource_kind: "knowledge",
            resource_id: id,
            project_id: &project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: "更新知识文档",
            revision: Some(next),
            duration_ms: 0,
        },
    );
    doc_out(db, detail)
}

/// 重试索引失败的 pending 文档（有界，避免把长索引塞进请求路径）。
///
/// 返回成功重建的数量。单次最多 20 篇，失败保持 pending，下一次继续。
pub fn repair_pending_knowledge(db: &Db, kb_id: Option<&str>) -> AppResult<u32> {
    let ids: Vec<String> = db.with_read(|conn| {
        let (sql, params): (&str, Vec<rusqlite::types::Value>) = match kb_id {
            Some(kb) => (
                "SELECT id FROM knowledge_documents WHERE status='pending' AND kb_id=?1
                 ORDER BY updated_at LIMIT 20",
                vec![rusqlite::types::Value::Text(kb.to_string())],
            ),
            None => (
                "SELECT id FROM knowledge_documents WHERE status='pending'
                 ORDER BY updated_at LIMIT 20",
                Vec::new(),
            ),
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(params), |r| {
            r.get::<_, String>(0)
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok::<_, AppError>(out)
    })?;
    let mut repaired = 0u32;
    for id in ids {
        if kb::reindex_document_impl(db, &data_dir(), &id).is_ok() {
            repaired += 1;
        }
    }
    Ok(repaired)
}

/// 知识库真实归属项目（活动日志与权限过滤共用）；无归属返回空串。
pub fn knowledge_project_id(db: &Db, kb_id: &str) -> String {
    db.with_read(|conn| {
        Ok(conn
            .query_row(
                "SELECT COALESCE(NULLIF(project_id,''), NULLIF(workspace_id,''), '')
                 FROM knowledge_bases WHERE id=?1",
                rusqlite::params![kb_id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(AppError::from)?
            .unwrap_or_default())
    })
    .unwrap_or_default()
}

#[derive(Clone, Debug, Serialize)]
pub struct SearchHit {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub snippet: String,
    pub project_id: String,
    pub updated_at: String,
    pub relevance: i64,
}

pub fn score(text: &str, keyword: &str) -> i64 {
    let lower = text.to_lowercase();
    let k = keyword.to_lowercase();
    if lower == k {
        100
    } else if lower.starts_with(&k) {
        70
    } else if lower.contains(&k) {
        40
    } else {
        0
    }
}

pub fn search_all(
    db: &Db,
    principal: &Principal,
    query: &str,
    kinds: &[String],
    limit: u32,
) -> AppResult<Vec<SearchHit>> {
    perms::require(db, principal, Capability::ProjectsRead, "")?;
    let q = query.trim();
    if q.is_empty() {
        return Err(validation("搜索关键词不能为空"));
    }
    let want = |kind: &str| kinds.is_empty() || kinds.iter().any(|k| k == kind);
    let mut hits: Vec<SearchHit> = Vec::new();
    if want("task") {
        perms::require(db, principal, Capability::TasksRead, "")?;
        let filter = TaskFilter {
            search: Some(q.to_string()),
            status: Some("all".into()),
            ..Default::default()
        };
        for task in list_tasks_inner(db, filter)? {
            let relevance = score(&task.title, q) + score(&task.description, q) / 2;
            if relevance > 0 {
                hits.push(SearchHit {
                    kind: "task".into(),
                    id: task.id,
                    title: task.title,
                    snippet: truncate(&task.description, 160),
                    project_id: String::new(),
                    updated_at: task.updated_at,
                    relevance,
                });
            }
        }
    }
    if want("knowledge") {
        perms::require(db, principal, Capability::KnowledgeRead, "")?;
        let (items, _) = search_knowledge(db, principal, q, &[], 20, 0)?;
        for hit in items {
            hits.push(SearchHit {
                kind: "knowledge".into(),
                id: hit.doc_id,
                title: hit.title,
                snippet: truncate(&hit.snippet, 200),
                project_id: String::new(),
                updated_at: hit.updated_at,
                relevance: 30 - hit.rank as i64 * 5,
            });
        }
    }
    if want("decision") {
        perms::require(db, principal, Capability::DecisionsRead, "")?;
        let (items, _) = store::list_decisions(db, None, None, 50, 0)?;
        for decision in items {
            let relevance = score(&decision.title, q)
                + score(&decision.decision, q) / 2
                + score(&decision.context, q) / 3;
            if relevance > 0 {
                hits.push(SearchHit {
                    kind: "decision".into(),
                    id: decision.id,
                    title: decision.title,
                    snippet: truncate(&decision.decision, 200),
                    project_id: decision.project_id,
                    updated_at: decision.updated_at,
                    relevance,
                });
            }
        }
    }
    if want("project") {
        let (projects, _) = list_projects(db, principal, None, Some(q), 50, 0)?;
        for project in projects {
            hits.push(SearchHit {
                kind: "project".into(),
                id: project.id.clone(),
                title: project.name,
                snippet: truncate(&project.description, 160),
                project_id: project.id,
                updated_at: project.updated_at,
                relevance: 45,
            });
        }
    }
    hits.sort_by(|a, b| {
        b.relevance
            .cmp(&a.relevance)
            .then(b.updated_at.cmp(&a.updated_at))
            .then(a.id.cmp(&b.id))
    });
    hits.truncate(limit as usize);
    Ok(hits)
}

pub fn truncate(raw: &str, max: usize) -> String {
    let flat = raw.replace('\n', " ");
    if flat.chars().count() <= max {
        return flat;
    }
    flat.chars().take(max).collect::<String>() + "…"
}

pub fn status_snapshot(db: &Db, principal: &Principal) -> AppResult<Value> {
    perms::require_any_read(db, principal)?;
    let counts = db.with_read(|conn| {
        let mut map = serde_json::Map::new();
        for (key, table) in [
            ("tasks", "tasks"),
            ("planning_projects", "planning_projects"),
            ("workspace_projects", "workspace_projects"),
            ("knowledge_bases", "knowledge_bases"),
            ("knowledge_documents", "knowledge_documents"),
            ("decisions", "agent_decisions"),
            ("handoffs", "agent_handoffs"),
            ("reports", "agent_work_reports"),
            ("agents", "mcp_agents"),
        ] {
            let n: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap_or(0);
            map.insert(key.to_string(), json!(n));
        }
        let pending_tasks: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tasks WHERE status = 'pending'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        map.insert("pending_tasks".into(), json!(pending_tasks));
        Ok(Value::Object(map))
    })?;
    let workspace = crate::agent_access::workspace::status(db)?;
    Ok(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "protocol": crate::agent_access::PROTOCOL,
        "protocol_version": crate::agent_access::PROTOCOL_VERSION,
        "schema_version": crate::agent_access::SCHEMA_VERSION,
        "counts": counts,
        "workspace": serde_json::to_value(workspace)?,
        "interfaces": {
            "cli": true,
            "mcp": crate::db::Settings::load(db).map(|s| s.mcp_server_enabled).unwrap_or(false),
            "rest": crate::db::Settings::load(db).map(|s| s.agent_api_enabled).unwrap_or(false),
            "filesystem": true,
        },
    }))
}

/// 便捷：保证存在至少一个可解析的 key（用于 CLI 报错信息完整）。
pub fn require_id(value: Option<&str>, name: &str) -> AppResult<String> {
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        Some(v) => Ok(v.to_string()),
        None => Err(missing_arg(name)),
    }
}
