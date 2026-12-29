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

#[test]
fn entity_ref_cli_distinguishes_retained_history_from_active_chapter_without_discarding_rows() {
    use crate::commands::project_workspace as workspace;
    use workspace::chapter_merge as merge;

    let (db, p) = fixture("refs-active-catalog");
    let target = workspace::novel_chapter_save_impl(
        &db, None, "cli-novel".into(), None, "现行章".into(), Some(0),
    ).unwrap().id;
    let source = workspace::novel_chapter_save_impl(
        &db, None, "cli-novel".into(), None, "原稿章".into(), Some(1),
    ).unwrap().id;
    workspace::novel_chapter_save_content_impl(&db, &target, "前章".into()).unwrap();
    workspace::novel_chapter_save_content_impl(&db, &source, "后章".into()).unwrap();
    let person = save(&db, &p, "character", json!({"name":"人物"}), "ref-active-person").unwrap().data;
    let person = person["id"].as_str().unwrap();
    let active = add(&db, &p, &source, "character", person, None, "ref-active-original");
    assert_eq!(active["chapterExists"], true);
    assert_eq!(active["chapterAvailable"], true);
    let active_id = active["id"].as_str().unwrap();
    let input = merge::NovelChapterMergeInput { target_chapter_id: target.clone(), source_chapter_id: source.clone() };
    let preview = merge::novel_chapter_merge_preview_impl(&db, "cli-novel", input.clone()).unwrap();
    merge::novel_chapter_merge_apply_impl(&db, "cli-novel", input, &preview.preview_hash).unwrap();
    let moved = novel::get_entity_ref(&db, &p, "cli-novel", active_id).unwrap();
    assert_eq!(moved["chapterId"], target);
    assert_eq!(moved["chapterAvailable"], true);
    // Model a retained legacy reference after a merge without pretending that
    // the normal mutation API can create new links to retired chapters.
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at)
                      VALUES('refs-foreign-catalog','其他作品','novel','active','t','t')", [])?;
        Ok(())
    }).unwrap();
    let foreign = workspace::novel_chapter_save_impl(
        &db, None, "refs-foreign-catalog".into(), None, "外部章名不可泄漏".into(), Some(0),
    ).unwrap().id;
    db.with_transaction(|conn| {
        for (id, chapter, note) in [("legacy-retired", &source, "历史证据"), ("invalid-cross-project", &foreign, "无法定位的引用")] {
            conn.execute("INSERT INTO novel_entity_refs(id,project_id,entity_type,entity_id,chapter_id,note,created_at)
                          VALUES(?1,'cli-novel','character',?2,?3,?4,'t')",
                        rusqlite::params![id, person, chapter, note])?;
        }
        Ok(())
    }).unwrap();
    let historical = novel::get_entity_ref(&db, &p, "cli-novel", "legacy-retired").unwrap();
    assert_eq!(historical["chapterExists"], true);
    assert_eq!(historical["chapterAvailable"], false);
    assert_eq!(historical["chapterTitle"], "原稿章");
    assert_eq!(historical["note"], "历史证据");
    let unknown = novel::get_entity_ref(&db, &p, "cli-novel", "invalid-cross-project").unwrap();
    assert_eq!(unknown["chapterExists"], false);
    assert_eq!(unknown["chapterAvailable"], false);
    assert_eq!(unknown["chapterTitle"], "");
    assert_eq!(refs(&db, &p, &source)["refs"][0]["chapterAvailable"], false);
    let mut rows = Vec::new();
    for offset in 0..3 {
        let outcome = execute_with_request(
            &db, &p, &Cli { json: true, limit: 1, offset, fields: vec![] },
            vec!["novel".into(), "ref".into(), "list".into(), "--project-id".into(),
                 "cli-novel".into(), "--entity-type".into(), "character".into(),
                 "--entity-id".into(), person.into()],
            "refs-current-list", &store::NoGuard,
        ).unwrap();
        let page = outcome.page.unwrap();
        assert_eq!(page.total, 3);
        assert_eq!(page.has_more, offset < 2);
        rows.extend(outcome.data.as_array().unwrap().iter().cloned());
    }
    assert_eq!(rows.len(), 3);
    assert_eq!(rows.iter().filter(|r| r["chapterAvailable"] == true).count(), 1);
    assert!(rows.iter().any(|r| r["id"] == "legacy-retired" && r["chapterAvailable"] == false));
    assert!(rows.iter().all(|r| r["chapterTitle"] != "外部章名不可泄漏"));
    db.with_transaction(|conn| {
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'", [])?;
        Ok(())
    }).unwrap();
    assert_eq!(novel::get_entity_ref(&db, &p, "cli-novel", "legacy-retired").unwrap(), historical);
}
