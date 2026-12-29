//! Finding 持久化、历史与运行记录。

use super::*;

/// v112 的证据身份是对象+角色。同身份、不同内容不是可静默丢弃的重复。
pub(crate) fn normalize_evidence(drafts: &[NovelContinuityEvidenceDraft]) -> AppResult<Vec<NovelContinuityEvidenceDraft>> {
    let mut seen: HashMap<(String,String,String),(String,String)> = HashMap::new();
    let mut normalized = Vec::new();
    for draft in drafts {
        let ref_type = validate_enum(&draft.ref_type, "证据类型", CONTINUITY_EVIDENCE_TYPES)?;
        let ref_id = validate_text(&draft.ref_id, "证据对象", MAX_TITLE, false)?;
        let role = validate_text(&draft.role, "证据角色", 80, true)?;
        let label = validate_text(&draft.label, "证据标签", MAX_TITLE, true)?;
        let excerpt = validate_text(&draft.excerpt, "证据摘录", MAX_EXCERPT, true)?;
        let key = (ref_type.clone(),ref_id.clone(),role.clone());
        if let Some(previous)=seen.get(&key) {
            if previous != &(label.clone(),excerpt.clone()) {
                return Err(AppError::Validation("同一证据对象与角色已有不同标签或摘录，请核对证据；仅在确有不同语义时使用不同角色".into()));
            }
            continue;
        }
        seen.insert(key,(label.clone(),excerpt.clone()));
        normalized.push(NovelContinuityEvidenceDraft{ref_type,ref_id,role,label,excerpt});
    }
    if normalized.is_empty() {
        return Err(AppError::Validation("连续性 Finding 必须至少包含一条证据".into()));
    }
    if normalized.len() > MAX_EVIDENCE {
        return Err(AppError::Validation(format!("每个连续性 Finding 最多 {MAX_EVIDENCE} 条证据")));
    }
    Ok(normalized)
}

pub(crate) fn replace_evidence(
    conn: &Connection,
    project_id: &str,
    finding_id: &str,
    drafts: &[NovelContinuityEvidenceDraft],
    now: &str,
) -> AppResult<()> {
    let drafts = normalize_evidence(drafts)?;
    conn.execute(
        "DELETE FROM novel_continuity_finding_evidence
         WHERE finding_id = ?1 AND project_id = ?2",
        params![finding_id, project_id],
    )?;
    for draft in drafts {
        conn.execute(
            "INSERT INTO novel_continuity_finding_evidence
                (id, project_id, finding_id, ref_type, ref_id, role, label, excerpt, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project_id,
                finding_id,
                draft.ref_type,
                draft.ref_id,
                draft.role,
                draft.label,
                draft.excerpt,
                now,
            ],
        )?;
    }
    Ok(())
}

pub(crate) fn append_history(
    conn: &Connection,
    project_id: &str,
    finding_id: &str,
    from_status: &str,
    to_status: &str,
    reason: &str,
    now: &str,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO novel_continuity_finding_history
            (id, project_id, finding_id, from_status, to_status, reason, changed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            uuid::Uuid::new_v4().to_string(),
            project_id,
            finding_id,
            from_status,
            to_status,
            validate_text(reason, "状态原因", MAX_REASON, false)?,
            now
        ],
    )?;
    Ok(())
}

pub(crate) enum UpsertOutcome {
    Created,
    Refreshed,
}

pub(crate) fn upsert_candidate(
    conn: &Connection,
    project_id: &str,
    candidate: &Candidate,
    now: &str,
) -> AppResult<UpsertOutcome> {
    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT id, status FROM novel_continuity_findings
             WHERE project_id = ?1 AND fingerprint = ?2",
            params![project_id, candidate.fingerprint],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((finding_id, status)) = existing {
        let next_status = if status == "stale" {
            "new"
        } else {
            status.as_str()
        };
        conn.execute(
            "UPDATE novel_continuity_findings
             SET rule_id = ?1, rule_version = ?2, rule_title = ?3, source = ?4,
                 severity = ?5, confidence = ?6, title = ?7, explanation = ?8,
                 target_type = ?9, target_id = ?10, target_label = ?11,
                 scope_chapter_id = ?12, scope_scene_id = ?13, status = ?14,
                 last_seen_at = ?15, updated_at = ?15,
                 status_reason = CASE WHEN ?14 = 'new' AND ?16 = 'stale' THEN ?17 ELSE status_reason END
             WHERE id = ?18 AND project_id = ?19",
            params![
                candidate.rule_id,
                candidate.rule_version,
                candidate.rule_title,
                candidate.source,
                candidate.severity,
                candidate.confidence,
                candidate.title,
                candidate.explanation,
                candidate.target_type,
                candidate.target_id,
                candidate.target_label,
                candidate.scope_chapter_id,
                candidate.scope_scene_id,
                next_status,
                now,
                status,
                "重新检出",
                finding_id,
                project_id
            ],
        )?;
        replace_evidence(conn, project_id, &finding_id, &candidate.evidence, now)?;
        if status == "stale" {
            append_history(
                conn,
                project_id,
                &finding_id,
                "stale",
                "new",
                "重新检出",
                now,
            )?;
        }
        return Ok(UpsertOutcome::Refreshed);
    }

    let finding_id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO novel_continuity_findings
            (id, project_id, rule_id, rule_version, rule_title, source, severity, confidence,
             title, explanation, target_type, target_id, target_label, scope_chapter_id,
             scope_scene_id, status, fingerprint, first_seen_at, last_seen_at,
             status_reason, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                 ?15, 'new', ?16, ?17, ?17, ?18, ?17, ?17)",
        params![
            finding_id,
            project_id,
            candidate.rule_id,
            candidate.rule_version,
            candidate.rule_title,
            candidate.source,
            candidate.severity,
            candidate.confidence,
            candidate.title,
            candidate.explanation,
            candidate.target_type,
            candidate.target_id,
            candidate.target_label,
            candidate.scope_chapter_id,
            candidate.scope_scene_id,
            candidate.fingerprint,
            now,
            "规则检出",
        ],
    )?;
    replace_evidence(conn, project_id, &finding_id, &candidate.evidence, now)?;
    append_history(conn, project_id, &finding_id, "", "new", "规则检出", now)?;
    Ok(UpsertOutcome::Created)
}

pub(crate) fn prune_runs(conn: &Connection, project_id: &str) -> AppResult<()> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_continuity_runs WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    if count >= MAX_RUNS {
        let oldest: Option<String> = conn
            .query_row(
                "SELECT id FROM novel_continuity_runs WHERE project_id = ?1
                 ORDER BY started_at, id LIMIT 1",
                params![project_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = oldest {
            conn.execute(
                "DELETE FROM novel_continuity_runs WHERE id = ?1 AND project_id = ?2",
                params![id, project_id],
            )?;
        }
    }
    Ok(())
}

pub(crate) fn read_rules() -> Vec<NovelContinuityRuleInfo> {
    RULE_DEFS
        .iter()
        .map(|rule| NovelContinuityRuleInfo {
            id: rule.id.into(),
            version: rule.version,
            title: rule.title.into(),
            source: rule.source.into(),
            severity: rule.severity.into(),
            confidence: rule.confidence,
            description: rule.description.into(),
        })
        .collect()
}

pub(crate) fn read_runs(conn: &Connection, project_id: &str) -> AppResult<Vec<NovelContinuityRun>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, scope_kind, scope_id, scope_name, rule_ids_json, source,
                status, findings_total, new_count, stale_count, error, started_at, ended_at,
                created_at
         FROM novel_continuity_runs WHERE project_id = ?1
         ORDER BY started_at DESC LIMIT 20",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, String>(7)?,
            row.get::<_, i64>(8)?,
            row.get::<_, i64>(9)?,
            row.get::<_, i64>(10)?,
            row.get::<_, String>(11)?,
            row.get::<_, String>(12)?,
            row.get::<_, String>(13)?,
            row.get::<_, String>(14)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (
            id,
            project_id,
            scope_kind,
            scope_id,
            scope_name,
            rule_ids_json,
            source,
            status,
            findings_total,
            new_count,
            stale_count,
            error,
            started_at,
            ended_at,
            created_at,
        ) = row?;
        out.push(NovelContinuityRun {
            id,
            project_id,
            scope_kind,
            scope_id,
            scope_name,
            rule_ids: serde_json::from_str(&rule_ids_json).unwrap_or_default(),
            source,
            status,
            findings_total,
            new_count,
            stale_count,
            error,
            started_at,
            ended_at,
            created_at,
        });
    }
    Ok(out)
}

pub(crate) fn read_findings(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<NovelContinuityFinding>> {
    finding_reads::read_findings_filtered(conn, project_id, None)
}

pub(crate) fn summary(
    findings: &[NovelContinuityFinding],
    runs: &[NovelContinuityRun],
) -> NovelContinuitySummary {
    let mut summary = NovelContinuitySummary {
        total: findings.len() as i64,
        new_count: 0,
        accepted: 0,
        dismissed: 0,
        fixed: 0,
        stale: 0,
        high: 0,
        medium: 0,
        low: 0,
        last_run_at: String::new(),
        last_run_scope: String::new(),
    };
    for finding in findings {
        match finding.status.as_str() {
            "new" => summary.new_count += 1,
            "accepted" => summary.accepted += 1,
            "dismissed" => summary.dismissed += 1,
            "fixed" => summary.fixed += 1,
            "stale" => summary.stale += 1,
            _ => {}
        }
        match finding.severity.as_str() {
            "high" => summary.high += 1,
            "medium" => summary.medium += 1,
            "low" => summary.low += 1,
            _ => {}
        }
    }
    if let Some(run) = runs.first() {
        summary.last_run_at = run.started_at.clone();
        summary.last_run_scope = run.scope_name.clone();
    }
    summary
}

pub(crate) fn selected_rules(rule_ids: &[String]) -> AppResult<Vec<&'static RuleDef>> {
    if rule_ids.is_empty() {
        return Ok(RULE_DEFS.iter().collect());
    }
    if rule_ids.len() > RULE_DEFS.len() {
        return Err(AppError::Validation("规则数量超过上限".into()));
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for id in rule_ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        if id == AI_RULE_ID {
            return Err(AppError::Validation(
                "AI 建议必须通过 AI 导入接口，不能参与确定性运行".into(),
            ));
        }
        let rule =
            rule_def(id).ok_or_else(|| AppError::Validation(format!("未知连续性规则：{id}")))?;
        out.push(rule);
    }
    if out.is_empty() {
        return Err(AppError::Validation("至少选择一条连续性规则".into()));
    }
    Ok(out)
}
