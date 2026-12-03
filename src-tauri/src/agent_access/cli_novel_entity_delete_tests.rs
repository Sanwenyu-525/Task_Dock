//! 删除确认绑定全部引用内容；失败保留业务、版本和历史证据。
use super::timeline_tests::{command, command_guard};
use super::*;
use crate::{
    agent_access::domains::novel,
    commands::novel_workspace::{self as business, NovelEntityKind as Kind},
};
pub(super) fn preview(db: &Db, p: &Principal, kind: Kind, id: &str) -> Value {
    novel::preview_entity_deletion(db, p, "cli-novel", kind, id).unwrap()
}
pub(super) fn deletion(db: &Db, p: &Principal, kind: Kind, id: &str) -> Value {
    let v = preview(db, p, kind, id);
    json!({"id":id,"expectedRevision":v["target"]["revision"],"previewHash":v["previewHash"],"confirm":true})
}
#[test]
fn entity_character_delete_cascades_strong_links_preserves_weak_evidence_and_rolls_back() {
    let (db, p, a, b, arc) = arc_tests::arc_fixture("entity-delete-character");
    let ch = scene_tests::chapter(&db, &p, "保留章");
    entity_ref_tests::add(&db, &p, &ch, "character", &a, None, "entity-char-ref");
    let rel = arc_tests::relation(&db, &p, &a, &b);
    save(
        &db,
        &p,
        "arc-node",
        json!({"arcId":arc,"draft":{"title":"节点"}}),
        "entity-char-node",
    )
    .unwrap();
    save(
        &db,
        &p,
        "relation-stage",
        json!({"relationId":rel,"draft":{"label":"阶段","relationType":"friend"}}),
        "entity-char-stage",
    )
    .unwrap();
    let mut s = scene_tests::input(&ch, "保留场景", 0);
    s["draft"]["povCharacterId"] = json!(a);
    s["links"] = json!([{"entityType":"character","entityId":a,"role":"出场","note":"原注释"}]);
    let scene = save(&db, &p, "scene", s, "entity-char-scene").unwrap().data;
    let mut e = timeline_tests::input("保留事件", 0);
    e["links"] = json!([{"entityType":"character","entityId":a,"role":"参与者","note":"原注释"}]);
    save(&db, &p, "timeline-event", e, "entity-char-event").unwrap();
    let thread = save(
        &db,
        &p,
        "thread",
        json!({"draft":{"threadKind":"clue","title":"保留线索"}}),
        "entity-char-thread",
    )
    .unwrap()
    .data;
    command(&db,&p,"thread","links-set",json!({"id":thread["id"],"expectedRevision":1,"links":[{"role":"related","targetType":"character","targetId":a,"note":"历史证据"}]}),"entity-char-thread-link").unwrap();
    let v = preview(&db, &p, Kind::Character, &a);
    for k in [
        "relationsDeleted",
        "arcsDeleted",
        "arcNodesDeleted",
        "relationStagesDeleted",
        "entityRefsDeleted",
        "timelineLinksRemoved",
        "sceneLinksRemoved",
        "scenePovDetached",
        "weakThreadLinksPreserved",
    ] {
        assert_eq!(v["impact"][k], 1, "{k}");
    }
    let input = deletion(&db, &p, Kind::Character, &a);
    assert!(command_guard(
        &db,
        &p,
        "character",
        "delete",
        input.clone(),
        "entity-char-fail",
        &thread_tests::Fail
    )
    .is_err());
    assert_eq!(preview(&db, &p, Kind::Character, &a), v);
    let deleted = command(
        &db,
        &p,
        "character",
        "delete",
        input.clone(),
        "entity-char-delete",
    )
    .unwrap();
    assert_eq!(deleted["revision"], 2);
    assert_eq!(
        command(&db, &p, "character", "delete", input, "entity-char-delete").unwrap(),
        deleted
    );
    assert_eq!(entity_ref_tests::refs(&db, &p, &ch)["refsRevision"], 2);
    assert_eq!(scene_tests::revision(&db), 2);
    assert_eq!(timeline_tests::revision(&db), 2);
    let after = scene_tests::get(&db, &p, scene["id"].as_str().unwrap());
    assert!(after["povCharacterId"].is_null());
    assert_eq!(after["title"], "保留场景");
    assert_eq!(after["links"], json!([]));
    db.with_read(|c| {
        let n: i64 = c.query_row(
            "SELECT COUNT(*) FROM novel_story_thread_links WHERE target_id=?1 AND note='历史证据'",
            [&a],
            |r| r.get(0),
        )?;
        assert_eq!(n, 1);
        let n: i64 = c.query_row(
            "SELECT COUNT(*) FROM novel_chapters WHERE id=?1",
            [&ch],
            |r| r.get(0),
        )?;
        assert_eq!(n, 1);
        Ok(())
    })
    .unwrap();
}
#[test]
fn entity_worldview_delete_preview_binds_same_timestamp_child_changes_and_detaches_locations() {
    let (db, p) = fixture("entity-delete-world");
    let ch = scene_tests::chapter(&db, &p, "章");
    let world = save(
        &db,
        &p,
        "worldview",
        json!({"kind":"location","name":"旧城"}),
        "entity-world",
    )
    .unwrap()
    .data;
    let id = world["id"].as_str().unwrap();
    entity_ref_tests::add(&db, &p, &ch, "worldview", id, None, "entity-world-ref");
    let mut s = scene_tests::input(&ch, "场景", 0);
    s["draft"]["locationId"] = json!(id);
    let scene = save(&db, &p, "scene", s, "entity-world-scene")
        .unwrap()
        .data;
    let mut e = timeline_tests::input("事件", 0);
    e["draft"]["locationId"] = json!(id);
    e["links"] = json!([{"entityType":"worldview","entityId":id,"role":"背景","note":"原文"}]);
    let event = save(&db, &p, "timeline-event", e, "entity-world-event")
        .unwrap()
        .data;
    command(&db,&p,"continuity","ai-import",json!({"expectedRevision":0,"candidates":[{"title":"保留发现","explanation":"保留解释","severity":"medium","confidence":0.7,"targetType":"chapter","targetId":ch,"evidence":[{"refType":"worldview","refId":id,"role":"证据","excerpt":"保留摘录"}]}]}),"entity-world-evidence").unwrap();
    let old = deletion(&db, &p, Kind::Worldview, id);
    db.with_transaction(|c| {
        c.execute(
            "UPDATE novel_timeline_event_links SET note='同时间新文字' WHERE entity_id=?1",
            [id],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        command(&db, &p, "worldview", "delete", old, "entity-world-old"),
        Err(AppError::Conflict(_))
    ));
    let v = preview(&db, &p, Kind::Worldview, id);
    assert_eq!(v["impact"]["weakContinuityEvidencePreserved"], 1);
    let before = continuity_tests::snapshot(&db, &p);
    business::novel_worldview_delete_impl(&db, id).unwrap();
    assert_eq!(continuity_tests::snapshot(&db, &p), before);
    assert_eq!(entity_ref_tests::refs(&db, &p, &ch)["refsRevision"], 2);
    assert!(scene_tests::get(&db, &p, scene["id"].as_str().unwrap())["locationId"].is_null());
    assert!(timeline_tests::get(
        &db,
        &p,
        novel::TimelineResourceKind::Event,
        event["id"].as_str().unwrap()
    )["locationId"]
        .is_null());
    assert_eq!(scene_tests::revision(&db), 2);
    assert_eq!(timeline_tests::revision(&db), 2);
}
#[test]
fn entity_worldview_kind_changes_protect_location_and_history_bindings_and_advance_refs() {
    let (db, p) = fixture("entity-kind");
    let ch = scene_tests::chapter(&db, &p, "章");
    let world = save(
        &db,
        &p,
        "worldview",
        json!({"kind":"location","name":"城"}),
        "entity-kind-world",
    )
    .unwrap()
    .data;
    let id = world["id"].as_str().unwrap();
    entity_ref_tests::add(&db, &p, &ch, "worldview", id, None, "entity-kind-ref");
    let mut s = scene_tests::input(&ch, "场景", 0);
    s["draft"]["locationId"] = json!(id);
    let scene = save(&db, &p, "scene", s, "entity-kind-scene").unwrap().data;
    assert!(save(
        &db,
        &p,
        "worldview",
        json!({"id":id,"expectedRevision":1,"kind":"event"}),
        "entity-kind-blocked"
    )
    .is_err());
    assert_eq!(entity_ref_tests::refs(&db, &p, &ch)["refsRevision"], 1);
    let mut s = scene_tests::input(&ch, "场景", 1);
    s["id"] = scene["id"].clone();
    save(&db, &p, "scene", s, "entity-kind-clear").unwrap();
    let changed = save(
        &db,
        &p,
        "worldview",
        json!({"id":id,"expectedRevision":1,"kind":"event"}),
        "entity-kind-change",
    )
    .unwrap()
    .data;
    assert_eq!(changed["revision"], 2);
    assert_eq!(entity_ref_tests::refs(&db, &p, &ch)["refsRevision"], 2);
    let mut e = timeline_tests::input("历史", 0);
    e["links"] = json!([{"entityType":"worldview","entityId":id,"role":"\u{3000}worldview_history\u{3000}","note":""}]);
    let ev = save(&db, &p, "timeline-event", e, "entity-kind-history")
        .unwrap()
        .data;
    assert!(save(
        &db,
        &p,
        "worldview",
        json!({"id":id,"expectedRevision":2,"kind":"item"}),
        "entity-kind-history-blocked"
    )
    .is_err());
    command(
        &db,
        &p,
        "timeline-event",
        "links-set",
        json!({"id":ev["id"],"expectedRevision":1,"links":[]}),
        "entity-kind-unlink",
    )
    .unwrap();
    business::novel_worldview_save_impl(
        &db,
        Some(id.into()),
        "cli-novel".into(),
        "item".into(),
        "物件".into(),
        "".into(),
        vec![],
        None,
    )
    .unwrap();
    assert_eq!(entity_ref_tests::refs(&db, &p, &ch)["refsRevision"], 3);
}
