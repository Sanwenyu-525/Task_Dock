//! 小说导出只接受固定全书范围，不允许传入文件路径。
use super::*;

pub(super) fn execute(
    db: &Db,
    principal: &Principal,
    project: &str,
    action: &str,
    args: &mut Vec<String>,
    request_id: &str,
    limit: Option<i64>,
    offset: Option<i64>,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    match action {
        "create" => {
            let input = parse_payload(args, "novel.export.create")?;
            Ok((
                novel::create_export(db, principal, project, input, request_id, guard)?,
                None,
            ))
        }
        "list" => {
            if !args.is_empty() {
                return Err(usage("导出历史包含额外参数"));
            }
            let (result, page) = novel::list_exports(db, principal, project, limit, offset)?;
            Ok((result, Some(page)))
        }
        "get" => {
            let id = required(args, "--export-id")?;
            if !args.is_empty() {
                return Err(usage("导出详情包含额外参数"));
            }
            Ok((novel::get_export(db, principal, project, &id)?, None))
        }
        _ => Err(usage("不支持的小说导出操作")),
    }
}
