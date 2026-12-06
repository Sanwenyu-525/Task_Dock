use super::*;
use crate::commands::novel_revisions::review_issue_delete_impl;

#[test]
fn deleting_original_chapter_keeps_converted_provenance_and_blocks_pending_feedback() {
    let f = fixture();
    let round = round(&f);
    let converted = feedback(&f, &round, Some(&f.first));
    let pending = feedback(&f, &round, Some(&f.first));
    let review = review(&f, "book", None);
    let saved = feedback_convert_impl(&f.db, &f.project, &converted.id, &review).unwrap();
    f.db.with_conn(|conn| {
        conn.execute("DELETE FROM novel_chapters WHERE id=?1", [&f.first])?;
        Ok(())
    })
    .unwrap();
    assert!(issue(&f, &saved.issue_id).chapter_id.is_none());
    assert!(issue(&f, &saved.issue_id).revision_id.is_none());
    let source = issue_source_impl(&f.db, &f.project, &saved.issue_id)
        .unwrap()
        .unwrap();
    assert_eq!(source.chapter_title, "交付时首章");
    assert_eq!(source.revision_no, Some(1));
    assert_eq!(source.export_id, f.export.record.id);
    assert!(feedback_convert_impl(&f.db, &f.project, &pending.id, &review).is_err());
    assert!(
        !feedback_convert_impl(&f.db, &f.project, &converted.id, &review)
            .unwrap()
            .created
    );
    let snapshot = snapshot_impl(&f.db, &f.project).unwrap();
    assert!(snapshot.feedback.iter().all(|row| !row.source_available));
    assert_eq!(
        snapshot
            .feedback
            .iter()
            .filter(|row| row.issue_available)
            .count(),
        1
    );
    assert_eq!(snapshot.feedback.len(), 2);
}

#[test]
fn deleted_revision_is_not_replaced_by_latest_and_original_manifest_remains_visible() {
    let f = fixture();
    let round = round(&f);
    let converted = feedback(&f, &round, Some(&f.first));
    let pending = feedback(&f, &round, Some(&f.first));
    let review = review(&f, "book", None);
    let saved = feedback_convert_impl(&f.db, &f.project, &converted.id, &review).unwrap();
    novel_chapter_save_content_impl(&f.db, &f.first, "又一版当前稿".into()).unwrap();
    f.db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM novel_manuscript_revisions WHERE id=?1",
            [original_revision(&f, &f.first)],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(feedback_convert_impl(&f.db, &f.project, &pending.id, &review).is_err());
    let source = issue_source_impl(&f.db, &f.project, &saved.issue_id)
        .unwrap()
        .unwrap();
    assert_eq!(source.revision_no, Some(1));
    assert_eq!(count(&f.db, "novel_review_issues"), 1);
    assert!(!snapshot_impl(&f.db, &f.project).unwrap().feedback[0].source_available);
}

#[test]
fn deleted_converted_issue_keeps_historical_id_and_cannot_be_duplicated() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, None);
    let review = review(&f, "book", None);
    let saved = feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).unwrap();
    review_issue_delete_impl(&f.db, &f.project, &saved.issue_id).unwrap();
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).is_err());
    let row = &snapshot_impl(&f.db, &f.project).unwrap().feedback[0];
    assert_eq!(row.issue_id.as_deref(), Some(saved.issue_id.as_str()));
    assert!(!row.issue_available);
    assert!(issue_source_impl(&f.db, &f.project, &saved.issue_id)
        .unwrap()
        .is_none());
    assert_eq!(count(&f.db, "novel_review_issues"), 0);
}

#[test]
fn editing_review_content_and_source_note_does_not_erase_verified_binding() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, Some(&f.first));
    let review = review(&f, "book", None);
    let saved = feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).unwrap();
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_review_issues SET title='作者的新标题',source_detail='',
            chapter_id=NULL,revision_id=NULL WHERE id=?1",
            [&saved.issue_id],
        )?;
        Ok(())
    })
    .unwrap();
    let source = issue_source_impl(&f.db, &f.project, &saved.issue_id)
        .unwrap()
        .unwrap();
    assert_eq!(source.feedback_id, feedback.id);
    assert_eq!(source.revision_no, Some(1));
    assert_eq!(
        snapshot_impl(&f.db, &f.project).unwrap().feedback[0].title,
        "节奏反馈"
    );
    let other = project(&f.db, "另一作品", "novel");
    assert!(issue_source_impl(&f.db, &other, &saved.issue_id)
        .unwrap()
        .is_none());
}

#[test]
fn a_source_marker_without_persisted_binding_is_not_verified_provenance() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, None);
    let review = review(&f, "book", None);
    let draft = serde_json::from_value(json!({
        "roundId":review,
        "title":"作者手工新建",
        "sourceDetail":format!("试读反馈：{}", feedback.id),
    }))
    .unwrap();
    let manual =
        crate::commands::novel_revisions::review_issue_save_impl(&f.db, &f.project, None, draft)
            .unwrap();
    assert!(issue_source_impl(&f.db, &f.project, &manual.id)
        .unwrap()
        .is_none());
    assert!(snapshot_impl(&f.db, &f.project).unwrap().feedback[0]
        .issue_id
        .is_none());
}
