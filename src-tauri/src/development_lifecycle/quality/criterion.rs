use super::{review, AppError, AppResult, CriterionResult, SavedCriterion};

pub(super) fn bound_criterion(
    run: &review::Candidate,
    result: &CriterionResult,
) -> AppResult<SavedCriterion> {
    let target = &run.artifact;
    let referenced =
        result.evidence_kind == "artifact_test" && result.evidence_id == target.choice.run_id;
    if !referenced
        && (!result.evidence_kind.is_empty()
            || !result.evidence_id.is_empty()
            || result.assertion_name.is_some())
    {
        return Err(AppError::Validation("标准证据必须来自本次测试执行".into()));
    }
    let assertion = result
        .assertion_name
        .as_ref()
        .map(|name| {
            run.assertions
                .iter()
                .find(|a| a.name == *name)
                .ok_or_else(|| AppError::Validation("未找到该制品报告中指定的断言".into()))
        })
        .transpose()?;
    if result.verdict == "pass"
        && (target.verdict != "pass" || !assertion.is_some_and(|a| a.status == "passed"))
    {
        return Err(AppError::Validation(
            "通过必须选择已通过的制品执行及其中通过的断言".into(),
        ));
    }
    Ok(SavedCriterion {
        result: result.clone(),
        evidence_title: if referenced {
            Some(
                result
                    .assertion_name
                    .clone()
                    .unwrap_or_else(|| target.report_file.clone()),
            )
        } else {
            None
        },
        evidence_detail: referenced.then(|| {
            format!(
                "{} · {} · {}",
                target.build_id, target.artifact_name, target.report_sha256
            )
        }),
        evidence_at: referenced.then(|| target.observed_at.clone()),
        assertion_status: assertion.map(|a| a.status.clone()),
        artifact: None,
    })
}
