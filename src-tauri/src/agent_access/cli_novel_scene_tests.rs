//! 场景四条写路径：原子关联、完整重排、版本冲突、冻结重放和回滚。
use super::timeline_tests::{command, command_guard};
use super::*;
use crate::{agent_access::domains::novel, commands::novel_timeline_scene as business};
pub(super) fn revision(db: &Db) -> i64 {
    business::scene_planning_snapshot_impl(db, "cli-novel")
        .unwrap()
        .scene_revision
}
pub(super) fn chapter(db: &Db, p: &Principal, title: &str) -> String {
    save(
        db,
        p,
        "chapter",
        json!({"title":title}),
        &format!("scene-ch-{title}"),
    )
    .unwrap()
    .data["id"]
        .as_str()
        .unwrap()
        .to_string()
}
pub(super) fn input(chapter: &str, title: &str, rev: i64) -> Value {
    json!({"expectedRevision":rev,"draft":{"chapterId":chapter,"title":title,"summary":"场景摘要","sortOrder":0,"sceneGoal":"目的","conflict":"冲突","outcome":"结果","povCharacterId":null,"locationId":null,"storyTimeRef":"未知","targetWordCount":500,"emotionalStart":"平静","emotionalEnd":"惊讶","status":"planned"}})
}
pub(super) fn create(db: &Db, p: &Principal, chapter: &str, title: &str) -> Value {
    save(
        db,
        p,
        "scene",
        input(chapter, title, revision(db)),
        &format!("scene-create-{title}"),
    )
    .unwrap()
    .data
}
pub(super) fn get(db: &Db, p: &Principal, id: &str) -> Value {
    novel::get_scene(db, p, "cli-novel", id).unwrap()
}
pub(super) fn deletion(db: &Db, p: &Principal, id: &str) -> Value {
    let preview = novel::preview_scene_deletion(db, p, "cli-novel", id).unwrap();
    json!({"id":id,"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true})
}

#[test]
fn scene_preconditions_roundtrip_preserves_legacy_updates_and_checks_unicode_limit() {
    let (db, p) = fixture("scene-preconditions");
    let ch = chapter(&db, &p, "夜渡");
    let original = create(&db, &p, &ch, "渡口");
    assert_eq!(original["preconditions"], "");
    let id = original["id"].as_str().unwrap();
    let update = |rev, value: Option<&str>, request| {
        let mut payload = input(&ch, "渡口", rev);
        payload["id"] = json!(id);
        if let Some(value) = value {
            payload["draft"]["preconditions"] = json!(value);
        }
        save(&db, &p, "scene", payload, request)
    };
    let conditions = format!("潮落\n{}", "🌊".repeat(1997));
    assert_eq!(conditions.chars().count(), 2000);
    assert_eq!(
        update(1, Some(&conditions), "set").unwrap().data["preconditions"],
        conditions
    );
    assert_eq!(
        update(2, None, "legacy").unwrap().data["preconditions"],
        conditions
    );
    assert!(matches!(
        update(2, Some(""), "stale"),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        update(3, Some(&(conditions.clone() + "舟")), "long"),
        Err(AppError::Validation(_))
    ));
    let snap = business::scene_planning_snapshot_impl(&db, "cli-novel").unwrap();
    assert_eq!(snap.scene_revision, 3);
    assert_eq!(snap.scenes[0].preconditions, conditions);
    let cleared = update(3, Some(""), "clear").unwrap().data;
    assert_eq!(cleared["revision"], 4);
    assert_eq!(get(&db, &p, id)["preconditions"], "");
}

#[test]
fn scene_combined_links_save_preserve_and_frozen_replay() {
    let (db, p) = fixture("scene-combined");
    let ch = chapter(&db, &p, "章");
    let character = save(
        &db,
        &p,
        "character",
        json!({"name":"甲"}),
        "scene-character",
    )
    .unwrap()
    .data;
    let mut v = input(&ch, "首次", 0);
    v["links"] = json!([{"entityType":"character","entityId":character["id"],"role":"参与者","note":"证据"}]);
    let first = save(&db, &p, "scene", v.clone(), "scene-combined-create")
        .unwrap()
        .data;
    assert_eq!(first["revision"], 1);
    assert_eq!(first["links"][0]["note"], "证据");
    let id = first["id"].as_str().unwrap();
    let mut update = input(&ch, "第二次", 1);
    update["id"] = json!(id);
    let second = save(&db, &p, "scene", update, "scene-combined-update")
        .unwrap()
        .data;
    assert_eq!(second["links"], first["links"]);
    assert_eq!(second["revision"], 2);
    assert_eq!(
        save(&db, &p, "scene", v, "scene-combined-create")
            .unwrap()
            .data,
        first
    );
    assert_eq!(get(&db, &p, id)["title"], "第二次");
    let cleared = command(
        &db,
        &p,
        "scene",
        "links-set",
        json!({"id":id,"expectedRevision":2,"links":[]}),
        "scene-clear",
    )
    .unwrap();
    assert_eq!(cleared["revision"], 3);
    assert_eq!(cleared["links"], json!([]));
    assert!(matches!(
        command(
            &db,
            &p,
            "scene",
            "links-set",
            json!({"id":id,"expectedRevision":2,"links":[]}),
            "scene-stale"
        ),
        Err(AppError::Conflict(_))
    ));
}
#[test]
fn scene_reorder_rejects_duplicate_missing_foreign_ids_and_returns_small_response() {
    let (db, p) = fixture("scene-reorder");
    let ch = chapter(&db, &p, "章");
    let other = chapter(&db, &p, "别章");
    let a = create(&db, &p, &ch, "甲");
    let b = create(&db, &p, &ch, "乙");
    let c = create(&db, &p, &other, "丙");
    let aid = a["id"].as_str().unwrap();
    let bid = b["id"].as_str().unwrap();
    for (i, ids) in [json!([aid, aid]), json!([aid]), json!([aid, c["id"]])]
        .into_iter()
        .enumerate()
    {
        assert!(command(
            &db,
            &p,
            "scene",
            "reorder",
            json!({"chapterId":ch,"expectedRevision":3,"orderedIds":ids}),
            &format!("scene-order-bad-{i}")
        )
        .is_err());
        assert_eq!(revision(&db), 3);
    }
    let result = command(
        &db,
        &p,
        "scene",
        "reorder",
        json!({"chapterId":ch,"expectedRevision":3,"orderedIds":[bid,aid]}),
        "scene-order-good",
    )
    .unwrap();
    assert_eq!(result["revision"], 4);
    assert_eq!(result["orderedIds"], json!([bid, aid]));
    assert!(result.get("summary").is_none());
    assert_eq!(get(&db, &p, aid)["sortOrder"], 1);
    assert_eq!(get(&db, &p, bid)["sortOrder"], 0);
}
#[test]
fn scene_all_write_paths_roll_back_with_response_and_invalid_combined_links() {
    let (db, p) = fixture("scene-rollback");
    let ch = chapter(&db, &p, "章");
    let a = create(&db, &p, &ch, "甲");
    let id = a["id"].as_str().unwrap();
    let before = json!(business::scene_planning_snapshot_impl(&db, "cli-novel").unwrap());
    let mut update = input(&ch, "不能落库", 1);
    update["id"] = json!(id);
    for (i, (action, v)) in [
        ("save", input(&ch, "不能新建", 1)),
        ("save", update),
        (
            "links-set",
            json!({"id":id,"expectedRevision":1,"links":[]}),
        ),
        (
            "reorder",
            json!({"chapterId":ch,"expectedRevision":1,"orderedIds":[id]}),
        ),
        ("delete", deletion(&db, &p, id)),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(command_guard(
            &db,
            &p,
            "scene",
            action,
            v,
            &format!("scene-rollback-{i}"),
            &thread_tests::Fail
        )
        .is_err());
        assert_eq!(
            json!(business::scene_planning_snapshot_impl(&db, "cli-novel").unwrap()),
            before
        );
    }
    let mut bad = input(&ch, "无效关联不建场景", 1);
    bad["links"] = json!([{"entityType":"character","entityId":"missing","role":"","note":""}]);
    assert!(save(&db, &p, "scene", bad, "scene-bad-link").is_err());
    assert_eq!(
        json!(business::scene_planning_snapshot_impl(&db, "cli-novel").unwrap()),
        before
    );
}
#[test]
fn scene_move_enforces_target_chapter_limit_without_blocking_same_chapter_edits() {
    let (db, p) = fixture("scene-cap");
    let source = chapter(&db, &p, "源");
    let target = chapter(&db, &p, "满");
    let a = create(&db, &p, &source, "移动");
    db.with_transaction(|conn| {for i in 0..300 {conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at) VALUES(?1,'cli-novel',?2,'已有','t','t')",rusqlite::params![format!("full-{i}"),target])?;}Ok(())}).unwrap();
    let mut v = input(&target, "不得移入", 1);
    v["id"] = a["id"].clone();
    v["draft"]["appendToChapter"] = json!(true);
    assert!(save(&db, &p, "scene", v, "scene-full-move").is_err());
    assert_eq!(get(&db, &p, a["id"].as_str().unwrap())["chapterId"], source);
    assert_eq!(revision(&db), 1);
    let mut v = input(&target, "允许原章编辑", 1);
    v["id"] = json!("full-0");
    assert!(save(&db, &p, "scene", v, "scene-full-edit").is_ok());
}

#[test]
fn scene_appends_after_siblings_and_compacts_only_when_required() {
    let (db, p) = fixture("scene-append");
    let source = chapter(&db, &p, "起点");
    let target = chapter(&db, &p, "目标");
    let empty = chapter(&db, &p, "空章");
    let moving = create(&db, &p, &source, "夜渡");
    let id = moving["id"].as_str().unwrap();
    let order = || {
        let snapshot = business::scene_planning_snapshot_impl(&db, "cli-novel").unwrap();
        snapshot
            .scenes
            .into_iter()
            .filter(|s| s.chapter_id == target)
            .map(|s| (s.id, s.sort_order))
            .collect::<Vec<_>>()
    };
    db.with_transaction(|conn| {
        for (id, position) in [("early", 10), ("last-a", 1_000_000), ("last-b", 1_000_000)] {
            conn.execute("INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,sort_order,created_at,updated_at)
                VALUES(?1,'cli-novel',?2,'同名场景',?3,'t','t')",rusqlite::params![id,target,position])?;
        }
        Ok(())
    }).unwrap();
    let mut request = input(&target, "夜渡", revision(&db));
    request["draft"]["appendToChapter"] = json!(true);
    assert!(save(&db, &p, "scene", request.clone(), "append-new").is_err());
    request["id"] = json!(id);
    let initial = order();
    let mut invalid = request.clone();
    invalid["links"] = json!([{"entityType":"worldview","entityId":"missing","role":"","note":""}]);
    assert!(save(&db, &p, "scene", invalid, "append-rollback").is_err());
    assert_eq!(order(), initial);
    assert_eq!(get(&db, &p, id), moving);
    let moved = save(&db, &p, "scene", request.clone(), "append")
        .unwrap()
        .data;
    assert_eq!(moved["sortOrder"], 3);
    assert_eq!(
        order(),
        vec![
            ("early".into(), 0),
            ("last-a".into(), 1),
            ("last-b".into(), 2),
            (id.into(), 3)
        ]
    );
    assert_eq!(
        save(&db, &p, "scene", request.clone(), "append")
            .unwrap()
            .data,
        moved
    );
    assert!(save(&db, &p, "scene", request.clone(), "stale").is_err());
    request["expectedRevision"] = moved["revision"].clone();
    assert!(save(&db, &p, "scene", request.clone(), "append-same").is_err());
    request["draft"]["chapterId"] = json!(empty);
    assert_eq!(
        save(&db, &p, "scene", request, "append-empty")
            .unwrap()
            .data["sortOrder"],
        0
    );
}
#[test]
fn scene_delete_preview_tracks_new_references_and_ui_writes_share_revision() {
    let (db, p) = fixture("scene-preview");
    let ch = chapter(&db, &p, "章");
    let a = create(&db, &p, &ch, "场景");
    let id = a["id"].as_str().unwrap();
    let old = deletion(&db, &p, id);
    let before = business::scene_read_impl(&db, "cli-novel", Some(id)).unwrap();
    assert_eq!(revision(&db), 1);
    let event = timeline_tests::create(&db, &p, "事件", "scene-preview-event");
    save(
        &db,
        &p,
        "event-presentation",
        timeline_tests::presentation(event["id"].as_str().unwrap(), &ch, Some(id), 1),
        "scene-preview-presentation",
    )
    .unwrap();
    assert!(matches!(
        command(&db, &p, "scene", "delete", old, "scene-preview-stale"),
        Err(AppError::Conflict(_))
    ));
    let after = business::scene_read_impl(&db, "cli-novel", Some(id)).unwrap();
    assert_ne!(before["previewHash"], after["previewHash"]);
    assert_eq!(after["impact"]["presentationsDetached"], 1);
    business::scene_links_set_impl(&db, "cli-novel", id, vec![]).unwrap();
    assert_eq!(revision(&db), 2);
    command(
        &db,
        &p,
        "scene",
        "delete",
        deletion(&db, &p, id),
        "scene-preview-delete",
    )
    .unwrap();
    assert_eq!(revision(&db), 3);
    assert!(novel::get_scene(&db, &p, "cli-novel", id).is_err());
    assert_eq!(timeline_tests::revision(&db), 3);
}

#[test]
fn worldview_scene_links_share_identity_with_reverse_lookup_and_checked_deletion() {
    use crate::commands::novel_workspace::{
        entity_delete_checked_impl, entity_delete_preview_impl, NovelEntityKind,
    };
    let (db, p) = fixture("scene-settings");
    let project = "cli-novel";
    let chapter_id = chapter(&db, &p, "夜渡");
    let location = save(
        &db,
        &p,
        "worldview",
        json!({"kind":"location","name":"渡口"}),
        "gate",
    )
    .unwrap()
    .data;
    let rule = save(
        &db,
        &p,
        "worldview",
        json!({"kind":"ability","name":"渡口"}),
        "rule",
    )
    .unwrap()
    .data;
    let rule_id = rule["id"].as_str().unwrap();
    let place_id = location["id"].as_str().unwrap();
    let mut scene = input(&chapter_id, "夜船", 0);
    scene["draft"]["locationId"] = location["id"].clone();
    scene["links"] = json!([
        {"entityType":"worldview","entityId":place_id,"role":"出发地","note":""},
        {"entityType":"worldview","entityId":rule_id,"role":"条件","note":"必须见到灯号"}
    ]);
    let first = save(&db, &p, "scene", scene.clone(), "scene").unwrap().data;
    let id = first["id"].as_str().unwrap();
    let lookup = |target: &str, offset| {
        novel::scenes_using_worldview(&db, &p, project, target, Some(1), Some(offset)).unwrap()
    };
    let a = lookup(place_id, 0);
    assert_eq!(a["total"], 1);
    assert_eq!(a["scenes"][0]["primaryLocation"], true);
    assert_eq!(a["scenes"][0]["linked"], true);
    let b = lookup(rule_id, 0);
    assert_eq!(b["scenes"][0]["primaryLocation"], false);
    assert_eq!(b["scenes"][0]["sceneId"], id);
    assert_eq!(b["scenes"][0]["chapterId"], chapter_id);
    assert_eq!(b["scenes"][0]["note"], "必须见到灯号");
    assert_eq!(lookup(rule_id, 1)["scenes"], json!([]));
    assert!(novel::scenes_using_worldview(&db, &p, project, "missing", None, None).is_err());
    let preview = || entity_delete_preview_impl(&db, project, "worldview", rule_id).unwrap();
    let old = preview();
    assert_eq!(old["impact"]["sceneLinksRemoved"], 1);
    assert_eq!(old["impact"]["sceneLocationsDetached"], 0);
    let link = |v: &Value| {
        v["links"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["entityId"] == rule_id)
            .unwrap()
            .clone()
    };
    scene["id"] = json!(id);
    scene["expectedRevision"] = first["revision"].clone();
    scene["links"][1]["note"] = json!("暮色后见到灯号");
    let updated = save(&db, &p, "scene", scene.clone(), "annotate")
        .unwrap()
        .data;
    assert_eq!(link(&updated)["id"], link(&first)["id"]);
    assert_eq!(link(&updated)["createdAt"], link(&first)["createdAt"]);
    let delete = |pre: &Value| {
        entity_delete_checked_impl(
            &db,
            NovelEntityKind::Worldview,
            rule_id,
            pre["target"]["revision"].as_i64(),
            pre["previewHash"].as_str(),
        )
    };
    assert!(matches!(delete(&old), Err(AppError::Conflict(_))));
    scene["expectedRevision"] = updated["revision"].clone();
    scene["links"][1]["entityId"] = json!("unknown");
    assert!(save(&db, &p, "scene", scene, "bad-ref").is_err());
    assert_eq!(get(&db, &p, id), updated);
    db.with_transaction(|conn| {
        let error = conn
            .execute("DELETE FROM novel_worldview_entries WHERE id=?1", [rule_id])
            .expect_err("旧客户端直接删除依然有场景引用的设定应被拒绝");
        assert!(error.to_string().contains("预览场景设定关联"));
        Ok(())
    })
    .unwrap();
    assert_eq!(lookup(rule_id, 0)["total"], 1);
    delete(&preview()).unwrap();
    let remaining = get(&db, &p, id);
    assert_eq!(remaining["links"].as_array().unwrap().len(), 1);
    assert_eq!(remaining["links"][0]["entityId"], place_id);
    assert_eq!(remaining["locationId"], place_id);
    assert_eq!(
        remaining["revision"],
        updated["revision"].as_i64().unwrap() + 1
    );
}
