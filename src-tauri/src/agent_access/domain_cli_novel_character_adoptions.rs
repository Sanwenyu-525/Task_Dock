//! 人物来源 CLI 只映射参数，复用领域的授权、人物版本和幂等事务。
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
        "save-with-adoptions" => Ok((
            novel::save_character_with_adoptions(
                db,
                principal,
                project,
                parse_payload(args, "novel.character.save_with_adoptions")?,
                request,
                guard,
            )?,
            None,
        )),
        "adoptions" => {
            let character = take_flag(args, "--character-id");
            if !args.is_empty() {
                return Err(usage("人物来源列表包含额外参数"));
            }
            let (rows, page) = novel::list_character_adoptions(
                db,
                principal,
                project,
                character.as_deref(),
                limit,
                offset,
            )?;
            Ok((to_value(rows)?, Some(page)))
        }
        "adoption-note" => {
            let id = required(args, "--adoption-id")?;
            if !args.is_empty() {
                return Err(usage("人物来源读取包含额外参数"));
            }
            Ok((
                novel::get_character_adoption_note(db, principal, project, &id)?,
                None,
            ))
        }
        _ => Err(usage("不支持的人物来源命令")),
    }
}

#[cfg(test)]
#[path = "cli_novel_character_adoption_tests.rs"]
mod tests;
