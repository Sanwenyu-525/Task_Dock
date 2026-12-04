//! 开发领域读取已保存的快照、证据和关联构建的台账元信息。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::agent_access::permissions;
use crate::agent_access::store::WriteGuard;
use crate::agent_access::{Page, Principal};
use crate::commands::development_workspace::{
    dws_task_link_save_in_conn, read_linked_build_record, valid_linked_build_id,
    MAX_LEDGER_TOTAL_BYTES,
};
use crate::commands::project_workspace::{WorkspaceItem, ITEM_REVISION_KIND};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::mcp::permissions::Capability;

use super::policy::{
    hide_missing_resource, page_window, read_snapshot, resolve_authorized_project,
    resource_access_error,
};
use super::registry::{DomainKind, DomainOperationDef, Interface, OperationAccess};
use super::revision::bump_revision_from;

const INTERFACES: &[Interface] = &[Interface::Cli, Interface::Mcp, Interface::Rest];
const LINK: &str = "development.task_link";
const CREATE_LINK: &str = "development.task_link.create";
const ITEM_LIST: &str = "development.item.list";
const ITEM_GET: &str = "development.item.get";
const ITEM_SAVE: &str = "development.item.save";

pub const OPERATIONS: &[DomainOperationDef] = &[
    read_def("development.summary.get", "development.summary"),
    read_def("development.git.snapshot.get", "development.git"),
    read_def(
        "development.task_evidence.list",
        "development.task_evidence",
    ),
    read_def("development.build_trace.list", "development.build_trace"),
    read_def(ITEM_LIST, ITEM_REVISION_KIND),
    read_def(ITEM_GET, ITEM_REVISION_KIND),
    DomainOperationDef {
        id: ITEM_SAVE,
        domain: DomainKind::Development,
        access: OperationAccess::Write,
        resource_kind: ITEM_REVISION_KIND,
        permission: Capability::ProjectsWrite,
        interfaces: INTERFACES,
        // 创建没有旧版本；已有 id 的更新由领域核心强制要求 expected_revision。
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(96 * 1024),
    },
    DomainOperationDef {
        id: CREATE_LINK,
        domain: DomainKind::Development,
        access: OperationAccess::Write,
        resource_kind: LINK,
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(4096),
    },
];

const fn read_def(id: &'static str, resource_kind: &'static str) -> DomainOperationDef {
    DomainOperationDef {
        id,
        domain: DomainKind::Development,
        access: OperationAccess::Read,
        resource_kind,
        permission: Capability::ProjectsRead,
        interfaces: INTERFACES,
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    }
}

pub fn get_summary(db: &Db, principal: &Principal, project_ref: &str) -> AppResult<Value> {
    db.with_read(|conn| {
        let project = resolve_authorized_project(
            conn,
            principal,
            project_ref,
            DomainKind::Development,
            false,
        )?;
        conn.query_row(
            "SELECT name, status, EXISTS(SELECT 1 FROM dws_workspace_probes WHERE project_id=p.id)
             FROM workspace_projects p WHERE p.id=?1",
            [&project],
            |row| {
                Ok(json!({
                    "projectId": project,
                    "name": row.get::<_, String>(0)?,
                    "status": row.get::<_, String>(1)?,
                    "hasGitSnapshot": row.get::<_, bool>(2)?,
                }))
            },
        )
        .map_err(AppError::from)
    })
}

pub fn get_git_snapshot(db: &Db, principal: &Principal, project_ref: &str) -> AppResult<Value> {
    db.with_read(|conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Development, false)?;
        Ok(conn
            .query_row(
                "SELECT probed_at, git_status, branch, detached, head_sha, dirty_count, is_worktree
                 FROM dws_workspace_probes WHERE project_id=?1 ORDER BY probed_at DESC, id DESC LIMIT 1",
                [&project],
                |row| {
                    Ok(json!({
                        "projectId": project,
                        "probedAt": row.get::<_, String>(0)?,
                        "status": row.get::<_, String>(1)?,
                        "branch": row.get::<_, Option<String>>(2)?,
                        "detached": row.get::<_, bool>(3)?,
                        "headSha": row.get::<_, Option<String>>(4)?,
                        "dirtyCount": row.get::<_, Option<i64>>(5)?,
                        "isWorktree": row.get::<_, bool>(6)?,
                    }))
                },
            )
            .optional()?
            .unwrap_or(Value::Null))
    })
}

use crate::agent_access::service::workspace_items as shared_items;
pub use crate::agent_access::service::workspace_items::{item_response, SaveItemInput};

pub fn list_items(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    parent_id: Option<String>,
    stage: Option<String>,
    status: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<WorkspaceItem>, Page)> {
    shared_items::list_items(
        db,
        principal,
        project_ref,
        Some(DomainKind::Development),
        parent_id,
        stage,
        status,
        limit,
        offset,
    )
}
pub fn get_item(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    item_id: &str,
) -> AppResult<WorkspaceItem> {
    shared_items::get_item(
        db,
        principal,
        project_ref,
        Some(DomainKind::Development),
        item_id,
    )
}
pub fn save_item_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    input: SaveItemInput,
    guard: &dyn WriteGuard,
) -> AppResult<WorkspaceItem> {
    shared_items::save_item_in_conn(
        conn,
        principal,
        project_ref,
        Some(DomainKind::Development),
        input,
        guard,
    )
}
pub fn save_item_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SaveItemInput,
    guard: &dyn WriteGuard,
) -> AppResult<WorkspaceItem> {
    shared_items::save_item_with_guard(
        db,
        principal,
        project_ref,
        Some(DomainKind::Development),
        input,
        guard,
    )
}
pub fn save_item_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SaveItemInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<WorkspaceItem> {
    shared_items::save_item_with_request(
        db,
        principal,
        project_ref,
        Some(DomainKind::Development),
        input,
        request_id,
        guard,
    )
}
pub fn rebuild_item_committed(db: &Db, principal: &Principal, id: &str) -> AppResult<Value> {
    shared_items::rebuild_item_committed(db, principal, id, Some(DomainKind::Development))
}

pub(crate) fn require_project_task(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    task: &str,
) -> AppResult<()> {
    let linked: bool = conn.query_row(
        "SELECT EXISTS(
             SELECT 1 FROM workspace_task_links l JOIN tasks t ON t.id=l.task_id
             WHERE l.project_id=?1 AND l.task_id=?2
         )",
        params![project, task],
        |row| row.get(0),
    )?;
    if !linked {
        return Err(resource_access_error());
    }
    if let Some(grant) = &principal.import {
        let agent = grant.agent_row_id.as_deref().ok_or_else(|| {
            AppError::Forbidden("开发证据导入需要绑定有任务读取权限的 Agent".into())
        })?;
        return permissions::require_agent_in_conn(conn, agent, Capability::TasksRead, task);
    }
    permissions::require_in_conn(conn, principal, Capability::TasksRead, task)
}

pub fn list_task_evidence(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    task: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<Value>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    // 授权、总数、页内容与每行「是否已关联」必须来自同一 SQLite 快照。
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(
            conn,
            principal,
            project_ref,
            DomainKind::Development,
            false,
        )?;
        let task = task.trim();
        require_project_task(conn, principal, &project, task)?;
        let total: u32 = conn.query_row(
            "SELECT (SELECT COUNT(*) FROM dev_handoff_packs WHERE task_id=?1)
                  + (SELECT COUNT(*) FROM dev_acceptance_records WHERE subject_kind='task' AND subject_id=?1)",
            [task],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(
            "WITH evidence(id, kind, title, verdict, created_at) AS (
                 SELECT id, 'handoff', title, NULL, created_at FROM dev_handoff_packs WHERE task_id=?1
                 UNION ALL
                 SELECT id, 'acceptance', NULL, verdict, created_at
                 FROM dev_acceptance_records WHERE subject_kind='task' AND subject_id=?1
             )
             SELECT e.*, EXISTS (
                 SELECT 1 FROM dws_task_links l WHERE l.project_id=?2 AND l.task_id=?1
                 AND ((e.kind='handoff' AND l.handoff_pack_id=e.id)
                      OR (e.kind='acceptance' AND l.acceptance_record_id=e.id))
             )
             FROM evidence e ORDER BY created_at DESC, kind, id LIMIT ?3 OFFSET ?4",
        )?;
        let rows = stmt
            .query_map(params![task, project, limit, offset], |row| {
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "kind": row.get::<_, String>(1)?,
                    "title": row.get::<_, Option<String>>(2)?,
                    "verdict": row.get::<_, Option<String>>(3)?,
                    "createdAt": row.get::<_, String>(4)?,
                    "linked": row.get::<_, bool>(5)?,
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((rows, Page::new(limit, offset, total)))
    })
}

/// 从当前任务已存在的构建关联定位仓库台账。先完成授权与分页，再读取该页台账。
pub fn list_build_trace(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    task: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<Value>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    let task = task.trim();
    let (links, total) = read_snapshot(db, |conn| {
        let project = resolve_authorized_project(
            conn,
            principal,
            project_ref,
            DomainKind::Development,
            false,
        )?;
        require_project_task(conn, principal, &project, task)?;
        let total = conn.query_row(
            "SELECT COUNT(*) FROM dws_task_links WHERE project_id = ?1 AND task_id = ?2 AND build_id <> ''",
            params![project, task],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT l.id, l.build_id, repo.root_path
             FROM dws_task_links l
             JOIN workspace_projects p ON p.id = l.project_id
             LEFT JOIN dev_projects repo ON repo.id = COALESCE(l.dev_project_id, p.dev_project_id)
             WHERE l.project_id = ?1 AND l.task_id = ?2 AND l.build_id <> ''
             ORDER BY l.updated_at DESC, l.id LIMIT ?3 OFFSET ?4",
        )?;
        let links = stmt
            .query_map(params![project, task, limit, offset], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok((links, total))
    })?;
    let mut budget = MAX_LEDGER_TOTAL_BYTES;
    let items = links
        .into_iter()
        .map(|(link_id, build_id, repo)| {
            let build_id = valid_linked_build_id(&build_id).then_some(build_id);
            let record = repo
                .as_deref()
                .zip(build_id.as_deref())
                .and_then(|(root, id)| read_linked_build_record(root, id, &mut budget));
            json!({
                "linkId": link_id,
                "buildId": build_id,
                "record": record,
            })
        })
        .collect();
    Ok((items, Page::new(limit, offset, total)))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CreateTaskLinkInput {
    pub task_id: String,
    pub handoff_pack_id: Option<String>,
    pub acceptance_record_id: Option<String>,
    pub note: Option<String>,
}

pub fn create_task_link_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    input: CreateTaskLinkInput,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Development, true)?;
    let task = input.task_id.trim();
    require_project_task(conn, principal, &project, task)?;
    let pack = input
        .handoff_pack_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let record = input
        .acceptance_record_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    if pack.is_none() && record.is_none() {
        return Err(AppError::Validation(
            "需提供任务的交接包或验收记录 ID".into(),
        ));
    }
    if let Some(pack) = pack {
        let valid = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM dev_handoff_packs WHERE id=?1 AND task_id=?2)",
            params![pack, task],
            |row| row.get::<_, bool>(0),
        )?;
        if !valid {
            return Err(resource_access_error());
        }
    }
    if let Some(record) = record {
        let valid = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM dev_acceptance_records
             WHERE id=?1 AND subject_kind='task' AND subject_id=?2)",
            params![record, task],
            |row| row.get::<_, bool>(0),
        )?;
        if !valid {
            return Err(resource_access_error());
        }
    }
    let saved = dws_task_link_save_in_conn(
        conn,
        &project,
        Some(task.to_string()),
        None,
        pack.map(str::to_string),
        None,
        record.map(str::to_string),
        input.note,
        true,
    )?;
    guard.record_operation(conn, LINK, &saved.id)?;
    Ok(json!({
        "id": saved.id, "projectId": project, "taskId": task,
        "handoffPackId": saved.handoff_pack_id, "acceptanceRecordId": saved.acceptance_record_id,
        "note": saved.note, "updatedAt": saved.updated_at,
    }))
}

fn read_link(conn: &Connection, principal: &Principal, id: &str) -> AppResult<Value> {
    let (project, task, pack, record, note, updated): (
        String,
        String,
        String,
        String,
        String,
        String,
    ) = conn
        .query_row(
            "SELECT project_id, task_id, handoff_pack_id, acceptance_record_id, note, updated_at
             FROM dws_task_links WHERE id=?1",
            [id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(resource_access_error)?;
    resolve_authorized_project(conn, principal, &project, DomainKind::Development, false)?;
    require_project_task(conn, principal, &project, &task)?;
    Ok(json!({
        "id": id, "projectId": project, "taskId": task,
        "handoffPackId": pack, "acceptanceRecordId": record, "note": note, "updatedAt": updated,
    }))
}

pub fn create_task_link_with_guard(
    db: &Db,
    principal: &Principal,
    project: &str,
    input: CreateTaskLinkInput,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = create_task_link_in_conn(conn, principal, project, input, guard)?;
        guard.complete(conn)?;
        Ok(value)
    })
}

pub fn create_task_link_with_request(
    db: &Db,
    principal: &Principal,
    project: &str,
    input: CreateTaskLinkInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({ "projectId": project, "input": input });
    super::idempotency::execute(
        db,
        principal,
        CREATE_LINK,
        project,
        request_id,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != LINK {
                return Err(resource_access_error());
            }
            read_link(conn, principal, id)
        },
        |conn, guard| create_task_link_in_conn(conn, principal, project, input, guard),
    )
}

pub fn rebuild_committed(db: &Db, principal: &Principal, id: &str) -> AppResult<Value> {
    // 关联行与归属项目必须同快照：重放期间关联被删除时不得用旧授权放行。
    read_snapshot(db, |conn| read_link(conn, principal, id))
}
