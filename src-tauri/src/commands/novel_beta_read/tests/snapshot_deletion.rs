use super::*;
use crate::commands::novel_exports::get_export_impl;
use crate::commands::novel_revisions::{
    revision_create_impl, revision_delete_checked_impl, revision_delete_impl,
    revision_delete_in_conn, revision_get_impl, revision_read_impl, ManuscriptAction,
};
use crate::error::AppError;
use serde_json::Value;

fn older_export_revision(f: &Fixture) -> String {
    novel_chapter_save_content_impl(&f.db, &f.first, "作者已修订的当前稿".into()).unwrap();
    revision_create_impl(
        &f.db,
        &f.project,
        &f.first,
        serde_json::from_value(json!({"source":"manual","note":"后续修订"})).unwrap(),
    )
    .unwrap();
    original_revision(f, &f.first)
}

fn preview(f: &Fixture, revision: &str) -> Value {
    revision_read_impl(&f.db, &f.project, revision, Some(ManuscriptAction::Delete)).unwrap()
}

fn checked_delete(f: &Fixture, revision: &str, value: &Value) -> crate::error::AppResult<()> {
    revision_delete_checked_impl(
        &f.db,
        &f.project,
        revision,
        value["target"]["revision"].as_i64(),
        value["chapter"]["historyRevision"].as_i64(),
        value["previewHash"].as_str(),
    )
}

#[test]
fn delete_preview_counts_exact_delivery_dependencies_and_invalidates_old_preview() {
    let f = fixture();
    let revision = older_export_revision(&f);
    let before = preview(&f, &revision);
    assert_eq!(before["impact"]["canDelete"], true);
    assert_eq!(before["impact"]["exportReferencesRetained"], 1);
    assert_eq!(before["impact"]["betaFeedbackReferences"], 0);
    let round = round(&f);
    let pending = feedback(&f, &round, Some(&f.first));
    let book = feedback(&f, &round, None);
    feedback(&f, &round, Some(&f.second));
    let after = preview(&f, &revision);
    assert_eq!(after["impact"]["canDelete"], false);
    assert_eq!(after["impact"]["pendingBetaFeedbackBlocked"], 1);
    assert_eq!(after["impact"]["betaFeedbackReferences"], 2);
    assert_eq!(after["exportBindings"][0]["id"], f.export.record.id);
    let bindings = after["betaReadBindings"].as_array().unwrap();
    let chapter = bindings.iter().find(|row| row["id"] == pending.id).unwrap();
    assert_eq!(chapter["blocksDelete"], true);
    assert_eq!(chapter["reader"], "读者甲");
    assert_eq!(chapter["chapterTitle"], "交付时首章");
    assert_eq!(
        bindings.iter().find(|row| row["id"] == book.id).unwrap()["blocksDelete"],
        false
    );
    assert!(matches!(
        checked_delete(&f, &revision, &before),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        checked_delete(&f, &revision, &after),
        Err(AppError::Validation(_))
    ));
    assert!(revision_get_impl(&f.db, &f.project, &revision).is_ok());
    assert_eq!(count(&f.db, "novel_beta_read_feedback"), 3);
}

#[test]
fn pending_chapter_feedback_blocks_legacy_and_cli_connection_delete_paths() {
    let f = fixture();
    let revision = older_export_revision(&f);
    let round = round(&f);
    feedback(&f, &round, Some(&f.first));
    let count_before = count(&f.db, "novel_manuscript_revisions");
    let error = revision_delete_impl(&f.db, &f.project, &revision).unwrap_err();
    assert!(matches!(error, AppError::Validation(ref message) if message.contains("1 条待转换")));
    let error =
        f.db.with_transaction(|conn| {
            revision_delete_in_conn(
                conn,
                &f.project,
                &revision,
                None,
                None,
                &Principal::local(Source::Cli),
            )
        })
        .unwrap_err();
    assert!(matches!(error, AppError::Validation(_)));
    assert_eq!(count(&f.db, "novel_manuscript_revisions"), count_before);
    assert!(snapshot_impl(&f.db, &f.project).unwrap().feedback[0].source_available);
}

#[test]
fn converted_feedback_releases_snapshot_but_keeps_original_delivery_and_provenance() {
    let f = fixture();
    let revision = older_export_revision(&f);
    let round = round(&f);
    let pending = feedback(&f, &round, Some(&f.first));
    let book = feedback(&f, &round, None);
    let blocked = preview(&f, &revision);
    let review = review(&f, "book", None);
    let converted = feedback_convert_impl(&f.db, &f.project, &pending.id, &review).unwrap();
    let allowed = preview(&f, &revision);
    assert_eq!(allowed["impact"]["canDelete"], true);
    assert_eq!(allowed["impact"]["pendingBetaFeedbackBlocked"], 0);
    assert_eq!(allowed["impact"]["reviewReferencesCleared"], 1);
    assert_eq!(allowed["impact"]["betaFeedbackReferences"], 2);
    assert!(matches!(
        checked_delete(&f, &revision, &blocked),
        Err(AppError::Conflict(_))
    ));
    checked_delete(&f, &revision, &allowed).unwrap();
    let historical = get_export_impl(&f.db, &f.project, &f.export.record.id).unwrap();
    let original = historical
        .chapters
        .iter()
        .find(|row| row.chapter_id == f.first)
        .unwrap();
    assert_eq!(original.revision_id, revision);
    assert_eq!(original.revision_no, 1);
    assert_eq!(original.chapter_title, "交付时首章");
    assert!(issue(&f, &converted.issue_id).revision_id.is_none());
    let source = issue_source_impl(&f.db, &f.project, &converted.issue_id)
        .unwrap()
        .unwrap();
    assert_eq!(source.feedback_id, pending.id);
    assert_eq!(source.revision_no, Some(1));
    assert_eq!(source.export_id, f.export.record.id);
    assert!(
        !feedback_convert_impl(&f.db, &f.project, &pending.id, &review)
            .unwrap()
            .created
    );
    assert!(
        feedback_convert_impl(&f.db, &f.project, &book.id, &review)
            .unwrap()
            .created
    );
    assert_eq!(count(&f.db, "novel_review_issues"), 2);
    let reopened = snapshot_impl(&f.db, &f.project).unwrap();
    let original_feedback = reopened
        .feedback
        .iter()
        .find(|row| row.id == pending.id)
        .unwrap();
    assert!(original_feedback.issue_available);
    assert!(!original_feedback.source_available);
}

#[test]
fn removing_pending_feedback_releases_snapshot_and_invalidates_blocked_preview() {
    let f = fixture();
    let revision = older_export_revision(&f);
    let round = round(&f);
    let pending = feedback(&f, &round, Some(&f.first));
    let blocked = preview(&f, &revision);
    f.db.with_transaction(|conn| {
        conn.execute(
            "DELETE FROM novel_beta_read_feedback WHERE id=?1",
            [&pending.id],
        )?;
        Ok(())
    })
    .unwrap();
    let allowed = preview(&f, &revision);
    assert_eq!(allowed["impact"]["canDelete"], true);
    assert_eq!(allowed["impact"]["pendingBetaFeedbackBlocked"], 0);
    assert!(matches!(
        checked_delete(&f, &revision, &blocked),
        Err(AppError::Conflict(_))
    ));
    checked_delete(&f, &revision, &allowed).unwrap();
    assert_eq!(count(&f.db, "novel_exports"), 1);
}

#[test]
fn book_feedback_and_other_chapter_feedback_do_not_block_older_snapshot_deletion() {
    let f = fixture();
    let revision = older_export_revision(&f);
    let round = round(&f);
    let book = feedback(&f, &round, None);
    let other_chapter = feedback(&f, &round, Some(&f.second));
    let allowed = preview(&f, &revision);
    assert_eq!(allowed["impact"]["canDelete"], true);
    assert_eq!(allowed["impact"]["betaFeedbackReferences"], 1);
    assert_eq!(allowed["impact"]["pendingBetaFeedbackBlocked"], 0);
    revision_delete_impl(&f.db, &f.project, &revision).unwrap();
    let review = review(&f, "book", None);
    for row in [book, other_chapter] {
        assert!(
            feedback_convert_impl(&f.db, &f.project, &row.id, &review)
                .unwrap()
                .created
        );
    }
    assert_eq!(count(&f.db, "novel_review_issues"), 2);
}
