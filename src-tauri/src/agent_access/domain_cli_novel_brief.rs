//! 企划来源 CLI：参数映射保持轻量，授权和事务由领域用例负责。
use super::*;

#[allow(clippy::too_many_arguments)]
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
        "save-with-adoptions" => Ok((
            novel::save_brief_with_adoptions(
                db,
                principal,
                project,
                parse_payload(args, "novel.story_brief.save_with_adoptions")?,
                request_id,
                guard,
            )?,
            None,
        )),
        "adoptions" | "source-notes" => {
            if !args.is_empty() {
                return Err(usage("企划来源列表包含额外参数"));
            }
            let (rows, page) = if action == "adoptions" {
                let (rows, page) =
                    novel::list_brief_adoptions(db, principal, project, limit, offset)?;
                (to_value(rows)?, page)
            } else {
                let (rows, page) =
                    novel::list_brief_source_notes(db, principal, project, limit, offset)?;
                (to_value(rows)?, page)
            };
            Ok((rows, Some(page)))
        }
        "adoption-note" | "source-note" => {
            let flag = if action == "adoption-note" {
                "--adoption-id"
            } else {
                "--link-id"
            };
            let id = required(args, flag)?;
            if !args.is_empty() {
                return Err(usage("企划来源读取包含额外参数"));
            }
            let value = if action == "adoption-note" {
                novel::get_brief_adoption_note(db, principal, project, &id)?
            } else {
                novel::get_brief_source_note(db, principal, project, &id)?
            };
            Ok((value, None))
        }
        _ => Err(usage("不支持的企划来源命令")),
    }
}

#[cfg(test)]
#[path = "cli_novel_brief_adoption_tests.rs"]
mod tests;
