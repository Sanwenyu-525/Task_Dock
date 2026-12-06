use super::*;

#[path = "source_failures.rs"]
mod source_failures;

#[test]
fn ten_thousand_work_items_keep_exact_counts_and_unique_page_boundaries() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute_batch(
            "WITH RECURSIVE numbers(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM numbers WHERE n<10000)
             INSERT INTO collab_issues(id,project_id,kind,title,status,created_at,updated_at)
             SELECT printf('volume-%05d',n), 'current', 'feature', '分页规模夹具', 'open', '2026-12-05', '2026-12-05'
             FROM numbers;",
        )?;
        Ok(())
    }).unwrap();
    let mut page_request = LifecycleRequest {
        query: Some("分页规模夹具".into()),
        type_filter: Some("requirement".into()),
        limit: Some(200),
        ..request()
    };
    let mut ids = std::collections::BTreeSet::new();
    for batch in 0..50 {
        let page = list_items(&db, &page_request).unwrap();
        assert_eq!(page.coverage.total, Some(10_000));
        assert_eq!(page.items.len(), 200);
        assert_eq!(page.coverage.truncated, batch < 49);
        for item in page.items {
            assert!(ids.insert(item.r#ref.id), "游标边界重复返回对象");
        }
        page_request.cursor = page.next_cursor;
    }
    assert_eq!(ids.len(), 10_000);
    assert!(page_request.cursor.is_none());
}

#[test]
fn project_scope_reads_all_nonarchived_plans_and_deduplicates_three_task_sources() {
    let db = setup();
    let page = list_items(&db, &request()).unwrap();
    assert_eq!(page.coverage.total, Some(11));
    assert_eq!(page.coverage.state, "complete");
    assert_eq!(
        page.items
            .iter()
            .filter(|item| item.r#ref.id == "t1")
            .count(),
        1
    );
    assert!(page.items.iter().any(|item| item.r#ref.id == "manual"));
    assert!(page.items.iter().any(|item| item.r#ref.id == "fold"));
    assert!(!page.items.iter().any(|item| [
        "iarch",
        "farch",
        "iforeign",
        "unlinked",
        "foreign-task"
    ]
    .contains(&item.r#ref.id.as_str())));
    let input = serde_json::to_value(&page).unwrap();
    assert!(input["items"][0]["ref"]["workspaceProjectId"].is_string());
    assert!(input["nextCursor"].is_null());
}

#[test]
fn requirement_filter_does_not_confuse_issue_feature_with_planning_feature() {
    let db = setup();
    let page = list_items(
        &db,
        &LifecycleRequest {
            type_filter: Some("requirement".into()),
            ..request()
        },
    )
    .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].r#ref.kind, "issue");
    assert_eq!(page.items[0].display_kind, "requirement");
    assert_eq!(page.coverage.total, Some(1));
    assert_eq!(
        page.counts
            .iter()
            .find(|count| count.kind == "feature")
            .unwrap()
            .total,
        Some(2)
    );
}

#[test]
fn server_filters_use_literal_search_and_native_namespaces() {
    let db = setup();
    let page = list_items(
        &db,
        &LifecycleRequest {
            query: Some("100%_".into()),
            status_filter: Some("issue:open".into()),
            priority_filter: Some("issue:P2".into()),
            ..request()
        },
    )
    .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].r#ref.id, "i1");
    let tasks = list_items(
        &db,
        &LifecycleRequest {
            priority_filter: Some("task:2".into()),
            ..request()
        },
    )
    .unwrap();
    assert_eq!(tasks.items.len(), 3);
    assert!(tasks
        .items
        .iter()
        .all(|item| item.priority.as_ref().unwrap().raw.is_number()));
}

#[test]
fn cursor_is_stable_for_ties_and_bound_to_project_and_filters() {
    let db = setup();
    let mut req = LifecycleRequest {
        limit: Some(2),
        ..request()
    };
    let mut seen = std::collections::BTreeSet::new();
    loop {
        let page = list_items(&db, &req).unwrap();
        assert_eq!(page.coverage.total, Some(11));
        for item in page.items {
            assert!(seen.insert((item.r#ref.kind, item.r#ref.id)));
        }
        if let Some(cursor) = page.next_cursor {
            let foreign = LifecycleRequest {
                workspace_project_id: "b".into(),
                cursor: Some(cursor.clone()),
                ..Default::default()
            };
            assert!(matches!(
                list_items(&db, &foreign),
                Err(AppError::Validation(_))
            ));
            let changed = LifecycleRequest {
                query: Some("预览".into()),
                cursor: Some(cursor.clone()),
                ..request()
            };
            assert!(matches!(
                list_items(&db, &changed),
                Err(AppError::Validation(_))
            ));
            req.cursor = Some(cursor);
        } else {
            break;
        }
    }
    assert_eq!(seen.len(), 11);
}

#[test]
fn explicit_archived_plan_is_read_only_and_foreign_plan_is_rejected() {
    let db = setup();
    let archived = list_items(
        &db,
        &LifecycleRequest {
            planning_project_id: Some("arch".into()),
            ..request()
        },
    )
    .unwrap();
    assert_eq!(archived.items.len(), 2);
    assert!(archived.read_only);
    assert!(archived
        .items
        .iter()
        .all(|item| item.archived && item.actions.is_empty()));
    assert!(matches!(
        list_items(
            &db,
            &LifecycleRequest {
                planning_project_id: Some("foreign".into()),
                ..request()
            }
        ),
        Err(AppError::Forbidden(_))
    ));
    let history = list_items(
        &db,
        &LifecycleRequest {
            plan_scope: Some("history".into()),
            ..request()
        },
    )
    .unwrap();
    assert_eq!(history.coverage.total, Some(13));
    let current = list_items(
        &db,
        &LifecycleRequest {
            plan_scope: Some("current".into()),
            type_filter: Some("task".into()),
            ..request()
        },
    )
    .unwrap();
    assert_eq!(current.items.len(), 2);
    assert!(!current.items.iter().any(|item| item.r#ref.id == "manual"));
}

#[test]
fn inconsistent_collab_root_is_isolated_and_reported_as_partial() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE collab_issues SET workspace_project_id='b' WHERE id='i1'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let page = list_items(&db, &request()).unwrap();
    assert_eq!(page.coverage.state, "partial");
    assert_eq!(
        page.coverage.error_code.as_deref(),
        Some("LIFECYCLE_SCOPE_MISMATCH")
    );
    assert_eq!(page.coverage.total, Some(10));
    assert!(!page.items.iter().any(|item| item.r#ref.id == "i1"));
    assert!(matches!(
        get_object(&db, &object("issue", "i1")),
        Err(AppError::NotFound(_))
    ));
}

#[test]
fn no_plan_read_does_not_create_any_plan_and_invalid_inputs_fail() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES ('empty','空项目','development','active','2026','2026')", [])?;
        Ok(())
    }).unwrap();
    let empty = list_items(
        &db,
        &LifecycleRequest {
            workspace_project_id: "empty".into(),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(empty.coverage.total, Some(0));
    assert!(empty.plans.is_empty());
    for req in [
        LifecycleRequest {
            plan_scope: Some("foreign".into()),
            ..request()
        },
        LifecycleRequest {
            type_filter: Some("unknown".into()),
            ..request()
        },
        LifecycleRequest {
            limit: Some(0),
            ..request()
        },
        LifecycleRequest {
            cursor: Some("malformed".into()),
            ..request()
        },
    ] {
        assert!(matches!(
            list_items(&db, &req),
            Err(AppError::Validation(_))
        ));
    }
}
