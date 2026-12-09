//! 大纲/章节弱引用变化的版本传播、预览和事务回滚。
use super::outline_tests::{command, create, deletion, get, revision};
use super::*;
use crate::{
    agent_access::domains::novel::{self, ArcResourceKind as Kind},
    commands::novel_story_planning as business,
};
fn arc_node(db: &Db, p: &Principal, arc: &str, outline: &str, request: &str) -> Value {
    save(db,p,"arc-node",json!({"arcId":arc,"draft":{"title":"保留弧光节点","description":"不能删除的正文说明","outlineNodeId":outline}}),request).unwrap().data
}
#[test]
fn outline_delete_nulls_arc_refs_and_bumps_each_child_and_parent_once() {
    let (db, p, _, _, arc) = arc_tests::arc_fixture("outline-arc-delete");
    let a = create(&db, &p, "A", None, "outline-arc-a");
    let aid = a["id"].as_str().unwrap();
    let b = create(&db, &p, "B", Some(aid), "outline-arc-b");
    let bid = b["id"].as_str().unwrap();
    let n1 = arc_node(&db, &p, &arc, aid, "outline-arc-n1");
    let n2 = arc_node(&db, &p, &arc, bid, "outline-arc-n2");
    let before = arc_tests::read(&db, &p, Kind::Arc, &arc)["revision"]
        .as_i64()
        .unwrap();
    let preview = novel::preview_outline_deletion(&db, &p, "cli-novel", aid).unwrap();
    assert_eq!(preview["impact"]["arcNodesDetached"], 2);
    assert_eq!(preview["impact"]["arcsTouched"], 1);
    command(
        &db,
        &p,
        "delete",
        deletion(&db, &p, aid),
        "outline-delete-arcs",
    )
    .unwrap();
    assert_eq!(
        arc_tests::read(&db, &p, Kind::Arc, &arc)["revision"],
        before + 1
    );
    for row in [n1, n2] {
        let current = arc_tests::read(&db, &p, Kind::Node, row["id"].as_str().unwrap());
        assert!(current["outlineNodeId"].is_null());
        assert_eq!(current["revision"], 2);
        assert_eq!(current["description"], "不能删除的正文说明");
    }
}
#[test]
fn outline_delete_hash_tracks_new_arc_refs_and_rollback_restores_reference_versions() {
    let (db, p, _, _, arc) = arc_tests::arc_fixture("outline-arc-rollback");
    let a = create(&db, &p, "A", None, "outline-ref-a");
    let id = a["id"].as_str().unwrap();
    let old = deletion(&db, &p, id);
    let node = arc_node(&db, &p, &arc, id, "outline-ref-new");
    assert!(matches!(
        command(&db, &p, "delete", old, "outline-ref-old-preview"),
        Err(AppError::Conflict(_))
    ));
    let before_node = arc_tests::read(&db, &p, Kind::Node, node["id"].as_str().unwrap());
    let before_arc = arc_tests::read(&db, &p, Kind::Arc, &arc);
    let payload = deletion(&db, &p, id);
    assert!(novel::delete_outline_node(
        &db,
        &p,
        "cli-novel",
        serde_json::from_value(payload).unwrap(),
        "outline-ref-rollback",
        &thread_tests::Fail
    )
    .is_err());
    assert_eq!(
        arc_tests::read(&db, &p, Kind::Node, node["id"].as_str().unwrap()),
        before_node
    );
    assert_eq!(arc_tests::read(&db, &p, Kind::Arc, &arc), before_arc);
    assert_eq!(revision(&db), 1);
    assert_eq!(get(&db, &p, id)["title"], "A");
}
#[test]
fn chapter_and_volume_delete_invalidate_outline_and_keep_plan_text() {
    let (db, p) = fixture("outline-chapter-ref");
    let volume = save(
        &db,
        &p,
        "volume",
        json!({"title":"卷"}),
        "outline-ref-volume",
    )
    .unwrap()
    .data;
    for (n, in_volume) in [(0, false), (1, true)] {
        let chapter = save(
            &db,
            &p,
            "chapter",
            json!({"title":"章","volumeId":if in_volume {volume["id"].clone()} else {Value::Null}}),
            &format!("outline-ref-chapter-{n}"),
        )
        .unwrap()
        .data;
        let mut v = outline_tests::input("保留规划", None, revision(&db));
        v["draft"]["targetChapterId"] = chapter["id"].clone();
        let node = save(&db, &p, "outline", v, &format!("outline-ref-node-{n}"))
            .unwrap()
            .data;
        let old = revision(&db);
        if in_volume {
            crate::commands::project_workspace::novel_volume_delete_impl(
                &db,
                volume["id"].as_str().unwrap(),
            )
            .unwrap();
        } else {
            crate::commands::project_workspace::novel_chapter_delete_impl(
                &db,
                chapter["id"].as_str().unwrap(),
            )
            .unwrap();
        }
        assert_eq!(revision(&db), old + 1);
        let current = get(&db, &p, node["id"].as_str().unwrap());
        assert!(current["targetChapterId"].is_null());
        assert_eq!(current["title"], "保留规划");
    }
}
#[test]
fn plotline_delete_invalidates_outline_associations_and_read_preview_never_writes() {
    let (db, p) = fixture("outline-plot-ref");
    let plot = plotline_tests::create(&db, &p, "主线", "outline-plot-ref-create");
    let mut v = outline_tests::input("节点", None, 0);
    v["plotlineIds"] = json!([plot["id"]]);
    let a = save(&db, &p, "outline", v, "outline-plot-node")
        .unwrap()
        .data;
    let id = a["id"].as_str().unwrap();
    let before = json!(business::story_planning_snapshot_impl(&db, "cli-novel").unwrap());
    let preview =
        business::story_planning_read_with_outline_impl(&db, "cli-novel", None, Some(id)).unwrap();
    assert_eq!(preview["impact"]["nodeLinksRemoved"], 1);
    assert_eq!(
        json!(business::story_planning_snapshot_impl(&db, "cli-novel").unwrap()),
        before
    );
    assert!(
        business::story_planning_read_with_outline_impl(&db, "cli-novel", Some("a"), Some(id))
            .is_err()
    );
    crate::commands::novel_story_planning::plotline_delete_impl(
        &db,
        "cli-novel",
        plot["id"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(revision(&db), 2);
    assert_eq!(get(&db, &p, id)["plotlineIds"], json!([]));
}

#[test]
fn outline_scene_lookup_uses_direct_links_and_preserves_worldview_location_semantics() {
    use super::scene_tests;
    let (db, principal) = fixture("outline-scenes");
    let project = "cli-novel";
    let parent = create(&db, &principal, "进城", None, "plan");
    let node = parent["id"].as_str().unwrap();
    let child = create(&db, &principal, "进城", Some(node), "child");
    let chapter = scene_tests::chapter(&db, &principal, "北门");
    // 同一字符串可在不同类型的表中出现；主地点与子节点都不能算作本节点的场景。
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO novel_worldview_entries(id,project_id,kind,name,created_at,updated_at)
                      VALUES(?1,?2,'location','城门','t','t')",
            rusqlite::params![node, project],
        )?;
        Ok(())
    })
    .unwrap();
    let mut location = scene_tests::input(&chapter, "同名场景", 0);
    location["draft"]["locationId"] = json!(node);
    let place = save(&db, &principal, "scene", location, "place-only")
        .unwrap()
        .data;
    let mut sub = scene_tests::input(&chapter, "同名场景", 1);
    sub["links"] =
        json!([{"entityType":"outline_node","entityId":child["id"],"role":"准备","note":"子节点"}]);
    save(&db, &principal, "scene", sub, "child-only").unwrap();
    let linked = |offset| {
        novel::scenes_using_outline_node(&db, &principal, project, node, Some(1), Some(offset))
            .unwrap()
    };
    assert_eq!(
        linked(0),
        json!({"outlineNodeId":node,"total":0,"scenes":[]})
    );
    let mut first = scene_tests::input(&chapter, "同名场景", 2);
    first["draft"]["sortOrder"] = json!(2);
    first["links"] =
        json!([{"entityType":"outline_node","entityId":node,"role":"转折","note":"北门触发"}]);
    let first = save(&db, &principal, "scene", first, "turn").unwrap().data;
    let mut second = scene_tests::input(&chapter, "同名场景", 3);
    second["draft"]["sortOrder"] = json!(10);
    second["links"] = json!([{"entityType":"outline_node","entityId":node,"role":"","note":""}]);
    let second = save(&db, &principal, "scene", second, "after")
        .unwrap()
        .data;
    let page = linked(0);
    assert_eq!(page["total"], 2);
    let row = &page["scenes"][0];
    assert_eq!(row["sceneId"], first["id"]);
    assert_eq!(row["chapterId"], chapter);
    assert_eq!(row["role"], "转折");
    assert_eq!(row["note"], "北门触发");
    assert_eq!(row["primaryLocation"], false);
    assert_eq!(row["linked"], true);
    assert_eq!(linked(1)["scenes"][0]["sceneId"], second["id"]);
    assert_eq!(linked(2)["scenes"], json!([]));
    let places = novel::scenes_using_worldview(&db, &principal, project, node, None, None).unwrap();
    assert_eq!(places["total"], 1);
    assert_eq!(places["scenes"][0]["sceneId"], place["id"]);
    assert!(places.get("outlineNodeId").is_none());
    assert!(
        novel::scenes_using_outline_node(&db, &principal, project, "missing", None, None).is_err()
    );
    assert!(
        novel::scenes_using_outline_node(&db, &principal, project, node, Some(0), None).is_err()
    );
    assert!(
        novel::scenes_using_outline_node(&db, &principal, "another-project", node, None, None)
            .is_err()
    );
    command(
        &db,
        &principal,
        "delete",
        deletion(&db, &principal, node),
        "delete-plan",
    )
    .unwrap();
    assert!(novel::scenes_using_outline_node(&db, &principal, project, node, None, None).is_err());
    assert_eq!(
        scene_tests::get(&db, &principal, first["id"].as_str().unwrap())["links"],
        json!([])
    );
}
