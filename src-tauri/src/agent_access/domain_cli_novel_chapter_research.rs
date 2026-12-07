//! 正文调研记录 CLI；本模块不修改正文，只映射业务参数和分页。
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
        "research-save" => {
            let chapter = take_flag(args, "--chapter-id");
            let input: novel::SaveChapterResearchInput =
                parse_payload(args, "novel.chapter_research.save")?;
            if chapter
                .as_deref()
                .is_some_and(|id| id != input.chapter_id.as_str())
            {
                return Err(usage("--chapter-id 必须与载荷 chapterId 一致"));
            }
            Ok((
                novel::save_chapter_research(db, principal, project, input, request, guard)?,
                None,
            ))
        }
        "research-list" => {
            let chapter = take_flag(args, "--chapter-id");
            if !args.is_empty() {
                return Err(usage("正文调研列表包含额外参数"));
            }
            let (rows, page) = novel::list_chapter_research(
                db,
                principal,
                project,
                chapter.as_deref(),
                limit,
                offset,
            )?;
            Ok((to_value(rows)?, Some(page)))
        }
        "research-note" => {
            let record = required(args, "--record-id")?;
            if !args.is_empty() {
                return Err(usage("正文调研来源读取包含额外参数"));
            }
            Ok((
                novel::get_chapter_research_note(db, principal, project, &record)?,
                None,
            ))
        }
        _ => Err(usage("不支持的正文调研命令")),
    }
}

#[cfg(test)]
#[path = "cli_novel_chapter_research_tests.rs"]
mod tests;
