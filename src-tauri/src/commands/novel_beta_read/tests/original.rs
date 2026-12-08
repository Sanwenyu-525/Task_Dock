use super::*;
use crate::commands::novel_revisions::{
    review_workflow_evidence_impl, review_workflow_review_impl, review_workflow_snapshot_impl,
    review_workflow_start_impl, ReviewWorkflowReviewInput, ReviewWorkflowStartInput,
};
use crate::commands::project_workspace::chapter_merge::{
    novel_chapter_merge_apply_impl, novel_chapter_merge_preview_impl, NovelChapterMergeInput,
};

#[test]
fn original_snapshot_uses_export_identity_after_rename_and_current_edit_without_file() {
    let f = fixture();
    let round = round(&f);
    novel_chapter_save_impl(
        &f.db,
        Some(f.first.clone()),
        f.project.clone(),
        Some(f.volume.clone()),
        "现章名".into(),
        None,
    )
    .unwrap();
    novel_chapter_save_content_impl(&f.db, &f.first, "最新正文".into()).unwrap();
    fs::remove_file(&f.export.record.file_path).unwrap();
    let original = original_get_impl(&f.db, &f.project, &round.id, &f.first).unwrap();
    assert_eq!(original.chapter_title, "交付时首章");
    assert_eq!(original.current_chapter_title.as_deref(), Some("现章名"));
    assert_eq!(original.content.as_deref(), Some("原稿第一章"));
    assert_eq!(original.revision_id, original_revision(&f, &f.first));
    assert_eq!(original.read_from.as_deref(), Some("snapshot"));
    assert_eq!(original.chapter_state, "active");
    assert!(original.unavailable_reason.is_none());
}

#[test]
fn deleted_original_is_read_from_exact_unicode_manifest_without_rebinding_same_title() {
    let f = fixture();
    let body = "  原稿😀\r\n交付时次章\n\n第一卷\n\n同名章\n\n正文结尾  \n";
    novel_chapter_save_content_impl(&f.db, &f.first, body.into()).unwrap();
    let other_volume =
        novel_volume_save_impl(&f.db, None, f.project.clone(), "第一卷".into(), Some(1))
            .unwrap()
            .id;
    let twin = chapter(
        &f.db,
        &f.project,
        Some(&other_volume),
        "交付时首章",
        "同名章的另一正文😀",
    );
    let export = create_export_impl(&f.db, &f.project, &Principal::local(Source::Ui)).unwrap();
    let round = round_create_impl(&f.db, &f.project, &export.record.id, "读者").unwrap();
    let pending = feedback(&f, &round, Some(&f.first));
    f.db.with_conn(|conn| {
        conn.execute("DELETE FROM novel_chapters WHERE id=?1", [&f.first])?;
        Ok(())
    })
    .unwrap();
    let replacement = chapter(&f.db, &f.project, None, "交付时首章", "新章正文");
    let revisions_before = count(&f.db, "novel_manuscript_revisions");
    let original = original_get_impl(&f.db, &f.project, &round.id, &f.first).unwrap();
    assert_eq!(original.content.as_deref(), Some(body));
    assert_eq!(original.read_from.as_deref(), Some("export_file"));
    assert_eq!(original.chapter_state, "deleted");
    assert!(original.current_chapter_title.is_none());
    assert_eq!(original.chapter_id, f.first);
    assert_eq!(
        original_get_impl(&f.db, &f.project, &round.id, &twin)
            .unwrap()
            .content
            .as_deref(),
        Some("同名章的另一正文😀")
    );
    assert!(original_get_impl(&f.db, &f.project, &round.id, &replacement).is_err());
    let review = review(&f, "book", None);
    assert!(feedback_convert_impl(&f.db, &f.project, &pending.id, &review).is_err());
    assert_eq!(count(&f.db, "novel_review_issues"), 0);
    assert_eq!(count(&f.db, "novel_manuscript_revisions"), revisions_before);
}

#[test]
fn original_unavailable_keeps_metadata_and_archive_read_with_project_isolation() {
    let f = fixture();
    let round = round(&f);
    f.db.with_conn(|conn| {
        conn.execute("DELETE FROM novel_chapters WHERE id=?1", [&f.first])?;
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&f.project],
        )?;
        Ok(())
    })
    .unwrap();
    let mut text = fs::read(&f.export.record.file_path).unwrap();
    text[0] ^= 1;
    fs::write(&f.export.record.file_path, &text).unwrap();
    let original = original_get_impl(&f.db, &f.project, &round.id, &f.first).unwrap();
    assert!(original.content.is_none());
    assert!(original.read_from.is_none());
    assert!(original.unavailable_reason.unwrap().contains("校验失败"));
    assert_eq!(original.chapter_title, "交付时首章");
    assert_eq!(original.revision_no, 1);
    fs::remove_file(&f.export.record.file_path).unwrap();
    assert!(original_get_impl(&f.db, &f.project, &round.id, &f.first)
        .unwrap()
        .content
        .is_none());
    let other = project(&f.db, "另一作品", "novel");
    assert!(original_get_impl(&f.db, &other, &round.id, &f.first).is_err());
}

#[test]
fn merged_source_keeps_original_read_and_replay_but_blocks_new_conversion_and_workflow() {
    let f = fixture();
    let round = round(&f);
    let converted = feedback(&f, &round, Some(&f.first));
    let pending = feedback(&f, &round, Some(&f.first));
    let review = review(&f, "book", None);
    let saved = feedback_convert_impl(&f.db, &f.project, &converted.id, &review).unwrap();
    let evidence = review_workflow_evidence_impl(&f.db, &f.project, &saved.issue_id)
        .unwrap()
        .unwrap();
    let input = ReviewWorkflowStartInput {
        issue_id: saved.issue_id.clone(),
        expected_issue_revision: issue(&f, &saved.issue_id).revision,
        chapter_id: f.first.clone(),
        expected_chapter_revision: evidence.chapter_revision,
        expected_content_sha256: evidence.content_sha256.clone(),
        assignee_label: Some("作者".into()),
        reason: "修订原反馈".into(),
        request_id: "before-merge".into(),
        confirm: true,
    };
    review_workflow_start_impl(&f.db, &f.project, input, &Principal::local(Source::Ui)).unwrap();
    let merge = NovelChapterMergeInput {
        target_chapter_id: f.second.clone(),
        source_chapter_id: f.first.clone(),
    };
    let preview = novel_chapter_merge_preview_impl(&f.db, &f.project, merge.clone()).unwrap();
    novel_chapter_merge_apply_impl(&f.db, &f.project, merge, &preview.preview_hash).unwrap();
    let original = original_get_impl(&f.db, &f.project, &round.id, &f.first).unwrap();
    assert_eq!(original.chapter_state, "merged");
    assert_eq!(
        original.merged_target_chapter_id.as_deref(),
        Some(f.second.as_str())
    );
    assert_eq!(original.content.as_deref(), Some("原稿第一章"));
    assert!(feedback_convert_impl(&f.db, &f.project, &pending.id, &review).is_err());
    assert!(
        !feedback_convert_impl(&f.db, &f.project, &converted.id, &review)
            .unwrap()
            .created
    );
    assert!(snapshot_impl(&f.db, &f.project)
        .unwrap()
        .feedback
        .iter()
        .all(|row| !row.source_available));
    assert!(
        review_workflow_evidence_impl(&f.db, &f.project, &saved.issue_id)
            .unwrap()
            .is_none()
    );
    let workflow = review_workflow_snapshot_impl(&f.db, &f.project, &saved.issue_id).unwrap();
    assert!(workflow.current_evidence.is_none());
    assert!(workflow.entries.iter().any(|row| row.before_available));
    let histories_before = count(&f.db, "novel_review_issue_history");
    let review_input = ReviewWorkflowReviewInput {
        issue_id: saved.issue_id.clone(),
        cycle_no: workflow.current_cycle_no,
        expected_issue_revision: workflow.issue_revision,
        chapter_id: f.first.clone(),
        expected_chapter_revision: evidence.chapter_revision,
        expected_content_sha256: evidence.content_sha256,
        outcome: "passed".into(),
        conclusion: "尝试将冻结原稿记为当前稿通过".into(),
        observation_id: None,
        request_id: "after-merge".into(),
        confirm: true,
    };
    assert!(review_workflow_review_impl(
        &f.db,
        &f.project,
        review_input,
        &Principal::local(Source::Ui)
    )
    .is_err());
    assert_eq!(count(&f.db, "novel_review_issue_history"), histories_before);
    let source = issue_source_impl(&f.db, &f.project, &saved.issue_id)
        .unwrap()
        .unwrap();
    assert_eq!(source.chapter_id.as_deref(), Some(f.first.as_str()));
    assert_eq!(
        source.revision_id.as_deref(),
        Some(original_revision(&f, &f.first).as_str())
    );
    assert_eq!(
        issue(&f, &saved.issue_id).chapter_id.as_deref(),
        Some(f.first.as_str())
    );
    assert_eq!(count(&f.db, "novel_review_issues"), 1);
}

#[test]
fn valid_export_digest_cannot_override_mismatched_chapter_boundary() {
    let f = fixture();
    let round = round(&f);
    f.db.with_conn(|conn| {
        conn.execute("DELETE FROM novel_chapters WHERE id=?1", [&f.first])?;
        // 模拟损坏备份：文件本身仍是原交付，清单边界不正确。
        conn.execute_batch("DROP TRIGGER novel_export_chapters_immutable;")?;
        conn.execute("UPDATE novel_export_chapters SET char_count=char_count-1 WHERE export_id=?1 AND chapter_id=?2", params![f.export.record.id, f.first])?;
        Ok(())
    }).unwrap();
    let original = original_get_impl(&f.db, &f.project, &round.id, &f.first).unwrap();
    assert!(original.content.is_none());
    assert!(original.unavailable_reason.is_some());
    assert_eq!(original.chapter_state, "deleted");
}
