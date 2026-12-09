//! 移章跟随当前规划，保留历史范围与状态；跨领域版本和业务一同回滚。
use super::scene_tests::{chapter, create, deletion, get, input, revision};
use super::timeline_tests::{command, command_guard};
use super::*;
use crate::{
    agent_access::domains::novel::{
        self, ArcResourceKind as Arc, ReviewKind as Review, TimelineResourceKind as Timeline,
    },
    commands::novel_timeline_scene as business,
};
#[test]
fn scene_move_follows_presentations_and_plans_preserves_review_and_continuity_history() {
    let (db, p, a, b, arc) = arc_tests::arc_fixture("scene-move-refs");
    let old = chapter(&db, &p, "旧章");
    let new = chapter(&db, &p, "新章");
    let s = create(&db, &p, &old, "场景");
    let id = s["id"].as_str().unwrap();
    let event = timeline_tests::create(&db, &p, "事件", "scene-ref-event");
    let pres = save(
        &db,
        &p,
        "event-presentation",
        timeline_tests::presentation(event["id"].as_str().unwrap(), &old, Some(id), 1),
        "scene-ref-pres",
    )
    .unwrap()
    .data;
    let node=save(&db,&p,"arc-node",json!({"arcId":arc,"draft":{"title":"转折","chapterId":old,"sceneId":id,"description":"成长证据"}}),"scene-ref-node").unwrap().data;
    let rel = arc_tests::relation(&db, &p, &a, &b);
    let stage=save(&db,&p,"relation-stage",json!({"relationId":rel,"draft":{"label":"阶段","relationType":"friend","chapterId":old,"sceneId":id,"changeReason":"原因"}}),"scene-ref-stage").unwrap().data;
    let round=save(&db,&p,"review-round",json!({"draft":{"name":"旧章审校","scopeKind":"scene","scopeChapterId":old,"scopeSceneId":id}}),"scene-ref-round").unwrap().data;
    let rid = round["id"].as_str().unwrap();
    let issue = review_tests::issue(
        &db,
        &p,
        rid,
        json!({"chapterId":old,"sceneId":id}),
        "scene-ref-issue",
    );
    let iid = issue["id"].as_str().unwrap();
    let candidate = json!({"title":"旧章矛盾","explanation":"保留解释","severity":"medium","confidence":0.7,"targetType":"scene","targetId":id,"scopeChapterId":old,"scopeSceneId":id});
    command(
        &db,
        &p,
        "continuity",
        "ai-import",
        json!({"expectedRevision":0,"candidates":[candidate]}),
        "scene-ref-ai",
    )
    .unwrap();
    let findings = continuity_tests::snapshot(&db, &p);
    let fid = findings["findings"][0]["id"].as_str().unwrap();
    let review_before = review_tests::get(&db, &p, Review::Issue, iid);
    let round_before = review_tests::get(&db, &p, Review::Round, rid);
    let finding_before = novel::get_continuity_finding(&db, &p, "cli-novel", fid).unwrap();
    assert_eq!(finding_before["scopeValid"], true);
    let arc_before = arc_tests::read(&db, &p, Arc::Arc, &arc)["revision"]
        .as_i64()
        .unwrap();
    let rel_before = novel::get_relation(&db, &p, "cli-novel", &rel).unwrap()["revision"]
        .as_i64()
        .unwrap();
    let mut v = input(&new, "移章后", 1);
    v["id"] = json!(id);
    v["draft"]["appendToChapter"] = json!(true);
    assert!(command_guard(
        &db,
        &p,
        "scene",
        "save",
        v.clone(),
        "scene-ref-rollback",
        &thread_tests::Fail
    )
    .is_err());
    assert_eq!(get(&db, &p, id)["chapterId"], old);
    assert_eq!(timeline_tests::revision(&db), 2);
    assert_eq!(
        review_tests::get(&db, &p, Review::Issue, iid),
        review_before
    );
    assert_eq!(
        novel::get_continuity_finding(&db, &p, "cli-novel", fid).unwrap(),
        finding_before
    );
    save(&db, &p, "scene", v, "scene-ref-move").unwrap();
    assert_eq!(revision(&db), 2);
    let pr = timeline_tests::get(
        &db,
        &p,
        Timeline::Presentation,
        pres["id"].as_str().unwrap(),
    );
    assert_eq!(pr["chapterId"], new);
    assert_eq!(pr["sceneId"], id);
    assert_eq!(timeline_tests::revision(&db), 3);
    for (kind, row) in [(Arc::Node, node), (Arc::Stage, stage)] {
        let r = arc_tests::read(&db, &p, kind, row["id"].as_str().unwrap());
        assert_eq!(r["chapterId"], new);
        assert_eq!(r["sceneId"], id);
        assert_eq!(r["revision"], 2);
    }
    assert_eq!(
        arc_tests::read(&db, &p, Arc::Arc, &arc)["revision"],
        arc_before + 1
    );
    assert_eq!(
        novel::get_relation(&db, &p, "cli-novel", &rel).unwrap()["revision"],
        rel_before + 1
    );
    let ri = review_tests::get(&db, &p, Review::Issue, iid);
    assert_eq!(ri["chapterId"], old);
    assert_eq!(ri["sceneId"], id);
    assert_eq!(ri["locationState"], "stale");
    assert_eq!(
        ri["revision"],
        review_before["revision"].as_i64().unwrap() + 1
    );
    assert_eq!(ri["status"], review_before["status"]);
    assert_eq!(ri["evidence"], review_before["evidence"]);
    let rr = review_tests::get(&db, &p, Review::Round, rid);
    assert_eq!(rr["scopeChapterId"], old);
    assert_eq!(rr["scopeValid"], false);
    assert_eq!(
        rr["revision"],
        round_before["revision"].as_i64().unwrap() + 1
    );
    let f = novel::get_continuity_finding(&db, &p, "cli-novel", fid).unwrap();
    assert_eq!(f["scopeChapterId"], old);
    assert_eq!(f["scopeSceneId"], id);
    assert_eq!(f["scopeValid"], false);
    assert_eq!(f["revision"], 2);
    for key in ["status", "explanation", "history", "evidence"] {
        assert_eq!(f[key], finding_before[key], "历史{key}不能改写");
    }
    let snapshot =
        crate::commands::novel_continuity::continuity_versioned_snapshot_impl(&db, "cli-novel")
            .unwrap();
    assert!(!snapshot.findings[0].finding.scope_valid);
}
#[test]
fn scene_delete_advances_node_stage_parent_versions_and_preserves_text() {
    let (db, p, a, b, arc) = arc_tests::arc_fixture("scene-delete-refs");
    let ch = chapter(&db, &p, "章");
    let scene = create(&db, &p, &ch, "场景");
    let id = scene["id"].as_str().unwrap();
    let node=save(&db,&p,"arc-node",json!({"arcId":arc,"draft":{"title":"节点","chapterId":ch,"sceneId":id,"description":"保留文字"}}),"scene-delete-node").unwrap().data;
    let rel = arc_tests::relation(&db, &p, &a, &b);
    let stage=save(&db,&p,"relation-stage",json!({"relationId":rel,"draft":{"label":"阶段","relationType":"friend","chapterId":ch,"sceneId":id,"changeReason":"保留原因"}}),"scene-delete-stage").unwrap().data;
    let arc_before = arc_tests::read(&db, &p, Arc::Arc, &arc)["revision"]
        .as_i64()
        .unwrap();
    let rel_before = novel::get_relation(&db, &p, "cli-novel", &rel).unwrap()["revision"]
        .as_i64()
        .unwrap();
    let preview = business::scene_read_impl(&db, "cli-novel", Some(id)).unwrap();
    assert_eq!(preview["impact"]["arcNodesDetached"], 1);
    assert_eq!(preview["impact"]["relationStagesDetached"], 1);
    command(
        &db,
        &p,
        "scene",
        "delete",
        deletion(&db, &p, id),
        "scene-delete-with-refs",
    )
    .unwrap();
    let n = arc_tests::read(&db, &p, Arc::Node, node["id"].as_str().unwrap());
    assert!(n["sceneId"].is_null());
    assert_eq!(n["chapterId"], ch);
    assert_eq!(n["description"], "保留文字");
    assert_eq!(n["revision"], 2);
    let st = arc_tests::read(&db, &p, Arc::Stage, stage["id"].as_str().unwrap());
    assert!(st["sceneId"].is_null());
    assert_eq!(st["changeReason"], "保留原因");
    assert_eq!(st["revision"], 2);
    assert_eq!(
        arc_tests::read(&db, &p, Arc::Arc, &arc)["revision"],
        arc_before + 1
    );
    assert_eq!(
        novel::get_relation(&db, &p, "cli-novel", &rel).unwrap()["revision"],
        rel_before + 1
    );
}

#[test]
fn scene_preview_binds_preserved_weak_findings_evidence_and_runs() {
    let (db, p) = fixture("scene-weak-preview");
    let ch = chapter(&db, &p, "章");
    let scene = create(&db, &p, &ch, "场景");
    let id = scene["id"].as_str().unwrap();
    let old = deletion(&db, &p, id);
    command(&db, &p, "continuity", "ai-import", json!({"expectedRevision":0,"candidates":[{"title":"历史目标","explanation":"保留解释","severity":"medium","confidence":0.7,"targetType":"scene","targetId":id,"evidence":[{"refType":"scene","refId":id,"role":"证据","excerpt":"保留摘录"}]}]}), "scene-weak-ai").unwrap();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_continuity_runs(id,project_id,scope_kind,scope_id,started_at,ended_at,created_at) VALUES('scene-weak-run','cli-novel','scene',?1,'t','t','t')", [id])?;
        Ok(())
    }).unwrap();
    assert!(matches!(
        command(&db, &p, "scene", "delete", old, "scene-weak-old-preview"),
        Err(AppError::Conflict(_))
    ));
    let preview = business::scene_read_impl(&db, "cli-novel", Some(id)).unwrap();
    for key in ["weakFindingsPreserved", "weakRunsPreserved"] {
        assert_eq!(preview["impact"][key], 1);
    }
    assert_eq!(preview["impact"]["weakEvidencePreserved"], 2);
    assert_eq!(preview["impact"]["findingsDetached"], 0);
    let before = continuity_tests::snapshot(&db, &p);
    command(
        &db,
        &p,
        "scene",
        "delete",
        deletion(&db, &p, id),
        "scene-weak-delete",
    )
    .unwrap();
    let after = continuity_tests::snapshot(&db, &p);
    assert_eq!(after, before, "弱目标与证据保留，不改作者状态或历史运行");
}
