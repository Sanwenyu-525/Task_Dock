//! 连续性检查运行/导入与单 Finding 的 CLI 分发。
use super::*;
#[allow(clippy::too_many_arguments)]
pub(super) fn execute(
    db: &Db,
    p: &Principal,
    project: &str,
    sub: &str,
    action: &str,
    args: &mut Vec<String>,
    request: &str,
    limit: Option<i64>,
    offset: Option<i64>,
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
        ("continuity-finding", "observations") => {
            let finding = required(args, "--finding-id")?;
            let limit = observation_page_param(limit, "--limit")?;
            let offset = observation_page_param(offset, "--offset")?;
            json!(novel::list_continuity_observations(
                db, p, project, &finding, limit, offset
            )?)
        }
        ("continuity-finding", "observation") => json!(novel::get_continuity_observation(
            db,
            p,
            project,
            &required(args, "--observation-id")?,
        )?),
        ("continuity-finding", "review-preview") => novel::preview_continuity_review(
            db,
            p,
            project,
            &required(args, "--finding-id")?,
            &required(args, "--review-round-id")?,
        )?,
        ("continuity-finding", "review-convert") => {
            let input = parse_payload::<
                crate::commands::novel_continuity::ContinuityReviewConvertInput,
            >(args, "novel.continuity_review.convert")?;
            novel::convert_continuity_review(db, p, project, input, request, guard)?
        }
        ("continuity-finding", "review-source") => {
            let issue = take_flag(args, "--issue-id");
            let finding = take_flag(args, "--finding-id");
            novel::read_continuity_review_source(
                db,
                p,
                project,
                issue.as_deref(),
                finding.as_deref(),
            )?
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

fn observation_page_param(value: Option<i64>, flag: &str) -> AppResult<Option<u32>> {
    value
        .map(|value| u32::try_from(value).map_err(|_| usage(&format!("{flag} 超出有效分页范围"))))
        .transpose()
}
