use super::*;
use serde_json::{json, Value};
use task_dock_lib::{
    collab::model::IssuePatch,
    commands::development_lifecycle_actions::{write_issue_for_lifecycle, LifecycleIssueAction},
    development_lifecycle::issue_work::{execute, read},
};
fn run(db: &Db, id: &str, rev: i64, key: &str, op: Value) -> Result<Value, AppError> {
    execute(db,"a",serde_json::from_value(json!({"operationId":key,"planId":if id=="i1"{"current"}else{"old"},"issueId":id,"expectedRevision":rev,"operation":op})).unwrap())
}

#[test]
fn compare_restore_preserves_non_content_and_rejects_stale() {
    let db = setup();
    let target = serde_json::from_value(
        json!({"workspaceProjectId":"a","planningProjectId":"current","id":"i1","kind":"issue"}),
    )
    .unwrap();
    let updated = write_issue_for_lifecycle(
        &db,
        &target,
        1,
        LifecycleIssueAction::Edit {
            patch: Box::new(IssuePatch {
                title: Some("导出增强".into()),
                description: Some("新正文".into()),
                assignee: Some("乙".into()),
                priority: Some("P0".into()),
                ..Default::default()
            }),
        },
    )
    .unwrap();
    let state = read(&db, "a", "current", "i1", Some(2)).unwrap();
    assert_eq!(state["version"]["before"]["description"], "需求正文");
    assert_eq!(state["version"]["after"]["title"], updated.title);
    assert!(read(&db, "b", "current", "i1", Some(2)).is_err());
    let op = json!({"kind":"restore","revision":2});
    assert!(run(&db, "i1", 1, "stale", op.clone()).is_err());
    let receipt = run(&db, "i1", 2, "undo", op.clone()).unwrap();
    assert_eq!(receipt, run(&db, "i1", 2, "undo", op).unwrap());
    let row = db
        .with_read(|c| task_dock_lib::collab::issue::load_issue(c, "i1"))
        .unwrap();
    assert_eq!(row.description, "需求正文");
    assert_eq!(row.assignee, "乙");
    assert_eq!(row.priority, "P0");
    assert_eq!(row.status, "open");
    assert_eq!(
        read(&db, "a", "current", "i1", None).unwrap()["versions"],
        json!([3, 2])
    );
}

#[test]
fn fix_task_and_bug_attachment_scope_replay_and_rollback() {
    let db = setup();
    let sql = |s: &str| {
        db.with_transaction(|c| {
            c.execute_batch(s)?;
            Ok(())
        })
        .unwrap()
    };
    let count = || {
        db.with_read(|c| Ok(c.query_row("SELECT count(*) FROM tasks", [], |r| r.get::<_, i64>(0))?))
            .unwrap()
    };
    let fix = || run(&db, "b1", 1, "fix", json!({"kind":"fix"}));
    assert!(fix().is_err());
    sql("UPDATE collab_issues SET status='open',priority='P0' WHERE id='b1';
    CREATE TRIGGER reject_fix BEFORE INSERT ON collab_issue_task_links BEGIN SELECT RAISE(ABORT,'fail'); END;");
    let n = count();
    assert!(fix().is_err());
    assert_eq!(count(), n);
    sql("DROP TRIGGER reject_fix");
    let receipt = fix().unwrap();
    assert_eq!(fix().unwrap(), receipt);
    assert_eq!(count(), n + 1);
    let task =
        task_dock_lib::commands::tasks::get_task(&db, receipt["taskId"].as_str().unwrap()).unwrap();
    assert_eq!(task.priority, 0);
    assert!(task.description.contains("Bug 正文"));
    let summary = read(&db, "a", "old", "b1", None).unwrap();
    assert_eq!(summary["progress"]["tasks"], 1);
    assert_eq!(summary["progress"]["completedTasks"], 0);
    let file = std::env::temp_dir().join(format!("{}.log", uuid::Uuid::new_v4()));
    std::fs::write(&file, "复现日志").unwrap();
    let attach = json!({"kind":"attach","path":file});
    assert!(run(&db, "i1", 1, "no", attach.clone()).is_err());
    let evidence = run(&db, "b1", 1, "evidence", attach.clone()).unwrap();
    assert_eq!(evidence, run(&db, "b1", 1, "retry", attach).unwrap());
    assert!(evidence["evidenceId"].is_string());
    std::fs::remove_file(file).unwrap();
    sql("DELETE FROM collab_issue_task_links WHERE issue_id='b1'");
    assert!(fix().is_err());
}

#[test]
fn progress_deduplicates_related_tasks_and_owner_queues_match_exact_names() {
    let db = setup();
    db.with_transaction(|c|{
        c.execute_batch("UPDATE collab_issues SET assignee='小李' WHERE id='i1';
        UPDATE collab_issues SET assignee='小李二' WHERE id='b1';
        INSERT INTO collab_issue_feature_links(id,workspace_project_id,issue_id,feature_id,relation,created_by,created_at)
        VALUES ('a1','a','i1','f1','implemented_by','ui','now'),('b2','a','b1','f1','affects','ui','now');
        INSERT INTO collab_issue_task_links(id,workspace_project_id,issue_id,task_id,relation,created_by,created_at)
        VALUES ('l','a','i1','t1','handled_by','ui','now');
        UPDATE tasks SET status='completed' WHERE id='t1'")?;Ok(())
    }).unwrap();
    let p = read(&db, "a", "current", "i1", None).unwrap();
    assert_eq!(
        p["progress"],
        json!({"features":1,"completedFeatures":0,"tasks":1,"completedTasks":1,"bugs":1})
    );
    let pool = |owner: &str, queue: &str| {
        task_dock_lib::development_lifecycle::issue_pool::read(&db,"a",serde_json::from_value(json!({
        "kind":"all","owner":owner,"queue":queue,"query":"","severity":"","sort":"priority","page":0
    })).unwrap()).unwrap().total
    };
    assert_eq!(pool("小李", "all"), 1);
    assert_eq!(pool("小李", "todo"), 1);
    assert_eq!(pool("小李", "verify"), 0);
    assert_eq!(pool("小李二", "verify"), 1);
}
