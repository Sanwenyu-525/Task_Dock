use super::*;
use crate::agent_access::Principal;

/// 与检查运行、Finding 投影、版本和 Operation 共用调用方的真实写事务。
pub(in super::super) fn record_check_observations(
    conn: &Connection,
    project: &str,
    run: &NovelContinuityRun,
    matched: &HashSet<String>,
    versioned: &HashSet<String>,
    data: &ContinuityData,
    actor: &Principal,
) -> AppResult<()> {
    if conn.is_autocommit() || run.status != "completed" {
        return Err(AppError::Validation(
            "只有事务内已完成检查可以产生连续性观察".into(),
        ));
    }
    ensure_project(conn, project, true)?;
    if actor.read_only || run.project_id != project {
        return Err(AppError::Forbidden("当前主体或检查项目不能写入观察".into()));
    }
    let coverage = if run.source == "ai_suggestion" {
        "ai_suggestion"
    } else {
        "structured_rules"
    };
    let rules = run
        .rule_ids
        .iter()
        .map(|id| {
            let version = if coverage == "ai_suggestion" && id == AI_RULE_ID {
                AI_RULE_VERSION
            } else {
                rule_def(id).map(|rule| rule.version).unwrap_or(0)
            };
            if version == 0 {
                return Err(AppError::Validation("观察不能声明未运行的规则".into()));
            }
            Ok(ContinuityObservationRule {
                id: id.clone(),
                version,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    if rules.is_empty() {
        return Err(AppError::Validation("观察必须关联实际运行的规则".into()));
    }
    let findings = super::super::finding_reads::read_findings_filtered(conn, project, None)?
        .into_iter()
        .filter(|row| {
            row.scope_valid && data.target_exists(&row.target_type, &row.target_id)
                && rules.iter().any(|rule| rule.covers_evidence(&row.rule_id, row.rule_version, !matched.contains(&row.fingerprint)))
                && rule_scope_matches(data,&run.scope_kind,run.scope_id.as_deref(),&row.rule_id,&row.target_id,
                    row.scope_chapter_id.as_deref(),row.scope_scene_id.as_deref(),
                    row.evidence.iter().filter(|e| e.ref_type=="timeline_event").map(|e|e.ref_id.as_str()))
                // 未出现在 AI 导入载荷中的 Finding 不代表已经检查过。
                && (coverage != "ai_suggestion" || matched.contains(&row.fingerprint))
        })
        .collect::<Vec<_>>();
    let chapter_ids =
        baseline::observed_chapters(data, &run.scope_kind, run.scope_id.as_deref(), &findings);
    let baseline = ContinuityObservationBaseline {
        version: 1,
        scope_kind: run.scope_kind.clone(),
        scope_id: run.scope_id.clone(),
        coverage: coverage.into(),
        structure_sha256: baseline::structure_hash(data, &rules)?,
        rules,
        chapters: baseline::chapter_baselines(conn, project, &chapter_ids)?,
    };
    let baseline_id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO novel_continuity_check_baselines
         (id,project_id,run_id,coverage,baseline_json,created_by,created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![
            baseline_id,
            project,
            run.id,
            coverage,
            serde_json::to_string(&baseline)?,
            actor.label(),
            run.ended_at
        ],
    )?;
    for finding in findings {
        let outcome = if matched.contains(&finding.fingerprint) {
            "matched"
        } else {
            "not_matched"
        };
        let repeated =
            outcome == "matched" && matches!(finding.status.as_str(), "fixed" | "dismissed");
        // 终态或既有 stale 的未命中也产生新观察；摘要变化需让旧版本确认失效。
        if !versioned.contains(&finding.fingerprint) {
            note_finding_write(
                conn,
                &finding.id,
                &finding.updated_at,
                &finding.updated_at,
                None,
                actor,
            )?;
        }
        let sequence: i64 = conn.query_row(
            "SELECT COALESCE(MAX(sequence),0)+1 FROM novel_continuity_observations
             WHERE project_id=?1 AND finding_id=?2",
            params![project, finding.id],
            |row| row.get(0),
        )?;
        let revision = crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.continuity_finding",
            &finding.id,
            &finding.updated_at,
        )?
        .revision;
        conn.execute(
            "INSERT INTO novel_continuity_observations
             (id,project_id,finding_id,finding_revision,run_id,baseline_id,sequence,outcome,
              repeated_after_resolution,snapshot_json,created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            params![
                uuid::Uuid::new_v4().to_string(),
                project,
                finding.id,
                revision,
                run.id,
                baseline_id,
                sequence,
                outcome,
                repeated,
                serde_json::to_string(&ContinuityObservationFinding::from(&finding))?,
                run.ended_at
            ],
        )?;
    }
    Ok(())
}
