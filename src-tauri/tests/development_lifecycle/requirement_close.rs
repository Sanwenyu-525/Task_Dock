use super::*;
use serde_json::json;
use task_dock_lib::{
    collab::{actor::Actor, issue::load_issue, service::Core},
    commands::development_lifecycle_actions::{
        write_issue_for_lifecycle as write, LifecycleIssueAction as Action, LifecycleWriteRef,
    },
    development_lifecycle::requirement_close::preview,
};

fn target() -> LifecycleWriteRef {
    serde_json::from_value(
        json!({"workspaceProjectId":"a","planningProjectId":"current","kind":"issue","id":"i1"}),
    )
    .unwrap()
}
fn prepare() -> Db {
    let db = setup();
    delivery::seed(&db);
    write(
        &db,
        &target(),
        1,
        Action::Resolve {
            resolution: "完成设计".into(),
        },
    )
    .unwrap();
    db
}
fn normal() -> Action {
    Action::Close {
        reason: "已核对".into(),
    }
}
fn exception(version: &str, reason: &str, confirmed: bool) -> Action {
    serde_json::from_value(json!({"kind":"closeException","gateVersion":version,"confirmed":confirmed,"reason":reason})).unwrap()
}
fn sql(db: &Db, statement: &str) {
    db.with_transaction(|c| {
        c.execute_batch(statement)?;
        Ok(())
    })
    .unwrap()
}
#[test]
fn blocked_requires_explicit_current_confirmation_and_reason_and_audits() {
    let db = prepare();
    let p = preview(&db, "a", "current", "i1", 2).unwrap();
    assert!(p.blocked);
    assert!(!p.features[0].completed);
    assert!(p.features[0].review_id.is_none());
    assert!(write(&db, &target(), 2, normal()).is_err());
    assert!(db
        .with_transaction(|c| Core::new(c).close_issue(&Actor::ui(), "i1", 2, "直接调用"))
        .is_err());
    for op in [
        exception(&p.version, "  ", true),
        exception(&p.version, "延期", false),
        exception("过期", "延期", true),
    ] {
        assert!(write(&db, &target(), 2, op).is_err());
    }
    sql(
        &db,
        "UPDATE planning_features SET status='completed',revision=revision+1 WHERE id='f1'",
    );
    assert!(write(&db, &target(), 2, exception(&p.version, "需求取消", true)).is_err());
    assert!(write(&db, &target(), 2, normal()).is_err());
    let p = preview(&db, "a", "current", "i1", 2).unwrap();
    assert!(p.blocked && p.features[0].completed);
    let result = write(
        &db,
        &target(),
        2,
        exception(&p.version, "遗留功能移交至下一迭代", true),
    )
    .unwrap();
    assert_eq!(result.status, "closed");
    assert!(result.resolution.contains("【人工例外】"));
    assert!(write(&db, &target(), 2, exception(&p.version, "重复提交", true)).is_err());
    db.with_read(|c|{
        let audit:String=c.query_row("SELECT detail_json FROM collab_audit WHERE entity_id='i1' AND action='close_exception'",[],|r|r.get(0))?;
        let row:serde_json::Value=serde_json::from_str(&audit)?;
        assert_eq!(row["gate"]["version"],p.version);
        assert_eq!(row["gate"]["features"][0]["id"],"f1");
        assert_eq!(row["grantsVerification"],false);
        assert_eq!(row["reason"],"遗留功能移交至下一迭代");
        Ok(())
    }).unwrap();
}

#[test]
fn exception_does_not_cover_new_links_archived_scope_or_bugs() {
    let db = prepare();
    let p = preview(&db, "a", "current", "i1", 2).unwrap();
    assert!(preview(&db, "b", "current", "i1", 2).is_err());
    assert!(preview(&db, "a", "old", "i1", 2).is_err());
    sql(&db,"INSERT INTO collab_issue_feature_links VALUES('other','a','i1','fold','implemented_by','ui','now');
        INSERT INTO collab_issue_feature_links VALUES('bug','a','b1','fold','affects','ui','now');");
    assert!(write(&db, &target(), 2, exception(&p.version, "改期", true)).is_err());
    let refreshed = preview(&db, "a", "current", "i1", 2).unwrap();
    assert_eq!(refreshed.features.len(), 2);
    assert_eq!(
        refreshed
            .features
            .iter()
            .map(|f| f.pending_bugs)
            .sum::<i64>(),
        1
    );
    let bug = serde_json::from_value(
        json!({"workspaceProjectId":"a","planningProjectId":"old","kind":"issue","id":"b1"}),
    )
    .unwrap();
    assert!(write(
        &db,
        &bug,
        1,
        exception(&refreshed.version, "跳过验证", true)
    )
    .is_err());
    sql(
        &db,
        "UPDATE workspace_projects SET status='archived' WHERE id='a'",
    );
    assert!(write(
        &db,
        &target(),
        2,
        exception(&refreshed.version, "改期", true)
    )
    .is_err());
}

#[test]
fn exception_audit_failure_rolls_back_and_does_not_change_dependencies() {
    let db = prepare();
    sql(&db,"INSERT INTO collab_issue_feature_links VALUES('bug','a','b1','f1','affects','ui','now');
        CREATE TRIGGER reject_close BEFORE INSERT ON collab_audit WHEN NEW.action='close' BEGIN SELECT RAISE(ABORT,'rollback'); END;");
    let p = preview(&db, "a", "current", "i1", 2).unwrap();
    assert!(write(&db, &target(), 2, exception(&p.version, "另案跟进", true)).is_err());
    db.with_read(|c| {
        assert_eq!(load_issue(c, "i1")?.status, "resolved");
        assert_eq!(
            c.query_row(
                "SELECT count(*) FROM collab_audit WHERE action='close_exception'",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    })
    .unwrap();
    sql(&db, "DROP TRIGGER reject_close");
    write(&db, &target(), 2, exception(&p.version, "另案跟进", true)).unwrap();
    let q = task_dock_lib::development_lifecycle::quality::read(&db, "a", "f1").unwrap();
    assert!(!q.completed && q.history.is_empty() && q.pending_bugs == 1);
}

#[test]
fn standalone_requirement_accepts_only_normal_close() {
    let db = setup();
    write(
        &db,
        &target(),
        1,
        Action::Resolve {
            resolution: "已答复".into(),
        },
    )
    .unwrap();
    let p = preview(&db, "a", "current", "i1", 2).unwrap();
    assert!(p.features.is_empty() && !p.blocked);
    assert!(write(&db, &target(), 2, exception(&p.version, "无阻塞", true)).is_err());
    assert_eq!(write(&db, &target(), 2, normal()).unwrap().status, "closed");
}
