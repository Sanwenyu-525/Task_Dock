use super::*;
use serde::de::DeserializeOwned;
use serde_json::json;
use task_dock_lib::collab::actor::{Actor, ActorKind};
use task_dock_lib::development_lifecycle::{graph, import, links};

#[path = "concurrency_performance.rs"]
mod concurrency_performance;

fn decode<T: DeserializeOwned>(value: serde_json::Value) -> T {
    serde_json::from_value(value).unwrap()
}
fn link_input(
    issue: &str,
    kind: &str,
    target: &str,
    relation: &str,
    op: &str,
) -> links::LinkRequest {
    decode(
        json!({"workspaceProjectId":"a","issueId":issue,"targetKind":kind,"targetId":target,"relation":relation,
        "expectedIssueRevision":1,"expectedTargetRevision":if kind=="task"{json!("2026-12-05")}else{json!(1)},"operationId":op}),
    )
}
fn count(db: &Db, table: &str) -> i64 {
    db.with_read(|c| Ok(c.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?))
        .unwrap()
}
fn execute(db: &Db, sql: &str) {
    db.with_transaction(|c| {
        c.execute_batch(sql)?;
        Ok(())
    })
    .unwrap();
}
fn graph_input(kind: &str, id: &str, depth: usize) -> graph::GraphRequest {
    decode(
        json!({"workspaceProjectId":"a","center":{"workspaceProjectId":"a","kind":kind,"id":id,"planningProjectId":null},"depth":depth,"includeDerived":true}),
    )
}

#[test]
fn typed_relations_support_many_targets_and_both_directions_without_changing_entities() {
    let db = setup();
    let actor = Actor::ui();
    for (issue, kind, id, relation, op) in [
        ("i1", "feature", "f1", "implemented_by", "a"),
        ("i1", "feature", "fold", "implemented_by", "b"),
        ("b1", "feature", "f1", "affects", "c"),
        ("b1", "task", "t1", "fixed_by", "d"),
        ("b1", "task", "t2", "fixed_by", "e"),
    ] {
        assert!(
            links::link(&db, &actor, &link_input(issue, kind, id, relation, op))
                .unwrap()
                .changed
        );
    }
    assert_eq!(count(&db, "collab_issue_feature_links"), 3);
    assert_eq!(count(&db, "collab_issue_task_links"), 2);
    let reverse = links::list_links(
        &db,
        &actor,
        &links::LinksRequest {
            r#ref: object("feature", "f1").r#ref,
            limit: None,
        },
    )
    .unwrap();
    assert_eq!(reverse.links.len(), 2);
    let detail = get_object(&db, &object("issue", "b1")).unwrap();
    let mut fixes = detail
        .relations
        .iter()
        .filter(|l| l.relation == "fixed_by")
        .map(|l| (l.r#ref.kind.as_str(), l.r#ref.id.as_str()))
        .collect::<Vec<_>>();
    fixes.sort_unstable();
    assert_eq!(fixes, vec![("task", "t1"), ("task", "t2")]);
    for id in ["t1", "t2"] {
        let task = get_object(&db, &object("task", id)).unwrap();
        let related_bug = task
            .relations
            .iter()
            .filter(|link| link.r#ref.kind == "issue" && link.r#ref.id == "b1")
            .map(|link| link.relation.as_str())
            .collect::<Vec<_>>();
        assert_eq!(related_bug, vec!["reverse:fixed_by"]);
    }
    assert_eq!(
        get_object(&db, &object("feature", "f1"))
            .unwrap()
            .item
            .native_status
            .value,
        "planned"
    );
    assert_eq!(
        get_object(&db, &object("issue", "i1"))
            .unwrap()
            .item
            .native_status
            .value,
        "open"
    );
}

#[test]
fn link_operations_are_payload_bound_idempotent_and_do_not_duplicate_audit() {
    let db = setup();
    let actor = Actor::ui();
    let input = link_input("i1", "feature", "f1", "implemented_by", "op");
    let first = links::link(&db, &actor, &input).unwrap();
    let replay = links::link(&db, &actor, &input).unwrap();
    assert!(replay.replayed && !replay.changed);
    assert_eq!(first.link.id, replay.link.id);
    let same = links::link(
        &db,
        &actor,
        &link_input("i1", "feature", "f1", "implemented_by", "other-op"),
    )
    .unwrap();
    assert!(!same.changed);
    assert_eq!(count(&db, "collab_audit"), 1);
    assert!(matches!(
        links::link(
            &db,
            &actor,
            &link_input("i1", "feature", "fold", "implemented_by", "op")
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(count(&db, "collab_issue_feature_links"), 1);
}

#[test]
fn stale_unlink_id_cannot_remove_a_recreated_relationship() {
    let db = setup();
    let actor = Actor::ui();
    let first = links::link(
        &db,
        &actor,
        &link_input("i1", "feature", "f1", "implemented_by", "first"),
    )
    .unwrap();
    let remove = links::UnlinkRequest {
        workspace_project_id: "a".into(),
        link_id: first.link.id.clone(),
        expected_issue_revision: 1,
        operation_id: "remove".into(),
    };
    links::unlink(&db, &actor, &remove).unwrap();
    let second = links::link(
        &db,
        &actor,
        &link_input("i1", "feature", "f1", "implemented_by", "second"),
    )
    .unwrap();
    assert_ne!(first.link.id, second.link.id);
    assert!(links::unlink(&db, &actor, &remove).unwrap().replayed);
    let stale = links::UnlinkRequest {
        operation_id: "new-remove".into(),
        ..remove
    };
    assert!(matches!(
        links::unlink(&db, &actor, &stale),
        Err(AppError::NotFound(_))
    ));
    assert_eq!(count(&db, "collab_issue_feature_links"), 1);
    assert_eq!(count(&db, "planning_features"), 3);
}

#[test]
fn relation_validation_rejects_foreign_roots_weak_tasks_stale_versions_and_wrong_types() {
    let db = setup();
    let actor = Actor::ui();
    for request in [
        link_input("i1", "feature", "f1", "affects", "bad-type"),
        link_input("b1", "task", "t1", "handled_by", "bad-bug"),
        link_input("i1", "task", "manual", "handled_by", "weak"),
        link_input("iforeign", "feature", "f1", "implemented_by", "foreign"),
    ] {
        assert!(links::link(&db, &actor, &request).is_err());
    }
    execute(&db, "UPDATE planning_features SET revision=2 WHERE id='f1'");
    assert!(matches!(
        links::link(
            &db,
            &actor,
            &link_input("i1", "feature", "f1", "implemented_by", "stale")
        ),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(count(&db, "collab_issue_feature_links"), 0);
    assert_eq!(count(&db, "development_lifecycle_operations"), 0);
}

#[test]
fn archived_plans_remain_readable_and_actor_grants_are_checked_before_links_or_graph() {
    let db = setup();
    let actor = Actor::ui();
    links::link(
        &db,
        &actor,
        &link_input("i1", "feature", "f1", "implemented_by", "initial"),
    )
    .unwrap();
    execute(
        &db,
        "UPDATE planning_projects SET archived=1 WHERE id='current'",
    );
    assert!(matches!(
        links::link(
            &db,
            &actor,
            &link_input("i1", "feature", "fold", "implemented_by", "arch")
        ),
        Err(AppError::Forbidden(_))
    ));
    let mut req = graph_input("issue", "i1", 1);
    req.plan_scope = Some("history".into());
    assert!(graph::graph(&db, &actor, &req)
        .unwrap()
        .edges
        .iter()
        .all(|edge| !edge.writable));
    let mut agent = Actor::ui();
    agent.kind = ActorKind::Agent;
    agent.agent_row_id = Some("ungranted".into());
    assert!(matches!(
        graph::graph(&db, &agent, &req),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        links::list_links(
            &db,
            &agent,
            &links::LinksRequest {
                r#ref: object("issue", "i1").r#ref,
                limit: None
            }
        ),
        Err(AppError::Forbidden(_))
    ));
}

#[test]
fn create_feature_and_relation_commit_atomically_and_preserve_requirement() {
    let db = setup();
    let actor = Actor::ui();
    let req: links::CreateFeatureRequest = decode(
        json!({"workspaceProjectId":"a","issueId":"i1","planningProjectId":"old",
        "expectedIssueRevision":1,"operationId":"create","title":"新增实现功能","priority":"P0"}),
    );
    execute(&db,"CREATE TRIGGER reject_relation BEFORE INSERT ON collab_issue_feature_links BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
    assert!(links::create_feature(&db, &actor, &req).is_err());
    assert_eq!(count(&db, "planning_features"), 3);
    assert_eq!(count(&db, "development_lifecycle_operations"), 0);
    execute(&db, "DROP TRIGGER reject_relation");
    let created = links::create_feature(&db, &actor, &req).unwrap();
    assert_eq!(created.link.issue.id, "i1");
    assert!(links::create_feature(&db, &actor, &req).unwrap().replayed);
    assert_eq!(count(&db, "planning_features"), 4);
    assert_eq!(
        get_object(&db, &object("issue", "i1"))
            .unwrap()
            .item
            .native_status
            .value,
        "open"
    );
}

#[test]
fn raw_sql_last_source_protection_allows_other_sources_and_parent_cascades() {
    let db = setup();
    let actor = Actor::ui();
    links::link(
        &db,
        &actor,
        &link_input("b1", "task", "t1", "fixed_by", "task"),
    )
    .unwrap();
    execute(
        &db,
        "DELETE FROM workspace_task_links WHERE project_id='a' AND task_id='t1'",
    );
    assert!(db
        .with_transaction(|c| {
            c.execute("DELETE FROM task_plan_links WHERE id='tp'", [])?;
            Ok(())
        })
        .is_err());
    execute(&db, "DELETE FROM tasks WHERE id='t1'");
    assert_eq!(count(&db, "collab_issue_task_links"), 0);
    links::link(
        &db,
        &actor,
        &link_input("i1", "task", "t2", "handled_by", "root-delete"),
    )
    .unwrap();
    execute(&db, "DELETE FROM workspace_projects WHERE id='a'");
    assert_eq!(count(&db, "collab_issue_task_links"), 0);
    assert_eq!(
        db.with_read(|c| Ok(c.query_row(
            "SELECT COUNT(*) FROM pragma_foreign_key_check",
            [],
            |r| r.get::<_, i64>(0)
        )?))
        .unwrap(),
        0
    );
}

#[test]
fn kind_changes_and_endpoint_deletion_preserve_relation_invariants() {
    let db = setup();
    let actor = Actor::ui();
    links::link(
        &db,
        &actor,
        &link_input("i1", "feature", "f1", "implemented_by", "kind"),
    )
    .unwrap();
    assert!(db
        .with_transaction(|c| {
            c.execute("UPDATE collab_issues SET kind='bug' WHERE id='i1'", [])?;
            Ok(())
        })
        .is_err());
    execute(&db, "DELETE FROM planning_features WHERE id='f1'");
    assert_eq!(count(&db, "collab_issue_feature_links"), 0);
    assert_eq!(count(&db, "collab_audit"), 1);
}

#[test]
fn bounded_graph_reads_real_direct_edges_and_marks_two_hop_paths_read_only() {
    let db = setup();
    let actor = Actor::ui();
    links::link(
        &db,
        &actor,
        &link_input("i1", "feature", "f1", "implemented_by", "graph"),
    )
    .unwrap();
    let page = graph::graph(&db, &actor, &graph_input("issue", "i1", 2)).unwrap();
    let mut reader = Actor::ui();
    reader.can_write = false;
    reader.can_review = false;
    let read_only = graph::graph(&db, &reader, &graph_input("issue", "i1", 2)).unwrap();
    assert!(read_only.nodes.iter().all(|node| node.actions.is_empty()));
    assert!(read_only.edges.iter().all(|edge| !edge.writable));
    assert!(page.nodes.iter().any(|n| n.r#ref.id == "t1"));
    assert!(page.edges.iter().any(|e| e.origin == "derived_path"
        && e.to.id == "t1"
        && !e.writable
        && e.via.iter().any(|r| r.id == "f1")));
    assert!(page.edges.iter().any(|e| e
        .source_ref
        .as_ref()
        .is_some_and(|s| s.domain == "collab_issue_feature_links")
        && e.writable));
    let mut bounded = graph_input("issue", "i1", 2);
    bounded.max_nodes = Some(1);
    bounded.max_edges = Some(1);
    let bounded = graph::graph(&db, &actor, &bounded).unwrap();
    assert_eq!(bounded.nodes.len(), 1);
    assert!(bounded.coverage.truncated);
    let mut filtered = graph_input("issue", "i1", 2);
    filtered.type_filter = Some("requirement".into());
    assert_eq!(graph::graph(&db, &actor, &filtered).unwrap().nodes.len(), 1);
}

#[test]
fn node_cap_only_counts_neighbors_in_the_graph_filter() {
    let db = setup();
    let actor = Actor::ui();
    links::link(
        &db,
        &actor,
        &link_input("i1", "feature", "f1", "implemented_by", "graph-filtered-cap"),
    )
    .unwrap();
    let mut request = graph_input("issue", "i1", 1);
    request.max_nodes = Some(1);
    request.max_edges = Some(10);
    request.type_filter = Some("requirement".into());
    let filtered = graph::graph(&db, &actor, &request).unwrap();
    assert_eq!(filtered.nodes.len(), 1);
    assert!(filtered.edges.is_empty());
    assert!(!filtered.coverage.truncated);

    request.type_filter = None;
    let bounded = graph::graph(&db, &actor, &request).unwrap();
    assert_eq!(bounded.nodes.len(), 1);
    assert!(bounded.edges.is_empty());
    assert!(bounded.coverage.truncated);
}

#[test]
fn exhausted_edge_cap_does_not_publish_an_unconnected_second_hop_node() {
    let db = setup();
    let actor = Actor::ui();
    links::link(
        &db,
        &actor,
        &link_input("i1", "feature", "f1", "implemented_by", "graph-edge-cap"),
    )
    .unwrap();
    // The fixture's edge between t1 and f1 puts f1 first; its i1 edge sorts before the
    // back-edge. Once the output budget is used, i1 must not be published.
    let mut request = graph_input("task", "t1", 2);
    request.max_edges = Some(1);
    let bounded = graph::graph(&db, &actor, &request).unwrap();
    let ids = bounded
        .nodes
        .iter()
        .map(|node| node.r#ref.id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(ids, vec!["f1", "t1"]);
    assert_eq!(bounded.edges.len(), 1);
    assert_eq!(bounded.edges[0].origin, "persisted");
    assert!(bounded.coverage.truncated);
}

#[test]
fn duplicate_graph_aliases_do_not_consume_the_result_budget() {
    let db = setup();
    let actor = Actor::ui();
    // The issue-plan alias already has this ID in a different source table.
    execute(
        &db,
        "INSERT INTO collab_plan_links(id,plan_id,target_kind,target_id,created_at)
         VALUES ('ip','c1','task','t1','2026-12-05')",
    );
    let mut request = graph_input("collab_plan", "c1", 1);
    request.max_edges = Some(2);
    let page = graph::graph(&db, &actor, &request).unwrap();
    assert!(!page.coverage.truncated);
    let persisted_sources = page
        .edges
        .iter()
        .map(|edge| {
            let source = edge.source_ref.as_ref().unwrap();
            (source.domain.as_str(), source.relation_id.as_str())
        })
        .collect::<Vec<_>>();
    assert_eq!(
        persisted_sources,
        vec![("collab_issue_links", "ip"), ("collab_plan_links", "ip")]
    );
}

#[test]
fn filtered_graph_neighbors_do_not_hide_later_matches() {
    let db = setup();
    let actor = Actor::ui();
    links::link(
        &db,
        &actor,
        &link_input("i1", "feature", "f1", "implemented_by", "graph-filtered-prefix"),
    )
    .unwrap();
    execute(
        &db,
        "INSERT INTO collab_issues(id,project_id,kind,title,description,status,created_at,updated_at)
         VALUES ('i2','current','feature','second requirement','','open','2026-12-05','2026-12-05');
         INSERT INTO collab_issue_links(id,issue_id,target_kind,target_id,relation,created_at)
         VALUES ('zz-requirement','i1','issue','i2','related','2026-12-05')",
    );
    let mut request = graph_input("issue", "i1", 1);
    request.type_filter = Some("requirement".into());
    request.max_edges = Some(1);
    let page = graph::graph(&db, &actor, &request).unwrap();
    assert!(!page.coverage.truncated);
    assert_eq!(page.nodes.len(), 2);
    assert_eq!(page.edges.len(), 1);
    assert_eq!(page.edges[0].to.id, "i2");
}

#[test]
fn graph_projection_preserves_explicit_task_membership_and_filter_validation() {
    let db = setup();
    let actor = Actor::ui();
    let mut req = graph_input("task", "t1", 1);
    req.center.planning_project_id = Some("current".into());
    req.plan_scope = Some("current".into());
    let page = graph::graph(&db, &actor, &req).unwrap();
    assert_eq!(page.center.planning_project_id.as_deref(), Some("current"));
    req.center.planning_project_id = Some("old".into());
    req.plan_scope = Some("history".into());
    assert!(matches!(
        graph::graph(&db, &actor, &req),
        Err(AppError::Forbidden(_))
    ));
    req.center.planning_project_id = None;
    req.planning_project_id = Some("old".into());
    assert!(matches!(
        graph::graph(&db, &actor, &req),
        Err(AppError::NotFound(_))
    ));
    req.planning_project_id = None;
    req.type_filter = Some("visual".into());
    assert!(matches!(
        graph::graph(&db, &actor, &req),
        Err(AppError::Validation(_))
    ));
    req.type_filter = None;
    req.query = Some("搜".repeat(501));
    assert!(matches!(
        graph::graph(&db, &actor, &req),
        Err(AppError::Validation(_))
    ));
    req.query = None;
    req.status_filter = Some("s".repeat(101));
    assert!(matches!(
        graph::graph(&db, &actor, &req),
        Err(AppError::Validation(_))
    ));
}

#[test]
fn import_requires_unchanged_explicit_confirmation_and_replays_each_item() {
    let db = setup();
    let actor = Actor::ui();
    let input = import::ImportPreviewRequest {
        workspace_project_id: "a".into(),
        planning_project_id: "current".into(),
        source: "原始需求清单".into(),
        text: "[P0] 文件预览切换更顺手\n[bug] [P1] 拖拽落点问题".into(),
    };
    let preview = import::preview(&db, &actor, &input).unwrap();
    assert_eq!(preview.candidates.len(), 2);
    assert_eq!(count(&db, "development_lifecycle_import_items"), 0);
    let mut req: import::ImportCommitRequest = decode(
        json!({"workspaceProjectId":"a","planningProjectId":"current","source":input.source,"text":input.text,
        "previewHash":preview.preview_hash,"selectedIndexes":[0,1],"confirmed":false,"operationId":"import"}),
    );
    assert!(matches!(
        import::commit(&db, &actor, &req),
        Err(AppError::Forbidden(_))
    ));
    req.confirmed = true;
    let original = req.text.clone();
    req.text.push('!');
    assert!(matches!(
        import::commit(&db, &actor, &req),
        Err(AppError::Conflict(_))
    ));
    req.text = original;
    let committed = import::commit(&db, &actor, &req).unwrap();
    assert_eq!(committed.created, 2);
    let imported_detail = get_object(
        &db,
        &object("issue", committed.results[0].issue_id.as_deref().unwrap()),
    )
    .unwrap();
    let imported_detail = serde_json::to_value(imported_detail).unwrap();
    assert_eq!(imported_detail["origin"]["kind"], "import");
    assert_eq!(imported_detail["origin"]["source"], "原始需求清单");
    assert_eq!(imported_detail["origin"]["line"], 1);
    assert_eq!(
        imported_detail["origin"]["originalText"],
        "[P0] 文件预览切换更顺手"
    );
    assert_eq!(import::commit(&db, &actor, &req).unwrap().replayed, 2);
    assert_eq!(count(&db, "development_lifecycle_import_items"), 2);
    req.selected_indexes = vec![0];
    assert!(matches!(
        import::commit(&db, &actor, &req),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn import_partial_failure_can_resume_without_duplicate_successful_rows() {
    let db = setup();
    let actor = Actor::ui();
    let input = import::ImportPreviewRequest {
        workspace_project_id: "a".into(),
        planning_project_id: "current".into(),
        source: "可恢复导入".into(),
        text: "第一条\n第二条".into(),
    };
    let preview = import::preview(&db, &actor, &input).unwrap();
    let req = decode(
        json!({"workspaceProjectId":"a","planningProjectId":"current","source":input.source,"text":input.text,
        "previewHash":preview.preview_hash,"selectedIndexes":[0,1],"confirmed":true,"operationId":"resume"}),
    );
    execute(&db,"CREATE TRIGGER reject_import BEFORE INSERT ON collab_issues WHEN NEW.title='第二条' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
    let first = import::commit(&db, &actor, &req).unwrap();
    assert_eq!((first.created, first.failed), (1, 1));
    execute(&db, "DROP TRIGGER reject_import");
    let retry = import::commit(&db, &actor, &req).unwrap();
    assert_eq!((retry.created, retry.replayed, retry.failed), (1, 1, 0));
    assert_eq!(count(&db, "development_lifecycle_import_items"), 2);
}
