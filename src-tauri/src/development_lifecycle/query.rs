use super::{projection, scope, sql, types::*};
use crate::error::{AppError, AppResult};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::{types::Value, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const KINDS: &[&str] = &["requirement", "bug", "feature", "task", "collab_plan"];

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    fingerprint: String,
    updated_at: String,
    kind: String,
    id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    unavailable: Vec<String>,
}

pub(super) fn base_values(scope: &scope::Scope) -> AppResult<Vec<Value>> {
    Ok(vec![
        scope.root.clone().into(),
        serde_json::to_string(&scope.selected)?.into(),
        i64::from(scope.restrict_tasks_to_plans).into(),
    ])
}

pub(super) fn list_items(
    conn: &Connection,
    request: &LifecycleRequest,
) -> AppResult<LifecyclePage> {
    let scope = scope::resolve(conn, request)?;
    if request.type_filter.as_deref() == Some("triage") {
        // 队列只能由真实 Issue 与重复关系确认；读取失败不得降级成空队列。
        return read_page(
            conn,
            request,
            &scope,
            &sql::for_sources(&["issue"]),
            &["issue"],
            &[],
        );
    }
    match read_page(conn, request, &scope, sql::WORK_ITEMS, &sql::SOURCES, &[]) {
        Ok(page) => Ok(page),
        Err(original @ AppError::Db(_)) => {
            let mut sources = Vec::new();
            let mut unavailable = Vec::new();
            // 只在真实联合读取失败后探测；同一读事务保证各域仍属于同一快照。
            let probe = LifecycleRequest {
                cursor: None,
                ..request.clone()
            };
            for kind in sql::SOURCES {
                match read_page(
                    conn,
                    &probe,
                    &scope,
                    &sql::for_sources(&[kind]),
                    &[kind],
                    &[],
                ) {
                    Ok(_) => sources.push(kind),
                    Err(error @ AppError::Db(_)) => unavailable.push(LifecycleSourceFailure {
                        kind: kind.into(),
                        domain: match kind {
                            "issue" | "collab_plan" => "collab",
                            "feature" => "planning",
                            _ => "tasks",
                        }
                        .into(),
                        error_code: error.code().into(),
                        message: error.user_message(),
                    }),
                    Err(error) => return Err(error),
                }
            }
            if sources.is_empty() || unavailable.is_empty() {
                return Err(original);
            }
            read_page(
                conn,
                request,
                &scope,
                &sql::for_sources(&sources),
                &sources,
                &unavailable,
            )
        }
        Err(error) => Err(error),
    }
}

fn read_page(
    conn: &Connection,
    request: &LifecycleRequest,
    scope: &scope::Scope,
    work_items: &str,
    sources: &[&str],
    unavailable: &[LifecycleSourceFailure],
) -> AppResult<LifecyclePage> {
    let limit = request.limit.unwrap_or(50);
    if limit < 1 {
        return Err(AppError::Validation("每页数量必须大于零".into()));
    }
    let limit = limit.min(200);
    let (common, values) = filters(request, base_values(scope)?)?;
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(
            &scope.root,
            &scope.selected,
            scope.restrict_tasks_to_plans,
            &request.query,
            &request.type_filter,
            &request.status_filter,
            &request.priority_filter,
        ))?)
    );
    let cursor = decode_cursor(request.cursor.as_deref(), &fingerprint)?;
    let count_sql = format!(
        "{} SELECT {},COUNT(*) FROM work_items WHERE {} GROUP BY 1",
        work_items,
        sql::COUNT_KIND,
        common
    );
    let mut stmt = conn.prepare(&count_sql)?;
    let totals = stmt
        .query_map(rusqlite::params_from_iter(values.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?
        .collect::<Result<std::collections::BTreeMap<_, _>, _>>()?;
    let counts: Vec<LifecycleCount> = KINDS
        .iter()
        .map(|kind| LifecycleCount {
            kind: (*kind).into(),
            total: if unavailable.iter().any(|failure| {
                failure.kind == *kind
                    || (failure.kind == "issue" && matches!(*kind, "requirement" | "bug"))
            }) {
                None
            } else {
                Some(*totals.get(*kind).unwrap_or(&0))
            },
        })
        .collect();
    let type_filter = request
        .type_filter
        .as_deref()
        .filter(|s| !s.is_empty() && *s != "triage");
    let total = counts
        .iter()
        .filter(|count| type_filter.is_none_or(|kind| count.kind == kind))
        .filter_map(|count| count.total)
        .sum::<i64>();
    let mut page_values = values;
    let mut page_where = common;
    if let Some(kind) = type_filter {
        page_values.push(kind.to_string().into());
        page_where.push_str(&format!(
            " AND ({})=?{}",
            sql::COUNT_KIND,
            page_values.len()
        ));
    }
    let expected_unavailable = unavailable
        .iter()
        .map(|failure| failure.kind.clone())
        .collect::<Vec<_>>();
    let previous_unavailable = cursor
        .as_ref()
        .map(|cursor| cursor.unavailable.as_slice())
        .unwrap_or_default();
    if let Some(cursor) = &cursor {
        page_values.push(cursor.updated_at.clone().into());
        let date = page_values.len();
        page_values.push(cursor.kind.clone().into());
        let kind = page_values.len();
        page_values.push(cursor.id.clone().into());
        let id = page_values.len();
        page_where.push_str(&format!(
            " AND (updated_at<?{date} OR (updated_at=?{date} AND (kind>?{kind} OR (kind=?{kind} AND id>?{id}))))"));
    }
    page_values.push((limit + 1).into());
    let page_sql = format!(
        "{} SELECT {} FROM work_items WHERE {} ORDER BY updated_at DESC,kind,id LIMIT ?{}",
        work_items,
        sql::COLUMNS,
        page_where,
        page_values.len()
    );
    let observed_at = chrono::Utc::now().to_rfc3339();
    let mut stmt = conn.prepare(&page_sql)?;
    let mut items = stmt
        .query_map(rusqlite::params_from_iter(page_values.iter()), |row| {
            projection::map_row(row, scope, &observed_at).map(|row| row.item)
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let has_more = items.len() as i64 > limit;
    items.truncate(limit as usize);
    if sources.contains(&"issue") && sources.contains(&"feature") {
        super::requirement_trace::attach(conn, &scope.root, &mut items)?;
    }
    if cursor.is_some() && previous_unavailable != expected_unavailable {
        return Err(AppError::Validation(
            "数据来源范围已变化，请刷新列表".into(),
        ));
    }
    let next_cursor = if has_more {
        items
            .last()
            .map(|item| {
                serde_json::to_vec(&Cursor {
                    fingerprint,
                    updated_at: item.updated_at.clone(),
                    kind: item.r#ref.kind.clone(),
                    id: item.r#ref.id.clone(),
                    unavailable: expected_unavailable.clone(),
                })
                .map(|value| URL_SAFE_NO_PAD.encode(value))
            })
            .transpose()?
    } else {
        None
    };
    let mismatches = count_scope_mismatches(conn, scope, sources)?;
    let read_only = scope.read_only
        || (!scope.selected.is_empty()
            && scope.selected.iter().all(|id| {
                scope
                    .plans
                    .iter()
                    .any(|plan| plan.id == *id && plan.archived)
            }));
    Ok(LifecyclePage {
        workspace_project_id: scope.root.clone(),
        plans: scope.plans.clone(),
        coverage: LifecycleCoverage {
            state: if mismatches > 0 || !unavailable.is_empty() {
                "partial"
            } else {
                "complete"
            }
            .into(),
            loaded: items.len(),
            total: unavailable.is_empty().then_some(total),
            truncated: has_more,
            observed_at,
            error_code: if !unavailable.is_empty() {
                Some("LIFECYCLE_SOURCE_UNAVAILABLE".into())
            } else {
                (mismatches > 0).then(|| "LIFECYCLE_SCOPE_MISMATCH".into())
            },
        },
        items,
        counts,
        next_cursor,
        read_only,
        unavailable_sources: unavailable.to_vec(),
    })
}

pub(super) fn validate_filters(request: &LifecycleRequest, allow_triage: bool) -> AppResult<()> {
    if let Some(kind) = request.type_filter.as_deref().filter(|s| !s.is_empty()) {
        if !KINDS.contains(&kind) && !(allow_triage && kind == "triage") {
            return Err(AppError::Validation("不支持的工作项类型".into()));
        }
    }
    if request
        .query
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| s.chars().count() > 500)
    {
        return Err(AppError::Validation("搜索词过长".into()));
    }
    if [&request.status_filter, &request.priority_filter]
        .iter()
        .any(|s| s.as_deref().is_some_and(|s| s.len() > 100))
    {
        return Err(AppError::Validation("筛选条件过长".into()));
    }
    Ok(())
}

fn filters(request: &LifecycleRequest, mut values: Vec<Value>) -> AppResult<(String, Vec<Value>)> {
    validate_filters(request, true)?;
    let mut where_sql = "1=1".to_string();
    if request.type_filter.as_deref() == Some("triage") {
        where_sql.push_str(&format!(
            " AND kind='issue' AND status='open' AND archived=0 AND NOT ({})",
            sql::effective_duplicate_predicate("work_items.id", "work_items.plan_id")
        ));
    }
    if let Some(query) = request
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let literal = query
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        values.push(format!("%{literal}%").into());
        let index = values.len();
        where_sql.push_str(&format!(
            " AND (title LIKE ?{index} ESCAPE '\\' OR description LIKE ?{index} ESCAPE '\\'
              OR id LIKE ?{index} ESCAPE '\\' OR assignee LIKE ?{index} ESCAPE '\\')"
        ));
    }
    for (filter, column) in [
        (&request.status_filter, "status"),
        (&request.priority_filter, "priority"),
    ] {
        if let Some(filter) = filter.as_deref().filter(|s| !s.is_empty()) {
            values.push(filter.to_string().into());
            let index = values.len();
            let value = format!("CAST({column} AS TEXT)");
            let expression = if filter.contains(':') {
                format!("kind||':'||{value}")
            } else {
                value
            };
            where_sql.push_str(&format!(" AND ({expression})=?{index}"));
        }
    }
    Ok((where_sql, values))
}

fn decode_cursor(cursor: Option<&str>, fingerprint: &str) -> AppResult<Option<Cursor>> {
    let Some(raw) = cursor.filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let invalid = || AppError::Validation("分页游标失效，请刷新列表".into());
    if raw.len() > 2048 {
        return Err(invalid());
    }
    let bytes = URL_SAFE_NO_PAD.decode(raw).map_err(|_| invalid())?;
    let cursor: Cursor = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    if cursor.fingerprint != fingerprint
        || cursor.id.is_empty()
        || !matches!(
            cursor.kind.as_str(),
            "issue" | "feature" | "task" | "collab_plan"
        )
    {
        return Err(invalid());
    }
    Ok(Some(cursor))
}

fn count_scope_mismatches(
    conn: &Connection,
    scope: &scope::Scope,
    sources: &[&str],
) -> AppResult<i64> {
    let checks = [("issue", "collab_issues"), ("collab_plan", "collab_plans")].into_iter()
        .filter(|(kind, _)| sources.contains(kind)).map(|(_, table)| format!(
            "(SELECT COUNT(*) FROM {table} c JOIN json_each(?2) p ON p.value=c.project_id WHERE c.workspace_project_id<>'' AND c.workspace_project_id<>?1)"))
        .collect::<Vec<_>>();
    if checks.is_empty() {
        return Ok(0);
    }
    Ok(conn.query_row(
        &format!("SELECT {}", checks.join("+")),
        rusqlite::params![scope.root, serde_json::to_string(&scope.selected)?],
        |row| row.get(0),
    )?)
}
