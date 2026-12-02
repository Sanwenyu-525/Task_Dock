//! 剧情线详情、全量保存与完整列表排序；版本取规划快照的 plotlineRevision。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_story_planning as business,
    db::Db,
    error::{AppError, AppResult},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavePlotlineInput {
    pub id: Option<String>,
    pub expected_revision: i64,
    pub draft: business::NovelPlotlineDraft,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReorderPlotlinesInput {
    pub expected_revision: i64,
    pub ordered_ids: Vec<String>,
}
pub fn get_plotline(db: &Db, p: &Principal, project: &str, id: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        business::read_plotline_in_conn(conn, &project, id).map_err(hide_missing_resource)
    })
}
pub fn save_plotline(
    db: &Db,
    p: &Principal,
    project: &str,
    input: SavePlotlineInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.plotline.save",
        project,
        request,
        &payload,
        guard,
        |_, _, _| {
            Err(AppError::Conflict(
                "剧情线保存结果必须从完整响应缓存恢复".into(),
            ))
        },
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let saved = business::plotline_save_in_conn(
                conn,
                &project,
                input.id,
                input.draft,
                Some(input.expected_revision),
                p,
            )
            .map_err(hide_missing_resource)?;
            let result = business::read_plotline_in_conn(conn, &project, &saved.id)?;
            stacked.record_operation(conn, "novel.plotlines", &project)?;
            Ok(result)
        },
    )
}
pub fn reorder_plotlines(
    db: &Db,
    p: &Principal,
    project: &str,
    input: ReorderPlotlinesInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        "novel.plotline.reorder",
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("排序结果必须从完整响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            let rows = business::plotline_reorder_in_conn(
                conn,
                &project,
                input.ordered_ids,
                Some(input.expected_revision),
                p,
            )?;
            stacked.record_operation(conn, "novel.plotlines", &project)?;
            Ok(
                json!({"projectId":project,"plotlines":rows,"revision":business::plotline_revision_in_conn(conn,&project)?}),
            )
        },
    )
}
