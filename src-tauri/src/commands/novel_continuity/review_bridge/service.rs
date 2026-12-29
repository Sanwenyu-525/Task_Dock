use super::*;
use crate::commands::novel_revisions::{
    insert_revision_record, review_issue_save_in_conn, NovelReviewIssueDraft,
};

pub fn review_bridge_preview_impl(
    db: &Db,
    project: &str,
    finding: &str,
    round: &str,
) -> AppResult<ContinuityReviewPreview> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = review_bridge_preview_in_conn(&tx, project, finding, round)?;
        tx.commit()?;
        Ok(value)
    })
}

pub fn review_bridge_preview_in_conn(
    conn: &Connection,
    project: &str,
    finding: &str,
    round: &str,
) -> AppResult<ContinuityReviewPreview> {
    Ok(gate::prepare(conn, project, finding, round)?.preview)
}

pub fn review_bridge_convert_impl(
    db: &Db,
    project: &str,
    input: ContinuityReviewConvertInput,
    actor: &Principal,
) -> AppResult<ContinuityReviewConversion> {
    db.with_transaction(|conn| review_bridge_convert_in_conn(conn, project, input, actor))
}

/// 外部入口仍须在同一最外层事务内执行权限、Operation 和请求幂等响应提交。
/// 此核心的持久唯一关联保证换 requestId 或多入口重复操作也不会多建审校问题。
pub fn review_bridge_convert_in_conn(
    conn: &Connection,
    project: &str,
    input: ContinuityReviewConvertInput,
    actor: &Principal,
) -> AppResult<ContinuityReviewConversion> {
    if conn.is_autocommit() {
        return Err(AppError::Validation("连续性转换必须在写事务内执行".into()));
    }
    if actor.read_only {
        return Err(AppError::Forbidden("只读主体不能转换连续性发现".into()));
    }
    ensure_project(conn, project, true)?;
    gate::review_restore_epoch(conn)?;
    let finding_id = gate::id(&input.finding_id)?;
    let round_id = gate::id(&input.review_round_id)?;
    if !input.confirm {
        return Err(AppError::Validation(
            "请预览来源和正文基线并明确确认转换".into(),
        ));
    }
    if let Some(existing) = store::read_source(conn, project, &finding_id, true)? {
        if existing.review_round_id != round_id {
            return Err(AppError::Conflict(
                "该发现已转入另一个审校轮次，请打开原问题".into(),
            ));
        }
        if !existing.issue_available {
            return Err(AppError::Conflict(
                "原审校问题已删除；来源保留，不能重复生成".into(),
            ));
        }
        return Ok(ContinuityReviewConversion {
            issue_id: existing.issue_id,
            created: false,
            link_id: existing.id,
        });
    }
    let prepared = gate::prepare(conn, project, &finding_id, &round_id)?;
    let preview = prepared.preview;
    if preview.finding.revision != input.expected_finding_revision
        || preview.review_round.revision != input.expected_round_revision
        || preview.preview_hash != input.preview_hash
    {
        return Err(AppError::Conflict(
            "发现、审校轮次或正文基线已变化，请重新预览并确认".into(),
        ));
    }
    if !preview.can_convert {
        return Err(AppError::Validation(preview.blocked_reason));
    }
    let mut baseline = preview.chapter_baseline;
    if let (Some(row), Some(content)) = (baseline.as_mut(), prepared.content.as_deref()) {
        if row.revision_id.is_none() {
            let revision = insert_revision_record(
                conn,
                project,
                &row.chapter_id,
                content,
                "manual",
                "作者将连续性发现转为审校时保存的正文基线",
                true,
                actor,
            )?;
            row.revision_id = Some(revision.id);
        }
        row.will_create_snapshot = false;
    }
    let finding = prepared.finding;
    let saved = review_issue_save_in_conn(
        conn,
        project,
        None,
        NovelReviewIssueDraft {
            round_id: round_id.clone(),
            issue_type: "continuity".into(),
            severity: finding.finding.severity.clone(),
            title: finding.finding.title.clone(),
            description: finding.finding.explanation.clone(),
            status: "open".into(),
            chapter_id: prepared.chapter_id,
            scene_id: prepared.scene_id,
            revision_id: baseline.as_ref().and_then(|row| row.revision_id.clone()),
            evidence: evidence_summary(&finding.finding),
            suggested_action: String::new(),
            source: if finding.finding.source == "ai_suggestion" {
                "ai_suggestion"
            } else {
                "rule"
            }
            .into(),
            source_detail: format!(
                "连续性发现：{} · {}（{}）",
                finding_id, finding.finding.rule_id, finding.finding.source
            ),
            status_reason: "作者显式将连续性发现转为审校问题".into(),
        },
        None,
        actor,
    )?;
    let source = ContinuityReviewSource {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: project.into(),
        finding_id,
        issue_id: saved.id.clone(),
        review_round_id: round_id,
        finding_revision: finding.revision,
        created_by: actor.label(),
        created_at: now_iso(),
        finding_available: true,
        issue_available: true,
        review_round_available: true,
        snapshot: ContinuityReviewSnapshot {
            version: 1,
            finding: serde_json::to_value(finding.finding)?,
            chapter_baseline: baseline,
        },
    };
    store::insert_source(conn, &source)?;
    Ok(ContinuityReviewConversion {
        issue_id: saved.id,
        created: true,
        link_id: source.id,
    })
}

fn evidence_summary(finding: &NovelContinuityFinding) -> String {
    let text = finding
        .evidence
        .iter()
        .map(|e| {
            format!(
                "{} [{}:{}]{}{}",
                e.label,
                e.ref_type,
                e.ref_id,
                if e.excerpt.is_empty() { "" } else { "\n" },
                e.excerpt
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    if text.chars().count() <= 4000 {
        text
    } else {
        format!(
            "{}\n\n（此处为摘要；完整证据保存在不可变的连续性来源记录中。）",
            text.chars().take(3900).collect::<String>()
        )
    }
}

pub fn review_bridge_source_impl(
    db: &Db,
    project: &str,
    issue: &str,
) -> AppResult<Option<ContinuityReviewSource>> {
    db.with_read(|conn| review_bridge_source_in_conn(conn, project, issue))
}
pub fn review_bridge_source_in_conn(
    conn: &Connection,
    project: &str,
    issue: &str,
) -> AppResult<Option<ContinuityReviewSource>> {
    ensure_project(conn, project, false)?;
    store::read_source(conn, project, &gate::id(issue)?, false)
}
pub fn review_bridge_finding_source_impl(
    db: &Db,
    project: &str,
    finding: &str,
) -> AppResult<Option<ContinuityReviewSource>> {
    db.with_read(|conn| review_bridge_finding_source_in_conn(conn, project, finding))
}
pub fn review_bridge_finding_source_in_conn(
    conn: &Connection,
    project: &str,
    finding: &str,
) -> AppResult<Option<ContinuityReviewSource>> {
    ensure_project(conn, project, false)?;
    store::read_source(conn, project, &gate::id(finding)?, true)
}
