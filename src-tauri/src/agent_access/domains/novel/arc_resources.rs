//! 人物弧光、节点和关系阶段的授权读取与原子保存。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_arcs_threads as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArcResourceKind {
    Arc,
    Node,
    Stage,
}
impl ArcResourceKind {
    pub fn from_cli(value: &str) -> Option<Self> {
        match value {
            "arc" => Some(Self::Arc),
            "arc-node" => Some(Self::Node),
            "relation-stage" => Some(Self::Stage),
            _ => None,
        }
    }
    pub fn resource_kind(self) -> &'static str {
        match self {
            Self::Arc => "novel.character_arc",
            Self::Node => "novel.character_arc_node",
            Self::Stage => "novel.relation_stage",
        }
    }
    pub fn id_flag(self) -> &'static str {
        match self {
            Self::Arc => "--arc-id",
            Self::Node => "--node-id",
            Self::Stage => "--stage-id",
        }
    }
    pub fn operation(self, action: &str) -> &'static str {
        match (self, action) {
            (Self::Arc, "get") => "novel.character_arc.get",
            (Self::Arc, "save") => "novel.character_arc.save",
            (Self::Arc, "delete_impact") => "novel.character_arc.delete_impact",
            (Self::Arc, "delete") => "novel.character_arc.delete",
            (Self::Node, "get") => "novel.character_arc_node.get",
            (Self::Node, "save") => "novel.character_arc_node.save",
            (Self::Node, "delete_impact") => "novel.character_arc_node.delete_impact",
            (Self::Node, "delete") => "novel.character_arc_node.delete",
            (Self::Stage, "get") => "novel.relation_stage.get",
            (Self::Stage, "save") => "novel.relation_stage.save",
            (Self::Stage, "delete_impact") => "novel.relation_stage.delete_impact",
            (Self::Stage, "delete") => "novel.relation_stage.delete",
            _ => unreachable!("仅允许内部已声明的弧光操作"),
        }
    }
    pub(super) fn read(self, conn: &Connection, project: &str, id: &str) -> AppResult<Value> {
        Ok(match self {
            Self::Arc => {
                json!(business::read_arc(conn, project, id).map_err(hide_missing_resource)?)
            }
            Self::Node => {
                json!(business::read_arc_node(conn, project, id).map_err(hide_missing_resource)?)
            }
            Self::Stage => {
                json!(business::read_relation_stage(conn, project, id)
                    .map_err(hide_missing_resource)?)
            }
        })
    }
    fn draft_fields(self) -> &'static [&'static str] {
        match self {
            Self::Arc => &[
                "characterId",
                "title",
                "premise",
                "initialBelief",
                "initialGoal",
                "innerFlaw",
                "keyChallenge",
                "finalState",
                "status",
                "sortOrder",
            ],
            Self::Node => &[
                "title",
                "nodeKind",
                "description",
                "chapterId",
                "sceneId",
                "timelineEventId",
                "outlineNodeId",
                "sortOrder",
            ],
            Self::Stage => &[
                "label",
                "relationType",
                "changeReason",
                "chapterId",
                "sceneId",
                "startEventId",
                "endEventId",
                "effectiveFrom",
                "effectiveTo",
                "isCurrent",
                "sortOrder",
            ],
        }
    }
}

/// draft 沿用既有 IPC 全量表单契约，缺省字段使用原业务默认值。
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveArcResourceInput {
    pub id: Option<String>,
    pub expected_revision: Option<i64>,
    pub arc_id: Option<String>,
    pub relation_id: Option<String>,
    pub draft: Value,
}
fn draft<T: serde::de::DeserializeOwned>(kind: ArcResourceKind, value: Value) -> AppResult<T> {
    let object = value
        .as_object()
        .ok_or_else(|| AppError::Validation("draft 必须是 JSON 对象".into()))?;
    if object
        .keys()
        .any(|field| !kind.draft_fields().contains(&field.as_str()))
    {
        return Err(AppError::Validation("draft 包含不支持的字段".into()));
    }
    serde_json::from_value(value)
        .map_err(|_| AppError::Validation("draft 不符合该对象的完整表单契约".into()))
}
pub fn get_arc_resource(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: ArcResourceKind,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        kind.read(conn, &project, id)
    })
}
pub fn save_arc_resource(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: ArcResourceKind,
    input: SaveArcResourceInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        kind.operation("save"),
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("保存结果必须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            match (&input.id, input.expected_revision) {
                (Some(id), Some(_)) if !id.trim().is_empty() => {
                    kind.read(conn, &project, id)?;
                }
                (None, None) => {}
                _ => {
                    return Err(AppError::Validation(
                        "创建不接受版本；更新必须提供 id 和 expectedRevision".into(),
                    ))
                }
            }
            let value = match kind {
                ArcResourceKind::Arc => {
                    if input.arc_id.is_some() || input.relation_id.is_some() {
                        return Err(AppError::Validation("弧光不接受 arcId/relationId".into()));
                    }
                    json!(business::character_arc_save_in_conn(
                        conn,
                        &project,
                        input.id,
                        draft(kind, input.draft)?,
                        input.expected_revision,
                        p
                    )
                    .map_err(hide_missing_resource)?)
                }
                ArcResourceKind::Node => {
                    if input.relation_id.is_some() {
                        return Err(AppError::Validation("弧光节点不接受 relationId".into()));
                    }
                    let parent = input
                        .arc_id
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .ok_or_else(|| AppError::Validation("必须提供 arcId".into()))?;
                    ArcResourceKind::Arc.read(conn, &project, parent)?;
                    json!(business::character_arc_node_save_in_conn(
                        conn,
                        &project,
                        parent,
                        input.id,
                        draft(kind, input.draft)?,
                        input.expected_revision,
                        p
                    )
                    .map_err(hide_missing_resource)?)
                }
                ArcResourceKind::Stage => {
                    if input.arc_id.is_some() {
                        return Err(AppError::Validation("关系阶段不接受 arcId".into()));
                    }
                    let parent = input
                        .relation_id
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .ok_or_else(|| AppError::Validation("必须提供 relationId".into()))?;
                    crate::commands::novel_workspace::read_relation_in_project(
                        conn, &project, parent,
                    )
                    .map_err(hide_missing_resource)?;
                    json!(business::relation_stage_save_in_conn(
                        conn,
                        &project,
                        parent,
                        input.id,
                        draft(kind, input.draft)?,
                        input.expected_revision,
                        p
                    )
                    .map_err(hide_missing_resource)?)
                }
            };
            stacked.record_operation(conn, kind.resource_kind(), value["id"].as_str().unwrap())?;
            Ok(value)
        },
    )
}
