//! 人物弧光、节点和关系阶段的 CLI 契约，写入仍由领域原子事务执行。
use super::*;
pub(super) fn execute(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: novel::ArcResourceKind,
    action: &str,
    args: &mut Vec<String>,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let value = match action {
        "get" => {
            let id = required(args, kind.id_flag())?;
            novel::get_arc_resource(db, p, project, kind, &id)?
        }
        "save" => {
            let input =
                parse_payload::<novel::SaveArcResourceInput>(args, &kind.operation("save"))?;
            novel::save_arc_resource(db, p, project, kind, input, request, guard)?
        }
        "delete-impact" => {
            let id = required(args, kind.id_flag())?;
            novel::preview_arc_resource_deletion(db, p, project, kind, &id)?
        }
        "delete" => {
            let input = parse_payload::<novel::DeleteInput>(args, &kind.operation("delete"))?;
            novel::delete_arc_resource(db, p, project, kind, input, request, guard)?
        }
        _ => return Err(usage("不支持的弧光/节点/关系阶段操作")),
    };
    Ok((value, None))
}
