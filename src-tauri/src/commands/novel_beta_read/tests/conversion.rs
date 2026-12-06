use super::*;

#[test]
fn original_feedback_preserves_surrounding_whitespace() {
    let f = fixture();
    let round = round(&f);
    let original = "  第一行\n    缩进的第二行  ";
    let row =
        feedback_create_impl(&f.db, &f.project, &round.id, None, "原始试读意见", original).unwrap();
    assert_eq!(row.body, original);
    assert_eq!(
        snapshot_impl(&f.db, &f.project).unwrap().feedback[0].body,
        original
    );
}

#[test]
fn conversion_uses_original_export_revision_and_is_idempotent() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, Some(&f.first));
    let review = review(&f, "chapter", Some(&f.first));
    novel_chapter_save_content_impl(&f.db, &f.first, "作者已经写了新稿".into()).unwrap();
    let original = original_revision(&f, &f.first);
    let saved = feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).unwrap();
    assert!(saved.created);
    let issue = issue(&f, &saved.issue_id);
    assert_eq!(issue.source, "human");
    assert_eq!(issue.status, "open");
    assert_eq!(issue.title, feedback.title);
    assert_eq!(issue.description, feedback.body);
    assert_eq!(issue.chapter_id.as_deref(), Some(f.first.as_str()));
    assert_eq!(issue.revision_id.as_deref(), Some(original.as_str()));
    assert_eq!(issue.source_detail, format!("试读反馈：{}", feedback.id));
    assert!(issue.revision > 0);
    assert_eq!(count(&f.db, "novel_review_issue_history"), 1);
    let again = feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).unwrap();
    assert!(!again.created);
    assert_eq!(again.issue_id, saved.issue_id);
    assert_eq!(count(&f.db, "novel_review_issues"), 1);
    assert_eq!(count(&f.db, "novel_review_issue_history"), 1);
    let snapshot = snapshot_impl(&f.db, &f.project).unwrap();
    assert_eq!(snapshot.rounds[0].export_id, f.export.record.id);
    assert_eq!(
        snapshot.feedback[0].issue_id.as_deref(),
        Some(saved.issue_id.as_str())
    );
    assert!(snapshot.feedback[0].source_available);
    assert!(snapshot.feedback[0].issue_available);
    let source = issue_source_impl(&f.db, &f.project, &saved.issue_id)
        .unwrap()
        .unwrap();
    assert_eq!(source.feedback_id, feedback.id);
    assert_eq!(source.round_id, round.id);
    assert_eq!(source.reader, "读者甲");
    assert_eq!(source.chapter_title, "交付时首章");
    assert_eq!(source.revision_no, Some(1));
}

#[test]
fn book_feedback_requires_book_round_and_does_not_choose_a_chapter() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, None);
    let scoped = review(&f, "chapter", Some(&f.first));
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &scoped).is_err());
    let scoped = review(&f, "volume", Some(&f.volume));
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &scoped).is_err());
    let book = review(&f, "book", None);
    let saved = feedback_convert_impl(&f.db, &f.project, &feedback.id, &book).unwrap();
    let issue = issue(&f, &saved.issue_id);
    assert!(issue.chapter_id.is_none());
    assert!(issue.revision_id.is_none());
    let source = issue_source_impl(&f.db, &f.project, &saved.issue_id)
        .unwrap()
        .unwrap();
    assert!(source.revision_no.is_none());
    assert!(source.chapter_title.is_empty());
}

#[test]
fn chapter_feedback_accepts_book_or_matching_volume_but_not_another_chapter() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, Some(&f.first));
    let other = review(&f, "chapter", Some(&f.second));
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &other).is_err());
    let volume = review(&f, "volume", Some(&f.volume));
    feedback_convert_impl(&f.db, &f.project, &feedback.id, &volume).unwrap();
    let next = super::feedback(&f, &round, Some(&f.second));
    assert!(feedback_convert_impl(&f.db, &f.project, &next.id, &volume).is_err());
    let book = review(&f, "book", None);
    feedback_convert_impl(&f.db, &f.project, &next.id, &book).unwrap();
    assert!(feedback_convert_impl(&f.db, &f.project, &next.id, &volume).is_err());
}

#[test]
fn failure_to_bind_feedback_rolls_back_issue_history_and_aggregate_revision() {
    let f = fixture();
    let round = round(&f);
    let feedback = feedback(&f, &round, Some(&f.first));
    let review = review(&f, "book", None);
    let before: i64 =
        f.db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT revision FROM agent_resource_revisions
            WHERE resource_kind='novel.review_round' AND resource_id=?1",
                [&review],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    f.db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER beta_test_bind_failure BEFORE UPDATE ON novel_beta_read_feedback
            BEGIN SELECT RAISE(ABORT, '绑定失败'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(feedback_convert_impl(&f.db, &f.project, &feedback.id, &review).is_err());
    assert_eq!(count(&f.db, "novel_review_issues"), 0);
    assert_eq!(count(&f.db, "novel_review_issue_history"), 0);
    let after: i64 =
        f.db.with_read(|conn| {
            Ok(conn.query_row(
                "SELECT revision FROM agent_resource_revisions
            WHERE resource_kind='novel.review_round' AND resource_id=?1",
                [&review],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(before, after);
    assert!(snapshot_impl(&f.db, &f.project).unwrap().feedback[0]
        .issue_id
        .is_none());
}
