use super::*;

#[test]
fn foreign_projects_closed_rounds_unconfirmed_and_readonly_writes_are_rejected() {
    let f = Fixture::new();
    let foreign = project(&f.db, "另一本书");
    assert!(review_bridge_preview_impl(&f.db, &foreign, &f.finding, &f.round).is_err());
    assert!(review_bridge_source_impl(&f.db, &foreign, "没有这个问题")
        .unwrap()
        .is_none());
    let foreign_round = round(&f.db, &foreign, "book", None, None);
    assert!(review_bridge_preview_impl(&f.db, &f.project, &f.finding, &foreign_round).is_err());
    let mut unconfirmed = f.input();
    unconfirmed.confirm = false;
    assert!(f.convert(unconfirmed).is_err());
    let mut readonly = actor();
    readonly.read_only = true;
    assert!(review_bridge_convert_impl(&f.db, &f.project, f.input(), &readonly).is_err());
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_review_rounds SET status='completed' WHERE id=?1",
            [&f.round],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(!f.preview().can_convert);
    assert!(f.convert(f.input()).is_err());
    assert_eq!(f.count("novel_continuity_review_links"), 0);
    assert_eq!(f.count("novel_review_issues"), 0);
}

#[test]
fn archived_project_keeps_origin_readable_but_blocks_new_conversion_and_replay() {
    let f = Fixture::new();
    let input = f.input();
    let saved = f.convert(input.clone()).unwrap();
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&f.project],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(f.source(&saved.issue_id).issue_available);
    assert!(f.convert(input).is_err());
}

#[test]
fn failed_source_binding_rolls_back_issue_history_snapshot_and_round_revision() {
    let f = Fixture::new();
    let preview = f.preview();
    f.db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER bridge_test_failure BEFORE INSERT ON novel_continuity_review_links
            BEGIN SELECT RAISE(ABORT,'test source binding failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(f.convert(input(&preview)).is_err());
    assert_eq!(f.count("novel_continuity_review_links"), 0);
    assert_eq!(f.count("novel_review_issues"), 0);
    assert_eq!(f.count("novel_review_issue_history"), 0);
    assert_eq!(f.count("novel_manuscript_revisions"), 0);
    assert_eq!(
        f.preview().review_round.revision,
        preview.review_round.revision
    );
}

#[test]
fn source_is_immutable_and_project_deletion_cascades_only_owned_provenance() {
    let f = Fixture::new();
    let saved = f.convert(f.input()).unwrap();
    f.db.with_conn(|conn| {
        assert!(conn
            .execute(
                "UPDATE novel_continuity_review_links SET issue_id='replacement' WHERE id=?1",
                [&saved.link_id]
            )
            .is_err());
        conn.execute("DELETE FROM workspace_projects WHERE id=?1", [&f.project])?;
        let remaining: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_continuity_review_links WHERE id=?1",
            [&saved.link_id],
            |r| r.get(0),
        )?;
        assert_eq!(remaining, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn structured_finding_requires_current_rule_evidence_and_global_findings_need_book_scope() {
    let mut f = Fixture::new();
    let thread = uuid::Uuid::new_v4().to_string();
    f.db.with_conn(|conn| {
        conn.execute("INSERT INTO novel_story_threads(id,project_id,thread_kind,title,description,status,importance,expected_payoff,actual_payoff,created_at,updated_at)
            VALUES (?1,?2,'clue','旧线索','','planned',3,'','',?3,?3)", params![thread,f.project,now_iso()])?;
        Ok(())
    }).unwrap();
    continuity_run_impl(
        &f.db,
        &f.project,
        "book",
        None,
        vec!["thread.no_setup_position".into()],
    )
    .unwrap();
    f.finding = continuity_snapshot_impl(&f.db, &f.project)
        .unwrap()
        .findings
        .into_iter()
        .find(|row| row.rule_id == "thread.no_setup_position")
        .unwrap()
        .id;
    let preview = f.preview();
    assert!(preview.can_convert);
    assert!(preview.chapter_baseline.is_none());
    let scoped = round(&f.db, &f.project, "chapter", Some(f.chapter.clone()), None);
    assert!(
        !review_bridge_preview_impl(&f.db, &f.project, &f.finding, &scoped)
            .unwrap()
            .can_convert
    );
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_story_threads SET title='新线索' WHERE id=?1",
            [&thread],
        )?;
        Ok(())
    })
    .unwrap();
    let stale = f.preview();
    assert!(!stale.can_convert);
    assert!(stale.blocked_reason.contains("重新检查"));
    assert!(f.convert(input(&preview)).is_err());
    continuity_run_impl(
        &f.db,
        &f.project,
        "book",
        None,
        vec!["thread.no_setup_position".into()],
    )
    .unwrap();
    let saved = f.convert(f.input()).unwrap();
    let issue =
        f.db.with_read(|conn| {
            review::read_review_issue_in_conn(conn, &f.project, &saved.issue_id, true)
        })
        .unwrap();
    assert_eq!(issue.source, "rule");
    assert!(issue.chapter_id.is_none());
    assert_eq!(f.count("novel_manuscript_revisions"), 0);
}
