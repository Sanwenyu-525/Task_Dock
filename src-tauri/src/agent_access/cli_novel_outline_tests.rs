//! 大纲CLI节点、完整排序、移动与关联聚合版本。
use super::*;
use crate::{agent_access::domains::novel, commands::novel_story_planning as business};
use rusqlite::params;
pub(super) fn revision(db: &Db) -> i64 {
    business::story_planning_snapshot_impl(db, "cli-novel")
        .unwrap()
        .outline_revision
}
pub(super) fn input(title: &str, parent: Option<&str>, expected: i64) -> Value {
    json!({"expectedRevision":expected,"draft":{"title":title,"nodeKind":"note","parentId":parent,"status":"planned","sortOrder":0}})
}
pub(super) fn create(
    db: &Db,
    p: &Principal,
    title: &str,
    parent: Option<&str>,
    request: &str,
) -> Value {
    save(
        db,
        p,
        "outline",
        input(title, parent, revision(db)),
        request,
    )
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
            "outline".into(),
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
pub(super) fn get(db: &Db, p: &Principal, id: &str) -> Value {
    novel::get_outline_node(db, p, "cli-novel", id).unwrap()
}
pub(super) fn deletion(db: &Db, p: &Principal, id: &str) -> Value {
    let preview = novel::preview_outline_deletion(db, p, "cli-novel", id).unwrap();
    json!({"id":id,"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true,"cascadeChildren":true})
}
#[test]
fn outline_combined_save_and_links_set_are_atomic_and_share_one_version() {
    let (db, p) = fixture("outline-links");
    let plot = plotline_tests::create(&db, &p, "主线", "outline-plot");
    let pid = plot["id"].as_str().unwrap();
    let mut create = input("节点", None, 0);
    create["plotlineIds"] = json!([pid]);
    let first = save(&db, &p, "outline", create.clone(), "outline-create")
        .unwrap()
        .data;
    let id = first["id"].as_str().unwrap();
    assert_eq!(first["revision"], 1);
    assert_eq!(first["plotlineIds"], json!([pid]));
    let mut update = input("更新节点", None, 1);
    update["id"] = json!(id);
    let saved = save(&db, &p, "outline", update, "outline-save")
        .unwrap()
        .data;
    assert_eq!(saved["revision"], 2);
    assert_eq!(saved["plotlineIds"], json!([pid]), "省略关联字段保留原集合");
    let unlinked = command(
        &db,
        &p,
        "plotlines-set",
        json!({"id":id,"expectedRevision":2,"plotlineIds":[]}),
        "outline-unlink",
    )
    .unwrap();
    assert_eq!(unlinked["revision"], 3);
    assert_eq!(unlinked["plotlineIds"], json!([]));
    assert_eq!(
        save(&db, &p, "outline", create, "outline-create")
            .unwrap()
            .data,
        first
    );
    assert_eq!(get(&db, &p, id), unlinked);
    let before = json!(business::story_planning_snapshot_impl(&db, "cli-novel").unwrap());
    let mut bad = input("不能部分创建", None, 3);
    bad["plotlineIds"] = json!(["missing-plot"]);
    assert!(save(&db, &p, "outline", bad, "outline-invalid-link").is_err());
    assert_eq!(
        json!(business::story_planning_snapshot_impl(&db, "cli-novel").unwrap()),
        before
    );
}
#[test]
fn outline_move_and_reorder_protect_complete_groups_and_reject_cycles() {
    let (db, p) = fixture("outline-order");
    let a = create(&db, &p, "A", None, "outline-a");
    let aid = a["id"].as_str().unwrap();
    let b = create(&db, &p, "B", None, "outline-b");
    let bid = b["id"].as_str().unwrap();
    let child = create(&db, &p, "子节点", Some(aid), "outline-child");
    let cid = child["id"].as_str().unwrap();
    assert!(command(
        &db,
        &p,
        "reorder",
        json!({"expectedRevision":3,"orderedIds":[aid]}),
        "outline-incomplete"
    )
    .is_err());
    let order = json!({"expectedRevision":3,"orderedIds":[aid,bid]});
    let ordered = command(&db, &p, "reorder", order.clone(), "outline-order").unwrap();
    assert_eq!(ordered["revision"], 4);
    assert!(ordered.get("nodes").is_none());
    let moved = command(
        &db,
        &p,
        "move",
        json!({"id":cid,"expectedRevision":4,"parentId":bid,"sortOrder":0}),
        "outline-move",
    )
    .unwrap();
    assert_eq!(moved["revision"], 5);
    assert_eq!(moved["parentId"], bid);
    assert!(command(
        &db,
        &p,
        "move",
        json!({"id":bid,"expectedRevision":5,"parentId":cid,"sortOrder":0}),
        "outline-cycle"
    )
    .is_err());
    assert_eq!(revision(&db), 5);
    assert_eq!(
        command(&db, &p, "reorder", order, "outline-order").unwrap(),
        ordered
    );
    assert!(matches!(
        command(
            &db,
            &p,
            "move",
            json!({"id":cid,"expectedRevision":4,"parentId":null,"sortOrder":0}),
            "outline-stale-move"
        ),
        Err(AppError::Conflict(_))
    ));
}
#[test]
fn outline_subtree_delete_requires_confirmation_and_binds_descendant_changes() {
    let (db, p) = fixture("outline-delete");
    let root = create(&db, &p, "根", None, "outline-delete-root");
    let id = root["id"].as_str().unwrap();
    let child = create(&db, &p, "子", Some(id), "outline-delete-child");
    let old = deletion(&db, &p, id);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_outline_nodes SET summary='同时间新内容' WHERE id=?1",
            [child["id"].as_str().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        command(&db, &p, "delete", old, "outline-old-delete"),
        Err(AppError::Conflict(_))
    ));
    let mut no_cascade = deletion(&db, &p, id);
    no_cascade["cascadeChildren"] = json!(false);
    assert!(command(&db, &p, "delete", no_cascade, "outline-no-cascade").is_err());
    let mut no_confirm = deletion(&db, &p, id);
    no_confirm["confirm"] = json!(false);
    assert!(command(&db, &p, "delete", no_confirm, "outline-no-confirm").is_err());
    let payload = deletion(&db, &p, id);
    let deleted = command(&db, &p, "delete", payload.clone(), "outline-delete-final").unwrap();
    assert_eq!(deleted["impact"]["nodesDeleted"], 2);
    assert_eq!(deleted["revision"], 3);
    assert_eq!(
        command(&db, &p, "delete", payload, "outline-delete-final").unwrap(),
        deleted
    );
    assert!(business::story_planning_snapshot_impl(&db, "cli-novel")
        .unwrap()
        .nodes
        .is_empty());
}
#[test]
fn outline_sibling_limit_failure_rolls_back_parent_change() {
    let (db, p) = fixture("outline-limit");
    let parent = create(&db, &p, "父", None, "outline-limit-parent");
    let a = create(&db, &p, "待移动", None, "outline-limit-node");
    db.with_transaction(|conn|{for n in 0..500 {conn.execute("INSERT INTO novel_outline_nodes(id,project_id,parent_id,node_kind,title,created_at,updated_at) VALUES (?1,'cli-novel',?2,'note','占位','t','t')",params![format!("limit-{n}"),parent["id"].as_str().unwrap()])?;}Ok(())}).unwrap();
    let id = a["id"].as_str().unwrap();
    assert!(command(
        &db,
        &p,
        "move",
        json!({"id":id,"expectedRevision":2,"parentId":parent["id"],"sortOrder":0}),
        "outline-limit-move"
    )
    .is_err());
    assert!(get(&db, &p, id)["parentId"].is_null());
    assert_eq!(revision(&db), 2);
}
