use super::*;

#[test]
fn reruns_freeze_evidence_keep_author_verdict_and_allow_explicit_reopening() {
    let f = Fixture::new();
    let first = f.page().items.remove(0);
    assert_eq!(first.outcome, "matched");
    assert_eq!(first.baseline.coverage, "structured_rules");
    assert!(!first.repeated_after_resolution);
    assert!(!serde_json::to_value(&first.snapshot)
        .unwrap()
        .as_object()
        .unwrap()
        .contains_key("history"));
    assert!(f.require(&first.id, "matched").is_ok());

    f.mark("accepted");
    f.mark("fixed");
    let fixed_revision = f.finding().revision;
    f.run();
    let current = f.finding();
    assert_eq!(current.finding.status, "fixed");
    assert_eq!(current.revision, fixed_revision + 1);
    let latest = current.latest_observation.unwrap();
    assert_eq!(latest.sequence, 2);
    assert!(latest.repeated_after_resolution);
    assert!(f.require(&first.id, "matched").is_err());
    let preserved =
        f.db.with_read(|conn| read_continuity_observation_in_conn(conn, &f.project, &first.id))
            .unwrap();
    assert_eq!(
        serde_json::to_value(&preserved.snapshot).unwrap(),
        serde_json::to_value(&first.snapshot).unwrap()
    );
    assert!(finding_update_checked_impl(
        &f.db,
        &f.project,
        &f.finding,
        "new",
        "  ",
        Some(current.revision)
    )
    .is_err());
    f.mark("new");
    assert!(f
        .finding()
        .finding
        .history
        .iter()
        .any(|row| row.from_status == "fixed" && row.to_status == "new"));

    f.mark("dismissed");
    f.run();
    assert_eq!(f.finding().finding.status, "dismissed");
    assert!(
        f.finding()
            .latest_observation
            .unwrap()
            .repeated_after_resolution
    );
    let previous = f.page().items.remove(0);
    f.set_thread("resolved");
    let before = f.finding().revision;
    f.run();
    let negative = f.page().items.remove(0);
    assert_eq!(negative.outcome, "not_matched");
    assert_eq!(negative.snapshot.status, "dismissed");
    assert_eq!(f.finding().revision, before + 1);
    assert!(!negative.repeated_after_resolution);
    assert_eq!(
        serde_json::to_value(&negative.snapshot.evidence).unwrap(),
        serde_json::to_value(&previous.snapshot.evidence).unwrap()
    );
    assert!(f.require(&negative.id, "not_matched").is_ok());
}

#[test]
fn unselected_rules_other_scopes_and_failed_checks_never_record_negative_observations() {
    let f = Fixture::new();
    let other = make_chapter(&f.db, &f.project, "第二章");
    continuity_run_impl(
        &f.db,
        &f.project,
        "chapter",
        Some(&other),
        vec![RULE.into()],
    )
    .unwrap();
    continuity_run_impl(
        &f.db,
        &f.project,
        "book",
        None,
        vec!["timeline.interval_end_before_start".into()],
    )
    .unwrap();
    assert_eq!(f.page().total, 1);
    let baselines = scalar(
        &f.db,
        "SELECT COUNT(*) FROM novel_continuity_check_baselines",
    );
    assert!(continuity_run_impl(
        &f.db,
        &f.project,
        "chapter",
        Some("missing-chapter"),
        vec![RULE.into()]
    )
    .is_err());
    assert_eq!(
        scalar(
            &f.db,
            "SELECT COUNT(*) FROM novel_continuity_check_baselines"
        ),
        baselines
    );
    f.set_thread("resolved");
    f.run();
    assert_eq!(f.page().items[0].outcome, "not_matched");
    assert_eq!(f.finding().finding.status, "stale");
}

#[test]
fn ai_import_records_only_submitted_suggestions_and_never_claims_a_negative_check() {
    let f = Fixture::new();
    ai_import_impl(
        &f.db,
        &f.project,
        vec![ai(&f.chapter, "建议甲"), ai(&f.chapter, "建议乙")],
    )
    .unwrap();
    let snapshot = continuity_versioned_snapshot_impl(&f.db, &f.project).unwrap();
    let second = snapshot
        .findings
        .iter()
        .find(|row| row.finding.title == "建议乙")
        .unwrap()
        .finding
        .id
        .clone();
    ai_import_impl(&f.db, &f.project, vec![ai(&f.chapter, "建议甲")]).unwrap();
    let page = f
        .db
        .with_read(|conn| list_continuity_observations_in_conn(conn, &f.project, &second, 20, 0))
        .unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].outcome, "matched");
    assert_eq!(page.items[0].baseline.coverage, "ai_suggestion");
    assert!(f
        .db
        .with_transaction(|conn| require_current_continuity_observation_in_conn(
            conn,
            &f.project,
            &page.items[0].id,
            &second,
            "not_matched"
        ))
        .is_err());
    let snapshot = continuity_versioned_snapshot_impl(&f.db, &f.project).unwrap();
    assert_eq!(
        snapshot
            .findings
            .iter()
            .find(|row| row.finding.title == "建议甲")
            .unwrap()
            .latest_observation
            .as_ref()
            .unwrap()
            .sequence,
        2
    );
}

#[test]
fn observations_survive_real_run_pruning_and_finding_deletion() {
    let f = Fixture::new();
    let first = f.page().items.remove(0);
    f.db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_continuity_runs SET started_at='1900-01-01' WHERE id=?1",
            params![first.run_id],
        )?;
        for index in 0..(MAX_RUNS - 1) {
            conn.execute(
                "INSERT INTO novel_continuity_runs
                (id,project_id,scope_kind,scope_id,scope_name,rule_ids_json,source,status,
                 findings_total,new_count,stale_count,error,started_at,ended_at,created_at)
                SELECT ?1,project_id,scope_kind,scope_id,scope_name,rule_ids_json,source,status,
                 findings_total,new_count,stale_count,error,'2000-01-01',ended_at,created_at
                FROM novel_continuity_runs WHERE id=?2",
                params![format!("pruning-run-{index}"), first.run_id],
            )?;
        }
        Ok(())
    })
    .unwrap();
    f.run();
    let retained =
        f.db.with_read(|conn| read_continuity_observation_in_conn(conn, &f.project, &first.id))
            .unwrap();
    assert!(!retained.run_available);
    assert!(retained.run_scope_name.is_none());
    assert!(retained.finding_available);
    assert_eq!(
        serde_json::to_value(&retained.snapshot.evidence).unwrap(),
        serde_json::to_value(&first.snapshot.evidence).unwrap()
    );
    f.mark("dismissed");
    finding_delete_checked_impl(&f.db, &f.project, &f.finding, Some(f.finding().revision)).unwrap();
    let retained =
        f.db.with_read(|conn| read_continuity_observation_in_conn(conn, &f.project, &first.id))
            .unwrap();
    assert!(!retained.finding_available);
    assert_eq!(f.page().total, 2);
}

#[test]
fn observation_uses_original_run_scope_only_when_the_range_matches() {
    let f = Fixture::new();
    continuity_run_impl(&f.db, &f.project, "chapter", Some(&f.chapter), vec![RULE.into()]).unwrap();
    let first = f.page().items.remove(0);
    assert_eq!(first.run_scope_name.as_deref(), Some("第一章"));
    f.db.with_conn(|conn| {
        conn.execute("UPDATE novel_chapters SET title='改名后' WHERE id=?1", [&f.chapter])?;
        Ok(())
    }).unwrap();
    assert_eq!(f.page().items[0].run_scope_name.as_deref(), Some("第一章"));
    f.db.with_conn(|conn| {
        conn.execute("UPDATE novel_continuity_runs SET scope_id='other' WHERE id=?1", [&first.run_id])?;
        Ok(())
    }).unwrap();
    let changed = f.page().items.remove(0);
    assert!(changed.run_available);
    assert!(changed.run_scope_name.is_none());
}
