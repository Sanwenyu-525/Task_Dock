//! 剧情线业务、聚合版本、排序与删除弱引用回归。
use super::*;
use crate::{agent_access::domains::novel, commands::novel_story_planning as business};

pub(super) fn revision(db: &Db) -> i64 {
    business::story_planning_snapshot_impl(db, "cli-novel")
        .unwrap()
        .plotline_revision
}
pub(super) fn input(name: &str, expected: i64) -> Value {
    json!({"expectedRevision":expected,"draft":{"name":name,"kind":"main","status":"planned","sortOrder":0}})
}
pub(super) fn create(db: &Db, p: &Principal, name: &str, request: &str) -> Value {
    save(db, p, "plotline", input(name, revision(db)), request)
        .unwrap()
        .data
}
pub(super) fn command(
    db: &Db,
    p: &Principal,
    action: &str,
    input: Value,
    request: &str,
) -> AppResult<Value> {
    execute_with_request(
        db,
        p,
        &Cli {
            json: true,
            limit: 50,
            offset: 0,
            fields: vec![],
        },
        vec![
            "novel".into(),
            "plotline".into(),
            action.into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            input.to_string(),
        ],
        request,
        &store::NoGuard,
    )
    .map(|r| r.data)
}
pub(super) fn deletion(db: &Db, p: &Principal, id: &str) -> Value {
    let v = novel::preview_plotline_deletion(db, p, "cli-novel", id).unwrap();
    json!({"id":id,"expectedRevision":v["target"]["revision"],"previewHash":v["previewHash"],"confirm":true})
}
pub(super) fn node(db: &Db, parent: Option<String>) -> String {
    business::outline_node_save_impl(db,"cli-novel",None,serde_json::from_value(json!({"parentId":parent,"nodeKind":"note","title":"大纲节点","status":"planned","sortOrder":0})).unwrap()).unwrap().id
}
#[test]
fn plotline_save_reorder_and_ui_share_one_aggregate_version() {
    let (db, p) = fixture("plotline-roundtrip");
    let a = create(&db, &p, "主线", "plotline-a");
    let b = create(&db, &p, "支线", "plotline-b");
    let aid = a["id"].as_str().unwrap();
    let bid = b["id"].as_str().unwrap();
    let order = json!({"expectedRevision":2,"orderedIds":[bid,aid]});
    let sorted = command(&db, &p, "reorder", order.clone(), "plotline-reorder").unwrap();
    assert_eq!(sorted["revision"], 3);
    assert_eq!(sorted["plotlines"][0]["id"], bid);
    assert_eq!(
        novel::get_plotline(&db, &p, "cli-novel", aid).unwrap()["revision"],
        3
    );
    business::plotline_save_impl(
        &db,
        "cli-novel",
        Some(aid.into()),
        serde_json::from_value(
            json!({"name":"UI 新稿","kind":"main","status":"active","sortOrder":0}),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(revision(&db), 4);
    let mut stale = input("不能覆盖", 3);
    stale["id"] = json!(aid);
    assert!(matches!(
        save(&db, &p, "plotline", stale, "plotline-stale"),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        save(&db, &p, "plotline", input("主线", 0), "plotline-a")
            .unwrap()
            .data,
        a
    );
    assert_eq!(
        command(&db, &p, "reorder", order, "plotline-reorder").unwrap(),
        sorted
    );
    assert_eq!(revision(&db), 4);
    db.with_conn(|conn| {
        for (request, version) in [("plotline-a",1), ("plotline-b",2), ("plotline-reorder",3)] {
            let op:(String,String,String,i64)=conn.query_row("SELECT resource_kind,resource_id,project_id,revision FROM agent_operations WHERE request_id=?1",[request],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
            assert_eq!(op,("novel.plotlines".into(),"cli-novel".into(),"cli-novel".into(),version));
        }
        Ok(())
    }).unwrap();
    assert_eq!(
        novel::get_plotline(&db, &p, "cli-novel", aid).unwrap()["name"],
        "UI 新稿"
    );
}
#[test]
fn plotline_delete_detaches_nodes_but_preserves_thread_evidence_and_body() {
    let (db, p, thread, chapter) = thread_tests::setup("plotline-delete");
    let a = create(&db, &p, "待删除", "plotline-delete-a");
    let id = a["id"].as_str().unwrap();
    let node = node(&db, None);
    business::node_plotlines_set_impl(&db, "cli-novel", &node, vec![id.into()]).unwrap();
    thread_tests::command(&db,&p,"links-set",json!({"id":thread,"expectedRevision":1,"links":[{"role":"related","targetType":"plotline","targetId":id,"note":"保留证据"}]}),"plotline-thread-link").unwrap();
    let preview = novel::preview_plotline_deletion(&db, &p, "cli-novel", id).unwrap();
    assert_eq!(preview["impact"]["nodeLinksRemoved"], 1);
    assert_eq!(preview["impact"]["weakThreadLinksPreserved"], 1);
    let before = thread_tests::get(&db, &p, &thread);
    let payload = deletion(&db, &p, id);
    let deleted = command(&db, &p, "delete", payload.clone(), "plotline-delete").unwrap();
    assert_eq!(deleted["revision"], 3);
    assert_eq!(
        command(&db, &p, "delete", payload, "plotline-delete").unwrap(),
        deleted
    );
    let snapshot = business::story_planning_snapshot_impl(&db, "cli-novel").unwrap();
    assert!(snapshot.plotlines.is_empty());
    assert!(snapshot.node_plotlines.is_empty());
    assert_eq!(snapshot.nodes.len(), 1);
    let after = thread_tests::get(&db, &p, &thread);
    assert_eq!(after["revision"], before["revision"]);
    assert_eq!(after["links"][0]["invalid"], true);
    assert_eq!(after["links"][0]["note"], "保留证据");
    assert!(novel::get_chapter(&db, &p, "cli-novel", &chapter).is_ok());
}
#[test]
fn plotline_node_link_replacement_and_cascade_delete_invalidate_old_versions() {
    let (db, p) = fixture("plotline-node-delete");
    let a = create(&db, &p, "主线", "plotline-node-a");
    let id = a["id"].as_str().unwrap();
    let parent = node(&db, None);
    let child = node(&db, Some(parent.clone()));
    business::node_plotlines_set_impl(&db, "cli-novel", &child, vec![id.into()]).unwrap();
    assert_eq!(revision(&db), 2);
    let preview = deletion(&db, &p, id);
    business::outline_node_delete_impl(&db, "cli-novel", &parent, true).unwrap();
    assert_eq!(revision(&db), 3);
    assert!(matches!(
        command(&db, &p, "delete", preview, "plotline-old-node-delete"),
        Err(AppError::Conflict(_))
    ));
    let payload = deletion(&db, &p, id);
    command(&db, &p, "delete", payload, "plotline-after-node-delete").unwrap();
    assert_eq!(revision(&db), 4);
}
#[test]
fn plotline_delete_fingerprint_detects_same_timestamp_and_weak_link_changes() {
    let (db, p, thread, _) = thread_tests::setup("plotline-hash");
    let a = create(&db, &p, "主线", "plotline-hash-a");
    let id = a["id"].as_str().unwrap();
    let first = deletion(&db, &p, id);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_plotlines SET summary='同时间新摘要' WHERE id=?1",
            [id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        command(&db, &p, "delete", first, "plotline-same-time"),
        Err(AppError::Conflict(_))
    ));
    let second = deletion(&db, &p, id);
    thread_tests::command(&db,&p,"links-set",json!({"id":thread,"expectedRevision":1,"links":[{"role":"related","targetType":"plotline","targetId":id}]}),"plotline-new-weak").unwrap();
    assert_eq!(revision(&db), 1, "弱引用不被删除，不额外推进剧情线业务版本");
    assert!(matches!(
        command(&db, &p, "delete", second, "plotline-old-weak"),
        Err(AppError::Conflict(_))
    ));
}
#[test]
fn plotline_reorder_requires_complete_unique_group_and_explicit_delete_confirmation() {
    let (db, p) = fixture("plotline-order-input");
    let a = create(&db, &p, "A", "plotline-input-a");
    let b = create(&db, &p, "B", "plotline-input-b");
    for ids in [
        json!([]),
        json!([a["id"]]),
        json!([a["id"], a["id"]]),
        json!([a["id"], "other-project"]),
    ] {
        assert!(command(
            &db,
            &p,
            "reorder",
            json!({"expectedRevision":2,"orderedIds":ids}),
            "plotline-bad-order"
        )
        .is_err());
        assert_eq!(revision(&db), 2);
    }
    let mut d = deletion(&db, &p, b["id"].as_str().unwrap());
    d["confirm"] = json!(false);
    assert!(command(&db, &p, "delete", d, "plotline-not-confirmed").is_err());
    assert_eq!(revision(&db), 2);
    assert!(save(
        &db,
        &p,
        "plotline",
        json!({"draft":{"name":"缺版本","kind":"main","status":"planned","sortOrder":0}}),
        "plotline-no-version"
    )
    .is_err());
}
