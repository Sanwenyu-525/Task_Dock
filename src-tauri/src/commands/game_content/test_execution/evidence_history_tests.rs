use super::*;
use crate::commands::game_content::test_execution::game_test_execution_run_impl;
use crate::commands::game_content::test_execution::tests::Fixture;

fn check(f: &Fixture) -> GameArtifactCheck {
    GameArtifactCheck {
        id: Some("shared-observation".into()),
        status: "available".into(),
        reason: "产物 SHA-256 与原始回执一致".into(),
        checked_at: Some("2030-01-01T00:00:00Z".into()),
        source: "local_sha256".into(),
        original_sha256: f.sha.clone(),
        current_sha256: Some(f.sha.clone()),
        artifact_path: "private/path/candidate.bin".into(),
        executor_id: EXECUTOR_ID.into(),
    }
}

fn run(f: &Fixture, request: &str) -> String {
    f.request(request);
    game_test_execution_run_impl(&f.db, &f.project, request)
        .unwrap()
        .receipt
        .unwrap()
        .run_id
}

#[test]
fn check_history_deduplicates_each_run_without_overwriting_execution_facts() {
    let f = Fixture::new();
    let first = run(&f, "history-first");
    let second = run(&f, "history-second");
    let check = check(&f);
    f.db.with_transaction(|conn| {
        let before: String = conn.query_row(
            "SELECT json_group_array(json_array(q.id,q.payload_hash,q.status,e.run_id,
                 e.actual_sha256,e.reason,e.completed_at))
             FROM game_test_execution_requests q
             JOIN game_test_execution_receipts e ON e.execution_id=q.id AND e.project_id=q.project_id
             WHERE q.project_id=?1 ORDER BY q.id",
            [&f.project],
            |row| row.get(0),
        )?;
        record_check_in_conn(conn, &f.project, &first, &check)?;
        let mut replay = check.clone();
        replay.source = "cache".into();
        record_check_in_conn(conn, &f.project, &first, &replay)?;
        record_check_in_conn(conn, &f.project, &second, &check)?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM project_events WHERE project_id=?1 AND kind=?2
               AND json_extract(payload_json,'$.check.id')=?3",
            params![f.project, EVENT_KIND, check.id],
            |row| row.get(0),
        )?;
        assert_eq!(count, 2, "同一次文件观察可关联两个运行，每个运行只追加一次");
        let payload: String = conn.query_row(
            "SELECT payload_json FROM project_events WHERE project_id=?1 AND kind=?2
               AND json_extract(payload_json,'$.runId')=?3
               AND json_extract(payload_json,'$.check.id')=?4",
            params![f.project, EVENT_KIND, first, check.id],
            |row| row.get(0),
        )?;
        assert!(!payload.contains("private/path"));
        assert!(!payload.contains("artifactPath"));
        assert!(!payload.contains("identity"));
        let saved: CheckEvent = serde_json::from_str(&payload)?;
        assert_eq!(saved.check.source, "local_sha256");
        assert_eq!(saved.check.checked_at, check.checked_at.as_deref().unwrap());
        let after: String = conn.query_row(
            "SELECT json_group_array(json_array(q.id,q.payload_hash,q.status,e.run_id,
                 e.actual_sha256,e.reason,e.completed_at))
             FROM game_test_execution_requests q
             JOIN game_test_execution_receipts e ON e.execution_id=q.id AND e.project_id=q.project_id
             WHERE q.project_id=?1 ORDER BY q.id",
            [&f.project],
            |row| row.get(0),
        )?;
        assert_eq!(before, after);
        Ok(())
    }).unwrap();
}

#[test]
fn historical_available_is_only_audit_and_remains_readable_after_archive() {
    let f = Fixture::new();
    let run = run(&f, "history-audit");
    let check = check(&f);
    f.db.with_transaction(|conn| record_check_in_conn(conn, &f.project, &run, &check))
        .unwrap();
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id=?1",
            [&f.project],
        )?;
        let history = latest_check_in_conn(conn, &f.project, &run)?.unwrap();
        assert_eq!(history.status, "untrusted");
        assert_eq!(history.source, "history");
        assert!(history.reason.contains("available"));
        assert_eq!(history.checked_at, check.checked_at);
        assert_eq!(history.original_sha256, f.sha);
        assert!(history.artifact_path.is_empty());
        assert!(record_check_in_conn(conn, &f.project, &run, &check).is_err());
        assert!(latest_check_in_conn(conn, &f.project, "no-history")?.is_none());
        Ok(())
    })
    .unwrap();
}

#[test]
fn history_requires_same_project_receipt_and_original_digest() {
    let f = Fixture::new();
    let run = run(&f, "history-binding");
    let check = check(&f);
    f.db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects (id,name,kind,created_at,updated_at)
             VALUES ('foreign-history','foreign','game','2030-01-01','2030-01-01')",
            [],
        )?;
        assert!(record_check_in_conn(conn, &f.project, "missing-run", &check).is_err());
        assert!(record_check_in_conn(conn, "foreign-history", &run, &check).is_err());
        let mut wrong = check.clone();
        wrong.original_sha256 = "0".repeat(64);
        assert!(matches!(
            record_check_in_conn(conn, &f.project, &run, &wrong),
            Err(AppError::Conflict(_))
        ));
        wrong = check.clone();
        wrong.executor_id = "caller-claimed-executor".into();
        assert!(matches!(
            record_check_in_conn(conn, &f.project, &run, &wrong),
            Err(AppError::Conflict(_))
        ));
        assert!(latest_check_in_conn(conn, &f.project, "missing-run")?.is_none());
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_request_digest_cannot_substitute_for_an_unreadable_artifact_in_history() {
    let f = Fixture::new();
    f.request("unreadable");
    std::fs::remove_file(f.root.join("candidate.bin")).unwrap();
    let receipt = game_test_execution_run_impl(&f.db, &f.project, "unreadable")
        .unwrap()
        .receipt
        .unwrap();
    assert_eq!(receipt.result, "blocked");
    f.db.with_transaction(|conn| {
        assert!(matches!(
            record_check_in_conn(conn, &f.project, &receipt.run_id, &check(&f)),
            Err(AppError::NotFound(_))
        ));
        assert!(latest_check_in_conn(conn, &f.project, &receipt.run_id)?.is_none());
        Ok(())
    })
    .unwrap();
}

#[test]
fn derived_status_without_an_observation_id_or_time_does_not_create_history() {
    let f = Fixture::new();
    let run = run(&f, "history-no-observation");
    let mut check = check(&f);
    check.id = None;
    f.db.with_transaction(|conn| {
        let before: i64 =
            conn.query_row("SELECT COUNT(*) FROM project_events", [], |row| row.get(0))?;
        record_check_in_conn(conn, &f.project, &run, &check)?;
        check.id = Some("no-time".into());
        check.checked_at = None;
        record_check_in_conn(conn, &f.project, &run, &check)?;
        let after: i64 =
            conn.query_row("SELECT COUNT(*) FROM project_events", [], |row| row.get(0))?;
        assert_eq!(before, after);
        Ok(())
    })
    .unwrap();
}
