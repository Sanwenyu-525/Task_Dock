//! 时间线CLI适配：公共授权/幂等与同事务业务版本，写响应只含目标资源。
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
pub use business::TimelineResourceKind;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveTimelineInput<T> {
    pub id: Option<String>,
    pub expected_revision: i64,
    pub draft: T,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveTimelineEventInput {
    pub id: Option<String>,
    pub expected_revision: i64,
    pub draft: business::NovelTimelineEventDraft,
    pub links: Option<Vec<business::NovelEventLinkDraft>>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetTimelineLinksInput {
    pub id: String,
    pub expected_revision: i64,
    pub links: Vec<business::NovelEventLinkDraft>,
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
        |_, _, _| {
            Err(AppError::Conflict(
                "时间线结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let value = body(conn, &project).map_err(hide_missing_resource)?;
            stacked.record_operation(conn, "novel.timeline", &project)?;
            Ok(value)
        },
    )
}
pub fn get_timeline_resource(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: TimelineResourceKind,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::timeline_detail_in_conn(conn, &project, kind, id).map_err(hide_missing_resource)
    })
}
pub fn save_timeline_event(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveTimelineEventInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.timeline_event.save",
        &payload,
        request,
        guard,
        |conn, project| {
            let saved = business::timeline_event_save_in_conn(
                conn,
                project,
                input.id,
                input.draft,
                Some(input.expected_revision),
                input.links,
                p,
            )?;
            business::timeline_detail_in_conn(conn, project, TimelineResourceKind::Event, &saved.id)
        },
    )
}
pub fn save_timeline_relation(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveTimelineInput<business::NovelTimelineRelationDraft>,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.timeline_relation.save",
        &payload,
        request,
        guard,
        |conn, project| {
            let saved = business::timeline_relation_save_in_conn(
                conn,
                project,
                input.id,
                input.draft,
                Some(input.expected_revision),
                p,
            )?;
            business::timeline_detail_in_conn(
                conn,
                project,
                TimelineResourceKind::Relation,
                &saved.id,
            )
        },
    )
}
pub fn save_event_presentation(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SaveTimelineInput<business::NovelEventPresentationDraft>,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.event_presentation.save",
        &payload,
        request,
        guard,
        |conn, project| {
            let saved = business::event_presentation_save_in_conn(
                conn,
                project,
                input.id,
                input.draft,
                Some(input.expected_revision),
                p,
            )?;
            business::timeline_detail_in_conn(
                conn,
                project,
                TimelineResourceKind::Presentation,
                &saved.id,
            )
        },
    )
}
pub fn set_timeline_event_links(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SetTimelineLinksInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    write(
        db,
        p,
        project,
        "novel.timeline_event.links_set",
        &payload,
        request,
        guard,
        |conn, project| {
            business::timeline_event_links_set_in_conn(
                conn,
                project,
                &input.id,
                input.links,
                Some(input.expected_revision),
                p,
            )?;
            business::timeline_detail_in_conn(conn, project, TimelineResourceKind::Event, &input.id)
        },
    )
}
