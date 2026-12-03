//! 时间线所有写入的失败回滚、并发竞争与授权边界。
use super::timeline_tests::{
    command, command_guard, create, deletion, get, input, presentation, relation, revision,
};
use super::*;
use crate::{agent_access::domains::novel, commands::novel_timeline_scene as business};
#[test]
fn timeline_all_seven_write_paths_roll_back_on_response_failure() {
    let (db, p) = fixture("timeline-rollback");
    let a = create(&db, &p, "A", "timeline-rb-a");
    let b = create(&db, &p, "B", "timeline-rb-b");
    let id = a["id"].as_str().unwrap();
    let rid = save(
        &db,
        &p,
        "timeline-relation",
        relation(id, b["id"].as_str().unwrap(), 2),
        "timeline-rb-rel",
    )
    .unwrap()
    .data;
    let chapter = save(&db, &p, "chapter", json!({"title":"章"}), "timeline-rb-ch")
        .unwrap()
        .data;
    let cid = chapter["id"].as_str().unwrap();
    let pres = save(
        &db,
        &p,
        "event-presentation",
        presentation(id, cid, None, 3),
        "timeline-rb-pres",
    )
    .unwrap()
    .data;
    let before = json!(business::timeline_snapshot_impl(&db, "cli-novel").unwrap());
    let mut update = input("不能落库", 4);
    update["id"] = json!(id);
    let mut r = relation(id, b["id"].as_str().unwrap(), 4);
    r["id"] = rid["id"].clone();
    let mut pr = presentation(id, cid, None, 4);
    pr["id"] = pres["id"].clone();
    let cases = [
        ("timeline-event", "save", input("新建不落库", 4)),
        ("timeline-event", "save", update),
        ("timeline-relation", "save", r),
        ("event-presentation", "save", pr),
        (
            "timeline-event",
            "links-set",
            json!({"id":id,"expectedRevision":4,"links":[]}),
        ),
        (
            "timeline-event",
            "delete",
            deletion(&db, &p, novel::TimelineResourceKind::Event, id),
        ),
        (
            "timeline-relation",
            "delete",
            deletion(
                &db,
                &p,
                novel::TimelineResourceKind::Relation,
                rid["id"].as_str().unwrap(),
            ),
        ),
        (
            "event-presentation",
            "delete",
            deletion(
                &db,
                &p,
                novel::TimelineResourceKind::Presentation,
                pres["id"].as_str().unwrap(),
            ),
        ),
    ];
    for (i, (group, action, v)) in cases.into_iter().enumerate() {
        assert!(command_guard(
            &db,
            &p,
            group,
            action,
            v,
            &format!("timeline-rollback-{i}"),
            &thread_tests::Fail
        )
        .is_err());
        assert_eq!(
            json!(business::timeline_snapshot_impl(&db, "cli-novel").unwrap()),
            before
        );
    }
}
#[test]
fn timeline_same_version_concurrency_has_one_winner_and_project_operation_pointer() {
    let (db, p) = fixture("timeline-race");
    let a = create(&db, &p, "A", "timeline-race-create");
    let id = a["id"].as_str().unwrap().to_string();
    let mut values = Vec::new();
    std::thread::scope(|scope| {
        let handles = (0..2)
            .map(|i| {
                let db = &db;
                let p = &p;
                let id = &id;
                scope.spawn(move || {
                    let mut v = input(&format!("写入{i}"), 1);
                    v["id"] = json!(id);
                    save(db, p, "timeline-event", v, &format!("timeline-race-{i}"))
                })
            })
            .collect::<Vec<_>>();
        for handle in handles {
            values.push(handle.join().unwrap());
        }
    });
    assert_eq!(values.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(revision(&db), 2);
    db.with_read(|conn|{let mut stmt=conn.prepare("SELECT resource_kind,resource_id,project_id,status,revision FROM agent_operations WHERE request_id LIKE 'timeline-race-%' AND request_id<>'timeline-race-create'")?;let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,Option<i64>>(4)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;assert_eq!(rows.len(),2);for (kind,resource,project,status,revision) in rows{assert_eq!((kind.as_str(),resource.as_str(),project.as_str()),("novel.timeline","cli-novel","cli-novel"));if status=="committed"{assert_eq!(revision,Some(2));}}Ok(())}).unwrap();
}
#[test]
fn timeline_invalid_ids_strict_fields_cycles_and_oversized_text_do_not_advance_version() {
    let (db, p) = fixture("timeline-invalid");
    let a = create(&db, &p, "A", "timeline-invalid-a");
    let id = a["id"].as_str().unwrap();
    for (i, field) in ["id", "relativeAnchorEventId", "locationId"]
        .into_iter()
        .enumerate()
    {
        let mut v = input("无效引用", 1);
        if field == "id" {
            v["id"] = json!(" ");
        } else {
            v["draft"][field] = json!(" ");
        }
        assert!(save(&db, &p, "timeline-event", v, &format!("timeline-blank-{i}")).is_err());
    }
    let mut v = input("自锚点", 1);
    v["id"] = json!(id);
    v["draft"]["timeKind"] = json!("relative");
    v["draft"]["relativeAnchorEventId"] = json!(id);
    v["draft"]["relativeOffset"] = json!("一天");
    v["draft"]["timePrecision"] = json!("day");
    assert!(save(&db, &p, "timeline-event", v, "timeline-self-anchor").is_err());
    let mut v = input("未知字段", 1);
    v["draft"]["unknown"] = json!(true);
    assert!(save(&db, &p, "timeline-event", v, "timeline-unknown").is_err());
    let mut v = input(&"🙂".repeat(160), 1);
    v["draft"]["summary"] = json!("🙂".repeat(4000));
    let saved = save(&db, &p, "timeline-event", v, "timeline-max").unwrap();
    assert_eq!(saved.data["revision"], 2);
    assert!(save(
        &db,
        &p,
        "timeline-event",
        input(&"🙂".repeat(161), 2),
        "timeline-too-long"
    )
    .is_err());
    assert_eq!(revision(&db), 2);
}
#[test]
fn timeline_archive_and_revoked_replay_remain_private_and_read_only() {
    let (db, p) = fixture("timeline-policy");
    let a = create(&db, &p, "A", "timeline-policy-a");
    let id = a["id"].as_str().unwrap();
    db.with_transaction(|conn|{conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('private-timeline','私有','novel','active','t','t')",[])?;conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",[])?;Ok(())}).unwrap();
    assert!(novel::get_timeline_resource(
        &db,
        &p,
        "private-timeline",
        novel::TimelineResourceKind::Event,
        id
    )
    .is_err());
    assert_eq!(
        get(&db, &p, novel::TimelineResourceKind::Event, id)["title"],
        "A"
    );
    assert!(save(
        &db,
        &p,
        "timeline-event",
        input("归档禁写", 1),
        "timeline-archived"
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
        "timeline-event",
        input("A", 0),
        "timeline-policy-a"
    )
    .is_err());
    assert!(command(
        &db,
        &p,
        "timeline-event",
        "delete",
        json!({"id":id,"expectedRevision":1,"previewHash":"x","confirm":true}),
        "timeline-revoked"
    )
    .is_err());
}
