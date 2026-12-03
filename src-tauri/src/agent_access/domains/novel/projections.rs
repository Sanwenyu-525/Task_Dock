//! 增量只读投影：复用桌面查询核心，授权、摘要与版本来自同一读取快照。
use super::*;
use crate::commands::{
    novel_story_planning as planning, novel_timeline_scene as timeline, project_workspace,
};
use serde_json::{json, Value};

pub fn recent_chapters(
    db: &Db,
    p: &Principal,
    project: &str,
    limit: Option<i64>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let limit = limit.unwrap_or(20).clamp(1, 100) as u32;
        let result =
            project_workspace::novel_chapter_recent_list_in_conn(conn, &project, Some(limit))?;
        let chapters = result
            .chapters
            .into_iter()
            .map(|row| super::chapter_dto(conn, row))
            .collect::<AppResult<Vec<_>>>()?;
        Ok(
            json!({"projectId":project,"chapters":chapters,"limit":limit,"truncated":result.truncated}),
        )
    })
}
pub fn planning_summary(db: &Db, p: &Principal, project: &str) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let mut value = json!(planning::story_planning_summary_in_conn(conn, &project)?);
        value["projectId"] = json!(project);
        value["briefRevision"] = json!(planning::story_brief_revision_in_conn(conn, &project)?);
        value["outlineRevision"] = json!(planning::outline_revision_in_conn(conn, &project)?);
        value["plotlineRevision"] = json!(planning::plotline_revision_in_conn(conn, &project)?);
        Ok(value)
    })
}
pub fn recent_timeline_events(
    db: &Db,
    p: &Principal,
    project: &str,
    limit: Option<i64>,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let limit = limit.unwrap_or(20).clamp(1, 50) as u32;
        let events = timeline::recent_timeline_events_in_conn(conn, &project, Some(limit))?;
        Ok(
            json!({"projectId":project,"events":events,"limit":limit,"timelineRevision":timeline::timeline_revision_in_conn(conn,&project)?}),
        )
    })
}
