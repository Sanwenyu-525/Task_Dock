//! 场景静态CLI路由；保留原有scene snapshot。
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
        "get" => novel::get_scene(db, p, project, &required(args, "--scene-id")?)?,
        "delete-impact" => {
            novel::preview_scene_deletion(db, p, project, &required(args, "--scene-id")?)?
        }
        "save" => novel::save_scene(
            db,
            p,
            project,
            parse_payload(args, "novel.scene.save")?,
            request,
            guard,
        )?,
        "reorder" => novel::reorder_scenes(
            db,
            p,
            project,
            parse_payload(args, "novel.scene.reorder")?,
            request,
            guard,
        )?,
        "links-set" => novel::set_scene_links(
            db,
            p,
            project,
            parse_payload(args, "novel.scene.links_set")?,
            request,
            guard,
        )?,
        "delete" => novel::delete_scene(
            db,
            p,
            project,
            parse_payload(args, "novel.scene.delete")?,
            request,
            guard,
        )?,
        _ => return Err(usage("未知场景命令")),
    };
    Ok((value, None))
}
