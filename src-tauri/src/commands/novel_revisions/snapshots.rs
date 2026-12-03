//! 小说快照查询，IPC 与 CLI 共用连接内核心。
use super::*;

pub fn review_snapshot_impl(db: &Db, project_id: &str) -> AppResult<NovelReviewSnapshot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = review_snapshot_in_conn(&tx, project_id)?;
        tx.commit()?;
        Ok(result)
    })
}

pub fn review_snapshot_in_conn(
    conn: &Connection,
    project_id: &str,
) -> AppResult<NovelReviewSnapshot> {
    review_snapshot_filtered_in_conn(conn, project_id, None, None, true)
}
pub fn review_snapshot_filtered_in_conn(
    conn: &Connection,
    project_id: &str,
    round_filter: Option<&str>,
    issue_filter: Option<&str>,
    locations: bool,
) -> AppResult<NovelReviewSnapshot> {
    ensure_novel_project(conn, project_id, false)?;
    let (chapters, chapter_volumes) = {
        let mut stmt =
            conn.prepare("SELECT id, title, volume_id FROM novel_chapters WHERE project_id = ?1")?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?;
        let mut map = HashMap::new();
        let mut chapter_volumes = HashMap::new();
        for row in rows {
            let (id, title, volume) = row?;
            chapter_volumes.insert(id.clone(), volume);
            map.insert(id, title);
        }
        (map, chapter_volumes)
    };
    let scenes = {
        let mut stmt = conn.prepare(
            "SELECT s.id, s.chapter_id, s.title FROM novel_scene_plans s
             WHERE s.project_id = ?1",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        let mut map: HashMap<String, (String, String)> = HashMap::new();
        for row in rows {
            let (id, chapter, title) = row?;
            map.insert(id, (chapter, title));
        }
        map
    };
    let volumes = {
        let mut stmt = conn.prepare("SELECT id, title FROM novel_volumes WHERE project_id = ?1")?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut map = HashMap::new();
        for row in rows {
            let (id, title) = row?;
            map.insert(id, title);
        }
        map
    };
    let revision_map = {
        let mut stmt = conn.prepare(
            "SELECT id, chapter_id, revision_no, content_sha256
             FROM novel_manuscript_revisions WHERE project_id = ?1",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ),
            ))
        })?;
        let mut map = HashMap::new();
        for row in rows {
            let (id, value) = row?;
            map.insert(id, value);
        }
        map
    };
    let mut rounds = read_rounds(
        conn,
        project_id,
        &chapters,
        &scenes,
        &volumes,
        round_filter,
        issue_filter,
    )?;
    let mut issues = read_issues(conn, project_id, round_filter, issue_filter)?;
    let round_scopes: HashMap<_, _> = rounds
        .iter()
        .map(|round| (round.id.as_str(), round))
        .collect();

    let issue_chapters: HashSet<String> = issues
        .iter()
        .filter(|issue| issue.revision_id.is_some())
        .filter_map(|issue| issue.chapter_id.clone())
        .collect();
    let mut current_hash_by_chapter = HashMap::new();
    for chapter_id in issue_chapters.into_iter().filter(|_| locations) {
        if !chapters.contains_key(&chapter_id) {
            continue;
        }
        let content: Option<String> = conn
            .query_row(
                "SELECT content FROM novel_chapters WHERE id = ?1 AND project_id = ?2",
                params![chapter_id, project_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(content) = content {
            current_hash_by_chapter.insert(chapter_id, content_hash(&content));
        }
    }

    let snapshot_scene_titles: HashMap<String, String> = scenes
        .iter()
        .map(|(id, (_, title))| (id.clone(), title.clone()))
        .collect();
    for issue in &mut issues {
        issue.chapter_title = issue
            .chapter_id
            .as_deref()
            .and_then(|id| chapters.get(id).cloned())
            .unwrap_or_default();
        issue.scene_title = issue
            .scene_id
            .as_deref()
            .and_then(|id| snapshot_scene_titles.get(id).cloned())
            .unwrap_or_default();
        issue.revision_no = issue
            .revision_id
            .as_deref()
            .and_then(|id| revision_map.get(id).map(|(_, no, _)| *no));
        issue.location_state = if round_scopes
            .get(issue.round_id.as_str())
            .is_some_and(|round| issue_in_round_scope(round, issue, &chapter_volumes))
        {
            issue_location_state(issue, &scenes, &current_hash_by_chapter, &revision_map)
        } else {
            "stale".into()
        };
    }

    let history = read_issue_history(conn, project_id, round_filter, issue_filter)?;
    let mut summary = NovelReviewSummary {
        rounds: rounds.len() as i64,
        active_rounds: rounds.iter().filter(|r| r.status == "active").count() as i64,
        issues: issues.len() as i64,
        ..Default::default()
    };
    for issue in &issues {
        match issue.status.as_str() {
            "fixed" => summary.fixed += 1,
            "wont_fix" | "false_positive" => {}
            _ => summary.unresolved += 1,
        }
        if matches!(issue.severity.as_str(), "high" | "critical") {
            summary.high += 1;
        }
        if issue.location_state == "stale" {
            summary.stale += 1;
        }
    }
    for round in &mut rounds {
        let round_issues: Vec<&NovelReviewIssue> = issues
            .iter()
            .filter(|issue| issue.round_id == round.id)
            .collect();
        round.issue_count = round_issues.len() as i64;
        round.unresolved_count = round_issues
            .iter()
            .filter(|issue| {
                !matches!(
                    issue.status.as_str(),
                    "fixed" | "wont_fix" | "false_positive"
                )
            })
            .count() as i64;
        round.fixed_count = round_issues
            .iter()
            .filter(|issue| issue.status == "fixed")
            .count() as i64;
        round.high_count = round_issues
            .iter()
            .filter(|issue| matches!(issue.severity.as_str(), "high" | "critical"))
            .count() as i64;
    }
    Ok(NovelReviewSnapshot {
        rounds,
        issues,
        history,
        summary,
    })
}
