use super::*;

struct StoredObservation {
    id: String,
    project_id: String,
    finding_id: String,
    finding_revision: i64,
    run_id: String,
    baseline_id: String,
    sequence: i64,
    outcome: String,
    repeated: bool,
    snapshot: String,
    baseline: String,
    created_by: String,
    created_at: String,
    finding_available: bool,
    run_available: bool,
    run_scope_name: Option<String>,
}

pub fn read_continuity_observation_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<NovelContinuityObservation> {
    ensure_project(conn, project, false)?;
    let stored = conn.query_row(
        "SELECT o.id,o.project_id,o.finding_id,o.finding_revision,o.run_id,o.baseline_id,
         o.sequence,o.outcome,o.repeated_after_resolution,o.snapshot_json,b.baseline_json,
         b.created_by,o.created_at,
         EXISTS(SELECT 1 FROM novel_continuity_findings f WHERE f.project_id=o.project_id AND f.id=o.finding_id),
         r.id IS NOT NULL,
         CASE WHEN b.run_id=o.run_id AND r.scope_kind=json_extract(b.baseline_json,'$.scopeKind')
                   AND r.scope_id IS json_extract(b.baseline_json,'$.scopeId')
              THEN NULLIF(TRIM(r.scope_name),'') END
         FROM novel_continuity_observations o JOIN novel_continuity_check_baselines b
         ON b.id=o.baseline_id AND b.project_id=o.project_id
         LEFT JOIN novel_continuity_runs r ON r.project_id=o.project_id AND r.id=o.run_id
         WHERE o.project_id=?1 AND o.id=?2",
        params![project, id], |row| Ok(StoredObservation {
            id: row.get(0)?, project_id: row.get(1)?, finding_id: row.get(2)?, finding_revision: row.get(3)?,
            run_id: row.get(4)?, baseline_id: row.get(5)?, sequence: row.get(6)?, outcome: row.get(7)?,
            repeated: row.get(8)?, snapshot: row.get(9)?, baseline: row.get(10)?,
            created_by: row.get(11)?, created_at: row.get(12)?, finding_available: row.get(13)?,
            run_available: row.get(14)?, run_scope_name: row.get(15)?,
        }),
    ).optional()?.ok_or_else(|| AppError::NotFound("连续性观察不存在或不属于当前项目".into()))?;
    let snapshot: ContinuityObservationFinding = serde_json::from_str(&stored.snapshot)
        .map_err(|_| AppError::Validation("连续性观察证据损坏".into()))?;
    let baseline: ContinuityObservationBaseline = serde_json::from_str(&stored.baseline)
        .map_err(|_| AppError::Validation("连续性观察基线损坏".into()))?;
    if snapshot.id != stored.finding_id
        || baseline.version != 1
        || !matches!(
            baseline.coverage.as_str(),
            "structured_rules" | "ai_suggestion"
        )
        || (stored.outcome == "not_matched" && baseline.coverage != "structured_rules")
        || !baseline
            .rules
            .iter()
            .any(|rule| rule.covers_evidence(&snapshot.rule_id, snapshot.rule_version, stored.outcome == "not_matched"))
    {
        return Err(AppError::Validation("连续性观察来源身份不一致".into()));
    }
    Ok(NovelContinuityObservation {
        id: stored.id,
        project_id: stored.project_id,
        finding_id: stored.finding_id,
        finding_revision: stored.finding_revision,
        run_id: stored.run_id,
        baseline_id: stored.baseline_id,
        sequence: stored.sequence,
        outcome: stored.outcome,
        repeated_after_resolution: stored.repeated,
        finding_available: stored.finding_available,
        run_available: stored.run_available,
        run_scope_name: stored.run_scope_name,
        snapshot,
        baseline,
        created_by: stored.created_by,
        created_at: stored.created_at,
    })
}

/// 调用方持有读取快照；即使 Finding 已删除，仍可按原弱 ID 分页读取历史。
pub fn list_continuity_observations_in_conn(
    conn: &Connection,
    project: &str,
    finding: &str,
    limit: u32,
    offset: u32,
) -> AppResult<NovelContinuityObservationPage> {
    ensure_project(conn, project, false)?;
    let limit = limit.clamp(1, 100);
    let total: u64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_continuity_observations WHERE project_id=?1 AND finding_id=?2",
        params![project, finding],
        |row| row.get(0),
    )?;
    let ids = conn
        .prepare(
            "SELECT id FROM novel_continuity_observations WHERE project_id=?1 AND finding_id=?2
         ORDER BY sequence DESC LIMIT ?3 OFFSET ?4",
        )?
        .query_map(params![project, finding, limit, offset], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let items = ids
        .iter()
        .map(|id| read_continuity_observation_in_conn(conn, project, id))
        .collect::<AppResult<Vec<_>>>()?;
    let has_more = u64::from(offset) + (items.len() as u64) < total;
    Ok(NovelContinuityObservationPage {
        items,
        limit,
        offset,
        total,
        has_more,
    })
}

/// 必须与审校写入共用外层事务，不能先验完再让其他写入改变复核基线。
pub fn require_current_continuity_observation_in_conn(
    conn: &Connection,
    project: &str,
    id: &str,
    finding_id: &str,
    expected_outcome: &str,
) -> AppResult<NovelContinuityObservation> {
    if conn.is_autocommit() {
        return Err(AppError::Validation(
            "连续性复核校验必须在事务内执行".into(),
        ));
    }
    ensure_project(conn, project, true)?;
    let row = read_continuity_observation_in_conn(conn, project, id)?;
    let latest: i64 = conn.query_row(
        "SELECT MAX(sequence) FROM novel_continuity_observations WHERE project_id=?1 AND finding_id=?2",
        params![project, row.finding_id], |r| r.get(0),
    )?;
    if row.finding_id != finding_id
        || !row.finding_available
        || row.sequence != latest
        || row.outcome != expected_outcome
        || (expected_outcome == "not_matched" && row.baseline.coverage != "structured_rules")
    {
        return Err(AppError::Conflict(
            "观察对象、结果或最新检查已变化，请重新检查后复核".into(),
        ));
    }
    let data = load_data(conn, project)?;
    let current = read_versioned_finding(conn, project, finding_id)?;
    if current.finding.fingerprint != row.snapshot.fingerprint
        || current.finding.rule_id != row.snapshot.rule_id
        || current.finding.rule_version != row.snapshot.rule_version
        || !data.target_exists(&row.snapshot.target_type, &row.snapshot.target_id)
        || !current.finding.scope_valid
    {
        return Err(AppError::Conflict(
            "原发现或检查目标已失效，不能用于复核".into(),
        ));
    }
    baseline::require_current_baseline(conn, project, &row.baseline, &data)?;
    Ok(row)
}

pub(in super::super) fn latest_observation_summaries(
    conn: &Connection,
    project: &str,
    finding_id: Option<&str>,
) -> AppResult<HashMap<String, NovelContinuityObservationSummary>> {
    let mut stmt = conn.prepare(
        "SELECT o.finding_id,o.id,o.run_id,o.sequence,o.outcome,b.coverage,
         o.repeated_after_resolution,o.created_at FROM novel_continuity_findings f
         JOIN novel_continuity_observations o ON o.id=(SELECT latest.id
           FROM novel_continuity_observations latest WHERE latest.project_id=f.project_id
           AND latest.finding_id=f.id ORDER BY latest.sequence DESC LIMIT 1)
         JOIN novel_continuity_check_baselines b ON b.id=o.baseline_id AND b.project_id=o.project_id
         WHERE f.project_id=?1 AND (?2 IS NULL OR f.id=?2)",
    )?;
    let rows = stmt.query_map(params![project, finding_id], |row| {
        Ok((
            row.get(0)?,
            NovelContinuityObservationSummary {
                id: row.get(1)?,
                run_id: row.get(2)?,
                sequence: row.get(3)?,
                outcome: row.get(4)?,
                coverage: row.get(5)?,
                repeated_after_resolution: row.get(6)?,
                created_at: row.get(7)?,
            },
        ))
    })?;
    Ok(rows.collect::<rusqlite::Result<HashMap<_, _>>>()?)
}
