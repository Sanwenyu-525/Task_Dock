//! 正文历史 CLI 参数分发；恢复与删除必须先预览、再显式确认。
use super::*;
pub(super) fn execute(
    db: &Db,
    p: &Principal,
    project: &str,
    action: &str,
    args: &mut Vec<String>,
    request: &str,
    limit: Option<i64>,
    offset: Option<i64>,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let mut page = None;
    let value = match action {
        "list" => {
            let chapter = required(args, "--chapter-id")?;
            let (value, pagination) =
                novel::list_manuscripts(db, p, project, &chapter, limit, offset)?;
            page = Some(pagination);
            value
        }
        "get" => {
            let id = required(args, "--revision-id")?;
            novel::get_manuscript(db, p, project, &id)?
        }
        "diff" => {
            let chapter = required(args, "--chapter-id")?;
            let from = required(args, "--from-revision-id")?;
            let to = take_flag(args, "--to-revision-id");
            novel::diff_manuscript(db, p, project, &chapter, &from, to.as_deref())?
        }
        "create" => {
            let input = parse_payload(args, "novel.manuscript_revision.create")?;
            novel::create_manuscript(db, p, project, input, request, guard)?
        }
        "restore-impact" | "delete-impact" => {
            let id = required(args, "--revision-id")?;
            let action = if action == "restore-impact" {
                novel::ManuscriptAction::Restore
            } else {
                novel::ManuscriptAction::Delete
            };
            novel::preview_manuscript_action(db, p, project, &id, action)?
        }
        "restore" => {
            let input = parse_payload(args, "novel.manuscript_revision.restore")?;
            novel::restore_manuscript(db, p, project, input, request, guard)?
        }
        "delete" => {
            let input = parse_payload(args, "novel.manuscript_revision.delete")?;
            novel::delete_manuscript(db, p, project, input, request, guard)?
        }
        _ => return Err(usage("不支持的正文历史操作")),
    };
    Ok((value, page))
}
