//! 场景CLI：授权、幂等、业务、版本、Operation和完整响应共用一次事务。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_timeline_scene as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveSceneInput {
    pub id: Option<String>,
    pub expected_revision: i64,
    pub draft: business::NovelScenePlanDraft,
    pub links: Option<Vec<business::NovelSceneLinkDraft>>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReorderScenesInput {
    pub chapter_id: String,
    pub expected_revision: i64,
    pub ordered_ids: Vec<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetSceneLinksInput {
    pub id: String,
    pub expected_revision: i64,
    pub links: Vec<business::NovelSceneLinkDraft>,
}
pub fn get_scene(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::scene_detail_in_conn(conn, &project, id).map_err(hide_missing_resource)
    })
}
pub fn preview_scene_deletion(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::scene_delete_impact_in_conn(conn, &project, id).map_err(hide_missing_resource)
    })
}
fn write(
    db: &Db,
    p: &Principal,
    project: &str,
    operation: &'static str,
    payload: &Value,
    request: &str,
    guard: &dyn WriteGuard,
    body: impl FnOnce(&Connection, &str) -> AppResult<Value>,
) -> AppResult<Value> {
    idempotency::execute_atomic(
        db,
        p,
        operation,
        project,
        request,
        payload,
        guard,
        |_, _, _| Err(AppError::Conflict("场景结果必须从完整响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let value = body(conn, &project).map_err(hide_missing_resource)?;
            stacked.record_operation(conn, "novel.scene", &project)?;
            Ok(value)
        },
    )
}
pub fn save_scene(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveSceneInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.scene.save",
        &payload,
        request,
        guard,
        |conn, project| {
            let saved = business::scene_save_in_conn(
                conn,
                project,
                input.id,
                input.draft,
                Some(input.expected_revision),
                input.links,
                p,
            )?;
            business::scene_detail_in_conn(conn, project, &saved.id)
        },
    )
}
pub fn reorder_scenes(
    db: &Db,
    p: &Principal,
    project: &str,
    input: ReorderScenesInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.scene.reorder",
        &payload,
        request,
        guard,
        |conn, project| {
            business::scene_reorder_in_conn(
                conn,
                project,
                &input.chapter_id,
                input.ordered_ids.clone(),
                Some(input.expected_revision),
                p,
            )?;
            Ok(
                json!({"projectId":project,"chapterId":input.chapter_id,"orderedIds":input.ordered_ids,"revision":business::scene_revision_in_conn(conn,project)?}),
            )
        },
    )
}
pub fn set_scene_links(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SetSceneLinksInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.scene.links_set",
        &payload,
        request,
        guard,
        |conn, project| {
            business::scene_links_set_in_conn(
                conn,
                project,
                &input.id,
                input.links,
                Some(input.expected_revision),
                p,
            )?;
            business::scene_detail_in_conn(conn, project, &input.id)
        },
    )
}
pub fn delete_scene(
    db: &Db,
    p: &Principal,
    project: &str,
    input: super::DeleteTimelineInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.scene.delete",
        &payload,
        request,
        guard,
        |conn, project| {
            if !input.confirm {
                return Err(AppError::Validation("删除必须明确confirm=true".into()));
            }
            let preview = business::scene_delete_impact_in_conn(conn, project, &input.id)?;
            business::scene_delete_checked_in_conn(
                conn,
                project,
                &input.id,
                Some(input.expected_revision),
                Some(&input.preview_hash),
                p,
            )?;
            Ok(
                json!({"id":input.id,"projectId":project,"deleted":true,"revision":business::scene_revision_in_conn(conn,project)?,"previewHash":input.preview_hash,"impact":preview["impact"]}),
            )
        },
    )
}
