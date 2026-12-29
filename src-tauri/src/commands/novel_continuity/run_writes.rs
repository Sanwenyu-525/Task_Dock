//! UI 与 CLI 共用连接内核心，调用方持有唯一事务。
use super::*;
use crate::agent_access::{Principal, Source};

pub fn continuity_run_impl(
    db: &Db,
    project_id: &str,
    scope_kind: &str,
    scope_id: Option<&str>,
    rule_ids: Vec<String>,
) -> AppResult<NovelContinuityRunResult> {
    continuity_run_checked_impl(db, project_id, scope_kind, scope_id, rule_ids, None)
}
pub fn continuity_run_checked_impl(
    db: &Db,
    project_id: &str,
    scope_kind: &str,
    scope_id: Option<&str>,
    rule_ids: Vec<String>,
    expected: Option<i64>,
) -> AppResult<NovelContinuityRunResult> {
    db.with_transaction(|conn| {
        continuity_run_in_conn(
            conn,
            project_id,
            scope_kind,
            scope_id,
            rule_ids,
            expected,
            &Principal::local(Source::Ui),
        )
    })
}
pub fn continuity_run_in_conn(
    conn: &Connection,
    project_id: &str,
    scope_kind: &str,
    scope_id: Option<&str>,
    rule_ids: Vec<String>,
    expected: Option<i64>,
    actor: &Principal,
) -> AppResult<NovelContinuityRunResult> {
    if conn.is_autocommit() {
        return Err(AppError::Validation("连续性检查必须在写事务内执行".into()));
    }
    if actor.read_only {
        return Err(AppError::Forbidden("只读主体不能运行连续性检查".into()));
    }
    let scope_kind = validate_enum(scope_kind, "检查范围", CONTINUITY_SCOPES)?;
    let scope_id = normalize_optional_id(scope_id.map(|value| value.to_string()));
    if scope_kind == "book" && scope_id.is_some() {
        return Err(AppError::Validation(
            "全书检查不接受 scopeId；请清空范围 ID 或改为章节/场景检查".into(),
        ));
    }
    let selected = selected_rules(&rule_ids)?;
    let started_at = now_iso();
    ensure_project(conn, project_id, true)?;
    check_continuity_expected(conn, project_id, expected)?;
    let data = load_data(conn, project_id)?;
    let scope_name = scope_name(&data, &scope_kind, scope_id.as_deref())?;
    let candidates = build_candidates(&data, &selected);
    let mut scoped: Vec<Candidate> = candidates
        .into_iter()
        .filter(|candidate| {
            rule_scope_matches(
                &data, &scope_kind, scope_id.as_deref(), &candidate.rule_id, &candidate.target_id,
                candidate.scope_chapter_id.as_deref(), candidate.scope_scene_id.as_deref(),
                candidate.evidence.iter().filter(|e| e.ref_type=="timeline_event").map(|e| e.ref_id.as_str()),
            )
        })
        .collect();
    scoped.sort_by(|left, right| left.fingerprint.cmp(&right.fingerprint));
    scoped.dedup_by(|left, right| left.fingerprint == right.fingerprint);

    let existing_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_continuity_findings WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let existing_match_count = conn
        .prepare("SELECT fingerprint FROM novel_continuity_findings WHERE project_id = ?1")?
        .query_map(params![project_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let existing_set: HashSet<String> = existing_match_count.into_iter().collect();
    let new_candidates = scoped
        .iter()
        .filter(|candidate| !existing_set.contains(&candidate.fingerprint))
        .count() as i64;
    if existing_count + new_candidates > MAX_FINDINGS {
        return Err(AppError::Validation(format!(
            "每个项目最多保留 {MAX_FINDINGS} 条连续性 Finding，请先清理低价值结果"
        )));
    }

    let run_id = uuid::Uuid::new_v4().to_string();
    let mut created_count = 0i64;
    let mut refreshed_count = 0i64;
    let mut matched = HashSet::new();
    for candidate in &scoped {
        match upsert_versioned_candidate(conn, project_id, candidate, &started_at, actor)? {
            UpsertOutcome::Created => created_count += 1,
            UpsertOutcome::Refreshed => refreshed_count += 1,
        }
        matched.insert(candidate.fingerprint.clone());
    }

    let mut stale_count = 0i64;
    let mut versioned = matched.clone();
    let mut event_refs: HashMap<String,Vec<String>> = HashMap::new();
    {
        let mut stmt=conn.prepare("SELECT finding_id,ref_id FROM novel_continuity_finding_evidence
            WHERE project_id=?1 AND ref_type='timeline_event'")?;
        let rows=stmt.query_map([project_id], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?)))?;
        for row in rows {
            let (finding_id,event_id)=row?;
            event_refs.entry(finding_id).or_default().push(event_id);
        }
    }
    let mut stmt = conn.prepare(
        "SELECT id, status, fingerprint, rule_id, scope_chapter_id, scope_scene_id,target_id
         FROM novel_continuity_findings WHERE project_id = ?1",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, Option<String>>(5)?,
            row.get::<_, String>(6)?,
        ))
    })?;
    let selected_rule_ids: HashSet<&str> = selected.iter().map(|rule| rule.id).collect();
    let mut stale_targets = Vec::new();
    for row in rows {
        let (id, status, fp, rule_id, chapter_id, scene_id,target_id) = row?;
        if matched.contains(&fp)
            || !selected_rule_ids.contains(rule_id.as_str())
            || !matches!(status.as_str(), "new" | "accepted")
            || !rule_scope_matches(
                &data, &scope_kind, scope_id.as_deref(), &rule_id, &target_id,
                chapter_id.as_deref(), scene_id.as_deref(),
                event_refs.get(&id).into_iter().flatten().map(String::as_str),
            )
        {
            continue;
        }
        stale_targets.push((id, status, fp));
    }
    for (finding_id, old_status, fingerprint) in stale_targets {
        let before = finding_updated_at(conn, project_id, &finding_id)?;
        conn.execute(
            "UPDATE novel_continuity_findings
             SET status = 'stale', status_reason = ?1, updated_at = ?2
             WHERE id = ?3 AND project_id = ?4",
            params![
                "本轮检查未再检出，需重新核实",
                started_at,
                finding_id,
                project_id
            ],
        )?;
        append_history(
            conn,
            project_id,
            &finding_id,
            &old_status,
            "stale",
            "本轮检查未再检出，需重新核实",
            &started_at,
        )?;
        note_finding_write(conn, &finding_id, &before, &started_at, None, actor)?;
        versioned.insert(fingerprint);
        stale_count += 1;
    }

    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM novel_continuity_findings WHERE project_id = ?1",
        params![project_id],
        |row| row.get(0),
    )?;
    let ended_at = now_iso();
    let selected_ids: Vec<String> = selected.iter().map(|rule| rule.id.to_string()).collect();
    let source = rule_source_label(&selected);
    prune_runs(conn, project_id)?;
    conn.execute(
        "INSERT INTO novel_continuity_runs
            (id, project_id, scope_kind, scope_id, scope_name, rule_ids_json, source,
             status, findings_total, new_count, stale_count, error, started_at, ended_at,
             created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'completed', ?8, ?9, ?10, '', ?11, ?12, ?11)",
        params![
            run_id,
            project_id,
            scope_kind,
            scope_id,
            scope_name,
            serde_json::to_string(&selected_ids).unwrap_or_else(|_| "[]".into()),
            source,
            total,
            created_count,
            stale_count,
            started_at,
            ended_at,
        ],
    )?;
    let run = NovelContinuityRun {
        id: run_id,
        project_id: project_id.to_string(),
        scope_kind,
        scope_id,
        scope_name,
        rule_ids: selected_ids,
        source: source.into(),
        status: "completed".into(),
        findings_total: total,
        new_count: created_count,
        stale_count,
        error: String::new(),
        started_at: started_at.clone(),
        ended_at,
        created_at: started_at,
    };
    observations::record_check_observations(
        conn, project_id, &run, &matched, &versioned, &data, actor,
    )?;
    touch_continuity(conn, project_id, actor)?;
    Ok(NovelContinuityRunResult {
        run,
        created_count,
        refreshed_count,
        stale_count,
    })
}
