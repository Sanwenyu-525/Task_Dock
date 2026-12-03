//! 时间线三类资源、共享版本、原子事件关联与冻结响应。
use super::*;
use crate::{agent_access::domains::novel, commands::novel_timeline_scene as business};
pub(super) fn revision(db: &Db) -> i64 {
    business::timeline_snapshot_impl(db, "cli-novel")
        .unwrap()
        .timeline_revision
}
pub(super) fn input(title: &str, revision: i64) -> Value {
    json!({"expectedRevision":revision,"draft":{"title":title,"summary":"","timeKind":"unknown","startValue":"","endValue":"","timePrecision":"unknown","calendarRef":"","relativeAnchorEventId":null,"relativeOffset":"","locationId":null,"status":"planned"}})
}
pub(super) fn create(db: &Db, p: &Principal, title: &str, request: &str) -> Value {
    save(db, p, "timeline-event", input(title, revision(db)), request)
        .unwrap()
        .data
}
pub(super) fn get(db: &Db, p: &Principal, kind: novel::TimelineResourceKind, id: &str) -> Value {
    novel::get_timeline_resource(db, p, "cli-novel", kind, id).unwrap()
}
pub(super) fn command_guard(
    db: &Db,
    p: &Principal,
    group: &str,
    action: &str,
    input: Value,
    request: &str,
    guard: &dyn store::WriteGuard,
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
            group.into(),
            action.into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--payload".into(),
            input.to_string(),
        ],
        request,
        guard,
    )
    .map(|r| r.data)
}
pub(super) fn command(
    db: &Db,
    p: &Principal,
    group: &str,
    action: &str,
    input: Value,
    request: &str,
) -> AppResult<Value> {
    command_guard(db, p, group, action, input, request, &store::NoGuard)
}
pub(super) fn deletion(
    db: &Db,
    p: &Principal,
    kind: novel::TimelineResourceKind,
    id: &str,
) -> Value {
    let preview = novel::preview_timeline_deletion(db, p, "cli-novel", kind, id).unwrap();
    json!({"id":id,"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true})
}
pub(super) fn relation(from: &str, to: &str, revision: i64) -> Value {
    json!({"expectedRevision":revision,"draft":{"fromEventId":from,"toEventId":to,"relationType":"before","hardConstraint":true,"note":"保留关系文字"}})
}
pub(super) fn presentation(
    event: &str,
    chapter: &str,
    scene: Option<&str>,
    revision: i64,
) -> Value {
    json!({"expectedRevision":revision,"draft":{"eventId":event,"chapterId":chapter,"sceneId":scene,"presentationOrder":0,"presentationMode":"flashback","disclosureLevel":"partial","note":"读者此时才知道"}})
}
#[test]
fn timeline_event_combined_links_save_preserve_and_replay_are_atomic() {
    let (db, p) = fixture("timeline-combined");
    let character = save(
        &db,
        &p,
        "character",
        json!({"name":"甲"}),
        "timeline-character",
    )
    .unwrap()
    .data;
    let mut v = input("事件", 0);
    v["links"] = json!([{"entityType":"character","entityId":character["id"],"role":"参与者","note":"关联说明"}]);
    let first = save(&db, &p, "timeline-event", v.clone(), "timeline-create")
        .unwrap()
        .data;
    let id = first["id"].as_str().unwrap();
    assert_eq!(first["revision"], 1);
    assert_eq!(first["links"][0]["role"], "参与者");
    let mut update = input("外部更新", 1);
    update["id"] = json!(id);
    let updated = save(&db, &p, "timeline-event", update, "timeline-update")
        .unwrap()
        .data;
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["links"], first["links"]);
    assert_eq!(
        save(&db, &p, "timeline-event", v, "timeline-create")
            .unwrap()
            .data,
        first
    );
    assert_eq!(
        get(&db, &p, novel::TimelineResourceKind::Event, id),
        updated
    );
    let bad = json!({"id":id,"expectedRevision":2,"links":[{"entityType":"character","entityId":"missing","role":"","note":""}]});
    assert!(command(
        &db,
        &p,
        "timeline-event",
        "links-set",
        bad,
        "timeline-links-fail"
    )
    .is_err());
    assert_eq!(
        get(&db, &p, novel::TimelineResourceKind::Event, id),
        updated
    );
    let mut bad = input("整批不落库", 2);
    bad["links"] = json!([{"entityType":"character","entityId":"missing","role":"","note":""}]);
    assert!(save(&db, &p, "timeline-event", bad, "timeline-atomic-fail").is_err());
    assert_eq!(revision(&db), 2);
    let cleared = command(
        &db,
        &p,
        "timeline-event",
        "links-set",
        json!({"id":id,"expectedRevision":2,"links":[]}),
        "timeline-clear",
    )
    .unwrap();
    assert_eq!(cleared["revision"], 3);
    assert_eq!(cleared["links"], json!([]));
}
#[test]
fn timeline_hard_relation_update_excludes_its_old_edge_but_rejects_real_cycles() {
    let (db, p) = fixture("timeline-relations");
    let a = create(&db, &p, "A", "timeline-a");
    let b = create(&db, &p, "B", "timeline-b");
    let c = create(&db, &p, "C", "timeline-c");
    let aid = a["id"].as_str().unwrap();
    let bid = b["id"].as_str().unwrap();
    let cid = c["id"].as_str().unwrap();
    let first = save(
        &db,
        &p,
        "timeline-relation",
        relation(aid, bid, 3),
        "timeline-relation",
    )
    .unwrap()
    .data;
    let mut change = relation(aid, bid, 4);
    change["id"] = first["id"].clone();
    change["draft"]["relationType"] = json!("after");
    let reverse = save(&db, &p, "timeline-relation", change, "timeline-reverse")
        .unwrap()
        .data;
    assert_eq!(reverse["revision"], 5);
    save(
        &db,
        &p,
        "timeline-relation",
        relation(aid, cid, 5),
        "timeline-a-c",
    )
    .unwrap();
    assert!(save(
        &db,
        &p,
        "timeline-relation",
        relation(cid, bid, 6),
        "timeline-real-cycle"
    )
    .is_err());
    assert_eq!(revision(&db), 6);
    let id = first["id"].as_str().unwrap();
    let d = deletion(&db, &p, novel::TimelineResourceKind::Relation, id);
    let deleted = command(
        &db,
        &p,
        "timeline-relation",
        "delete",
        d.clone(),
        "timeline-rel-delete",
    )
    .unwrap();
    assert_eq!(deleted["revision"], 7);
    assert_eq!(
        command(
            &db,
            &p,
            "timeline-relation",
            "delete",
            d,
            "timeline-rel-delete"
        )
        .unwrap(),
        deleted
    );
}
#[test]
fn timeline_presentations_validate_scene_chapter_and_do_not_rewrite_story_time() {
    let (db, p) = fixture("timeline-presentation");
    let e = create(&db, &p, "未知世界时间", "timeline-p-event");
    let id = e["id"].as_str().unwrap();
    let chapter = save(
        &db,
        &p,
        "chapter",
        json!({"title":"读者章"}),
        "timeline-p-chapter",
    )
    .unwrap()
    .data;
    let cid = chapter["id"].as_str().unwrap();
    db.with_transaction(|conn|{conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at) VALUES ('timeline-scene','cli-novel',?1,'场景','t','t')",[cid])?;Ok(())}).unwrap();
    let first = save(
        &db,
        &p,
        "event-presentation",
        presentation(id, cid, Some("timeline-scene"), 1),
        "timeline-p-create",
    )
    .unwrap()
    .data;
    assert_eq!(first["revision"], 2);
    assert_eq!(
        get(&db, &p, novel::TimelineResourceKind::Event, id)["timeKind"],
        "unknown"
    );
    assert_eq!(
        get(&db, &p, novel::TimelineResourceKind::Event, id)["startValue"],
        ""
    );
    let other = save(
        &db,
        &p,
        "chapter",
        json!({"title":"另一章"}),
        "timeline-p-other",
    )
    .unwrap()
    .data;
    assert!(save(
        &db,
        &p,
        "event-presentation",
        presentation(id, other["id"].as_str().unwrap(), Some("timeline-scene"), 2),
        "timeline-p-wrong-scene"
    )
    .is_err());
    assert_eq!(revision(&db), 2);
    let d = deletion(
        &db,
        &p,
        novel::TimelineResourceKind::Presentation,
        first["id"].as_str().unwrap(),
    );
    command(
        &db,
        &p,
        "event-presentation",
        "delete",
        d,
        "timeline-p-delete",
    )
    .unwrap();
    assert_eq!(revision(&db), 3);
}
#[test]
fn timeline_delete_binds_content_and_links_and_blocks_relative_anchor_dependents() {
    let (db, p) = fixture("timeline-delete");
    let a = create(&db, &p, "锚点", "timeline-anchor");
    let id = a["id"].as_str().unwrap();
    let mut relative = input("三天后", 1);
    relative["draft"]["timeKind"] = json!("relative");
    relative["draft"]["relativeAnchorEventId"] = json!(id);
    relative["draft"]["relativeOffset"] = json!("三天");
    relative["draft"]["timePrecision"] = json!("day");
    let b = save(&db, &p, "timeline-event", relative, "timeline-relative")
        .unwrap()
        .data;
    let preview = novel::preview_timeline_deletion(
        &db,
        &p,
        "cli-novel",
        novel::TimelineResourceKind::Event,
        id,
    )
    .unwrap();
    assert_eq!(preview["blockedByAnchors"].as_array().unwrap().len(), 1);
    assert!(command(
        &db,
        &p,
        "timeline-event",
        "delete",
        deletion(&db, &p, novel::TimelineResourceKind::Event, id),
        "timeline-blocked"
    )
    .is_err());
    assert_eq!(revision(&db), 2);
    let bid = b["id"].as_str().unwrap();
    let d = deletion(&db, &p, novel::TimelineResourceKind::Event, bid);
    command(
        &db,
        &p,
        "timeline-event",
        "delete",
        d,
        "timeline-delete-child",
    )
    .unwrap();
    let old = deletion(&db, &p, novel::TimelineResourceKind::Event, id);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_timeline_events SET summary='同时间戳修改' WHERE id=?1",
            [id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        command(
            &db,
            &p,
            "timeline-event",
            "delete",
            old,
            "timeline-preview-stale"
        ),
        Err(AppError::Conflict(_))
    ));
    let mut d = deletion(&db, &p, novel::TimelineResourceKind::Event, id);
    d["confirm"] = json!(false);
    assert!(command(
        &db,
        &p,
        "timeline-event",
        "delete",
        d,
        "timeline-unconfirmed"
    )
    .is_err());
    let d = deletion(&db, &p, novel::TimelineResourceKind::Event, id);
    let deleted = command(
        &db,
        &p,
        "timeline-event",
        "delete",
        d.clone(),
        "timeline-deleted",
    )
    .unwrap();
    assert_eq!(
        command(&db, &p, "timeline-event", "delete", d, "timeline-deleted").unwrap(),
        deleted
    );
}
