//! 审校 CLI 参数分发，业务写入统一持有授权与幂等事务。
use super::*;
pub(super) fn execute(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: novel::ReviewKind,
    action: &str,
    args: &mut Vec<String>,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let value = match action {
        "get" => novel::get_review(db, p, project, kind, &required(args, kind.id_flag())?)?,
        "workflow" if kind == novel::ReviewKind::Issue => {
            novel::get_review_workflow(db, p, project, &required(args, "--issue-id")?)?
        }
        "save" => {
            let input = parse_payload::<novel::SaveReviewInput>(args, kind.operation("save"))?;
            novel::save_review(db, p, project, kind, input, request, guard)?
        }
        "delete-impact" => {
            novel::preview_review_deletion(db, p, project, kind, &required(args, kind.id_flag())?)?
        }
        "delete" => {
            let input = parse_payload::<novel::DeleteInput>(args, kind.operation("delete"))?;
            novel::delete_review(db, p, project, kind, input, request, guard)?
        }
        _ => return Err(usage("不支持的审校操作")),
    };
    Ok((value, None))
}
