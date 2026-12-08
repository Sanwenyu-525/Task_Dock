use super::*;

#[test]
fn foreign_projects_archived_and_readonly_writes_do_not_create_workflow_history() {
    let f = Fixture::new();
    let other = project_workspace::workspace_project_save_impl(
        &f.db,
        None,
        "另一作品".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap();
    assert!(review_workflow_start_impl(&f.db, &other.id, f.start_input(), &human()).is_err());
    let mut readonly = human();
    readonly.read_only = true;
    assert!(review_workflow_start_impl(&f.db, &f.project, f.start_input(), &readonly).is_err());
    f.start();
    let review = f.review_input("passed");
    let reopen = f.reopen_input();
    let start = f.start_input();
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&f.project],
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(f.snapshot().entries.len(), 1);
    assert!(review_workflow_review_impl(&f.db, &f.project, review, &human()).is_err());
    assert!(review_workflow_reopen_impl(&f.db, &f.project, reopen, &human()).is_err());
    assert!(review_workflow_start_impl(&f.db, &f.project, start, &human()).is_err());
    assert_eq!(f.snapshot().entries.len(), 1);
}

#[test]
fn manual_review_needs_started_context_and_a_real_human_principal() {
    let f = Fixture::new();
    assert!(
        review_workflow_review_impl(&f.db, &f.project, f.review_input("passed"), &human()).is_err()
    );
    assert!(f.snapshot().entries.is_empty());
    f.start();
    let agent = Principal::agent(
        "registered-row".into(),
        "registered-agent".into(),
        Source::Mcp,
    );
    assert!(
        review_workflow_review_impl(&f.db, &f.project, f.review_input("passed"), &agent).is_err()
    );
    assert!(
        review_workflow_review_impl(&f.db, &f.project, f.review_input("failed"), &agent).is_err()
    );
    assert_eq!(f.issue().status, "in_progress");
    assert_eq!(f.snapshot().entries.len(), 1);
    let mut payload = serde_json::to_value(f.review_input("passed")).unwrap();
    payload["actorKind"] = serde_json::json!("human");
    assert!(serde_json::from_value::<ReviewWorkflowReviewInput>(payload).is_err());
}

#[test]
fn stale_issue_chapter_hash_and_aba_confirmations_are_rejected() {
    let f = Fixture::new();
    let old = f.start_input();
    f.body("另一个窗口的改稿");
    assert!(review_workflow_start_impl(&f.db, &f.project, old, &human()).is_err());
    assert_eq!(f.count("novel_manuscript_revisions"), 0);
    f.start();
    let old = f.review_input("passed");
    let same_hash = old.expected_content_sha256.clone();
    f.body("中间改稿");
    f.body("另一个窗口的改稿");
    assert_eq!(
        f.snapshot().current_evidence.unwrap().content_sha256,
        same_hash
    );
    assert!(review_workflow_review_impl(&f.db, &f.project, old, &human()).is_err());
    let old = f.review_input("passed");
    f.manual("in_progress");
    assert!(review_workflow_review_impl(&f.db, &f.project, old, &human()).is_err());
    let mut changed = f.review_input("passed");
    changed.expected_content_sha256 = "0".repeat(64);
    assert!(review_workflow_review_impl(&f.db, &f.project, changed, &human()).is_err());
    assert_eq!(f.snapshot().entries.len(), 1);
}

#[test]
fn active_cycle_cannot_be_started_twice_and_old_cycle_cannot_be_verified_after_reopen() {
    let f = Fixture::new();
    f.start();
    assert!(review_workflow_start_impl(&f.db, &f.project, f.start_input(), &human()).is_err());
    f.review("failed");
    let old = f.review_input("passed");
    review_workflow_reopen_impl(&f.db, &f.project, f.reopen_input(), &human()).unwrap();
    f.start();
    let mut stale_cycle = f.review_input("passed");
    stale_cycle.cycle_no = old.cycle_no;
    assert!(review_workflow_review_impl(&f.db, &f.project, stale_cycle, &human()).is_err());
    assert_eq!(f.snapshot().current_cycle_no, 2);
    assert_eq!(f.issue().status, "in_progress");
    f.review("passed");
    assert!(review_workflow_start_impl(&f.db, &f.project, f.start_input(), &human()).is_err());
}

#[test]
fn request_id_cannot_change_review_outcome_and_confirm_is_always_required() {
    let f = Fixture::new();
    let mut unconfirmed = f.start_input();
    unconfirmed.confirm = false;
    assert!(review_workflow_start_impl(&f.db, &f.project, unconfirmed, &human()).is_err());
    f.start();
    let input = f.review_input("failed");
    review_workflow_review_impl(&f.db, &f.project, input.clone(), &human()).unwrap();
    let mut changed = input.clone();
    changed.outcome = "passed".into();
    assert!(review_workflow_review_impl(&f.db, &f.project, changed, &human()).is_err());
    let mut unconfirmed = input;
    unconfirmed.confirm = false;
    assert!(review_workflow_review_impl(&f.db, &f.project, unconfirmed, &human()).is_err());
    assert_eq!(f.issue().status, "in_progress");
    assert_eq!(f.snapshot().entries.len(), 2);
}

#[test]
fn failed_history_insert_rolls_back_status_versions_and_new_body_snapshot() {
    let f = Fixture::new();
    let original_revision = f.issue().revision;
    let fail = |db: &Db| {
        db.with_conn(|conn| {
        conn.execute_batch("CREATE TRIGGER workflow_test_failure BEFORE INSERT ON novel_review_issue_history
            WHEN NEW.workflow_kind IS NOT NULL BEGIN SELECT RAISE(ABORT,'workflow test failure'); END;")?;
        Ok(())
    }).unwrap()
    };
    fail(&f.db);
    assert!(review_workflow_start_impl(&f.db, &f.project, f.start_input(), &human()).is_err());
    assert_eq!(f.issue().status, "open");
    assert_eq!(f.issue().revision, original_revision);
    assert_eq!(f.count("novel_manuscript_revisions"), 0);
    assert_eq!(f.count("novel_review_issue_history"), 1);
    f.db.with_conn(|conn| {
        conn.execute_batch("DROP TRIGGER workflow_test_failure")?;
        Ok(())
    })
    .unwrap();
    f.start();
    f.body("修后稿");
    let before_review = f.issue().revision;
    fail(&f.db);
    assert!(
        review_workflow_review_impl(&f.db, &f.project, f.review_input("passed"), &human()).is_err()
    );
    assert_eq!(f.issue().status, "in_progress");
    assert_eq!(f.issue().revision, before_review);
    assert_eq!(f.count("novel_manuscript_revisions"), 1);
    assert_eq!(f.count("novel_review_issue_history"), 2);
}

#[test]
fn terminal_rounds_keep_their_state_while_existing_issues_can_be_reviewed_and_reopened() {
    let f = Fixture::new();
    let mut input = f.start_input();
    input.assignee_label = Some("姓名\n不是单行".into());
    assert!(review_workflow_start_impl(&f.db, &f.project, input, &human()).is_err());
    assert!(f.snapshot().entries.is_empty());
    for status in ["completed", "cancelled"] {
        let f = Fixture::new();
        let round = f.issue().round_id;
        f.db.with_conn(|conn| {
            conn.execute(
                "UPDATE novel_review_rounds SET status=?2 WHERE id=?1",
                params![round, status],
            )?;
            Ok(())
        })
        .unwrap();
        f.start();
        f.review("passed");
        review_workflow_reopen_impl(&f.db, &f.project, f.reopen_input(), &human()).unwrap();
        assert_eq!(f.issue().status, "open");
        let saved =
            f.db.with_read(|conn| read_review_round_in_conn(conn, &f.project, &round))
                .unwrap();
        assert_eq!(saved.status, status);
    }
}
