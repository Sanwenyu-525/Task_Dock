//! 大纲CLI静态分发，树读取沿用planning snapshot。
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
        "get" => novel::get_outline_node(db, p, project, &required(args, "--node-id")?)?,
        "save" => novel::save_outline_node(
            db,
            p,
            project,
            parse_payload(args, "novel.outline_node.save")?,
            request,
            guard,
        )?,
        "move" => novel::move_outline_node(
            db,
            p,
            project,
            parse_payload(args, "novel.outline_node.move")?,
            request,
            guard,
        )?,
        "reorder" => novel::reorder_outline(
            db,
            p,
            project,
            parse_payload(args, "novel.outline.reorder")?,
            request,
            guard,
        )?,
        "plotlines-set" => novel::set_outline_plotlines(
            db,
            p,
            project,
            parse_payload(args, "novel.outline_node.plotlines_set")?,
            request,
            guard,
        )?,
        "delete-impact" => {
            novel::preview_outline_deletion(db, p, project, &required(args, "--node-id")?)?
        }
        "delete" => novel::delete_outline_node(
            db,
            p,
            project,
            parse_payload(args, "novel.outline_node.delete")?,
            request,
            guard,
        )?,
        _ => return Err(usage("未知大纲命令")),
    };
    Ok((value, None))
}
