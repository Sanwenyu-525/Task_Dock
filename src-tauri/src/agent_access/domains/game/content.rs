//! 游戏策划对象和设计快照。对象编辑复用桌面写入核心及设计草案联动。

use serde_json::{json, Value};

use crate::agent_access::Identity;
use crate::commands::game_content::{
    game_content_design_version_approve_in_conn, game_content_design_version_create_in_conn,
    game_content_design_version_list_in_conn, game_content_list_in_conn,
    game_content_object_and_parameters, game_content_save_in_conn, load_object,
    GameContentDesignVersionInput, GameContentFieldsInput, GameContentParameterInput,
    GameContentSaveInput,
};

use super::*;

pub(crate) fn list(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    object_type: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Value, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let list = game_content_list_in_conn(
            conn,
            &project,
            object_type,
            keyword,
            Some(limit.into()),
            Some(offset.into()),
        )?;
        Ok((
            serde_json::to_value(list.objects)?,
            Page::new(limit, offset, list.total as u32),
        ))
    })
}

pub(crate) fn get(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    object_id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let (object, parameters) = resource_owner_scope(game_content_object_and_parameters(
            conn, &project, object_id,
        ))?;
        Ok(json!({"object": object, "parameters": parameters}))
    })
}

pub(crate) fn list_design_versions(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    object_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Value, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let list = resource_owner_scope(game_content_design_version_list_in_conn(
            conn,
            &project,
            object_id,
            Some(limit.into()),
            Some(offset.into()),
        ))?;
        Ok((
            serde_json::to_value(list.versions)?,
            Page::new(limit, offset, list.total as u32),
        ))
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SaveObjectInput {
    id: Option<String>,
    object_type: String,
    name: String,
    slug: Option<String>,
    summary: Option<String>,
    parent_object_id: Option<String>,
    sort_order: Option<i64>,
    expected_revision: Option<i64>,
    #[serde(default)]
    fields: GameContentFieldsInput,
    parameter_rows: Option<Vec<GameContentParameterInput>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CreateVersionInput {
    object_id: String,
    expected_revision: i64,
    summary: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ApproveVersionInput {
    id: String,
    expected_content_hash: String,
}

fn decode<T: serde::de::DeserializeOwned>(input: Value) -> AppResult<T> {
    serde_json::from_value(input)
        .map_err(|_| AppError::Validation("载荷不符合该游戏策划操作的参数契约".into()))
}

pub(crate) fn write(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    operation: &'static DomainOperationDef,
    input: Value,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    if operation.id == "game.design.version.approve" && principal.identity != Identity::LocalHuman {
        return Err(AppError::Forbidden("批准设计版本需要本机用户身份".into()));
    }
    let payload = json!({"projectId": project_ref, "input": input});
    super::local_replay::execute(
        db,
        principal,
        project_ref,
        operation,
        request_id,
        &payload,
        guard,
        |conn, stacked, project| write_in_conn(conn, principal, project, operation, input, stacked),
    )
}

pub(crate) fn write_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    operation: &'static DomainOperationDef,
    input: Value,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    if operation.id == "game.design.version.approve" && principal.identity != Identity::LocalHuman {
        return Err(AppError::Forbidden("批准设计版本需要本机用户身份".into()));
    }
    let project_id =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, true)?;
    let project = project_id.as_str();
    let result = match operation.id {
        "game.content.object.save" => {
            let input: SaveObjectInput = decode(input)?;
            match (input.id.as_deref(), input.expected_revision) {
                (None, None) => {}
                (Some(id), Some(revision)) if !id.trim().is_empty() && revision >= 1 => {}
                _ => {
                    return Err(AppError::Validation(
                        "创建对象省略 id/expectedRevision；修订必须同时提供两者".into(),
                    ))
                }
            }
            let current = input
                .id
                .as_deref()
                .map(|id| load_object(conn, project, id.trim())?.ok_or_else(resource_access_error))
                .transpose()?;
            let saved = resource_owner_scope(game_content_save_in_conn(
                conn,
                GameContentSaveInput {
                    project_id: project.to_owned(),
                    id: input.id,
                    object_type: input.object_type,
                    name: input.name,
                    slug: input.slug,
                    summary: input.summary,
                    parent_object_id: input.parent_object_id,
                    lifecycle_status: current.map(|object| object.lifecycle_status),
                    sort_order: input.sort_order,
                    expected_revision: input.expected_revision,
                    fields: input.fields,
                    parameter_rows: input.parameter_rows,
                    ..Default::default()
                },
            ))?;
            guard.record_operation_at_revision(
                conn,
                operation.resource_kind,
                &saved.id,
                saved.revision,
            )?;
            serde_json::to_value(saved)?
        }
        "game.design.version.create" => {
            let input: CreateVersionInput = decode(input)?;
            let current = load_object(conn, project, input.object_id.trim())?
                .ok_or_else(resource_access_error)?;
            if current.revision != input.expected_revision {
                return Err(AppError::Conflict("对象版本已变更，请重新读取".into()));
            }
            let version = game_content_design_version_create_in_conn(
                conn,
                GameContentDesignVersionInput {
                    project_id: project.to_owned(),
                    object_id: input.object_id,
                    summary: input.summary,
                    author: Some(if principal.agent_id.is_empty() {
                        "local".into()
                    } else {
                        principal.agent_id.clone()
                    }),
                },
            )?;
            guard.record_operation(conn, operation.resource_kind, &version.id)?;
            serde_json::to_value(version)?
        }
        "game.design.version.approve" => {
            let input: ApproveVersionInput = decode(input)?;
            let version = resource_owner_scope(game_content_design_version_approve_in_conn(
                conn,
                &input.id,
                Some((project, &input.expected_content_hash)),
            ))?;
            guard.record_operation(conn, operation.resource_kind, &version.id)?;
            serde_json::to_value(version)?
        }
        _ => return Err(AppError::Validation("未知的游戏策划操作".into())),
    };
    Ok(result)
}
