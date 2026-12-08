use super::*;
use crate::agent_access::{domains::novel, store::NoGuard};

#[test]
fn chapter_and_volume_preview_protect_the_specific_outstanding_reader_notes() {
    let f = fixture();
    let beta = round(&f);
    let first = feedback(&f, &beta, Some(&f.first));
    feedback(&f, &beta, Some(&f.second));
    feedback(&f, &beta, None);
    let author = Principal::local(Source::Ui);
    let preview =
        |kind, id: &str| novel::preview_deletion(&f.db, &author, &f.project, kind, id).unwrap();
    let chapter = preview(novel::DeleteKind::Chapter, &f.first);
    let volume = preview(novel::DeleteKind::Volume, &f.volume);
    assert_eq!(chapter["impact"]["weakInvalid"]["pendingBetaFeedback"], 1);
    assert_eq!(volume["impact"]["weakInvalid"]["pendingBetaFeedback"], 1);
    assert!(!chapter.to_string().contains(&first.body));

    let review_round = review(&f, "book", None);
    let issue = feedback_convert_impl(&f.db, &f.project, &first.id, &review_round).unwrap();
    crate::commands::novel_revisions::review_issue_delete_impl(&f.db, &f.project, &issue.issue_id)
        .unwrap();
    let replacement = feedback(&f, &beta, Some(&f.first));
    let new_chapter = preview(novel::DeleteKind::Chapter, &f.first);
    assert_eq!(chapter["target"], new_chapter["target"]);
    assert_eq!(chapter["impact"], new_chapter["impact"]);
    assert_ne!(chapter["previewHash"], new_chapter["previewHash"]);
    assert_ne!(
        volume["previewHash"],
        preview(novel::DeleteKind::Volume, &f.volume)["previewHash"]
    );
    let input = novel::DeleteInput {
        id: f.first.clone(),
        expected_revision: chapter["target"]["revision"].as_i64().unwrap(),
        preview_hash: chapter["previewHash"].as_str().unwrap().into(),
        confirm: true,
    };
    let error = novel::delete_resource(
        &f.db,
        &author,
        &f.project,
        novel::DeleteKind::Chapter,
        input,
        "stale-feedback-preview",
        &NoGuard,
    )
    .unwrap_err();
    assert!(matches!(error, crate::error::AppError::Conflict(_)));
    let notes = snapshot_impl(&f.db, &f.project).unwrap();
    assert!(notes
        .feedback
        .iter()
        .any(|note| note.id == replacement.id && note.source_available));
}
