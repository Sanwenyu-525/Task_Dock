//! 活动可见范围（v82 授权过滤）（自 store.rs 拆分）。

use super::*;

// ── 活动可见范围（v82 授权过滤）──────────────────────────────────

/// 活动可见范围（服务端 SQL 过滤，绝不依赖前端）。
///
/// 每个集合里的 ID 既可能是资源 ID 也可是项目 ID：`tasks.read` / `knowledge.read`
/// 都允许按项目授权，因此两个集合在过滤时都同时比对 `project_id` 与 `resource_id`。
#[derive(Clone, Debug, Default)]
pub struct ActivityScope {
    /// 项目级授权（任何读能力）：该项目下全部活动可见。
    pub projects: Vec<String>,
    /// 任务级授权（任务 ID 或项目 ID）。
    pub tasks: Vec<String>,
    /// 知识库级授权（知识库 ID 或项目 ID）。
    pub knowledge: Vec<String>,
    /// 决策读授权的项目集合。
    pub decisions: Vec<String>,
    /// 交接读授权的项目集合。
    pub handoffs: Vec<String>,
    /// 规划读授权的项目集合。
    pub plans: Vec<String>,
    /// 全局读能力对应的资源类型（`task`/`knowledge`/`decision`/`handoff`/`report`/`plan`）。
    pub global_kinds: Vec<String>,
}

impl ActivityScope {
    pub fn hides_everything(&self) -> bool {
        self.projects.is_empty()
            && self.tasks.is_empty()
            && self.knowledge.is_empty()
            && self.decisions.is_empty()
            && self.handoffs.is_empty()
            && self.plans.is_empty()
            && self.global_kinds.is_empty()
    }
}

/// 活动列表（可选授权范围）。`scope=None` 表示不限制（本机 / 系统身份）。
pub fn list_activity_scoped(
    db: &Db,
    query: &ActivityQuery,
    scope: Option<&ActivityScope>,
) -> AppResult<(Vec<ActivityRecord>, Page)> {
    let Some(scope) = scope else {
        return list_activity(db, query);
    };
    db.with_read(|conn| {
        let mut clauses: Vec<String> = Vec::new();
        let mut params: Vec<rusqlite::types::Value> = Vec::new();
        let mut push_ids = |clauses: &mut Vec<String>,
                            params: &mut Vec<rusqlite::types::Value>,
                            ids: &[String]|
         -> String {
            let start = params.len() + 1;
            let placeholders = (0..ids.len())
                .map(|i| format!("?{}", start + i))
                .collect::<Vec<_>>()
                .join(",");
            params.extend(ids.iter().map(|v| rusqlite::types::Value::Text(v.clone())));
            placeholders
        };
        if !scope.projects.is_empty() {
            let ph = push_ids(&mut clauses, &mut params, &scope.projects);
            clauses.push(format!("project_id IN ({ph})"));
        }
        if !scope.tasks.is_empty() {
            let ph = push_ids(&mut clauses, &mut params, &scope.tasks);
            clauses.push(format!(
                "(resource_kind = 'task' AND (resource_id IN ({ph}) OR project_id IN ({ph})))"
            ));
        }
        if !scope.knowledge.is_empty() {
            let ph = push_ids(&mut clauses, &mut params, &scope.knowledge);
            clauses.push(format!(
                "(resource_kind = 'knowledge' AND (resource_id IN ({ph}) OR project_id IN ({ph})))"
            ));
        }
        for (kinds, ids) in [
            (&["decision".to_string()][..], &scope.decisions),
            (&["handoff".to_string(), "report".to_string()][..], &scope.handoffs),
            (&["plan".to_string()][..], &scope.plans),
        ] {
            if ids.is_empty() {
                continue;
            }
            let ph = push_ids(&mut clauses, &mut params, ids);
            let kind_list = kinds
                .iter()
                .map(|k| format!("'{k}'"))
                .collect::<Vec<_>>()
                .join(",");
            clauses.push(format!(
                "(resource_kind IN ({kind_list}) AND project_id IN ({ph}))"
            ));
        }
        if !scope.global_kinds.is_empty() {
            let kind_list = scope
                .global_kinds
                .iter()
                .map(|k| format!("'{}'", k.replace('\'', "")))
                .collect::<Vec<_>>()
                .join(",");
            clauses.push(format!("resource_kind IN ({kind_list})"));
        }
        let visibility = if clauses.is_empty() {
            "0".to_string()
        } else {
            format!("({})", clauses.join(" OR "))
        };
        let base = params.len();
        let q_agent = base + 1;
        let q_interface = base + 2;
        let q_since = base + 3;
        let q_limit = base + 4;
        let q_offset = base + 5;
        let apply_common = |params: &mut Vec<rusqlite::types::Value>| {
            params.push(match &query.agent_id {
                Some(v) => rusqlite::types::Value::Text(v.clone()),
                None => rusqlite::types::Value::Null,
            });
            params.push(match &query.interface {
                Some(v) => rusqlite::types::Value::Text(v.clone()),
                None => rusqlite::types::Value::Null,
            });
            params.push(match &query.since {
                Some(v) => rusqlite::types::Value::Text(v.clone()),
                None => rusqlite::types::Value::Null,
            });
        };
        let mut count_params = params.clone();
        apply_common(&mut count_params);
        let total: i64 = conn
            .query_row(
                &format!(
                    "SELECT COUNT(*) FROM agent_activity_logs
                     WHERE {visibility}
                       AND (?{q_agent} IS NULL OR agent_id = ?{q_agent})
                       AND (?{q_interface} IS NULL OR interface = ?{q_interface})
                       AND (?{q_since} IS NULL OR created_at >= ?{q_since})"
                ),
                rusqlite::params_from_iter(count_params.iter()),
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        let mut list_params = params;
        apply_common(&mut list_params);
        list_params.push(rusqlite::types::Value::Integer(query.limit as i64));
        list_params.push(rusqlite::types::Value::Integer(query.offset as i64));
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id, agent_id, actor_kind, interface, action, resource_kind, resource_id,
                        project_id, request_id, success, error_code, detail, revision, duration_ms, created_at
                 FROM agent_activity_logs
                 WHERE {visibility}
                   AND (?{q_agent} IS NULL OR agent_id = ?{q_agent})
                   AND (?{q_interface} IS NULL OR interface = ?{q_interface})
                   AND (?{q_since} IS NULL OR created_at >= ?{q_since})
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?{q_limit} OFFSET ?{q_offset}"
            ))
            .map_err(AppError::from)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(list_params.iter()), |r| {
                Ok(ActivityRecord {
                    id: r.get(0)?,
                    agent_id: r.get(1)?,
                    actor_kind: r.get(2)?,
                    interface: r.get(3)?,
                    action: r.get(4)?,
                    resource_kind: r.get(5)?,
                    resource_id: r.get(6)?,
                    project_id: r.get(7)?,
                    request_id: r.get(8)?,
                    success: r.get::<_, i64>(9)? == 1,
                    error_code: r.get(10)?,
                    detail: r.get(11)?,
                    revision: r.get(12)?,
                    duration_ms: r.get(13)?,
                    created_at: r.get(14)?,
                })
            })
            .map_err(AppError::from)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(AppError::from)?);
        }
        let page = Page::new(query.limit, query.offset, total.max(0) as u32);
        Ok((out, page))
    })
}

