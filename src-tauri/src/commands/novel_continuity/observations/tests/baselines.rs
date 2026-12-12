use super::*;

#[test]
fn same_length_body_edits_and_restoring_old_text_invalidate_the_old_baseline() {
    let f = Fixture::new();
    let first = f.page().items.remove(0);
    assert!(f.require(&first.id, "matched").is_ok());
    projects::novel_chapter_save_content_impl(&f.db, &f.chapter, "钟摆新稿。".into()).unwrap();
    assert!(f.require(&first.id, "matched").is_err());
    projects::novel_chapter_save_content_impl(&f.db, &f.chapter, "钟摆原稿。".into()).unwrap();
    assert!(f.require(&first.id, "matched").is_err());
    f.run();
    let latest = f.page().items.remove(0);
    assert_eq!(
        first.baseline.structure_sha256,
        latest.baseline.structure_sha256
    );
    assert_eq!(
        first.baseline.chapters[0].content_sha256,
        latest.baseline.chapters[0].content_sha256
    );
    assert_ne!(
        first.baseline.chapters[0].revision,
        latest.baseline.chapters[0].revision
    );
    assert!(f.require(&latest.id, "matched").is_ok());
}

#[test]
fn structural_changes_require_a_fresh_check_and_baselines_are_bounded_to_observed_chapters() {
    let f = Fixture::new();
    let first = f.page().items.remove(0);
    let other = make_chapter(&f.db, &f.project, "无关的第二章");
    assert!(f.require(&first.id, "matched").is_err());
    f.run();
    let fresh = f.page().items.remove(0);
    assert_eq!(fresh.baseline.chapters.len(), 1);
    assert_eq!(fresh.baseline.chapters[0].chapter_id, f.chapter);
    assert!(f.require(&fresh.id, "matched").is_ok());
    // 正文未被该条规则读取、也未出现在观察作用域的章，不复制其正文基线。
    projects::novel_chapter_save_content_impl(&f.db, &other, "".into()).unwrap();
    assert!(f.require(&fresh.id, "matched").is_ok());
    f.set_thread("resolved");
    assert!(f.require(&fresh.id, "matched").is_err());
    f.run();
    let negative = f.page().items.remove(0);
    assert!(f.require(&negative.id, "not_matched").is_ok());
}

#[test]
fn a_run_shares_one_small_baseline_and_rule_version_is_checked() {
    let f = Fixture::new();
    let result = ai_import_impl(
        &f.db,
        &f.project,
        vec![ai(&f.chapter, "建议甲"), ai(&f.chapter, "建议乙")],
    )
    .unwrap();
    f.db.with_read(|conn| {
        let count: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT baseline_id) FROM novel_continuity_observations
            WHERE project_id=?1 AND run_id=?2",
            params![f.project, result.run.id],
            |row| row.get(0),
        )?;
        assert_eq!(count, 1);
        let stored: String = conn.query_row(
            "SELECT baseline_json FROM novel_continuity_check_baselines
            WHERE project_id=?1 AND run_id=?2",
            params![f.project, result.run.id],
            |row| row.get(0),
        )?;
        assert!(!stored.contains("钟摆原稿"));
        let value: serde_json::Value = serde_json::from_str(&stored)?;
        assert_eq!(value["structureSha256"].as_str().unwrap().len(), 64);
        assert!(value.get("structure").is_none());
        Ok(())
    })
    .unwrap();
    let mut outdated = f.page().items.remove(0).baseline;
    outdated.rules[0].version += 1;
    assert!(f
        .db
        .with_transaction(|conn| baseline::require_current_baseline(
            conn,
            &f.project,
            &outdated,
            &load_data(conn, &f.project)?,
        ))
        .is_err());
}

#[test]
fn normalized_structure_hash_keeps_scene_event_pairs_direction() {
    let f = Fixture::new();
    f.db.with_read(|conn| {
        let mut first = load_data(conn, &f.project)?;
        let mut reversed = load_data(conn, &f.project)?;
        first
            .scene_event_links
            .insert(("scene-a".into(), "event-b".into()));
        reversed
            .scene_event_links
            .insert(("event-b".into(), "scene-a".into()));
        assert_ne!(
            baseline::structure_hash(&first, &[])?,
            baseline::structure_hash(&reversed, &[])?
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn interval_precision_and_calendar_change_only_the_relevant_rule_baseline() {
    let f = Fixture::new();
    f.db.with_read(|conn| {
        let mut data = load_data(conn, &f.project)?;
        data.events.insert("interval".into(), EventInfo {
            title: "钟声".into(), time_kind: "interval".into(), start_value: "2026-03-01 12:00".into(),
            end_value: "2026-03-01 10:00".into(), relative_anchor_event_id: None, location_id: None,
            time_precision: "minute".into(), calendar_ref: "".into(),
        });
        let rules = [ContinuityObservationRule { id: interval_time::RULE.into(), version: 2 }];
        let original = baseline::structure_hash(&data, &rules)?;
        let unrelated = baseline::structure_hash(&data, &[])?;
        data.events.get_mut("interval").unwrap().time_precision = "day".into();
        let coarse = baseline::structure_hash(&data, &rules)?;
        assert_ne!(original, coarse);
        data.events.get_mut("interval").unwrap().calendar_ref = "星历".into();
        assert_ne!(coarse, baseline::structure_hash(&data, &rules)?);
        assert_eq!(unrelated, baseline::structure_hash(&data, &[])?);
        Ok(())
    }).unwrap();
}

#[test]
fn interval_upgrade_allows_prior_evidence_only_for_a_non_match() {
    let v2 = ContinuityObservationRule { id: interval_time::RULE.into(), version: 2 };
    assert!(v2.covers_evidence(interval_time::RULE, 1, true));
    assert!(!v2.covers_evidence(interval_time::RULE, 1, false));
    assert!(!v2.covers_evidence(interval_time::RULE, 3, true));
    assert!(!v2.covers_evidence("timeline.hard_order_violation", 1, true));
}

#[test]
fn order_upgrade_keeps_only_unmatched_prior_evidence() {
    let v2 = ContinuityObservationRule { id: interval_time::ORDER_RULE.into(), version: 2 };
    assert!(v2.covers_evidence(interval_time::ORDER_RULE, 1, true));
    assert!(!v2.covers_evidence(interval_time::ORDER_RULE, 1, false));
    assert!(!v2.covers_evidence(interval_time::RULE, 1, true));
}
