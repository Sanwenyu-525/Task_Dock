//! UI 与 CLI 共用连接内核心，调用方持有唯一事务。
use super::*;
use crate::agent_access::{Principal, Source};

pub fn ai_import_impl(
    db: &Db,
    project_id: &str,
    candidates: Vec<NovelContinuityAiCandidate>,
) -> AppResult<NovelContinuityRunResult> {
    ai_import_checked_impl(db, project_id, candidates, None)
}
pub fn ai_import_checked_impl(
    db: &Db,
    project_id: &str,
    candidates: Vec<NovelContinuityAiCandidate>,
    expected: Option<i64>,
) -> AppResult<NovelContinuityRunResult> {
    db.with_transaction(|conn| {
        ai_import_in_conn(
            conn,
            project_id,
            candidates,
            expected,
            &Principal::local(Source::Ui),
        )
    })
}
pub fn ai_import_in_conn(
    conn: &Connection,
    project_id: &str,
    candidates: Vec<NovelContinuityAiCandidate>,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<NovelContinuityRunResult> {
    if conn.is_autocommit() {
        return Err(AppError::Validation("AI 建议导入必须在写事务内执行".into()));
    }
    if actor.read_only {
        return Err(AppError::Forbidden("只读主体不能导入连续性建议".into()));
    }
    if candidates.is_empty() {
        return Err(AppError::Validation("至少提供一条 AI 建议".into()));
    }
    if candidates.len() > 20 {
        return Err(AppError::Validation("单次最多导入 20 条 AI 建议".into()));
    }
    let started_at = now_iso();
    ensure_project(conn, project_id, true)?;
    check_continuity_expected(conn, project_id, expected)?;
    let data = load_data(conn, project_id)?;
    let mut normalized: Vec<Candidate> = candidates
        .iter()
        .map(|candidate| {
            let mut row = ai_candidate_to_candidate(&data, candidate)?;
            row.fingerprint = fingerprint(AI_RULE_ID, &row.target_type, &row.target_id, &row.title);
            Ok(row)
        })
        .collect::<AppResult<Vec<_>>>()?;
    // 同一指纹沿用原逐条写入的最后一项，容量与结果按唯一 Finding 计算。
    let mut seen = HashSet::new();
    normalized.reverse();
    normalized.retain(|candidate| seen.insert(candidate.fingerprint.clone()));
    normalized.reverse();
    let existing_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_continuity_findings WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let existing_set: HashSet<String> = conn
        .prepare("SELECT fingerprint FROM novel_continuity_findings WHERE project_id = ?1")?
        .query_map(params![project_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .collect();
    let new_count = normalized
        .iter()
        .filter(|candidate| !existing_set.contains(&candidate.fingerprint))
        .count() as i64;
    if existing_count + new_count > MAX_FINDINGS {
        return Err(AppError::Validation(format!(
            "每个项目最多保留 {MAX_FINDINGS} 条连续性 Finding"
        )));
    }
    let run_id = uuid::Uuid::new_v4().to_string();
    let mut created_count = 0i64;
    let mut refreshed_count = 0i64;
    for candidate in &normalized {
        match upsert_versioned_candidate(conn, project_id, candidate, &started_at, actor)? {
            UpsertOutcome::Created => created_count += 1,
            UpsertOutcome::Refreshed => refreshed_count += 1,
        }
    }
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_continuity_findings WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let ended_at = now_iso();
    prune_runs(conn, project_id)?;
    conn.execute(
        "INSERT INTO novel_continuity_runs
            (id, project_id, scope_kind, scope_id, scope_name, rule_ids_json, source,
             status, findings_total, new_count, stale_count, error, started_at, ended_at,
             created_at)
         VALUES (?1, ?2, 'book', NULL, '全书', ?3, 'ai_suggestion', 'completed',
                 ?4, ?5, 0, '', ?6, ?7, ?6)",
        params![
            run_id,
            project_id,
            serde_json::to_string(&[AI_RULE_ID]).unwrap_or_else(|_| "[]".into()),
            total,
            created_count,
            started_at,
            ended_at,
        ],
    )?;
    let run = NovelContinuityRun {
        id: run_id,
        project_id: project_id.to_string(),
        scope_kind: "book".into(),
        scope_id: None,
        scope_name: "全书".into(),
        rule_ids: vec![AI_RULE_ID.into()],
        source: "ai_suggestion".into(),
        status: "completed".into(),
        findings_total: total,
        new_count: created_count,
        stale_count: 0,
        error: String::new(),
        started_at: started_at.clone(),
        ended_at,
        created_at: started_at,
    };
    let matched = normalized
        .iter()
        .map(|row| row.fingerprint.clone())
        .collect();
    observations::record_check_observations(
        conn, project_id, &run, &matched, &matched, &data, actor,
    )?;
    touch_continuity(conn, project_id, actor)?;
    Ok(NovelContinuityRunResult {
        run,
        created_count,
        refreshed_count,
        stale_count: 0,
    })
}
