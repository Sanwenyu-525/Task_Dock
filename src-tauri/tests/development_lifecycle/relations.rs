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

fn linked_feature_effect_counts(db: &Db) -> [i64; 5] {
    [
        count(db, "planning_features"),
        count(db, "planning_activity"),
        count(db, "collab_issue_feature_links"),
        count(db, "collab_audit"),
        count(db, "development_lifecycle_operations"),
    ]
}

fn linked_feature_request(operation_id: &str) -> links::CreateFeatureRequest {
    decode(json!({
        "workspaceProjectId":"a", "issueId":"i1", "planningProjectId":"old",
        "expectedIssueRevision":1, "operationId":operation_id,
        "title":"待核对的原始功能", "description":"原始说明", "acceptanceCriteria":"原始验收条件",
        "priority":"P1"
    }))
}

#[test]
fn create_linked_feature_receipt_insert_failure_rolls_back_feature_history_link_and_audit() {
    let db = setup();
    let actor = Actor::ui();
    let request = linked_feature_request("receipt-rollback");
    let before = linked_feature_effect_counts(&db);
    // Fail the last insert, after feature/activity/link/audit have already executed.
    // The trigger permits all unrelated operation types and belongs only to this in-memory fixture.
    execute(
        &db,
        "CREATE TRIGGER reject_create_feature_receipt BEFORE INSERT ON development_lifecycle_operations
         WHEN NEW.action='create_feature' BEGIN SELECT RAISE(ABORT,'fixture receipt failure'); END;",
    );
    assert!(links::create_feature(&db, &actor, &request).is_err());
    assert_eq!(linked_feature_effect_counts(&db), before);
    execute(&db, "DROP TRIGGER reject_create_feature_receipt");
    let committed = links::create_feature(&db, &actor, &request).unwrap();
    assert!(!committed.replayed);
    assert_eq!(committed.link.issue.id, request.issue_id);
    assert_eq!(committed.link.target.id, committed.feature_id);
    assert_eq!(linked_feature_effect_counts(&db), before.map(|n| n + 1));
    let replay = links::create_feature(&db, &actor, &request).unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.feature_id, committed.feature_id);
    assert_eq!(replay.link.id, committed.link.id);
    assert_eq!(linked_feature_effect_counts(&db), before.map(|n| n + 1));
}

#[test]
fn create_linked_feature_replay_is_exact_and_conflicting_digest_does_not_create_another_feature() {
    let db = setup();
    let actor = Actor::ui();
    let request = linked_feature_request("unknown-response");
    let before = linked_feature_effect_counts(&db);
    let committed = links::create_feature(&db, &actor, &request).unwrap();
    assert!(!committed.replayed);
    assert_eq!(linked_feature_effect_counts(&db), before.map(|n| n + 1));
    // Linking a new implementation does not advance the requirement revision.
    let revision: i64 = db
        .with_read(|conn| Ok(conn.query_row("SELECT revision FROM collab_issues WHERE id='i1'", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(revision, request.expected_issue_revision);
    let (action, digest): (String, String) = db
        .with_read(|conn| Ok(conn.query_row(
            "SELECT action,request_digest FROM development_lifecycle_operations
             WHERE workspace_project_id=?1 AND actor_id=?2 AND operation_id=?3",
            rusqlite::params![request.workspace_project_id, actor.id, request.operation_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?))
        .unwrap();
    assert_eq!(action, "create_feature");
    assert_eq!(digest, links::request_digest(&request).unwrap());
    // A later real edit changes CAS; exact retries must still return the historical operation result.
    execute(&db, "UPDATE collab_issues SET revision=2 WHERE id='i1'");
    let retried = links::create_feature(&db, &actor, &request).unwrap();
    assert!(retried.replayed);
    assert_eq!(retried.feature_id, committed.feature_id);
    assert_eq!(retried.link.id, committed.link.id);
    assert_eq!(linked_feature_effect_counts(&db), before.map(|n| n + 1));

    let mut changed = linked_feature_request("unknown-response");
    changed.title = "后来修改的标题".into();
    changed.expected_issue_revision = 2;
    assert!(matches!(
        links::create_feature(&db, &actor, &changed),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(linked_feature_effect_counts(&db), before.map(|n| n + 1));
}

#[test]
fn create_linked_feature_distinct_operations_are_not_deduplicated_by_title_or_issue_revision() {
    let db = setup();
    let actor = Actor::ui();
    let before = linked_feature_effect_counts(&db);
    let first = links::create_feature(&db, &actor, &linked_feature_request("create-op-one")).unwrap();
    let second = links::create_feature(&db, &actor, &linked_feature_request("create-op-two")).unwrap();
    assert!(!first.replayed && !second.replayed);
    assert_ne!(first.feature_id, second.feature_id);
    assert_ne!(first.link.id, second.link.id);
    assert_eq!(linked_feature_effect_counts(&db), before.map(|n| n + 2));
}

#[test]
fn archived_root_blocks_mutating_replay_but_internal_exact_receipt_remains_readable() {
    let db = setup();
    let actor = Actor::ui();
    let request = linked_feature_request("archive-unknown");
    let committed = links::create_feature(&db, &actor, &request).unwrap();
    execute(&db, "UPDATE workspace_projects SET status='archived' WHERE id='a'");
    let before = linked_feature_effect_counts(&db);
    assert!(matches!(
        links::create_feature(&db, &actor, &request),
        Err(AppError::Validation(_) | AppError::Forbidden(_))
    ));
    let mut read_actor = actor.clone();
    read_actor.can_write = false;
    let digest = links::request_digest(&request).unwrap();
    // Characterization of a safe internal building block, NOT a public read endpoint.
    // A future receipt command must authenticate the actor and perform exactly this read gate.
    let observed = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        links::guard::root(&tx, &read_actor, &request.workspace_project_id, false)?;
        let observed = links::operation_replay::<links::CreateFeatureResult>(
            &tx, &read_actor, &request.workspace_project_id, &request.operation_id,
            "create_feature", &digest,
        )?;
        tx.commit()?;
        Ok(observed)
    }).unwrap().unwrap();
    assert_eq!(observed.feature_id, committed.feature_id);
    assert_eq!(observed.link.id, committed.link.id);
    assert_eq!(linked_feature_effect_counts(&db), before);

    // Actor and root are part of the primary-key scope; never read using a caller-chosen actor ID.
    let system_actor = Actor::system();
    let unrelated = db.with_read(|conn| {
        links::guard::root(conn, &system_actor, "a", false)?;
        links::operation_replay::<links::CreateFeatureResult>(
            conn, &system_actor, "a", &request.operation_id, "create_feature", &digest,
        )
    }).unwrap();
    assert!(unrelated.is_none());
    let other_root = db.with_read(|conn| {
        links::guard::root(conn, &read_actor, "b", false)?;
        links::operation_replay::<links::CreateFeatureResult>(
            conn, &read_actor, "b", &request.operation_id, "create_feature", &digest,
        )
    }).unwrap();
    assert!(other_root.is_none());
    assert_eq!(linked_feature_effect_counts(&db), before);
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

fn original_receipt_request(op: &str) -> links::CreateFeatureRequest {
    decode(json!({
        "workspaceProjectId": "a", "issueId": "i1", "planningProjectId": "old",
        "expectedIssueRevision": 1, "operationId": op, "title": "历史创建回执",
        "description": "原始说明", "acceptanceCriteria": "原始标准", "priority": "P1"
    }))
}

fn receipt_read_effect_counts(db: &Db) -> [i64; 5] {
    [
        count(db, "planning_features"),
        count(db, "planning_activity"),
        count(db, "collab_issue_feature_links"),
        count(db, "collab_audit"),
        count(db, "development_lifecycle_operations"),
    ]
}

#[test]
fn exact_feature_receipt_not_observed_does_not_create_or_enumerate() {
    let db = setup();
    let actor = Actor::ui();
    let original = original_receipt_request("receipt-never-observed");
    let before = receipt_read_effect_counts(&db);
    let observed = links::read_create_feature_receipt(&db, &actor, &original).unwrap();
    assert!(matches!(&observed, links::CreateFeatureReceipt::NotObserved));
    assert_eq!(serde_json::to_value(observed).unwrap(), json!({"state": "notObserved"}));
    assert_eq!(receipt_read_effect_counts(&db), before);
}

#[test]
fn exact_feature_receipt_archive_read_only_returns_original_historical_ids() {
    let db = setup();
    let actor = Actor::ui();
    let original = original_receipt_request("receipt-archived");
    let created = links::create_feature(&db, &actor, &original).unwrap();
    // Modify actual persisted issue revision and archive the working project.
    execute(&db, "UPDATE collab_issues SET revision=2 WHERE id='i1';
                 UPDATE workspace_projects SET status='archived' WHERE id='a'");
    let before = receipt_read_effect_counts(&db);
    assert!(matches!(
        links::create_feature(&db, &actor, &original),
        Err(AppError::Validation(_) | AppError::Forbidden(_))
    ));
    let mut reader = actor;
    reader.can_write = false;
    let observed = links::read_create_feature_receipt(&db, &reader, &original).unwrap();
    let wire = serde_json::to_value(observed).unwrap();
    assert_eq!(wire["state"], "committed");
    assert_eq!(wire["historicalReceipt"]["featureId"], created.feature_id);
    assert_eq!(wire["historicalReceipt"]["linkId"], created.link.id);
    assert_eq!(wire["historicalReceipt"], json!({"featureId":created.feature_id,"linkId":created.link.id}));
    assert_eq!(receipt_read_effect_counts(&db), before);

    // A later unlink must not transform a historical success into "not observed".
    // Simulate a previous authorized unlink before re-archiving the same root.
    execute(&db, "UPDATE workspace_projects SET status='active' WHERE id='a'");
    db.with_transaction(|conn| {
        conn.execute("DELETE FROM collab_issue_feature_links WHERE id=?1", [&created.link.id])?;
        conn.execute("DELETE FROM planning_features WHERE id=?1", [&created.feature_id])?;
        conn.execute("UPDATE workspace_projects SET status='archived' WHERE id='a'", [])?;
        Ok(())
    }).unwrap();
    let after_unlink = receipt_read_effect_counts(&db);
    let recorded = links::read_create_feature_receipt(&db, &reader, &original).unwrap();
    assert_eq!(serde_json::to_value(recorded).unwrap(), wire);
    assert_eq!(receipt_read_effect_counts(&db), after_unlink);
}

#[test]
fn exact_feature_receipt_rejects_unauthorized_and_wrong_digest_without_leaking_results() {
    let db = setup();
    let actor = Actor::ui();
    let mut original = original_receipt_request("receipt-auth");
    let created = links::create_feature(&db, &actor, &original).unwrap();
    let before = receipt_read_effect_counts(&db);
    let mut no_read = actor.clone();
    no_read.can_read = false;
    assert!(matches!(
        links::read_create_feature_receipt(&db, &no_read, &original),
        Err(AppError::Forbidden(_))
    ));
    let mut ungranted = actor.clone();
    ungranted.kind = ActorKind::Agent;
    ungranted.agent_row_id = Some("ungranted".into());
    ungranted.id = "mcp:ungranted".into();
    assert!(matches!(
        links::read_create_feature_receipt(&db, &ungranted, &original),
        Err(AppError::Forbidden(_))
    ));
    assert!(matches!(
        links::read_create_feature_receipt(&db, &Actor::system(), &original).unwrap(),
        links::CreateFeatureReceipt::NotObserved
    ));
    original.workspace_project_id = "b".into();
    assert!(matches!(
        links::read_create_feature_receipt(&db, &actor, &original).unwrap(),
        links::CreateFeatureReceipt::NotObserved
    ));
    original.workspace_project_id = "a".into();
    original.title.push_str(" 修改");
    assert!(matches!(
        links::read_create_feature_receipt(&db, &actor, &original),
        Err(AppError::Conflict(_))
    ));
    original.title = "历史创建回执".into();
    original.expected_issue_revision += 1;
    assert!(matches!(
        links::read_create_feature_receipt(&db, &actor, &original),
        Err(AppError::Conflict(_))
    ));
    original.expected_issue_revision -= 1;
    let same = links::read_create_feature_receipt(&db, &actor, &original).unwrap();
    assert_eq!(serde_json::to_value(same).unwrap()["historicalReceipt"]["featureId"], created.feature_id);
    original.operation_id = " ".into();
    assert!(matches!(
        links::read_create_feature_receipt(&db, &actor, &original),
        Err(AppError::Validation(_))
    ));
    assert_eq!(receipt_read_effect_counts(&db), before);
}

#[test]
fn exact_feature_receipt_wrong_action_and_corrupt_historical_scope_are_rejected() {
    let db = setup();
    let actor = Actor::ui();
    let op = "link-not-create";
    links::link(&db, &actor, &link_input("i1", "feature", "f1", "implemented_by", op)).unwrap();
    let before = receipt_read_effect_counts(&db);
    assert!(matches!(
        links::read_create_feature_receipt(&db, &actor, &original_receipt_request(op)),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(receipt_read_effect_counts(&db), before);
    let original = original_receipt_request("corrupt-receipt");
    let created = links::create_feature(&db, &actor, &original).unwrap();
    let original_json = serde_json::to_string(&created).unwrap();
    for (path, replacement) in [
        ("$.link.workspaceProjectId", "b"),
        ("$.link.issue.id", "iforeign"),
        ("$.link.target.workspaceProjectId", "b"),
        ("$.link.target.planningProjectId", "foreign"),
        ("$.link.target.id", "wrong-feature"),
        ("$.link.createdBy", "mcp:other"),
        ("$.link.relation", "affects"),
    ] {
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE development_lifecycle_operations SET result_json=json_set(?1,?2,?3)
                 WHERE workspace_project_id='a' AND actor_id=?4 AND operation_id=?5",
                rusqlite::params![original_json, path, replacement, actor.id, original.operation_id],
            )?;
            Ok(())
        }).unwrap();
        let before_corrupt_read = receipt_read_effect_counts(&db);
        assert!(matches!(
            links::read_create_feature_receipt(&db, &actor, &original),
            Err(AppError::Conflict(_))
        ), "inconsistent receipt path: {path}");
        assert_eq!(receipt_read_effect_counts(&db), before_corrupt_read);
    }
}

#[test]
fn new_task_relationships_require_writable_sources_but_keep_history_and_unlink() {
    use task_dock_lib::commands::planning;
    use task_dock_lib::development_lifecycle::feature_task::{self, FeatureTaskRequest};

    fn snapshot(db: &Db) -> Vec<String> {
        db.with_read(|conn| {
            [
                "SELECT json_group_array(json_array(id,workspace_project_id,issue_id,task_id,relation,created_by,created_at)) FROM (SELECT * FROM collab_issue_task_links ORDER BY id)",
                "SELECT json_group_array(json_array(id,workspace_project_id,feature_id,task_id,relation,created_by,created_at)) FROM (SELECT * FROM planning_feature_task_links ORDER BY id)",
                "SELECT json_group_array(json_array(workspace_project_id,actor_id,operation_id,action,request_digest,result_json)) FROM (SELECT * FROM development_lifecycle_operations ORDER BY workspace_project_id,actor_id,operation_id)",
                "SELECT json_group_array(json_array(id,project_id,entity_kind,entity_id,action,actor,revision_before,revision_after,detail_json)) FROM (SELECT * FROM collab_audit ORDER BY id)",
                "SELECT json_group_array(json_array(id,project_id,kind,actor,summary,payload_json)) FROM (SELECT * FROM project_events ORDER BY id)",
            ].into_iter().map(|sql| Ok(conn.query_row(sql, [], |row| row.get(0))?)).collect()
        }).unwrap()
    }

    fn feature_request(task: &str, relation: &str, op: &str, remove: Option<String>) -> FeatureTaskRequest {
        FeatureTaskRequest {
            workspace_project_id: "a".into(), feature_id: "f1".into(),
            task_id: task.into(), relation: relation.into(), expected_feature_revision: 1,
            expected_task_revision: "2026-12-05".into(), operation_id: op.into(), remove_link_id: remove,
        }
    }

    let db = setup();
    let actor = Actor::ui();
    execute(&db,
        "INSERT INTO planning_milestones(id,project_id,name,kind,created_at,updated_at)
         VALUES ('relation-history-phase','old','History','phase','2026-12-05','2026-12-05'),
                ('relation-foreign-phase','foreign','Other root','phase','2026-12-05','2026-12-05');
         INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
         VALUES ('relation-active-bug','current','bug','Active Bug','open','2026-12-05','2026-12-05');
         INSERT INTO tasks(id,title,status,created_at,updated_at)
         VALUES ('relation-history','Historical source','pending','2026-12-05','2026-12-05'),
                ('relation-historical-new','Historical only','pending','2026-12-05','2026-12-05'),
                ('relation-direct','Root with historical plan','pending','2026-12-05','2026-12-05'),
                ('relation-mixed','Mixed plans','pending','2026-12-05','2026-12-05'),
                ('relation-active','Active plan only','pending','2026-12-05','2026-12-05'),
                ('relation-invalid','Untrusted historical root claim','pending','2026-12-05','2026-12-05');
         INSERT INTO workspace_task_links(project_id,task_id,created_at)
         VALUES ('a','relation-direct','2026-12-05');
         INSERT INTO task_plan_links(id,task_id,project_id,phase_id,created_at)
         VALUES ('rel-h','relation-history','a','relation-history-phase','2026-12-05'),
                ('rel-hnew','relation-historical-new','a','relation-history-phase','2026-12-05'),
                ('rel-direct','relation-direct','a','relation-history-phase','2026-12-05'),
                ('rel-mixed-h','relation-mixed','a','relation-history-phase','2026-12-05'),
                ('rel-mixed-a','relation-mixed','a','phase','2026-12-05'),
                ('rel-active','relation-active','a','phase','2026-12-05'),
                ('rel-invalid','relation-invalid','a','relation-foreign-phase','2026-12-05');");

    // A real relationship created while its sole task source was writable.
    let original_issue = link_input("i1", "task", "relation-history", "handled_by", "rel-before-archive");
    let issue_saved = links::link(&db, &actor, &original_issue).unwrap();
    let original_feature = feature_request("relation-history", "implements", "rel-feature-before-archive", None);
    let feature_saved = feature_task::write(&db, &original_feature).unwrap();
    let roadmap_saved = planning::add_feature_task_link_impl(
        &db, "a", "f1", "relation-history", "supports", "fixture",
    ).unwrap();
    execute(&db, "UPDATE planning_projects SET archived=1 WHERE id='old'");

    // Both mutation services must preserve exact replay even after plan archive.
    let before = snapshot(&db);
    assert!(links::link(&db, &actor, &original_issue).unwrap().replayed);
    assert_eq!(feature_task::write(&db, &original_feature).unwrap(), feature_saved);
    assert_eq!(snapshot(&db), before);

    let mut historical_ref = object("task", "relation-history").r#ref;
    historical_ref.planning_project_id = Some("old".into());
    assert!(links::list_links(&db, &actor, &links::LinksRequest {
        r#ref: historical_ref, limit: None,
    }).unwrap().links.iter().any(|row| row.id == issue_saved.link.id));
    assert!(planning::list_feature_task_links_impl(&db, "a", "f1").unwrap()
        .iter().any(|row| row.id == feature_saved));

    // A new op for the exact same relation is still idempotent. It can record
    // its own receipt but cannot widen the original historical relationship.
    let mut duplicate_issue = original_issue.clone();
    duplicate_issue.operation_id = "rel-same-after-archive".into();
    let duplicate = links::link(&db, &actor, &duplicate_issue).unwrap();
    assert!(!duplicate.changed);
    assert_eq!(duplicate.link.id, issue_saved.link.id);
    assert_eq!(feature_task::write(&db, &feature_request(
        "relation-history", "implements", "rel-feature-same-after-archive", None,
    )).unwrap(), feature_saved);
    assert_eq!(planning::add_feature_task_link_impl(
        &db, "a", "f1", "relation-history", "supports", "fixture",
    ).unwrap().id, roadmap_saved.id);

    // New issue/feature relations against historical-only or false plan roots
    // must not be authorized merely by a stored root ID. Assert all five
    // relation/receipt/audit/event table contents, not just row counts.
    let before_denied = snapshot(&db);
    for task in ["relation-history", "relation-historical-new", "relation-invalid", "manual", "foreign-task"] {
        let request = link_input("relation-active-bug", "task", task, "fixed_by", &format!("rel-deny-{task}"));
        assert!(links::link(&db, &actor, &request).is_err(), "{task}");
        assert!(feature_task::write(&db, &feature_request(
            task, "tests", &format!("rel-feature-deny-{task}"), None,
        )).is_err(), "{task}");
        // This is the older production roadmap entry, not a separate fake API.
        // The historical task has a supports link, so tests remains a new relation.
        assert!(planning::add_feature_task_link_impl(
            &db, "a", "f1", task, "tests", "fixture",
        ).is_err(), "{task}");
    }
    assert!(matches!(links::link(&db, &actor, &link_input(
        "i1", "task", "relation-historical-new", "handled_by", "rel-history-new",
    )), Err(AppError::Forbidden(_))));
    assert!(matches!(feature_task::write(&db, &feature_request(
        "relation-historical-new", "implements", "rel-feature-history-new", None,
    )), Err(AppError::Forbidden(_))));
    assert!(matches!(planning::add_feature_task_link_impl(
        &db, "a", "f1", "relation-historical-new", "supports", "fixture",
    ), Err(AppError::Forbidden(_))));
    assert_eq!(snapshot(&db), before_denied);

    // Real controls: root-direct (despite archived auxiliary membership), active
    // plan-only and mixed sources can still create all three relationship types.
    for task in ["relation-direct", "relation-mixed", "relation-active"] {
        assert!(links::link(&db, &actor, &link_input(
            "relation-active-bug", "task", task, "fixed_by", &format!("rel-control-{task}"),
        )).unwrap().changed);
        assert!(!feature_task::write(&db, &feature_request(
            task, "implements", &format!("rel-feature-control-{task}"), None,
        )).unwrap().is_empty());
        assert!(!planning::add_feature_task_link_impl(
            &db, "a", "f1", task, "tests", "fixture",
        ).unwrap().id.is_empty());
    }

    // The active issue/feature may explicitly remove an old relationship;
    // this doesn't make the historical task writable or alter its data.
    let unlink = links::UnlinkRequest {
        workspace_project_id: "a".into(), link_id: issue_saved.link.id.clone(),
        expected_issue_revision: 1, operation_id: "rel-history-unlink".into(),
    };
    assert!(links::unlink(&db, &actor, &unlink).unwrap().changed);
    assert_eq!(feature_task::write(&db, &feature_request(
        "relation-history", "implements", "rel-feature-history-unlink", Some(feature_saved.clone()),
    )).unwrap(), feature_saved);
    planning::remove_feature_task_link_impl(&db, "a", "f1", "relation-history", "supports").unwrap();
    let after_unlink = snapshot(&db);
    assert!(links::unlink(&db, &actor, &unlink).unwrap().replayed);
    assert!(links::link(&db, &actor, &link_input(
        "i1", "task", "relation-history", "handled_by", "rel-no-recreate",
    )).is_err());
    assert!(feature_task::write(&db, &feature_request(
        "relation-history", "implements", "rel-feature-no-recreate", None,
    )).is_err());
    assert_eq!(snapshot(&db), after_unlink);
    db.with_read(|conn| {
        let state: (String, String, String) = conn.query_row(
            "SELECT title,status,updated_at FROM tasks WHERE id='relation-history'", [],
            |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
        )?;
        assert_eq!(state, ("Historical source".to_owned(), "pending".to_owned(), "2026-12-05".to_owned()));
        Ok(())
    }).unwrap();
}
