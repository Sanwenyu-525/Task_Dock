use super::*;
use std::sync::{Arc, Barrier};

#[test]
fn concurrent_confirmation_creates_once_and_replays_without_duplicate_audit_or_receipt() {
    let db = Arc::new(database());
    let input = Arc::new(input());
    let confirmation = Arc::new(confirmation(&preview(&db, &input)));
    let before = state(&db);
    let barrier = Arc::new(Barrier::new(3));
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let db = Arc::clone(&db);
            let input = Arc::clone(&input);
            let confirmation = Arc::clone(&confirmation);
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                barrier.wait();
                create_issue_for_lifecycle_at(
                    &db,
                    "a",
                    "current",
                    &input,
                    Some(&confirmation),
                    now(),
                )
            })
        })
        .collect();
    barrier.wait();
    let results: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap().unwrap())
        .collect();
    assert_eq!(results[0].issue.id, results[1].issue.id);
    assert_eq!(
        results
            .iter()
            .filter(|result| result.idempotent_replay)
            .count(),
        1
    );
    let after = state(&db);
    assert_eq!(after.tables[0].len(), before.tables[0].len() + 1);
    assert_eq!(after.tables[1].len(), before.tables[1].len() + 1);
    assert_eq!(after.tables[7].len(), before.tables[7].len() + 1);
    assert_eq!(&after.tables[2..7], &before.tables[2..7]);
    let audit_count: i64 = db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT COUNT(*) FROM collab_audit WHERE project_id='current' AND entity_kind='issue' AND entity_id=?1 AND action='create'",
            [&results[0].issue.id],
            |row| row.get(0),
        )?)
    }).unwrap();
    assert_eq!(audit_count, 1);
}

#[test]
fn receipt_failure_rolls_back_the_issue_and_audit_then_allows_the_same_request_to_retry() {
    let db = database();
    let input = input();
    let confirmation = confirmation(&preview(&db, &input));
    execute(
        &db,
        "CREATE TEMP TRIGGER reject_intake_receipt
        BEFORE INSERT ON development_lifecycle_operations
        BEGIN SELECT RAISE(ABORT, 'forced intake receipt failure'); END;",
    );
    let before = state(&db);
    let error =
        create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now())
            .unwrap_err();
    assert!(error.to_string().contains("forced intake receipt failure"));
    let after = state(&db);
    assert_eq!(after.tables, before.tables, "需求、审计和回执必须一起回滚");
    assert!(
        after.total_changes > before.total_changes,
        "故障必须发生在需求和审计实际写入之后"
    );

    execute(&db, "DROP TRIGGER reject_intake_receipt");
    let created =
        create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now())
            .unwrap();
    assert!(!created.idempotent_replay);
    let after_retry = state(&db);
    assert_eq!(after_retry.tables[0].len(), before.tables[0].len() + 1);
    assert_eq!(after_retry.tables[1].len(), before.tables[1].len() + 1);
    assert_eq!(after_retry.tables[7].len(), before.tables[7].len() + 1);
    assert_eq!(&after_retry.tables[2..7], &before.tables[2..7]);
}

#[test]
fn fresh_preview_in_the_other_protocol_cannot_reuse_a_committed_request_key() {
    use task_dock_lib::commands::development_lifecycle_actions::{
        legacy_create_issue_for_lifecycle, legacy_preview_issue_for_lifecycle,
        LifecycleIssuePreviews,
    };

    for legacy_first in [true, false] {
        let db = database();
        let signed = input();
        let key = signed.client_request_id.as_deref().unwrap();
        let legacy = IssueInput {
            client_request_id: None,
            ..signed.clone()
        };
        let previews = LifecycleIssuePreviews::default();
        let submit = |use_legacy: bool| {
            if use_legacy {
                let reviewed =
                    legacy_preview_issue_for_lifecycle(&db, &previews, "a", "current", &legacy)
                        .unwrap();
                legacy_create_issue_for_lifecycle(
                    &db,
                    &previews,
                    "a",
                    "current",
                    &legacy,
                    key,
                    &reviewed.preview_id,
                    true,
                )
            } else {
                let proof = confirmation(&preview(&db, &signed));
                create_issue_for_lifecycle_at(&db, "a", "current", &signed, Some(&proof), now())
            }
        };
        let before = state(&db);
        let first = submit(legacy_first).unwrap();
        let committed = state(&db);
        assert_eq!(committed.tables[8].len(), before.tables[8].len() + 1);
        assert!(matches!(submit(!legacy_first), Err(AppError::Conflict(_))));
        assert_eq!(state(&db), committed);
        let replay = submit(legacy_first).unwrap();
        assert!(replay.idempotent_replay);
        assert_eq!(replay.issue.id, first.issue.id);
        assert_eq!(state(&db), committed);
    }
}
