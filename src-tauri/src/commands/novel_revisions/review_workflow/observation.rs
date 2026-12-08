//! 只从问题的冻结来源读取作者选中的当次规则证据，不以最新检查替换。
use super::*;
use crate::commands::novel_continuity::{
    read_continuity_observation_in_conn, review_bridge_source_in_conn,
};

pub(super) fn capture(
    conn: &Connection,
    project: &str,
    issue: &str,
    observation_id: Option<&str>,
) -> AppResult<Option<ReviewWorkflowContinuityObservationRef>> {
    let Some(id) = observation_id else {
        return Ok(None);
    };
    if conn.is_autocommit() {
        return Err(AppError::Validation(
            "规则复查引用必须在复核事务内保存".into(),
        ));
    }
    let id = service::text(id, "规则复查记录标识", 200, false)?;
    let source = review_bridge_source_in_conn(conn, project, issue)?
        .ok_or_else(|| AppError::Validation("本问题没有可核验的连续性发现来源".into()))?;
    let row = read_continuity_observation_in_conn(conn, project, &id)?;
    if row.finding_id != source.finding_id {
        return Err(AppError::Validation(
            "规则复查记录不属于本问题的原始发现".into(),
        ));
    }
    if row.baseline.coverage != "structured_rules"
        || !matches!(row.outcome.as_str(), "matched" | "not_matched")
    {
        return Err(AppError::Validation(
            "请选择真实的结构规则复查记录，AI 建议不构成规则结论".into(),
        ));
    }
    Ok(Some(ReviewWorkflowContinuityObservationRef {
        observation_id: row.id,
        finding_id: row.finding_id,
        run_id: row.run_id,
        baseline_id: row.baseline_id,
        sequence: row.sequence,
        outcome: row.outcome,
        coverage: row.baseline.coverage,
        rule_id: row.snapshot.rule_id,
        rule_version: row.snapshot.rule_version,
        rule_title: row.snapshot.rule_title,
        created_at: row.created_at,
        created_by: row.created_by,
    }))
}
