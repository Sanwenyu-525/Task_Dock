//! 大纲写入的响应失败、并发、权限、无效引用回归。
use super::outline_tests::{command, create, get, input, revision};
use super::*;
use crate::{agent_access::domains::novel, commands::novel_story_planning as business};
#[test]
fn outline_all_write_response_failures_roll_back_state_and_versions() {
    let (db, p) = fixture("outline-rollback");
    assert!(novel::save_outline_node(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(input("不能创建", None, 0)).unwrap(),
        "outline-fail-create",
        &thread_tests::Fail
    )
    .is_err());
    assert_eq!(revision(&db), 0);
    let a = create(&db, &p, "A", None, "outline-fail-create");
    let b = create(&db, &p, "B", None, "outline-rollback-b");
    let id = a["id"].as_str().unwrap();
    let before = json!(business::story_planning_snapshot_impl(&db, "cli-novel").unwrap());
    let mut v = input("不能更新", None, 2);
    v["id"] = json!(id);
    assert!(novel::save_outline_node(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(v).unwrap(),
        "outline-fail-save",
        &thread_tests::Fail
    )
    .is_err());
    assert!(novel::move_outline_node(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(
            json!({"id":id,"parentId":b["id"],"expectedRevision":2,"sortOrder":0})
        )
        .unwrap(),
        "outline-fail-move",
        &thread_tests::Fail
    )
    .is_err());
    assert!(novel::reorder_outline(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(json!({"expectedRevision":2,"orderedIds":[id,b["id"]]})).unwrap(),
        "outline-fail-order",
        &thread_tests::Fail
    )
    .is_err());
    assert!(novel::set_outline_plotlines(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(json!({"id":id,"expectedRevision":2,"plotlineIds":[]})).unwrap(),
        "outline-fail-links",
        &thread_tests::Fail
    )
    .is_err());
    assert!(novel::delete_outline_node(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(outline_tests::deletion(&db, &p, id)).unwrap(),
        "outline-fail-delete",
        &thread_tests::Fail
    )
    .is_err());
    assert_eq!(
        json!(business::story_planning_snapshot_impl(&db, "cli-novel").unwrap()),
        before
    );
}
#[test]
fn outline_same_version_race_has_one_winner_and_failed_operation_keeps_project_target() {
    let (db, p) = fixture("outline-race");
    let a = create(&db, &p, "A", None, "outline-race-a");
    let b = create(&db, &p, "B", None, "outline-race-b");
    let aid = a["id"].as_str().unwrap().to_string();
    let bid = b["id"].as_str().unwrap().to_string();
    let db = std::sync::Arc::new(db);
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let workers = (0..2)
        .map(|n| {
            let db = db.clone();
            let p = p.clone();
            let barrier = barrier.clone();
            let aid = aid.clone();
            let bid = bid.clone();
            std::thread::spawn(move || {
                barrier.wait();
                if n == 0 {
                    save(
                        &db,
                        &p,
                        "outline",
                        input("并发新增", None, 2),
                        "outline-race-create",
                    )
                    .map(|r| r.data)
                } else {
                    command(
                        &db,
                        &p,
                        "move",
                        json!({"id":aid,"parentId":bid,"sortOrder":0,"expectedRevision":2}),
                        "outline-race-move",
                    )
                }
            })
        })
        .collect::<Vec<_>>();
    let results = workers
        .into_iter()
        .map(|w| w.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(revision(&db), 3);
    db.with_conn(|conn|{let mut stmt=conn.prepare("SELECT resource_kind,resource_id,project_id,status,revision FROM agent_operations WHERE request_id IN ('outline-race-create','outline-race-move')")?;let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,Option<i64>>(4)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;assert_eq!(rows.len(),2);for (kind,id,project,status,version) in rows {assert_eq!((kind,id,project),("novel.outline".into(),"cli-novel".into(),"cli-novel".into()));if status=="committed" {assert_eq!(version,Some(3));}}Ok(())}).unwrap();
}
#[test]
fn outline_rejects_foreign_and_missing_parent_even_for_empty_reorder() {
    let (db, p) = fixture("outline-validation");
    create(&db, &p, "A", None, "outline-validation-a");
    for parent in [json!("missing"), json!(" ")] {
        assert!(command(
            &db,
            &p,
            "reorder",
            json!({"parentId":parent,"orderedIds":[],"expectedRevision":1}),
            "outline-invalid-parent"
        )
        .is_err());
    }
    let mut v = input("不能保存", Some("missing"), 1);
    assert!(save(&db, &p, "outline", v.clone(), "outline-invalid-save").is_err());
    v["draft"]["parentId"] = Value::Null;
    v["plotlineIds"] = json!([""]);
    assert!(save(&db, &p, "outline", v, "outline-invalid-association").is_err());
    assert_eq!(revision(&db), 1);
}
#[test]
fn outline_archive_and_revoked_replay_stay_read_only_and_private() {
    let (db, p) = fixture("outline-policy");
    let a = create(&db, &p, "A", None, "outline-policy-create");
    let id = a["id"].as_str().unwrap();
    db.with_transaction(|conn|{conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES ('private-outline','私有','novel','active','t','t')",[])?;conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",[])?;Ok(())}).unwrap();
    assert!(novel::get_outline_node(&db, &p, "private-outline", id).is_err());
    assert_eq!(get(&db, &p, id)["title"], "A");
    assert!(save(
        &db,
        &p,
        "outline",
        input("归档禁写", None, 1),
        "outline-archived"
    )
    .is_err());
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='active' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    mcp_auth::revoke_project(&db, p.agent_row_id.as_deref().unwrap(), "cli-novel").unwrap();
    assert!(save(
        &db,
        &p,
        "outline",
        input("A", None, 0),
        "outline-policy-create"
    )
    .is_err());
    assert!(novel::preview_outline_deletion(&db, &p, "cli-novel", id).is_err());
}
