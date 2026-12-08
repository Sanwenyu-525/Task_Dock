use super::*;

#[test]
fn human_review_cycle_legible_after_full_and_quick_restore() {
    let f = converted_fixture();
    let actor = Principal::local(Source::Ui);
    let current = || review::review_workflow_snapshot_impl(&f.db, &f.project, &f.issue).unwrap();
    let before = current();
    let evidence = before.current_evidence.unwrap();
    let started = review::review_workflow_start_impl(
        &f.db,
        &f.project,
        review::ReviewWorkflowStartInput {
            issue_id: f.issue.clone(),
            expected_issue_revision: before.issue_revision,
            chapter_id: f.chapter.clone(),
            expected_chapter_revision: evidence.chapter_revision,
            expected_content_sha256: evidence.content_sha256,
            assignee_label: Some("校对甲".into()),
            reason: "校对原稿".into(),
            request_id: "review-backup-start".into(),
            confirm: true,
        },
        &actor,
    )
    .unwrap();
    project_workspace::novel_chapter_save_content_impl(
        &f.db,
        &f.chapter,
        "核对更正后的正式正文".into(),
    )
    .unwrap();
    let after = current().current_evidence.unwrap();
    let saved = review::review_workflow_review_impl(
        &f.db,
        &f.project,
        review::ReviewWorkflowReviewInput {
            issue_id: f.issue.clone(),
            cycle_no: started.cycle_no,
            expected_issue_revision: started.issue_revision,
            chapter_id: f.chapter.clone(),
            expected_chapter_revision: after.chapter_revision,
            expected_content_sha256: after.content_sha256,
            outcome: "passed".into(),
            conclusion: "按原证据逐项核对通过".into(),
            observation_id: None,
            request_id: "review-backup-pass".into(),
            confirm: true,
        },
        &actor,
    )
    .unwrap();
    let before_id = saved.context.before.as_ref().unwrap().revision_id.clone();
    let after_id = saved.context.after.as_ref().unwrap().revision_id.clone();
    assert_ne!(before_id, after_id);
    let expected = serde_json::to_value(current()).unwrap();
    assert_eq!(expected["verificationState"], "passed");
    let root = Scratch(temp_dir("v153-review-cycle"));
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let bundle = root.0.join(format!("{}.jsonl", kind.as_str()));
        let written = write_bundle(&f.db, BackupSources::default(), &bundle, kind).unwrap();
        assert_eq!(
            written.counts["novel_review_issue_history"].as_u64(),
            Some(3)
        );
        let target_root = root.0.join(kind.as_str());
        std::fs::create_dir(&target_root).unwrap();
        let target_path = target_root.join("task-dock.db");
        let target = Db::open(&target_path).unwrap();
        let options = RestoreOptions {
            allow_partial: kind == BackupKind::Quick,
            ..Default::default()
        };
        assert_eq!(
            restore_bundle(&target_root, &target, &bundle, &options)
                .unwrap()
                .state,
            RestoreState::Completed
        );
        drop(target);
        let reopened = Db::open(&target_path).unwrap();
        let snapshot =
            review::review_workflow_snapshot_impl(&reopened, &f.project, &f.issue).unwrap();
        assert_eq!(serde_json::to_value(snapshot).unwrap(), expected);
        assert_eq!(
            review::revision_get_impl(&reopened, &f.project, &before_id)
                .unwrap()
                .content,
            BODY
        );
        assert_eq!(
            review::revision_get_impl(&reopened, &f.project, &after_id)
                .unwrap()
                .content,
            "核对更正后的正式正文"
        );
    }
}
