//! 连续性检查运行/导入与单 Finding 的 CLI 分发。
use super::*;
pub(super) fn execute(
    db: &Db,
    p: &Principal,
    project: &str,
    sub: &str,
    action: &str,
    args: &mut Vec<String>,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(Value, Option<Page>)> {
    let value = match (sub, action) {
        ("continuity", "run") => {
            let input = parse_payload::<novel::RunContinuityInput>(args, "novel.continuity.run")?;
            novel::run_continuity(db, p, project, input, request, guard)?
        }
        ("continuity", "ai-import") => {
            let input =
                parse_payload::<novel::ImportContinuityInput>(args, "novel.continuity.ai_import")?;
            novel::import_continuity(db, p, project, input, request, guard)?
        }
        ("continuity-finding", "get") => {
            novel::get_continuity_finding(db, p, project, &required(args, "--finding-id")?)?
        }
        ("continuity-finding", "review-preview") => novel::preview_continuity_review(
            db,
            p,
            project,
            &required(args, "--finding-id")?,
            &required(args, "--review-round-id")?,
        )?,
        ("continuity-finding", "review-convert") => {
            let input = parse_payload::<crate::commands::novel_continuity::ContinuityReviewConvertInput>(
                args, "novel.continuity_review.convert",
            )?;
            novel::convert_continuity_review(db, p, project, input, request, guard)?
        }
        ("continuity-finding", "review-source") => {
            let issue = take_flag(args, "--issue-id");
            let finding = take_flag(args, "--finding-id");
            novel::read_continuity_review_source(db, p, project, issue.as_deref(), finding.as_deref())?
        }
        ("continuity-finding", "update") => {
            let input = parse_payload::<novel::UpdateContinuityInput>(
                args,
                "novel.continuity_finding.update",
            )?;
            novel::update_continuity_finding(db, p, project, input, request, guard)?
        }
        ("continuity-finding", "delete-impact") => novel::preview_continuity_finding_deletion(
            db,
            p,
            project,
            &required(args, "--finding-id")?,
        )?,
        ("continuity-finding", "delete") => {
            let input =
                parse_payload::<novel::DeleteInput>(args, "novel.continuity_finding.delete")?;
            novel::delete_continuity_finding(db, p, project, input, request, guard)?
        }
        _ => return Err(usage("不支持的连续性检查操作")),
    };
    Ok((value, None))
}
