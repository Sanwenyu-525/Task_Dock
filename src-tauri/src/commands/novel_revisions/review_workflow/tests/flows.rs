use super::*;

#[test]
fn revision_failed_review_passed_review_and_reopen_are_one_history_per_action() {
    let f = Fixture::new();
    assert_eq!(f.snapshot().verification_state, "unreviewed");
    let started = f.start();
    assert_eq!(started.kind, "revision_started");
    assert_eq!(started.from_status, "open");
    assert_eq!(started.to_status, "in_progress");
    assert_eq!(started.cycle_no, 1);
    let before = started.context.before.clone().unwrap();
    assert_eq!(
        revision_get_impl(&f.db, &f.project, &before.revision_id)
            .unwrap()
            .content,
        "修前原文"
    );
    assert_eq!(f.count("novel_review_issue_history"), 2);
    f.body("第一次修改仍未解决");
    let failed = f.review("failed");
    assert_eq!(failed.from_status, failed.to_status);
    assert_eq!(f.issue().status, "in_progress");
    assert_eq!(f.snapshot().verification_state, "failed");
    assert_eq!(f.count("novel_review_issue_history"), 3);
    f.body("作者最后统一了位置");
    let passed = f.review("passed");
    assert_eq!(passed.context.before, Some(before));
    assert_eq!(f.snapshot().verification_state, "passed");
    assert_eq!(f.issue().status, "fixed");
    assert_eq!(f.count("novel_review_issue_history"), 4);
    let original_evidence = f.issue().evidence;
    assert_eq!(original_evidence, "原始问题证据");
    let reopened =
        review_workflow_reopen_impl(&f.db, &f.project, f.reopen_input(), &human()).unwrap();
    assert_eq!(reopened.cycle_no, 2);
    assert_eq!(f.issue().status, "open");
    assert_eq!(f.snapshot().verification_state, "unreviewed");
    let mut next = f.start_input();
    next.assignee_label = None;
    let restarted = review_workflow_start_impl(&f.db, &f.project, next, &human()).unwrap();
    assert_eq!(restarted.cycle_no, 2);
    assert_eq!(
        restarted.context.assignee_label.as_deref(),
        Some("第二轮处理人称呼")
    );
    assert_eq!(
        restarted.context.before.unwrap().revision_id,
        passed.context.after.unwrap().revision_id
    );
    assert_eq!(
        f.count("novel_manuscript_revisions"),
        3,
        "已有同内容快照应复用"
    );
}

#[test]
fn workflow_replays_return_the_original_result_without_more_versions_or_history() {
    let f = Fixture::new();
    let input = f.start_input();
    let first = review_workflow_start_impl(&f.db, &f.project, input.clone(), &human()).unwrap();
    let replay = review_workflow_start_impl(&f.db, &f.project, input.clone(), &human()).unwrap();
    assert_eq!(first, replay);
    assert_eq!(f.count("novel_review_issue_history"), 2);
    assert_eq!(f.count("novel_manuscript_revisions"), 1);
    let mut changed = input;
    changed.reason = "更换原因".into();
    assert!(review_workflow_start_impl(&f.db, &f.project, changed, &human()).is_err());
    f.body("修后正文");
    let input = f.review_input("failed");
    let first = review_workflow_review_impl(&f.db, &f.project, input.clone(), &human()).unwrap();
    assert_eq!(
        review_workflow_review_impl(&f.db, &f.project, input, &human()).unwrap(),
        first
    );
    assert_eq!(f.count("novel_review_issue_history"), 3);
    assert_eq!(f.count("novel_manuscript_revisions"), 2);
    f.review("passed");
    let input = f.reopen_input();
    let first = review_workflow_reopen_impl(&f.db, &f.project, input.clone(), &human()).unwrap();
    assert_eq!(
        review_workflow_reopen_impl(&f.db, &f.project, input, &human()).unwrap(),
        first
    );
    assert_eq!(f.snapshot().current_cycle_no, 2);
}

#[test]
fn legacy_manual_fixed_and_later_manual_changes_are_never_verified_passes() {
    let f = Fixture::new();
    f.manual("accepted");
    f.manual("fixed");
    assert_eq!(f.snapshot().verification_state, "manual_fixed");
    assert!(f.snapshot().entries.is_empty());
    f.manual("open");
    f.start();
    f.review("passed");
    assert_eq!(f.snapshot().verification_state, "passed");
    f.manual("fixed");
    assert_eq!(f.snapshot().verification_state, "stale");
    let history = review_snapshot_impl(&f.db, &f.project).unwrap().history;
    assert!(history.iter().any(
        |row| row.workflow_kind.as_deref() == Some("manual_review_passed")
            && row.workflow_context.is_some()
    ));
    assert!(history
        .iter()
        .filter(|row| row.reason == "旧手动状态更新")
        .all(|row| row.workflow_context.is_none()));
}

#[test]
fn unchanged_body_can_be_human_verified_without_duplicating_the_body() {
    let f = Fixture::new();
    let started = f.start();
    let passed = f.review("passed");
    assert_eq!(passed.context.before, started.context.before);
    assert_eq!(
        passed.context.before.as_ref().unwrap().revision_id,
        passed.context.after.as_ref().unwrap().revision_id
    );
    assert_eq!(f.count("novel_manuscript_revisions"), 1);
    assert_eq!(f.snapshot().verification_state, "passed");
}

#[test]
fn legacy_in_progress_issue_can_explicitly_capture_its_first_revision_cycle() {
    let f = Fixture::new();
    f.manual("accepted");
    f.manual("in_progress");
    assert!(f.snapshot().active_cycle_no.is_none());
    let started = f.start();
    assert_eq!(started.from_status, "in_progress");
    assert_eq!(started.to_status, "in_progress");
    assert_eq!(started.cycle_no, 1);
    assert_eq!(f.snapshot().entries.len(), 1);
    f.review("passed");
    assert_eq!(f.snapshot().verification_state, "passed");
}
