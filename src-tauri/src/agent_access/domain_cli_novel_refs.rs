//! 引用新动作保持静态分发；原ref list分页与跨接口契约不变。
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
        "snapshot" => {
            novel::entity_refs_snapshot(db, p, project, &required(args, "--chapter-id")?)?
        }
        "get" => novel::get_entity_ref(db, p, project, &required(args, "--ref-id")?)?,
        "delete-impact" => {
            novel::preview_entity_ref_deletion(db, p, project, &required(args, "--ref-id")?)?
        }
        "add" => novel::add_entity_ref(
            db,
            p,
            project,
            parse_payload(args, "novel.ref.add")?,
            request,
            guard,
        )?,
        "update" => novel::update_entity_ref(
            db,
            p,
            project,
            parse_payload(args, "novel.ref.update")?,
            request,
            guard,
        )?,
        "delete" => novel::delete_entity_ref(
            db,
            p,
            project,
            parse_payload(args, "novel.ref.delete")?,
            request,
            guard,
        )?,
        "reorder" => novel::reorder_entity_refs(
            db,
            p,
            project,
            parse_payload(args, "novel.ref.reorder")?,
            request,
            guard,
        )?,
        _ => return Err(usage("未知出场引用命令")),
    };
    Ok((value, None))
}
