//! 故事线 CLI 参数路由；授权、版本和幂等由领域层执行。
use super::*;

pub(super) fn execute(
    db: &Db,
    p: &Principal,
    project: &str,
    action: &str,
    args: &mut Vec<String>,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let value = match action {
        "get" => {
            let id = required(args, "--thread-id")?;
            novel::get_thread(db, p, project, &id)?
        }
        "save" => {
            let input = parse_payload(args, "novel.story_thread.save")?;
            novel::save_thread(db, p, project, input, request, guard)?
        }
        "links-set" => {
            let input = parse_payload(args, "novel.story_thread.links_set")?;
            novel::set_thread_links(db, p, project, input, request, guard)?
        }
        "delete-impact" => {
            let id = required(args, "--thread-id")?;
            novel::preview_thread_deletion(db, p, project, &id)?
        }
        "delete" => {
            let input = parse_payload(args, "novel.story_thread.delete")?;
            novel::delete_thread(db, p, project, input, request, guard)?
        }
        _ => return Err(usage("不支持的伏笔/线索操作")),
    };
    Ok((value, None))
}
