//! 剧情线 CLI 静态路由。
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
    let result = match action {
        "get" => novel::get_plotline(db, p, project, &required(args, "--plotline-id")?)?,
        "save" => novel::save_plotline(
            db,
            p,
            project,
            parse_payload(args, "novel.plotline.save")?,
            request,
            guard,
        )?,
        "reorder" => novel::reorder_plotlines(
            db,
            p,
            project,
            parse_payload(args, "novel.plotline.reorder")?,
            request,
            guard,
        )?,
        "delete-impact" => {
            novel::preview_plotline_deletion(db, p, project, &required(args, "--plotline-id")?)?
        }
        "delete" => novel::delete_plotline(
            db,
            p,
            project,
            parse_payload(args, "novel.plotline.delete")?,
            request,
            guard,
        )?,
        _ => return Err(usage("未知剧情线命令")),
    };
    Ok((result, None))
}
