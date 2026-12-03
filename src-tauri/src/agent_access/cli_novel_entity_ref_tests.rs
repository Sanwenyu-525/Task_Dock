//! 引用内容、完整重排、自动追加与删除均使用项目聚合版本。
use super::timeline_tests::{command, command_guard};
use super::*;
use crate::{agent_access::domains::novel, commands::novel_workspace as business};
pub(super) fn refs(db: &Db, p: &Principal, ch: &str) -> Value {
    novel::entity_refs_snapshot(db, p, "cli-novel", ch).unwrap()
}
pub(super) fn add(
    db: &Db,
    p: &Principal,
    ch: &str,
    kind: &str,
    id: &str,
    order: Option<i64>,
    request: &str,
) -> Value {
    command(db,p,"ref","add",json!({"expectedRevision":refs(db,p,ch)["refsRevision"],"chapterId":ch,"entityType":kind,"entityId":id,"sortOrder":order}),request).unwrap()
}
pub(super) fn delete_input(db: &Db, p: &Principal, id: &str) -> Value {
    let v = novel::preview_entity_ref_deletion(db, p, "cli-novel", id).unwrap();
    json!({"id":id,"expectedRevision":v["target"]["revision"],"previewHash":v["previewHash"],"confirm":true})
}
#[test]
fn entity_refs_crud_full_reorder_frozen_replay_and_operation_identity() {
    let (db, p) = fixture("refs-crud");
    let ch = scene_tests::chapter(&db, &p, "章");
    assert_eq!(refs(&db, &p, &ch)["refsRevision"], 0);
    let a = save(&db, &p, "character", json!({"name":"甲"}), "ref-a")
        .unwrap()
        .data;
    let b = save(&db, &p, "character", json!({"name":"乙"}), "ref-b")
        .unwrap()
        .data;
    let first = add(
        &db,
        &p,
        &ch,
        "character",
        a["id"].as_str().unwrap(),
        None,
        "ref-add-a",
    );
    let second = add(
        &db,
        &p,
        &ch,
        "character",
        b["id"].as_str().unwrap(),
        None,
        "ref-add-b",
    );
    let id = first["id"].as_str().unwrap();
    let bid = second["id"].as_str().unwrap();
    let updated = command(
        &db,
        &p,
        "ref",
        "update",
        json!({"id":id,"expectedRevision":2,"note":"更新","appearanceType":"mentioned"}),
        "ref-update",
    )
    .unwrap();
    assert_eq!(updated["note"], "更新");
    assert_eq!(updated["revision"], 3);
    for (i, ids) in [json!([id]), json!([id, id]), json!([id, bid, "missing"])]
        .into_iter()
        .enumerate()
    {
        assert!(command(&db,&p,"ref","reorder",json!({"chapterId":ch,"entityType":"character","expectedRevision":3,"orderedRefIds":ids}),&format!("ref-bad-order-{i}")).is_err());
    }
    let order = json!({"chapterId":ch,"entityType":"character","expectedRevision":3,"orderedRefIds":[bid,id]});
    command(&db, &p, "ref", "reorder", order.clone(), "ref-order").unwrap();
    assert_eq!(refs(&db, &p, &ch)["refs"][0]["id"], bid);
    assert!(command(
        &db,
        &p,
        "ref",
        "update",
        json!({"id":id,"expectedRevision":3,"note":"过期"}),
        "ref-stale"
    )
    .is_err());
    let input = delete_input(&db, &p, id);
    let deleted = command(&db, &p, "ref", "delete", input.clone(), "ref-delete").unwrap();
    assert_eq!(deleted["revision"], 5);
    assert_eq!(deleted["impact"]["chaptersDeleted"], 0);
    assert_eq!(
        command(&db, &p, "ref", "delete", input, "ref-delete").unwrap(),
        deleted
    );
    assert_eq!(
        command(&db, &p, "ref", "reorder", order, "ref-order").unwrap()["revision"],
        4
    );
    assert_eq!(refs(&db, &p, &ch)["refs"].as_array().unwrap().len(), 1);
    db.with_read(|c|{let n:i64=c.query_row("SELECT COUNT(*) FROM agent_operations WHERE action LIKE 'novel.ref.%' AND status='committed' AND resource_kind='novel.entity_refs' AND resource_id='cli-novel' AND project_id='cli-novel'",[],|r|r.get(0))?;assert_eq!(n,5);Ok(())}).unwrap();
}
#[test]
fn entity_refs_every_write_rolls_back_and_max_sort_append_compacts_atomically() {
    let (db, p) = fixture("refs-rollback");
    let ch = scene_tests::chapter(&db, &p, "章");
    let a = save(&db, &p, "character", json!({"name":"甲"}), "ref-rb-a")
        .unwrap()
        .data;
    let b = save(&db, &p, "character", json!({"name":"乙"}), "ref-rb-b")
        .unwrap()
        .data;
    let first = add(
        &db,
        &p,
        &ch,
        "character",
        a["id"].as_str().unwrap(),
        Some(1_000_000),
        "ref-rb-first",
    );
    let id = first["id"].as_str().unwrap();
    let before = refs(&db, &p, &ch);
    let append =
        json!({"chapterId":ch,"entityType":"character","entityId":b["id"],"expectedRevision":1});
    let cases = [
        ("add", append.clone()),
        (
            "update",
            json!({"id":id,"expectedRevision":1,"note":"失败"}),
        ),
        (
            "reorder",
            json!({"chapterId":ch,"entityType":"character","expectedRevision":1,"orderedRefIds":[id]}),
        ),
        ("delete", delete_input(&db, &p, id)),
    ];
    for (i, (action, input)) in cases.into_iter().enumerate() {
        assert!(command_guard(
            &db,
            &p,
            "ref",
            action,
            input,
            &format!("ref-rb-{i}"),
            &thread_tests::Fail
        )
        .is_err());
        assert_eq!(refs(&db, &p, &ch), before);
    }
    let second = command(&db, &p, "ref", "add", append, "ref-compact").unwrap();
    assert_eq!(second["sortOrder"], 1);
    assert_eq!(refs(&db, &p, &ch)["refs"][0]["sortOrder"], 0);
    let preview = delete_input(&db, &p, id);
    business::novel_entity_ref_update_impl(&db, id, "cli-novel", Some("UI改动".into()), None, None)
        .unwrap();
    assert!(command(&db, &p, "ref", "delete", preview, "ref-old-preview").is_err());
    assert_eq!(refs(&db, &p, &ch)["refsRevision"], 3);
}
#[test]
fn entity_refs_same_revision_has_one_winner_and_strict_fields() {
    let (db, p) = fixture("refs-race");
    let ch = scene_tests::chapter(&db, &p, "章");
    let a = save(&db, &p, "character", json!({"name":"甲"}), "ref-race-a")
        .unwrap()
        .data;
    let row = add(
        &db,
        &p,
        &ch,
        "character",
        a["id"].as_str().unwrap(),
        None,
        "ref-race-add",
    );
    let id = row["id"].as_str().unwrap();
    let results = std::thread::scope(|s| {
        let handles = (0..2)
            .map(|i| {
                let db = &db;
                let p = &p;
                s.spawn(move || {
                    command(
                        db,
                        p,
                        "ref",
                        "update",
                        json!({"id":id,"expectedRevision":1,"note":format!("改{i}")}),
                        &format!("ref-race-{i}"),
                    )
                })
            })
            .collect::<Vec<_>>();
        handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    for (i, v) in [
        json!({"id":id,"expectedRevision":2,"note":"x","unknown":1}),
        json!({"id":id,"expectedRevision":2,"note":"🙂".repeat(501)}),
        json!({"id":id,"expectedRevision":2,"appearanceType":"invalid"}),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(command(&db, &p, "ref", "update", v, &format!("ref-invalid-{i}")).is_err());
    }
    assert_eq!(refs(&db, &p, &ch)["refsRevision"], 2);
}
