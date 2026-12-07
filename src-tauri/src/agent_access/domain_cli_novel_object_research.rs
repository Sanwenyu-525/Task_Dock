//! 世界观、时间线事件与场景的统一调研记录 CLI。
use super::*;

#[allow(clippy::too_many_arguments)]
pub(super) fn execute(
    db: &Db,
    principal: &Principal,
    project: &str,
    action: &str,
    args: &mut Vec<String>,
    request: &str,
    limit: Option<i64>,
    offset: Option<i64>,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    match action {
        "save" => Ok((
            novel::save_object_research(
                db,
                principal,
                project,
                parse_payload(args, "novel.object_research.save")?,
                request,
                guard,
            )?,
            None,
        )),
        "list" => {
            let kind = take_flag(args, "--target-kind");
            let target = take_flag(args, "--target-id");
            if !args.is_empty() {
                return Err(usage("对象调研列表包含额外参数"));
            }
            let (rows, page) = novel::list_object_research(
                db,
                principal,
                project,
                kind.as_deref(),
                target.as_deref(),
                limit,
                offset,
            )?;
            Ok((to_value(rows)?, Some(page)))
        }
        "note" => {
            let record = required(args, "--record-id")?;
            if !args.is_empty() {
                return Err(usage("对象调研来源读取包含额外参数"));
            }
            Ok((
                novel::get_object_research_note(db, principal, project, &record)?,
                None,
            ))
        }
        _ => Err(usage("不支持的对象调研命令")),
    }
}

#[cfg(test)]
#[path = "cli_novel_object_research_tests.rs"]
mod tests;
