//! 弧光、节点与关系阶段的版本、父级失效、重放与授权回归。
use super::*;
use crate::agent_access::domains::novel::{self, ArcResourceKind as Kind};
use crate::commands::novel_arcs_threads as business;

pub(super) fn arc_fixture(suffix: &str) -> (Db, Principal, String, String, String) {
    let (db, p) = fixture(suffix);
    let (a, b) = super::relation_tests::pair(&db, &p);
    let arc = save(
        &db,
        &p,
        "arc",
        json!({"draft":{"characterId":a,"title":"成长","premise":"原概述"}}),
        "arc-create",
    )
    .unwrap()
    .data;
    let id = arc["id"].as_str().unwrap().to_string();
    (db, p, a, b, id)
}
pub(super) fn read(db: &Db, p: &Principal, kind: Kind, id: &str) -> Value {
    novel::get_arc_resource(db, p, "cli-novel", kind, id).unwrap()
}
pub(super) fn relation(db: &Db, p: &Principal, a: &str, b: &str) -> String {
    save(
        db,
        p,
        "relation",
        json!({"fromCharacterId":a,"toCharacterId":b,"relationType":"friend"}),
        "arc-relation",
    )
    .unwrap()
    .data["id"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn arc_and_node_share_versions_with_ui_and_advance_both_parents_on_move() {
    let (db, p, a, _, arc) = arc_fixture("arc-node");
    let node = save(
        &db,
        &p,
        "arc-node",
        json!({"arcId":arc,"draft":{"title":"选择","description":"最初"}}),
        "node-create",
    )
    .unwrap()
    .data;
    let id = node["id"].as_str().unwrap();
    assert_eq!(node["revision"], 1);
    assert_eq!(read(&db, &p, Kind::Arc, &arc)["revision"], 2);
    assert!(matches!(
        save(
            &db,
            &p,
            "arc",
            json!({"id":arc,"expectedRevision":1,"draft":{"characterId":a,"title":"旧稿"}}),
            "arc-stale"
        ),
        Err(AppError::Conflict(_))
    ));
    let other = save(
        &db,
        &p,
        "arc",
        json!({"draft":{"characterId":a,"title":"另一弧光"}}),
        "arc-other",
    )
    .unwrap()
    .data;
    let other_id = other["id"].as_str().unwrap();
    let moved=save(&db,&p,"arc-node",json!({"id":id,"arcId":other_id,"expectedRevision":1,"draft":{"title":"改挂","description":"新节点"}}),"node-move").unwrap().data;
    assert_eq!(moved["revision"], 2);
    assert_eq!(read(&db, &p, Kind::Arc, &arc)["revision"], 3);
    assert_eq!(read(&db, &p, Kind::Arc, other_id)["revision"], 2);
    let draft = serde_json::from_value(json!({"title":"UI 修改","description":"界面稿"})).unwrap();
    let updated = business::character_arc_node_save_checked_impl(
        &db,
        "cli-novel",
        other_id,
        Some(id.into()),
        draft,
        Some(2),
    )
    .unwrap();
    assert_eq!(updated.revision, 3);
    assert!(save(
        &db,
        &p,
        "arc-node",
        json!({"id":id,"arcId":other_id,"expectedRevision":2,"draft":{"title":"旧节点"}}),
        "node-stale"
    )
    .is_err());
    assert_eq!(read(&db, &p, Kind::Node, id)["description"], "界面稿");
    assert!(
        business::character_arc_delete_checked_impl(&db, "cli-novel", other_id, Some(2)).is_err()
    );
    let replay = save(
        &db,
        &p,
        "arc-node",
        json!({"arcId":arc,"draft":{"title":"选择","description":"最初"}}),
        "node-create",
    )
    .unwrap()
    .data;
    assert_eq!(replay, node);
    assert_eq!(read(&db, &p, Kind::Node, id)["arcId"], other_id);
    let snapshot = business::character_arc_snapshot_impl(&db, "cli-novel").unwrap();
    assert_eq!(snapshot.nodes[0].revision, 3);
}

#[test]
fn current_stage_transition_versions_demoted_sibling_and_relation_without_replaying_effects() {
    let (db, p, a, b, _) = arc_fixture("stage-current");
    let relation = relation(&db, &p, &a, &b);
    let input = json!({"relationId":relation,"draft":{"label":"相识","relationType":"friend","isCurrent":true}});
    let first = save(&db, &p, "relation-stage", input.clone(), "stage-first")
        .unwrap()
        .data;
    let id = first["id"].as_str().unwrap();
    db.with_transaction(|conn| {
        conn.execute("UPDATE novel_relation_stages SET updated_at='2020-01-01' WHERE id=?1",[id])?;
        conn.execute("UPDATE agent_resource_revisions SET updated_at='2020-01-01' WHERE resource_kind='novel.relation_stage' AND resource_id=?1",[id])?; Ok(())
    }).unwrap();
    let second=save(&db,&p,"relation-stage",json!({"relationId":relation,"draft":{"label":"决裂","relationType":"enemy","isCurrent":true}}),"stage-second").unwrap().data;
    let old = read(&db, &p, Kind::Stage, id);
    assert_eq!(old["revision"], 2);
    assert_eq!(old["isCurrent"], false);
    assert_eq!(old["updatedAt"], second["updatedAt"]);
    assert_ne!(old["updatedAt"], "2020-01-01");
    assert_eq!(
        novel::get_relation(&db, &p, "cli-novel", &relation).unwrap()["revision"],
        3
    );
    assert_eq!(
        save(&db, &p, "relation-stage", input, "stage-first")
            .unwrap()
            .data,
        first
    );
    assert_eq!(read(&db, &p, Kind::Stage, id)["isCurrent"], false);
    assert!(business::relation_stage_delete_checked_impl(&db, "cli-novel", id, Some(1)).is_err());
    assert!(
        crate::commands::novel_workspace::novel_character_relation_delete_checked_impl(
            &db,
            &relation,
            Some(2)
        )
        .is_err()
    );
    let fail = json!({"id":id,"relationId":relation,"expectedRevision":1,"draft":{"label":"旧稿","relationType":"friend","isCurrent":true}});
    assert!(matches!(
        save(&db, &p, "relation-stage", fail, "stage-stale"),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        read(&db, &p, Kind::Stage, second["id"].as_str().unwrap())["isCurrent"],
        true
    );
}

#[test]
fn stage_response_failure_rolls_back_current_flags_all_versions_and_parent() {
    struct Fail;
    impl store::WriteGuard for Fail {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
            Err(AppError::Conflict("响应失败".into()))
        }
    }
    let (db, p, a, b, _) = arc_fixture("stage-rollback");
    let relation = relation(&db, &p, &a, &b);
    let first=save(&db,&p,"relation-stage",json!({"relationId":relation,"draft":{"label":"旧阶段","relationType":"friend","isCurrent":true}}),"stage-existing").unwrap().data;
    let input = json!({"relationId":relation,"draft":{"label":"新阶段","relationType":"enemy","isCurrent":true}});
    assert!(novel::save_arc_resource(
        &db,
        &p,
        "cli-novel",
        Kind::Stage,
        serde_json::from_value(input.clone()).unwrap(),
        "stage-rollback",
        &Fail
    )
    .is_err());
    assert_eq!(
        read(&db, &p, Kind::Stage, first["id"].as_str().unwrap()),
        first
    );
    assert_eq!(
        novel::get_relation(&db, &p, "cli-novel", &relation).unwrap()["revision"],
        2
    );
    db.with_read(|conn| {
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM novel_relation_stages", [], |r| {
            r.get(0)
        })?;
        assert_eq!(count, 1);
        Ok(())
    })
    .unwrap();
    assert!(save(&db, &p, "relation-stage", input, "stage-rollback").is_ok());
}

#[test]
fn arc_inputs_require_versions_strict_drafts_and_project_scope() {
    let (db, p, a, b, arc) = arc_fixture("arc-policy");
    for input in [
        json!({"id":arc,"draft":{"characterId":a,"title":"未带版本"}}),
        json!({"draft":{"characterId":a,"title":"拼错字段","tittle":"错误"}}),
        json!({"draft":{"characterId":b,"title":"创建版本"},"expectedRevision":0}),
    ] {
        assert!(matches!(
            save(&db, &p, "arc", input, "bad-draft"),
            Err(AppError::Validation(_))
        ));
    }
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES('private-arc','私有','novel','active','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES('foreign-arc-person','private-arc','保密','2026-01-01','2026-01-01')",[])?;
        conn.execute("INSERT INTO novel_character_arcs(id,project_id,character_id,title,created_at,updated_at) VALUES('foreign-arc','private-arc','foreign-arc-person','保密弧光','2026-01-01','2026-01-01')",[])?;
        Ok(())
    }).unwrap();
    let foreign =
        novel::get_arc_resource(&db, &p, "cli-novel", Kind::Arc, "foreign-arc").unwrap_err();
    let missing = novel::get_arc_resource(&db, &p, "cli-novel", Kind::Arc, "missing").unwrap_err();
    assert_eq!(foreign.user_message(), missing.user_message());
    assert_eq!(crate::agent_access::error_code(&foreign), "FORBIDDEN");
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='cli-novel'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(novel::get_arc_resource(&db, &p, "cli-novel", Kind::Arc, &arc).is_ok());
    assert!(save(
        &db,
        &p,
        "arc",
        json!({"id":arc,"expectedRevision":1,"draft":{"characterId":a,"title":"归档拒绝"}}),
        "archived-arc"
    )
    .is_err());
    assert_eq!(read(&db, &p, Kind::Arc, &arc)["revision"], 1);
}

#[test]
fn concurrent_arc_updates_with_one_revision_have_one_winner() {
    let (db, p, a, _, arc) = arc_fixture("arc-concurrent");
    let results = std::thread::scope(|scope| {
        let one = scope.spawn(|| {
            save(
                &db,
                &p,
                "arc",
                json!({"id":arc,"expectedRevision":1,"draft":{"characterId":a,"title":"写入一"}}),
                "arc-race-one",
            )
        });
        let two = scope.spawn(|| {
            save(
                &db,
                &p,
                "arc",
                json!({"id":arc,"expectedRevision":1,"draft":{"characterId":a,"title":"写入二"}}),
                "arc-race-two",
            )
        });
        [one.join().unwrap(), two.join().unwrap()]
    });
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| matches!(r, Err(AppError::Conflict(_))))
            .count(),
        1
    );
    assert_eq!(read(&db, &p, Kind::Arc, &arc)["revision"], 2);
}
