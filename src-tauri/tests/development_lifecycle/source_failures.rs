use super::super::*;

fn hide(db: &Db, table: &str) {
    // 固定测试表名，只作用于本用例内存数据库。
    db.with_transaction(|conn| {
        conn.execute_batch(&format!(
            "ALTER TABLE {table} RENAME TO unavailable_{table}"
        ))?;
        Ok(())
    })
    .unwrap();
}

#[test]
fn failed_issue_source_keeps_other_domains_and_unknown_counts_with_stable_pages() {
    let db = setup();
    hide(&db, "collab_evidence");
    let detail = get_object(&db, &object("feature", "f1")).unwrap();
    assert_eq!(detail.item.r#ref.id, "f1");
    assert_eq!(
        serde_json::to_value(detail).unwrap()["relationsUnavailable"],
        true
    );
    let mut input = LifecycleRequest {
        limit: Some(2),
        ..request()
    };
    let mut ids = std::collections::BTreeSet::new();
    loop {
        let page = list_items(&db, &input).unwrap();
        assert_eq!(page.coverage.state, "partial");
        assert_eq!(page.coverage.total, None);
        assert_eq!(
            page.coverage.error_code.as_deref(),
            Some("LIFECYCLE_SOURCE_UNAVAILABLE")
        );
        assert_eq!(page.unavailable_sources.len(), 1);
        let failed = &page.unavailable_sources[0];
        assert_eq!(failed.kind, "issue");
        assert_eq!(failed.domain, "collab");
        assert_eq!(failed.error_code, "DATABASE_ERROR");
        assert!(!failed.message.contains("collab_evidence"));
        assert!(page
            .counts
            .iter()
            .filter(|count| ["requirement", "bug"].contains(&count.kind.as_str()))
            .all(|count| count.total.is_none()));
        assert_eq!(
            page.counts
                .iter()
                .find(|count| count.kind == "feature")
                .unwrap()
                .total,
            Some(2)
        );
        for item in page.items {
            assert_ne!(item.r#ref.kind, "issue");
            assert!(ids.insert(item.r#ref.id));
        }
        if page.next_cursor.is_none() {
            break;
        }
        input.cursor = page.next_cursor;
    }
    assert_eq!(ids.len(), 9);
}

#[test]
fn recovered_source_invalidates_partial_cursor_and_does_not_silently_skip_restored_items() {
    let db = setup();
    hide(&db, "collab_evidence");
    let mut input = LifecycleRequest {
        limit: Some(2),
        ..request()
    };
    input.cursor = list_items(&db, &input).unwrap().next_cursor;
    assert!(input.cursor.is_some());
    db.with_transaction(|conn| {
        conn.execute_batch("ALTER TABLE unavailable_collab_evidence RENAME TO collab_evidence")?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        list_items(&db, &input),
        Err(AppError::Validation(_))
    ));
    input.cursor = None;
    let refreshed = list_items(&db, &input).unwrap();
    assert_eq!(refreshed.coverage.total, Some(11));
    assert!(refreshed.unavailable_sources.is_empty());
}

#[test]
fn domain_row_decode_failure_is_isolated_and_all_domain_failures_remain_errors() {
    let db = setup();
    db.with_transaction(|conn| {
        conn.execute("UPDATE tasks SET title=x'00' WHERE id='t1'", [])?;
        Ok(())
    })
    .unwrap();
    let partial = list_items(&db, &request()).unwrap();
    assert_eq!(partial.unavailable_sources.len(), 1);
    assert_eq!(partial.unavailable_sources[0].kind, "task");
    assert!(partial.items.iter().any(|item| item.r#ref.kind == "issue"));
    assert!(partial.items.iter().all(|item| item.r#ref.kind != "task"));
    hide(&db, "collab_evidence");
    hide(&db, "planning_features");
    hide(&db, "tasks");
    assert!(matches!(list_items(&db, &request()), Err(AppError::Db(_))));
}

#[test]
fn source_failure_does_not_downgrade_scope_permission_filter_or_cursor_errors() {
    let db = setup();
    hide(&db, "collab_evidence");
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
    for input in [
        LifecycleRequest {
            type_filter: Some("invalid".into()),
            ..request()
        },
        LifecycleRequest {
            cursor: Some("malformed".into()),
            ..request()
        },
        LifecycleRequest {
            limit: Some(0),
            ..request()
        },
    ] {
        assert!(matches!(
            list_items(&db, &input),
            Err(AppError::Validation(_))
        ));
    }
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET active_plan_id='foreign' WHERE id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        list_items(&db, &request()),
        Err(AppError::Conflict(_))
    ));
}
