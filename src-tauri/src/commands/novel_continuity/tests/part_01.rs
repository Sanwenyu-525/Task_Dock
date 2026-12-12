//! 小说连续性检查测试：规则命中、状态迁移、AI 导入与快照。分片 01/02。

use super::*;

#[test]
fn migration_creates_continuity_tables_and_rule_metadata() {
    let db = memdb();
    let project = novel_project(&db, "连续性迁移");
    db.with_conn(|conn| {
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        assert!(version >= 112);
        for table in [
            "novel_continuity_runs",
            "novel_continuity_findings",
            "novel_continuity_finding_evidence",
            "novel_continuity_finding_history",
        ] {
            let exists: i64 = conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |row| row.get(0),
            )?;
            assert_eq!(exists, 1, "缺少表 {table}");
        }
        Ok(())
    })
    .unwrap();
    let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
    assert!(snapshot.findings.is_empty());
    assert!(snapshot.runs.is_empty());
    assert_eq!(snapshot.rules.len(), RULE_DEFS.len());
    assert!(snapshot
        .rules
        .iter()
        .any(|rule| rule.id == "thread.resolved_without_actual"));
}

#[test]
fn run_deduplicates_and_marks_stale_then_reactivates() {
    let db = memdb();
    let project = novel_project(&db, "连续性去重");
    let chapter = insert_chapter(&db, &project.id, "第一章", "城门开了。");
    let thread = insert_thread(&db, &project.id, "铜钥匙", "resolved");
    let rules = vec!["thread.resolved_without_actual".to_string()];

    let first = continuity_run_impl(&db, &project.id, "book", None, rules.clone()).unwrap();
    assert_eq!(first.created_count, 1);
    assert_eq!(first.refreshed_count, 0);
    assert_eq!(first.run.source, "deterministic");
    let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
    assert_eq!(snapshot.summary.total, 1);
    assert_eq!(snapshot.summary.new_count, 1);
    assert_eq!(
        find_by_rule(&snapshot, "thread.resolved_without_actual").status,
        "new"
    );

    let second = continuity_run_impl(&db, &project.id, "book", None, rules.clone()).unwrap();
    assert_eq!(second.created_count, 0);
    assert_eq!(second.refreshed_count, 1);
    assert_eq!(second.stale_count, 0);

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_story_threads SET status = 'planned', updated_at = ?1
             WHERE id = ?2",
            params![now_iso(), thread],
        )?;
        Ok(())
    })
    .unwrap();
    let both_rules = vec![
        "thread.resolved_without_actual".to_string(),
        "thread.no_setup_position".to_string(),
    ];
    let third = continuity_run_impl(&db, &project.id, "book", None, both_rules).unwrap();
    assert_eq!(third.created_count, 1);
    assert_eq!(third.refreshed_count, 0);
    assert_eq!(third.stale_count, 1);
    let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
    let resolved = find_by_rule(&snapshot, "thread.resolved_without_actual");
    assert_eq!(resolved.status, "stale");
    assert_eq!(resolved.history.last().unwrap().to_status, "stale");
    assert_eq!(
        resolved.history.last().unwrap().reason,
        "本轮检查未再检出，需重新核实"
    );
    assert_eq!(
        find_by_rule(&snapshot, "thread.no_setup_position").status,
        "new"
    );

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_story_threads SET status = 'resolved', updated_at = ?1
             WHERE id = ?2",
            params![now_iso(), thread],
        )?;
        Ok(())
    })
    .unwrap();
    let fourth = continuity_run_impl(
        &db,
        &project.id,
        "book",
        None,
        vec!["thread.resolved_without_actual".to_string()],
    )
    .unwrap();
    assert_eq!(fourth.created_count, 0);
    assert_eq!(fourth.stale_count, 0);
    let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
    let resolved = find_by_rule(&snapshot, "thread.resolved_without_actual");
    assert_eq!(resolved.status, "new");
    assert_eq!(resolved.history.last().unwrap().from_status, "stale");
    assert_eq!(resolved.history.last().unwrap().to_status, "new");

    // 章节范围不应命中无章节定位的 Thread Finding，也不能把它标成 stale。
    let chapter_run = continuity_run_impl(
        &db,
        &project.id,
        "chapter",
        Some(&chapter),
        vec!["thread.resolved_without_actual".to_string()],
    )
    .unwrap();
    assert_eq!(chapter_run.created_count, 0);
    assert_eq!(chapter_run.stale_count, 0);
    let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
    assert_eq!(
        find_by_rule(&snapshot, "thread.resolved_without_actual").status,
        "new"
    );
}

#[test]
fn timeline_rules_report_interval_and_hard_order_conflicts() {
    let db = memdb();
    let project = novel_project(&db, "连续性时间");
    let chapter = insert_chapter(&db, &project.id, "第一章", "开战。");
    let later = insert_event(
        &db,
        &project.id,
        "城门开战",
        "absolute",
        "2026-01-05",
        "",
        None,
        None,
    );
    let earlier = insert_event(
        &db,
        &project.id,
        "撤离渡口",
        "absolute",
        "2026-01-01",
        "",
        None,
        None,
    );
    let interval = insert_event(
        &db,
        &project.id,
        "围城",
        "interval",
        "2026-02-10",
        "2026-02-01",
        None,
        None,
    );
    insert_relation(&db, &project.id, &later, &earlier, "before", true);
    db.with_conn(|conn| {
        conn.execute("UPDATE novel_timeline_events SET time_precision='day' WHERE id IN (?1,?2,?3)", params![interval, later, earlier])?;
        Ok(())
    }).unwrap();
    insert_presentation(&db, &project.id, &earlier, &chapter, None);
    let rules = vec![
        "timeline.interval_end_before_start".to_string(),
        "timeline.hard_order_violation".to_string(),
    ];
    let result = continuity_run_impl(&db, &project.id, "book", None, rules.clone()).unwrap();
    assert_eq!(result.created_count, 2);
    let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
    let interval_finding = find_by_rule(&snapshot, "timeline.interval_end_before_start");
    assert_eq!(interval_finding.status, "new");
    assert_eq!(interval_finding.severity, "high");
    assert!(interval_finding.explanation.contains("2026-02-10"));
    assert_eq!(interval_finding.rule_version, 2);
    assert_eq!(interval_finding.evidence.len(), 2);
    assert!(interval_finding.evidence.iter().any(|e| e.role == "interval_start" && e.excerpt == "2026-02-10"));
    assert!(interval_finding.evidence.iter().any(|e| e.role == "interval_end" && e.excerpt == "2026-02-01"));
    let order = find_by_rule(&snapshot, "timeline.hard_order_violation");
    assert_eq!(order.status, "new");
    assert_eq!(order.rule_version, 2);
    assert!(order.explanation.contains("城门开战"));
    assert!(order
        .evidence
        .iter()
        .any(|e| e.ref_type == "timeline_relation"));
    assert_eq!(interval_finding.target_id, interval);
}

#[test]
fn scene_rules_show_conflict_and_missing_scene_link_with_evidence() {
    let db = memdb();
    let project = novel_project(&db, "连续性场景");
    let chapter = insert_chapter(&db, &project.id, "第一章", "北门夜战。");
    let north_gate = insert_worldview(&db, &project.id, "北门");
    let ferry = insert_worldview(&db, &project.id, "渡口");
    let scene = insert_scene(
        &db,
        &project.id,
        &chapter,
        "北门夜战",
        Some(&north_gate),
        "planned",
    );
    let gate_event = insert_event(
        &db,
        &project.id,
        "城门开战",
        "absolute",
        "2026-01-01",
        "",
        None,
        Some(&ferry),
    );
    let ferry_event = insert_event(
        &db,
        &project.id,
        "渡口撤离",
        "absolute",
        "2026-01-02",
        "",
        None,
        Some(&ferry),
    );
    insert_scene_link(&db, &project.id, &scene, "timeline_event", &gate_event);
    insert_presentation(&db, &project.id, &ferry_event, &chapter, Some(&scene));
    let rules = vec![
        "scene.event_location_conflict".to_string(),
        "presentation.scene_event_not_linked".to_string(),
    ];
    let result = continuity_run_impl(&db, &project.id, "chapter", Some(&chapter), rules).unwrap();
    assert_eq!(result.created_count, 2);
    let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
    let conflict = find_by_rule(&snapshot, "scene.event_location_conflict");
    assert_eq!(conflict.target_id, scene);
    assert_eq!(conflict.severity, "medium");
    assert!(conflict.explanation.contains("北门"));
    assert!(conflict.explanation.contains("渡口"));
    assert_eq!(conflict.evidence.len(), 4);
    let missing = find_by_rule(&snapshot, "presentation.scene_event_not_linked");
    assert_eq!(missing.severity, "low");
    assert!(missing
        .evidence
        .iter()
        .any(|e| e.ref_type == "presentation"));
    assert_eq!(missing.evidence.len(), 3);
    assert_eq!(missing.scope_scene_id.as_deref(), Some(scene.as_str()));
}

#[test]
fn ai_import_is_a_suggestion_and_does_not_touch_facts() {
    let db = memdb();
    let project = novel_project(&db, "连续性 AI");
    let chapter = insert_chapter(&db, &project.id, "第一章", "原正文不动。");
    let thread = insert_thread(&db, &project.id, "药瓶标签", "planned");
    let before = db
        .with_read(|conn| {
            let content: String = conn.query_row(
                "SELECT content FROM novel_chapters WHERE id = ?1",
                params![chapter],
                |row| row.get(0),
            )?;
            Ok(content)
        })
        .unwrap();
    let candidate = NovelContinuityAiCandidate {
        title: "药瓶标签可能缺少来源".into(),
        explanation: "AI 只是指出可能缺少来源，不自动修改线索。".into(),
        severity: "medium".into(),
        confidence: 0.6,
        target_type: "thread".into(),
        target_id: thread.clone(),
        scope_chapter_id: Some(chapter.clone()),
        scope_scene_id: None,
        evidence: vec![NovelContinuityEvidenceDraft {
            ref_type: "chapter".into(),
            ref_id: chapter.clone(),
            role: "mention".into(),
            label: "第一章".into(),
            excerpt: "药瓶".into(),
        }],
    };
    let result = ai_import_impl(&db, &project.id, vec![candidate.clone()]).unwrap();
    assert_eq!(result.created_count, 1);
    assert_eq!(result.run.source, "ai_suggestion");
    let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
    let finding = snapshot.findings.first().unwrap();
    assert_eq!(finding.source, "ai_suggestion");
    assert_eq!(finding.rule_id, AI_RULE_ID);
    assert_eq!(finding.status, "new");
    assert_eq!(finding.target_type, "thread");
    assert!(finding
        .evidence
        .iter()
        .any(|e| e.ref_type == "thread" && e.role == "target"));
    let after = db
        .with_read(|conn| {
            let content: String = conn.query_row(
                "SELECT content FROM novel_chapters WHERE id = ?1",
                params![chapter],
                |row| row.get(0),
            )?;
            let status: String = conn.query_row(
                "SELECT status FROM novel_story_threads WHERE id = ?1",
                params![thread],
                |row| row.get(0),
            )?;
            Ok((content, status))
        })
        .unwrap();
    assert_eq!(after.0, before);
    assert_eq!(after.1, "planned");

    let second = ai_import_impl(&db, &project.id, vec![candidate]).unwrap();
    assert_eq!(second.created_count, 0);
    assert_eq!(second.refreshed_count, 1);
    assert_eq!(
        continuity_snapshot_impl(&db, &project.id)
            .unwrap()
            .findings
            .len(),
        1
    );
}

#[test]
fn hard_order_respects_both_clocks_and_relation_direction() {
    let db = memdb();
    let project = novel_project(&db, "交接顺序");
    let from = insert_event(&db, &project.id, "值守", "absolute", "", "", None, None);
    let to = insert_event(&db, &project.id, "值守", "interval", "", "", None, None);
    insert_relation(&db, &project.id, &from, &to, "after", true);
    for (a, b, pa, pb, calendar, conflict) in [
        ("2026-01-01 10:00", "2026-01-01 08:00", "minute", "minute", "", false),
        ("2026-01-01 08:00", "2026-01-01 10:00", "minute", "minute", "", true),
        ("2026-01-01 08:00", "2026-01-01 10:00", "day", "minute", "", false),
        ("2026-01-01 08:00", "2026-01-01 10:00", "minute", "day", "", false),
        ("2026-01-02T00:10+08:00", "2026-01-01T18:30Z", "minute", "minute", "ISO", true),
        ("2026-01-01T08:00:00+08:00", "2026-01-01T00:00:00Z", "instant", "instant", "", true),
        ("2026-01-01", "2026-01-02", "day", "unknown", "", false),
        ("2026-01-01", "2026-01-02", "day", "day", "雾港历", false),
        ("2026年1月", "2026/02", "month", "month", "公历", true),
        ("2026-01-01T08:00Z", "2026-01-02 10:00", "minute", "minute", "", false),
    ] {
        db.with_conn(|conn| {
            for (id, start, precision, cal) in [(&from, a, pa, ""), (&to, b, pb, calendar)] {
                conn.execute(
                    "UPDATE novel_timeline_events SET start_value=?2,time_precision=?3,calendar_ref=?4 WHERE id=?1",
                    params![id, start, precision, cal],
                )?;
            }
            Ok(())
        }).unwrap();
        let rule = interval_time::ORDER_RULE;
        continuity_run_impl(&db, &project.id, "book", None, vec![rule.into()]).unwrap();
        let snapshot = continuity_snapshot_impl(&db, &project.id).unwrap();
        let active = snapshot.findings.iter().find(|f| f.rule_id == rule && f.status != "stale");
        assert_eq!(active.is_some(), conflict, "{a} {pa} / {b} {pb} {calendar}");
        if let Some(f) = active {
            assert!(f.evidence.iter().any(|e| e.role == "from_event" && e.excerpt == a));
            assert!(f.evidence.iter().any(|e| e.role == "to_event" && e.excerpt == b));
        }
    }
}
