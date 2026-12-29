use super::*;

fn link(db: &Db, issue: &str, feature: &str, relation: &str, root: &str) {
    db.with_transaction(|conn| {
        conn.execute(
            "INSERT INTO collab_issue_feature_links(id,workspace_project_id,issue_id,feature_id,relation,created_by,created_at)
             VALUES (?1,?2,?3,?4,?5,'ui','2026-12-06')",
            rusqlite::params![format!("{issue}-{feature}-{relation}"), root, issue, feature, relation],
        )?;
        Ok(())
    }).unwrap();
}

fn requirements(db: &Db) -> task_dock_lib::development_lifecycle::LifecyclePage {
    list_items(
        db,
        &LifecycleRequest {
            type_filter: Some("requirement".into()),
            plan_scope: Some("history".into()),
            ..request()
        },
    )
    .unwrap()
}

#[test]
fn trace_is_known_empty_only_for_non_bug_issues_and_detail_has_the_same_projection() {
    let db = setup();
    let page = list_items(&db, &request()).unwrap();
    for item in &page.items {
        if item.r#ref.kind == "issue" && item.display_kind != "bug" {
            let trace = item.requirement_trace.as_ref().unwrap();
            assert!(trace.features.is_empty());
            assert!(!trace.truncated);
        } else {
            assert!(item.requirement_trace.is_none());
            assert!(serde_json::to_value(item)
                .unwrap()
                .get("requirementTrace")
                .is_none());
        }
    }
    link(&db, "i1", "fold", "implemented_by", "a");
    link(&db, "b1", "fold", "affects", "a");
    let detail = get_object(&db, &object("issue", "i1")).unwrap();
    let listed = requirements(&db)
        .items
        .into_iter()
        .find(|item| item.r#ref.id == "i1")
        .unwrap();
    assert_eq!(
        serde_json::to_value(detail.item.requirement_trace).unwrap(),
        serde_json::to_value(listed.requirement_trace).unwrap()
    );
    assert!(requirements(&db)
        .items
        .iter()
        .find(|item| item.r#ref.id == "iarch")
        .unwrap()
        .requirement_trace
        .is_some());
}

#[test]
fn duplicate_bug_counts_agree_across_trace_progress_and_acceptance() {
    use task_dock_lib::development_lifecycle::{issue_work, quality};
    let db = setup();
    link(&db, "i1", "fold", "implemented_by", "a");
    link(&db, "b1", "fold", "affects", "a");
    let check = |expected: usize| {
        let detail = get_object(&db, &object("issue", "i1")).unwrap();
        let listed = requirements(&db)
            .items
            .into_iter()
            .find(|i| i.r#ref.id == "i1")
            .unwrap();
        for item in [detail.item, listed] {
            let trace = item.requirement_trace.unwrap();
            assert_eq!(trace.features[0].bugs.len(), expected);
        }
        let summary = issue_work::read(&db, "a", "current", "i1", None).unwrap();
        assert_eq!(summary["progress"]["bugs"], expected);
        assert_eq!(
            quality::read(&db, "a", "fold").unwrap().pending_bugs,
            expected as i64
        );
    };
    check(1);
    db.with_transaction(|c| {
        c.execute_batch(
            "INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
            VALUES ('original','old','feature','原始需求','closed','2026','2026');
            INSERT INTO collab_issue_links(id,issue_id,target_kind,target_id,relation,created_at)
            VALUES ('dup','b1','issue','original','duplicate','2026')",
        )?;
        Ok(())
    })
    .unwrap();
    check(0);
    db.with_transaction(|c| {
        c.execute(
            "UPDATE collab_issues SET status='archived' WHERE id='original'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    check(1);
}

#[test]
fn filtered_page_keeps_cross_plan_features_and_bugs_by_actual_status() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "UPDATE planning_features SET status='completed' WHERE id='fold';
          UPDATE planning_features SET status='blocked' WHERE id='farch';
          INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at) VALUES
          ('active-open','arch','bug','归档计划仍有 Bug','open','2026','2026'),
          ('active-triaged','old','bug','分诊 Bug','triaged','2026','2026'),
          ('active-progress','current','bug','修复中 Bug','in_progress','2026','2026'),
          ('excluded-verified','arch','bug','已验证','verified','2026','2026'),
          ('excluded-closed','old','bug','已关闭','closed','2026','2026'),
          ('excluded-archived','current','bug','已归档','archived','2026','2026'),
          ('not-bug','current','improvement','改进','open','2026','2026');",
        )?;
        Ok(())
    })
    .unwrap();
    for feature in ["f1", "fold", "farch"] {
        link(&db, "i1", feature, "implemented_by", "a");
    }
    for bug in [
        "b1",
        "active-open",
        "active-triaged",
        "active-progress",
        "excluded-verified",
        "excluded-closed",
        "excluded-archived",
        "not-bug",
    ] {
        link(&db, bug, "fold", "affects", "a");
    }
    let page = list_items(
        &db,
        &LifecycleRequest {
            type_filter: Some("requirement".into()),
            query: Some("100%_".into()),
            plan_scope: Some("current".into()),
            planning_project_id: Some("current".into()),
            status_filter: Some("issue:open".into()),
            priority_filter: Some("issue:P2".into()),
            limit: Some(1),
            ..request()
        },
    )
    .unwrap();
    assert_eq!(page.items.len(), 1);
    let trace = page.items[0].requirement_trace.as_ref().unwrap();
    assert!(!trace.truncated);
    assert_eq!(
        trace
            .features
            .iter()
            .map(|f| f.r#ref.id.as_str())
            .collect::<Vec<_>>(),
        ["f1", "farch", "fold"]
    );
    let feature = trace
        .features
        .iter()
        .find(|f| f.r#ref.id == "fold")
        .unwrap();
    assert_eq!(feature.status, "completed");
    assert_eq!(feature.r#ref.planning_project_id.as_deref(), Some("old"));
    assert_eq!(
        feature
            .bugs
            .iter()
            .map(|bug| bug.status.as_str())
            .collect::<Vec<_>>(),
        ["open", "in_progress", "triaged", "resolved"]
    );
    assert_eq!(
        feature.bugs[0].r#ref.planning_project_id.as_deref(),
        Some("arch")
    );
    assert_eq!(
        trace
            .features
            .iter()
            .find(|f| f.r#ref.id == "farch")
            .unwrap()
            .status,
        "blocked"
    );
    assert!(trace
        .features
        .iter()
        .find(|f| f.r#ref.id == "f1")
        .unwrap()
        .bugs
        .is_empty());
}

#[test]
fn trace_checks_link_root_both_endpoint_plans_and_legacy_issue_root() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "INSERT INTO planning_features(id,project_id,title,created_at,updated_at)
          VALUES ('foreign-feature','foreign','不应泄露','2026','2026');
          INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
          VALUES ('foreign-bug','foreign','bug','不应泄露的 Bug','open','2026','2026');
          UPDATE collab_issues SET workspace_project_id='b' WHERE id='b1';",
        )?;
        Ok(())
    })
    .unwrap();
    link(&db, "i1", "fold", "implemented_by", "a");
    link(&db, "i1", "foreign-feature", "implemented_by", "a");
    link(&db, "i1", "f1", "implemented_by", "b");
    link(&db, "foreign-bug", "fold", "affects", "a");
    link(&db, "b1", "fold", "affects", "a");
    let page = requirements(&db);
    let trace = page
        .items
        .iter()
        .find(|item| item.r#ref.id == "i1")
        .unwrap()
        .requirement_trace
        .as_ref()
        .unwrap();
    assert_eq!(trace.features.len(), 1);
    assert_eq!(trace.features[0].r#ref.id, "fold");
    assert!(trace.features[0].bugs.is_empty());
}

#[test]
fn trace_caps_features_and_bugs_with_deterministic_truncation() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute_batch("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<21)
          INSERT INTO planning_features(id,project_id,title,created_at,updated_at)
          SELECT printf('cap-f-%02d',x),'old','大量功能','2026','2026' FROM n;
          INSERT INTO collab_issue_feature_links(id,workspace_project_id,issue_id,feature_id,relation,created_by,created_at)
          SELECT 'link-'||id,'a','i1',id,'implemented_by','ui','2026' FROM planning_features WHERE id LIKE 'cap-f-%';
          WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<21)
          INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
          SELECT printf('cap-b-%02d',x),'arch','bug','大量 Bug','resolved','2026','2026' FROM n;
          INSERT INTO collab_issue_feature_links(id,workspace_project_id,issue_id,feature_id,relation,created_by,created_at)
          SELECT 'link-'||id,'a',id,'farch','affects','ui','2026' FROM collab_issues WHERE id LIKE 'cap-b-%';")?;
        Ok(())
    }).unwrap();
    link(&db, "iarch", "farch", "implemented_by", "a");
    let page = requirements(&db);
    let trace = page
        .items
        .iter()
        .find(|item| item.r#ref.id == "i1")
        .unwrap()
        .requirement_trace
        .as_ref()
        .unwrap();
    assert!(trace.truncated);
    assert_eq!(trace.features.len(), 20);
    assert_eq!(trace.features[19].r#ref.id, "cap-f-20");
    let detail = get_object(&db, &object("issue", "iarch")).unwrap();
    let trace = detail.item.requirement_trace.unwrap();
    assert!(trace.truncated);
    assert_eq!(trace.features[0].bugs.len(), 20);
    assert_eq!(trace.features[0].bugs[19].r#ref.id, "cap-b-20");
}

#[test]
fn unavailable_trace_never_claims_an_empty_relationship_and_other_sources_survive() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "ALTER TABLE collab_issue_feature_links RENAME TO unavailable_trace_links",
        )?;
        Ok(())
    })
    .unwrap();
    let page = requirements(&db);
    assert_eq!(page.items.len(), 2);
    assert!(page
        .items
        .iter()
        .all(|item| item.requirement_trace.is_none()));
    assert!(get_object(&db, &object("issue", "i1"))
        .unwrap()
        .item
        .requirement_trace
        .is_none());
    db.with_transaction(|conn| {
        conn.execute_batch(
            "ALTER TABLE unavailable_trace_links RENAME TO collab_issue_feature_links;
          UPDATE tasks SET title=x'00' WHERE id='t1';",
        )?;
        Ok(())
    })
    .unwrap();
    let page = list_items(&db, &request()).unwrap();
    assert_eq!(page.unavailable_sources[0].kind, "task");
    assert!(page
        .items
        .iter()
        .find(|item| item.r#ref.id == "i1")
        .unwrap()
        .requirement_trace
        .is_some());
    db.with_transaction(|conn| {
        conn.execute_batch("UPDATE planning_features SET title=x'00' WHERE id='f1'")?;
        Ok(())
    })
    .unwrap();
    let page = list_items(&db, &request()).unwrap();
    assert!(page
        .unavailable_sources
        .iter()
        .any(|source| source.kind == "feature"));
    assert!(page
        .items
        .iter()
        .find(|item| item.r#ref.id == "i1")
        .unwrap()
        .requirement_trace
        .is_none());
}
