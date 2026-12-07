//! 固定数据目录中的全书/选章 TXT 导出；授权、文件与记录复用同一事务核心。
use super::*;
use crate::commands::novel_exports as business;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateExportInput {
    pub confirm: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chapter_ids: Option<Vec<String>>,
}

fn database_path(db: &Db) -> AppResult<&std::path::Path> {
    db.path()
        .ok_or_else(|| AppError::Validation("TXT 导出需要本地文件数据库".into()))
}

pub fn create_export(
    db: &Db,
    principal: &Principal,
    project: &str,
    mut input: CreateExportInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    if !input.confirm {
        return Err(AppError::Validation(
            "导出作品需明确确认 confirm=true".into(),
        ));
    }
    input.chapter_ids = business::normalize_chapter_ids(input.chapter_ids.as_deref())?;
    let path = database_path(db)?;
    let mut files = business::ExportFileGuard::default();
    let payload = json!({"projectId":project,"input":input});
    let result = super::super::idempotency::execute_atomic(
        db,
        principal,
        "novel.export.create",
        project,
        request_id,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("导出须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project =
                resolve_authorized_project(conn, principal, project, DomainKind::Novel, true)?;
            let record = business::create_export_scoped_in_conn(
                conn,
                path,
                &project,
                principal,
                Some(request_id),
                input.chapter_ids.as_deref(),
                &mut files,
            )?;
            stacked.record_operation(conn, "novel.export", &record.record.id)?;
            Ok(json!(record))
        },
    );
    if result.is_ok() {
        files.commit();
    }
    result
}

pub fn list_exports(
    db: &Db,
    principal: &Principal,
    project: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Value, Page)> {
    let (limit, offset) = page_window(limit.map(|v| v.clamp(1, 100)), offset);
    let path = database_path(db)?;
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        let result =
            business::list_exports_in_conn(conn, path, &project, Some(limit), Some(offset))?;
        let total = result.total;
        Ok((json!(result), Page::new(limit, offset, total as u32)))
    })
}

pub fn get_export(
    db: &Db,
    principal: &Principal,
    project: &str,
    export_id: &str,
) -> AppResult<Value> {
    let path = database_path(db)?;
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project, DomainKind::Novel, false)?;
        Ok(json!(business::get_export_in_conn(
            conn, path, &project, export_id
        )
        .map_err(hide_missing_resource)?))
    })
}
