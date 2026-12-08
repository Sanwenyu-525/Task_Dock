//! CLI project scope, pagination and idempotency for player requirement records.

use serde_json::{json, Value};

use super::*;
use crate::commands::game_workspace::requirements::{
    game_requirement_create_in_conn, game_requirement_get_in_conn, game_requirement_link_in_conn,
    game_requirement_list_in_conn, game_requirement_targets_in_conn,
    game_requirement_unlink_in_conn, game_requirement_update_in_conn, GameRequirementLinkKind,
};

pub(crate) fn get(db: &Db, principal: &Principal, project_ref: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let detail = resource_owner_scope(game_requirement_get_in_conn(conn, &project, id))?;
        Ok(projection::for_agent(serde_json::to_value(detail)?))
    })
}

pub(crate) fn list(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    kind: Option<GameRequirementLinkKind>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Value, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Game, false)?;
        let window = (Some(i64::from(limit)), Some(i64::from(offset)));
        let (rows, total) = if let Some(kind) = kind {
            let page = game_requirement_targets_in_conn(conn, &project, kind, window.0, window.1)?;
            (serde_json::to_value(page.targets)?, page.total)
        } else {
            let page = game_requirement_list_in_conn(conn, &project, window.0, window.1)?;
            (serde_json::to_value(page.requirements)?, page.total)
        };
        Ok((
            projection::for_agent(rows),
            Page::new(limit, offset, total as u32),
        ))
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct LinkInput {
    id: String,
    kind: GameRequirementLinkKind,
    target_id: String,
}

fn decode<T: serde::de::DeserializeOwned>(value: Value) -> AppResult<T> {
    serde_json::from_value(value)
        .map_err(|_| AppError::Validation("玩家需求载荷与命令不匹配".into()))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn write(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    operation: &'static DomainOperationDef,
    input: Value,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let fingerprint = json!({ "projectId": project_ref, "input": input });
    super::local_replay::execute(
        db,
        principal,
        project_ref,
        operation,
        request_id,
        &fingerprint,
        guard,
        |conn, stacked, project| {
            let detail = match operation.id {
                "game.requirement.create" | "game.requirement.update" => {
                    let mut fields = input;
                    let object = fields
                        .as_object_mut()
                        .ok_or_else(|| AppError::Validation("需求载荷须为对象".into()))?;
                    if object.insert("projectId".into(), json!(project)).is_some() {
                        return Err(AppError::Validation("项目由 --project-id 指定".into()));
                    }
                    if operation.id == "game.requirement.create" {
                        game_requirement_create_in_conn(conn, decode(fields)?)
                    } else {
                        game_requirement_update_in_conn(conn, decode(fields)?)
                    }
                }
                "game.requirement.link" | "game.requirement.unlink" => {
                    let link: LinkInput = decode(input)?;
                    if operation.id == "game.requirement.link" {
                        game_requirement_link_in_conn(
                            conn,
                            project,
                            &link.id,
                            link.kind,
                            &link.target_id,
                        )
                    } else {
                        game_requirement_unlink_in_conn(
                            conn,
                            project,
                            &link.id,
                            link.kind,
                            &link.target_id,
                        )
                    }
                }
                _ => return Err(AppError::Validation("未知的玩家需求写入命令".into())),
            };
            let record = resource_owner_scope(detail)?.requirement;
            stacked.record_operation_at_revision(
                conn,
                operation.resource_kind,
                &record.id,
                record.revision,
            )?;
            Ok(serde_json::to_value(record)?)
        },
    )
}
