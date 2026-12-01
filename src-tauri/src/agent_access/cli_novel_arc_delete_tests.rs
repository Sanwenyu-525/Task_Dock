//! 删除确认、子节点完整指纹与原子回滚。
use super::arc_tests::{arc_fixture, read, relation};
use super::*;
use crate::agent_access::domains::novel::{self, ArcResourceKind as Kind};

fn payload(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"],"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true})
}
fn remove(
    db: &Db,
    p: &Principal,
    kind: Kind,
    input: Value,
    request: &str,
    guard: &dyn store::WriteGuard,
) -> AppResult<Value> {
    novel::delete_arc_resource(
        db,
        p,
        "cli-novel",
        kind,
        serde_json::from_value(input).unwrap(),
        request,
        guard,
    )
}

#[test]
fn arc_delete_hashes_full_child_content_and_cascades_only_nodes() {
    let (db, p, _, _, arc) = arc_fixture("arc-delete");
    let node = save(
        &db,
        &p,
        "arc-node",
        json!({"arcId":arc,"draft":{"title":"节点","description":"旧"}}),
        "delete-node-create",
    )
    .unwrap()
    .data;
    let preview =
        novel::preview_arc_resource_deletion(&db, &p, "cli-novel", Kind::Arc, &arc).unwrap();
    assert_eq!(preview["impact"]["arcNodes"], 1);
    let mut unconfirmed = payload(&preview);
    unconfirmed["confirm"] = json!(false);
    assert!(matches!(
        remove(
            &db,
            &p,
            Kind::Arc,
            unconfirmed,
            "arc-unconfirmed",
            &store::NoGuard
        ),
        Err(AppError::Validation(_))
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_character_arc_nodes SET description='新' WHERE id=?1",
            [node["id"].as_str().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        remove(
            &db,
            &p,
            Kind::Arc,
            payload(&preview),
            "arc-stale-preview",
            &store::NoGuard
        ),
        Err(AppError::Conflict(_))
    ));
    let current =
        novel::preview_arc_resource_deletion(&db, &p, "cli-novel", Kind::Arc, &arc).unwrap();
    assert_eq!(current["target"]["revision"], preview["target"]["revision"]);
    assert_ne!(current["previewHash"], preview["previewHash"]);
    let input = payload(&current);
    let result = remove(
        &db,
        &p,
        Kind::Arc,
        input.clone(),
        "arc-remove",
        &store::NoGuard,
    )
    .unwrap();
    assert_eq!(result["deleted"], true);
    assert_eq!(result["revision"], 3);
    assert_eq!(
        remove(&db, &p, Kind::Arc, input, "arc-remove", &store::NoGuard).unwrap(),
        result
    );
    assert!(novel::get_arc_resource(
        &db,
        &p,
        "cli-novel",
        Kind::Node,
        node["id"].as_str().unwrap()
    )
    .is_err());
    db.with_read(|conn| {
        let people:i64=conn.query_row("SELECT COUNT(*) FROM novel_characters",[],|r|r.get(0))?;assert_eq!(people,2);
        let count:i64=conn.query_row("SELECT COUNT(*) FROM novel_character_arc_nodes",[],|r|r.get(0))?;assert_eq!(count,0);
        let revision:i64=conn.query_row("SELECT revision FROM agent_resource_revisions WHERE resource_kind='novel.character_arc_node' AND resource_id=?1",[node["id"].as_str().unwrap()],|r|r.get(0))?;assert_eq!(revision,2);Ok(())
    }).unwrap();
}

#[test]
fn arc_delete_response_failure_restores_parent_nodes_and_revisions() {
    struct Fail;
    impl store::WriteGuard for Fail {
        fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
            Ok(())
        }
        fn record_response(&self, _: &rusqlite::Connection, _: &str) -> AppResult<()> {
            Err(AppError::Conflict("响应落库失败".into()))
        }
    }
    let (db, p, _, _, arc) = arc_fixture("arc-delete-rollback");
    let node = save(
        &db,
        &p,
        "arc-node",
        json!({"arcId":arc,"draft":{"title":"保留节点"}}),
        "rollback-node",
    )
    .unwrap()
    .data;
    let preview =
        novel::preview_arc_resource_deletion(&db, &p, "cli-novel", Kind::Arc, &arc).unwrap();
    assert!(remove(&db, &p, Kind::Arc, payload(&preview), "arc-rollback", &Fail).is_err());
    assert_eq!(
        read(&db, &p, Kind::Node, node["id"].as_str().unwrap()),
        node
    );
    assert_eq!(read(&db, &p, Kind::Arc, &arc)["revision"], 2);
    let retry =
        novel::preview_arc_resource_deletion(&db, &p, "cli-novel", Kind::Arc, &arc).unwrap();
    assert_eq!(retry, preview);
    assert!(remove(
        &db,
        &p,
        Kind::Arc,
        payload(&preview),
        "arc-rollback",
        &store::NoGuard
    )
    .is_ok());
}

#[test]
fn node_and_stage_delete_keep_their_parents_and_require_current_authorization() {
    for kind in [Kind::Node, Kind::Stage] {
        let (db, p, a, b, arc) = arc_fixture(&format!("child-delete-{kind:?}"));
        let rel = relation(&db, &p, &a, &b);
        let (sub, input) = if kind == Kind::Node {
            ("arc-node", json!({"arcId":arc,"draft":{"title":"节点"}}))
        } else {
            (
                "relation-stage",
                json!({"relationId":rel,"draft":{"label":"阶段","relationType":"friend","isCurrent":true}}),
            )
        };
        let row = save(&db, &p, sub, input, "child-create").unwrap().data;
        let id = row["id"].as_str().unwrap();
        let preview = novel::preview_arc_resource_deletion(&db, &p, "cli-novel", kind, id).unwrap();
        let agent = p.agent_row_id.as_deref().unwrap();
        crate::mcp::permissions::revoke(&db, agent, "projects.write", "").unwrap();
        let err = remove(
            &db,
            &p,
            kind,
            payload(&preview),
            "child-denied",
            &store::NoGuard,
        )
        .unwrap_err();
        assert_eq!(crate::agent_access::error_code(&err), "FORBIDDEN");
        assert_eq!(read(&db, &p, kind, id), row);
        crate::mcp::permissions::grant(&db, agent, "projects.write", "").unwrap();
        let deleted = remove(
            &db,
            &p,
            kind,
            payload(&preview),
            "child-delete",
            &store::NoGuard,
        )
        .unwrap();
        assert_eq!(deleted["revision"], 2);
        assert_eq!(
            read(&db, &p, Kind::Arc, &arc)["revision"],
            if kind == Kind::Node { 3 } else { 1 }
        );
        assert_eq!(
            novel::get_relation(&db, &p, "cli-novel", &rel).unwrap()["revision"],
            if kind == Kind::Stage { 3 } else { 1 }
        );
        crate::mcp::auth::revoke_project(&db, agent, "cli-novel").unwrap();
        assert!(remove(
            &db,
            &p,
            kind,
            payload(&preview),
            "child-delete",
            &store::NoGuard
        )
        .is_err());
    }
}
