//! 工作空间事项公共服务：复用原生业务核心，开发领域别名继续保留类型门禁。
use crate::agent_access::domains::policy::{
    hide_missing_resource, page_window, read_snapshot, resolve_workspace_project,
    resource_access_error,
};
use crate::agent_access::domains::revision::{bump_revision_from, read_revision_snapshot};
use crate::agent_access::domains::{idempotency, DomainKind};
use crate::agent_access::store::WriteGuard;
use crate::agent_access::{Page, Principal};
use crate::commands::project_workspace::{
    workspace_item_get_in_conn, workspace_item_list_page_in_conn, workspace_item_save_in_conn,
    WorkspaceItem, WorkspaceItemListFilter, ITEM_REVISION_KIND, ITEM_STATUSES,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

mod deletion;
pub use deletion::{delete_with_request, preview_deletion, DELETE};

pub const SAVE: &str = "workspace.item.save";

pub fn is_write_operation(action: &str) -> bool {
    matches!(action, SAVE | DELETE)
}

fn authorize_replay(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    expected_domain: Option<DomainKind>,
    input: &Value,
) -> AppResult<()> {
    let project = resolve_workspace_project(conn, principal, project_ref, expected_domain, true)?;
    if let Some(id) = input["id"].as_str() {
        owned_item(conn, &project, id.trim())?;
    }
    Ok(())
}

/// 工作空间事项写入参数。缺失字段保持原值；`stage` / `metadata_json` / `parent_id`
/// 的显式 null 有明确语义（清空阶段、重置元数据、解除父级），因此使用三态解析。
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SaveItemInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(
        default,
        deserialize_with = "crate::commands::tasks::deserialize_optional_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub stage: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_order: Option<i64>,
    #[serde(
        default,
        deserialize_with = "crate::commands::tasks::deserialize_optional_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub metadata_json: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "crate::commands::tasks::deserialize_optional_field",
        skip_serializing_if = "Option::is_none"
    )]
    pub parent_id: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_revision: Option<i64>,
}

fn normalize_filter_text(
    raw: Option<String>,
    field: &str,
    max_chars: usize,
) -> AppResult<Option<String>> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    if value.chars().count() > max_chars || value.chars().any(char::is_control) {
        return Err(AppError::Validation(format!("{field}格式非法")));
    }
    Ok(Some(value.to_string()))
}

fn normalize_item_filter(
    parent_id: Option<String>,
    stage: Option<String>,
    status: Option<String>,
) -> AppResult<WorkspaceItemListFilter> {
    let parent_id = normalize_filter_text(parent_id, "父级事项", 64)?;
    let stage = normalize_filter_text(stage, "阶段", 64)?;
    let status = match status {
        Some(value) if !value.trim().is_empty() => {
            let value = value.trim();
            if !ITEM_STATUSES.contains(&value) {
                return Err(AppError::Validation(format!(
                    "事项状态只允许 {} 之一",
                    ITEM_STATUSES.join(" | ")
                )));
            }
            Some(value.to_string())
        }
        _ => None,
    };
    Ok(WorkspaceItemListFilter {
        parent_id,
        stage,
        status,
    })
}

/// 分页读取工作空间事项；筛选、总数与 revision 在同一 SQLite 快照内完成。
pub fn list_items(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    expected_domain: Option<DomainKind>,
    parent_id: Option<String>,
    stage: Option<String>,
    status: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<WorkspaceItem>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    let filter = normalize_item_filter(parent_id, stage, status)?;
    read_snapshot(db, |conn| {
        let project =
            resolve_workspace_project(conn, principal, project_ref, expected_domain, false)?;
        let (items, total) =
            workspace_item_list_page_in_conn(conn, &project, &filter, limit, offset)?;
        Ok((
            items,
            Page::new(limit, offset, u32::try_from(total).unwrap_or(u32::MAX)),
        ))
    })
}

/// 读取单个事项；跨项目与不存在统一表现为「资源不可访问」。
pub fn get_item(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    expected_domain: Option<DomainKind>,
    item_id: &str,
) -> AppResult<WorkspaceItem> {
    let item_id = item_id.trim();
    if item_id.is_empty() {
        return Err(AppError::Validation("事项 ID 不能为空".into()));
    }
    read_snapshot(db, |conn| {
        let project =
            resolve_workspace_project(conn, principal, project_ref, expected_domain, false)?;
        workspace_item_get_in_conn(conn, &project, item_id).map_err(hide_missing_resource)
    })
}

fn owned_item(conn: &Connection, project: &str, item_id: &str) -> AppResult<WorkspaceItem> {
    workspace_item_get_in_conn(conn, project, item_id).map_err(hide_missing_resource)
}

/// 四入口共用的事务内事项保存；权限、revision 与业务写入在同一事务。
pub fn save_item_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    expected_domain: Option<DomainKind>,
    input: SaveItemInput,
    guard: &dyn WriteGuard,
) -> AppResult<WorkspaceItem> {
    let project = resolve_workspace_project(conn, principal, project_ref, expected_domain, true)?;
    let input_id = match input.id.as_deref() {
        Some(value) if value.trim().is_empty() => {
            return Err(AppError::Validation("事项 ID 不能为空".into()));
        }
        Some(value) => Some(value.trim().to_string()),
        None => None,
    };
    let before = match input_id.as_deref() {
        Some(item_id) => Some(owned_item(conn, &project, item_id)?),
        None => None,
    };
    let expected_revision = match &before {
        Some(row) => {
            let expected = input
                .expected_revision
                .ok_or_else(|| AppError::Validation("更新事项必须提供 expected_revision".into()))?;
            if expected < 0 {
                return Err(AppError::Validation("expected_revision 不能为负数".into()));
            }
            let current =
                read_revision_snapshot(conn, ITEM_REVISION_KIND, &row.id, &row.updated_at)?;
            if current.revision != expected {
                return Err(AppError::Conflict(format!(
                    "版本冲突：expected_revision={expected}，当前 revision={}",
                    current.revision
                )));
            }
            Some(expected)
        }
        None => {
            if input.expected_revision.is_some() {
                return Err(AppError::Validation(
                    "创建事项不接受 expected_revision".into(),
                ));
            }
            None
        }
    };

    let title = input
        .title
        .or_else(|| before.as_ref().map(|row| row.title.clone()))
        .ok_or_else(|| AppError::Validation("创建事项必须提供 title".into()))?;
    let stage = match input.stage {
        Some(value) => value,
        None => before.as_ref().map(|row| row.stage.clone()),
    };
    let status = input
        .status
        .or_else(|| before.as_ref().map(|row| row.status.clone()));
    let sort_order = input
        .sort_order
        .or_else(|| before.as_ref().map(|row| row.sort_order));
    let metadata_json = match input.metadata_json {
        Some(value) => value,
        None => before.as_ref().map(|row| row.metadata_json.clone()),
    };
    let parent_id = match input.parent_id {
        Some(value) => value,
        None => before.as_ref().and_then(|row| row.parent_id.clone()),
    };

    guard.check(conn)?;
    let saved = workspace_item_save_in_conn(
        conn,
        input_id,
        &project,
        parent_id,
        title,
        stage,
        status,
        sort_order,
        metadata_json,
    )?;
    let revision = bump_revision_from(
        conn,
        ITEM_REVISION_KIND,
        &saved.id,
        expected_revision,
        principal,
        before.as_ref().map_or("", |row| row.updated_at.as_str()),
        &saved.updated_at,
        "",
    )?;
    guard.record_operation(conn, ITEM_REVISION_KIND, &saved.id)?;
    let mut saved = saved;
    saved.revision = revision;
    Ok(saved)
}

pub fn save_item_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    expected_domain: Option<DomainKind>,
    input: SaveItemInput,
    guard: &dyn WriteGuard,
) -> AppResult<WorkspaceItem> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let result =
            save_item_in_conn(conn, principal, project_ref, expected_domain, input, guard)?;
        guard.complete(conn)?;
        Ok(result)
    })
}

pub fn save_item_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    expected_domain: Option<DomainKind>,
    input: SaveItemInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<WorkspaceItem> {
    let payload = json!({ "projectId": project_ref, "input": input });
    let operation = if expected_domain.is_some() {
        "development.item.save"
    } else {
        SAVE
    };
    idempotency::execute_authorized(
        db,
        principal,
        operation,
        ITEM_REVISION_KIND,
        project_ref,
        request_id,
        &payload,
        guard,
        |conn| {
            authorize_replay(
                conn,
                principal,
                project_ref,
                expected_domain,
                &payload["input"],
            )
        },
        |conn, kind, id| {
            if kind != ITEM_REVISION_KIND {
                return Err(resource_access_error());
            }
            let project =
                resolve_workspace_project(conn, principal, project_ref, expected_domain, false)?;
            owned_item(conn, &project, id)
        },
        |conn, stacked| {
            save_item_in_conn(
                conn,
                principal,
                project_ref,
                expected_domain,
                input,
                stacked,
            )
        },
    )
}

/// 事项写入响应：顶层 id/projectId/revision 供 CLI/MCP Operation 与 REST 恢复复用。
pub fn item_response(item: &WorkspaceItem) -> AppResult<Value> {
    Ok(json!({
        "item": item,
        "id": item.id,
        "projectId": item.project_id,
        "revision": item.revision,
    }))
}

pub fn rebuild_item_committed(
    db: &Db,
    principal: &Principal,
    id: &str,
    expected_domain: Option<DomainKind>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let item = workspace_item_get_in_conn_for_recovery(conn, id)?;
        let project =
            resolve_workspace_project(conn, principal, &item.project_id, expected_domain, false)?;
        if project != item.project_id {
            return Err(resource_access_error());
        }
        item_response(&item)
    })
}

/// 幂等恢复只按资源 ID 读取；项目归属随后由领域授权复核。
fn workspace_item_get_in_conn_for_recovery(
    conn: &Connection,
    item_id: &str,
) -> AppResult<WorkspaceItem> {
    let project: Option<String> = conn
        .query_row(
            "SELECT project_id FROM workspace_items WHERE id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .optional()?;
    let project = project.ok_or_else(resource_access_error)?;
    workspace_item_get_in_conn(conn, &project, item_id).map_err(hide_missing_resource)
}
