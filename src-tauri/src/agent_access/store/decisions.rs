//! 决策持久化（自 store.rs 拆分）。

use super::*;

// ── 决策 ─────────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Decision {
    pub id: String,
    pub project_id: String,
    pub project_kind: String,
    pub title: String,
    pub status: String,
    pub context: String,
    pub decision: String,
    pub consequences: String,
    pub alternatives: String,
    pub tags: Vec<String>,
    pub revision: i64,
    pub superseded_by: Option<String>,
    pub created_by: String,
    pub actor_kind: String,
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct DecisionInput {
    pub title: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub project_kind: Option<String>,
    #[serde(default)]
    pub context: String,
    #[serde(default)]
    pub decision: String,
    #[serde(default)]
    pub consequences: String,
    #[serde(default)]
    pub alternatives: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub status: Option<String>,
}

const DECISION_COLS: &str = "id, project_id, project_kind, title, status, context, decision, \
     consequences, alternatives, tags, revision, superseded_by, created_by, actor_kind, source, \
     created_at, updated_at";

fn decision_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Decision> {
    Ok(Decision {
        id: row.get(0)?,
        project_id: row.get(1)?,
        project_kind: row.get(2)?,
        title: row.get(3)?,
        status: row.get(4)?,
        context: row.get(5)?,
        decision: row.get(6)?,
        consequences: row.get(7)?,
        alternatives: row.get(8)?,
        tags: parse_string_array(&row.get::<_, String>(9)?),
        revision: row.get(10)?,
        superseded_by: row.get(11)?,
        created_by: row.get(12)?,
        actor_kind: row.get(13)?,
        source: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

pub fn create_decision(
    db: &Db,
    principal: &Principal,
    input: DecisionInput,
) -> AppResult<Decision> {
    create_decision_guarded(db, principal, input, &NoGuard)
}

/// 带**事务内守卫**的决策写入（v82 文件导入用）。
///
/// 决策落库与导入租约校验同处一个写事务：租约失效时整体回滚，
/// 不会留下「决策已写入但租约未完成」的重复导入窗口。
pub fn create_decision_guarded(
    db: &Db,
    principal: &Principal,
    input: DecisionInput,
    guard: &dyn WriteGuard,
) -> AppResult<Decision> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err(AppError::Validation("决策标题不能为空".into()));
    }
    check_text("title", &title, 200)?;
    check_text("context", &input.context, 8000)?;
    check_text("decision", &input.decision, 8000)?;
    check_text("consequences", &input.consequences, 4000)?;
    check_text("alternatives", &input.alternatives, 4000)?;
    check_items("tags", &input.tags)?;
    let status = input.status.as_deref().unwrap_or("proposed");
    if !matches!(status, "proposed" | "accepted" | "superseded" | "rejected") {
        return Err(AppError::Validation(format!(
            "非法决策状态: {status}（允许 proposed|accepted|superseded|rejected）"
        )));
    }
    // 归属只认项目根：入参是计划 ID 时先解析（统一身份），project_kind 由真实归属推导，
    // 收敛为 none / project（旧枚举 planning / workspace 只保留在历史行，入参声明不参与判定）。
    let raw_project = input.project_id.unwrap_or_default().trim().to_string();
    let (project_id, project_kind) = if raw_project.is_empty() {
        (String::new(), "none")
    } else {
        let root = db.with_read(|conn| {
            crate::project_hub::service::resolve_project_root(conn, &raw_project)
        })?;
        match root {
            Some(root) => (root, "project"),
            None => return Err(AppError::NotFound(format!("项目不存在: {raw_project}"))),
        }
    };
    let _ = input.project_kind;
    let now = crate::agents::now_iso();
    let decision = db.with_transaction(|conn| {
        guard.check(conn)?;
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO agent_decisions
               (id, project_id, project_kind, title, status, context, decision, consequences,
                alternatives, tags, revision, superseded_by, created_by, actor_kind, source,
                created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,1,NULL,?11,?12,?13,?14,?14)",
            rusqlite::params![
                id,
                project_id,
                project_kind,
                title,
                status,
                input.context,
                input.decision,
                input.consequences,
                input.alternatives,
                json_array(&input.tags),
                principal.label(),
                principal.actor_kind.as_str(),
                principal.source.as_str(),
                now,
            ],
        )
        .map_err(AppError::from)?;
        bump_revision(conn, "decision", &id, principal, &now, &String::new())?;
        guard.record_operation(conn, "decision", &id)?;
        guard.complete(conn)?;
        conn.query_row(
            &format!("SELECT {DECISION_COLS} FROM agent_decisions WHERE id = ?1"),
            rusqlite::params![id],
            decision_from_row,
        )
        .map_err(AppError::from)
    })?;
    Ok(decision)
}

pub fn list_decisions(
    db: &Db,
    project_id: Option<&str>,
    status: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<Decision>, Page)> {
    db.with_read(|conn| {
        // 项目过滤按项目根匹配；历史行可能仍以计划 ID 归属（v92 之前写入），
        // 用 plans 反查一并纳入，保证按根过滤能看到旧决策。
        let project_filter = "(?1 IS NULL OR project_id = ?1 OR project_id IN \
             (SELECT id FROM planning_projects WHERE workspace_project_id = ?1))";
        let total: i64 = conn
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM agent_decisions
                     WHERE {project_filter} AND (?2 IS NULL OR status = ?2)"
                ),
                rusqlite::params![project_id, status],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {DECISION_COLS} FROM agent_decisions
                 WHERE {project_filter} AND (?2 IS NULL OR status = ?2)
                 ORDER BY created_at DESC, id DESC LIMIT ?3 OFFSET ?4"
            ))
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(
                rusqlite::params![project_id, status, limit as i64, offset as i64],
                decision_from_row,
            )
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok((out, Page::new(limit, offset, total.max(0) as u32)))
    })
}

pub fn get_decision(db: &Db, id: &str) -> AppResult<Decision> {
    db.with_read(|conn| {
        conn.query_row(
            &format!("SELECT {DECISION_COLS} FROM agent_decisions WHERE id = ?1"),
            rusqlite::params![id],
            decision_from_row,
        )
        .optional()
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::NotFound(format!("决策不存在: {id}")))
    })
}

/// 按项目集合列决策（授权过滤后的服务端查询）。
///
/// `include_unscoped=false` 时排除无项目决策（`project_kind=none`）：
/// 那类决策只对**全局** `decisions.read` 可见，项目级授权不得看到。
pub fn list_decisions_in_projects(
    db: &Db,
    projects: &[String],
    include_unscoped: bool,
    status: Option<&str>,
    limit: u32,
    offset: u32,
) -> AppResult<(Vec<Decision>, Page)> {
    db.with_read(|conn| {
        let mut where_sql = String::from("(?1 IS NULL OR status = ?1)");
        let mut params: Vec<rusqlite::types::Value> = vec![match status {
            Some(s) => rusqlite::types::Value::Text(s.to_string()),
            None => rusqlite::types::Value::Null,
        }];
        if !projects.is_empty() {
            let start = params.len() + 1;
            let placeholders = (0..projects.len())
                .map(|i| format!("?{}", start + i))
                .collect::<Vec<_>>()
                .join(",");
            params.extend(
                projects
                    .iter()
                    .map(|p| rusqlite::types::Value::Text(p.clone())),
            );
            // 授权范围按项目根表达；历史行可能仍以计划 ID 归属，用 plans 反查一并纳入。
            let project_match = format!(
                "(project_id IN ({placeholders}) OR project_id IN \
                 (SELECT id FROM planning_projects WHERE workspace_project_id IN ({placeholders})))"
            );
            if include_unscoped {
                where_sql.push_str(&format!(" AND ({project_match} OR project_id = '')"));
            } else {
                where_sql.push_str(&format!(" AND {project_match}"));
            }
        } else if include_unscoped {
            // 只有无项目决策可见。
            where_sql.push_str(" AND project_id = ''");
        } else {
            where_sql.push_str(" AND 0");
        }
        let total: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM agent_decisions WHERE {where_sql}"),
                rusqlite::params_from_iter(params.iter()),
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        let limit_at = params.len() + 1;
        let offset_at = params.len() + 2;
        params.push(rusqlite::types::Value::Integer(limit as i64));
        params.push(rusqlite::types::Value::Integer(offset as i64));
        let mut stmt = conn
            .prepare(&format!(
                "SELECT {DECISION_COLS} FROM agent_decisions
                 WHERE {where_sql}
                 ORDER BY created_at DESC, id DESC LIMIT ?{limit_at} OFFSET ?{offset_at}"
            ))
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(params.iter()), decision_from_row)
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        Ok((out, Page::new(limit, offset, total.max(0) as u32)))
    })
}

