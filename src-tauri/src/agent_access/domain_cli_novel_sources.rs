//! 外部资料 CLI 只负责参数契约与 Agent 门禁，扫描与导入共用桌面业务核心。
use std::sync::atomic::AtomicBool;

use rusqlite::Connection;
use serde::de::DeserializeOwned;

use crate::agent_access::domains::novel::{
    source_access as access, source_operations::source_operation,
};
use crate::agent_access::domains::{policy, registry::OperationAccess};
use crate::agent_access::Identity;
use crate::commands::novel_sources::{
    conflict, files, import, root, scan_lifecycle as scan, NovelSourceLimits,
};

use super::*;

#[path = "domain_cli_novel_source_args.rs"]
mod args;
use args::*;

fn payload<T: DeserializeOwned>(input: &Value) -> AppResult<T> {
    serde_json::from_value(input.clone())
        .map_err(|_| usage("载荷不符合外部资料操作的 JSON 参数契约"))
}

fn confirm(approved: bool) -> AppResult<()> {
    if approved {
        Ok(())
    } else {
        Err(AppError::Validation("请核对影响后提交 confirm=true".into()))
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn execute(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    action: &str,
    args: &mut Vec<String>,
    request_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let def = source_operation(action).ok_or_else(|| usage("未知小说外部资料操作"))?;
    let write = def.access == OperationAccess::Write;
    let project = db.with_read(|conn| {
        policy::resolve_authorized_project(
            conn,
            principal,
            project_ref,
            registry::DomainKind::Novel,
            write,
        )
    })?;
    let input = if args.is_empty()
        && matches!(
            action,
            "limits" | "root-list" | "scan-list" | "file-list" | "conflict-list"
        ) {
        json!({})
    } else {
        parse_payload(args, def.id)?
    };
    if !write {
        return read(db, principal, &project, action, &input, limit, offset)
            .map(|result| (result, None));
    }
    let result = access::write(
        db,
        principal,
        def,
        &project,
        request_id,
        &input,
        guard,
        |conn| {
            policy::resolve_authorized_project(
                conn,
                principal,
                &project,
                registry::DomainKind::Novel,
                true,
            )?;
            authorize_write(conn, principal, &project, action, &input)
        },
        |conn, stacked| {
            let result = mutate(conn, principal, &project, action, &input)?;
            let id = result["id"]
                .as_str()
                .or_else(|| result["chapterId"].as_str())
                .unwrap_or(&project);
            stacked.record_operation(conn, def.resource_kind, id)?;
            Ok(result)
        },
    )
    .map_err(policy::hide_missing_resource)?;
    if action == "scan-start" {
        let draft: ScanStart = payload(&input)?;
        let id = result["id"]
            .as_str()
            .ok_or_else(|| AppError::Conflict("扫描任务回执缺少 ID".into()))?;
        let scan = scan::run_scan_blocking_authorized(
            db,
            &project,
            &draft.root_id,
            id,
            &AtomicBool::new(false),
            &|conn| {
                policy::resolve_authorized_project(
                    conn,
                    principal,
                    &project,
                    registry::DomainKind::Novel,
                    true,
                )?;
                access::require_root(conn, principal, &project, &draft.root_id)
            },
        )?;
        return Ok((json!({"scan": scan}), None));
    }
    Ok((result, None))
}

fn read(
    db: &Db,
    principal: &Principal,
    project: &str,
    action: &str,
    input: &Value,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<Value> {
    let bounded_limit = limit.map(|value| value.clamp(1, i64::from(u32::MAX)) as u32);
    let bounded_offset = offset.map(|value| value.clamp(0, i64::from(u32::MAX)) as u32);
    match action {
        "limits" => {
            payload::<Empty>(input)?;
            to_value(NovelSourceLimits::default())
        }
        "root-list" => {
            payload::<Empty>(input)?;
            let mut result = root::list_roots_impl(db, project)?;
            if principal.identity != Identity::LocalHuman {
                result.items = db.with_read(|conn| {
                    access::require_workspace(conn, principal, project)?;
                    filter_accessible(result.items, |root| {
                        access::require_root(conn, principal, project, &root.id)
                    })
                })?;
                result.total = result.items.len();
            }
            to_value(result)
        }
        "scan-list" => {
            let input: ScanList = payload(input)?;
            db.with_read(|conn| {
                let mut result =
                    scan::list_scans_in_conn(conn, project, input.limit.or(bounded_limit))?;
                if principal.identity != Identity::LocalHuman {
                    access::require_workspace(conn, principal, project)?;
                    result.items = filter_accessible(result.items, |run| {
                        access::require_root(conn, principal, project, &run.root_id)
                    })?;
                }
                to_value(result)
            })
        }
        "scan-status" => {
            let input: ScanId = payload(input)?;
            db.with_read(|conn| {
                let item = scan::read_scan_in_conn(conn, project, &input.scan_id)
                    .map_err(policy::hide_missing_resource)?;
                access::require_root(conn, principal, project, &item.root_id)?;
                to_value(item)
            })
        }
        "file-list" => {
            let input: FileList = payload(input)?;
            if let Some(root) = input.root_id.as_deref() {
                db.with_read(|conn| access::require_root(conn, principal, project, root))?;
            } else if principal.identity != Identity::LocalHuman {
                return Err(AppError::Validation(
                    "注册 Agent 查询文件时须选定已授权的 rootId".into(),
                ));
            }
            to_value(files::list_files_kind_impl(
                db,
                project,
                input.root_id.as_deref(),
                input.status.as_deref(),
                input.kind.as_deref(),
                input.query.as_deref(),
                input.limit.or(bounded_limit),
                input.offset.or(bounded_offset),
            )?)
        }
        "file-preview" => {
            let input: FileId = payload(input)?;
            db.with_read(|conn| access::require_file(conn, principal, project, &input.file_id))?;
            to_value(files::preview_file_readonly(db, project, &input.file_id)?)
        }
        "import-preview" => {
            let request = payload::<ImportPreview>(input)?.request;
            db.with_read(|conn| {
                access::require_import_files(conn, principal, project, &input["request"])
            })?;
            to_value(import::preview_cli_import_impl(db, project, request)?)
        }
        "conflict-list" => {
            let input: ConflictList = payload(input)?;
            db.with_read(|conn| access::require_workspace(conn, principal, project))?;
            to_value(conflict::list_conflicts_impl(
                db,
                project,
                input.status.as_deref(),
                input.limit.or(bounded_limit),
            )?)
        }
        _ => Err(usage("未知外部资料读操作")),
    }
}

fn filter_accessible<T>(items: Vec<T>, check: impl Fn(&T) -> AppResult<()>) -> AppResult<Vec<T>> {
    let mut allowed = Vec::new();
    for item in items {
        match check(&item) {
            Ok(()) => allowed.push(item),
            Err(AppError::Forbidden(_)) => (),
            Err(error) => return Err(error),
        }
    }
    Ok(allowed)
}

fn authorize_write(
    conn: &Connection,
    principal: &Principal,
    project: &str,
    action: &str,
    input: &Value,
) -> AppResult<()> {
    match action {
        "root-save" | "root-delete" => {
            if principal.identity != Identity::LocalHuman {
                return Err(AppError::Forbidden(
                    "来源目录的登记、授权和解除须由本机用户执行".into(),
                ));
            }
        }
        "scan-start" => access::require_root(
            conn,
            principal,
            project,
            &payload::<ScanStart>(input)?.root_id,
        )?,
        "scan-cancel" => {
            let scan = scan::read_scan_in_conn(conn, project, &payload::<ScanId>(input)?.scan_id)?;
            access::require_root(conn, principal, project, &scan.root_id)?;
        }
        "import-apply" => {
            access::require_import_files(conn, principal, project, &input["request"])?
        }
        "conflict-resolve" => {
            let item: ResolveConflict = payload(input)?;
            access::require_workspace(conn, principal, project)?;
            if item.resolution == "use_source" {
                let file = access::conflict_file(conn, project, &item.conflict_id)?
                    .ok_or_else(policy::resource_access_error)?;
                access::require_file(conn, principal, project, &file)?;
            }
        }
        _ => return Err(usage("未知外部资料写操作")),
    }
    Ok(())
}

fn mutate(conn: &Connection, principal: &Principal, project: &str, action: &str, input: &Value) -> AppResult<Value> {
    match action {
        "root-save" => {
            let draft = payload::<RootDraft>(input)?.draft;
            if draft.enabled.is_none() {
                return Err(AppError::Validation(
                    "登记来源时须明确设置 draft.enabled".into(),
                ));
            }
            to_value(root::save_root_in_conn(conn, project, &draft)?)
        }
        "root-delete" => {
            let item: RootDelete = payload(input)?;
            confirm(item.confirm)?;
            to_value(root::delete_root_in_conn(conn, project, &item.root_id)?)
        }
        "scan-start" => {
            let item: ScanStart = payload(input)?;
            let id = uuid::Uuid::new_v4().to_string();
            to_value(scan::queue_scan_in_conn(
                conn,
                project,
                &item.root_id,
                item.mode.as_deref(),
                &id,
            )?)
        }
        "scan-cancel" => to_value(scan::cancel_scan_in_conn(
            conn,
            project,
            &payload::<ScanId>(input)?.scan_id,
        )?),
        "import-apply" => {
            let item: ImportApply = payload(input)?;
            confirm(item.confirm)?;
            let prepared = import::prepare_checked_cli_import_in_conn(
                conn,
                project,
                item.request,
                &item.plan_id,
                &item.plan_hash,
            )?;
            to_value(prepared.apply_authorized_in_conn(conn, project, principal)?)
        }
        "conflict-resolve" => {
            let item: ResolveConflict = payload(input)?;
            confirm(item.confirm)?;
            to_value(conflict::resolve_conflict_in_conn(
                conn,
                project,
                &item.conflict_id,
                &item.resolution,
                principal,
            )?)
        }
        _ => Err(usage("未知外部资料写操作")),
    }
}
