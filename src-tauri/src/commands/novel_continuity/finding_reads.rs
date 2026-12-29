//! 一致快照与定向 Finding 读取；不读取章节正文。
use super::*;
use crate::agent_access::domains::revision::read_revision_snapshot;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VersionedContinuityFinding {
    #[serde(flatten)]
    pub finding: NovelContinuityFinding,
    pub revision: i64,
    pub latest_observation: Option<NovelContinuityObservationSummary>,
}
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VersionedContinuitySnapshot {
    pub revision: i64,
    pub findings: Vec<VersionedContinuityFinding>,
    pub runs: Vec<NovelContinuityRun>,
    pub summary: NovelContinuitySummary,
    pub rules: Vec<NovelContinuityRuleInfo>,
}
fn versioned(
    conn: &Connection,
    finding: NovelContinuityFinding,
    latest_observation: Option<NovelContinuityObservationSummary>,
) -> AppResult<VersionedContinuityFinding> {
    let revision = read_revision_snapshot(
        conn,
        "novel.continuity_finding",
        &finding.id,
        &finding.updated_at,
    )?
    .revision;
    Ok(VersionedContinuityFinding {
        finding,
        revision,
        latest_observation,
    })
}
pub fn read_versioned_finding(
    conn: &Connection,
    project: &str,
    id: &str,
) -> AppResult<VersionedContinuityFinding> {
    ensure_project(conn, project, false)?;
    let finding = read_findings_filtered(conn, project, Some(id))?
        .into_iter()
        .next()
        .ok_or_else(|| AppError::NotFound("连续性 Finding 不存在".into()))?;
    let mut latest = observations::latest_observation_summaries(conn, project, Some(id))?;
    versioned(conn, finding, latest.remove(id))
}
pub fn continuity_versioned_snapshot_in_conn(
    conn: &Connection,
    project: &str,
) -> AppResult<VersionedContinuitySnapshot> {
    ensure_project(conn, project, false)?;
    let findings = read_findings_filtered(conn, project, None)?;
    let runs = read_runs(conn, project)?;
    let summary = summary(&findings, &runs);
    let mut latest = observations::latest_observation_summaries(conn, project, None)?;
    let findings = findings
        .into_iter()
        .map(|finding| {
            let observation = latest.remove(&finding.id);
            versioned(conn, finding, observation)
        })
        .collect::<AppResult<Vec<_>>>()?;
    Ok(VersionedContinuitySnapshot {
        revision: continuity_revision_in_conn(conn, project)?,
        findings,
        runs,
        summary,
        rules: read_rules(),
    })
}
pub fn continuity_versioned_snapshot_impl(
    db: &Db,
    project: &str,
) -> AppResult<VersionedContinuitySnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let value = continuity_versioned_snapshot_in_conn(&tx, project)?;
        tx.commit()?;
        Ok(value)
    })
}

pub(super) fn read_findings_filtered(
    conn: &Connection,
    project_id: &str,
    filter: Option<&str>,
) -> AppResult<Vec<NovelContinuityFinding>> {
    let mut evidence_by_finding: HashMap<String, Vec<NovelContinuityEvidence>> = HashMap::new();
    // 同一 Finding 的证据在同一事务写入、时间戳相同，id 是随机 UUID；
    // 用 rowid 按写入顺序定序，保证证据列表稳定。
    let mut stmt = conn.prepare(
        "SELECT id, project_id, finding_id, ref_type, ref_id, role, label, excerpt, created_at
         FROM novel_continuity_finding_evidence WHERE project_id = ?1 AND (?2 IS NULL OR finding_id=?2)
         ORDER BY created_at, rowid",
    )?;
    let rows = stmt.query_map(params![project_id, filter], |row| {
        Ok(NovelContinuityEvidence {
            id: row.get(0)?,
            project_id: row.get(1)?,
            finding_id: row.get(2)?,
            ref_type: row.get(3)?,
            ref_id: row.get(4)?,
            role: row.get(5)?,
            label: row.get(6)?,
            excerpt: row.get(7)?,
            created_at: row.get(8)?,
        })
    })?;
    for row in rows {
        let item = row?;
        evidence_by_finding
            .entry(item.finding_id.clone())
            .or_default()
            .push(item);
    }

    let mut history_by_finding: HashMap<String, Vec<NovelContinuityHistoryEntry>> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT id, project_id, finding_id, from_status, to_status, reason, changed_at
         FROM novel_continuity_finding_history WHERE project_id = ?1 AND (?2 IS NULL OR finding_id=?2)
         ORDER BY changed_at, rowid",
    )?;
    let rows = stmt.query_map(params![project_id, filter], |row| {
        Ok(NovelContinuityHistoryEntry {
            id: row.get(0)?,
            project_id: row.get(1)?,
            finding_id: row.get(2)?,
            from_status: row.get(3)?,
            to_status: row.get(4)?,
            reason: row.get(5)?,
            changed_at: row.get(6)?,
        })
    })?;
    for row in rows {
        let item = row?;
        history_by_finding
            .entry(item.finding_id.clone())
            .or_default()
            .push(item);
    }

    let mut stmt = conn.prepare(
        "SELECT f.id, f.project_id, f.rule_id, f.rule_version, f.rule_title, f.source,
                f.severity, f.confidence, f.title, f.explanation, f.target_type,
                f.target_id, f.target_label, f.scope_chapter_id, f.scope_scene_id,
                COALESCE(c.title, '') AS scope_chapter_title,
                COALESCE(s.title, '') AS scope_scene_title,
                f.status, f.fingerprint, f.first_seen_at, f.last_seen_at,
                f.status_reason, f.created_at, f.updated_at,
                ((f.scope_chapter_id IS NULL OR EXISTS(
                    SELECT 1 FROM novel_active_chapters a WHERE a.project_id=f.project_id AND a.id=f.scope_chapter_id
                 )) AND (f.scope_scene_id IS NULL OR (s.id IS NOT NULL AND EXISTS(
                    SELECT 1 FROM novel_active_chapters a WHERE a.project_id=f.project_id AND a.id=s.chapter_id
                 ) AND (f.scope_chapter_id IS NULL OR s.chapter_id=f.scope_chapter_id))))
         FROM novel_continuity_findings f
         LEFT JOIN novel_chapters c ON c.id = f.scope_chapter_id AND c.project_id=f.project_id
         LEFT JOIN novel_scene_plans s ON s.id = f.scope_scene_id AND s.project_id=f.project_id
         WHERE f.project_id = ?1 AND (?2 IS NULL OR f.id=?2)
         ORDER BY CASE f.status
             WHEN 'new' THEN 0 WHEN 'accepted' THEN 1 WHEN 'stale' THEN 2
             WHEN 'fixed' THEN 3 ELSE 4 END,
             CASE f.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
             f.updated_at DESC",
    )?;
    let rows = stmt.query_map(params![project_id, filter], |row| {
        let id: String = row.get(0)?;
        Ok(NovelContinuityFinding {
            id: id.clone(),
            project_id: row.get(1)?,
            rule_id: row.get(2)?,
            rule_version: row.get(3)?,
            rule_title: row.get(4)?,
            source: row.get(5)?,
            severity: row.get(6)?,
            confidence: row.get(7)?,
            title: row.get(8)?,
            explanation: row.get(9)?,
            target_type: row.get(10)?,
            target_id: row.get(11)?,
            target_label: row.get(12)?,
            scope_chapter_id: row.get(13)?,
            scope_scene_id: row.get(14)?,
            scope_chapter_title: row.get(15)?,
            scope_scene_title: row.get(16)?,
            scope_valid: row.get(24)?,
            status: row.get(17)?,
            fingerprint: row.get(18)?,
            first_seen_at: row.get(19)?,
            last_seen_at: row.get(20)?,
            status_reason: row.get(21)?,
            created_at: row.get(22)?,
            updated_at: row.get(23)?,
            evidence: evidence_by_finding.remove(&id).unwrap_or_default(),
            history: history_by_finding.remove(&id).unwrap_or_default(),
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}
