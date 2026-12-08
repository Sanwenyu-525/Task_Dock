use super::*;

#[test]
fn missing_before_snapshot_keeps_history_and_requires_an_explicit_new_cycle() {
    let f = Fixture::new();
    let started = f.start();
    let before = started.context.before.unwrap();
    f.db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM novel_manuscript_revisions WHERE id=?1",
            [&before.revision_id],
        )?;
        Ok(())
    })
    .unwrap();
    let snapshot = f.snapshot();
    assert_eq!(
        snapshot.entries[0]
            .context
            .before
            .as_ref()
            .unwrap()
            .revision_id,
        before.revision_id
    );
    assert!(!snapshot.entries[0].before_available);
    assert!(
        review_workflow_review_impl(&f.db, &f.project, f.review_input("passed"), &human()).is_err()
    );
    review_workflow_reopen_impl(&f.db, &f.project, f.reopen_input(), &human()).unwrap();
    f.start();
    f.review("passed");
    assert_eq!(f.snapshot().verification_state, "passed");
    assert_eq!(f.snapshot().current_cycle_no, 2);
}

#[test]
fn body_changes_after_pass_are_stale_but_preserve_original_after_version() {
    let f = Fixture::new();
    f.start();
    f.body("人工已经复核的版本");
    let passed = f.review("passed");
    let after = passed.context.after.unwrap();
    f.body("复核结束后的继续改稿");
    let snapshot = f.snapshot();
    assert_eq!(snapshot.issue_status, "fixed");
    assert_eq!(snapshot.verification_state, "stale");
    let proof = snapshot.entries.last().unwrap();
    assert!(proof.after_available);
    assert!(!proof.after_matches_current);
    assert_eq!(
        proof.context.after.as_ref().unwrap().revision_id,
        after.revision_id
    );
    assert_eq!(
        revision_get_impl(&f.db, &f.project, &after.revision_id)
            .unwrap()
            .content,
        "人工已经复核的版本"
    );
}

#[test]
fn deleting_chapter_preserves_weak_evidence_ids_and_does_not_claim_review_passed() {
    let f = Fixture::new();
    f.start();
    f.review("passed");
    let original = f.snapshot().entries.last().unwrap().context.clone();
    f.db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM novel_chapters WHERE project_id=?1 AND id=?2",
            params![f.project, f.chapter],
        )?;
        Ok(())
    })
    .unwrap();
    let snapshot = f.snapshot();
    assert!(snapshot.current_evidence.is_none());
    assert_eq!(snapshot.verification_state, "stale");
    let proof = snapshot.entries.last().unwrap();
    assert_eq!(proof.context, original);
    assert!(!proof.before_available);
    assert!(!proof.after_available);
    assert!(review_workflow_evidence_impl(&f.db, &f.project, &f.issue)
        .unwrap()
        .is_none());
}

#[test]
fn typed_history_is_immutable_while_old_null_context_rows_remain_compatible() {
    let f = Fixture::new();
    let legacy = review_snapshot_impl(&f.db, &f.project).unwrap().history;
    assert_eq!(legacy.len(), 1);
    assert!(legacy[0].workflow_context.is_none());
    assert!(serde_json::to_value(&legacy[0])
        .unwrap()
        .get("workflowContext")
        .is_none());
    f.start();
    f.db.with_conn(|conn| {
        assert!(conn.execute("UPDATE novel_review_issue_history SET reason='伪造' WHERE workflow_kind IS NOT NULL",[]).is_err());
        assert!(conn.execute("INSERT INTO novel_review_issue_history(id,project_id,issue_id,to_status,reason,changed_at,workflow_kind)
            VALUES ('invalid-context',?1,?2,'fixed','不能无证据通过',?3,'manual_review_passed')",params![f.project,f.issue,now_iso()]).is_err());
        Ok(())
    }).unwrap();
    assert_eq!(f.snapshot().entries.len(), 1);
}

#[test]
fn issue_without_chapter_cannot_fabricate_before_or_after_body_evidence() {
    let f = Fixture::new();
    let mut input = f.start_input();
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_review_issues SET chapter_id=NULL WHERE id=?1",
            [&f.issue],
        )?;
        Ok(())
    })
    .unwrap();
    input.expected_issue_revision = f.issue().revision;
    assert!(review_workflow_start_impl(&f.db, &f.project, input, &human()).is_err());
    assert!(review_workflow_evidence_impl(&f.db, &f.project, &f.issue)
        .unwrap()
        .is_none());
    assert_eq!(f.count("novel_manuscript_revisions"), 0);
    assert!(f.snapshot().entries.is_empty());
}
