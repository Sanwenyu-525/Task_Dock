//! 游戏领域的登记数据能力；不执行引擎、构建、测试或读取登记文件。
//! 写核心复用 Game 命令层，在入口持有的同一事务内完成归属、版本和操作记录。

use std::path::Path;

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::agent_access::store::WriteGuard;
use crate::agent_access::{Page, Principal};
use crate::commands::game_handoff::{
    create_delivery_in_conn, get_delivery_report_in_conn, get_handoff_context_in_conn,
    GameDeliveryCreateInput,
};
use crate::commands::game_workspace::{
    game_asset_get_in_conn, game_asset_list_page_in_conn, game_asset_save_in_conn,
    game_build_get_in_conn, game_build_list_page_in_conn, game_build_save_in_conn,
    game_project_facts_get_in_conn, game_project_facts_save_in_conn, game_test_get_in_conn,
    game_test_list_page_in_conn, game_test_save_in_conn, validate_game_asset_relative_path,
    GameAsset, GameAssetPathPolicy, GameBuild, GameProjectFact, GameTestRecord,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::mcp::permissions::Capability;

use super::policy::{
    page_window, project_relative_path, read_snapshot, resolve_authorized_project,
    resource_access_error, resource_owner_scope,
};
use super::registry::{DomainKind, DomainOperationDef, Interface, OperationAccess};
use super::revision::{bump_revision_from, read_revision_snapshot};

pub const MAX_CREATE_PAYLOAD_BYTES: usize = 16 * 1024;
pub(crate) const CONFIRMABLE_ENGINES: &[&str] = &["unity", "unreal", "godot", "custom"];

pub const OPERATIONS: &[DomainOperationDef] = &[
    DomainOperationDef {
        id: "game.facts.get",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.facts",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.facts.confirm",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.facts",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        // 仅首次创建不需要版本；已有事实必须提供 ID 和当前版本。
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
    DomainOperationDef {
        id: "game.asset.list",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.asset",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.asset.save",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.asset",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        // 新建没有旧版本；更新必须在领域核心提供 expected_revision。
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
    DomainOperationDef {
        id: "game.build.list",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.build",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.test.list",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.test",
        permission: Capability::ProjectsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.build.create",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.build",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
    DomainOperationDef {
        id: "game.test.create",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.test",
        permission: Capability::ProjectsWrite,
        interfaces: &[
            Interface::Cli,
            Interface::Mcp,
            Interface::Rest,
            Interface::File,
        ],
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
    DomainOperationDef {
        id: "game.handoff.get",
        domain: DomainKind::Game,
        access: OperationAccess::Read,
        resource_kind: "game.handoff",
        permission: Capability::HandoffsRead,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        revision_required: false,
        request_id_required: false,
        max_payload_bytes: None,
    },
    DomainOperationDef {
        id: "game.delivery.create",
        domain: DomainKind::Game,
        access: OperationAccess::Write,
        resource_kind: "game.delivery",
        permission: Capability::HandoffsWrite,
        interfaces: &[Interface::Cli, Interface::Mcp, Interface::Rest],
        // 交接版本与对象 revision 由领域核心复核；通用 revision 字段不适用。
        revision_required: false,
        request_id_required: true,
        max_payload_bytes: Some(MAX_CREATE_PAYLOAD_BYTES),
    },
];

/// 人工确认引擎，不接收扫描证据、路径或执行参数；省略版本表示未知。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfirmFactsInput {
    pub id: Option<String>,
    pub engine: String,
    pub engine_version: Option<String>,
    pub expected_revision: Option<i64>,
}

/// 仅登记项目相对引用，不读取文件；更新省略 note/item_id 时保留，空串可清空。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SaveAssetInput {
    pub id: Option<String>,
    pub kind: String,
    pub name: String,
    pub relative_path: String,
    pub item_id: Option<String>,
    pub note: Option<String>,
    pub expected_revision: Option<i64>,
}

/// 只允许登记元数据：ID 与来源由服务端决定，不接收本机路径或执行参数。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateBuildInput {
    pub target: String,
    pub engine: Option<String>,
    pub config: Option<String>,
    pub status: String,
    pub built_at: Option<String>,
    pub log_summary: Option<String>,
    pub item_id: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateTestInput {
    pub build_id: Option<String>,
    pub title: String,
    pub scope: Option<String>,
    pub result: String,
    pub tested_at: Option<String>,
    pub summary: Option<String>,
    pub defect_count: Option<i64>,
    pub item_id: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentGameFact {
    pub id: String,
    pub project_id: String,
    pub engine: String,
    pub detection_method: String,
    pub engine_version: String,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentGameAsset {
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub name: String,
    /// 仅供展示的词法相对引用；不代表文件存在，也不是文件读取授权。
    pub relative_path: Option<String>,
    pub size_bytes: i64,
    pub modified_at: String,
    pub item_id: Option<String>,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentGameBuild {
    pub id: String,
    pub project_id: String,
    pub target: String,
    pub engine: String,
    pub config: String,
    /// 登记者报告的状态，不是 Task Dock 执行或验证的结果。
    pub status: String,
    pub built_at: String,
    pub log_summary: String,
    pub source: String,
    pub item_id: Option<String>,
    pub note: String,
    pub verification_status: String,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentGameTest {
    pub id: String,
    pub project_id: String,
    pub build_id: Option<String>,
    pub title: String,
    pub scope: String,
    /// 登记者报告的结果，不是 Task Dock 执行或验证的结果。
    pub result: String,
    pub tested_at: String,
    pub summary: String,
    pub defect_count: i64,
    pub item_id: Option<String>,
    pub note: String,
    pub verification_status: String,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}

fn linked_item(conn: &Connection, project: &str, id: Option<String>) -> AppResult<Option<String>> {
    let Some(id) = id else {
        return Ok(None);
    };
    let visible: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_items WHERE id = ?1 AND project_id = ?2)",
        rusqlite::params![id, project],
        |r| r.get(0),
    )?;
    Ok(visible.then_some(id))
}

fn asset_dto(conn: &Connection, root: &str, row: GameAsset) -> AppResult<AgentGameAsset> {
    let revision = read_revision_snapshot(conn, "game.asset", &row.id, &row.updated_at)?.revision;
    Ok(AgentGameAsset {
        relative_path: if Path::new(&row.path).is_absolute() {
            project_relative_path(Path::new(root), Path::new(&row.path))
        } else {
            validate_game_asset_relative_path(&row.path).ok()
        },
        item_id: linked_item(conn, &row.project_id, row.item_id)?,
        id: row.id,
        project_id: row.project_id,
        kind: row.kind,
        name: row.name,
        size_bytes: row.size_bytes,
        modified_at: row.modified_at,
        note: row.note,
        created_at: row.created_at,
        updated_at: row.updated_at,
        revision,
    })
}

fn build_dto(conn: &Connection, row: GameBuild) -> AppResult<AgentGameBuild> {
    let revision = read_revision_snapshot(conn, "game.build", &row.id, &row.updated_at)?.revision;
    Ok(AgentGameBuild {
        item_id: linked_item(conn, &row.project_id, row.item_id)?,
        id: row.id,
        project_id: row.project_id,
        target: row.target,
        engine: row.engine,
        config: row.config,
        status: row.status,
        built_at: row.built_at,
        log_summary: row.log_summary,
        source: row.source,
        note: row.note,
        verification_status: "unverified".into(),
        created_at: row.created_at,
        updated_at: row.updated_at,
        revision,
    })
}

fn test_dto(conn: &Connection, row: GameTestRecord) -> AppResult<AgentGameTest> {
    let revision = read_revision_snapshot(conn, "game.test", &row.id, &row.updated_at)?.revision;
    let build_id = match row.build_id {
        Some(id) if game_build_get_in_conn(conn, &row.project_id, &id)?.is_some() => Some(id),
        _ => None,
    };
    Ok(AgentGameTest {
        item_id: linked_item(conn, &row.project_id, row.item_id)?,
        id: row.id,
        project_id: row.project_id,
        build_id,
        title: row.title,
        scope: row.scope,
        result: row.result,
        tested_at: row.tested_at,
        summary: row.summary,
        defect_count: row.defect_count,
        note: row.note,
        verification_status: "unverified".into(),
        created_at: row.created_at,
        updated_at: row.updated_at,
        revision,
    })
}

fn facts_dto(conn: &Connection, row: GameProjectFact) -> AppResult<AgentGameFact> {
    let revision = read_revision_snapshot(conn, "game.facts", &row.id, &row.updated_at)?.revision;
    Ok(AgentGameFact {
        id: row.id,
        project_id: row.project_id,
        engine: row.engine,
        detection_method: row.detection_method,
        engine_version: row.engine_version,
        created_at: row.created_at,
        updated_at: row.updated_at,
        revision,
    })
}

pub fn get_facts(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
) -> AppResult<Option<AgentGameFact>> {
    // 事实行与 revision 必须在同一快照，否则会返回「旧事实 + 新 revision」。
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        game_project_facts_get_in_conn(conn, &project)?
            .map(|row| facts_dto(conn, row))
            .transpose()
    })
}

pub fn list_assets(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentGameAsset>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    // 资源行、总数、关联事项状态与每条 revision 必须来自同一 SQLite 快照。
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let root: String = conn.query_row(
            "SELECT root_path FROM workspace_projects WHERE id = ?1",
            [&project],
            |r| r.get(0),
        )?;
        let (rows, total) = game_asset_list_page_in_conn(conn, &project, limit, offset)?;
        let items = rows
            .into_iter()
            .map(|row| asset_dto(conn, &root, row))
            .collect::<AppResult<Vec<_>>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

pub fn list_builds(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentGameBuild>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let (rows, total) = game_build_list_page_in_conn(conn, &project, limit, offset)?;
        let items = rows
            .into_iter()
            .map(|row| build_dto(conn, row))
            .collect::<AppResult<Vec<_>>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

pub fn list_tests(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentGameTest>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let (rows, total) = game_test_list_page_in_conn(conn, &project, limit, offset)?;
        let items = rows
            .into_iter()
            .map(|row| test_dto(conn, row))
            .collect::<AppResult<Vec<_>>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

fn validate_payload<T: Serialize>(input: &T) -> AppResult<()> {
    let payload =
        serde_json::to_vec(input).map_err(|_| AppError::Validation("登记输入无效".into()))?;
    if payload.len() > MAX_CREATE_PAYLOAD_BYTES {
        return Err(AppError::Validation("登记输入超过 16384 字节上限".into()));
    }
    Ok(())
}

pub fn get_handoff(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    handoff_id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let handoff = get_handoff_context_in_conn(conn, &project, handoff_id)?;
        resource_owner_scope(Ok(serde_json::to_value(handoff)?))
    })
}

/// Agent 回执输入：身份、项目、requestId 由入口提供，不接受自报。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SubmitDeliveryInput {
    pub handoff_id: String,
    pub expected_handoff_revision: i64,
    pub result: String,
    pub summary: String,
    #[serde(default)]
    pub completed_items: Vec<String>,
    #[serde(default)]
    pub changed_files: Vec<String>,
    #[serde(default)]
    pub commit_refs: Vec<String>,
    #[serde(default)]
    pub test_commands: Vec<String>,
    #[serde(default)]
    pub test_results: Vec<String>,
    #[serde(default)]
    pub evidence: Vec<String>,
    #[serde(default)]
    pub unverified_scope: String,
    #[serde(default)]
    pub deviations: String,
    #[serde(default)]
    pub risks: String,
    #[serde(default)]
    pub rollback_plan: String,
}

fn delivery_command_input(
    project_id: &str,
    principal: &Principal,
    request_id: &str,
    input: SubmitDeliveryInput,
) -> GameDeliveryCreateInput {
    GameDeliveryCreateInput {
        project_id: project_id.to_string(),
        handoff_id: input.handoff_id,
        expected_handoff_revision: input.expected_handoff_revision,
        result: input.result,
        summary: input.summary,
        completed_items: input.completed_items,
        changed_files: input.changed_files,
        commit_refs: input.commit_refs,
        test_commands: input.test_commands,
        test_results: input.test_results,
        evidence: input.evidence,
        unverified_scope: input.unverified_scope,
        deviations: input.deviations,
        risks: input.risks,
        rollback_plan: input.rollback_plan,
        submitted_by: if principal.agent_id.trim().is_empty() {
            "local".to_string()
        } else {
            principal.agent_id.clone()
        },
        request_id: request_id.to_string(),
    }
}

fn recover_delivery(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<serde_json::Value> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    let report = get_delivery_report_in_conn(conn, &project, id)?;
    Ok(serde_json::to_value(report)?)
}

pub fn submit_delivery_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SubmitDeliveryInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<serde_json::Value> {
    let payload = serde_json::json!({"projectId": project_ref, "input": input});
    super::idempotency::execute(
        db,
        principal,
        "game.delivery.create",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != "game.delivery" {
                return Err(resource_access_error());
            }
            recover_delivery(conn, principal, project_ref, id)
        },
        |conn, stacked| {
            let project = resolve_authorized_project(
                conn,
                principal,
                project_ref,
                DomainKind::Game,
                true,
            )?;
            let command = delivery_command_input(&project, principal, request_id, input);
            validate_payload(&command)?;
            let report = create_delivery_in_conn(conn, command)?;
            stacked.record_operation(conn, "game.delivery", &report.id)?;
            Ok(serde_json::to_value(report)?)
        },
    )
}

pub fn submit_delivery_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SubmitDeliveryInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<serde_json::Value> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = submit_delivery_in_conn(
            conn,
            principal,
            project_ref,
            input,
            request_id,
            guard,
        )?;
        guard.complete(conn)?;
        Ok(value)
    })
}

pub fn submit_delivery_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    input: SubmitDeliveryInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<serde_json::Value> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    let command = delivery_command_input(&project, principal, request_id, input);
    validate_payload(&command)?;
    let report = create_delivery_in_conn(conn, command)?;
    guard.record_operation(conn, "game.delivery", &report.id)?;
    Ok(serde_json::to_value(report)?)
}

fn ensure_links(
    conn: &Connection,
    project: &str,
    item_id: Option<&str>,
    build_id: Option<&str>,
) -> AppResult<()> {
    if let Some(id) = item_id.map(str::trim).filter(|id| !id.is_empty()) {
        if linked_item(conn, project, Some(id.to_string()))?.is_none() {
            return Err(resource_access_error());
        }
    }
    if let Some(id) = build_id.map(str::trim).filter(|id| !id.is_empty()) {
        if game_build_get_in_conn(conn, project, id)?.is_none() {
            return Err(resource_access_error());
        }
    }
    Ok(())
}

pub(crate) fn confirm_facts_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    input: ConfirmFactsInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameFact> {
    let project = resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    validate_payload(&input)?;
    if !CONFIRMABLE_ENGINES.contains(&input.engine.trim()) {
        return Err(AppError::Validation(
            "人工确认只允许 unity | unreal | godot | custom".into(),
        ));
    }
    if input.expected_revision.is_some_and(|revision| revision < 0) {
        return Err(AppError::Validation("expected_revision 不得小于 0".into()));
    }
    let before = game_project_facts_get_in_conn(conn, &project)?;
    match (input.id.as_deref(), before.as_ref()) {
        (Some(id), _) if id.trim().is_empty() => {
            return Err(AppError::Validation("引擎事实 ID 不能为空".into()));
        }
        (Some(id), Some(row)) if id.trim() == row.id => {
            let expected = input.expected_revision.ok_or_else(|| {
                AppError::Validation("更新引擎事实必须提供 expected_revision".into())
            })?;
            let current = read_revision_snapshot(conn, "game.facts", &row.id, &row.updated_at)?;
            if expected != current.revision {
                return Err(AppError::Conflict(format!(
                    "版本冲突：expected_revision={expected}，当前 revision={}",
                    current.revision
                )));
            }
        }
        (Some(_), _) => return Err(resource_access_error()),
        (None, Some(_)) => {
            return Err(AppError::Validation(
                "项目已有引擎事实，请先查询当前事实，并提供 id 和 expected_revision 更新".into(),
            ));
        }
        (None, None) if input.expected_revision.is_some() => {
            return Err(AppError::Validation(
                "首次确认引擎事实不接受 expected_revision".into(),
            ));
        }
        (None, None) => {}
    }
    guard.check(conn)?;
    let saved = game_project_facts_save_in_conn(
        conn,
        project,
        input.engine,
        "manual".into(),
        None,
        input.engine_version,
    )?;
    bump_revision_from(
        conn,
        "game.facts",
        &saved.id,
        input.expected_revision,
        principal,
        before.as_ref().map_or("", |row| row.updated_at.as_str()),
        &saved.updated_at,
        "",
    )?;
    guard.record_operation(conn, "game.facts", &saved.id)?;
    facts_dto(conn, saved)
}

pub fn confirm_facts_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: ConfirmFactsInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameFact> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let saved = confirm_facts_in_conn(conn, principal, project_ref, input, guard)?;
        guard.complete(conn)?;
        Ok(saved)
    })
}

fn recover_facts(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<AgentGameFact> {
    // 恢复的是已授权写入的响应，沿用原写操作的能力。
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    let row = game_project_facts_get_in_conn(conn, &project)?
        .filter(|row| row.id == id)
        .ok_or_else(resource_access_error)?;
    facts_dto(conn, row)
}

pub fn confirm_facts_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: ConfirmFactsInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameFact> {
    let payload = serde_json::json!({"projectId": project_ref, "input": input});
    super::idempotency::execute(
        db,
        principal,
        "game.facts.confirm",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != "game.facts" {
                return Err(resource_access_error());
            }
            recover_facts(conn, principal, project_ref, id)
        },
        |conn, stacked| confirm_facts_in_conn(conn, principal, project_ref, input, stacked),
    )
}

pub fn rebuild_facts_committed(
    db: &Db,
    principal: &Principal,
    id: &str,
) -> AppResult<serde_json::Value> {
    rebuild_committed(db, principal, "game.facts.confirm", id)
}

pub(crate) fn save_asset_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    input: SaveAssetInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameAsset> {
    let project = resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    validate_payload(&input)?;
    let before = match input.id.as_deref() {
        Some(id) if id.trim().is_empty() => {
            return Err(AppError::Validation("资源 ID 不能为空".into()));
        }
        Some(id) => Some(
            game_asset_get_in_conn(conn, &project, id.trim())?.ok_or_else(resource_access_error)?,
        ),
        None => None,
    };
    if let Some(row) = &before {
        let expected = input
            .expected_revision
            .ok_or_else(|| AppError::Validation("更新资源必须提供 expected_revision".into()))?;
        let current = read_revision_snapshot(conn, "game.asset", &row.id, &row.updated_at)?;
        if expected != current.revision {
            return Err(AppError::Conflict(format!(
                "版本冲突：expected_revision={expected}，当前 revision={}",
                current.revision
            )));
        }
    } else if input.expected_revision.is_some() {
        return Err(AppError::Validation(
            "创建资源不接受 expected_revision".into(),
        ));
    }
    let item_id = input
        .item_id
        .or_else(|| before.as_ref().and_then(|row| row.item_id.clone()));
    let note = input
        .note
        .or_else(|| before.as_ref().map(|row| row.note.clone()));
    ensure_links(conn, &project, item_id.as_deref(), None)?;
    guard.check(conn)?;
    let saved = game_asset_save_in_conn(
        conn,
        input.id,
        project,
        input.kind,
        input.name,
        input.relative_path,
        item_id,
        note,
        GameAssetPathPolicy::ProjectRelativeReference,
    )?;
    bump_revision_from(
        conn,
        "game.asset",
        &saved.id,
        input.expected_revision,
        principal,
        before.as_ref().map_or("", |row| row.updated_at.as_str()),
        &saved.updated_at,
        "",
    )?;
    guard.record_operation(conn, "game.asset", &saved.id)?;
    // 相对引用无需项目本机根路径即可返回；不读取 root 或探测文件。
    asset_dto(conn, "", saved)
}

pub fn save_asset_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SaveAssetInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameAsset> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let saved = save_asset_in_conn(conn, principal, project_ref, input, guard)?;
        guard.complete(conn)?;
        Ok(saved)
    })
}

fn recover_asset(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<AgentGameAsset> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
    let root: String = conn.query_row(
        "SELECT root_path FROM workspace_projects WHERE id = ?1",
        [&project],
        |r| r.get(0),
    )?;
    asset_dto(
        conn,
        &root,
        game_asset_get_in_conn(conn, &project, id)?.ok_or_else(resource_access_error)?,
    )
}

pub fn save_asset_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: SaveAssetInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameAsset> {
    let payload = serde_json::json!({"projectId": project_ref, "input": input});
    super::idempotency::execute(
        db,
        principal,
        "game.asset.save",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, kind, id| {
            if kind != "game.asset" {
                return Err(resource_access_error());
            }
            recover_asset(conn, principal, project_ref, id)
        },
        |conn, stacked| save_asset_in_conn(conn, principal, project_ref, input, stacked),
    )
}

pub fn rebuild_asset_committed(
    db: &Db,
    principal: &Principal,
    id: &str,
) -> AppResult<serde_json::Value> {
    rebuild_committed(db, principal, "game.asset.save", id)
}

pub(crate) fn create_build_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    input: CreateBuildInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameBuild> {
    let project = resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    validate_payload(&input)?;
    ensure_links(conn, &project, input.item_id.as_deref(), None)?;
    let saved = game_build_save_in_conn(
        conn,
        None,
        project,
        input.target,
        input.engine,
        input.config,
        input.status,
        input.built_at,
        None,
        input.log_summary,
        None,
        input.item_id,
        input.note,
        "imported",
    )?;
    bump_revision_from(
        conn,
        "game.build",
        &saved.id,
        None,
        principal,
        "",
        &saved.updated_at,
        "",
    )?;
    guard.record_operation(conn, "game.build", &saved.id)?;
    build_dto(conn, saved)
}

pub(crate) fn create_test_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    input: CreateTestInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameTest> {
    let project = resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    validate_payload(&input)?;
    ensure_links(
        conn,
        &project,
        input.item_id.as_deref(),
        input.build_id.as_deref(),
    )?;
    let saved = game_test_save_in_conn(
        conn,
        None,
        project,
        input.build_id,
        input.title,
        input.scope,
        input.result,
        input.tested_at,
        input.summary,
        input.defect_count,
        input.item_id,
        input.note,
    )?;
    bump_revision_from(
        conn,
        "game.test",
        &saved.id,
        None,
        principal,
        "",
        &saved.updated_at,
        "",
    )?;
    guard.record_operation(conn, "game.test", &saved.id)?;
    test_dto(conn, saved)
}

pub fn create_build_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: CreateBuildInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameBuild> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let row = create_build_in_conn(conn, principal, project_ref, input, guard)?;
        guard.complete(conn)?;
        Ok(row)
    })
}

pub fn create_test_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: CreateTestInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameTest> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let row = create_test_in_conn(conn, principal, project_ref, input, guard)?;
        guard.complete(conn)?;
        Ok(row)
    })
}

fn recover_build(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<AgentGameBuild> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
    build_dto(
        conn,
        game_build_get_in_conn(conn, &project, id)?.ok_or_else(resource_access_error)?,
    )
}

fn recover_test(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<AgentGameTest> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
    test_dto(
        conn,
        game_test_get_in_conn(conn, &project, id)?.ok_or_else(resource_access_error)?,
    )
}

pub fn create_build_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: CreateBuildInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameBuild> {
    let payload = serde_json::json!({ "projectId": project_ref, "input": input });
    super::idempotency::execute(
        db,
        principal,
        "game.build.create",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _, id| recover_build(conn, principal, project_ref, id),
        |conn, stacked| create_build_in_conn(conn, principal, project_ref, input, stacked),
    )
}

pub fn create_test_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: CreateTestInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGameTest> {
    let payload = serde_json::json!({ "projectId": project_ref, "input": input });
    super::idempotency::execute(
        db,
        principal,
        "game.test.create",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _, id| recover_test(conn, principal, project_ref, id),
        |conn, stacked| create_test_in_conn(conn, principal, project_ref, input, stacked),
    )
}

pub fn rebuild_committed(
    db: &Db,
    principal: &Principal,
    operation_id: &str,
    resource_id: &str,
) -> AppResult<serde_json::Value> {
    // 归属由资源行反查，因此多条读语句必须同快照，且归属项目不可访问时
    // 统一表现为「资源不可访问」，不回显其他项目 ID。
    read_snapshot(db, |conn| {
        let table = match operation_id {
            "game.facts.confirm" => "game_project_facts",
            "game.asset.save" => "game_assets",
            "game.build.create" => "game_builds",
            "game.test.create" => "game_tests",
            "game.delivery.create" => "game_delivery_reports",
            _ => return Err(AppError::Validation("不支持的游戏登记操作".into())),
        };
        let project: String = conn
            .query_row(
                &format!("SELECT project_id FROM {table} WHERE id = ?1"),
                [resource_id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(resource_access_error)?;
        let recovered = match operation_id {
            "game.facts.confirm" => {
                recover_facts(conn, principal, &project, resource_id).map(|row| serde_json::json!(row))
            }
            "game.asset.save" => {
                recover_asset(conn, principal, &project, resource_id).map(|row| serde_json::json!(row))
            }
            "game.build.create" => {
                recover_build(conn, principal, &project, resource_id).map(|row| serde_json::json!(row))
            }
            "game.test.create" => {
                recover_test(conn, principal, &project, resource_id).map(|row| serde_json::json!(row))
            }
            "game.delivery.create" => {
                recover_delivery(conn, principal, &project, resource_id)
            }
            _ => unreachable!(),
        };
        resource_owner_scope(recovered)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_access::store::NoGuard;
    use crate::agent_access::Source;

    fn setup() -> (Db, Principal) {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            for (id, kind, status) in [
                ("game-a", "game", "active"),
                ("game-b", "game", "active"),
                ("archived", "game", "archived"),
                ("other-kind", "general", "active"),
            ] {
                conn.execute(
                    "INSERT INTO workspace_projects
                       (id,name,kind,status,root_path,note,created_at,updated_at)
                     VALUES (?1,'领域测试',?2,?3,'','','2026-01-01','2026-01-01')",
                    rusqlite::params![id, kind, status],
                )?;
            }
            Ok(())
        })
        .unwrap();
        (db, Principal::local(Source::Cli))
    }

    fn build_input() -> CreateBuildInput {
        serde_json::from_value(serde_json::json!({
            "target": "Windows", "status": "success", "note": "原始备注"
        }))
        .unwrap()
    }

    fn test_input(build_id: Option<String>) -> CreateTestInput {
        serde_json::from_value(serde_json::json!({
            "build_id": build_id, "title": "首章回归", "result": "passed"
        }))
        .unwrap()
    }

    fn asset_input() -> SaveAssetInput {
        serde_json::from_value(serde_json::json!({
            "kind": "model", "name": "角色", "relative_path": "Assets\\Models\\hero.glb",
            "note": "登记引用，未经文件验证"
        }))
        .unwrap()
    }

    fn facts_input() -> ConfirmFactsInput {
        serde_json::from_value(serde_json::json!({
            "engine": "unity", "engine_version": "6000.1"
        }))
        .unwrap()
    }

    #[test]
    fn facts_confirmation_shares_ui_data_and_advances_versions_on_every_write() {
        let (db, principal) = setup();
        assert!(get_facts(&db, &principal, "game-a").unwrap().is_none());
        let created = confirm_facts_with_request(
            &db,
            &principal,
            "game-a",
            facts_input(),
            "first-confirmation",
            &NoGuard,
        )
        .unwrap();
        assert_eq!(created.revision, 1);
        assert_eq!(created.detection_method, "manual");
        assert!(matches!(
            confirm_facts_with_request(
                &db,
                &principal,
                "game-a",
                facts_input(),
                "second-confirmation",
                &NoGuard
            ),
            Err(AppError::Validation(_))
        ));
        // 扫描时尚无事实，Agent 已在自动保存到达之前完成人工确认。
        let preserved = crate::commands::game_workspace::game_project_facts_save_impl(
            &db,
            "game-a".into(),
            "godot".into(),
            "auto".into(),
            Some("project.godot".into()),
            Some("4.3".into()),
        )
        .unwrap();
        assert_eq!(preserved.id, created.id);
        assert_eq!(preserved.engine, "unity");
        assert_eq!(preserved.detection_method, "manual");
        assert_eq!(preserved.engine_version, "6000.1");
        assert_eq!(preserved.updated_at, created.updated_at);
        assert!(preserved.evidence.is_empty());
        let current = get_facts(&db, &principal, "game-a").unwrap().unwrap();
        assert_eq!((current.engine.as_str(), current.revision), ("unity", 1));

        let ui = crate::commands::game_workspace::game_project_facts_save_impl(
            &db,
            "game-a".into(),
            "godot".into(),
            "manual".into(),
            Some("用户手动指定".into()),
            Some("4.3".into()),
        )
        .unwrap();
        assert_eq!(ui.id, created.id);
        let mut input = facts_input();
        input.id = Some(created.id.clone());
        input.expected_revision = Some(1);
        assert!(matches!(
            confirm_facts_with_guard(&db, &principal, "game-a", input.clone(), &NoGuard),
            Err(AppError::Conflict(_))
        ));
        input.expected_revision = Some(2);
        input.engine_version = None;
        let confirmed =
            confirm_facts_with_guard(&db, &principal, "game-a", input, &NoGuard).unwrap();
        assert_eq!(confirmed.revision, 3);
        assert_eq!(confirmed.id, created.id);
        assert_eq!(confirmed.detection_method, "manual");
        assert!(confirmed.engine_version.is_empty());
        db.with_read(|conn| {
            let native = game_project_facts_get_in_conn(conn, "game-a")?.unwrap();
            assert!(native.evidence.is_empty());
            let facts: i64 =
                conn.query_row("SELECT COUNT(*) FROM game_project_facts", [], |row| {
                    row.get(0)
                })?;
            assert_eq!(facts, 1);
            let source: String = conn.query_row(
                "SELECT source FROM agent_resource_revisions
                 WHERE resource_kind='game.facts' AND resource_id=?1",
                [&created.id],
                |row| row.get(0),
            )?;
            assert_eq!(source, "cli");
            Ok(())
        })
        .unwrap();
        let rebuilt = rebuild_facts_committed(&db, &principal, &created.id).unwrap();
        assert_eq!(rebuilt["revision"], 3);
        assert!(rebuilt.get("evidence").is_none());
    }

    #[test]
    fn legacy_facts_at_zero_require_explicit_id_and_revision() {
        let (db, principal) = setup();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO game_project_facts
                 (id,project_id,engine,detection_method,evidence,created_at,updated_at)
                 VALUES ('legacy-facts','game-a','godot','auto','project.godot','2026-01-01','2026-01-01')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        assert_eq!(
            get_facts(&db, &principal, "game-a")
                .unwrap()
                .unwrap()
                .revision,
            0
        );
        assert!(matches!(
            confirm_facts_with_guard(&db, &principal, "game-a", facts_input(), &NoGuard),
            Err(AppError::Validation(_))
        ));
        let mut input = facts_input();
        input.expected_revision = Some(0);
        assert!(matches!(
            confirm_facts_with_guard(&db, &principal, "game-a", input.clone(), &NoGuard),
            Err(AppError::Validation(_))
        ));
        input.id = Some("legacy-facts".into());
        input.expected_revision = None;
        assert!(matches!(
            confirm_facts_with_guard(&db, &principal, "game-a", input.clone(), &NoGuard),
            Err(AppError::Validation(_))
        ));
        input.expected_revision = Some(-1);
        assert!(matches!(
            confirm_facts_with_guard(&db, &principal, "game-a", input.clone(), &NoGuard),
            Err(AppError::Validation(_))
        ));
        input.expected_revision = Some(0);
        input.engine_version = Some("  ".into());
        let saved = confirm_facts_with_guard(&db, &principal, "game-a", input, &NoGuard).unwrap();
        assert_eq!(saved.revision, 1);
        assert!(saved.engine_version.is_empty());
        assert_eq!(saved.id, "legacy-facts");
    }

    #[test]
    fn facts_confirmation_enforces_strict_input() {
        let (db, principal) = setup();
        for extra in [
            "evidence",
            "detection_method",
            "source",
            "path",
            "root_path",
            "command",
            "script",
        ] {
            let mut value = serde_json::to_value(facts_input()).unwrap();
            value[extra] = serde_json::json!("injected");
            assert!(
                serde_json::from_value::<ConfirmFactsInput>(value).is_err(),
                "{extra}"
            );
        }
        for engine in ["", "unknown", "running", "Unity"] {
            let mut input = facts_input();
            input.engine = engine.into();
            assert!(confirm_facts_with_guard(&db, &principal, "game-a", input, &NoGuard).is_err());
        }
        let mut oversized = facts_input();
        oversized.engine_version = Some("x".repeat(MAX_CREATE_PAYLOAD_BYTES));
        assert!(confirm_facts_with_guard(&db, &principal, "game-a", oversized, &NoGuard).is_err());
        let mut input = facts_input();
        input.expected_revision = Some(0);
        assert!(confirm_facts_with_guard(&db, &principal, "game-a", input, &NoGuard).is_err());
        assert!(get_facts(&db, &principal, "game-a").unwrap().is_none());
    }

    struct RejectFactsPointer;
    impl WriteGuard for RejectFactsPointer {
        fn check(&self, _: &Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_operation(&self, _: &Connection, kind: &str, _: &str) -> AppResult<()> {
            assert_eq!(kind, "game.facts");
            Err(resource_access_error())
        }
        fn complete(&self, _: &Connection) -> AppResult<()> {
            unreachable!("登记资源指针失败后不得完成提交")
        }
    }

    #[test]
    fn facts_confirmation_rolls_back_business_revision_and_failed_pointer() {
        let (db, principal) = setup();
        let outer: AppResult<()> = db.with_transaction(|conn| {
            confirm_facts_in_conn(conn, &principal, "game-a", facts_input(), &NoGuard)?;
            Err(AppError::Validation("外层失败".into()))
        });
        assert!(outer.is_err());
        assert!(confirm_facts_with_guard(
            &db,
            &principal,
            "game-a",
            facts_input(),
            &RejectCompletion
        )
        .is_err());
        assert!(confirm_facts_with_guard(
            &db,
            &principal,
            "game-a",
            facts_input(),
            &RejectFactsPointer
        )
        .is_err());
        db.with_read(|conn| {
            let facts: i64 =
                conn.query_row("SELECT COUNT(*) FROM game_project_facts", [], |row| {
                    row.get(0)
                })?;
            let revisions: i64 = conn.query_row(
                "SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='game.facts'",
                [],
                |row| row.get(0),
            )?;
            assert_eq!((facts, revisions), (0, 0));
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn asset_save_create_update_and_stale_revision_share_native_data() {
        let (db, principal) = setup();
        let root =
            std::env::temp_dir().join(format!("taskdock-asset-missing-{}", uuid::Uuid::new_v4()));
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET root_path=?1 WHERE id='game-a'",
                [root.to_string_lossy().as_ref()],
            )?;
            Ok(())
        })
        .unwrap();
        let created =
            save_asset_with_guard(&db, &principal, "game-a", asset_input(), &NoGuard).unwrap();
        assert_eq!(created.revision, 1);
        assert_eq!(
            created.relative_path.as_deref(),
            Some("Assets/Models/hero.glb")
        );
        assert_eq!((created.size_bytes, created.modified_at.as_str()), (0, ""));
        let mut update = asset_input();
        update.id = Some(created.id.clone());
        update.name = "新角色".into();
        update.note = None;
        update.expected_revision = Some(1);
        let saved =
            save_asset_with_guard(&db, &principal, "game-a", update.clone(), &NoGuard).unwrap();
        assert_eq!(saved.id, created.id);
        assert_eq!(saved.revision, 2);
        assert_eq!(saved.note, created.note);
        assert!(matches!(
            save_asset_with_guard(&db, &principal, "game-a", update.clone(), &NoGuard),
            Err(AppError::Conflict(_))
        ));
        update.expected_revision = None;
        assert!(save_asset_with_guard(&db, &principal, "game-a", update, &NoGuard).is_err());
        let rows = crate::commands::game_workspace::game_asset_list_impl(&db, "game-a").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "新角色");
        assert!(!rows[0].path_exists);
        crate::commands::game_workspace::game_asset_save_impl(
            &db,
            Some(created.id.clone()),
            "game-a".into(),
            "model".into(),
            "UI 改名".into(),
            rows[0].path.clone(),
            None,
            Some(created.note.clone()),
        )
        .unwrap();
        let mut after_ui = asset_input();
        after_ui.id = Some(created.id.clone());
        after_ui.expected_revision = Some(2);
        assert!(matches!(
            save_asset_with_guard(&db, &principal, "game-a", after_ui.clone(), &NoGuard),
            Err(AppError::Conflict(_))
        ));
        after_ui.expected_revision = Some(3);
        assert_eq!(
            save_asset_with_guard(&db, &principal, "game-a", after_ui, &NoGuard)
                .unwrap()
                .revision,
            4
        );
        let rebuilt = rebuild_asset_committed(&db, &principal, &created.id).unwrap();
        assert_eq!(rebuilt["revision"], 4);
        assert_eq!(rebuilt["relativePath"], "Assets/Models/hero.glb");
        assert!(rebuilt.get("path").is_none());
    }

    #[test]
    fn asset_save_rejects_unsafe_references_without_writes() {
        let (db, principal) = setup();
        for reference in [
            "",
            "/tmp/secret",
            "C:\\secret.glb",
            "C:secret.glb",
            "\\\\server\\share\\x",
            "../secret",
            "Assets/../secret",
            "Assets\\..\\secret",
            "./hero.glb",
            "Assets//hero",
            "Assets/hero:secret",
            "Assets/NUL.png",
            "CON",
            "Assets/com1.glb",
            "LPT9/file",
            "Assets/CONIN$",
            "Assets/COM¹.png",
            "Assets/a.",
            "Assets/a /x",
            "file:///tmp/x",
            "https://host/x",
            "Assets/x?",
            "Assets/x\n",
        ] {
            let mut input = asset_input();
            input.relative_path = reference.into();
            assert!(
                save_asset_with_guard(&db, &principal, "game-a", input, &NoGuard).is_err(),
                "{reference:?}"
            );
        }
        let mut input = asset_input();
        input.expected_revision = Some(0);
        assert!(save_asset_with_guard(&db, &principal, "game-a", input, &NoGuard).is_err());
        let mut oversized = asset_input();
        oversized.note = Some("x".repeat(MAX_CREATE_PAYLOAD_BYTES));
        assert!(save_asset_with_guard(&db, &principal, "game-a", oversized, &NoGuard).is_err());
        for field in ["path", "size_bytes", "modified_at", "source", "command"] {
            let mut input = serde_json::to_value(asset_input()).unwrap();
            input[field] = serde_json::json!("injected");
            assert!(serde_json::from_value::<SaveAssetInput>(input).is_err());
        }
        assert_eq!(
            list_assets(&db, &principal, "game-a", None, None)
                .unwrap()
                .1
                .total,
            0
        );
    }

    #[test]
    fn asset_save_checks_real_project_and_item_ownership_and_rejects_legacy_paths() {
        let (db, principal) = setup();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_items (id,project_id,title,created_at,updated_at)
                VALUES ('foreign-item','game-b','事项','2026-01-01','2026-01-01')",
                [],
            )?;
            conn.execute(
                "INSERT INTO game_assets (id,project_id,kind,name,path,created_at,updated_at)
                VALUES ('legacy','game-a','model','旧绝对路径',?1,'2026-01-01','2026-01-01')",
                [std::env::temp_dir()
                    .join("private.glb")
                    .to_string_lossy()
                    .as_ref()],
            )?;
            Ok(())
        })
        .unwrap();
        let mut input = asset_input();
        input.item_id = Some("foreign-item".into());
        let foreign_item =
            save_asset_with_guard(&db, &principal, "game-a", input.clone(), &NoGuard).unwrap_err();
        input.item_id = Some("missing-item".into());
        assert_eq!(
            foreign_item.to_string(),
            save_asset_with_guard(&db, &principal, "game-a", input, &NoGuard)
                .unwrap_err()
                .to_string()
        );
        let foreign =
            save_asset_with_guard(&db, &principal, "game-b", asset_input(), &NoGuard).unwrap();
        let mut input = asset_input();
        input.expected_revision = Some(1);
        input.id = Some(foreign.id);
        let denied =
            save_asset_with_guard(&db, &principal, "game-a", input.clone(), &NoGuard).unwrap_err();
        input.id = Some("missing".into());
        assert_eq!(
            denied.to_string(),
            save_asset_with_guard(&db, &principal, "game-a", input.clone(), &NoGuard)
                .unwrap_err()
                .to_string()
        );
        input.id = Some("legacy".into());
        input.expected_revision = Some(0);
        assert!(save_asset_with_guard(&db, &principal, "game-a", input, &NoGuard).is_err());
        for project in ["archived", "other-kind"] {
            assert!(
                save_asset_with_guard(&db, &principal, project, asset_input(), &NoGuard).is_err()
            );
        }
        let mut read_only = principal.clone();
        read_only.read_only = true;
        assert!(save_asset_with_guard(&db, &read_only, "game-a", asset_input(), &NoGuard).is_err());
        assert!(save_asset_with_guard(
            &db,
            &Principal::file_import("unapproved"),
            "game-a",
            asset_input(),
            &NoGuard
        )
        .is_err());
    }

    #[test]
    fn asset_save_rolls_back_business_and_revision_on_outer_or_completion_failure() {
        let (db, principal) = setup();
        let result: AppResult<()> = db.with_transaction(|conn| {
            save_asset_in_conn(conn, &principal, "game-a", asset_input(), &NoGuard)?;
            Err(AppError::Validation("外层失败".into()))
        });
        assert!(result.is_err());
        assert!(
            save_asset_with_guard(&db, &principal, "game-a", asset_input(), &RejectCompletion)
                .is_err()
        );
        db.with_read(|conn| {
            let assets: i64 =
                conn.query_row("SELECT COUNT(*) FROM game_assets", [], |r| r.get(0))?;
            let revisions: i64 = conn.query_row(
                "SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind='game.asset'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!((assets, revisions), (0, 0));
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn reported_build_and_test_round_trip_without_claiming_verification() {
        let (db, principal) = setup();
        let build =
            create_build_with_guard(&db, &principal, "game-a", build_input(), &NoGuard).unwrap();
        assert_eq!(build.revision, 1);
        assert_eq!(build.source, "imported");
        assert_eq!(build.note, "原始备注");
        assert_eq!(build.verification_status, "unverified");
        let test = create_test_with_guard(
            &db,
            &principal,
            "game-a",
            test_input(Some(build.id.clone())),
            &NoGuard,
        )
        .unwrap();
        assert_eq!(test.revision, 1);
        assert_eq!(test.result, "passed");
        assert_eq!(test.verification_status, "unverified");
        let (builds, page) = list_builds(&db, &principal, "game-a", None, None).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(builds[0].id, build.id);
        let (tests, _) = list_tests(&db, &principal, "game-a", None, None).unwrap();
        assert_eq!(tests[0].build_id.as_deref(), Some(build.id.as_str()));
        let recovered = rebuild_committed(&db, &principal, "game.test.create", &test.id).unwrap();
        assert_eq!(recovered["id"], test.id);
        db.with_read(|conn| {
            let paths: (String, String) = conn.query_row(
                "SELECT log_path, artifact_path FROM game_builds WHERE id = ?1", [&build.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            assert_eq!(paths, (String::new(), String::new()));
            let source: String = conn.query_row(
                "SELECT source FROM agent_resource_revisions WHERE resource_kind = 'game.test' AND resource_id = ?1",
                [&test.id], |r| r.get(0),
            )?;
            assert_eq!(source, "cli");
            Ok(())
        }).unwrap();
    }

    #[test]
    fn transaction_core_uses_existing_connection_and_rolls_back_with_outer_transaction() {
        let (db, principal) = setup();
        let result: AppResult<()> = db.with_transaction(|conn| {
            create_build_in_conn(conn, &principal, "game-a", build_input(), &NoGuard)?;
            Err(AppError::Validation("模拟外层失败".into()))
        });
        assert!(result.is_err());
        db.with_read(|conn| {
            let builds: i64 =
                conn.query_row("SELECT COUNT(*) FROM game_builds", [], |r| r.get(0))?;
            let revisions: i64 = conn.query_row(
                "SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind = 'game.build'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!((builds, revisions), (0, 0));
            Ok(())
        })
        .unwrap();
    }

    struct RejectCompletion;
    impl WriteGuard for RejectCompletion {
        fn check(&self, _: &Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &Connection) -> AppResult<()> {
            Err(resource_access_error())
        }
    }

    #[test]
    fn failed_entry_guard_rolls_back_record_and_revision() {
        let (db, principal) = setup();
        assert!(create_test_with_guard(
            &db,
            &principal,
            "game-a",
            test_input(None),
            &RejectCompletion
        )
        .is_err());
        assert_eq!(
            list_tests(&db, &principal, "game-a", None, None)
                .unwrap()
                .1
                .total,
            0
        );
        db.with_read(|conn| {
            let revisions: i64 = conn.query_row(
                "SELECT COUNT(*) FROM agent_resource_revisions WHERE resource_kind = 'game.test'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(revisions, 0);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn project_type_archive_readonly_and_unapproved_file_import_are_enforced() {
        let (db, principal) = setup();
        assert!(list_assets(&db, &principal, "other-kind", None, None).is_err());
        assert!(list_builds(&db, &principal, "archived", None, None).is_ok());
        assert!(
            create_build_with_guard(&db, &principal, "archived", build_input(), &NoGuard).is_err()
        );
        let mut read_only = principal.clone();
        read_only.read_only = true;
        assert!(
            create_test_with_guard(&db, &read_only, "game-a", test_input(None), &NoGuard).is_err()
        );
        let import = Principal::file_import("claimed-agent");
        assert!(create_build_with_guard(&db, &import, "game-a", build_input(), &NoGuard).is_err());
    }

    #[test]
    fn foreign_or_missing_builds_have_same_error_and_cannot_be_linked() {
        let (db, principal) = setup();
        let foreign =
            create_build_with_guard(&db, &principal, "game-b", build_input(), &NoGuard).unwrap();
        let denied = create_test_with_guard(
            &db,
            &principal,
            "game-a",
            test_input(Some(foreign.id)),
            &NoGuard,
        )
        .unwrap_err();
        let missing = create_test_with_guard(
            &db,
            &principal,
            "game-a",
            test_input(Some("missing".into())),
            &NoGuard,
        )
        .unwrap_err();
        assert_eq!(denied.to_string(), missing.to_string());
        let mut input = build_input();
        input.item_id = Some("missing-item".into());
        assert!(create_build_with_guard(&db, &principal, "game-a", input, &NoGuard).is_err());
        assert_eq!(
            list_tests(&db, &principal, "game-a", None, None)
                .unwrap()
                .1
                .total,
            0
        );
    }

    #[test]
    fn asset_pagination_reads_beyond_native_list_limit_and_hides_paths() {
        let (db, principal) = setup();
        let root = std::env::temp_dir().join("taskdock-game-agent-path-fixture");
        let inside = root.join("Assets").join("tree.glb");
        let outside = root.parent().unwrap().join("private-resource.glb");
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET root_path = ?1 WHERE id = 'game-a'",
                [root.to_string_lossy().as_ref()],
            )?;
            for i in 0..505 {
                let path = if i == 503 { &inside } else { &outside };
                conn.execute(
                    "INSERT INTO game_assets
                       (id,project_id,kind,name,path,created_at,updated_at)
                     VALUES (?1,'game-a','model','资源',?2,'2026-01-01','2026-01-01')",
                    rusqlite::params![format!("asset-{i:03}"), path.to_string_lossy()],
                )?;
            }
            Ok(())
        })
        .unwrap();
        let (items, page) = list_assets(&db, &principal, "game-a", Some(50), Some(500)).unwrap();
        assert_eq!(page.total, 505);
        assert_eq!(items.len(), 5);
        assert_eq!(items[3].relative_path.as_deref(), Some("Assets/tree.glb"));
        assert!(items[0].relative_path.is_none());
        let json = serde_json::to_string(&items).unwrap();
        assert!(!json.contains("private-resource"));
        assert!(!json.contains("pathExists"));
        assert!(!json.contains("rootPath"));
        assert!(!json.contains(&root.to_string_lossy().replace('\\', "\\\\")));
        assert!(!page.has_more);
    }

    #[test]
    fn safe_relative_path_rejects_traversal_and_prefix_siblings() {
        let root = std::env::temp_dir().join("game-root");
        let child = root.join("Assets/tree.glb");
        let traversal = root.join("..").join("private.glb");
        let sibling = root.with_file_name("game-root-other").join("private.glb");
        assert_eq!(
            project_relative_path(&root, &child).as_deref(),
            Some("Assets/tree.glb")
        );
        assert!(project_relative_path(&root, &traversal).is_none());
        assert!(project_relative_path(&root, &sibling).is_none());
    }

    #[test]
    fn creation_rejects_execution_and_path_fields_and_oversized_metadata() {
        for extra in [
            "id",
            "source",
            "log_path",
            "artifact_path",
            "command",
            "script",
        ] {
            let mut value = serde_json::json!({"target":"Windows","status":"success"});
            value[extra] = serde_json::json!("unexpected");
            assert!(
                serde_json::from_value::<CreateBuildInput>(value).is_err(),
                "{extra}"
            );
        }
        assert!(
            serde_json::from_value::<CreateTestInput>(serde_json::json!({
                "title":"测试","result":"passed","command":"execute"
            }))
            .is_err()
        );
        let (db, principal) = setup();
        let mut invalid = build_input();
        invalid.status = "running".into();
        assert!(create_build_with_guard(&db, &principal, "game-a", invalid, &NoGuard).is_err());
        let mut oversized = build_input();
        oversized.note = Some("x".repeat(MAX_CREATE_PAYLOAD_BYTES));
        assert!(create_build_with_guard(&db, &principal, "game-a", oversized, &NoGuard).is_err());
        assert_eq!(
            list_builds(&db, &principal, "game-a", None, None)
                .unwrap()
                .1
                .total,
            0
        );
    }

    #[test]
    fn handoff_context_and_delivery_are_agent_scoped_and_idempotent() {
        use crate::commands::game_content::{game_content_save_impl, GameContentSaveInput};
        use crate::commands::game_handoff::{
            game_content_handoff_create_impl, GameHandoffCreateInput,
        };
        use crate::commands::project_workspace::workspace_item_save_impl;

        let (db, principal) = setup();
        let object = game_content_save_impl(
            &db,
            GameContentSaveInput {
                project_id: "game-a".into(),
                object_type: "mechanic".into(),
                name: "Agent 交接对象".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let item = workspace_item_save_impl(
            &db,
            None,
            "game-a".into(),
            None,
            "Agent 交接任务".into(),
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let handoff = game_content_handoff_create_impl(
            &db,
            GameHandoffCreateInput {
                project_id: "game-a".into(),
                object_id: object.id.clone(),
                object_revision: object.revision,
                task_item_id: item.id.clone(),
                design_version_id: None,
                target_agent_id: Some("game-dev".into()),
                summary: "读取上下文并回执".into(),
                goals: vec!["完成机制接入".into()],
                non_goals: vec![],
                allowed_scope: vec!["src/combat".into()],
                authorized_ref_ids: vec![],
                acceptance_criteria: vec!["可复跑".into()],
                forbidden_actions: vec!["不得执行引擎".into()],
                context_budget: Some(4000),
                request_id: "agent-handoff-1".into(),
                created_by: Some("local".into()),
            },
        )
        .unwrap();

        let context = get_handoff(&db, &principal, "game-a", &handoff.id).unwrap();
        assert_eq!(context["status"], "ready");
        assert_eq!(context["objectId"], object.id);
        assert_eq!(context["taskItemId"], item.id);
        assert_eq!(
            context["contextSnapshot"]["constraints"]["noShell"],
            true
        );

        let input = SubmitDeliveryInput {
            handoff_id: handoff.id.clone(),
            expected_handoff_revision: handoff.revision,
            result: "completed".into(),
            summary: "Agent 已完成".into(),
            completed_items: vec!["机制接入".into()],
            changed_files: vec!["src/combat/dodge.rs".into()],
            commit_refs: vec!["abc1234".into()],
            test_commands: vec!["cargo test dodge".into()],
            test_results: vec!["12 passed".into()],
            evidence: vec!["tmp/agent.log".into()],
            unverified_scope: "无".into(),
            deviations: String::new(),
            risks: String::new(),
            rollback_plan: "回滚 abc1234".into(),
        };
        let report = submit_delivery_with_request(
            &db,
            &principal,
            "game-a",
            input.clone(),
            "agent-delivery-1",
            &NoGuard,
        )
        .unwrap();
        assert_eq!(report["source"], "reported");
        let replay = submit_delivery_with_request(
            &db,
            &principal,
            "game-a",
            input,
            "agent-delivery-1",
            &NoGuard,
        )
        .unwrap();
        assert_eq!(report["id"], replay["id"], "Agent 回执重放应幂等");
        let context = get_handoff(&db, &principal, "game-a", &handoff.id).unwrap();
        assert_eq!(context["status"], "delivered");
        assert_eq!(context["revision"], 2);
    }
}
