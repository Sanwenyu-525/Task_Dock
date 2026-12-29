//! AI 建议候选转换（写服务见 ai_writes.rs）。

use super::*;

pub(crate) fn ai_candidate_to_candidate(
    data: &ContinuityData,
    candidate: &NovelContinuityAiCandidate,
) -> AppResult<Candidate> {
    let title = validate_text(&candidate.title, "AI 建议标题", MAX_TITLE, false)?;
    let explanation = validate_text(&candidate.explanation, "AI 建议说明", MAX_TEXT, false)?;
    let severity = validate_enum(&candidate.severity, "AI 建议严重度", CONTINUITY_SEVERITIES)?;
    if !(0.05..=0.95).contains(&candidate.confidence) {
        return Err(AppError::Validation(
            "AI 建议置信度必须在 0.05 到 0.95 之间".into(),
        ));
    }
    let target_type = validate_enum(
        &candidate.target_type,
        "AI 建议目标类型",
        CONTINUITY_TARGET_TYPES,
    )?;
    let target_id = validate_text(&candidate.target_id, "AI 建议目标", MAX_TITLE, false)?;
    if !data.target_exists(&target_type, &target_id) {
        return Err(AppError::Validation(
            "AI 建议目标不存在或不属于当前项目".into(),
        ));
    }
    let scope_chapter_id = normalize_optional_id(candidate.scope_chapter_id.clone());
    let scope_scene_id = normalize_optional_id(candidate.scope_scene_id.clone());
    if let Some(chapter_id) = scope_chapter_id.as_deref() {
        if !data.chapters.contains_key(chapter_id) {
            return Err(AppError::Validation("AI 建议章节不属于当前项目".into()));
        }
    }
    if let Some(scene_id) = scope_scene_id.as_deref() {
        let scene = data
            .scenes
            .get(scene_id)
            .ok_or_else(|| AppError::Validation("AI 建议场景不属于当前项目".into()))?;
        if let Some(chapter_id) = scope_chapter_id.as_deref() {
            if scene.chapter_id != chapter_id {
                return Err(AppError::Validation("AI 建议场景与章节范围不一致".into()));
            }
        }
    }
    if candidate.evidence.len() > MAX_EVIDENCE.saturating_sub(1) {
        return Err(AppError::Validation(format!(
            "AI 建议最多 {} 条证据（另加目标证据）",
            MAX_EVIDENCE - 1
        )));
    }
    let mut evidence_drafts = Vec::new();
    for draft in &candidate.evidence {
        let ref_type = validate_enum(&draft.ref_type, "AI 证据类型", CONTINUITY_EVIDENCE_TYPES)?;
        let ref_id = validate_text(&draft.ref_id, "AI 证据对象", MAX_TITLE, false)?;
        if !data.evidence_ref_exists(&ref_type, &ref_id) {
            return Err(AppError::Validation(
                "AI 证据对象不存在或不属于当前项目".into(),
            ));
        }
        let label = if draft.label.trim().is_empty() {
            data.target_label(&ref_type, &ref_id)
        } else {
            draft.label.clone()
        };
        // 用户/AI显式提交的证据遵循储存上限，不使用规则自动生成摘录的160字截短。
        evidence_drafts.push(NovelContinuityEvidenceDraft {
            ref_type, ref_id, role: draft.role.clone(), label, excerpt: draft.excerpt.clone(),
        });
    }
    // 明确提交的目标证据可能含真实摘录，不能用自动生成的空目标证据替换。
    if !evidence_drafts.iter().any(|draft| draft.ref_type==target_type
        && draft.ref_id==target_id && draft.role.trim()=="target")
    {
        evidence_drafts.push(evidence(
            &target_type,
            &target_id,
            "target",
            &data.target_label(&target_type, &target_id),
            "",
        ));
    }
    let evidence_drafts=normalize_evidence(&evidence_drafts)?;
    let target_label = data.target_label(&target_type, &target_id);
    Ok(Candidate {
        rule_id: AI_RULE_ID.into(),
        rule_version: AI_RULE_VERSION,
        rule_title: "AI 连续性建议".into(),
        source: "ai_suggestion".into(),
        severity,
        confidence: candidate.confidence,
        title: title.clone(),
        explanation,
        target_type,
        target_id,
        target_label,
        scope_chapter_id,
        scope_scene_id,
        fingerprint: fingerprint(
            AI_RULE_ID,
            &candidate.target_type,
            &candidate.target_id,
            &title,
        ),
        evidence: evidence_drafts,
    })
}

pub(crate) fn validate_status_transition(from: &str, to: &str) -> AppResult<()> {
    let allowed = match from {
        "new" => matches!(to, "accepted" | "dismissed"),
        "accepted" => matches!(to, "fixed" | "dismissed"),
        "stale" => matches!(to, "new" | "accepted" | "dismissed"),
        "dismissed" => to == "new",
        "fixed" => to == "new",
        _ => false,
    };
    if allowed {
        Ok(())
    } else {
        Err(AppError::Validation(format!(
            "连续性 Finding 不能从 {from} 流转到 {to}"
        )))
    }
}
