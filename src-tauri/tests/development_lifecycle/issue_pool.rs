use super::*;
use serde_json::{json, Value};
use task_dock_lib::development_lifecycle::issue_pool::followup::{batch, history};
use task_dock_lib::development_lifecycle::issue_pool::{read, save, Page};

#[test]
fn bulk_changes_are_atomic_replay_safe_and_preserve_tracking() {
    let db = setup();
    save(&db, "a", serde_json::from_value(update()).unwrap()).unwrap();
    let mut input = json!({"operationId":"bulk","priority":"P1","assignee":"另一负责人","targets":[
        {"id":"i1","planId":"current","revision":1},{"id":"b1","planId":"old","revision":1}]});
    let apply = |v: Value| batch(&db, "a", &serde_json::from_value(v).unwrap());
    assert!(apply(input.clone()).is_err());
    assert_eq!(pool(&db, json!({"query":"i1"})).rows[0].revision, 1);
    assert!(history(&db, "a", "current", "i1")
        .unwrap()
        .events
        .is_empty());
    input["targets"][1]["revision"] = json!(2);
    assert_eq!(apply(input.clone()).unwrap(), ["i1", "b1"]);
    assert_eq!(apply(input.clone()).unwrap(), ["i1", "b1"]);
    let page = pool(&db, json!({"query":"另一负责人"}));
    assert_eq!((page.total, page.overdue_count), (2, 1));
    assert_eq!(
        page.rows
            .iter()
            .find(|r| r.id == "b1")
            .unwrap()
            .tracking
            .tags,
        ["导出", "Windows"]
    );
    input["priority"] = json!("P3");
    assert!(apply(input).is_err());
    let log = history(&db, "a", "old", "b1").unwrap();
    assert_eq!(log.events.len(), 2);
    assert_eq!(log.events[0].fields, ["priority", "assignee"]);
    assert_eq!(log.events[0].reason.as_deref(), Some("需求池批量调整"));
    assert!(history(&db, "b", "old", "b1").is_err());
}

#[test]
fn bug_history_scopes_existing_candidates_and_reports_only_changed_fields() {
    use task_dock_lib::collab::{actor::Actor, model::IssuePatch, service::Core};
    let db = setup();
    db.with_transaction(|c|{
        c.execute_batch("INSERT INTO collab_issues(id,project_id,kind,title,description,status,created_at,updated_at)
          VALUES ('match','old','bug','拖拽 Bug','Bug 正文','open','a','a'),
          ('archived','old','bug','拖拽 Bug','Bug 正文','archived','a','a'),
          ('elsewhere','current','bug','拖拽 Bug','Bug 正文','open','a','a')")?;
        Core::new(c).update_issue(&Actor::ui(),"b1",1,&IssuePatch{
            title:Some("拖拽 Bug".into()),acceptance:Some("不再闪退".into()),
            change_reason:Some("补充验收条件".into()),..Default::default()
        })?;
        Ok(())
    }).unwrap();
    let h = history(&db, "a", "old", "b1").unwrap();
    assert_eq!(h.similar.len(), 1);
    assert_eq!(h.similar[0].id, "match");
    assert_eq!(h.events[0].fields, ["acceptance"]);
    assert_eq!(h.events[0].reason.as_deref(), Some("补充验收条件"));
}

fn pool(db: &Db, changes: Value) -> Page {
    let mut f =
        json!({"kind":"all","queue":"all","query":"","severity":"","sort":"priority","page":0});
    for (k, v) in changes.as_object().unwrap() {
        f[k] = v.clone()
    }
    read(db, "a", serde_json::from_value(f).unwrap()).unwrap()
}
fn update() -> Value {
    json!({"operationId":"track-1","planId":"old","issueId":"b1","expectedRevision":1,"assignee":"小李","priority":"P0",
 "tracking":{"deadline":"2000-01-02","severity":"blocker","frequency":"often","tags":["导出"," 导出 ","Windows"]}})
}

#[test]
fn tracking_filters_revision_scope_and_clear() {
    let db = setup();
    let write = |v: Value| save(&db, "a", serde_json::from_value(v).unwrap());
    assert_eq!(pool(&db, json!({})).total, 2);
    assert_eq!(pool(&db, json!({"queue":"backlog"})).rows[0].id, "i1");
    assert_eq!(pool(&db, json!({"queue":"verify"})).rows[0].id, "b1");
    assert_eq!(pool(&db, json!({"queue":"unassigned"})).total, 2);
    let mut bad = update();
    bad["tracking"]["deadline"] = json!("2026-02-30");
    assert!(write(bad).is_err());
    let mut req = update();
    req["issueId"] = json!("i1");
    req["planId"] = json!("current");
    assert!(write(req.clone()).is_err());
    assert!(save(&db, "b", serde_json::from_value(update()).unwrap()).is_err());
    assert_eq!(write(update()).unwrap().revision, 2);
    assert_eq!(write(update()).unwrap().revision, 2);
    let mut next = update();
    next["operationId"] = json!("track-2");
    assert!(write(next.clone()).is_err());
    let page = pool(
        &db,
        json!({"kind":"bug","queue":"overdue","query":"windows","severity":"blocker","sort":"deadline"}),
    );
    assert_eq!(page.total, 1);
    let item = &page.rows[0];
    assert_eq!(item.assignee, "小李");
    assert_eq!(item.tracking.tags, ["导出", "Windows"]);
    assert!(item.overdue);
    assert_eq!(
        pool(&db, json!({"planScope":"current","query":"小李"})).total,
        0
    );
    assert_eq!(pool(&db, json!({"queue":"unassigned"})).total, 1);
    assert_eq!(pool(&db, json!({"sort":"severity"})).rows[0].id, "b1");
    next["expectedRevision"] = json!(2);
    next["tracking"] = json!({"tags":[]});
    write(next).unwrap();
    assert_eq!(pool(&db, json!({"queue":"overdue"})).total, 0);
    assert_eq!(pool(&db, json!({"query":"windows"})).total, 0);
    req["tracking"] = json!({"tags":["体验"]});
    req["operationId"] = json!("requirement");
    write(req).unwrap();
    assert_eq!(
        pool(&db, json!({"query":"体验","kind":"requirement"})).total,
        1
    );
}

#[test]
fn queue_paginates_after_filter_and_rolls_back_without_receipt() {
    let db = setup();
    db.with_transaction(|c|{
 c.execute_batch("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<45)
 INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
 SELECT 'pool-'||x,'current','bug','专项测试','open','2020-01-01','2020-01-01' FROM n;
 CREATE TRIGGER no_pool BEFORE INSERT ON development_lifecycle_operations WHEN NEW.action='issue_pool_update' BEGIN SELECT RAISE(ABORT,'fail'); END;")?;
 Ok(())}).unwrap();
    let p = pool(
        &db,
        json!({"query":"专项测试","queue":"stale","sort":"oldest"}),
    );
    let second = pool(
        &db,
        json!({"query":"专项测试","queue":"stale","sort":"oldest","page":1}),
    );
    assert_eq!((p.total, p.rows.len(), second.rows.len()), (45, 40, 5));
    assert!(p
        .rows
        .iter()
        .all(|i| second.rows.iter().all(|j| j.id != i.id)));
    let write = || save(&db, "a", serde_json::from_value(update()).unwrap());
    assert!(write().is_err());
    assert_eq!(pool(&db, json!({"query":"b1"})).rows[0].revision, 1);
    db.with_transaction(|c| {
        c.execute_batch(
            "DROP TRIGGER no_pool; UPDATE workspace_projects SET status='archived' WHERE id='a';",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(pool(&db, json!({})).read_only);
    assert!(write().is_err());
}
