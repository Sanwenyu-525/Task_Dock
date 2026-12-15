use super::*;
use rusqlite::types::Value;
use task_dock_lib::collab::issue::load_issue;
use task_dock_lib::commands::development_lifecycle_actions::{
    write_issue_for_lifecycle, LifecycleIssueAction, LifecycleWriteRef,
};

#[path = "triage_history.rs"]
mod history;
#[path = "triage_queue.rs"]
mod queue;

#[derive(Debug, PartialEq)]
struct State {
    total_changes: i64,
    tables: Vec<Vec<Vec<Value>>>,
}

fn state(db: &Db) -> State {
    db.with_conn(|conn| {
        let mut tables = Vec::new();
        for table in ["collab_issues", "collab_audit", "collab_issue_links"] {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))?;
            let columns = stmt.column_count();
            let rows = stmt.query_map([], |row| {
                (0..columns).map(|column| row.get(column)).collect()
            })?;
            tables.push(rows.collect::<rusqlite::Result<Vec<Vec<Value>>>>()?);
        }
        Ok(State {
            total_changes: conn.query_row("SELECT total_changes()", [], |row| row.get(0))?,
            tables,
        })
    })
    .unwrap()
}

fn execute(db: &Db, sql: &str) {
    db.with_transaction(|conn| {
        conn.execute_batch(sql)?;
        Ok(())
    })
    .unwrap();
}

fn target(root: &str, plan: &str, id: &str) -> LifecycleWriteRef {
    serde_json::from_value(serde_json::json!({
        "workspaceProjectId": root, "planningProjectId": plan, "kind": "issue", "id": id,
    }))
    .unwrap()
}

fn record(priority: &str, impact: &str, reason: &str) -> LifecycleIssueAction {
    serde_json::from_value(serde_json::json!({
        "kind":"recordTriage", "priority":priority, "impact":impact, "reason":reason,
    }))
    .unwrap()
}

fn accept() -> LifecycleIssueAction {
    record(
        "P1",
        "影响日常录入和项目验收",
        "本期采纳，优先解决阻塞用户的流程",
    )
}

#[test]
fn record_triage_updates_real_requirement_and_bug_once_with_structured_audit() {
    for kind in ["feature", "bug"] {
        for priority in ["P0", "P1", "P2", "P3"] {
            let db = setup();
            execute(
                &db,
                &format!("UPDATE collab_issues SET kind='{kind}' WHERE id='i1'"),
            );
            let updated = write_issue_for_lifecycle(
                &db,
                &target("a", "current", "i1"),
                1,
                record(
                    priority,
                    "  当前项目的所有用户  ",
                    "  价值与风险已人工核对  ",
                ),
            )
            .unwrap();
            assert_eq!(updated.status, "triaged");
            assert_eq!(updated.priority, priority);
            assert_eq!(updated.impact, "当前项目的所有用户");
            assert_eq!(updated.revision, 2);
            assert_eq!(updated.kind, kind);
            let stored = db.with_conn(|conn| load_issue(conn, "i1")).unwrap();
            assert_eq!(stored.status, updated.status);
            assert_eq!(stored.priority, updated.priority);
            assert_eq!(stored.impact, updated.impact);
            let audit: (String, String, i64, i64, String) = db
                .with_read(|conn| {
                    Ok(conn.query_row(
                        "SELECT actor,actor_kind,revision_before,revision_after,detail_json
                     FROM collab_audit WHERE project_id='current' AND entity_kind='issue'
                     AND entity_id='i1' AND action='triage'",
                        [],
                        |row| {
                            Ok((
                                row.get(0)?,
                                row.get(1)?,
                                row.get(2)?,
                                row.get(3)?,
                                row.get(4)?,
                            ))
                        },
                    )?)
                })
                .unwrap();
            assert_eq!(
                (audit.0.as_str(), audit.1.as_str(), audit.2, audit.3),
                ("local-user", "ui", 1, 2)
            );
            let detail: serde_json::Value = serde_json::from_str(&audit.4).unwrap();
            assert_eq!(detail["from"], "open");
            assert_eq!(detail["to"], "triaged");
            assert_eq!(detail["priorityBefore"], "P2");
            assert_eq!(detail["priority"], priority);
            assert_eq!(detail["impact"], updated.impact);
            assert_eq!(detail["reason"], "价值与风险已人工核对");
            assert_eq!(detail["grantsVerification"], false);
            let before = state(&db);
            for revision in [1, 2] {
                assert!(matches!(
                    write_issue_for_lifecycle(
                        &db,
                        &target("a", "current", "i1"),
                        revision,
                        accept()
                    ),
                    Err(AppError::Conflict(_))
                ));
                assert_eq!(state(&db), before, "重复采纳不得增加修订或审计");
            }
        }
    }
}

#[test]
fn invalid_triage_fields_and_nonopen_statuses_leave_no_database_changes() {
    let oversized = "界".repeat(task_dock_lib::collab::model::MAX_DESCRIPTION + 1);
    for (priority, impact, reason) in [
        ("", "影响", "依据"),
        ("P4", "影响", "依据"),
        ("p1", "影响", "依据"),
        ("P1", " \n ", "依据"),
        ("P1", "影响", " \t "),
        ("P1", oversized.as_str(), "依据"),
        ("P1", "影响", oversized.as_str()),
    ] {
        let db = setup();
        let before = state(&db);
        let error = write_issue_for_lifecycle(
            &db,
            &target("a", "current", "i1"),
            1,
            record(priority, impact, reason),
        )
        .unwrap_err();
        assert!(matches!(error, AppError::Validation(_)), "{error}");
        assert_eq!(state(&db), before);
    }
    for status in ["triaged", "in_progress", "resolved", "verified", "closed"] {
        let db = setup();
        execute(
            &db,
            &format!("UPDATE collab_issues SET status='{status}' WHERE id='i1'"),
        );
        let before = state(&db);
        assert!(matches!(
            write_issue_for_lifecycle(&db, &target("a", "current", "i1"), 1, accept()),
            Err(AppError::Conflict(_))
        ));
        assert_eq!(state(&db), before);
    }
    for missing in ["priority", "impact", "reason"] {
        let mut input = serde_json::json!({"kind":"recordTriage","priority":"P1","impact":"影响","reason":"依据"});
        input.as_object_mut().unwrap().remove(missing);
        assert!(serde_json::from_value::<LifecycleIssueAction>(input).is_err());
    }
}

#[test]
fn triage_rechecks_revision_project_plan_compatible_owner_and_archives() {
    for (root, plan, id) in [
        ("b", "foreign", "i1"),
        ("a", "old", "i1"),
        ("a", "foreign", "iforeign"),
        ("a", "current", "iforeign"),
    ] {
        let db = setup();
        let before = state(&db);
        assert!(write_issue_for_lifecycle(&db, &target(root, plan, id), 1, accept()).is_err());
        assert_eq!(state(&db), before);
    }
    for sql in [
        "UPDATE collab_issues SET workspace_project_id='b' WHERE id='i1'",
        "UPDATE collab_issues SET status='archived' WHERE id='i1'",
        "UPDATE planning_projects SET archived=1 WHERE id='current'",
        "UPDATE workspace_projects SET status='archived' WHERE id='a'",
        "UPDATE collab_issues SET revision=2,impact='另一用户已修改' WHERE id='i1'",
    ] {
        let db = setup();
        execute(&db, sql);
        let before = state(&db);
        assert!(
            write_issue_for_lifecycle(&db, &target("a", "current", "i1"), 1, accept()).is_err()
        );
        assert_eq!(state(&db), before);
    }
}

#[test]
fn effective_outgoing_duplicate_blocks_acceptance_but_the_target_can_be_triaged() {
    let db = setup();
    execute(
        &db,
        "INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
        VALUES ('duplicate-source','current','bug','重复记录','open','2026','2026')",
    );
    let marked = write_issue_for_lifecycle(
        &db,
        &target("a", "current", "duplicate-source"),
        1,
        LifecycleIssueAction::Duplicate {
            target: target("a", "current", "i1"),
            expected_target_revision: 1,
            reason: "复用原始需求统一处理".into(),
        },
    )
    .unwrap();
    let before = state(&db);
    assert!(matches!(
        write_issue_for_lifecycle(
            &db,
            &target("a", "current", "duplicate-source"),
            marked.revision,
            LifecycleIssueAction::Triage
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(state(&db), before);
    assert!(matches!(
        write_issue_for_lifecycle(
            &db,
            &target("a", "current", "duplicate-source"),
            marked.revision,
            accept()
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(state(&db), before);
    assert_eq!(
        write_issue_for_lifecycle(&db, &target("a", "current", "i1"), 1, accept())
            .unwrap()
            .status,
        "triaged"
    );
}

#[test]
fn legacy_triage_still_advances_an_open_issue_without_a_duplicate() {
    let db = setup();
    let issue = write_issue_for_lifecycle(
        &db,
        &target("a", "current", "i1"),
        1,
        LifecycleIssueAction::Triage,
    )
    .unwrap();
    assert_eq!((issue.status.as_str(), issue.revision), ("triaged", 2));
}

#[test]
fn failed_triage_audit_rolls_back_fields_revision_and_generic_update_audit() {
    let db = setup();
    execute(
        &db,
        "CREATE TEMP TRIGGER reject_triage_audit BEFORE INSERT ON collab_audit
        WHEN NEW.action='triage' BEGIN SELECT RAISE(ABORT,'forced triage audit failure'); END",
    );
    let before = state(&db);
    let error =
        write_issue_for_lifecycle(&db, &target("a", "current", "i1"), 1, accept()).unwrap_err();
    assert!(error.to_string().contains("forced triage audit failure"));
    let after = state(&db);
    assert_eq!(
        after.tables, before.tables,
        "状态、优先级、影响、revision及两类审计须全部回滚"
    );
    assert!(
        after.total_changes > before.total_changes,
        "故障发生前必须确实写过业务字段"
    );
    execute(&db, "DROP TRIGGER reject_triage_audit");
    assert_eq!(
        write_issue_for_lifecycle(&db, &target("a", "current", "i1"), 1, accept())
            .unwrap()
            .revision,
        2
    );
}
