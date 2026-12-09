//! 事件删除的弧光/阶段/历史引用、保留弱关联与外层事务版本传播。
use super::timeline_tests::{
    command, command_guard, create, deletion, get, presentation, revision,
};
use super::*;
use crate::{
    agent_access::domains::novel::{
        self, ArcResourceKind as ArcKind, TimelineResourceKind as Kind,
    },
    commands::novel_timeline_scene as business,
};

#[test]
fn character_events_filter_by_saved_id_and_keep_stable_pages() {
    let (db, p) = fixture("character-event-pages");
    let person = |request| save(&db, &p, "character", json!({"name":"同名人物"}), request).unwrap().data;
    let a = person("first-person");
    let b = person("other-person");
    let a_id = a["id"].as_str().unwrap();
    let page = |id: &str, skip| novel::read_character_events(&db, &p, "cli-novel", id, Some(1), Some(skip)).unwrap();
    let anchor = create(&db, &p, "未参与的锚点", "character-event-anchor");
    for (index, character) in [&a, &a, &b].iter().enumerate() {
        let mut value = super::timeline_tests::input("同名事件", revision(&db));
        value["draft"]["timeKind"] = json!("relative");
        value["draft"]["timePrecision"] = json!("day");
        value["draft"]["relativeAnchorEventId"] = anchor["id"].clone();
        value["draft"]["relativeOffset"] = json!("一日后");
        value["links"] = json!([{"entityType":"character","entityId":character["id"],"role":"目击者","note":"在场"}]);
        save(&db, &p, "timeline-event", value, &format!("character-event-{index}")).unwrap();
    }
    let first = page(a_id, 0);
    let second = page(a_id, 1);
    assert_eq!(first["characterId"], a["id"]);
    assert_eq!(first["total"], 2);
    assert_eq!(first["events"][0]["anchorTitle"], anchor["title"]);
    assert_eq!(first["events"][0]["role"], "目击者");
    assert_eq!(first["events"][0]["note"], "在场");
    let row = &first["events"][0];
    let other = &second["events"][0];
    assert_ne!(row["event"]["id"], other["event"]["id"]);
    assert_ne!(row["linkId"], other["linkId"]);
    assert_eq!(page(a_id, 2)["events"], json!([]));
    assert_eq!(page(b["id"].as_str().unwrap(), 0)["total"], 1);
    command(&db, &p, "timeline-event", "links-set",
        json!({"id":row["event"]["id"],"expectedRevision":revision(&db),"links":[]}), "remove-participant").unwrap();
    assert_eq!(page(a_id, 0)["events"], second["events"]);
    assert!(novel::read_character_events(&db, &p, "cli-novel", "missing", None, None).is_err());
    assert!(novel::read_character_events(&db, &p, "cli-novel", a_id, Some(0), None).is_err());
    assert!(novel::read_character_events(&db, &p, "cli-novel", a_id, None, Some(-1)).is_err());
}

fn node(db: &Db, p: &Principal, arc: &str, event: &str, request: &str) -> Value {
    save(db,p,"arc-node",json!({"arcId":arc,"draft":{"title":"节点","description":"保留成长文字","timelineEventId":event}}),request).unwrap().data
}
#[test]
fn timeline_delete_updates_all_fk_reference_versions_once_and_preserves_evidence() {
    let (db, p, a, b, arc) = arc_tests::arc_fixture("timeline-event-refs");
    let event = create(&db, &p, "起点", "timeline-ref-event");
    let id = event["id"].as_str().unwrap();
    let n1 = node(&db, &p, &arc, id, "timeline-node1");
    let n2 = node(&db, &p, &arc, id, "timeline-node2");
    let before_arc = arc_tests::read(&db, &p, ArcKind::Arc, &arc)["revision"]
        .as_i64()
        .unwrap();
    let relation = arc_tests::relation(&db, &p, &a, &b);
    let stage=save(&db,&p,"relation-stage",json!({"relationId":relation,"draft":{"label":"阶段","relationType":"friend","changeReason":"保留原因","startEventId":id,"endEventId":id}}),"timeline-ref-stage").unwrap().data;
    let relation_before = novel::get_relation(&db, &p, "cli-novel", &relation).unwrap()["revision"]
        .as_i64()
        .unwrap();
    let thread = save(
        &db,
        &p,
        "thread",
        json!({"draft":{"threadKind":"clue","title":"线索","status":"planned"}}),
        "timeline-ref-thread",
    )
    .unwrap()
    .data;
    let tid = thread["id"].as_str().unwrap();
    db.with_transaction(|conn|{
        conn.execute("UPDATE novel_story_thread_status_history SET timeline_event_id=?1 WHERE thread_id=?2",rusqlite::params![id,tid])?;
        conn.execute("INSERT INTO novel_story_thread_links(id,project_id,thread_id,role,target_type,target_id,note,created_at) VALUES('timeline-weak-thread','cli-novel',?1,'evidence','timeline_event',?2,'不能丢证据','t')",rusqlite::params![tid,id])?;
        Ok(())
    }).unwrap();
    let preview = novel::preview_timeline_deletion(&db, &p, "cli-novel", Kind::Event, id).unwrap();
    assert_eq!(preview["impact"]["arcNodesDetached"], 2);
    assert_eq!(preview["impact"]["arcParentsTouched"], 1);
    assert_eq!(preview["impact"]["relationStagesDetached"], 1);
    assert_eq!(preview["impact"]["threadHistoryDetached"], 1);
    command(
        &db,
        &p,
        "timeline-event",
        "delete",
        deletion(&db, &p, Kind::Event, id),
        "timeline-ref-delete",
    )
    .unwrap();
    for n in [n1, n2] {
        let row = arc_tests::read(&db, &p, ArcKind::Node, n["id"].as_str().unwrap());
        assert!(row["timelineEventId"].is_null());
        assert_eq!(row["revision"], 2);
        assert_eq!(row["description"], "保留成长文字");
    }
    assert_eq!(
        arc_tests::read(&db, &p, ArcKind::Arc, &arc)["revision"],
        before_arc + 1
    );
    let row = arc_tests::read(&db, &p, ArcKind::Stage, stage["id"].as_str().unwrap());
    assert!(row["startEventId"].is_null());
    assert!(row["endEventId"].is_null());
    assert_eq!(row["revision"], 2);
    assert_eq!(row["changeReason"], "保留原因");
    assert_eq!(
        novel::get_relation(&db, &p, "cli-novel", &relation).unwrap()["revision"],
        relation_before + 1
    );
    let t = novel::get_thread(&db, &p, "cli-novel", tid).unwrap();
    assert_eq!(t["revision"], 2);
    db.with_read(|conn|{let count:i64=conn.query_row("SELECT COUNT(*) FROM novel_story_thread_links WHERE id='timeline-weak-thread' AND note='不能丢证据'",[],|r|r.get(0))?;assert_eq!(count,1);let target:Option<String>=conn.query_row("SELECT timeline_event_id FROM novel_story_thread_status_history WHERE thread_id=?1",[tid],|r|r.get(0))?;assert!(target.is_none());Ok(())}).unwrap();
}
#[test]
fn timeline_new_refs_invalidate_preview_and_failed_response_restores_refs_and_versions() {
    let (db, p, _, _, arc) = arc_tests::arc_fixture("timeline-ref-rollback");
    let e = create(&db, &p, "事件", "timeline-rref-event");
    let id = e["id"].as_str().unwrap();
    let old = deletion(&db, &p, Kind::Event, id);
    let n = node(&db, &p, &arc, id, "timeline-rref-node");
    assert!(matches!(
        command(
            &db,
            &p,
            "timeline-event",
            "delete",
            old,
            "timeline-rref-stale"
        ),
        Err(AppError::Conflict(_))
    ));
    let before_node = arc_tests::read(&db, &p, ArcKind::Node, n["id"].as_str().unwrap());
    let before_arc = arc_tests::read(&db, &p, ArcKind::Arc, &arc);
    assert!(command_guard(
        &db,
        &p,
        "timeline-event",
        "delete",
        deletion(&db, &p, Kind::Event, id),
        "timeline-rref-fail",
        &thread_tests::Fail
    )
    .is_err());
    assert_eq!(
        arc_tests::read(&db, &p, ArcKind::Node, n["id"].as_str().unwrap()),
        before_node
    );
    assert_eq!(arc_tests::read(&db, &p, ArcKind::Arc, &arc), before_arc);
    assert_eq!(get(&db, &p, Kind::Event, id)["title"], "事件");
    assert_eq!(revision(&db), 1);
}
#[test]
fn timeline_scene_and_chapter_deletions_advance_global_version_and_preserve_event() {
    let (db, p) = fixture("timeline-chapter-ref");
    let e = create(&db, &p, "世界事件", "timeline-chref-event");
    let id = e["id"].as_str().unwrap();
    let ch = save(
        &db,
        &p,
        "chapter",
        json!({"title":"章"}),
        "timeline-chref-chapter",
    )
    .unwrap()
    .data;
    let cid = ch["id"].as_str().unwrap();
    db.with_transaction(|conn|{conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at) VALUES('timeline-delete-scene','cli-novel',?1,'场景','t','t')",[cid])?;Ok(())}).unwrap();
    let pres = save(
        &db,
        &p,
        "event-presentation",
        presentation(id, cid, Some("timeline-delete-scene"), 1),
        "timeline-chref-pres",
    )
    .unwrap()
    .data;
    business::scene_delete_impl(&db, "cli-novel", "timeline-delete-scene").unwrap();
    assert_eq!(revision(&db), 3);
    assert!(get(&db, &p, Kind::Presentation, pres["id"].as_str().unwrap())["sceneId"].is_null());
    crate::commands::project_workspace::novel_chapter_delete_impl(&db, cid).unwrap();
    assert_eq!(revision(&db), 4);
    assert_eq!(get(&db, &p, Kind::Event, id)["title"], "世界事件");
}
#[test]
fn timeline_readonly_delete_preview_never_mutates_or_increments_version() {
    let (db, p) = fixture("timeline-read-preview");
    let e = create(&db, &p, "保留", "timeline-read-event");
    let id = e["id"].as_str().unwrap();
    let preview =
        business::timeline_read_impl(&db, "cli-novel", Some("timeline-event"), Some(id)).unwrap();
    assert_eq!(preview["target"]["id"], id);
    assert_eq!(revision(&db), 1);
    assert_eq!(get(&db, &p, Kind::Event, id)["title"], "保留");
    assert!(business::timeline_read_impl(&db, "cli-novel", Some("timeline-event"), None).is_err());
    assert!(business::timeline_read_impl(&db, "cli-novel", Some("invalid"), Some(id)).is_err());
    assert_eq!(revision(&db), 1);
}
